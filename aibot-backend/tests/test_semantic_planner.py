# Tests for services/semantic_planner.py and its wiring into
# db_query_service.answer_database_question.
#
# ZERO real Gemini calls: every planner reply and every SQL reply below is a
# hand-written fake, so what is under test is the deterministic machinery -
# routing (simple vs complex), plan validation against the real schema,
# retrieval feedback, clarification / "not answerable" handling, the SQL
# prompt the plan produces, the plan cache and the security boundary that
# must be unchanged by all of it. Live behaviour is covered by the golden
# questions (scripts/eval_harness.py --live), never here.
#
# The suite-wide conftest.py switches the planner OFF for older tests;
# `planner_on` below switches it back on for these.

import asyncio
import json

import pytest

from services import business_rules, db_query_service as dqs, schema_profiles, semantic_planner as sp
from services.schema_retrieval import build_focused_schema


def _run(coro):
    return asyncio.run(coro)


@pytest.fixture(autouse=True)
def planner_on(monkeypatch):
    monkeypatch.setattr(sp, "SEMANTIC_PLANNER_MODE", "auto")
    dqs._query_cache.clear()
    sp.clear_plan_cache()
    yield
    dqs._query_cache.clear()
    sp.clear_plan_cache()


# --- a small generic retail schema (no VSL names anywhere) ---------------

TABLES = {
    "customers": ["id", "name", "region", "created_at"],
    "products": ["id", "name", "category", "unit_price"],
    "orders": ["id", "customer_id", "status", "created_at"],
    "order_items": ["id", "order_id", "product_id", "quantity", "line_total"],
    "shipments": ["id", "order_id", "carrier", "shipped_at"],
    "returns": ["id", "order_id", "refund_amount", "reason"],
    "ledger_entries": ["id", "posted_at", "net_value", "account_code"],
}
DESCRIPTION = "\n".join(
    f"Table {name}(" + ", ".join(f"{c} INTEGER" for c in cols) + ")" for name, cols in TABLES.items()
) + "\n\nRELATIONSHIPS:\n(none)\n\nBUSINESS RULES:\n(none)"


def _base_plan(**over):
    plan = {
        "answerable": True, "unanswerable_reason": None, "intent": "ranking",
        "business_concepts": ["revenue", "product"], "entities": ["product"],
        "metrics": [{"name": "revenue", "aggregation": "SUM", "source": "order_items.line_total", "definition": None}],
        "dimensions": ["product"], "filters": [],
        "time_range": {"type": "last_month", "column": "orders.created_at", "start": None, "end": None},
        "required_tables": ["products", "order_items", "orders"],
        "required_columns": ["order_items.line_total", "orders.created_at", "products.name"],
        "required_relationships": ["order_items.product_id -> products.id"],
        "aggregation_grain": "one row per product", "sorting": "revenue DESC", "limit": 1,
        "applied_business_rules": [], "assumptions": [], "risks": [], "ambiguities": [], "missing_data": [],
        "confidence": "high",
    }
    plan.update(over)
    return plan


class Recorder:
    """A fake Gemini that tells the three prompt kinds apart and records
    each, so tests can assert what was (and was not) sent."""

    def __init__(self, plan=None, sql="SELECT 1 AS n", planner_text=None):
        self.plan_prompts, self.sql_prompts, self.answer_prompts = [], [], []
        self.plan = plan
        self.planner_text = planner_text
        self.sql = sql

    async def generate(self, prompt, thinking_budget=None):
        if prompt.startswith("You are a query analyst"):
            self.plan_prompts.append(prompt)
            if self.planner_text is not None:
                return self.planner_text
            return json.dumps(self.plan)
        if prompt.rstrip().endswith("SQL:"):
            self.sql_prompts.append(prompt)
            return self.sql
        self.answer_prompts.append(prompt)
        return "the answer"

    async def stream(self, prompt):
        yield await self.generate(prompt)


