# Tests for the planner's handling of a column choice NO documented rule settles
# (semantic_planner.apply_documented_definitions + decide).
#
# The finding behind this (chat-UI check, 2026-09-30): "Show me conversion by
# source" could mean leads.source or leads.utm_source. The planner saw both, wrote
# the doubt into a RISK note, then simply chose one in `assumptions` and reported
# confidence "high" - so the pipeline never asked, the answer never said which
# field it used, and a different run grouped by the other column.
#
# Now: an ambiguity between real columns that no rule in the profile documents is
# surfaced (confidence forced to "low") and the user is asked. One the profile
# does document is left alone. Guarded against over-asking by replaying REAL
# captured planner outputs (tests/fixtures/real_planner_plans.json).
#
# No Gemini, no database.

import asyncio
import copy
import json
import re
from pathlib import Path

import pytest

from services import business_rules, db_query_service as dqs, semantic_planner as sp

ROOT = Path(__file__).resolve().parent.parent
SOURCE_RULE = "source_wording_defaults_to_the_leads_source_column"


def _snapshot_columns():
    """{table: [columns]} from the committed, sanitized schema snapshot."""
    tables = {}
    for line in (ROOT / "eval" / "schema_snapshots" / "vsl_staging.txt").read_text(encoding="utf-8").splitlines():
        m = re.match(r"^Table (\w+)\((.*)\) \[PRIMARY KEY", line)
        if m:
            body = re.sub(r"\[[^\]]*\]", "", m.group(2))
            tables[m.group(1)] = re.findall(r"(?:^|,\s*)(\w+)\s+[A-Za-z]", body)
    return tables


VSL_COLUMNS = _snapshot_columns()
VSL_ALLOWED = set(VSL_COLUMNS)
REAL_PLANS = json.loads((ROOT / "tests" / "fixtures" / "real_planner_plans.json").read_text(encoding="utf-8"))["plans"]
RULES_WITHOUT_SOURCE = [r for r in business_rules.BUSINESS_RULES if r.name != SOURCE_RULE]


def _full(partial):
    return {**sp.normalize_plan({}), **partial}


def _real(question, run):
    return _full(next(p for p in REAL_PLANS if p["question"].startswith(question) and p["run"] == run))


# ---------------------------------------------------------------------------
# the real plan that started this
# ---------------------------------------------------------------------------

def test_the_real_plan_that_chose_a_source_column_by_itself_becomes_a_question_when_nothing_documents_it():
    plan = _real("Show me conversion by source", "live2")
    before = copy.deepcopy(plan)
    out = sp.apply_documented_definitions(plan, RULES_WITHOUT_SOURCE, VSL_COLUMNS)

    assert plan == before, "the shared (cached) plan must never be mutated"
    assert out is not plan and out["confidence"] == "low" and len(out["ambiguities"]) == 1
    assert "leads.utm_source" in out["ambiguities"][0] and "leads.source" in out["ambiguities"][0]
    assert out["validation"]["undocumented_column_choices"]
    decision, text = sp.decide(out, VSL_ALLOWED, VSL_COLUMNS)
    assert decision == sp.DECISION_CLARIFY and "leads.utm_source" in text and "leads.source" in text


def test_the_same_real_plan_is_left_alone_now_that_the_profile_documents_source():
    plan = _real("Show me conversion by source", "live2")
    out = sp.apply_documented_definitions(plan, business_rules.BUSINESS_RULES, VSL_COLUMNS)
    assert out is plan   # nothing to do
    assert sp.decide(out, VSL_ALLOWED, VSL_COLUMNS)[0] == sp.DECISION_PROCEED


def _flipped(rules):
    flipped = []
    for p in REAL_PLANS:
        plan = _full(p)
        out = sp.apply_documented_definitions(plan, rules, VSL_COLUMNS)
        if sp.decide(out, VSL_ALLOWED, VSL_COLUMNS)[0] != sp.DECISION_PROCEED:
            flipped.append((p["run"], p["question"]))
    return flipped


