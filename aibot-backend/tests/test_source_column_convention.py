# Tests for the profile rule that makes "source" mean the leads.source column by
# default (schema_profiles/vsl_staging.json:
# source_wording_defaults_to_the_leads_source_column).
#
# Finding (chat-UI check, 2026-09-30): "Show me conversion by source" grouped by
# leads.source (meta / sheet / pennovate ...) in one live run and by
# leads.utm_source (facebook / fb / ig ...) in another - different groups,
# different counts, and the answer never said which field it used. Both columns
# are real; the schema cannot say which one a person means by "source", so the
# choice is a documented project convention (like lead_status_breakdown and
# sale_count_needs_a_stated_definition), flagged for the business to confirm.
#
# The rule is SQL-facing (which column to group by, when the other applies) and
# also opts into the wording-gated answer-caveat channel so the answer states
# which field it grouped by.
#
# No Gemini, no database.

import asyncio
import json
import re
from pathlib import Path

import pytest

from services import business_rules, db_query_service as dqs, semantic_planner as sp
from services.schema_retrieval import build_focused_schema

ROOT = Path(__file__).resolve().parent.parent
RULE_NAME = "source_wording_defaults_to_the_leads_source_column"
SNAPSHOT = (ROOT / "eval" / "schema_snapshots" / "vsl_staging.txt").read_text(encoding="utf-8")
QUESTION = "Show me conversion by source."


def _rule():
    return next(r for r in business_rules.BUSINESS_RULES if r.name == RULE_NAME)


def _columns():
    tables = {}
    for line in SNAPSHOT.splitlines():
        m = re.match(r"^Table (\w+)\((.*)\) \[PRIMARY KEY", line)
        if m:
            body = re.sub(r"\[[^\]]*\]", "", m.group(2))
            tables[m.group(1)] = re.findall(r"(?:^|,\s*)(\w+)\s+[A-Za-z]", body)
    return tables


# ---------------------------------------------------------------------
# the rule itself
# ---------------------------------------------------------------------


def test_the_rule_exists_is_scoped_to_leads_and_is_an_answer_caveat_gated_on_source_wording():
    rule = _rule()
    assert rule.tables == frozenset({"leads"})
    assert rule.answer_caveat is True
    assert rule.answer_caveat_trigger_words == frozenset({"source", "sources"})
    assert rule.answer_caveat_text.strip()


def test_the_rule_states_the_default_the_alternative_and_when_each_applies():
    text = _rule().rule
    assert "leads.source" in text and "leads.utm_source" in text
    assert "means the leads.source column" in text
    assert "does NOT mean leads.utm_source" in text or "NOT mean leads.utm_source" in text
    for trigger in ("'utm'", "traffic source", "ad platform", "facebook", "instagram"):
        assert trigger in text, f"the rule must say the ad-platform reading applies for {trigger}"
    assert "'unknown'" in text          # a NULL source is its own labeled group, not dropped


def test_the_rule_is_honestly_labeled_a_project_convention_not_a_citation():
    src = _rule().source.lower()
    assert "not an admin-backend citation" in src and "project convention" in src
    assert "2026-09-30" in src


def test_the_sql_fragment_names_exactly_one_choice_so_a_listed_ambiguity_can_be_settled():
    rule = _rule()
    assert "leads.source" in rule.sql_hint and "utm_source" not in rule.sql_hint
    assert sp._settled_candidate(["leads.source", "leads.utm_source"], [rule]) == "leads.source"


def test_the_rule_carries_the_live_evidence_that_motivated_it():
    text = _rule().rule
    for value in ("'meta'", "'sheet'", "'facebook'", "'fb'"):
        assert value in text
    assert "one live run" in text and "next" in text


def test_the_rule_stays_a_reasonable_size_because_it_rides_along_in_every_leads_prompt():
    assert len(_rule().rule) < 2600 and len(_rule().sql_hint) < 300


# ---------------------------------------------------------------------
# retrieval: it reaches the SQL prompt for a "source" question
# ---------------------------------------------------------------------


def test_the_rule_is_rendered_for_any_question_that_touches_leads():
    assert f"- {RULE_NAME}:" in business_rules.rules_text({"leads"})
    assert f"- {RULE_NAME}:" not in business_rules.rules_text({"payments"})


@pytest.mark.parametrize("question", [QUESTION, "leads by source", "which source brings the most leads?", "show me conversion by utm source"])
def test_the_focused_schema_for_a_source_question_carries_the_rule(question):
    focused, selected, _ = build_focused_schema(question, SNAPSHOT)
    assert "leads" in selected and f"- {RULE_NAME}:" in focused


# ---------------------------------------------------------------------
# the answer caveat: which field the breakdown used
# ---------------------------------------------------------------------


@pytest.mark.parametrize("question", [QUESTION, "leads by source", "which sources convert best", "conversion by utm source", "SOURCES please"])
def test_the_caveat_reaches_the_answer_for_source_wording(question):
    text = business_rules.answer_caveats_text({"leads"}, question)
    assert "which field the breakdown is grouped by" in text


@pytest.mark.parametrize("question", [
    "how many leads converted this month?", "how many leads came today?", "which health coach has the most conversions?",
    "how many leads are there in each status?", "what is the total payment collected this month?",
])
def test_the_caveat_never_reaches_an_ordinary_answer(question):
    assert "which field the breakdown is grouped by" not in business_rules.answer_caveats_text({"leads", "payments", "users"}, question)