def _setup(monkeypatch, rec, rows=None, fingerprint="fp1", description=DESCRIPTION, tables=None, blocked=None):
    tables_map = tables or TABLES
    monkeypatch.setattr(dqs, "get_schema_description", lambda: description)
    monkeypatch.setattr(dqs, "get_table_allowlist", lambda: set(tables_map))
    monkeypatch.setattr(dqs, "get_blocked_columns", lambda: set(blocked or []))
    monkeypatch.setattr(dqs, "get_declared_foreign_keys", lambda: [])
    monkeypatch.setattr(dqs, "get_table_columns_and_primary_keys", lambda: (tables_map, {}))
    monkeypatch.setattr(dqs, "get_schema_fingerprint", lambda: fingerprint)
    monkeypatch.setattr(dqs, "generate", rec.generate)
    monkeypatch.setattr(dqs, "generate_stream", rec.stream)
    executed = []

    def fake_exec(sql):
        executed.append(sql)
        return rows if rows is not None else [{"n": 5}]

    monkeypatch.setattr(dqs, "execute_readonly_query", fake_exec)
    return executed


def _ask(question):
    return _run(dqs.answer_database_question_full(question))


# ---------------------------------------------------------------------------
# 1. Simple question: no planner call at all
# ---------------------------------------------------------------------------

def test_simple_count_question_never_calls_the_planner(monkeypatch):
    rec = Recorder(sql="SELECT COUNT(*) AS n FROM customers")
    _setup(monkeypatch, rec)
    result = _ask("how many customers are there?")
    assert rec.plan_prompts == []
    assert len(rec.sql_prompts) == 1
    assert "SEMANTIC PLAN" not in rec.sql_prompts[0]
    assert "plan" not in result


@pytest.mark.parametrize("question", [
    "how many customers are there?",
    "list the orders placed in May",
    "show me customer 42",
    "how many orders were shipped by carrier X",
])
def test_simple_shapes_are_not_complex(question):
    assert sp.is_complex_question(question) is False


@pytest.mark.parametrize("question", [
    "which product has the highest revenue?",
    "compare orders this month versus last month",
    "what's the conversion rate by source?",
    "what is our ROAS by campaign",
    "top 5 customers by spend",
    "why did returns go up",
    "worst performing category",
    "average order value per region",
])
def test_hard_shapes_are_complex(question):
    assert sp.is_complex_question(question) is True


def test_mode_off_never_plans_and_mode_always_plans_everything(monkeypatch):
    monkeypatch.setattr(sp, "SEMANTIC_PLANNER_MODE", "off")
    assert sp.should_plan("which product has the highest revenue?") is False
    monkeypatch.setattr(sp, "SEMANTIC_PLANNER_MODE", "always")
    assert sp.should_plan("how many customers are there?") is True


# ---------------------------------------------------------------------------
# 3/4/5/6. Ranking / ratio / revenue / date-range questions: the plan reaches
# the SQL prompt and the pipeline still ends in SQL Guard + execution
# ---------------------------------------------------------------------------

def test_ranking_question_plans_once_then_generates_sql_with_the_plan(monkeypatch):
    rec = Recorder(plan=_base_plan(), sql="SELECT p.name, SUM(oi.line_total) AS revenue FROM products p JOIN order_items oi ON oi.product_id = p.id GROUP BY p.name ORDER BY revenue DESC")
    executed = _setup(monkeypatch, rec, rows=[{"name": "Widget", "revenue": 900}])
    result = _ask("Which product generated the highest revenue last month?")
    assert len(rec.plan_prompts) == 1 and len(rec.sql_prompts) == 1
    sql_prompt = rec.sql_prompts[0]
    assert "SEMANTIC PLAN" in sql_prompt
    assert "intent: ranking" in sql_prompt
    assert "revenue (SUM, from order_items.line_total" in sql_prompt
    assert "one result row represents: one row per product" in sql_prompt
    assert "sorting: revenue DESC" in sql_prompt and "limit: 1" in sql_prompt
    assert "time range:" in sql_prompt and "last_month" in sql_prompt
    assert executed and executed[0].upper().startswith("SELECT")
    assert result["plan"]["intent"] == "ranking"
    assert result["rows"] == [{"name": "Widget", "revenue": 900}]


def test_ratio_question_carries_the_numerator_and_denominator_into_the_sql_prompt(monkeypatch):
    plan = _base_plan(
        intent="ratio", business_concepts=["conversion rate"], dimensions=["region"],
        metrics=[{"name": "return rate", "aggregation": "RATIO", "source": None,
                  "definition": "returns rows / orders rows per region"}],
        risks=[{"type": "ratio", "note": "denominator can be zero", "mitigation": "NULLIF the denominator"}],
        required_tables=["orders", "returns", "customers"], time_range=None, limit=None, sorting=None,
        aggregation_grain="one row per region",
    )
    rec = Recorder(plan=plan, sql="SELECT 1 AS n")
    _setup(monkeypatch, rec)
    _ask("what is the return rate by region?")
    p = rec.sql_prompts[0]
    assert "return rate (RATIO" in p and "returns rows / orders rows per region" in p
    assert "RISK ratio: denominator can be zero -> NULLIF the denominator" in p
    assert "group by / dimensions: region" in p


