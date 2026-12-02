# Hardening tests for the semantic planner (services/semantic_planner.py) and
# result validation (services/result_validation.py).
#
# ZERO real Gemini calls: planner and SQL replies are hand-written fakes. What
# is under test is deterministic machinery - complexity routing, plan
# validation against the real schema, documented-definition resolution,
# rule-driven table retrieval, schema-based fan-out detection, cache
# invalidation on schema change, and result sanity checks.
#
# The generic retail schema (customers/products/orders/order_items/payments/
# shipments/returns) is used everywhere except where a test is explicitly
# about the bundled VSL profile's own rules.

import asyncio
import json
import re
from pathlib import Path

import pytest

from services import business_rules, db_query_service as dqs, result_validation as rv
from services import schema_profiles, schema_relationships
from services import semantic_planner as sp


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


TABLES = {
    "customers": ["id", "name", "region", "created_at"],
    "products": ["id", "name", "category", "unit_price"],
    "orders": ["id", "customer_id", "status", "created_at", "placed_on", "total", "amount"],
    "order_items": ["id", "order_id", "product_id", "quantity", "line_total"],
    "payments": ["id", "order_id", "paid_amount", "paid_at"],
    "shipments": ["id", "order_id", "carrier", "shipped_at"],
    "returns": ["id", "order_id", "refund_amount", "reason"],
}
PKS = {t: ["id"] for t in TABLES}
FKS = [
    ("order_items", "order_id", "orders", "id"), ("order_items", "product_id", "products", "id"),
    ("payments", "order_id", "orders", "id"), ("shipments", "order_id", "orders", "id"),
    ("returns", "order_id", "orders", "id"), ("orders", "customer_id", "customers", "id"),
]
TYPES = {"orders.placed_on": "DATE", "orders.status": "TEXT", "orders.total": "NUMERIC", "orders.amount": "NUMERIC",
         "order_items.line_total": "NUMERIC"}


def _description(tables=None, types=None):
    tables = tables or TABLES
    types = types or TYPES
    lines = []
    for name, cols in tables.items():
        parts = [f"{c} {types.get(f'{name}.{c}', 'INTEGER')}" for c in cols]
        lines.append(f"Table {name}(" + ", ".join(parts) + ") [PRIMARY KEY: id]")
    return "\n".join(lines) + "\n\nRELATIONSHIPS:\n(none)\n\nBUSINESS RULES:\n(none)"


DESCRIPTION = _description()


@pytest.fixture
def index():
    return sp.build_relationship_index(FKS, TABLES, PKS)


def _norm(raw, index=None, blocked=(), rule_names=None, tables=None, types=None):
    tables = tables or TABLES
    return sp.normalize_plan(
        raw, set(tables), tables, set(blocked), relationships=index, rule_names=rule_names,
        schema_text=_description(tables, types),
    )


def _rule(name, tables, rule="", sql_hint=""):
    return business_rules.BusinessRule(name=name, tables=frozenset(tables), rule=rule, sql_hint=sql_hint, source="test")


# ===========================================================================
# 1-4. Complexity detection
# ===========================================================================

@pytest.mark.parametrize("question", [
    "Show total revenue",
    "How much revenue was collected today?",
    "What is the total payment collected this month?",
    "How many leads converted this month?",
    "what was our total ad spend between 13 June 2026 and 28 June 2026?",
    "how many customers are there?",
    "list the orders placed in May",
    "how many orders were shipped by carrier X",
    "show me the most recent order",
    "how many orders are more than 5 days old",
])
def test_plain_single_metric_questions_stay_on_the_fast_path(question):
    assert sp.complexity_reasons(question) == [], question
    assert sp.should_plan(question) is False


@pytest.mark.parametrize("question, reason", [
    ("Which campaign generated the highest revenue?", "ranking"),
    ("which product has the best margin", "ranking"),
    ("top 5 products", "ranking"),
    ("compare revenue this month versus last month", "comparison"),
    ("what is the difference between orders and returns", "comparison"),
    ("what is the conversion rate", "ratio"),
    ("what percentage of orders were returned", "ratio"),
    ("what is our ROAS", "derived_metric"),
    ("what is the cost per lead", "derived_metric"),
    ("why did revenue drop", "trend"),
    ("what is the growth in orders", "trend"),
    ("what is the average order value", "average"),
    ("why did returns go up", "explanation"),
    ("how is each campaign performing", "analysis"),
])
def test_ranking_comparison_ratio_and_trend_questions_are_planned(question, reason):
    assert reason in sp.complexity_reasons(question), question
    assert sp.should_plan(question) is True


@pytest.mark.parametrize("question, dimension", [
    ("revenue by campaign", "campaign"),
    ("leads by source", "source"),
    ("orders by month", "month"),
    ("spend for each ad", "ad"),
    ("payment collected per coach", "coach"),
])
def test_grouped_breakdowns_by_a_real_dimension_are_planned(question, dimension):
    assert f"grouping:{dimension}" in sp.complexity_reasons(question)


def test_a_bare_by_is_not_a_grouping():
    assert sp.complexity_reasons("orders placed by john") == []
    assert sp.complexity_reasons("how many orders were shipped by carrier X") == []


def test_two_different_metric_concepts_imply_a_multi_table_analysis():
    reasons = sp.complexity_reasons("payment collected and ad spend for this month")
    assert "multi_concept:money+spend" in reasons
    assert "multi_concept:conversion+money" in sp.complexity_reasons("revenue from leads that converted")


def test_payment_collected_is_recognised_as_a_money_concept():
    for q in ("total payment collected", "payments collected this week", "amount collected today", "collected payments"):
        assert sp.metric_concepts(q) == ["money"], q
    assert sp.metric_concepts("how many customers") == []


def test_the_same_word_family_twice_is_still_one_concept():
    assert sp.complexity_reasons("total revenue and sales") == []  # money + money = one weak concept


def test_complexity_routing_reaches_the_pipeline(monkeypatch):
    rec = Recorder(plan=_base_plan())
    _setup(monkeypatch, rec)
    _ask("Show total revenue")
    assert rec.plan_prompts == []          # revenue wording alone does not trigger the planner
    _ask("Which product generated the highest revenue?")
    assert len(rec.plan_prompts) == 1      # the same word inside a ranking does


def test_the_routing_reason_is_logged(monkeypatch, caplog):
    rec = Recorder(plan=_base_plan())
    _setup(monkeypatch, rec)
    with caplog.at_level("INFO", logger="uvicorn"):
        _ask("Which product generated the highest revenue?")
    line = next(r.message for r in caplog.records if "[db-timing] kind=" in r.message)
    assert "plan_why=ranking" in line


# ===========================================================================
# helpers for pipeline tests
# ===========================================================================