def test_the_caveat_needs_a_question_to_evaluate_its_gate():
    assert "which field" not in business_rules.answer_caveats_text({"leads"})


def test_the_answer_caveat_text_is_free_of_sql_and_column_names():
    text = _rule().answer_caveat_text
    for forbidden in ("SELECT", "COALESCE", "GROUP BY", "leads.", "utm_source", "WHERE", "->>"):
        assert forbidden not in text, forbidden
    # ...but it does cover both readings in plain words
    assert "recorded origin" in text and "ad-platform tag" in text and "'unknown'" in text


def test_the_other_gated_caveats_are_unaffected_by_the_new_one():
    sale = business_rules.answer_caveats_text({"leads", "payments"}, "top 3 ads by roas and more sale count?")
    assert "programme sale" in sale and "which field the breakdown is grouped by" not in sale
    both = business_rules.answer_caveats_text({"leads", "payments"}, "sales by source")
    assert "programme sale" in both and "which field the breakdown is grouped by" in both


# ---------------------------------------------------------------------
# the pipeline with the real profile and the REAL plan that started this
# ---------------------------------------------------------------------


REAL_Q4_PLAN = next(
    p for p in json.loads((ROOT / "tests" / "fixtures" / "real_planner_plans.json").read_text(encoding="utf-8"))["plans"]
    if p["question"].startswith("Show me conversion") and p["run"] == "live2"
)


class Recorder:
    def __init__(self, plan):
        self.plan = plan
        self.sql_prompts, self.answer_prompts = [], []

    async def generate(self, prompt, thinking_budget=None):
        if prompt.startswith("You are a query analyst"):
            return json.dumps(self.plan)
        if prompt.rstrip().endswith("SQL:"):
            self.sql_prompts.append(prompt)
            return "SELECT COALESCE(source, 'unknown') AS source, COUNT(*) AS leads FROM leads GROUP BY 1"
        self.answer_prompts.append(prompt)
        return "the answer"

    async def stream(self, prompt):
        yield await self.generate(prompt)


@pytest.fixture
def pipeline(monkeypatch):
    columns = _columns()
    monkeypatch.setattr(sp, "SEMANTIC_PLANNER_MODE", "auto")
    dqs._query_cache.clear()
    sp.clear_plan_cache()
    rec = Recorder(REAL_Q4_PLAN)
    monkeypatch.setattr(dqs, "get_schema_description", lambda: SNAPSHOT)
    monkeypatch.setattr(dqs, "get_table_allowlist", lambda: set(columns))
    monkeypatch.setattr(dqs, "get_blocked_columns", lambda: set())
    monkeypatch.setattr(dqs, "get_declared_foreign_keys", lambda: [])
    monkeypatch.setattr(dqs, "get_table_columns_and_primary_keys", lambda: (columns, {}))
    monkeypatch.setattr(dqs, "get_schema_fingerprint", lambda: "fp-vsl")
    monkeypatch.setattr(dqs, "generate", rec.generate)
    monkeypatch.setattr(dqs, "generate_stream", rec.stream)
    monkeypatch.setattr(dqs, "execute_readonly_query", lambda sql: [{"source": "meta", "leads": 5413}])
    yield rec
    dqs._query_cache.clear()
    sp.clear_plan_cache()


def test_the_real_plan_that_used_to_pick_utm_source_by_itself_now_reaches_sql_with_the_rule_in_the_prompt(pipeline):
    result = asyncio.run(dqs.answer_database_question_full(QUESTION))
    assert "Before I run this" not in result["answer"], "the profile documents 'source' now, so it must not ask"
    assert len(pipeline.sql_prompts) == 1
    prompt = pipeline.sql_prompts[0]
    assert f"- {RULE_NAME}:" in prompt and "means the leads.source column" in prompt


def test_the_answer_prompt_carries_the_which_field_caveat_for_this_question(pipeline):
    asyncio.run(dqs.answer_database_question_full(QUESTION))
    assert len(pipeline.answer_prompts) == 1
    assert "which field the breakdown is grouped by" in pipeline.answer_prompts[0]


def test_without_the_rule_the_same_real_plan_is_a_question_not_an_answer(pipeline, monkeypatch):
    # the fix is the RULE: remove it and the planner-level guard still refuses to guess
    monkeypatch.setattr(business_rules, "BUSINESS_RULES", [r for r in business_rules.BUSINESS_RULES if r.name != RULE_NAME])
    result = asyncio.run(dqs.answer_database_question_full(QUESTION))
    assert pipeline.sql_prompts == []
    assert "leads.utm_source" in result["answer"] and "leads.source" in result["answer"]


# ---------------------------------------------------------------------
# the golden set pins both readings
# ---------------------------------------------------------------------


def _golden(prefix):
    data = json.loads((ROOT / "eval" / "golden_questions" / "vsl_staging.json").read_text(encoding="utf-8"))
    return next(q for q in data["questions"] if q["question"].lower().startswith(prefix.lower()))


def test_the_golden_source_question_pins_the_default_reading():
    checks = _golden("Show me conversion by source")["regression_checks"]
    assert checks["sql_must_not_contain"] == ["utm_source"]
    assert RULE_NAME in checks["plan_applied_rules_include"]
    assert "meta" in checks["answer_must_mention_any"]


def test_the_golden_set_also_pins_the_explicit_utm_reading():
    checks = _golden("show me conversion by utm source")["regression_checks"]
    assert checks["sql_must_contain"] == ["utm_source"]
    assert "facebook" in checks["answer_must_mention_any"]