def test_date_range_plan_is_rendered(monkeypatch):
    plan = _base_plan(time_range={"type": "between", "column": "orders.created_at", "start": "2026-06-13", "end": "2026-06-28"})
    rec = Recorder(plan=plan)
    _setup(monkeypatch, rec)
    _ask("which product had the highest revenue between 13 June 2026 and 28 June 2026?")
    p = rec.sql_prompts[0]
    assert "start=2026-06-13" in p and "end=2026-06-28" in p and "column=orders.created_at" in p


# ---------------------------------------------------------------------------
# 2. Multi-table: the plan pulls a table the first retrieval missed - through
# the EXISTING retrieval, restricted to the allowlisted schema
# ---------------------------------------------------------------------------

def test_plan_pulls_in_a_table_initial_retrieval_missed(monkeypatch):
    question = "Which product generated the highest revenue last month?"
    _, initially_selected, narrowed = build_focused_schema(question, DESCRIPTION)
    assert narrowed is True and "ledger_entries" not in initially_selected  # precondition

    rec = Recorder(plan=_base_plan(required_tables=["products", "ledger_entries"]))
    _setup(monkeypatch, rec)
    _ask(question)
    assert "Table ledger_entries(" not in rec.plan_prompts[0]  # the planner saw the initial retrieval only
    assert "Table ledger_entries(" in rec.sql_prompts[0]  # ...SQL generation sees the expanded one


def test_tables_to_add_is_bounded_and_only_lists_allowlisted_unselected_tables():
    plan = {"required_tables": ["a", "b", "c", "d", "e", "f", "g", "h", "nope"]}
    allowed = {"a", "b", "c", "d", "e", "f", "g", "h"}
    assert sp.tables_to_add(plan, ["a"], allowed) == ["b", "c", "d", "e", "f", "g"]
    assert sp.MAX_PLAN_EXTRA_TABLES == 6


def test_force_tables_can_only_add_tables_already_in_the_schema_text():
    focused, selected, _ = build_focused_schema(
        "which product has the highest revenue", DESCRIPTION, force_tables=["ledger_entries", "secret_table"]
    )
    assert "ledger_entries" in selected
    assert "secret_table" not in selected and "secret_table" not in focused


def test_force_tables_default_leaves_retrieval_unchanged():
    a = build_focused_schema("which product has the highest revenue", DESCRIPTION)
    b = build_focused_schema("which product has the highest revenue", DESCRIPTION, force_tables=None)
    assert a == b


# ---------------------------------------------------------------------------
# 7. Ambiguity -> clarification, no SQL
# ---------------------------------------------------------------------------

def test_low_confidence_ambiguity_asks_the_user_and_writes_no_sql(monkeypatch):
    plan = _base_plan(
        confidence="low",
        ambiguities=["Revenue could mean order_items.line_total or ledger_entries.net_value"],
    )
    rec = Recorder(plan=plan)
    executed = _setup(monkeypatch, rec)
    result = _ask("which product has the highest revenue?")
    assert rec.sql_prompts == [] and executed == []
    assert "order_items.line_total" in result["answer"] and "ledger_entries.net_value" in result["answer"]
    assert "Tell me which one" in result["answer"]
    assert result["sql"] is None and result["rows"] is None


def test_ambiguity_at_medium_confidence_proceeds_and_is_passed_to_sql(monkeypatch):
    plan = _base_plan(confidence="medium", ambiguities=["'top' could mean by revenue or by units"])
    rec = Recorder(plan=plan)
    _setup(monkeypatch, rec)
    _ask("what are the top products?")
    assert len(rec.sql_prompts) == 1
    assert "unresolved ambiguity" in rec.sql_prompts[0] and "by revenue or by units" in rec.sql_prompts[0]