def test_no_real_planner_output_is_turned_into_a_question_when_the_profile_documents_the_concept():
    # 23 real plans from two live golden runs. Over-asking is the failure mode of
    # this feature, so it is pinned at zero.
    assert len(REAL_PLANS) >= 20
    assert _flipped(business_rules.BUSINESS_RULES) == []


def test_without_the_source_rule_only_the_genuinely_undocumented_plan_is_flagged():
    assert _flipped(RULES_WITHOUT_SOURCE) == [("live2", "Show me conversion by source.")]


# ---------------------------------------------------------------------------
# synthetic cases (a generic schema - nothing here names the VSL database)
# ---------------------------------------------------------------------------

COLS = {
    "orders": ["id", "channel", "referrer", "created_at", "placed_on", "total"],
    "payments": ["id", "order_id", "paid_amount"],
}
ALLOWED = set(COLS)


def _rule(name, tables, rule="", sql_hint=""):
    return business_rules.BusinessRule(name=name, tables=frozenset(tables), rule=rule, sql_hint=sql_hint, source="test")


def _plan(**over):
    base = {"intent": "aggregate", "confidence": "high", "required_tables": ["orders"], "applied_business_rules": []}
    base.update(over)
    return _full(base)


def _risk(text, kind="ambiguous_definition"):
    return {"type": kind, "note": text, "mitigation": ""}


CHOICE = "'source' could refer to orders.channel or orders.referrer"


@pytest.mark.parametrize("kind", ["ambiguous_metric", "ambiguous_definition", "multiple_date_columns", "multiple_monetary_columns"])
def test_each_ambiguity_risk_type_naming_two_real_columns_with_no_documentation_is_asked(kind):
    plan = _plan(risks=[_risk(CHOICE, kind)], assumptions=["grouped by orders.channel"])
    out = sp.apply_documented_definitions(plan, [], COLS)
    assert out["confidence"] == "low" and len(out["ambiguities"]) == 1
    assert sp.decide(out, ALLOWED, COLS)[0] == sp.DECISION_CLARIFY


@pytest.mark.parametrize("kind", ["fan_out", "many_to_many", "ratio", "small_sample", "attribution", "aggregation_grain", "other"])
def test_a_risk_of_any_other_type_is_never_treated_as_a_column_choice(kind):
    plan = _plan(risks=[_risk(CHOICE, kind)])
    assert sp.apply_documented_definitions(plan, [], COLS) is plan


def test_fewer_than_two_real_candidates_is_not_an_ambiguity():
    for note in ("orders.channel is unclear", "no columns named at all", "orders.channel or orders.channel again"):
        plan = _plan(risks=[_risk(note)])
        assert sp.apply_documented_definitions(plan, [], COLS) is plan, note


def test_an_ambiguity_against_an_invented_column_is_not_real():
    plan = _plan(risks=[_risk("orders.channel or orders.made_up_column")])
    assert sp.apply_documented_definitions(plan, [], COLS) is plan
    assert sp.apply_documented_definitions(plan, [], COLS) is plan


def test_a_relevant_rule_that_documents_a_candidate_settles_it_even_if_the_planner_did_not_list_the_rule():
    rule = _rule("channel_is_the_source", {"orders"}, rule="'source' means orders.channel", sql_hint="GROUP BY orders.channel")
    plan = _plan(risks=[_risk(CHOICE)], applied_business_rules=[])
    assert sp.apply_documented_definitions(plan, [rule], COLS) is plan


def test_documentation_must_name_the_column_qualified_a_bare_word_proves_nothing():
    bare = _rule("mentions_channel_loosely", {"orders"}, rule="the channel of an order is where it came from", sql_hint="channel <> 'test'")
    plan = _plan(risks=[_risk(CHOICE)])
    out = sp.apply_documented_definitions(plan, [bare], COLS)
    assert out["confidence"] == "low" and out["ambiguities"]


