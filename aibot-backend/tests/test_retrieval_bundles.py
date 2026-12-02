# Tests for schema_retrieval._apply_retrieval_bundles and the profile's
# "retrieval_bundles" (added 2026-09-30).
#
# The live failure: the ad_and_campaign_lead_attribution recipe was shown
# to Gemini but af_campaigns - a table the recipe REQUIRES - was not among
# the tables retrieval handed over. A table name is never scored against
# the question, so "campaign" cannot select a table called af_campaigns,
# and the table cap (6, expanded to 12) then crowded out whatever
# relationship-boosting had added; both live selections sat at exactly 12
# tables, filled with look-alike af_* tables. One answer fell back to
# Meta's own campaign name and named the wrong best-ROAS campaign (C002,
# when the real leader is C005); another declined outright.
#
# No Gemini, no database.

from pathlib import Path

import pytest

from services import schema_profiles
from services.schema_retrieval import _apply_retrieval_bundles, build_focused_schema, select_relevant_tables, _tokenize

SNAPSHOT = (Path(__file__).resolve().parent.parent / "eval" / "schema_snapshots" / "vsl_staging.txt").read_text(encoding="utf-8")


def _with_bundles(monkeypatch, bundles):
    real = schema_profiles.get_active_profile()
    monkeypatch.setattr(schema_profiles, "get_active_profile", lambda: {**real, "retrieval_bundles": bundles})


_BUNDLE = {
    "name": "t",
    "requires_anchor_any": ["spend_log"],
    "trigger_words_any": ["lead"],
    "add_tables": ["campaign_registry"],
}
_BLOCKS = {"spend_log": "x", "campaign_registry": "x", "other": "x"}


# ---------------------------------------------------------------------
# the function itself
# ---------------------------------------------------------------------


def test_a_profile_with_no_bundles_is_unchanged(monkeypatch):
    _with_bundles(monkeypatch, [])
    assert _apply_retrieval_bundles(["spend_log"], _BLOCKS, {"lead"}, {"spend_log"}) == ["spend_log"]


def test_a_profile_without_the_key_at_all_is_unchanged(monkeypatch):
    # Every other database's profile (and _EMPTY_PROFILE) has no such key.
    real = {k: v for k, v in schema_profiles.get_active_profile().items() if k != "retrieval_bundles"}
    monkeypatch.setattr(schema_profiles, "get_active_profile", lambda: real)
    assert _apply_retrieval_bundles(["spend_log"], _BLOCKS, {"lead"}, {"spend_log"}) == ["spend_log"]


def test_bundle_pins_its_tables_when_anchor_and_trigger_both_match(monkeypatch):
    _with_bundles(monkeypatch, [_BUNDLE])
    assert _apply_retrieval_bundles(["spend_log"], _BLOCKS, {"lead", "x"}, {"spend_log"}) == ["spend_log", "campaign_registry"]


def test_bundle_needs_the_anchor(monkeypatch):
    # A question that never touches ads must not gain four extra tables.
    _with_bundles(monkeypatch, [_BUNDLE])
    assert _apply_retrieval_bundles(["other"], _BLOCKS, {"lead"}, {"other"}) == ["other"]


def test_bundle_needs_a_trigger_word(monkeypatch):
    # A plain spend / hook-rate question must be left alone.
    _with_bundles(monkeypatch, [_BUNDLE])
    assert _apply_retrieval_bundles(["spend_log"], _BLOCKS, {"spend", "total"}, {"spend_log"}) == ["spend_log"]


def test_anchor_may_be_satisfied_by_the_final_selection_not_only_lexical_anchors(monkeypatch):
    _with_bundles(monkeypatch, [_BUNDLE])
    assert "campaign_registry" in _apply_retrieval_bundles(["spend_log"], _BLOCKS, {"lead"}, set())


def test_a_table_outside_the_allowlisted_schema_is_never_added(monkeypatch):
    # SECURITY BOUNDARY (schema_retrieval's own module docstring): a bundle
    # naming a table that is not in the allowlisted schema text must never
    # become a way to leak that name into the prompt.
    bundle = {**_BUNDLE, "add_tables": ["campaign_registry", "secret_table"]}
    _with_bundles(monkeypatch, [bundle])
    result = _apply_retrieval_bundles(["spend_log"], _BLOCKS, {"lead"}, {"spend_log"})
    assert "secret_table" not in result
    assert "campaign_registry" in result


def test_already_selected_tables_are_not_duplicated(monkeypatch):
    _with_bundles(monkeypatch, [_BUNDLE])
    result = _apply_retrieval_bundles(["spend_log", "campaign_registry"], _BLOCKS, {"lead"}, {"spend_log"})
    assert result.count("campaign_registry") == 1