def test_documented_default_is_an_assumption_not_a_clarification(monkeypatch):
    plan = _base_plan(confidence="high", assumptions=["'sales' means paid leads (profile default)"])
    rec = Recorder(plan=plan)
    _setup(monkeypatch, rec)
    _ask("which product has the most sales?")
    assert len(rec.sql_prompts) == 1
    assert "documented defaults used: 'sales' means paid leads (profile default)" in rec.sql_prompts[0]


# ---------------------------------------------------------------------------
# 8/9. Missing table / missing column -> structured "cannot answer", no SQL
# ---------------------------------------------------------------------------

def test_missing_table_is_reported_not_guessed(monkeypatch):
    plan = _base_plan(
        answerable=False, unanswerable_reason="there is no supplier data in the schema",
        missing_data=[{"kind": "table", "name": "suppliers", "reason": "no table describes suppliers"}],
    )
    rec = Recorder(plan=plan)
    executed = _setup(monkeypatch, rec)
    result = _ask("which supplier has the highest revenue?")
    assert rec.sql_prompts == [] and executed == []
    assert "can't answer that reliably" in result["answer"]
    assert "suppliers" in result["answer"]


def test_missing_column_is_reported_not_guessed(monkeypatch):
    plan = _base_plan(
        answerable=False, unanswerable_reason="orders carry no discount information",
        missing_data=[{"kind": "column", "name": "orders.discount_code", "reason": "no such column"}],
    )
    rec = Recorder(plan=plan)
    executed = _setup(monkeypatch, rec)
    result = _ask("which discount code drove the highest revenue?")
    assert rec.sql_prompts == [] and executed == []
    assert "discount_code" in result["answer"]


def test_a_refusal_the_schema_contradicts_is_ignored(monkeypatch):
    # The planner says "no orders table" - but orders IS in the allowlist.
    plan = _base_plan(
        answerable=False, unanswerable_reason="no orders data",
        missing_data=[{"kind": "table", "name": "orders", "reason": "missing"}],
    )
    rec = Recorder(plan=plan)
    _setup(monkeypatch, rec)
    result = _ask("which product has the highest revenue?")
    assert len(rec.sql_prompts) == 1  # proceeded to SQL generation
    assert "can't answer that reliably" not in result["answer"]


def test_a_missing_column_claim_contradicted_by_the_schema_is_ignored():
    plan = _base_plan(answerable=False, unanswerable_reason="x",
                      missing_data=[{"kind": "column", "name": "line_total", "reason": "missing"}])
    decision, _ = sp.decide(plan, set(TABLES), TABLES)
    assert decision == sp.DECISION_PROCEED


def test_unanswerable_without_verifiable_items_is_honoured():
    plan = _base_plan(answerable=False, unanswerable_reason="the attribution is not supported by the data model",
                      missing_data=[{"kind": "attribution", "name": "campaign -> sale", "reason": "no linking key"}])
    decision, text = sp.decide(plan, set(TABLES), TABLES)
    assert decision == sp.DECISION_UNSUPPORTED and "attribution is not supported" in text


# ---------------------------------------------------------------------------
# Normalisation: the planner cannot invent tables/columns or name blocked ones
# ---------------------------------------------------------------------------

def test_normalize_drops_invented_tables_and_columns_and_records_them():
    raw = _base_plan(
        required_tables=["products", "made_up_table"],
        required_columns=["products.name", "products.imaginary", "ghost.col"],
    )
    plan = sp.normalize_plan(raw, set(TABLES), TABLES, set())
    assert "made_up_table" not in plan["required_tables"]
    assert plan["required_columns"] == ["products.name"]
    assert "made_up_table" in plan["validation"]["unknown_tables"]
    assert "products.imaginary" in plan["validation"]["unknown_columns"]
    assert "ghost" in plan["validation"]["unknown_tables"]


def test_normalize_drops_blocked_columns_so_the_plan_never_names_them():
    raw = _base_plan(required_columns=["customers.phone", "customers.name"])
    plan = sp.normalize_plan(raw, set(TABLES), {**TABLES, "customers": TABLES["customers"] + ["phone"]}, {"phone"})
    assert plan["required_columns"] == ["customers.name"]
    assert plan["validation"]["blocked_columns_dropped"] == ["customers.phone"]
    assert "phone" not in sp.plan_to_sql_prompt_section(plan)