def _base_plan(**over):
    plan = {
        "answerable": True, "intent": "ranking", "confidence": "high",
        "metrics": [{"name": "revenue", "aggregation": "SUM", "source": "order_items.line_total"}],
        "dimensions": ["product"], "required_tables": ["products", "order_items", "orders"],
        "required_columns": ["order_items.line_total", "orders.created_at"],
        "required_relationships": ["order_items.product_id -> products.id"],
        "aggregation_grain": "one row per product",
    }
    plan.update(over)
    return plan


class Recorder:
    def __init__(self, plan=None, sql="SELECT 1 AS n"):
        self.plan, self.sql = plan, sql
        self.plan_prompts, self.sql_prompts = [], []

    async def generate(self, prompt, thinking_budget=None):
        if prompt.startswith("You are a query analyst"):
            self.plan_prompts.append(prompt)
            return json.dumps(self.plan)
        if prompt.rstrip().endswith("SQL:"):
            self.sql_prompts.append(prompt)
            return self.sql
        return "the answer"

    async def stream(self, prompt):
        yield await self.generate(prompt)


def _setup(monkeypatch, rec, fingerprint="fp1", tables=None, blocked=(), description=None):
    tables = tables or TABLES
    monkeypatch.setattr(dqs, "get_schema_description", lambda: description or _description(tables))
    monkeypatch.setattr(dqs, "get_table_allowlist", lambda: set(tables))
    monkeypatch.setattr(dqs, "get_blocked_columns", lambda: set(blocked))
    monkeypatch.setattr(dqs, "get_declared_foreign_keys", lambda: [fk for fk in FKS if fk[0] in tables and fk[2] in tables])
    monkeypatch.setattr(dqs, "get_table_columns_and_primary_keys", lambda: (tables, {t: PKS[t] for t in tables}))
    monkeypatch.setattr(dqs, "get_schema_fingerprint", lambda: fingerprint)
    monkeypatch.setattr(dqs, "generate", rec.generate)
    monkeypatch.setattr(dqs, "generate_stream", rec.stream)
    monkeypatch.setattr(dqs, "execute_readonly_query", lambda sql: [{"n": 5}])


def _ask(question):
    return _run(dqs.answer_database_question_full(question))


# ===========================================================================
# 5-7. Plan validation: invented objects, unauthorised tables, blocked columns
# ===========================================================================

def test_planner_cannot_invent_a_table_anywhere_in_the_plan(index):
    plan = _norm({
        "required_tables": ["products", "ghost"], "required_columns": ["ghost.x"],
        "metrics": [{"name": "m", "aggregation": "SUM", "source": "ghost.amount"}],
        "time_range": {"type": "last_month", "column": "ghost.created_at"},
    }, index)
    assert plan["required_tables"] == ["products"]
    assert plan["required_columns"] == []
    assert plan["metrics"][0]["source"] is None
    assert plan["time_range"]["column"] is None
    assert plan["validation"]["unknown_tables"] == ["ghost"]
    assert sp.invented_schema_objects(plan)


def test_planner_cannot_invent_a_column(index):
    plan = _norm({
        "required_columns": ["orders.total", "orders.no_such_column"],
        "metrics": [{"name": "m", "aggregation": "SUM", "source": "orders.imaginary"}],
        "filters": [{"field": "orders.imaginary_flag", "operator": "=", "value": "1"}],
        "time_range": {"type": "last_month", "column": "orders.imaginary_date"},
        "dimensions": ["orders.imaginary_dim"],
    }, index)
    assert plan["required_columns"] == ["orders.total"]
    assert plan["metrics"][0]["source"] is None
    assert plan["filters"] == [] and plan["time_range"]["column"] is None and plan["dimensions"] == []
    v = plan["validation"]
    assert "orders.no_such_column" in v["unknown_columns"]
    assert "orders.imaginary" in v["invalid_metric_sources"]
    assert "orders.imaginary_flag" in v["unknown_filter_fields"]


def test_blocked_columns_are_removed_from_every_part_of_the_plan(index):
    tables = {**TABLES, "customers": TABLES["customers"] + ["phone"]}
    plan = _norm({
        "required_columns": ["customers.phone", "customers.name"],
        "metrics": [{"name": "m", "aggregation": "COUNT", "source": "customers.phone"}],
        "filters": [{"field": "customers.phone", "operator": "=", "value": "9"}],
        "time_range": {"type": "between", "column": "customers.phone"},
        "dimensions": ["customers.phone"],
    }, index, blocked={"phone"}, tables=tables)
    assert plan["required_columns"] == ["customers.name"]
    assert plan["metrics"][0]["source"] is None
    assert plan["filters"] == [] and plan["time_range"]["column"] is None and plan["dimensions"] == []
    assert plan["validation"]["blocked_columns_dropped"]
    assert "phone" not in sp.plan_to_sql_prompt_section(plan)


def test_a_non_allowlisted_table_is_dropped_everywhere_and_never_reaches_the_sql_prompt(monkeypatch):
    plan = _base_plan(
        required_tables=["products", "payroll_secrets"], required_columns=["payroll_secrets.salary"],
        metrics=[{"name": "pay", "aggregation": "SUM", "source": "payroll_secrets.salary"}],
        required_relationships=["payroll_secrets.id -> orders.id"],
    )
    rec = Recorder(plan=plan, sql="SELECT salary FROM payroll_secrets")
    _setup(monkeypatch, rec)
    result = _ask("which product has the highest revenue?")
    assert "payroll_secrets" not in rec.sql_prompts[0]
    assert "payroll_secrets" not in rec.plan_prompts[0]
    assert result["answer"] == dqs.FALLBACK_ANSWER   # SQL Guard still blocks it
    assert "payroll_secrets" in result["plan"]["validation"]["unknown_tables"]


def test_warnings_never_repeat_an_invented_name_only_counts(index):
    plan = _norm({"required_tables": ["ghost_table"], "required_columns": ["orders.ghost_col"]}, index)
    text = " ".join(sp.validation_warnings(plan))
    assert "ghost_table" not in text and "ghost_col" not in text
    assert "1 table(s)" in text and "1 column(s)" in text and "NO_QUERY" in text


def test_a_clean_plan_has_no_warnings(index):
    plan = _norm(_base_plan(), index)
    assert sp.validation_warnings(plan) == [] and sp.invented_schema_objects(plan) == []


# ---- 11. relationships ----------------------------------------------------

def test_a_known_relationship_is_kept(index):
    plan = _norm({"required_relationships": ["order_items.order_id -> orders.id", "orders.id = payments.order_id"]}, index)
    assert plan["required_relationships"] == ["order_items.order_id -> orders.id", "orders.id = payments.order_id"]
    assert plan["validation"]["unknown_relationships"] == [] and plan["validation"]["unverified_relationships"] == []


