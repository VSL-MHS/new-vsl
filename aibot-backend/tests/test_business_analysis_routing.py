# Regression tests for the BUSINESS_ANALYSIS intent added after a live
# staging test found two real routing gaps (see services/
# business_analysis_service.py's own module docstring for the full story):
#
#   Q1-style: "How did we do this month compared to last month, and what
#   should we do to improve?" was wrongly declined as GENERAL_KNOWLEDGE -
#   classify_intent had no signal recognizing it as a database question
#   at all.
#
#   Q5-style: "What are the biggest problems we should focus on right
#   now?" WAS correctly routed to the database, but Gemini legitimately
#   returned NO_QUERY for it - not reducible to one SQL query.
#
# These tests cover BOTH classification stages (classify_intent - the
# top-level DATABASE_QUERY/GENERAL_KNOWLEDGE decision - and classify_
# database_question - the second-stage CAPABILITY/SCHEMA/WHY/DATA/
# BUSINESS_ANALYSIS decision), and explicitly guard that the three
# OTHER live-tested questions from the same session (which already
# worked correctly as plain DATA/WHY questions) are NOT swept into
# BUSINESS_ANALYSIS by this change.

from services.intent_router import (
    classify_intent,
    classify_database_question,
    DATABASE_QUERY,
    DATABASE_QUESTION_BUSINESS_ANALYSIS,
    DATABASE_QUESTION_DATA,
    DATABASE_QUESTION_WHY,
    GENERAL_KNOWLEDGE,
)

Q1 = "How did we do this month compared to last month, and what should we do to improve?"
Q5 = "If you look at this month versus last month, what are the biggest problems we should focus on right now?"

# A second live test (after Q1/Q5 shipped) found 3 MORE natural phrasings
# of this same open-ended question that the first, narrower regex still
# missed entirely - see intent_router.py's _BUSINESS_ANALYSIS_RE own
# comment for the exact additions made to catch these.
Q_BETTER_OR_WORSE = "Are we getting better or worse compared to last month?"
Q_LOSING_OPPORTUNITIES = "Where are we losing the most opportunities?"
Q_MANAGEMENT_FOCUS = "What should the management team focus on this month based on our numbers?"


# ---------------------------------------------------------------------
# Q1-style: must now clear the top-level DATABASE_QUERY gate (previously
# GENERAL_KNOWLEDGE - no database_terms needed, since this signal is
# schema-agnostic, same tier as DATABASE_QUERY_PHRASES/_EARNINGS_RE).
# ---------------------------------------------------------------------


def test_q1_style_question_is_now_routed_as_a_database_query():
    assert classify_intent(Q1) == DATABASE_QUERY


def test_q1_style_question_still_routes_as_database_query_with_no_document():
    assert classify_intent(Q1, has_document=False) == DATABASE_QUERY


def test_bare_how_did_we_do_is_a_database_query():
    assert classify_intent("How did we do?") == DATABASE_QUERY


def test_what_should_we_do_to_improve_is_a_database_query():
    assert classify_intent("What should we do to improve?") == DATABASE_QUERY


# ---------------------------------------------------------------------
# Second-stage: both Q1 and Q5 style questions classify as
# DATABASE_QUESTION_BUSINESS_ANALYSIS, not DATA/WHY.
# ---------------------------------------------------------------------


def test_q1_style_question_is_a_business_analysis_question():
    assert classify_database_question(Q1) == DATABASE_QUESTION_BUSINESS_ANALYSIS


def test_q5_style_question_is_a_business_analysis_question():
    assert classify_database_question(Q5) == DATABASE_QUESTION_BUSINESS_ANALYSIS


def test_biggest_problems_alone_is_a_business_analysis_question():
    assert classify_database_question("What are the biggest problems right now?") == DATABASE_QUESTION_BUSINESS_ANALYSIS


def test_how_are_we_doing_is_a_business_analysis_question():
    assert classify_database_question("How are we doing this month?") == DATABASE_QUESTION_BUSINESS_ANALYSIS


def test_overall_performance_is_a_business_analysis_question():
    # Deliberately avoids the word "summary" here - that word alone
    # triggers _DB_OVERVIEW_RE's SCHEMA classification ("summarize the
    # db"/"what data do we have" style questions), checked before
    # BUSINESS_ANALYSIS - see classify_database_question's own docstring
    # for that ordering. "overall performance" without "summary" is
    # unambiguous.
    assert classify_database_question("How is our overall performance this month?") == DATABASE_QUESTION_BUSINESS_ANALYSIS


# ---------------------------------------------------------------------
# The 3 questions from the SECOND live test - each was being wrongly
# declined as GENERAL_KNOWLEDGE before this fix (no existing signal
# matched any of them at either classification stage).
# ---------------------------------------------------------------------