def test_normalize_coerces_garbage_into_the_fixed_shape():
    plan = sp.normalize_plan({"intent": "banana", "confidence": "??", "metrics": "nope", "limit": -3, "risks": [{"type": "weird"}]},
                             set(TABLES), TABLES, set())
    assert plan["intent"] == "other" and plan["confidence"] == "medium"
    assert plan["metrics"] == [] and plan["limit"] is None
    assert plan["risks"][0]["type"] == "other"
    assert plan["answerable"] is True


def test_plan_json_shape_has_every_documented_key():
    plan = sp.normalize_plan({}, set(TABLES), TABLES, set())
    assert set(plan) == {
        "answerable", "unanswerable_reason", "intent", "business_concepts", "entities", "metrics", "dimensions",
        "filters", "time_range", "required_tables", "required_columns", "required_relationships",
        "aggregation_grain", "sorting", "limit", "applied_business_rules", "assumptions", "risks",
        "ambiguities", "missing_data", "confidence", "validation",
    }


@pytest.mark.parametrize("raw, ok", [
    ('{"intent": "count"}', True),
    ('```json\n{"intent": "count"}\n```', True),
    ('Here is the plan: {"intent": "count"} hope it helps', True),
    ("", False),
    ("not json at all", False),
    ("[1, 2]", False),
    ('{"intent": ', False),
])
def test_parse_plan_json(raw, ok):
    if ok:
        assert sp.parse_plan_json(raw)["intent"] == "count"
    else:
        with pytest.raises(sp.PlanParseError):
            sp.parse_plan_json(raw)


def test_planner_prompt_formats_cleanly_and_lists_the_contract():
    prompt = sp.build_plan_prompt("what is x?", "Table t(a INTEGER)")
    assert prompt.startswith("You are a query analyst")
    assert "QUESTION: what is x?" in prompt and "Table t(a INTEGER)" in prompt
    assert '"required_tables"' in prompt and '"ambiguities"' in prompt and "{{" not in prompt


# ---------------------------------------------------------------------------
# Fail-open: a planner problem costs accuracy, never availability
# ---------------------------------------------------------------------------

@pytest.mark.parametrize("planner_text", ["garbage, not json", "", '{"intent": '])
def test_unusable_planner_output_falls_back_to_the_pre_planner_pipeline(monkeypatch, planner_text):
    rec = Recorder(planner_text=planner_text, sql="SELECT 1 AS n")
    _setup(monkeypatch, rec)
    result = _ask("which product has the highest revenue?")
    assert len(rec.sql_prompts) == 1 and "SEMANTIC PLAN" not in rec.sql_prompts[0]
    assert result["answer"] == "the answer" and "plan" not in result


def test_a_gemini_error_during_planning_does_not_break_the_request(monkeypatch):
    rec = Recorder(sql="SELECT 1 AS n")
    _setup(monkeypatch, rec)
    original = rec.generate

    async def boom_on_planner(prompt, thinking_budget=None):
        if prompt.startswith("You are a query analyst"):
            raise RuntimeError("quota")
        return await original(prompt, thinking_budget)

    monkeypatch.setattr(dqs, "generate", boom_on_planner)
    result = _ask("which product has the highest revenue?")
    assert result["answer"] == "the answer"


# ---------------------------------------------------------------------------
# 10/11. Business rules & fan-out (uses the bundled vsl_staging profile's
# real rules - the same ones the golden questions protect)
# ---------------------------------------------------------------------------

def test_fanout_rule_text_is_injected_when_the_plan_needs_both_joined_tables():
    tables = ["meta_ad_daily", "leads"]
    plan = sp.normalize_plan(
        _base_plan(required_tables=tables, applied_business_rules=[], risks=[]),
        set(tables), {t: ["id"] for t in tables}, set(),
    )
    section = sp.plan_to_sql_prompt_section(plan, tables)
    assert "JOIN-GRAIN RULES THAT APPLY" in section
    assert "meta_ad_daily_leads_chasm_trap_prevention" in section


def test_fanout_rules_are_matched_by_wording_not_by_name():
    fake = business_rules.BusinessRule(
        name="totally_custom_rule_name", tables=frozenset({"orders", "order_items"}),
        rule="Never join orders to order_items and SUM the orders columns - that double counts (fan-out); pre-aggregate first.",
        sql_hint="WITH oi AS (SELECT order_id, SUM(line_total) t FROM order_items GROUP BY order_id) SELECT ...",
        source="test",
    )
    plan = sp.normalize_plan(_base_plan(required_tables=["orders", "order_items"]), set(TABLES), TABLES, set())
    picked = sp._fanout_rules(plan["required_tables"], [], [fake])
    assert [r.name for r in picked] == ["totally_custom_rule_name"]