def test_table_names_in_a_bundle_are_case_insensitive(monkeypatch):
    bundle = {**_BUNDLE, "add_tables": ["Campaign_Registry"]}
    _with_bundles(monkeypatch, [bundle])
    assert "campaign_registry" in _apply_retrieval_bundles(["spend_log"], _BLOCKS, {"lead"}, {"spend_log"})


def test_a_bundle_adds_at_most_its_own_declared_tables(monkeypatch):
    _with_bundles(monkeypatch, [_BUNDLE])
    result = _apply_retrieval_bundles(["spend_log"], _BLOCKS, {"lead"}, {"spend_log"})
    assert len(result) - 1 <= len(_BUNDLE["add_tables"])


# ---------------------------------------------------------------------
# the actual failure, reproduced: pinned past the cap
# ---------------------------------------------------------------------


def _crowded_schema():
    # `campaign_registry` shares NO vocabulary with the question (and a
    # table's own name is never scored), so it is not even a candidate.
    # Fifteen noise tables all match the question's words and fill the cap.
    lines = ["Table spend_log(ad_id TEXT, campaign_name TEXT, spend NUMERIC)"]
    lines += [f"Table noise{i}(lead_code INTEGER, campaign_note TEXT, return_flag BOOLEAN)" for i in range(14)]
    lines.append("Table campaign_registry(id TEXT, label TEXT)")
    return "\n".join(lines) + "\n"


_QUESTION = "which campaign has the best lead return?"


def _select(schema):
    from services.schema_retrieval import _split_table_blocks

    blocks, _ = _split_table_blocks(schema)
    return select_relevant_tables(_QUESTION, blocks)


def test_without_a_bundle_the_required_table_is_dropped_which_is_the_live_failure(monkeypatch):
    _with_bundles(monkeypatch, [])
    selected = _select(_crowded_schema())
    assert "campaign_registry" not in selected
    assert len(selected) <= 12  # the cap really is what was filling the prompt


def test_with_a_bundle_the_required_table_is_pinned_past_the_cap(monkeypatch):
    _with_bundles(monkeypatch, [_BUNDLE])
    selected = _select(_crowded_schema())
    assert "campaign_registry" in selected


def test_the_bundle_still_fires_when_the_anchor_table_itself_was_crowded_out_by_the_cap(monkeypatch):
    # The same crowding that drops a required table can drop the anchor
    # too (the 14 look-alike tables above in fact outrank spend_log). The
    # bundle must still fire: it keys on the question's LEXICAL anchors,
    # not only on what survived the cap - otherwise the crowding would
    # switch off the very mechanism meant to rescue from it. Tested
    # directly (anchor supplied only as a lexical anchor, absent from the
    # selection) so it does not depend on TF-IDF ranking details.
    _with_bundles(monkeypatch, [_BUNDLE])
    result = _apply_retrieval_bundles(["noise0", "noise1"], _BLOCKS | {"noise0": "x", "noise1": "x"}, {"lead"}, {"spend_log"})
    assert result == ["noise0", "noise1", "campaign_registry"]


def test_a_pinned_table_also_reaches_the_focused_schema_text_sent_to_gemini(monkeypatch):
    _with_bundles(monkeypatch, [_BUNDLE])
    focused, selected, narrowed = build_focused_schema(_QUESTION, _crowded_schema())
    assert narrowed is True
    assert "campaign_registry" in selected
    assert "Table campaign_registry(" in focused


# ---------------------------------------------------------------------
# the real profile
# ---------------------------------------------------------------------


def _real_bundles():
    return {b["name"]: b for b in schema_profiles.get_active_profile()["retrieval_bundles"]}


def test_the_real_profile_declares_both_bundles():
    bundles = _real_bundles()
    assert set(bundles) == {
        "ad_cost_attribution_tables", "ad_return_needs_payments", "demographics_need_call_notes",
        "duplicates_and_arrivals_need_lead_arrivals", "setter_questions_need_users",
        "online_orders_need_submissions", "funnel_stages_need_call_notes", "lead_counts_need_submissions",
        # 2026-10-29: ad / creative questions and editor / agency questions (no anchor table needed)
        "ad_and_creative_questions", "creative_register_questions",
    }
    assert set(bundles["ad_cost_attribution_tables"]["add_tables"]) == {"leads", "af_ads", "af_spend_ads", "af_campaigns"}
    assert bundles["ad_return_needs_payments"]["add_tables"] == ["payments"]
    assert bundles["demographics_need_call_notes"]["add_tables"] == ["call_notes"]
    assert "demographics" in bundles["demographics_need_call_notes"]["trigger_words_any"]