def test_a_relationship_onto_a_nonexistent_column_is_flagged_as_invented(index):
    plan = _norm({"required_relationships": ["order_items.order_uuid -> orders.uuid"]}, index)
    assert plan["required_relationships"] == []
    assert plan["validation"]["unknown_relationships"] == ["order_items.order_uuid -> orders.uuid"]
    assert sp.invented_schema_objects(plan)


def test_a_join_between_real_columns_that_no_tier_lists_is_unverified_not_invented(index):
    plan = _norm({"required_relationships": ["customers.name -> products.name"]}, index)
    assert plan["required_relationships"] == []
    assert plan["validation"]["unverified_relationships"] == ["customers.name -> products.name"]
    assert plan["validation"]["unknown_relationships"] == []
    assert sp.invented_schema_objects(plan) == []
    assert "not listed in RELATIONSHIPS" in " ".join(sp.validation_warnings(plan))


def test_unparseable_relationship_text_is_not_trusted(index):
    plan = _norm({"required_relationships": ["orders joined to payments somehow"]}, index)
    assert plan["required_relationships"] == []
    assert plan["validation"]["unverified_relationships"] == ["orders joined to payments somehow"]


def test_relationship_index_covers_curated_declared_and_inferred_tiers(monkeypatch):
    curated = schema_relationships.Relationship("orders", "coupon_code", "coupons", "code", "n", "s")
    monkeypatch.setattr(schema_relationships, "CURATED_RELATIONSHIPS", [curated])
    idx = sp.build_relationship_index(FKS, TABLES, PKS)
    assert idx.knows(("orders", "coupon_code"), ("coupons", "code"))              # curated
    assert idx.knows(("order_items", "order_id"), ("orders", "id"))               # declared
    assert idx.knows(("orders", "id"), ("order_items", "order_id"))               # either direction
    inferred = sp.build_relationship_index([], TABLES, PKS)
    assert inferred.knows(("payments", "order_id"), ("orders", "id"))             # naming convention


def test_with_no_known_relationships_at_all_nothing_is_judged_unverified():
    plan = _norm({"required_relationships": ["customers.name -> products.name"]}, sp.RelationshipIndex({}, []))
    assert plan["required_relationships"] == ["customers.name -> products.name"]


# ---- metric source / aggregation / grouping ------------------------------

def test_metric_source_may_be_several_columns_or_an_expression(index):
    plan = _norm({"metrics": [
        {"name": "sales", "aggregation": "COUNT", "source": "orders.status, orders.total"},
        {"name": "ratio", "aggregation": "RATIO", "source": "returns.refund_amount / orders.total"},
    ]}, index)
    assert [m["source"] for m in plan["metrics"]] == ["orders.status, orders.total", "returns.refund_amount / orders.total"]
    assert plan["validation"]["invalid_metric_sources"] == []


def test_one_bad_reference_inside_an_expression_invalidates_that_source(index):
    plan = _norm({"metrics": [{"name": "r", "aggregation": "RATIO", "source": "returns.refund_amount / orders.nope"}]}, index)
    assert plan["metrics"][0]["source"] is None
    assert plan["validation"]["invalid_metric_sources"] == ["orders.nope"]


def test_an_invalid_aggregation_is_neutralised_and_recorded(index):
    plan = _norm({"metrics": [{"name": "m", "aggregation": "PERCENTILE_99", "source": "orders.total"}]}, index)
    assert plan["metrics"][0]["aggregation"] == "NONE"
    assert plan["validation"]["invalid_aggregations"] == ["m: PERCENTILE_99"]


def test_count_distinct_spellings_are_accepted(index):
    for spelling in ("count distinct", "COUNT-DISTINCT", "count_distinct"):
        plan = _norm({"metrics": [{"name": "m", "aggregation": spelling, "source": "orders.customer_id"}]}, index)
        assert plan["metrics"][0]["aggregation"] == "COUNT_DISTINCT", spelling


def test_sum_of_a_column_the_schema_types_as_text_or_date_is_rejected(index):
    plan = _norm({"metrics": [
        {"name": "a", "aggregation": "SUM", "source": "orders.status"},
        {"name": "b", "aggregation": "AVG", "source": "orders.placed_on"},
        {"name": "c", "aggregation": "SUM", "source": "orders.total"},
        {"name": "d", "aggregation": "MAX", "source": "orders.placed_on"},
    ]}, index)
    assert [m["aggregation"] for m in plan["metrics"]] == ["NONE", "NONE", "SUM", "MAX"]
    assert len(plan["validation"]["invalid_aggregations"]) == 2


def test_an_unknown_column_type_is_never_treated_as_non_numeric(index):
    plan = _norm({"metrics": [{"name": "m", "aggregation": "SUM", "source": "orders.customer_id"}]}, index)
    assert plan["metrics"][0]["aggregation"] == "SUM"


def test_a_summed_metric_with_no_source_and_no_definition_is_flagged(index):
    plan = _norm({"metrics": [{"name": "loyalty score", "aggregation": "SUM"},
                              {"name": "orders", "aggregation": "COUNT"},
                              {"name": "revenue", "aggregation": "SUM", "definition": "documented rule X"}]}, index)
    assert plan["validation"]["metrics_without_source"] == ["loyalty score"]
    text = " ".join(sp.validation_warnings(plan))
    assert "loyalty score" in text and "NO_QUERY" in text


def test_a_grouping_that_matches_nothing_in_the_schema_is_flagged_but_kept(index):
    plan = _norm({"dimensions": ["product", "region", "vibes"]}, index)
    assert plan["dimensions"] == ["product", "region", "vibes"]
    assert plan["validation"]["unmatched_dimensions"] == ["vibes"]


def test_a_qualified_filter_column_that_does_not_exist_is_dropped_as_invented(index):
    plan = _norm({"filters": [
        {"field": "orders.no_such_column", "operator": "=", "value": "1"},
        {"field": "orders.status", "operator": "=", "value": "paid"},
    ]}, index)
    assert [f["field"] for f in plan["filters"]] == ["orders.status"]
    assert plan["validation"]["unknown_filter_fields"] == ["orders.no_such_column"]
    assert sp.invented_schema_objects(plan) == ["orders.no_such_column"]


def test_a_bare_filter_label_is_a_condition_description_not_an_invented_column(index):
    # seen live: the planner wrote a filter on "conversion_condition" - a label for a
    # business rule's condition. Kept, reported to SQL generation, NOT counted as invented.
    plan = _norm({"filters": [
        {"field": "Meta Ads", "operator": "=", "value": "x"},
        {"field": "conversion_condition", "operator": "=", "value": "true"},
        {"field": "status", "operator": "=", "value": "paid"},
    ]}, index)
    assert [f["field"] for f in plan["filters"]] == ["Meta Ads", "conversion_condition", "status"]
    assert plan["validation"]["unmatched_filter_fields"] == ["conversion_condition"]
    assert sp.invented_schema_objects(plan) == []
    text = " ".join(sp.validation_warnings(plan))
    assert "conversion_condition" in text and "not columns" in text and "NO_QUERY" in text