def test_better_or_worse_question_clears_the_top_level_database_gate():
    assert classify_intent(Q_BETTER_OR_WORSE) == DATABASE_QUERY


def test_better_or_worse_question_is_a_business_analysis_question():
    assert classify_database_question(Q_BETTER_OR_WORSE) == DATABASE_QUESTION_BUSINESS_ANALYSIS


def test_losing_opportunities_question_clears_the_top_level_database_gate():
    assert classify_intent(Q_LOSING_OPPORTUNITIES) == DATABASE_QUERY


def test_losing_opportunities_question_is_a_business_analysis_question():
    assert classify_database_question(Q_LOSING_OPPORTUNITIES) == DATABASE_QUESTION_BUSINESS_ANALYSIS


def test_management_focus_question_clears_the_top_level_database_gate():
    assert classify_intent(Q_MANAGEMENT_FOCUS) == DATABASE_QUERY


def test_management_focus_question_is_a_business_analysis_question():
    assert classify_database_question(Q_MANAGEMENT_FOCUS) == DATABASE_QUESTION_BUSINESS_ANALYSIS


def test_getting_better_or_worse_without_a_specific_period_still_matches():
    assert classify_database_question("Are things getting better or worse?") == DATABASE_QUESTION_BUSINESS_ANALYSIS


def test_losing_opportunities_without_where_still_matches():
    assert classify_database_question("We seem to be losing opportunities lately.") == DATABASE_QUESTION_BUSINESS_ANALYSIS


def test_what_should_leadership_focus_on_also_matches_the_generalized_subject():
    # Proves the fix generalizes beyond the literal "management team"
    # wording of the live-tested question - no team/role name is
    # hardcoded (see _BUSINESS_ANALYSIS_RE's own comment).
    assert classify_database_question("What should leadership focus on?") == DATABASE_QUESTION_BUSINESS_ANALYSIS
    assert classify_database_question("What should I focus on this week?") == DATABASE_QUESTION_BUSINESS_ANALYSIS


# ---------------------------------------------------------------------
# Regression guards: the three OTHER live-tested questions from the same
# session, which already worked correctly, must NOT be swept into
# BUSINESS_ANALYSIS by this change - they name a specific metric/
# dimension and are correctly answerable by a single generated SQL query.
# ---------------------------------------------------------------------


def test_which_sources_are_doing_better_stays_a_plain_data_question():
    q = "Which lead sources are doing better this month than last month, and which ones are dropping?"
    assert classify_database_question(q) == DATABASE_QUESTION_DATA


def test_are_we_collecting_more_money_stays_a_plain_data_question():
    q = "Are we collecting more money this month than last month, and is the increase coming from more conversions or higher payments?"
    assert classify_database_question(q) == DATABASE_QUESTION_DATA


def test_why_did_conversion_rate_change_stays_a_why_question():
    q = "Why did our conversion rate change compared to last month, and which sources contributed most to that change?"
    assert classify_database_question(q) == DATABASE_QUESTION_WHY


def test_ordinary_data_questions_are_unaffected():
    assert classify_database_question("How many customers are there?") == DATABASE_QUESTION_DATA
    assert classify_database_question("What is the total revenue this month?") == DATABASE_QUESTION_DATA


def test_ordinary_general_knowledge_questions_still_route_as_general_knowledge():
    assert classify_intent("What is machine learning?") == GENERAL_KNOWLEDGE
    assert classify_intent("Who is the prime minister of India?") == GENERAL_KNOWLEDGE


# ---------------------------------------------------------------------
# Regression guards for the SECOND fix specifically: "doing better",
# "losing" and "what should"/"focus" all appear, individually, in
# perfectly ordinary single-metric questions - these prove the new,
# more general alternatives still require the FULL phrase (both "better"
# AND "worse", or "losing" together with "opportunities"/"where are we
# losing"), not just one of those words in isolation.
# ---------------------------------------------------------------------


def test_doing_better_alone_without_or_worse_does_not_trigger_business_analysis():
    q = "Which lead sources are doing better this month than last month, and which ones are dropping?"
    assert classify_database_question(q) == DATABASE_QUESTION_DATA


def test_losing_a_specific_metric_without_opportunities_or_where_stays_a_data_question():
    assert classify_database_question("How many leads did we lose to refunds this month?") == DATABASE_QUESTION_DATA


def test_what_is_the_focus_column_style_question_is_unaffected():
    # "focus" appears, but not as "what should ... focus on" - must not
    # be swept in just because the word is present somewhere.
    assert classify_database_question("What is the campaign focus this quarter?") == DATABASE_QUESTION_DATA