def test_the_real_test_data_rule_does_not_count_as_documenting_source():
    # exclude_test_data says "source = 'test'" - a filter, not a definition of what 'source' means
    exclude = next(r for r in business_rules.BUSINESS_RULES if r.name == "exclude_test_data")
    assert "source" in exclude.rule.lower() and "leads.source" not in exclude.rule.lower()
    plan = _full({"intent": "aggregate", "confidence": "high", "required_tables": ["leads"], "applied_business_rules": ["exclude_test_data"],
                  "risks": [_risk("'source' could refer to leads.utm_source or leads.source")]})
    out = sp.apply_documented_definitions(plan, [exclude], VSL_COLUMNS)
    assert out["confidence"] == "low"


def test_a_rule_about_unrelated_tables_is_not_relevant():
    elsewhere = _rule("other_table_rule", {"payments"}, rule="orders.channel is documented here")
    plan = _plan(risks=[_risk(CHOICE)])
    assert sp.apply_documented_definitions(plan, [elsewhere], COLS)["confidence"] == "low"


def test_a_listed_ambiguity_between_two_real_columns_is_asked_even_at_high_confidence():
    plan = _plan(confidence="high", ambiguities=[CHOICE])
    out = sp.apply_documented_definitions(plan, [], COLS)
    assert out["confidence"] == "low"
    assert sp.decide(out, ALLOWED, COLS)[0] == sp.DECISION_CLARIFY


def test_a_listed_ambiguity_without_named_columns_keeps_the_planners_own_confidence():
    # unchanged behaviour: a vague-wording ambiguity at medium/high confidence proceeds
    plan = _plan(confidence="medium", ambiguities=["'top' could mean by revenue or by units"])
    assert sp.apply_documented_definitions(plan, [], COLS) is plan
    assert sp.decide(plan, ALLOWED, COLS)[0] == sp.DECISION_PROCEED


def test_a_listed_ambiguity_is_settled_by_the_sql_fragment_when_the_prose_discusses_both():
    rule = _rule("channel_default", {"orders"},
                 rule="Use orders.channel by default; orders.referrer is only for explicit referrer questions.",
                 sql_hint="GROUP BY orders.channel")
    plan = _plan(confidence="low", ambiguities=[CHOICE], applied_business_rules=["channel_default"])
    out = sp.apply_documented_definitions(plan, [rule], COLS)
    assert out["ambiguities"] == [] and out["confidence"] == "medium"
    assert any("orders.channel is the documented definition" in a for a in out["assumptions"])


def test_a_listed_ambiguity_stays_open_when_the_prose_names_both_and_no_fragment_chooses():
    rule = _rule("discusses_both", {"orders"}, rule="orders.channel and orders.referrer are both recorded for every order.")
    plan = _plan(confidence="low", ambiguities=[CHOICE], applied_business_rules=["discusses_both"])
    assert sp.apply_documented_definitions(plan, [rule], COLS)["ambiguities"] == [CHOICE]


def test_a_listed_ambiguity_is_only_settled_by_a_rule_the_planner_applied():
    rule = _rule("channel_default", {"orders"}, rule="orders.channel is the default", sql_hint="GROUP BY orders.channel")
    plan = _plan(confidence="low", ambiguities=[CHOICE], applied_business_rules=[])
    assert sp.apply_documented_definitions(plan, [rule], COLS)["ambiguities"] == [CHOICE]


def test_the_same_choice_reported_twice_is_asked_once():
    plan = _plan(ambiguities=[CHOICE], risks=[_risk("orders.referrer vs orders.channel - which is 'source'?")])
    out = sp.apply_documented_definitions(plan, [], COLS)
    assert len(out["ambiguities"]) == 1


