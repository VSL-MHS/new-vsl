# Regression tests for the large-production-database correctness fixes
# added to db_query_service.py: row-limit truncation detection/
# disclosure, timeout-vs-other-failure distinction, and the schema-
# retrieval layer actually being wired into the live SQL-generation
# path (not just unit-tested in isolation - see test_schema_retrieval.py
# for that).
#
# Same scope/style as test_db_query_service_branching.py (this project's
# established pattern: each test file keeps its own small local stubs
# rather than a shared conftest.py). SQL Guard is never mocked here
# either - the truncation tests specifically rely on its REAL
# probe_extra_row behavior (see test_sql_guard.py) to prove the +1 probe
# row actually gets trimmed back off before reaching the user/answer
# prompt, not just asserted about in isolation.

import asyncio

import pytest

from services import db_query_service
from services.db_client import DatabaseQueryTimeoutError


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


# --- row-limit truncation -----------------------------------------------


def test_a_result_within_the_row_limit_is_not_flagged_truncated(monkeypatch):
    _stub_schema(monkeypatch)

    async def fake_generate(prompt, thinking_budget=None):
        if "SQL:" in prompt and "QUERY RESULTS" not in prompt:
            return "SELECT id FROM students"
        return "answer"

    _stub_both(monkeypatch, fake_generate)
    rows = [{"id": i} for i in range(5)]
    monkeypatch.setattr(db_query_service, "execute_readonly_query", lambda sql: rows)

    result = _run(db_query_service.answer_database_question_full("list student ids"))

    assert result["truncated"] is False
    assert len(result["rows"]) == 5


def test_a_result_exceeding_the_row_limit_is_flagged_truncated_and_trimmed(monkeypatch):
    _stub_schema(monkeypatch)
    limit = db_query_service.DB_QUERY_ROW_LIMIT

    async def fake_generate(prompt, thinking_budget=None):
        if "SQL:" in prompt and "QUERY RESULTS" not in prompt:
            return "SELECT id FROM students"
        return "answer"

    _stub_both(monkeypatch, fake_generate)
    # execute_readonly_query stands in for the DB - honors whatever LIMIT
    # sql_guard.validate_and_limit actually wrote (row_limit + 1 thanks to
    # probe_extra_row=True), so this proves the real SQL asked for the
    # probe row, not just that this test handed back extra rows unasked.
    def fake_execute(sql):
        assert f"LIMIT {limit + 1}" in sql
        return [{"id": i} for i in range(limit + 1)]

    monkeypatch.setattr(db_query_service, "execute_readonly_query", fake_execute)

    result = _run(db_query_service.answer_database_question_full("list student ids"))

    assert result["truncated"] is True
    # The probe row must never actually reach the caller/answer prompt -
    # only proof that MORE than the limit exists, trimmed back to exactly
    # the limit.
    assert len(result["rows"]) == limit


def test_truncation_notice_reaches_the_answer_generation_prompt(monkeypatch):
    _stub_schema(monkeypatch)
    limit = db_query_service.DB_QUERY_ROW_LIMIT
    answer_prompts = []

    async def fake_generate(prompt, thinking_budget=None):
        if "SQL:" in prompt and "QUERY RESULTS" not in prompt:
            return "SELECT id FROM students"
        answer_prompts.append(prompt)
        return "There are many students."

    _stub_both(monkeypatch, fake_generate)
    monkeypatch.setattr(db_query_service, "execute_readonly_query", lambda sql: [{"id": i} for i in range(limit + 1)])

    _run(db_query_service.answer_database_question_full("list student ids"))

    assert len(answer_prompts) == 1
    assert "CUT OFF" in answer_prompts[0]
    assert str(limit) in answer_prompts[0]


def test_truncated_flag_is_cached_and_replayed_on_a_cache_hit(monkeypatch):
    _stub_schema(monkeypatch)
    limit = db_query_service.DB_QUERY_ROW_LIMIT

    async def fake_generate(prompt, thinking_budget=None):
        if "SQL:" in prompt and "QUERY RESULTS" not in prompt:
            return "SELECT id FROM students"
        return "answer"

    _stub_both(monkeypatch, fake_generate)
    monkeypatch.setattr(db_query_service, "execute_readonly_query", lambda sql: [{"id": i} for i in range(limit + 1)])

    first = _run(db_query_service.answer_database_question_full("list student ids"))
    second = _run(db_query_service.answer_database_question_full("list student ids"))

    assert first["truncated"] is True
    assert second["truncated"] is True  # must not silently become False on a cache hit


