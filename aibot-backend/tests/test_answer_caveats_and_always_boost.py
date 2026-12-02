# Regression tests for the two fixes made 2026-09-30 after building the
# live golden-question eval harness (scripts/eval_harness.py) and running
# it for the first time - see that script's own docstring for why it
# exists. Both were real findings, neither catchable by a "does it error"
# check:
#
#   1. ANSWER CAVEATS: "which ad has the best hook rate and hold rate?"
#      reliably fetched af_spend_ads.status in its SQL (the SQL prompt
#      saw ad_performance_ranking_needs_status_and_sample_size_context),
#      but the natural-language ANSWER prompt never saw business rules at
#      all - only raw JSON rows - so verbalizing the status was left to
#      the LLM's unguided judgment and was inconsistent run to run. Fixed
#      via an opt-in answer_caveat flag on a business rule and a matching
#      {answer_caveats} slot in ANSWER_PROMPT.
#
#   2. ALWAYS-BOOST RELATIONSHIPS: "which health coach has the most
#      conversions?" was believed fixed by ordinary relationship-aware
#      boosting, but `leads` has 8 curated relationships - over
#      _MAX_NEIGHBORS_TO_BOOST_FROM - so it has ALWAYS been excluded as a
#      boosting anchor. The question only appeared to work via an
#      incidental lexical match on real sampled data (users.role
#      containing 'health_coach'). Fixed via a narrow, per-relationship
#      always_boost override, NOT a blanket cap increase.
#
# No Gemini calls anywhere in this file - generate/generate_stream are
# stubbed, same convention as this project's other db_query_service tests.

import asyncio

import pytest

from services import business_rules, db_query_service, schema_relationships
from services.schema_relationships import Relationship
from services.schema_retrieval import build_focused_schema


@pytest.fixture(autouse=True)
def _reset_query_cache():
    db_query_service._query_cache.clear()
    yield
    db_query_service._query_cache.clear()


def _run(coroutine):
    return asyncio.run(coroutine)


# ---------------------------------------------------------------------
# 1. Answer caveats
# ---------------------------------------------------------------------


def test_exactly_one_rule_is_currently_flagged_answer_caveat():
    # Pinned on purpose: a rule should only opt into this channel
    # deliberately (see business_rules.answer_caveats_text's own
    # docstring - passing SQL-definition rules to the answer step would
    # just bloat and confuse every plain count answer). Adding a second
    # one should be a conscious decision that updates this test.
    # 2026-09-30: a second rule (sale_count_needs_a_stated_definition) opted in
    # after the chat-UI check found "Sale Count: 0" printed beside non-zero
    # revenue. It is wording-gated (answer_caveat_trigger_words), so it
    # never reaches an ordinary answer prompt.
    # 2026-09-30: a third (source_wording_defaults_to_the_leads_source_column)
    # opted in so an answer to "by source" says which field it grouped by
    # (leads.source vs leads.utm_source). Also wording-gated.
    flagged = [r.name for r in business_rules.BUSINESS_RULES if r.answer_caveat]
    assert flagged == [
        "ad_performance_ranking_needs_status_and_sample_size_context",
        "sale_count_needs_a_stated_definition",
        "source_wording_defaults_to_the_leads_source_column",
        # 2026-10-23: wording-gated (cpl/cost) so the dashboards' CPL definition is stated in the answer.
        "online_orders_payments_and_cpl",
        # 2026-10-24: wording-gated (average/avg/mean) - says the average sugar level is a band-midpoint estimate.
        "age_and_sugar_level_demographics",
    ]


def test_answer_caveats_text_is_empty_when_no_flagged_rule_applies():
    for table_set in ({"leads"}, {"users"}, {"payments"}, {"leads", "payments"}):
        assert business_rules.answer_caveats_text(table_set) == ""


def test_answer_caveats_text_is_populated_for_the_ad_performance_tables():
    for table_set in ({"meta_ad_daily"}, {"af_spend_ads"}, {"meta_ad_daily", "leads"}):
        text = business_rules.answer_caveats_text(table_set)
        assert text, f"empty for {table_set}"
        assert "status" in text.lower()
        assert "impressions" in text.lower()


def test_answer_caveats_text_carries_only_flagged_rules_never_other_applicable_ones():
    # meta_ad_daily + leads makes plenty of OTHER rules applicable
    # (exclude_test_data, the chasm-trap rule, ...) - none of them may
    # leak into the answer-writing prompt.
    text = business_rules.answer_caveats_text({"meta_ad_daily", "leads"})
    assert "dial-testing" not in text  # exclude_test_data's prose
    assert "chasm-trap" not in text  # meta_ad_daily_leads_chasm_trap_prevention's prose
    assert "hc_data" not in text


def test_answer_caveats_text_never_includes_sql_fragments():
    text = business_rules.answer_caveats_text({"meta_ad_daily", "af_spend_ads"})
    assert "SELECT" not in text
    assert "SQL fragment" not in text
    assert "source:" not in text.lower()


