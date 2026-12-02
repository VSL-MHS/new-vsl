# Tests for two fixes made after checking the same questions in the real chat
# UI (2026-09-30), question: "top 3 adds based on high roas and more sale count ?"
#
#   1. "Sale count" is ambiguous. The UI printed `Sale Count: 0` beside revenue
#      of 398 / 796 / 597. Measured: those three ads have 2 / 4 / 3 PAID leads
#      (the profile's cited payment_success rule) but 0 / 0 / 0 CONVERTED leads
#      (its cited converted rule), because every one of the 1,848 rows in
#      payments is a small booking-type payment (1..199). Both readings are
#      defensible; showing one unlabeled number read as a contradiction. Fixed
#      by a rule that requires both, labeled, plus a wording-gated answer
#      caveat (answer_caveat_trigger_words) so ordinary lead questions never
#      carry it.
#
#   2. The small-sample caveat was written around impressions/clicks, so it did
#      not fire for ratios with a SPEND or LEAD-COUNT denominator: AD002 was
#      ranked first at ROAS 1.63 on spend of 244.92 and 2 paying leads, ahead
#      of AD149 (0.57 on spend of 5,368 and 15 paying leads), with no word
#      about how thin the base was.
#
# Also pinned: the answer-writing prompt must never receive SQL-facing text.
# The first version of the extended rule said "SELECT the denominators" and that
# leaked into the answer prompt (caught by an existing test); rules now carry a
# separate, SQL-free answer_caveat_text.
#
# No Gemini, no database.

import asyncio
from dataclasses import replace
from pathlib import Path

import pytest

from services import business_rules, db_query_service, schema_profiles
from services.schema_retrieval import build_focused_schema

SNAPSHOT = (Path(__file__).resolve().parent.parent / "eval" / "schema_snapshots" / "vsl_staging.txt").read_text(encoding="utf-8")
SALE_QUESTION = "top 3 adds based on high roas and more sale count ?"


def _rule(name):
    return next(r for r in business_rules.BUSINESS_RULES if r.name == name)


def _heading_rendered(name, tables):
    return f"- {name}:" in business_rules.rules_text(tables)


# ---------------------------------------------------------------------
# the wording gate
# ---------------------------------------------------------------------


def test_the_sale_caveat_reaches_the_answer_for_sale_wording():
    text = business_rules.answer_caveats_text({"leads", "payments"}, SALE_QUESTION)
    assert "programme sale" in text and "payment success" in text


@pytest.mark.parametrize("word", ["sale", "sales", "sold", "selling", "Sales", "SOLD"])
def test_every_trigger_word_opens_the_gate_case_insensitively(word):
    assert "programme sale" in business_rules.answer_caveats_text({"leads", "payments"}, f"how many {word} did we get?")


@pytest.mark.parametrize(
    "question",
    [
        "how many leads came today?",
        "what is the total payment collected this month?",
        "which health coach has the most conversions?",
        "how many leads are there in each status?",
        "what is the salesforce integration status?",  # 'salesforce' is not 'sales'
        "show the resale value",                          # 'resale' is not 'sale'
    ],
)
def test_ordinary_questions_never_get_the_sale_caveat(question):
    # The whole reason the gate exists: leads and payments are touched by
    # nearly every question, so an ungated caveat would be added to all of them.
    assert business_rules.answer_caveats_text({"leads", "payments"}, question) == ""


def test_a_gated_rule_is_excluded_when_no_question_is_supplied():
    assert business_rules.answer_caveats_text({"leads", "payments"}) == ""
    assert business_rules.answer_caveats_text({"leads", "payments"}, None) == ""


def test_the_ungated_ad_caveat_ignores_the_question_entirely():
    # No trigger words: behaves exactly as before the gate existed (applies
    # whenever its tables do), with or without a question.
    with_none = business_rules.answer_caveats_text({"meta_ad_daily"})
    assert with_none
    assert with_none == business_rules.answer_caveats_text({"meta_ad_daily"}, "anything at all")


def test_a_question_about_sales_without_the_tables_gets_nothing():
    assert business_rules.answer_caveats_text({"users"}, SALE_QUESTION) == ""


