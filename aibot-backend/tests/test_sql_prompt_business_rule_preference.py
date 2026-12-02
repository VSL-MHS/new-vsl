# Regression tests for the SQL_PROMPT instruction strengthened after the
# live Q6 validation ("How many leads are there in each status?"): Gemini
# had the documented payment_success/payment_failed/order_created_only
# business rules in its own context but generated `GROUP BY payment_status`
# instead of composing them - a raw column won purely because it was a
# simpler match for the word "status", not because no rule applied.
#
# These are pure text-level assertions on SQL_PROMPT's own content - no
# live database or Gemini call, per this fix's own scope (a live model
# call can't be asserted on deterministically in a unit test; what CAN be
# verified without one is that the instruction actually exists in the
# prompt Gemini is given).

from services.db_query_service import SQL_PROMPT, SQL_RETRY_PROMPT


def test_prompt_instructs_preferring_documented_rules_over_a_raw_column():
    assert "MUST prefer applying them over grouping/filtering by a single raw column" in SQL_PROMPT


def test_prompt_explains_why_a_raw_column_alone_can_be_incomplete():
    # Not just "prefer the rule" as a bare command - the reasoning has to
    # be present too, since that's what makes a model actually follow a
    # rule on questions worded differently than this one.
    assert "considers the raw column alone incomplete or ambiguous" in SQL_PROMPT


def test_prompt_still_allows_a_raw_column_when_no_rule_covers_the_concept():
    assert "no BUSINESS RULE below actually covers the concept being asked about" in SQL_PROMPT


def test_prompt_still_allows_a_raw_column_when_explicitly_requested_by_name():
    assert 'explicitly names that exact column or asks for its raw value' in SQL_PROMPT


def test_prompt_does_not_pick_a_single_status_definition_on_gemini_s_behalf():
    # The fix must not resolve the actual business ambiguity (which
    # "status" definition is correct) - only instruct which KIND of
    # column (rule vs raw) to prefer in general. No specific status value
    # ('success', 'failed', 'paid', etc.) should be hardcoded into the
    # instruction itself.
    for value in ("'success'", "'failed'", "'paid'", "'manual'"):
        assert value not in SQL_PROMPT


def test_existing_business_rules_section_instruction_is_still_present():
    # The original instruction this fix extends, not replaces.
    assert (
        "BUSINESS RULES lists conditions this application's own dashboards always apply "
        "when computing a named business metric" in SQL_PROMPT
    )
    assert "do not silently skip a rule (like excluding test data)" in SQL_PROMPT


def test_existing_relationships_and_jsonb_instructions_are_still_present():
    # The new bullet must be additive, not a replacement of neighboring
    # instructions in the same schema-sections paragraph.
    assert "RELATIONSHIPS lists the real join keys between tables" in SQL_PROMPT
    assert "documented keys" in SQL_PROMPT


def test_sql_retry_prompt_still_references_business_rules():
    # The retry prompt doesn't repeat the full instruction (it re-sends
    # the same schema text, which already carries it), but must still
    # point the model back at the BUSINESS RULES section on a retry.
    assert "BUSINESS RULES" in SQL_RETRY_PROMPT
