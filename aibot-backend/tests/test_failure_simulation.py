# Production-scale failure-injection tests (requirements 4 and 5 of the
# load-testing harness): simulated Gemini and database failure modes,
# proving (a) SQL_MAX_CORRECTIVE_RETRIES bounds every retry loop - no
# retry storm regardless of which failure mode is hit or how many times
# in a row - and (b) the API never fabricates an answer when the
# database or Gemini genuinely can't produce real data.
#
# Deliberately layered on top of, not duplicating, the existing coverage
# in test_db_query_service_retry_improvements.py (DatabaseQuerySqlError
# retries) and test_db_query_service_correctness_fixes.py (timeout/
# generic-failure fallback wording) - see each new test's own docstring
# for exactly what gap it closes.

import asyncio

import pytest

from services import db_query_service
from services.db_client import (
    DatabaseError,
    DatabaseQueryTimeoutError,
    DatabaseQueryTooExpensiveError,
)
from services.gemini_client import GeminiError
from services.sql_guard import SqlValidationError


def _run(coroutine):
    return asyncio.run(coroutine)


@pytest.fixture(autouse=True)
def _reset_query_cache():
    db_query_service._query_cache.clear()
    yield
    db_query_service._query_cache.clear()


def _stub_schema(monkeypatch, description="Table leads(id int, phone text)", tables=None):
    monkeypatch.setattr(db_query_service, "get_schema_description", lambda: description)
    monkeypatch.setattr(db_query_service, "get_table_allowlist", lambda: tables or {"leads"})
    monkeypatch.setattr(db_query_service, "get_blocked_columns", lambda: set())


def _stream_from(fake_generate):
    async def fake_stream(prompt):
        text = await fake_generate(prompt)
        if text:
            yield text

    return fake_stream


def _stub_gemini(monkeypatch, fake_generate):
    monkeypatch.setattr(db_query_service, "generate", fake_generate)
    monkeypatch.setattr(db_query_service, "generate_stream", _stream_from(fake_generate))


def _is_sql_gen_prompt(prompt):
    return prompt.rstrip().endswith("SQL:")


# ---------------------------------------------------------------------
# 4. GEMINI FAILURE TESTS
# ---------------------------------------------------------------------


def test_gemini_timeout_propagates_with_exactly_one_attempt_no_retry(monkeypatch):
    """A GeminiError raised from generate() itself (timeout, API
    unavailable, rate limit - gemini_client.py raises the SAME exception
    type for all three, see its own docstring) happens BEFORE any SQL
    exists to retry - _resolve_sql_and_rows's retry loop only ever
    reruns generate() after a SUCCESSFUL generation that then failed
    validation/execution (see its own docstring). This proves that
    boundary: a hard Gemini-call failure gets exactly one attempt, never
    retried, and is never silently swallowed into a fabricated answer -
    it propagates as GeminiError for routes/chat.py's own top-level
    handler to turn into an "error" NDJSON event.
    """

    _stub_schema(monkeypatch)
    calls = {"n": 0}

    async def fake_generate(prompt, thinking_budget=None):
        calls["n"] += 1
        raise GeminiError("Gemini request failed: Deadline Exceeded")

    async def fake_stream(prompt):
        calls["n"] += 1
        raise GeminiError("Gemini request failed: Deadline Exceeded")
        yield  # pragma: no cover - unreachable, makes this a generator

    monkeypatch.setattr(db_query_service, "generate", fake_generate)
    monkeypatch.setattr(db_query_service, "generate_stream", fake_stream)

    with pytest.raises(GeminiError):
        _run(db_query_service.answer_database_question_full("how many leads are there today?"))

    assert calls["n"] == 1


def test_gemini_rate_limit_error_propagates_without_retry(monkeypatch):
    _stub_schema(monkeypatch)
    calls = {"n": 0}

    async def fake_generate(prompt, thinking_budget=None):
        calls["n"] += 1
        raise GeminiError("Gemini rate limit reached. Please wait a moment and ask again.")

    _stub_gemini(monkeypatch, fake_generate)

    with pytest.raises(GeminiError):
        _run(db_query_service.answer_database_question_full("how many leads?"))

    assert calls["n"] == 1


