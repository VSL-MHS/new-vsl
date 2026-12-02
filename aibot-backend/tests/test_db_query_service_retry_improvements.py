# Regression tests for the retry-loop generalization added to
# db_query_service._resolve_sql_and_rows: a corrective retry now also
# fires when the DATABASE itself rejects generated SQL as invalid
# (DatabaseQuerySqlError - a hallucinated column/table/function), not
# only when sql_guard rejects it before execution, and the retry count
# is configurable (SQL_MAX_CORRECTIVE_RETRIES) instead of a hardcoded
# single retry. Also covers the opt-in query-cost guard
# (DatabaseQueryTooExpensiveError).

import asyncio

import pytest

from services import db_query_service
from services.db_client import DatabaseQuerySqlError, DatabaseQueryTooExpensiveError


@pytest.fixture(autouse=True)
def _reset_query_cache():
    db_query_service._query_cache.clear()
    yield
    db_query_service._query_cache.clear()


def _run(coroutine):
    return asyncio.run(coroutine)


def _stub_schema(monkeypatch, description="Table students(id int, name text)", tables=None):
    monkeypatch.setattr(db_query_service, "get_schema_description", lambda: description)
    monkeypatch.setattr(db_query_service, "get_table_allowlist", lambda: tables or {"students"})


def _stream_from(fake_generate):
    async def fake_stream(prompt):
        text = await fake_generate(prompt)
        if text:
            yield text

    return fake_stream


def _stub_both(monkeypatch, fake_generate):
    monkeypatch.setattr(db_query_service, "generate", fake_generate)
    monkeypatch.setattr(db_query_service, "generate_stream", _stream_from(fake_generate))


def _is_sql_gen_prompt(prompt):
    return prompt.rstrip().endswith("SQL:")


# --- DatabaseQuerySqlError triggers a corrective retry, unlike a plain
# connection/resource DatabaseError (see
# test_db_query_service_correctness_fixes.test_a_non_timeout_db_failure_
# still_gets_the_generic_fallback for that contrast) ----------------------


def test_hallucinated_column_error_triggers_a_corrective_retry_and_can_recover(monkeypatch):
    _stub_schema(monkeypatch)
    sql_gen_calls = []

    async def fake_generate(prompt, thinking_budget=None):
        if _is_sql_gen_prompt(prompt):
            sql_gen_calls.append(prompt)
            if len(sql_gen_calls) == 1:
                return "SELECT nonexistent_column FROM students"
            return "SELECT id FROM students"
        return "5 students"

    _stub_both(monkeypatch, fake_generate)

    calls = {"n": 0}

    def fake_execute(sql):
        calls["n"] += 1
        if "nonexistent_column" in sql:
            raise DatabaseQuerySqlError('column "nonexistent_column" does not exist')
        return [{"id": 1}]

    monkeypatch.setattr(db_query_service, "execute_readonly_query", fake_execute)

    result = _run(db_query_service.answer_database_question_full("how many students are there?"))

    assert len(sql_gen_calls) == 2  # first attempt + one corrective retry
    assert calls["n"] == 2
    assert result["answer"] != db_query_service.FALLBACK_ANSWER
    assert result["rows"] == [{"id": 1}]


def test_hallucinated_column_error_falls_back_cleanly_once_retries_are_exhausted(monkeypatch):
    _stub_schema(monkeypatch)

    async def fake_generate(prompt, thinking_budget=None):
        if _is_sql_gen_prompt(prompt):
            return "SELECT nonexistent_column FROM students"
        raise AssertionError("answer generation must not run when every attempt failed")

    _stub_both(monkeypatch, fake_generate)

    def fake_execute(sql):
        raise DatabaseQuerySqlError('column "nonexistent_column" does not exist')

    monkeypatch.setattr(db_query_service, "execute_readonly_query", fake_execute)

    result = _run(db_query_service.answer_database_question_full("how many students are there?"))

    assert result["answer"] == db_query_service.FALLBACK_ANSWER


def test_a_plain_connection_error_is_still_not_retried(monkeypatch):
    # Contrast case: DatabaseQuerySqlError retries, but the plain
    # DatabaseError base class (connection/resource failures) must not -
    # regenerating SQL cannot fix a dropped connection.
    _stub_schema(monkeypatch)
    sql_gen_calls = []

    async def fake_generate(prompt, thinking_budget=None):
        if _is_sql_gen_prompt(prompt):
            sql_gen_calls.append(prompt)
            return "SELECT id FROM students"
        return "answer"

    _stub_both(monkeypatch, fake_generate)

    def fake_execute(sql):
        raise db_query_service.DatabaseError("connection reset")

    monkeypatch.setattr(db_query_service, "execute_readonly_query", fake_execute)

    result = _run(db_query_service.answer_database_question_full("how many students are there?"))

    assert len(sql_gen_calls) == 1  # no retry attempted
    assert result["answer"] == db_query_service.FALLBACK_ANSWER


# --- configurable retry count ---------------------------------------------


def test_sql_max_corrective_retries_is_configurable(monkeypatch):
    monkeypatch.setattr(db_query_service, "SQL_MAX_CORRECTIVE_RETRIES", 3)
    _stub_schema(monkeypatch)
    sql_gen_calls = []

    async def fake_generate(prompt, thinking_budget=None):
        if _is_sql_gen_prompt(prompt):
            sql_gen_calls.append(prompt)
        return "SELECT nonexistent_column FROM students"

    _stub_both(monkeypatch, fake_generate)
    monkeypatch.setattr(
        db_query_service, "execute_readonly_query",
        lambda sql: (_ for _ in ()).throw(DatabaseQuerySqlError("column does not exist")),
    )

    result = _run(db_query_service.answer_database_question_full("how many students are there?"))

    assert len(sql_gen_calls) == 4  # 1 initial + 3 corrective retries
    assert result["answer"] == db_query_service.FALLBACK_ANSWER


# --- opt-in query-cost guard (DatabaseQueryTooExpensiveError) -------------


def test_too_expensive_query_gets_its_own_answer_and_is_not_retried(monkeypatch):
    _stub_schema(monkeypatch)
    sql_gen_calls = []

    async def fake_generate(prompt, thinking_budget=None):
        if _is_sql_gen_prompt(prompt):
            sql_gen_calls.append(prompt)
        return "SELECT id FROM students"

    _stub_both(monkeypatch, fake_generate)

    def fake_execute(sql):
        raise DatabaseQueryTooExpensiveError("planner estimated 50000000 rows")

    monkeypatch.setattr(db_query_service, "execute_readonly_query", fake_execute)

    result = _run(db_query_service.answer_database_question_full("how many students are there?"))

    assert len(sql_gen_calls) == 1  # not retried
    assert result["answer"] == db_query_service._TOO_EXPENSIVE_ANSWER
    assert result["answer"] != db_query_service.FALLBACK_ANSWER
