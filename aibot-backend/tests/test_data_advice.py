"""Data + advice questions ("how many leads today, and how do I get more?") and the
single-day guard's accepted spellings of "exactly that day"."""

from services import data_advice
from services.db_query_service import _sql_has_exact_day_filter


def test_advice_is_detected_alongside_a_figure():
    assert data_advice.wants_advice("how many leads i got today, and what are the things needed to increase the leads.")
    assert data_advice.wants_advice("how can i improve my cpl")
    assert data_advice.wants_advice("leads this week and some ideas to grow them")


def test_plain_figure_questions_are_not_advice():
    assert not data_advice.wants_advice("how many leads today?")
    assert not data_advice.wants_advice("which ad has the highest spend")
    assert not data_advice.wants_advice("total payments this month")


def test_json_object_is_pulled_out_of_a_fenced_reply():
    raw = '```json\n{"data_question": "a", "context_question": "b", "advice_question": "c"}\n```'
    assert data_advice._json_object(raw) == {"data_question": "a", "context_question": "b", "advice_question": "c"}
    assert data_advice._json_object("no json here") is None


def test_exact_day_filters_are_accepted():
    assert _sql_has_exact_day_filter("WHERE CAST(registered_at AS DATE) = CURRENT_DATE")
    assert _sql_has_exact_day_filter(
        "WHERE CAST(registered_at AS DATE) = CAST(CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Kolkata' AS DATE)"
    )
    assert _sql_has_exact_day_filter(
        "WHERE registered_at >= CURRENT_DATE AND registered_at < CURRENT_DATE + INTERVAL '1 day'"
    )
    assert _sql_has_exact_day_filter("WHERE DATE_TRUNC('day', registered_at) = DATE_TRUNC('day', CURRENT_DATE)")


def test_open_ended_filters_are_still_refused():
    assert not _sql_has_exact_day_filter("WHERE registered_at <= CURRENT_DATE")
    assert not _sql_has_exact_day_filter("WHERE registered_at >= CURRENT_DATE")
    assert not _sql_has_exact_day_filter("WHERE registered_at >= CURRENT_DATE - INTERVAL '7 day'")


from services import followup_rewriter


def test_follow_ups_that_lean_on_the_conversation_are_detected():
    assert followup_rewriter.looks_like_followup("with duplicate leads")
    assert followup_rewriter.looks_like_followup("how many leads we got on that date and which setter got the most")
    assert followup_rewriter.looks_like_followup("give me the names of those leads")
    assert followup_rewriter.looks_like_followup("and for yesterday?")


def test_short_follow_ups_without_reference_words_are_detected():
    assert followup_rewriter.looks_like_followup("break it down by funnel")
    assert followup_rewriter.looks_like_followup("give me the percentage")
    assert followup_rewriter.looks_like_followup("which one is best")
    assert followup_rewriter.looks_like_followup("how many?")


def test_complete_short_questions_are_still_standalone():
    assert not followup_rewriter.looks_like_followup("how many leads today")
    assert not followup_rewriter.looks_like_followup("total payments this month")
    assert not followup_rewriter.looks_like_followup("spend yesterday")


def test_standalone_questions_are_not_sent_for_rewriting():
    assert not followup_rewriter.looks_like_followup("how many leads did we get on 9 October 2026")
    assert not followup_rewriter.looks_like_followup("which ad has the highest spend this month")
    assert not followup_rewriter.looks_like_followup("")


from services.gemini_client import _out_of_credits


def test_depleted_credits_are_not_reported_as_a_rate_limit():
    assert _out_of_credits("402 RESOURCE_EXHAUSTED. Your prepayment credits are depleted.")
    assert not _out_of_credits("429 RESOURCE_EXHAUSTED. Quota exceeded for requests per minute")