def test_gemini_malformed_garbage_response_is_bounded_by_sql_max_corrective_retries(monkeypatch):
    """'Malformed response' here means Gemini returns text that is
    syntactically not SQL at all (e.g. it answered in prose instead of
    following SQL_PROMPT's instructions) - every attempt fails the same
    way, proving the retry loop is bounded by SQL_MAX_CORRECTIVE_RETRIES
    and gives up cleanly rather than looping indefinitely (a "retry
    storm")."""

    _stub_schema(monkeypatch)
    calls = {"n": 0}

    async def fake_generate(prompt, thinking_budget=None):
        if _is_sql_gen_prompt(prompt):
            calls["n"] += 1
            return "I'm not able to write SQL for that, sorry!"
        return "irrelevant"

    _stub_gemini(monkeypatch, fake_generate)
    monkeypatch.setattr(db_query_service, "execute_readonly_query", lambda sql: pytest.fail("must never execute"))

    result = _run(db_query_service.answer_database_question_full("how many leads came today?"))

    # Exactly one initial attempt + SQL_MAX_CORRECTIVE_RETRIES retries -
    # never more, no matter how many times it keeps failing.
    assert calls["n"] == db_query_service.SQL_MAX_CORRECTIVE_RETRIES + 1
    assert result["rows"] is None
    assert result["answer"] == db_query_service.FALLBACK_ANSWER


def test_sql_validation_failure_is_bounded_by_sql_max_corrective_retries(monkeypatch):
    """Every attempt produces SQL that sql_guard itself rejects (not a
    parse failure this time - a table outside the allowlist) - same
    retry-storm bound proof as the malformed-response test above, for the
    OTHER trigger of a corrective retry (SqlValidationError, as opposed to
    DatabaseQuerySqlError - see _resolve_sql_and_rows's own docstring for
    why both count)."""

    _stub_schema(monkeypatch, tables={"leads"})
    calls = {"n": 0}

    async def fake_generate(prompt, thinking_budget=None):
        if _is_sql_gen_prompt(prompt):
            calls["n"] += 1
            return "SELECT * FROM some_table_not_in_the_allowlist"
        return "irrelevant"

    _stub_gemini(monkeypatch, fake_generate)
    monkeypatch.setattr(db_query_service, "execute_readonly_query", lambda sql: pytest.fail("must never execute"))

    result = _run(db_query_service.answer_database_question_full("how many leads came today?"))

    assert calls["n"] == db_query_service.SQL_MAX_CORRECTIVE_RETRIES + 1
    assert result["rows"] is None
    assert result["answer"] == db_query_service.FALLBACK_ANSWER


def test_postgres_sql_error_on_every_attempt_is_bounded_not_a_storm(monkeypatch):
    """DatabaseQuerySqlError (a real Postgres syntax/undefined-column
    error) on EVERY attempt, not just the first (test_db_query_service_
    retry_improvements.py's own test for this only covers recovering on
    the second attempt) - proves the storm bound holds for this failure
    mode too."""

    from services.db_client import DatabaseQuerySqlError

    _stub_schema(monkeypatch)
    sql_gen_calls = {"n": 0}

    async def fake_generate(prompt, thinking_budget=None):
        if _is_sql_gen_prompt(prompt):
            sql_gen_calls["n"] += 1
            return f"SELECT nonexistent_column_{sql_gen_calls['n']} FROM leads"
        return "irrelevant"

    _stub_gemini(monkeypatch, fake_generate)

    exec_calls = {"n": 0}

    def fake_execute(sql):
        exec_calls["n"] += 1
        raise DatabaseQuerySqlError('column "nonexistent_column" does not exist')

    monkeypatch.setattr(db_query_service, "execute_readonly_query", fake_execute)

    result = _run(db_query_service.answer_database_question_full("how many leads came today?"))

    assert sql_gen_calls["n"] == db_query_service.SQL_MAX_CORRECTIVE_RETRIES + 1
    assert exec_calls["n"] == db_query_service.SQL_MAX_CORRECTIVE_RETRIES + 1
    assert result["rows"] is None
    assert result["answer"] == db_query_service.FALLBACK_ANSWER


# ---------------------------------------------------------------------
# 5. DATABASE FAILURE TESTS
# ---------------------------------------------------------------------