def test_two_different_choices_are_both_asked():
    plan = _plan(risks=[_risk(CHOICE), _risk("date could be orders.created_at or orders.placed_on", "multiple_date_columns")])
    out = sp.apply_documented_definitions(plan, [], COLS)
    assert len(out["ambiguities"]) == 2 and out["confidence"] == "low"
    text = sp.decide(out, ALLOWED, COLS)[1]
    assert "orders.channel" in text and "orders.placed_on" in text


def test_confidence_is_forced_down_from_medium_and_raised_only_when_everything_was_settled():
    asked = sp.apply_documented_definitions(_plan(confidence="medium", risks=[_risk(CHOICE)]), [], COLS)
    assert asked["confidence"] == "low"
    rule = _rule("r", {"orders"}, rule="orders.channel", sql_hint="orders.channel")
    settled = sp.apply_documented_definitions(_plan(confidence="low", ambiguities=[CHOICE], applied_business_rules=["r"]), [rule], COLS)
    assert settled["ambiguities"] == [] and settled["confidence"] == "medium"


def test_an_already_low_plan_with_a_vague_ambiguity_is_not_changed():
    plan = _plan(confidence="low", ambiguities=["'best' is vague"])
    assert sp.apply_documented_definitions(plan, [], COLS) is plan


def test_candidate_extraction_is_capped_and_ignores_unknown_and_duplicate_references():
    cols = {"t": [f"c{i}" for i in range(10)]}
    text = " ".join(f"t.c{i}" for i in range(10)) + " t.c1 nope.c1 t.nope"
    got = sp._real_candidates(text, cols)
    assert got == [f"t.c{i}" for i in range(sp._MAX_CANDIDATES)]


def test_without_a_schema_every_qualified_reference_is_accepted_unit_test_mode():
    assert sp._real_candidates("a.x or b.y", None) == ["a.x", "b.y"]


def test_no_input_is_ever_mutated():
    cases = [
        _plan(risks=[_risk(CHOICE)], assumptions=["x"]),
        _plan(confidence="high", ambiguities=[CHOICE]),
        _plan(confidence="low", ambiguities=[CHOICE], applied_business_rules=["r"]),
    ]
    rule = _rule("r", {"orders"}, rule="orders.channel", sql_hint="orders.channel")
    for plan in cases:
        snapshot = json.dumps(plan, sort_keys=True)
        sp.apply_documented_definitions(plan, [rule], COLS)
        assert json.dumps(plan, sort_keys=True) == snapshot


def test_a_plan_with_nothing_ambiguous_is_returned_as_is():
    plan = _plan(risks=[_risk("fan out on orders.total")], ambiguities=[])
    assert sp.apply_documented_definitions(plan, [], COLS) is plan


def test_the_recorded_choice_keeps_the_rest_of_the_validation_record():
    plan = _plan(risks=[_risk(CHOICE)])
    plan["validation"] = {"unknown_tables": ["ghost"]}
    out = sp.apply_documented_definitions(plan, [], COLS)
    assert out["validation"]["unknown_tables"] == ["ghost"] and out["validation"]["undocumented_column_choices"]


# ---------------------------------------------------------------------------
# through the pipeline (mocked Gemini, stubbed schema)
# ---------------------------------------------------------------------------

def _description():
    lines = [f"Table {t}(" + ", ".join(f"{c} INTEGER" for c in cols) + ") [PRIMARY KEY: id]" for t, cols in COLS.items()]
    return "\n".join(lines) + "\n\nRELATIONSHIPS:\n(none)\n\nBUSINESS RULES:\n(none)"


class Recorder:
    def __init__(self, plan):
        self.plan = plan
        self.plan_prompts, self.sql_prompts = [], []

    async def generate(self, prompt, thinking_budget=None):
        if prompt.startswith("You are a query analyst"):
            self.plan_prompts.append(prompt)
            return json.dumps(self.plan)
        if prompt.rstrip().endswith("SQL:"):
            self.sql_prompts.append(prompt)
            return "SELECT 1 AS n"
        return "the answer"

    async def stream(self, prompt):
        yield await self.generate(prompt)