def test_an_unrelated_rule_is_not_injected_as_a_fanout_rule():
    plain = business_rules.BusinessRule(
        name="exclude_test_data", tables=frozenset({"orders", "customers"}),
        rule="Exclude rows flagged as test data.", sql_hint="WHERE is_test = false", source="test",
    )
    assert sp._fanout_rules(["orders", "customers"], [], [plain]) == []


def test_applied_business_rules_are_named_in_the_sql_prompt():
    plan = sp.normalize_plan(_base_plan(applied_business_rules=["converted", "exclude_test_data"]), set(TABLES), TABLES, set())
    assert "apply these BUSINESS RULES from the section above: converted, exclude_test_data" in sp.plan_to_sql_prompt_section(plan)


def test_no_plan_renders_an_empty_section_so_the_prompt_is_unchanged():
    assert sp.plan_to_sql_prompt_section(None) == ""
    base = dqs.SQL_PROMPT.format(schema="S", question="Q", plan_section="")
    assert "SEMANTIC PLAN" not in base and base.endswith("SCHEMA:\nS\n\nQUESTION: Q\n\nSQL:")


# ---------------------------------------------------------------------------
# 14/15. Security: nothing here weakens SQL Guard or the allowlist
# ---------------------------------------------------------------------------

def test_a_planned_question_still_goes_through_sql_guard_and_a_write_is_rejected(monkeypatch):
    rec = Recorder(plan=_base_plan(), sql="DELETE FROM orders")
    executed = _setup(monkeypatch, rec)
    result = _ask("which product has the highest revenue?")
    assert executed == []  # never reached the database
    assert result["answer"] == dqs.FALLBACK_ANSWER


def test_a_plan_cannot_authorise_a_table_outside_the_allowlist(monkeypatch):
    # The plan even lists it as required; the SQL still names it; Guard rejects.
    rec = Recorder(plan=_base_plan(required_tables=["products", "payroll_secrets"]),
                   sql="SELECT * FROM payroll_secrets")
    executed = _setup(monkeypatch, rec)
    result = _ask("which product has the highest revenue?")
    assert executed == []
    assert result["answer"] == dqs.FALLBACK_ANSWER
    assert "payroll_secrets" not in rec.sql_prompts[0].split("SCHEMA:")[1].split("QUESTION:")[0].replace("SEMANTIC PLAN", "")


def test_invented_table_never_reaches_the_sql_prompt_plan_section(monkeypatch):
    rec = Recorder(plan=_base_plan(required_tables=["products", "payroll_secrets"]))
    _setup(monkeypatch, rec)
    _ask("which product has the highest revenue?")
    assert "payroll_secrets" not in rec.sql_prompts[0]


def test_planner_prompt_never_contains_a_blocked_column(monkeypatch):
    # The description handed to the planner is the SAME focused schema the SQL
    # prompt gets - pii_guard already removed blocked columns from it.
    rec = Recorder(plan=_base_plan())
    _setup(monkeypatch, rec, blocked={"phone"})
    _ask("which product has the highest revenue?")
    assert "phone" not in rec.plan_prompts[0]


# ---------------------------------------------------------------------------
# Question-result cache interaction: a cache hit skips planning entirely
# ---------------------------------------------------------------------------

def test_a_question_cache_hit_skips_the_planner_and_sql_generation(monkeypatch):
    rec = Recorder(plan=_base_plan())
    _setup(monkeypatch, rec)
    question = "which product has the highest revenue?"
    dqs._cache_query(question, "SELECT 1 AS n", [{"n": 5}], False)
    _ask(question)
    assert rec.plan_prompts == [] and rec.sql_prompts == []


# ---------------------------------------------------------------------------
# 16. Plan cache: keyed by question + schema fingerprint + profile digest
# ---------------------------------------------------------------------------

def _count_planner(plan):
    calls = []

    async def gen(prompt, thinking_budget=None):
        calls.append(prompt)
        return json.dumps(plan)

    return gen, calls


def _plan_it(gen, question="which product has the highest revenue?", fingerprint="fp1"):
    return _run(sp.create_plan(question, "Table products(id INTEGER)", gen, fingerprint, set(TABLES), TABLES, set()))


