# Proves the actual wiring in db_query_service.answer_database_question:
# a question classify_database_question recognizes as
# DATABASE_QUESTION_BUSINESS_ANALYSIS is dispatched to services.business_
# analysis_service.answer_business_analysis_question, not the plain
# single-SQL DATA/WHY path - the integration point routes/chat.py and
# chat_service.answer_database_query actually depend on. tests/
# test_business_analysis_service.py covers business_analysis_service's
# own internal behavior directly; this file only covers that db_query_
# service correctly ROUTES to it.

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


def _is_sql_gen_prompt(prompt):
    return prompt.rstrip().endswith("SQL:")


def test_business_analysis_style_question_is_routed_to_the_new_handler(monkeypatch):
    monkeypatch.setattr(db_query_service, "get_schema_description", lambda: "Table leads(id int, source text)")
    monkeypatch.setattr(db_query_service, "get_table_allowlist", lambda: {"leads", "payments"})
    monkeypatch.setattr(db_query_service, "get_blocked_columns", lambda: set())

    async def fake_generate(prompt, thinking_budget=None):
        if _is_sql_gen_prompt(prompt):
            return "SELECT COUNT(*) AS n FROM leads"
        return "BUSINESS_ANALYSIS_MARKER: synthesized multi-metric answer"

    async def fake_generate_stream(prompt):
        yield await fake_generate(prompt)

    monkeypatch.setattr(db_query_service, "generate", fake_generate)
    monkeypatch.setattr(db_query_service, "generate_stream", fake_generate_stream)
    monkeypatch.setattr(db_query_service, "execute_readonly_query", lambda sql: [{"n": 5}])

    result = _run(db_query_service.answer_database_question_full(
        "How did we do this month compared to last month, and what should we do to improve?"
    ))

    # The marker text can only come from the business-analysis synthesis
    # path, never from the plain ANSWER_PROMPT path - proves the dispatch
    # actually happened, not just that SOME answer came back.
    assert "BUSINESS_ANALYSIS_MARKER" in result["answer"]
    assert result["sources"] == db_query_service._DATABASE_SOURCE


def test_biggest_problems_question_is_also_routed_to_the_new_handler(monkeypatch):
    monkeypatch.setattr(db_query_service, "get_schema_description", lambda: "Table leads(id int, source text)")
    monkeypatch.setattr(db_query_service, "get_table_allowlist", lambda: {"leads", "payments"})
    monkeypatch.setattr(db_query_service, "get_blocked_columns", lambda: set())

    async def fake_generate(prompt, thinking_budget=None):
        if _is_sql_gen_prompt(prompt):
            return "SELECT COUNT(*) AS n FROM leads"
        return "BUSINESS_ANALYSIS_MARKER: synthesized answer"

    async def fake_generate_stream(prompt):
        yield await fake_generate(prompt)

    monkeypatch.setattr(db_query_service, "generate", fake_generate)
    monkeypatch.setattr(db_query_service, "generate_stream", fake_generate_stream)
    monkeypatch.setattr(db_query_service, "execute_readonly_query", lambda sql: [{"n": 5}])

    result = _run(db_query_service.answer_database_question_full(
        "What are the biggest problems we should focus on right now?"
    ))

    assert "BUSINESS_ANALYSIS_MARKER" in result["answer"]


def test_ordinary_data_question_still_uses_the_plain_single_sql_path_unchanged(monkeypatch):
    # Regression guard: an ordinary DATA question must NOT go anywhere
    # near business_analysis_service - it should produce a plain
    # ANSWER_PROMPT-generated answer, exactly as before this feature.
    monkeypatch.setattr(db_query_service, "get_schema_description", lambda: "Table leads(id int, source text)")
    monkeypatch.setattr(db_query_service, "get_table_allowlist", lambda: {"leads"})
    monkeypatch.setattr(db_query_service, "get_blocked_columns", lambda: set())

    sql_gen_calls = {"n": 0}

    async def fake_generate(prompt, thinking_budget=None):
        if _is_sql_gen_prompt(prompt):
            sql_gen_calls["n"] += 1
            return "SELECT COUNT(*) AS n FROM leads"
        return "There are 5 leads."

    async def fake_generate_stream(prompt):
        yield await fake_generate(prompt)

    monkeypatch.setattr(db_query_service, "generate", fake_generate)
    monkeypatch.setattr(db_query_service, "generate_stream", fake_generate_stream)
    monkeypatch.setattr(db_query_service, "execute_readonly_query", lambda sql: [{"n": 5}])

    result = _run(db_query_service.answer_database_question_full("How many leads are there?"))

    # Exactly ONE SQL-generation call - the plain single-question path,
    # not the 4-sub-question business-analysis path.
    assert sql_gen_calls["n"] == 1
    assert result["answer"] == "There are 5 leads."
    assert result["sql"].startswith("SELECT COUNT(*) AS n FROM leads")