def test_a_blocked_bare_filter_column_is_still_dropped(index):
    tables = {**TABLES, "customers": TABLES["customers"] + ["phone"]}
    plan = _norm({"filters": [{"field": "phone", "operator": "=", "value": "1"}]}, index, blocked={"phone"}, tables=tables)
    assert plan["filters"] == [] and plan["validation"]["blocked_columns_dropped"] == ["phone"]


def test_business_rule_names_the_plan_cites_must_exist(index):
    plan = _norm({"applied_business_rules": ["real_rule", "made_up_rule"]}, index, rule_names=["real_rule"])
    assert plan["applied_business_rules"] == ["real_rule"]
    assert plan["validation"]["unknown_rules"] == ["made_up_rule"]
    assert "made_up_rule" in sp.invented_schema_objects(plan)


def test_a_minimal_planner_reply_with_omitted_keys_still_normalises():
    # the prompt asks the model to omit empty keys (shorter output, less latency)
    plan = sp.normalize_plan(sp.parse_plan_json('{"answerable":true,"intent":"count","confidence":"high"}'), set(TABLES), TABLES, set())
    assert plan["intent"] == "count" and plan["confidence"] == "high" and plan["answerable"] is True
    assert plan["metrics"] == [] and plan["risks"] == [] and plan["validation"]["unknown_tables"] == []


def test_the_planner_prompt_asks_for_compact_json_with_omitted_empty_keys():
    prompt = sp.build_plan_prompt("q", "Table t(a INTEGER)")
    assert "compact JSON object on a single line" in prompt and "OMIT every other key" in prompt


# ===========================================================================
# 8/9. Ambiguity, refusal, documented definitions
# ===========================================================================

def _ambiguous(text, **over):
    return _norm({"intent": "ranking", "confidence": "low", "ambiguities": [text], **over})


def test_two_possible_revenue_columns_with_no_documented_rule_ask_the_user():
    plan = _ambiguous("Revenue could be orders.total or payments.paid_amount")
    resolved = sp.apply_documented_definitions(plan, [])
    decision, text = sp.decide(resolved, set(TABLES), TABLES)
    assert decision == sp.DECISION_CLARIFY
    assert "orders.total" in text and "payments.paid_amount" in text


def test_the_same_ambiguity_is_resolved_when_an_applied_rule_documents_one_column():
    rule = _rule("revenue_is_collected_payments", {"payments", "orders"},
                 rule="Revenue means money actually collected: payments.paid_amount.", sql_hint="SUM(payments.paid_amount)")
    plan = _ambiguous("Revenue could be orders.total or payments.paid_amount", applied_business_rules=["revenue_is_collected_payments"])
    resolved = sp.apply_documented_definitions(_norm({**_raw_of(plan)}, rule_names=["revenue_is_collected_payments"]), [rule])
    assert resolved["ambiguities"] == [] and resolved["confidence"] == "medium"
    assert any("payments.paid_amount is the documented definition" in a for a in resolved["assumptions"])
    assert sp.decide(resolved, set(TABLES), TABLES)[0] == sp.DECISION_PROCEED


def _raw_of(plan):
    return {k: v for k, v in plan.items() if k != "validation"}


def test_resolution_does_not_mutate_the_shared_cached_plan():
    rule = _rule("r", {"payments"}, rule="use payments.paid_amount", sql_hint="")
    plan = _norm({"confidence": "low", "ambiguities": ["orders.total or payments.paid_amount"], "applied_business_rules": ["r"]}, rule_names=["r"])
    before = json.dumps(plan, sort_keys=True)
    resolved = sp.apply_documented_definitions(plan, [rule])
    assert json.dumps(plan, sort_keys=True) == before and resolved is not plan and resolved["ambiguities"] == []


def test_a_rule_that_documents_both_candidates_does_not_settle_the_ambiguity():
    rule = _rule("both", {"payments", "orders"}, rule="orders.total is billed value; payments.paid_amount is collected value.")
    plan = _norm({"confidence": "low", "ambiguities": ["orders.total or payments.paid_amount"], "applied_business_rules": ["both"]}, rule_names=["both"])
    assert sp.apply_documented_definitions(plan, [rule])["ambiguities"] == plan["ambiguities"]


def test_a_rule_that_documents_neither_candidate_does_not_settle_it():
    rule = _rule("unrelated", {"orders"}, rule="Exclude test orders.")
    plan = _norm({"confidence": "low", "ambiguities": ["orders.total or payments.paid_amount"], "applied_business_rules": ["unrelated"]}, rule_names=["unrelated"])
    resolved = sp.apply_documented_definitions(plan, [rule])
    assert resolved["ambiguities"] and sp.decide(resolved, set(TABLES), TABLES)[0] == sp.DECISION_CLARIFY


def test_a_rule_the_plan_did_not_apply_is_never_used_to_settle_an_ambiguity():
    rule = _rule("documented", {"payments"}, rule="use payments.paid_amount")
    plan = _norm({"confidence": "low", "ambiguities": ["orders.total or payments.paid_amount"]})
    assert sp.apply_documented_definitions(plan, [rule])["ambiguities"] == plan["ambiguities"]


def test_an_ambiguity_without_two_named_candidates_is_never_auto_resolved():
    rule = _rule("r", {"payments"}, rule="payments.paid_amount is revenue")
    plan = _norm({"confidence": "low", "ambiguities": ["the word 'best' could mean many things"], "applied_business_rules": ["r"]}, rule_names=["r"])
    assert sp.apply_documented_definitions(plan, [rule])["ambiguities"] == plan["ambiguities"]


def test_two_possible_date_columns_ask_the_user():
    plan = _ambiguous("'this month' could use orders.created_at or orders.placed_on")
    assert sp.decide(plan, set(TABLES), TABLES)[0] == sp.DECISION_CLARIFY


def test_an_ambiguous_business_definition_asks_the_user():
    plan = _ambiguous("'active customer' is not defined anywhere in the rules")
    decision, text = sp.decide(plan, set(TABLES), TABLES)
    assert decision == sp.DECISION_CLARIFY and "active customer" in text


def test_missing_metric_is_refused_not_invented():
    plan = _norm({"answerable": False, "unanswerable_reason": "the schema has no loyalty points anywhere",
                  "missing_data": [{"kind": "definition", "name": "loyalty points", "reason": "not defined"}]})
    decision, text = sp.decide(plan, set(TABLES), TABLES)
    assert decision == sp.DECISION_UNSUPPORTED and "loyalty points" in text


def test_missing_table_is_refused():
    plan = _norm({"answerable": False, "unanswerable_reason": "no supplier data",
                  "missing_data": [{"kind": "table", "name": "suppliers", "reason": "no such table"}]})
    assert sp.decide(plan, set(TABLES), TABLES)[0] == sp.DECISION_UNSUPPORTED