def test_answer_caveat_text_is_preferred_and_rule_is_the_fallback():
    base = _rule("sale_count_needs_a_stated_definition")
    with_override = replace(base, answer_caveat_text="ANSWER-FACING WORDING")
    without_override = replace(base, answer_caveat_text="")
    original = business_rules.BUSINESS_RULES
    try:
        business_rules.BUSINESS_RULES = [with_override]
        assert business_rules.answer_caveats_text({"leads"}, "sales?") == "- ANSWER-FACING WORDING"
        business_rules.BUSINESS_RULES = [without_override]
        assert business_rules.answer_caveats_text({"leads"}, "sales?") == f"- {base.rule}"
    finally:
        business_rules.BUSINESS_RULES = original


# ---------------------------------------------------------------------
# the answer prompt never receives SQL-facing text
# ---------------------------------------------------------------------


def test_every_flagged_rule_supplies_its_own_answer_facing_wording():
    for rule in business_rules.BUSINESS_RULES:
        if rule.answer_caveat:
            assert rule.answer_caveat_text, f"{rule.name} falls back to its SQL-facing text"


def test_no_answer_caveat_mentions_sql_or_any_allowlisted_table():
    # ANSWER_PROMPT tells the model not to discuss SQL, tables or columns.
    # Only identifiers that can never appear in ordinary prose. "leads",
    # "payments" and "users" are also plain English ("paid leads") and are
    # legitimately used as words; af_spend_ads / meta_ad_daily / call_notes
    # are not, so their presence means a table name leaked through.
    allowed = {t for t in schema_profiles.get_active_profile()["allowed_tables"] if "_" in t}
    for rule in business_rules.BUSINESS_RULES:
        if not rule.answer_caveat:
            continue
        words = set(rule.answer_caveat_text.lower().replace("(", " ").replace(")", " ").replace(",", " ").replace("'", " ").split())
        assert not words & allowed, f"{rule.name} names a table: {sorted(words & allowed)}"
        for forbidden in ("select ", "join ", "group by", "column", "hc_data", "utm_"):
            assert forbidden not in rule.answer_caveat_text.lower(), f"{rule.name}: {forbidden!r}"


def test_the_answer_caveat_is_much_shorter_than_the_sql_facing_rule():
    # Passing the whole SQL recipe to the answer step bloated its prompt.
    for rule in business_rules.BUSINESS_RULES:
        if rule.answer_caveat:
            assert len(rule.answer_caveat_text) < len(rule.rule), rule.name


# ---------------------------------------------------------------------
# the rule content
# ---------------------------------------------------------------------


def test_the_sale_rule_records_the_measured_evidence_and_both_readings():
    rule = _rule("sale_count_needs_a_stated_definition")
    assert rule.tables == frozenset({"leads", "payments", "meta_ad_daily"})
    # 2026-10-29: a sale is a programme sale = a converted lead, valued at the coach-typed amount (the app's own definition)
    for expected in ("PROGRAMME SALE", "converted", "payment_date", "paid_amount", "sales (converted leads)"):
        assert expected in rule.rule, expected


def test_the_sale_rule_is_honest_that_its_default_is_a_convention_awaiting_confirmation():
    text = _rule("sale_count_needs_a_stated_definition").rule
    # No longer an unconfirmed convention: it is the app's definition, so the 199 payers are explicitly not sales.
    assert "NOT sales" in text
    assert "never rank ads 'by sales' on paid leads" in text


def test_the_sale_rule_cites_the_same_admin_backend_lines_as_the_rules_it_composes():
    source = _rule("sale_count_needs_a_stated_definition").source
    for cited in ("admin-backend/src/routes/admin.js", "LEAD_CONVERTED", "revenueSql"):
        assert cited in source, cited


def test_the_sale_rule_sql_hint_uses_the_two_cited_definitions():
    hint = _rule("sale_count_needs_a_stated_definition").sql_hint
    assert "converted IS TRUE OR (hc_status = 'done' AND hc_data->>'status' = 'paid')" in hint
    assert "AS sales_converted_leads" in hint and "AS programme_revenue" in hint


def test_the_sale_rule_reaches_the_sql_prompt_for_lead_and_payment_questions_only():
    assert _heading_rendered("sale_count_needs_a_stated_definition", {"leads"})
    assert _heading_rendered("sale_count_needs_a_stated_definition", {"payments"})
    assert not _heading_rendered("sale_count_needs_a_stated_definition", {"users"})