def test_db_unavailable_at_schema_load_returns_safe_fallback_never_fabricates(monkeypatch):
    """DB unavailable/connection failure BEFORE any SQL is even
    generated (schema introspection itself fails) - the earliest possible
    DB failure point. Must degrade to the fixed fallback text, never a
    Gemini call that could hallucinate a plausible-sounding number."""

    def fail_schema():
        raise DatabaseError("could not connect to server: Connection refused")

    monkeypatch.setattr(db_query_service, "get_schema_description", fail_schema)

    generate_called = {"yes": False}

    async def fake_generate(prompt, thinking_budget=None):
        generate_called["yes"] = True
        return "SELECT 1"

    monkeypatch.setattr(db_query_service, "generate", fake_generate)
    monkeypatch.setattr(db_query_service, "generate_stream", _stream_from(fake_generate))

    result = _run(db_query_service.answer_database_question_full("how many leads came today?"))

    assert generate_called["yes"] is False  # never even tried to generate SQL
    assert result["answer"] == db_query_service.FALLBACK_ANSWER
    assert result["sql"] is None
    assert result["rows"] is None


def test_query_timeout_is_a_distinct_safe_message_not_a_fabricated_number(monkeypatch):
    _stub_schema(monkeypatch)

    async def fake_generate(prompt, thinking_budget=None):
        if _is_sql_gen_prompt(prompt):
            return "SELECT COUNT(*) FROM leads"
        return "irrelevant"

    _stub_gemini(monkeypatch, fake_generate)

    def fake_execute(sql):
        raise DatabaseQueryTimeoutError("canceled due to statement timeout")

    monkeypatch.setattr(db_query_service, "execute_readonly_query", fake_execute)

    result = _run(db_query_service.answer_database_question_full("how many leads came today?"))

    assert result["rows"] is None
    assert "narrow" in result["answer"].lower() or "too broad" in result["answer"].lower() or "timeout" in result["answer"].lower()


def test_query_too_expensive_guard_never_runs_the_real_query(monkeypatch):
    _stub_schema(monkeypatch)

    async def fake_generate(prompt, thinking_budget=None):
        if _is_sql_gen_prompt(prompt):
            return "SELECT COUNT(*) FROM leads"
        return "irrelevant"

    _stub_gemini(monkeypatch, fake_generate)

    def fake_execute(sql):
        raise DatabaseQueryTooExpensiveError("planner estimated 50000000 rows")

    monkeypatch.setattr(db_query_service, "execute_readonly_query", fake_execute)

    result = _run(db_query_service.answer_database_question_full("how many leads came today?"))

    assert result["rows"] is None


def test_connection_pool_exhaustion_is_treated_as_a_generic_safe_failure(monkeypatch):
    """Simulates SQLAlchemy's own QueuePool exhaustion error (raised when
    every one of the engine's pool_size + max_overflow connections is
    already checked out and pool_timeout elapses waiting for one - see
    db_client.get_engine()'s pool_size=5, max_overflow=2 configuration).
    db_client.execute_readonly_query has no special-case for this SQLSTATE-
    less, connector-level error - it should fall into the same plain
    DatabaseError/generic-fallback path as any other connection failure,
    never fabricate a number."""

    _stub_schema(monkeypatch)

    async def fake_generate(prompt, thinking_budget=None):
        if _is_sql_gen_prompt(prompt):
            return "SELECT COUNT(*) FROM leads"
        return "irrelevant"

    _stub_gemini(monkeypatch, fake_generate)

    def fake_execute(sql):
        # The exact shape/wording SQLAlchemy's QueuePool raises on
        # exhaustion (TimeoutError: QueuePool limit of size N overflow M
        # reached, connection timed out) - db_query_service should treat
        # this exactly like any other DatabaseError.
        raise DatabaseError(
            "QueuePool limit of size 5 overflow 2 reached, connection timed out, timeout 30"
        )

    monkeypatch.setattr(db_query_service, "execute_readonly_query", fake_execute)

    result = _run(db_query_service.answer_database_question_full("how many leads came today?"))

    assert result["rows"] is None
    assert result["answer"] == db_query_service.FALLBACK_ANSWER


def test_invalid_generated_sql_causing_a_real_postgres_error_does_not_fabricate(monkeypatch):
    from services.db_client import DatabaseQuerySqlError

    _stub_schema(monkeypatch)

    async def fake_generate(prompt, thinking_budget=None):
        if _is_sql_gen_prompt(prompt):
            return "SELECT nonexistent_column FROM leads"
        return "irrelevant"

    _stub_gemini(monkeypatch, fake_generate)
    monkeypatch.setattr(
        db_query_service, "execute_readonly_query",
        lambda sql: (_ for _ in ()).throw(DatabaseQuerySqlError('column "nonexistent_column" does not exist')),
    )

    result = _run(db_query_service.answer_database_question_full("how many leads came today?"))

    assert result["rows"] is None
    assert result["answer"] == db_query_service.FALLBACK_ANSWER