def test_unsupported_attribution_is_refused():
    plan = _norm({"answerable": False, "unanswerable_reason": "orders cannot be attributed to a campaign",
                  "missing_data": [{"kind": "attribution", "name": "order -> campaign", "reason": "no linking key"}]})
    assert sp.decide(plan, set(TABLES), TABLES)[0] == sp.DECISION_UNSUPPORTED


def test_pipeline_documented_definition_lets_the_question_proceed_without_asking(monkeypatch):
    rule = _rule("revenue_is_collected_payments", {"payments"},
                 rule="Revenue means money collected: payments.paid_amount.", sql_hint="SUM(payments.paid_amount)")
    monkeypatch.setattr(business_rules, "BUSINESS_RULES", [rule])
    plan = _base_plan(confidence="low", applied_business_rules=["revenue_is_collected_payments"],
                      ambiguities=["Revenue could be orders.total or payments.paid_amount"])
    rec = Recorder(plan=plan)
    _setup(monkeypatch, rec)
    result = _ask("which product has the highest revenue?")
    assert len(rec.sql_prompts) == 1, "should have proceeded to SQL, not asked"
    assert "payments.paid_amount is the documented definition" in rec.sql_prompts[0]
    assert "Before I run this" not in result["answer"]


def test_pipeline_unresolved_ambiguity_still_writes_no_sql(monkeypatch):
    monkeypatch.setattr(business_rules, "BUSINESS_RULES", [])
    plan = _base_plan(confidence="low", ambiguities=["Revenue could be orders.total or payments.paid_amount"])
    rec = Recorder(plan=plan)
    _setup(monkeypatch, rec)
    result = _ask("which product has the highest revenue?")
    assert rec.sql_prompts == [] and "orders.total" in result["answer"]


# ===========================================================================
# 4/10. Business-rule retrieval
# ===========================================================================

ALLOWED = set(TABLES)


MENTIONS_PAYMENTS = [{"name": "collected", "aggregation": "SUM", "source": "payments.paid_amount"}]


def test_an_applied_narrow_rule_pulls_in_the_tables_it_needs():
    rule = _rule("collected_revenue", {"payments", "orders"})
    plan = _norm({"required_tables": ["orders"], "metrics": MENTIONS_PAYMENTS, "applied_business_rules": ["collected_revenue"]},
                 rule_names=["collected_revenue"])
    assert sp.tables_to_add(plan, ["orders", "payments"], ALLOWED, rules=[rule]) == []   # everything the rule needs is already selected
    assert sp.tables_to_add(plan, ["customers"], ALLOWED, rules=[rule]) == ["orders", "payments"]


def test_a_rule_table_the_plan_never_mentions_is_not_dragged_in():
    # seen live: applying a 3-table payment rule to a coach question must not add an unrelated ad-spend table
    rule = _rule("collected_revenue", {"payments", "orders", "shipments"})
    plan = _norm({"required_tables": ["orders"], "metrics": MENTIONS_PAYMENTS, "applied_business_rules": ["collected_revenue"]},
                 rule_names=["collected_revenue"])
    assert sp.tables_to_add(plan, ["orders"], ALLOWED, rules=[rule]) == ["payments"]      # mentioned -> pulled; shipments is not


def test_mention_is_a_whole_word_match_not_a_substring():
    rule = _rule("r", {"payments"})
    plan = _norm({"metrics": [{"name": "prepayments_total", "aggregation": "SUM", "source": "orders.total"}],
                  "applied_business_rules": ["r"]}, rule_names=["r"])
    assert sp.tables_to_add(plan, [], ALLOWED, rules=[rule]) == []


def test_a_broad_cross_cutting_rule_does_not_drag_all_its_tables_in():
    broad = _rule("exclude_test_data", set(TABLES))   # 7 tables
    plan = _norm({"applied_business_rules": ["exclude_test_data"]}, rule_names=["exclude_test_data"])
    assert sp.tables_to_add(plan, [], ALLOWED, rules=[broad]) == []
    assert len(broad.tables) > sp.MAX_RULE_TABLES_TO_PULL


def test_rule_tables_outside_the_allowlist_are_never_pulled():
    rule = _rule("r", {"payments", "secret_ledger"})
    plan = _norm({"metrics": [{"name": "m", "definition": "payments and the secret_ledger"}], "applied_business_rules": ["r"]}, rule_names=["r"])
    assert sp.tables_to_add(plan, [], ALLOWED, rules=[rule]) == ["payments"]


def test_plan_tables_come_before_rule_tables_and_everything_is_bounded():
    rule = _rule("r", {"payments", "shipments", "returns", "customers"})
    plan = _norm({"required_tables": ["products", "order_items"], "applied_business_rules": ["r"],
                  "aggregation_grain": "payments shipments returns customers"}, rule_names=["r"])
    got = sp.tables_to_add(plan, [], ALLOWED, rules=[rule])
    assert got[:2] == ["products", "order_items"] and len(got) <= sp.MAX_PLAN_EXTRA_TABLES


def test_without_rules_only_the_plans_own_tables_are_added():
    plan = _norm({"required_tables": ["products"], "applied_business_rules": ["r"]})
    assert sp.tables_to_add(plan, [], ALLOWED) == ["products"]


def test_pipeline_applying_a_rule_brings_its_missing_table_into_sql_generation(monkeypatch):
    rule = _rule("collected_revenue", {"payments", "orders"}, rule="Revenue is payments.paid_amount", sql_hint="SUM(paid_amount)")
    monkeypatch.setattr(business_rules, "BUSINESS_RULES", [rule])
    # the planner cites the rule but forgets to list `payments` as a required table
    # ...but does mention it in the metric it defines
    plan = _base_plan(required_tables=["orders"], required_columns=["orders.created_at"], applied_business_rules=["collected_revenue"],
                      metrics=[{"name": "revenue", "aggregation": "SUM", "source": "payments.paid_amount"}])
    rec = Recorder(plan=plan)
    _setup(monkeypatch, rec)
    result = _ask("which product has the highest revenue?")
    assert "Table payments(" in rec.sql_prompts[0]
    assert "payments" in result["plan"]["required_tables"]
    assert "collected_revenue" in result["plan"]["applied_business_rules"]


def test_the_shared_cached_plan_is_not_mutated_by_rule_expansion(monkeypatch):
    rule = _rule("collected_revenue", {"payments", "orders"})
    monkeypatch.setattr(business_rules, "BUSINESS_RULES", [rule])
    rec = Recorder(plan=_base_plan(required_tables=["orders"], required_columns=[], applied_business_rules=["collected_revenue"],
                                   metrics=[{"name": "revenue", "aggregation": "SUM", "source": "payments.paid_amount"}]))
    _setup(monkeypatch, rec)
    _ask("which product has the highest revenue?")
    cached = next(iter(sp._plan_cache.values()))["plan"]
    assert cached["required_tables"] == ["orders"]