def test_every_pinned_table_is_on_the_allowlist():
    # A bundle may only ever reference tables the profile already exposes.
    profile = schema_profiles.get_active_profile()
    allowed = set(profile["allowed_tables"])
    for bundle in profile["retrieval_bundles"]:
        assert set(bundle["add_tables"]) <= allowed, bundle["name"]
        assert set(bundle.get("requires_anchor_any", [])) <= allowed, bundle["name"]


def test_trigger_words_are_lowercase_and_exclude_the_too_common_ones():
    # 'spend', 'cost', 'rate' are deliberately NOT triggers - they would
    # add four tables to every plain spend / CPC / hook-rate question.
    # The two 2026-10-29 bundles are the deliberate exception: they carry no anchor table, so the ad words themselves ARE
    # their trigger (a plain "spend per ad set" or "hook rate" question is exactly what they exist to answer).
    OPEN_ENDED = {"ad_and_creative_questions", "creative_register_questions"}
    for bundle in _real_bundles().values():
        for word in bundle["trigger_words_any"]:
            assert word == word.lower()
            if bundle["name"] not in OPEN_ENDED:
                assert word not in {"spend", "cost", "rate", "ad", "campaign"}


@pytest.mark.parametrize(
    "question",
    [
        "which campaign has the best ROAS?",
        "compare CPL and ROAS across our top 5 campaigns",
        "what is the cost per lead by campaign?",
        "which ad has the high CPL?",
        "how many leads did ad AD021 generate?",
        "what is the total revenue and spend for each campaign?",
    ],
)
def test_the_real_profile_pins_the_whole_attribution_chain_for_lead_and_return_questions(question):
    _focused, selected, _narrowed = build_focused_schema(question, SNAPSHOT)
    assert {"leads", "meta_ad_daily", "af_ads", "af_spend_ads", "af_campaigns"} <= set(selected), question


@pytest.mark.parametrize("question", ["which campaign has the best ROAS?", "compare CPL and ROAS across our top 5 campaigns"])
def test_return_questions_also_pin_payments(question):
    _focused, selected, _narrowed = build_focused_schema(question, SNAPSHOT)
    assert "payments" in selected


@pytest.mark.parametrize(
    "question",
    [
        "what is the total payment collected this month?",
    ],
)
def test_questions_outside_the_bundle_intent_are_selected_exactly_as_before(monkeypatch, question):
    # Negative control: with the real profile, the selection must equal the
    # selection with bundles switched off - the mechanism adds NOTHING to a
    # question that does not match its anchor AND trigger.
    with_bundles = build_focused_schema(question, SNAPSHOT)[1]
    _with_bundles(monkeypatch, [])
    without_bundles = build_focused_schema(question, SNAPSHOT)[1]
    assert with_bundles == without_bundles, question


@pytest.mark.parametrize("question", ["how many leads did I get on 2 oct 2026?", "how many leads came today?"])
def test_lead_count_questions_pin_submissions(question):
    # The pages' Total Leads are checkout visits counted from submissions, so a lead-count question must always see it.
    _focused, selected, _narrowed = build_focused_schema(question, SNAPSHOT)
    assert "leads" in selected and "submissions" in selected


# ---------------------------------------------------------------------
# 2026-10-29: ad / creative questions pin the whole ad scorecard recipe, with no anchor table needed
# ---------------------------------------------------------------------


@pytest.mark.parametrize(
    "question",
    [
        "what was the hook rate of AD046?",
        "which creative has the best ROAS?",
        "what is our CPC by campaign?",
        "which ad set has the highest spend?",
        "top 5 ads by number of sales",
    ],
)
def test_ad_and_creative_questions_always_see_the_scorecard_tables(question):
    _focused, selected, _narrowed = build_focused_schema(question, SNAPSHOT)
    for table in ("meta_ad_daily", "leads", "submissions", "af_ads", "af_adsets", "af_campaigns", "af_spend_ads"):
        assert table in selected, (question, table)


def test_editor_questions_also_see_the_ad_register_table():
    _focused, selected, _narrowed = build_focused_schema("which editor's creatives bring the most sales?", SNAPSHOT)
    assert "adfarmer_docs" in selected


def test_a_bundle_without_an_anchor_still_needs_its_trigger_word():
    _focused, selected, _narrowed = build_focused_schema("how many appointments did each setter fix?", SNAPSHOT)
    assert "adfarmer_docs" not in selected
