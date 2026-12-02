"""adfarmer_docs holds Ad Farmer's ad register (the 'library' row the assistant needs for editor / agency questions) next to
documents that must never reach a chat answer (settings, saved chats). sql_guard therefore lets a query touch it only
when `key = 'library'` is ANDed into the WHERE of the SELECT that reads it."""

import pytest

from services import sql_guard

ALLOWED = {"adfarmer_docs", "leads", "meta_ad_daily"}


def _ok(sql):
    return sql_guard.validate_and_limit(sql, ALLOWED, 100)


def _blocked(sql):
    with pytest.raises(sql_guard.SqlValidationError):
        sql_guard.validate_and_limit(sql, ALLOWED, 100)


def test_the_library_row_can_be_read_in_a_cte():
    _ok(
        "WITH reg AS (SELECT jsonb_array_elements(d.value->'ads') AS ad FROM adfarmer_docs d WHERE d.key = 'library') "
        "SELECT ad->>'editor' AS editor, COUNT(*) FROM reg GROUP BY 1"
    )


def test_the_library_row_can_be_read_through_a_set_returning_function_in_from():
    _ok("SELECT a->>'editor' FROM adfarmer_docs d, jsonb_array_elements(d.value->'ads') a WHERE d.key = 'library'")


def test_the_key_condition_may_sit_beside_other_conditions():
    _ok("SELECT value FROM adfarmer_docs WHERE key = 'library' AND updated_at IS NOT NULL")
    _ok("SELECT value FROM adfarmer_docs WHERE (key = 'library') AND updated_at IS NOT NULL")


@pytest.mark.parametrize(
    "sql",
    [
        "SELECT value FROM adfarmer_docs",
        "SELECT key FROM adfarmer_docs",
        "SELECT value FROM adfarmer_docs WHERE key = 'secret'",
        "SELECT value FROM adfarmer_docs WHERE key <> 'library'",
        "SELECT value FROM adfarmer_docs WHERE key = 'library' OR key = 'chats'",
        "SELECT value FROM adfarmer_docs WHERE key = 'library' OR 1 = 1",
        "SELECT value FROM adfarmer_docs WHERE NOT key = 'library'",
        "SELECT value FROM adfarmer_docs WHERE key LIKE '%'",
        "SELECT 1 FROM leads WHERE phone IN (SELECT key FROM adfarmer_docs)",
    ],
)
def test_any_other_way_of_reading_the_table_is_rejected(sql):
    _blocked(sql)


def test_a_table_that_is_not_allowed_is_still_rejected_next_to_a_function_in_from():
    _blocked("SELECT 1 FROM generate_series(1, 3) g, secrets")