# ===========================================================================
# 5/12. Join-fan-out protection
# ===========================================================================

def _plan_over(tables, metrics=None):
    return {"required_tables": tables, "metrics": metrics or [], "risks": [], "applied_business_rules": []}


def test_two_child_tables_of_the_same_parent_are_detected_as_fan_out(index):
    risks = sp.detect_schema_fanout(_plan_over(["orders", "order_items", "payments"]), index)
    assert len(risks) == 1 and risks[0]["type"] == "fan_out" and risks[0]["source"] == "schema"
    assert "order_items" in risks[0]["note"] and "payments" in risks[0]["note"] and "orders" in risks[0]["note"]


def test_a_single_child_join_is_not_fan_out(index):
    assert sp.detect_schema_fanout(_plan_over(["orders", "order_items"]), index) == []
    assert sp.detect_schema_fanout(_plan_over(["orders", "customers"]), index) == []


def test_summing_a_parent_column_after_joining_its_child_is_detected(index):
    plan = _plan_over(["orders", "order_items"], [{"name": "revenue", "aggregation": "SUM", "source": "orders.total"}])
    risks = sp.detect_schema_fanout(plan, index)
    assert len(risks) == 1 and "SUM(orders.total)" in risks[0]["note"] and "order_items" in risks[0]["note"]


def test_counting_or_summing_the_child_itself_is_not_flagged_by_the_metric_rule(index):
    plan = _plan_over(["orders", "order_items"], [{"name": "items", "aggregation": "SUM", "source": "order_items.line_total"}])
    assert sp.detect_schema_fanout(plan, index) == []


def test_a_join_onto_a_non_primary_key_is_never_claimed_to_be_one_to_many(monkeypatch):
    rel = schema_relationships.Relationship("payments", "phone", "leads", "phone", "n", "s")
    monkeypatch.setattr(schema_relationships, "CURATED_RELATIONSHIPS", [rel])
    idx = sp.build_relationship_index([], {"payments": ["phone"], "leads": ["phone"], "calls": ["phone"]}, {"leads": ["id"]})
    assert idx.edges == [] and idx.knows(("payments", "phone"), ("leads", "phone"))


def test_a_composite_primary_key_target_is_not_treated_as_the_one_side():
    idx = sp.build_relationship_index([("a", "x", "b", "x")], {"a": ["x"], "b": ["x", "y"]}, {"b": ["x", "y"]})
    assert idx.edges == []


def test_a_detected_fanout_gets_the_matching_documented_rule_as_its_mitigation(index, monkeypatch):
    recipe = _rule("orders_children_pre_aggregation", {"orders", "order_items", "payments"},
                   rule="Never join order_items and payments to orders together - that multiplies rows (fan-out); pre-aggregate each first.",
                   sql_hint="WITH oi AS (SELECT order_id, SUM(line_total) t FROM order_items GROUP BY order_id) ...")
    plan = _norm(_base_plan(required_tables=["orders", "order_items", "payments"], required_relationships=[]), index)
    monkeypatch.setattr(business_rules, "BUSINESS_RULES", [recipe])   # the section reads the active profile's rules
    sp.enrich_risks(plan, index, [recipe])
    fanouts = [r for r in plan["risks"] if r["type"] == "fan_out"]
    assert len(fanouts) == 1 and "orders_children_pre_aggregation" in fanouts[0]["mitigation"]
    assert "orders_children_pre_aggregation" in plan["applied_business_rules"]
    section = sp.plan_to_sql_prompt_section(plan, list(plan["required_tables"]))
    assert "RISK fan_out" in section and "orders_children_pre_aggregation" in section
    assert "JOIN-GRAIN RULES THAT APPLY" in section


def test_without_a_documented_rule_the_mitigation_is_the_concrete_pre_aggregation_step(index):
    plan = _norm(_base_plan(required_tables=["orders", "order_items", "payments"], required_relationships=[]), index)
    sp.enrich_risks(plan, index, [])
    risk = next(r for r in plan["risks"] if r["type"] == "fan_out")
    assert "pre-aggregate each child table" in risk["mitigation"]


def test_a_risk_the_planner_already_flagged_is_not_duplicated_but_gets_a_mitigation(index):
    plan = _norm(_base_plan(required_tables=["orders", "order_items", "payments"], required_relationships=[],
                            risks=[{"type": "fan_out", "note": "planner saw it", "mitigation": ""}]), index)
    sp.enrich_risks(plan, index, [])
    fanouts = [r for r in plan["risks"] if r["type"] == "fan_out"]
    assert len(fanouts) == 1 and fanouts[0]["note"] == "planner saw it" and fanouts[0]["mitigation"]


def test_a_mitigation_the_planner_wrote_is_left_alone(index):
    plan = _norm(_base_plan(risks=[{"type": "many_to_many", "note": "n", "mitigation": "my own plan"}]), index)
    sp.enrich_risks(plan, index, [])
    assert next(r for r in plan["risks"] if r["type"] == "many_to_many")["mitigation"] == "my own plan"


def test_the_bundled_ad_spend_recipe_is_attached_for_daily_rows_plus_leads():
    # daily ad rows + campaign leads: the profile's own chasm-trap rule
    tables = ["meta_ad_daily", "leads"]
    plan = sp.normalize_plan({"required_tables": tables, "risks": [{"type": "fan_out", "note": "daily rows x leads", "mitigation": ""}]},
                             set(tables), {t: ["id"] for t in tables}, set())
    sp.enrich_risks(plan, sp.RelationshipIndex({}, []), business_rules.BUSINESS_RULES)
    risk = plan["risks"][0]
    assert "meta_ad_daily_leads_chasm_trap_prevention" in risk["mitigation"]
    assert "meta_ad_daily_leads_chasm_trap_prevention" in plan["applied_business_rules"]


def test_end_to_end_the_generic_schema_fanout_reaches_the_cached_plan_and_the_sql_prompt(monkeypatch):
    monkeypatch.setattr(business_rules, "BUSINESS_RULES", [])
    plan = _base_plan(required_tables=["orders", "order_items", "payments"], required_relationships=[],
                      metrics=[{"name": "paid", "aggregation": "SUM", "source": "payments.paid_amount"}])
    rec = Recorder(plan=plan)
    _setup(monkeypatch, rec)
    result = _ask("which product has the highest revenue?")
    assert any(r["type"] == "fan_out" for r in result["plan"]["risks"])
    assert "RISK fan_out" in rec.sql_prompts[0] and "pre-aggregate" in rec.sql_prompts[0]


# ===========================================================================
# 13-15. Schema changes and the plan cache
# ===========================================================================