def test_the_small_sample_rule_now_covers_spend_and_lead_count_denominators():
    rule = _rule("ad_performance_ranking_needs_status_and_sample_size_context")
    for expected in ("ROAS", "CPL", "spend", "denominator", "244.92", "2,757.88", "5,368.32"):
        assert expected in rule.rule, expected
    # and its answer-facing wording tells the writer to state the base in words
    answer_side = rule.answer_caveat_text.lower()
    assert "spend" in answer_side and "paying-lead" in answer_side
    assert "impressions" in answer_side  # the original hook/hold-rate coverage is kept


def test_the_original_status_caveat_survives_the_rewrite():
    answer_side = _rule("ad_performance_ranking_needs_status_and_sample_size_context").answer_caveat_text
    assert "PAUSED" in answer_side and "ACTIVE" in answer_side
    assert "unknown or not tracked" in answer_side


# ---------------------------------------------------------------------
# real prompt assembly
# ---------------------------------------------------------------------


@pytest.fixture(autouse=True)
def _reset_query_cache():
    db_query_service._query_cache.clear()
    yield
    db_query_service._query_cache.clear()


_SCHEMA = (
    "Table leads(phone TEXT, utm_content TEXT, paid BOOLEAN, payment_status TEXT)\n"
    "Table payments(id INTEGER, phone TEXT, amount NUMERIC)\n"
    "Table meta_ad_daily(ad_id TEXT, ad_name TEXT, spend NUMERIC)\n"
    "Table af_spend_ads(ad_number TEXT, meta_ad_id TEXT, status TEXT)\n"
)
_TABLES = {"leads", "payments", "meta_ad_daily", "af_spend_ads"}


def _capture(monkeypatch, question):
    monkeypatch.setattr(db_query_service, "get_schema_description", lambda: _SCHEMA)
    monkeypatch.setattr(db_query_service, "get_table_allowlist", lambda: _TABLES)
    captured = {}

    async def fake_generate(prompt, thinking_budget=None):
        return "SELECT 1"

    async def fake_stream(prompt):
        captured["answer"] = prompt
        yield "answer"

    monkeypatch.setattr(db_query_service, "generate", fake_generate)
    monkeypatch.setattr(db_query_service, "generate_stream", fake_stream)
    monkeypatch.setattr(db_query_service, "execute_readonly_query", lambda sql: [{"ad": "AD002", "revenue": 398}])
    asyncio.run(db_query_service.answer_database_question_full(question))
    return captured["answer"]


def test_a_sales_question_builds_an_answer_prompt_carrying_both_labels(monkeypatch):
    prompt = _capture(monkeypatch, SALE_QUESTION)
    assert "programme sale" in prompt and "payment success" in prompt
    assert "IMPORTANT CONTEXT for how to present this answer" in prompt
    assert "SELECT the denominators" not in prompt  # the SQL-facing wording stays out


def test_the_same_tables_without_sale_wording_do_not_carry_the_sale_caveat(monkeypatch):
    prompt = _capture(monkeypatch, "which ad has the best roas?")
    assert "programme sale" not in prompt  # sale caveat gated out
    assert "delivery status" in prompt  # the ad-ranking caveat still applies


def test_a_plain_lead_question_gets_no_caveat_at_all(monkeypatch):
    monkeypatch.setattr(db_query_service, "get_schema_description", lambda: "Table leads(phone TEXT, source TEXT)\n")
    monkeypatch.setattr(db_query_service, "get_table_allowlist", lambda: {"leads"})
    captured = {}

    async def fake_generate(prompt, thinking_budget=None):
        return "SELECT 1"

    async def fake_stream(prompt):
        captured["answer"] = prompt
        yield "answer"

    monkeypatch.setattr(db_query_service, "generate", fake_generate)
    monkeypatch.setattr(db_query_service, "generate_stream", fake_stream)
    monkeypatch.setattr(db_query_service, "execute_readonly_query", lambda sql: [{"count": 5}])
    # (a question without "today"/"yesterday": those trip the single-day guard, which
    # short-circuits before any answer prompt is built when the stub SQL has no day filter)
    asyncio.run(db_query_service.answer_database_question_full("how many leads are there in total?"))
    assert "IMPORTANT CONTEXT for how to present this answer" not in captured["answer"]


def test_retrieval_provides_everything_the_sale_question_needs():
    _focused, selected, _narrowed = build_focused_schema(SALE_QUESTION, SNAPSHOT)
    assert {"leads", "payments", "meta_ad_daily", "af_ads", "af_spend_ads"} <= set(selected)