def test_build_answer_caveats_is_empty_string_for_an_ordinary_question():
    assert db_query_service._build_answer_caveats(["leads", "users"]) == ""


def test_build_answer_caveats_wraps_the_rule_text_for_an_ad_question():
    built = db_query_service._build_answer_caveats(["meta_ad_daily", "af_spend_ads"])
    assert "IMPORTANT CONTEXT" in built
    assert "status" in built.lower()
    # ANSWER_PROMPT tells the model not to discuss SQL/columns - the
    # wrapper must repeat that so the caveat doesn't leak column names.
    assert "column names" in built


def _stub_schema(monkeypatch, description, tables):
    monkeypatch.setattr(db_query_service, "get_schema_description", lambda: description)
    monkeypatch.setattr(db_query_service, "get_table_allowlist", lambda: tables)


def _capture_answer_prompt(monkeypatch, question, description, tables, rows):
    """Runs the real answer_database_question_full with stubbed Gemini/DB
    and returns the exact ANSWER prompt it built."""

    _stub_schema(monkeypatch, description, tables)
    captured = {}

    async def fake_generate(prompt, thinking_budget=None):
        return "SELECT 1"

    async def fake_stream(prompt):
        captured["answer_prompt"] = prompt
        yield "answer"

    monkeypatch.setattr(db_query_service, "generate", fake_generate)
    monkeypatch.setattr(db_query_service, "generate_stream", fake_stream)
    monkeypatch.setattr(db_query_service, "execute_readonly_query", lambda sql: rows)
    _run(db_query_service.answer_database_question_full(question))
    return captured["answer_prompt"]


_AD_SCHEMA = (
    "Table meta_ad_daily(ad_id TEXT, ad_name TEXT, impressions BIGINT, video_3s BIGINT)\n"
    "Table af_spend_ads(ad_number TEXT, meta_ad_id TEXT, status TEXT)\n"
)
_LEADS_SCHEMA = "Table leads(phone TEXT, source TEXT)\n"


def test_answer_prompt_for_an_ad_ranking_question_carries_the_caveat(monkeypatch):
    prompt = _capture_answer_prompt(
        monkeypatch, "which ad has the best hook rate?", _AD_SCHEMA,
        {"meta_ad_daily", "af_spend_ads"}, [{"ad_id": "1", "status": "PAUSED"}],
    )
    assert "IMPORTANT CONTEXT for how to present this answer" in prompt
    assert "PAUSED" in prompt  # the real result row is still there too


def test_answer_prompt_for_an_ordinary_question_is_unchanged(monkeypatch):
    prompt = _capture_answer_prompt(
        monkeypatch, "how many leads are there?", _LEADS_SCHEMA,
        {"leads"}, [{"count": 5}],
    )
    assert "IMPORTANT CONTEXT for how to present this answer" not in prompt


def test_an_empty_caveat_slot_renders_byte_identically_to_a_template_without_the_slot():
    # The promise made in business_rules.answer_caveats_text's docstring:
    # an ordinary question's answer prompt is UNCHANGED - no added
    # tokens, no stray blank line. Pinned to the literal text the prompt
    # rendered to BEFORE this slot existed: the last standing instruction,
    # exactly one blank line, then QUESTION.
    rendered = db_query_service.ANSWER_PROMPT.format(
        question="q", results=[{"a": 1}], conversation_context="", language_instruction="",
        truncation_notice="", answer_caveats="",
    )
    assert "instead of presenting the number as if it covers the full requested period.\n\nQUESTION: q" in rendered
    assert "IMPORTANT" not in rendered


def test_answer_prompt_still_formats_when_the_caveat_slot_is_empty():
    # Guards the {answer_caveats} placeholder itself: every existing
    # caller path that reaches ANSWER_PROMPT.format must supply it, or
    # the whole answer step raises KeyError.
    rendered = db_query_service.ANSWER_PROMPT.format(
        question="q", results=[], conversation_context="", language_instruction="",
        truncation_notice="", answer_caveats="",
    )
    assert "QUESTION: q" in rendered


# ---------------------------------------------------------------------
# 2. always_boost relationships
# ---------------------------------------------------------------------


def _rel(from_table, to_table, always_boost=False):
    return Relationship(
        from_table=from_table, from_column="x", to_table=to_table, to_column="id",
        note="test", source="test", always_boost=always_boost,
    )


def test_the_two_real_assignment_relationships_are_flagged_always_boost():
    pairs = schema_relationships.always_boost_pairs()
    assert ("leads", "users") in pairs
    flagged = [
        (r.from_column, r.to_table) for r in schema_relationships.CURATED_RELATIONSHIPS if r.always_boost
    ]
    assert sorted(flagged) == [("assigned_user_id", "users"), ("hc_user_id", "users")]