def _create(question, plan, fingerprint, tables, calls=None):
    async def gen(prompt, thinking_budget=None):
        if calls is not None:
            calls.append(prompt)
        return json.dumps(plan)
    return _run(sp.create_plan(question, _description(tables), gen, fingerprint, set(tables), tables, set(),
                               declared_fks=FKS, primary_keys=PKS, rules=[]))


def test_a_new_column_invalidates_the_plan_that_could_not_use_it():
    q = "which product has the highest discounted revenue?"
    plan = {"intent": "ranking", "confidence": "high", "required_columns": ["orders.discount_amount", "orders.amount"]}
    calls = []
    before, _ = _create(q, plan, "fp-orders-amount", TABLES, calls)
    assert before["required_columns"] == ["orders.amount"]
    assert "orders.discount_amount" in before["validation"]["unknown_columns"]

    tables_after = {**TABLES, "orders": TABLES["orders"] + ["discount_amount"]}
    after, source = _create(q, plan, "fp-orders-amount-discount", tables_after, calls)
    assert source == "gemini" and len(calls) == 2, "the old plan must not be reused after the schema changed"
    assert after["required_columns"] == ["orders.discount_amount", "orders.amount"]
    assert "discount_amount" in calls[1]   # the planner's prompt carried the refreshed schema
    assert after["validation"]["unknown_columns"] == []


def test_a_new_table_invalidates_the_plan_and_becomes_usable():
    q = "which product has the highest revenue after discounts?"
    plan = {"intent": "ranking", "confidence": "high", "required_tables": ["products", "discounts"]}
    calls = []
    before, _ = _create(q, plan, "fp1", TABLES, calls)
    assert before["required_tables"] == ["products"] and "discounts" in before["validation"]["unknown_tables"]

    tables_after = {**TABLES, "discounts": ["id", "order_id", "amount"]}
    after, source = _create(q, plan, "fp2", tables_after, calls)
    assert source == "gemini" and after["required_tables"] == ["products", "discounts"]
    assert len(calls) == 2


def test_the_plan_is_reused_while_the_fingerprint_is_unchanged():
    plan = {"intent": "ranking", "confidence": "high", "required_tables": ["products"]}
    calls = []
    _create("which product has the highest revenue?", plan, "fp1", TABLES, calls)
    _, source = _create("which product has the highest revenue?", plan, "fp1", TABLES, calls)
    assert source == "cache" and len(calls) == 1


def test_pipeline_schema_change_replans_and_the_planner_sees_the_new_column(monkeypatch):
    rec = Recorder(plan=_base_plan(required_columns=["orders.discount_amount"]))
    _setup(monkeypatch, rec, fingerprint="fp1")
    q = "which product has the highest discounted revenue?"
    first = _ask(q)
    assert "orders.discount_amount" in first["plan"]["validation"]["unknown_columns"]

    dqs._query_cache.clear()
    tables_after = {**TABLES, "orders": TABLES["orders"] + ["discount_amount"]}
    PKS_BACKUP = dict(PKS)
    _setup(monkeypatch, rec, fingerprint="fp2", tables=tables_after)
    second = _ask(q)
    assert len(rec.plan_prompts) == 2 and "discount_amount" in rec.plan_prompts[1]
    assert second["plan"]["validation"]["unknown_columns"] == [] and "orders.discount_amount" in second["plan"]["required_columns"]
    assert PKS == PKS_BACKUP


def test_pipeline_new_table_is_available_after_the_fingerprint_changes(monkeypatch):
    rec = Recorder(plan=_base_plan(required_tables=["products", "discounts"], required_columns=[]))
    _setup(monkeypatch, rec, fingerprint="fp1")
    q = "which product has the highest revenue?"
    _ask(q)
    dqs._query_cache.clear()
    PKS["discounts"] = ["id"]
    try:
        tables_after = {**TABLES, "discounts": ["id", "order_id", "amount"]}
        _setup(monkeypatch, rec, fingerprint="fp2", tables=tables_after)
        second = _ask(q)
    finally:
        PKS.pop("discounts", None)
    assert "discounts" in second["plan"]["required_tables"]
    assert "Table discounts(" in rec.sql_prompts[-1]


def test_a_profile_edit_invalidates_the_plan_cache(monkeypatch):
    plan = {"intent": "ranking", "confidence": "high"}
    calls = []
    _create("q one", plan, "fp1", TABLES, calls)
    real = schema_profiles.get_active_profile()
    monkeypatch.setattr(schema_profiles, "get_active_profile", lambda: {**real, "business_rules": []})
    _, source = _create("q one", plan, "fp1", TABLES, calls)
    assert source == "gemini"


# ===========================================================================
# 8. The planner stays database-agnostic
# ===========================================================================

def test_no_database_specific_names_appear_in_the_generic_planner_or_validator():
    # database-specific IDENTIFIERS (tables/columns/product names). Ordinary
    # English concept words such as "payment collected" in a routing regex are
    # generic analytics vocabulary, not a table reference, so they are allowed.
    forbidden_words = ["meta_ad_daily", "af_ads", "af_spend", "af_campaigns", "utm_", "vsl", "hc_status", "razorpay", "pramo"]
    # ("users"/"customers" etc. are generic grouping words, so only VSL-only table names count as identifiers)
    identifier_re = re.compile(r"""["'](?:leads|payments|call_notes)["']|\b(?:leads|payments|call_notes)\.[a-z_]+""")
    for name in ("semantic_planner.py", "result_validation.py"):
        source = (Path(__file__).resolve().parent.parent / "services" / name).read_text(encoding="utf-8").lower()
        for word in forbidden_words:
            assert word not in source, f"{name} hard-codes {word!r}"
        assert not identifier_re.search(source), f"{name} references a VSL table as an identifier: {identifier_re.search(source).group(0)!r}"


def test_a_completely_different_domain_plans_with_no_profile_at_all(monkeypatch):
    monkeypatch.setattr(business_rules, "BUSINESS_RULES", [])
    monkeypatch.setattr(schema_relationships, "CURATED_RELATIONSHIPS", [])
    rec = Recorder(plan=_base_plan())
    _setup(monkeypatch, rec)
    result = _ask("Which product generated the highest revenue last month?")
    assert result["plan"]["required_tables"] == ["products", "order_items", "orders"]
    assert result["plan"]["validation"]["unknown_tables"] == []


# ===========================================================================
# 11. Performance: no repeated work between requests
# ===========================================================================

def test_profile_digest_is_computed_once_per_profile_object(monkeypatch):
    profile = {"business_rules": [], "relationships": []}
    calls = []
    monkeypatch.setattr(schema_profiles, "get_active_profile", lambda: calls.append(1) or profile)
    sp._digest_memo.update({"profile": None, "digest": None})
    dumps = sp.json.dumps
    counter = []
    monkeypatch.setattr(sp.json, "dumps", lambda *a, **k: counter.append(1) or dumps(*a, **k))
    first = sp.context_version()
    second = sp.context_version()
    assert first == second and len(counter) == 1
    monkeypatch.setattr(schema_profiles, "get_active_profile", lambda: {"business_rules": [1], "relationships": []})
    assert sp.context_version() != first


