# Covers the second, independent defense layer between Gemini-generated
# SQL and the database (see services/sql_guard.py's own docstring) -
# these are the exact cases that layer exists to catch, so regressions
# here are the highest-cost kind this project could have.

import pytest

from services.sql_guard import validate_and_limit, SqlValidationError

ALLOWED_TABLES = {"accounts_income", "accounts_marketing_expense", "tally_ledger"}


def test_allows_a_plain_select():
    result = validate_and_limit("SELECT * FROM accounts_income", ALLOWED_TABLES, 100)
    assert "accounts_income" in result
    assert "LIMIT 100" in result


def test_allows_a_cte_using_only_allowed_tables():
    sql = (
        "WITH total AS (SELECT SUM(amount) AS s FROM accounts_income) "
        "SELECT s FROM total"
    )
    result = validate_and_limit(sql, ALLOWED_TABLES, 100)
    assert "total" in result.lower()


@pytest.mark.parametrize("sql", [
    "DELETE FROM accounts_income",
    "UPDATE accounts_income SET amount = 0",
    "INSERT INTO accounts_income (amount) VALUES (1)",
    "DROP TABLE accounts_income",
    "ALTER TABLE accounts_income ADD COLUMN x int",
    "GRANT ALL ON accounts_income TO public",
    "TRUNCATE accounts_income",
])
def test_rejects_writes_and_ddl(sql):
    with pytest.raises(SqlValidationError):
        validate_and_limit(sql, ALLOWED_TABLES, 100)


def test_rejects_a_second_statement_stacked_after_the_select():
    with pytest.raises(SqlValidationError):
        validate_and_limit(
            "SELECT * FROM accounts_income; DROP TABLE accounts_income",
            ALLOWED_TABLES,
            100,
        )


def test_rejects_a_table_outside_the_allowlist():
    with pytest.raises(SqlValidationError):
        validate_and_limit("SELECT * FROM pg_shadow", ALLOWED_TABLES, 100)


@pytest.mark.parametrize("function_call", [
    "SELECT pg_sleep(10)",
    "SELECT pg_read_file('/etc/passwd')",
    "SELECT pg_terminate_backend(1)",
])
def test_rejects_forbidden_functions(function_call):
    with pytest.raises(SqlValidationError):
        validate_and_limit(function_call, ALLOWED_TABLES, 100)


def test_rejects_unparseable_sql():
    with pytest.raises(SqlValidationError):
        validate_and_limit("this is not sql at all", ALLOWED_TABLES, 100)


def test_caps_an_oversized_explicit_limit():
    result = validate_and_limit("SELECT * FROM accounts_income LIMIT 999999", ALLOWED_TABLES, 100)
    assert "LIMIT 100" in result
    assert "999999" not in result


def test_leaves_a_smaller_explicit_limit_alone():
    result = validate_and_limit("SELECT * FROM accounts_income LIMIT 5", ALLOWED_TABLES, 100)
    assert "LIMIT 5" in result


def test_none_allowed_tables_skips_the_table_check():
    # The documented escape hatch (sql_guard.py's own docstring calls
    # this "not recommended, kept only as an escape hatch") - any table
    # name should pass when allowed_tables is None.
    result = validate_and_limit("SELECT * FROM literally_anything", None, 100)
    assert "literally_anything" in result


# --- probe_extra_row: truncation-detection support (db_query_service.py) -


def test_probe_extra_row_requests_one_more_than_row_limit():
    result = validate_and_limit("SELECT * FROM accounts_income", ALLOWED_TABLES, 100, probe_extra_row=True)
    assert "LIMIT 101" in result


def test_probe_extra_row_still_clamps_an_oversized_explicit_limit_to_the_probe_value():
    result = validate_and_limit(
        "SELECT * FROM accounts_income LIMIT 999999", ALLOWED_TABLES, 100, probe_extra_row=True
    )
    assert "LIMIT 101" in result
    assert "999999" not in result


def test_probe_extra_row_leaves_a_smaller_explicit_limit_alone():
    # The model's own smaller LIMIT is real intent, not something to pad -
    # identical behavior to probe_extra_row=False.
    result = validate_and_limit("SELECT * FROM accounts_income LIMIT 5", ALLOWED_TABLES, 100, probe_extra_row=True)
    assert "LIMIT 5" in result


def test_probe_extra_row_defaults_to_the_exact_pre_existing_behavior():
    # probe_extra_row is opt-in - every existing caller that doesn't pass
    # it must see byte-for-byte the same LIMIT as before this parameter
    # existed.
    without = validate_and_limit("SELECT * FROM accounts_income", ALLOWED_TABLES, 100)
    default = validate_and_limit("SELECT * FROM accounts_income", ALLOWED_TABLES, 100, probe_extra_row=False)
    assert without == default
    assert "LIMIT 100" in without


# --- blocked_columns: the pii_guard.py defense-in-depth re-check --------


def test_a_query_referencing_a_blocked_column_is_rejected():
    with pytest.raises(SqlValidationError, match="password_hash"):
        validate_and_limit(
            "SELECT password_hash FROM accounts_income", ALLOWED_TABLES, 100,
            blocked_columns={"password_hash"},
        )


def test_a_blocked_column_referenced_only_in_a_where_clause_is_still_rejected():
    with pytest.raises(SqlValidationError, match="api_key"):
        validate_and_limit(
            "SELECT amount FROM accounts_income WHERE api_key = 'x'", ALLOWED_TABLES, 100,
            blocked_columns={"api_key"},
        )


def test_blocked_columns_none_or_empty_is_a_no_op():
    result = validate_and_limit("SELECT * FROM accounts_income", ALLOWED_TABLES, 100, blocked_columns=None)
    assert "accounts_income" in result
    result = validate_and_limit("SELECT * FROM accounts_income", ALLOWED_TABLES, 100, blocked_columns=set())
    assert "accounts_income" in result


def test_a_query_avoiding_blocked_columns_is_unaffected():
    result = validate_and_limit(
        "SELECT amount FROM accounts_income", ALLOWED_TABLES, 100,
        blocked_columns={"password_hash", "api_key"},
    )
    assert "accounts_income" in result