def test_same_question_and_schema_hits_the_plan_cache():
    gen, calls = _count_planner(_base_plan())
    _, first = _plan_it(gen)
    _, second = _plan_it(gen)
    assert (first, second) == ("gemini", "cache") and len(calls) == 1


def test_question_normalisation_shares_a_cache_entry():
    gen, calls = _count_planner(_base_plan())
    _plan_it(gen, "Which product has the highest revenue?")
    _plan_it(gen, "  which   product has the HIGHEST revenue?  ")
    assert len(calls) == 1


def test_a_schema_fingerprint_change_invalidates_the_cached_plan():
    gen, calls = _count_planner(_base_plan())
    _plan_it(gen, fingerprint="fp-before")
    _, source = _plan_it(gen, fingerprint="fp-after-a-column-was-added")
    assert source == "gemini" and len(calls) == 2


def test_a_profile_change_invalidates_the_cached_plan(monkeypatch):
    gen, calls = _count_planner(_base_plan())
    _plan_it(gen)
    real = schema_profiles.get_active_profile()
    changed = {**real, "business_rules": list(real["business_rules"]) + [{"name": "new_rule", "tables": [], "rule": "r", "sql_hint": "h", "source": "s"}]}
    monkeypatch.setattr(schema_profiles, "get_active_profile", lambda: changed)
    _, source = _plan_it(gen)
    assert source == "gemini" and len(calls) == 2


def test_no_fingerprint_means_no_plan_caching():
    gen, calls = _count_planner(_base_plan())
    _plan_it(gen, fingerprint=None)
    _plan_it(gen, fingerprint=None)
    assert len(calls) == 2


def test_an_expired_cached_plan_is_not_reused(monkeypatch):
    gen, calls = _count_planner(_base_plan())
    _plan_it(gen)
    monkeypatch.setattr(sp, "SEMANTIC_PLAN_CACHE_TTL", -1)
    _plan_it(gen)
    assert len(calls) == 2


def test_plan_cache_is_bounded(monkeypatch):
    monkeypatch.setattr(sp, "_PLAN_CACHE_MAX_ENTRIES", 3)
    gen, _ = _count_planner(_base_plan())
    for i in range(6):
        _plan_it(gen, question=f"which product number {i} has the highest revenue?")
    assert len(sp._plan_cache) <= 3


def test_failed_planning_is_never_cached():
    calls = []

    async def bad(prompt, thinking_budget=None):
        calls.append(1)
        return "nope"

    assert _plan_it(bad)[1] == "failed"
    assert _plan_it(bad)[1] == "failed"
    assert len(calls) == 2 and not sp._plan_cache


def test_pipeline_second_ask_reuses_the_plan_after_the_result_cache_expires(monkeypatch):
    rec = Recorder(plan=_base_plan())
    _setup(monkeypatch, rec)
    q = "which product has the highest revenue?"
    _ask(q)
    dqs._query_cache.clear()  # the 45s result cache lapses; the plan cache (1h) does not
    _ask(q)
    assert len(rec.plan_prompts) == 1 and len(rec.sql_prompts) == 2


def test_pipeline_schema_change_between_asks_replans(monkeypatch):
    rec = Recorder(plan=_base_plan())
    _setup(monkeypatch, rec, fingerprint="fp1")
    q = "which product has the highest revenue?"
    _ask(q)
    dqs._query_cache.clear()
    monkeypatch.setattr(dqs, "get_schema_fingerprint", lambda: "fp2")
    _ask(q)
    assert len(rec.plan_prompts) == 2


# ---------------------------------------------------------------------------
# Cost: at most one planner call plus the existing SQL call
# ---------------------------------------------------------------------------

def test_a_planned_question_makes_exactly_one_planner_and_one_sql_call(monkeypatch):
    rec = Recorder(plan=_base_plan())
    _setup(monkeypatch, rec)
    _ask("which product has the highest revenue?")
    assert (len(rec.plan_prompts), len(rec.sql_prompts)) == (1, 1)


def test_timings_report_the_plan_stage(monkeypatch, caplog):
    rec = Recorder(plan=_base_plan())
    _setup(monkeypatch, rec)
    with caplog.at_level("INFO", logger="uvicorn"):
        _ask("which product has the highest revenue?")
    line = next(r.message for r in caplog.records if "[db-timing] kind=" in r.message)
    assert "plan_ms=" in line and "plan=gemini" in line