@pytest.fixture(autouse=True)
def _planner_on(monkeypatch):
    monkeypatch.setattr(sp, "SEMANTIC_PLANNER_MODE", "auto")
    dqs._query_cache.clear()
    sp.clear_plan_cache()
    yield
    dqs._query_cache.clear()
    sp.clear_plan_cache()


def _setup(monkeypatch, rec, rules):
    executed = []
    monkeypatch.setattr(business_rules, "BUSINESS_RULES", rules)
    monkeypatch.setattr(dqs, "get_schema_description", _description)
    monkeypatch.setattr(dqs, "get_table_allowlist", lambda: set(COLS))
    monkeypatch.setattr(dqs, "get_blocked_columns", lambda: set())
    monkeypatch.setattr(dqs, "get_declared_foreign_keys", lambda: [])
    monkeypatch.setattr(dqs, "get_table_columns_and_primary_keys", lambda: (COLS, {t: ["id"] for t in COLS}))
    monkeypatch.setattr(dqs, "get_schema_fingerprint", lambda: "fp1")
    monkeypatch.setattr(dqs, "generate", rec.generate)
    monkeypatch.setattr(dqs, "generate_stream", rec.stream)
    monkeypatch.setattr(dqs, "execute_readonly_query", lambda sql: executed.append(sql) or [{"n": 1}])
    return executed


SELF_CHOSEN = {
    "answerable": True, "intent": "ranking", "confidence": "high", "required_tables": ["orders"],
    "assumptions": ["grouped by orders.channel"],
    "risks": [{"type": "ambiguous_definition", "note": CHOICE, "mitigation": "use orders.channel"}],
}
QUESTION = "which source has the most orders?"


def test_pipeline_asks_instead_of_running_sql_when_the_planner_chose_a_column_on_its_own(monkeypatch):
    rec = Recorder(SELF_CHOSEN)
    executed = _setup(monkeypatch, rec, [])
    result = asyncio.run(dqs.answer_database_question_full(QUESTION))
    assert rec.sql_prompts == [] and executed == []
    assert "orders.channel" in result["answer"] and "orders.referrer" in result["answer"] and "Tell me which one" in result["answer"]
    assert result["sql"] is None and result["rows"] is None
    assert result["plan"]["confidence"] == "low"


def test_pipeline_proceeds_when_the_profile_documents_the_choice(monkeypatch):
    rule = _rule("channel_is_the_source", {"orders"}, rule="'source' means orders.channel", sql_hint="GROUP BY orders.channel")
    rec = Recorder(SELF_CHOSEN)
    executed = _setup(monkeypatch, rec, [rule])
    result = asyncio.run(dqs.answer_database_question_full(QUESTION))
    assert len(rec.sql_prompts) == 1 and executed and "Before I run this" not in result["answer"]


def test_pipeline_asks_again_on_a_repeat_without_calling_the_planner_or_running_sql(monkeypatch):
    rec = Recorder(SELF_CHOSEN)
    executed = _setup(monkeypatch, rec, [])
    first = asyncio.run(dqs.answer_database_question_full(QUESTION))
    second = asyncio.run(dqs.answer_database_question_full(QUESTION))
    assert len(rec.plan_prompts) == 1, "the (undocumented) plan is cached, so the repeat costs no planner call"
    assert first["answer"] == second["answer"] and rec.sql_prompts == [] and executed == []
    assert dqs._get_cached_query(QUESTION) is None, "a clarification is never stored as a result"


def test_pipeline_a_listed_ambiguity_between_columns_asks_even_at_high_confidence(monkeypatch):
    plan = {**SELF_CHOSEN, "risks": [], "ambiguities": [CHOICE]}
    rec = Recorder(plan)
    _setup(monkeypatch, rec, [])
    result = asyncio.run(dqs.answer_database_question_full(QUESTION))
    assert rec.sql_prompts == [] and "orders.channel" in result["answer"]
