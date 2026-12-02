# _language_instruction is the one piece of deterministic logic that
# stayed in chat_service.py - the anti-fabrication guards that used to
# live here (_all_values_zero_or_null/_is_single_day_question/
# _sql_has_exact_day_filter) moved to services/db_query_service.py so
# they can pre-empt generation instead of replacing already-generated
# text - see tests/test_db_query_service_guards.py for their tests now,
# and db_query_service.py's own module comment for why they moved.
#
# Answers are now always in English regardless of the language spoken/
# typed - _language_instruction always returns "" (see its own
# docstring for why the function/RESPONSE_LANGUAGE_NAMES stayed instead
# of being deleted).

from services.chat_service import _language_instruction


def test_language_instruction_is_always_empty_for_a_supported_spoken_language():
    assert _language_instruction("ta") == ""


def test_language_instruction_empty_for_english_or_unknown():
    assert _language_instruction("en") == ""
    assert _language_instruction(None) == ""
    assert _language_instruction("xx") == ""


def test_language_instruction_is_always_empty_regardless_of_locale_suffix():
    # /transcribe can hand back a code like "ta-IN" - still no
    # instruction, the same as every other language code.
    assert _language_instruction("ta-IN") == ""