def test_no_other_real_relationship_is_flagged_always_boost():
    # A hub table's OTHER neighbors (calls, payments, slots, ...) must
    # stay subject to the hub cap - the whole point of this being a
    # per-relationship allowlist rather than a cap increase.
    for r in schema_relationships.CURATED_RELATIONSHIPS:
        if r.to_table != "users" or r.from_table != "leads":
            assert not r.always_boost, f"{r.from_table}.{r.from_column} unexpectedly always_boost"


def test_relationship_defaults_to_not_always_boost():
    assert _rel("a", "b").always_boost is False


def _hub_schema():
    # `hub` has 7 neighbors (over _MAX_NEIGHBORS_TO_BOOST_FROM = 5); only
    # `hub` shares vocabulary with the question. Six padding tables keep
    # the schema over DEFAULT_MIN_TABLES_TO_TRIGGER_RETRIEVAL.
    tables = ["hub", "n1", "n2", "n3", "n4", "n5", "n6", "n7"]
    lines = ["Table hub(hub_id INTEGER, widgetcount INTEGER)"]
    for name in tables[1:]:
        lines.append(f"Table {name}(id INTEGER, {name}_label TEXT)")
    return "\n".join(lines) + "\n", tables


def test_hub_table_boosts_nothing_without_always_boost(monkeypatch):
    schema, tables = _hub_schema()
    rels = [_rel("hub", n) for n in tables[1:]]
    monkeypatch.setattr(schema_relationships, "CURATED_RELATIONSHIPS", rels)

    _focused, selected, narrowed = build_focused_schema("what is the widgetcount total?", schema)

    assert narrowed is True
    assert "hub" in selected
    assert not set(selected) & set(tables[1:])  # the hub cap still excludes every neighbor


def test_only_the_always_boost_neighbor_is_added_the_rest_stay_excluded(monkeypatch):
    schema, tables = _hub_schema()
    rels = [_rel("hub", n, always_boost=(n == "n3")) for n in tables[1:]]
    monkeypatch.setattr(schema_relationships, "CURATED_RELATIONSHIPS", rels)

    _focused, selected, _narrowed = build_focused_schema("what is the widgetcount total?", schema)

    assert "hub" in selected
    assert "n3" in selected
    others = set(tables[1:]) - {"n3"}
    assert not set(selected) & others


def test_always_boost_works_in_either_relationship_direction(monkeypatch):
    schema, tables = _hub_schema()
    rels = [_rel("hub", n) for n in tables[1:] if n != "n5"]
    rels.append(_rel("n5", "hub", always_boost=True))  # reversed: neighbor -> hub
    monkeypatch.setattr(schema_relationships, "CURATED_RELATIONSHIPS", rels)

    _focused, selected, _narrowed = build_focused_schema("what is the widgetcount total?", schema)

    assert "n5" in selected


def test_always_boost_never_adds_a_table_missing_from_the_allowlisted_schema(monkeypatch):
    # Security boundary (schema_retrieval's own module docstring): a
    # relationship pointing at a table that isn't in the schema text must
    # never be a way to leak its name into the prompt.
    schema, tables = _hub_schema()
    rels = [_rel("hub", n) for n in tables[1:]] + [_rel("hub", "secret_table", always_boost=True)]
    monkeypatch.setattr(schema_relationships, "CURATED_RELATIONSHIPS", rels)

    _focused, selected, _narrowed = build_focused_schema("what is the widgetcount total?", schema)

    assert "secret_table" not in selected


def test_always_boost_is_still_single_hop_only(monkeypatch):
    # n3 is always_boost from hub; n3 -> far is an ordinary relationship.
    # `far` is two hops from the only lexical anchor and must NOT appear.
    schema, tables = _hub_schema()
    schema += "Table far(id INTEGER, far_label TEXT)\n"
    rels = [_rel("hub", n, always_boost=(n == "n3")) for n in tables[1:]] + [_rel("n3", "far")]
    monkeypatch.setattr(schema_relationships, "CURATED_RELATIONSHIPS", rels)

    _focused, selected, _narrowed = build_focused_schema("what is the widgetcount total?", schema)

    assert "n3" in selected
    assert "far" not in selected


def test_real_profile_health_coach_and_telecaller_questions_reach_users_without_sampled_values():
    # Against the real curated relationships and this repo's own
    # sanitized (structure-only, no real sampled values) schema snapshot.
    from pathlib import Path

    snapshot = (Path(__file__).resolve().parent.parent / "eval" / "schema_snapshots" / "vsl_staging.txt").read_text(
        encoding="utf-8"
    )
    for question in (
        "Which health coach has the most conversions?",
        "which telecaller has the most leads assigned?",
    ):
        _focused, selected, _narrowed = build_focused_schema(question, snapshot)
        assert "leads" in selected, question
        assert "users" in selected, question
