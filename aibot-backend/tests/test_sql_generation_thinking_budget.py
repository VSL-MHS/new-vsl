# Regression test for the thinking_budget=0 SQL-generation optimization
# (see services/gemini_client.generate's own docstring): a live A/B test
# against the real staging DB found the SQL-generation prompt runs ~5-6x
# faster with Gemini's internal "thinking" pass disabled, with no change
# to the generated SQL's business-rule correctness. This locks in that
# db_query_service._resolve_sql_and_rows() actually passes
# thinking_budget=0 on BOTH SQL-generation call sites (the initial
# generate() call and the corrective-retry call), and that this stays
# scoped to SQL generation only - a synthesis-style generate_stream()
# call has no such parameter to begin with, so nothing else in the
# pipeline is affected by this change.

import asyncio

import pytest

from services import db_query_service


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


def test_initial_sql_generation_call_passes_thinking_budget_zero(monkeypatch):
    _stub_schema(monkeypatch)
    calls = []

    async def fake_generate(prompt, thinking_budget=None):
        calls.append(thinking_budget)
        return "SELECT COUNT(*) FROM students"

    async def fake_generate_stream(prompt):
        yield "5 students"

    monkeypatch.setattr(db_query_service, "generate", fake_generate)
    monkeypatch.setattr(db_query_service, "generate_stream", fake_generate_stream)
    monkeypatch.setattr(
        db_query_service, "execute_readonly_query", lambda sql: [{"count": 5}]
    )

    _run(db_query_service.answer_database_question_full("How many students are there?"))

    assert calls == [0]


def test_corrective_retry_sql_generation_call_also_passes_thinking_budget_zero(monkeypatch):
    # Same "hallucinated column" trigger as
    # test_db_query_service_retry_improvements.
    # test_hallucinated_column_error_triggers_a_corrective_retry_and_can_recover:
    # the DATABASE (not sql_guard) rejects the first attempt, forcing a
    # corrective retry.
    from services.db_client import DatabaseQuerySqlError

    _stub_schema(monkeypatch)
    calls = []

    async def fake_generate(prompt, thinking_budget=None):
        calls.append(thinking_budget)
        if len(calls) == 1:
            return "SELECT nonexistent_column FROM students"
        return "SELECT COUNT(*) FROM students"

    async def fake_generate_stream(prompt):
        yield "5 students"

    def fake_execute(sql):
        if "nonexistent_column" in sql:
            raise DatabaseQuerySqlError('column "nonexistent_column" does not exist')
        return [{"count": 5}]

    monkeypatch.setattr(db_query_service, "generate", fake_generate)
    monkeypatch.setattr(db_query_service, "generate_stream", fake_generate_stream)
    monkeypatch.setattr(db_query_service, "execute_readonly_query", fake_execute)

    _run(db_query_service.answer_database_question_full("How many students are there?"))

    # Both the rejected first attempt and the corrective retry are SQL
    # generation - every one of these calls should disable thinking.
    assert len(calls) == 2
    assert all(budget == 0 for budget in calls)