def test_relationship_index_is_built_once_per_schema_version(monkeypatch):
    built = []
    real = sp.build_relationship_index
    monkeypatch.setattr(sp, "build_relationship_index", lambda *a, **k: built.append(1) or real(*a, **k))
    plan = {"intent": "ranking", "confidence": "high"}
    for q in ("which product has the highest revenue?", "which customer has the highest revenue?", "which region has the highest revenue?"):
        _create(q, plan, "fp-same", TABLES)
    assert len(built) == 1
    _create("which category has the highest revenue?", plan, "fp-new", TABLES)
    assert len(built) == 2


def test_a_cached_plan_skips_all_planning_work(monkeypatch):
    built = []
    real = sp.build_relationship_index
    plan = {"intent": "ranking", "confidence": "high"}
    _create("which product has the highest revenue?", plan, "fp1", TABLES)
    monkeypatch.setattr(sp, "build_relationship_index", lambda *a, **k: built.append(1) or real(*a, **k))
    _create("which product has the highest revenue?", plan, "fp1", TABLES)
    assert built == []


# ===========================================================================
# 6/17/18. Result validation
# ===========================================================================

def _codes(rows, plan=None):
    return [i.code for i in rv.validate_result(rows, plan)]


def test_clearly_invalid_results_are_caught():
    assert _codes([{"lead_count": -2}]) == ["negative_count"]
    assert _codes([{"conversion_rate": 180}]) == ["percent_over_100"]
    assert _codes([{"conversion_rate": -5}]) == ["negative_percent"]
    assert _codes([{"ratio": float("inf")}]) == ["non_finite"]


def test_shares_of_a_total_that_add_past_100_are_warned_not_blocked():
    issues = rv.validate_result([{"source": "a", "percent_of_total": 70}, {"source": "b", "percent_of_total": 60}])
    assert [(i.code, i.severity) for i in issues] == [("shares_over_100", rv.WARN)]


def test_shares_that_add_up_to_exactly_100_are_fine():
    assert _codes([{"source": "a", "percent_of_total": 60.5}, {"source": "b", "percent_of_total": 39.5}]) == []


def test_asking_for_one_result_and_getting_many_is_warned():
    rows = [{"campaign": "A", "roas": 3}, {"campaign": "B", "roas": 2}]
    assert _codes(rows, {"intent": "ranking", "limit": 1, "dimensions": ["campaign"]}) == ["more_rows_than_requested"]
    assert _codes(rows[:1], {"intent": "ranking", "limit": 1}) == []
    assert _codes(rows, {"intent": "ranking", "limit": 5}) == []


def test_duplicate_numeric_only_rows_are_ordinary_not_a_bug():
    assert _codes([{"n": 5}, {"n": 5}, {"n": 5}], {"intent": "aggregate", "dimensions": ["day"]}) == []


def test_identical_rows_with_an_identifying_value_are_still_warned():
    rows = [{"campaign": "A", "spend": 10}, {"campaign": "A", "spend": 10}]
    assert _codes(rows, {"intent": "ranking", "dimensions": ["campaign"]}) == ["duplicate_rows"]


@pytest.mark.parametrize("rows", [
    [{"revenue": -120}],                                  # net of refunds
    [{"cost_per_lead": 0}],
    [{"roas": 0.21}],
    [{"conversion_rate": 100}],
    [{"percent_change": 400}],                            # growth can exceed 100%
    [{"campaign": "A", "leads": 0}, {"campaign": "B", "leads": 12}],
    [{"name": "x", "amount": None}],
    [{"lead_count": 0}],
    [{"campaign": "A", "spend": 1}, {"campaign": "B", "spend": 1}],   # equal values, different groups
])
def test_legitimate_results_are_never_rejected(rows):
    assert _codes(rows, {"intent": "ranking", "dimensions": ["campaign"]}) == []


# ===========================================================================
# 16. Golden file stays consistent with the planner's routing
# ===========================================================================

def test_the_golden_set_still_routes_as_intended():
    golden = json.loads((Path(__file__).resolve().parent.parent / "eval" / "golden_questions" / "vsl_staging.json").read_text(encoding="utf-8"))
    routed = {e["question"]: bool(sp.complexity_reasons(e["question"])) for e in golden["questions"]}
    assert routed["How many leads came today?"] is False
    assert routed["What is the total payment collected this month?"] is False
    assert routed["how many leads did ad AD021 generate?"] is False
    assert routed["which campaign has the best ROAS?"] is True
    assert routed["what is the cost per lead by campaign?"] is True
    assert routed["top 3 adds based on high roas and more sale count ?"] is True



# ===========================================================================
# Planner-output robustness (seen live: compact JSON with a dropped key quote)
# ===========================================================================

LIVE_GLITCH = (
    '{"answerable":true,"intent":"aggregate","required_tables":["leads"],"assumptions":["a"],'
    'risks":[{"type":"ambiguous_definition","note":"n","mitigation":"m"}],"confidence":"high"}'
)


def test_a_dropped_opening_quote_on_a_key_is_repaired_locally():
    plan = sp.parse_plan_json(LIVE_GLITCH)
    assert plan["risks"][0]["type"] == "ambiguous_definition" and plan["confidence"] == "high"


def test_trailing_commas_are_repaired():
    assert sp.parse_plan_json('{"intent":"count","risks":[{"type":"other",}],}')["intent"] == "count"


def test_valid_json_is_never_touched_by_the_repair():
    # a string value that merely LOOKS like the glitch pattern (", x\": ...") is inside valid JSON and must survive
    text = r'{"intent":"count","note":"a, b\": c"}'
    assert sp.parse_plan_json(text) == {"intent": "count", "note": 'a, b": c'}


@pytest.mark.parametrize("raw", ['{"intent": "count", "x": [1, 2', "{intent count}", '{"a": tru}'])
def test_output_that_is_still_broken_after_repair_is_rejected_not_guessed(raw):
    with pytest.raises(sp.PlanParseError):
        sp.parse_plan_json(raw)


def test_a_repaired_plan_flows_through_the_pipeline_with_no_extra_gemini_call(monkeypatch):
    rec = Recorder(plan=_base_plan())
    _setup(monkeypatch, rec)
    original = rec.generate

    async def glitchy(prompt, thinking_budget=None):
        if prompt.startswith("You are a query analyst"):
            rec.plan_prompts.append(prompt)
            return LIVE_GLITCH.replace('"leads"', '"products"')
        return await original(prompt, thinking_budget)

    monkeypatch.setattr(dqs, "generate", glitchy)
    result = _ask("which product has the highest revenue?")
    assert result["plan"]["required_tables"] == ["products"] and len(rec.plan_prompts) == 1