def test_non_truncated_result_has_no_truncation_notice_in_the_prompt(monkeypatch):
    _stub_schema(monkeypatch)
    answer_prompts = []

    async def fake_generate(prompt, thinking_budget=None):
        if "SQL:" in prompt and "QUERY RESULTS" not in prompt:
            return "SELECT id FROM students"
        answer_prompts.append(prompt)
        return "There are 3 students."

    _stub_both(monkeypatch, fake_generate)
    monkeypatch.setattr(db_query_service, "execute_readonly_query", lambda sql: [{"id": i} for i in range(3)])

    _run(db_query_service.answer_database_question_full("list student ids"))

    assert "CUT OFF" not in answer_prompts[0]


# --- timeout vs. other execution failures --------------------------------


def test_query_timeout_gets_its_own_answer_distinct_from_generic_fallback(monkeypatch):
    _stub_schema(monkeypatch)

    async def fake_generate(prompt, thinking_budget=None):
        return "SELECT id FROM students"

    _stub_both(monkeypatch, fake_generate)

    def fake_execute(sql):
        raise DatabaseQueryTimeoutError("simulated statement_timeout")

    monkeypatch.setattr(db_query_service, "execute_readonly_query", fake_execute)

    result = _run(db_query_service.answer_database_question_full("how many students are there?"))

    assert result["answer"] == db_query_service._TIMEOUT_ANSWER
    assert result["answer"] != db_query_service.FALLBACK_ANSWER
    assert result["sql"] is not None  # the attempted SQL is still surfaced, same as db_query_failed
    assert result["rows"] is None
    assert result["truncated"] is False


def test_a_non_timeout_db_failure_still_gets_the_generic_fallback(monkeypatch):
    _stub_schema(monkeypatch)

    async def fake_generate(prompt, thinking_budget=None):
        return "SELECT id FROM students"

    _stub_both(monkeypatch, fake_generate)

    def fake_execute(sql):
        raise db_query_service.DatabaseError("simulated connection drop")

    monkeypatch.setattr(db_query_service, "execute_readonly_query", fake_execute)

    result = _run(db_query_service.answer_database_question_full("how many students are there?"))

    assert result["answer"] == db_query_service.FALLBACK_ANSWER


# --- schema retrieval actually wired into the live SQL-generation path --


def test_a_large_schema_is_narrowed_before_reaching_sql_generation(monkeypatch):
    big_schema = "\n".join(
        f"Table {name}(id INTEGER, {name}_note TEXT)"
        for name in ["leads", "payments", "submissions", "call_notes", "calls",
                     "users", "testimonials", "media", "batches"]
    )
    _stub_schema(monkeypatch, description=big_schema, tables={"payments"})
    sql_prompts = []

    async def fake_generate(prompt, thinking_budget=None):
        if "SQL:" in prompt and "QUERY RESULTS" not in prompt:
            sql_prompts.append(prompt)
            return "SELECT id FROM payments"
        return "There were 3 payments."

    _stub_both(monkeypatch, fake_generate)
    monkeypatch.setattr(db_query_service, "execute_readonly_query", lambda sql: [{"id": 1}])

    _run(db_query_service.answer_database_question_full("how many payments were made this month?"))

    assert len(sql_prompts) == 1
    assert "Table payments(" in sql_prompts[0]
    # An unrelated table with no lexical overlap with the question must
    # not still be sent once the schema is large enough to narrow.
    assert "Table testimonials(" not in sql_prompts[0]


def test_a_small_schema_is_sent_in_full_unnarrowed(monkeypatch):
    # Below schema_retrieval's own trigger threshold, nothing should be
    # dropped - this is also what keeps every OTHER branching test's tiny
    # one-table stub schema working unmodified.
    _stub_schema(monkeypatch, description="Table students(id int, name text, age int)")
    sql_prompts = []

    async def fake_generate(prompt, thinking_budget=None):
        if "SQL:" in prompt and "QUERY RESULTS" not in prompt:
            sql_prompts.append(prompt)
            return "SELECT id FROM students"
        return "answer"

    _stub_both(monkeypatch, fake_generate)
    monkeypatch.setattr(db_query_service, "execute_readonly_query", lambda sql: [{"id": 1}])

    _run(db_query_service.answer_database_question_full("how many students are there?"))

    assert "Table students(id int, name text, age int)" in sql_prompts[0]
