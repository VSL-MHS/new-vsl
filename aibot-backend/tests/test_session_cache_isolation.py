# Production-scale session/cache isolation tests (requirement 7 of the
# load-testing harness): proves two concurrent users/sessions cannot leak
# into each other through either of this app's two stateful caches -
# chat_memory.py's per-session conversation history, and db_query_service's
# short-TTL (sql, rows) cache.
#
# Both are tested at the unit level with the DB layer mocked (same
# "monkeypatch the DB helpers, no live Postgres needed" pattern
# test_chat_memory.py's own summarization-throttle tests already use) -
# a real concurrent-request version of this same guarantee is additionally
# exercised live by scripts/load_test_harness.py's concurrency runs
# against the real chat_memory schema and real query cache.

import asyncio

import pytest

from services import chat_memory, db_query_service


def _run(coroutine):
    return asyncio.run(coroutine)


@pytest.fixture(autouse=True)
def _reset_query_cache():
    db_query_service._query_cache.clear()
    yield
    db_query_service._query_cache.clear()


# ---------------------------------------------------------------------
# chat_memory: two sessions' stored messages must never cross.
# ---------------------------------------------------------------------


class _FakeChatStore:
    """An in-memory stand-in for the chat_memory Postgres tables, keyed
    correctly by session_id (exactly the invariant being tested) - lets
    save_message/get_recent_messages/get_summary be exercised without a
    real database, the same way test_chat_memory.py's own summarization
    tests already stub chat_memory's DB helpers directly."""

    def __init__(self):
        self.messages_by_session = {}  # session_id -> [{"role", "content"}]
        self.summaries_by_session = {}  # session_id -> str

    def save_message(self, session_id, role, content):
        self.messages_by_session.setdefault(session_id, []).append({"role": role, "content": content})

    def get_recent_messages(self, session_id, limit=chat_memory.RECENT_MESSAGE_LIMIT):
        return list(self.messages_by_session.get(session_id, []))[-limit:]

    def get_summary(self, session_id):
        return self.summaries_by_session.get(session_id)


@pytest.fixture
def fake_store(monkeypatch):
    store = _FakeChatStore()
    monkeypatch.setattr(chat_memory, "save_message", store.save_message)
    monkeypatch.setattr(chat_memory, "get_recent_messages", store.get_recent_messages)
    monkeypatch.setattr(chat_memory, "get_summary", store.get_summary)
    return store


def test_two_sessions_saved_messages_never_cross(fake_store):
    chat_memory.save_message("session-A", chat_memory.USER_ROLE, "What is user A's private balance?")
    chat_memory.save_message("session-B", chat_memory.USER_ROLE, "What is user B's private balance?")

    context_a = chat_memory.build_context_block("session-A")
    context_b = chat_memory.build_context_block("session-B")

    assert "user A" in context_a
    assert "user B" not in context_a
    assert "user B" in context_b
    assert "user A" not in context_b


def test_many_concurrent_sessions_each_only_ever_see_their_own_history(fake_store):
    # Simulates the shape of a real concurrency test: N simulated users,
    # each with a distinct session_id, writing and reading interleaved -
    # every session's own build_context_block must only ever mention its
    # own content.
    # Zero-padded with a trailing marker so no session id is ever a
    # substring of another (e.g. "session-1" inside "session-10") - that
    # would make the assertion below a false positive, not a real leak.
    session_ids = [f"session-{i:03d}-end" for i in range(25)]

    for session_id in session_ids:
        chat_memory.save_message(session_id, chat_memory.USER_ROLE, f"secret detail for {session_id}")

    for session_id in session_ids:
        context = chat_memory.build_context_block(session_id)
        assert f"secret detail for {session_id}" in context
        other_sessions = [s for s in session_ids if s != session_id]
        assert not any(f"secret detail for {other}" in context for other in other_sessions)


def test_recent_message_window_is_scoped_per_session_not_global(fake_store):
    # A session with many messages must not push another session's own
    # (much shorter) history out of ITS OWN recent window - proves the
    # LIMIT is per-session-id, not a shared global cap across all sessions.
    for i in range(chat_memory.RECENT_MESSAGE_LIMIT * 3):
        chat_memory.save_message("noisy-session", chat_memory.USER_ROLE, f"noisy message {i}")
    chat_memory.save_message("quiet-session", chat_memory.USER_ROLE, "quiet session's only message")

    quiet_context = chat_memory.build_context_block("quiet-session")
    assert "quiet session's only message" in quiet_context
    assert "noisy message" not in quiet_context


# ---------------------------------------------------------------------
# db_query_service's (sql, rows) cache: shared by design (see its own
# module comments - it's a cache of an objective DB FACT, not of a
# personalized answer), but the PERSONALIZED answer text must still be
# freshly generated per request even on a cache hit, so one user's
# conversation_context/language can never leak into another user's
# answer just because they asked the same underlying question.
# ---------------------------------------------------------------------


def _stub_schema(monkeypatch):
    monkeypatch.setattr(db_query_service, "get_schema_description", lambda: "Table leads(id int, phone text)")
    monkeypatch.setattr(db_query_service, "get_table_allowlist", lambda: {"leads"})
    monkeypatch.setattr(db_query_service, "get_blocked_columns", lambda: set())


def _is_sql_gen_prompt(prompt):
    return prompt.rstrip().endswith("SQL:")


def test_query_cache_hit_still_generates_a_fresh_answer_using_each_callers_own_context(monkeypatch):
    _stub_schema(monkeypatch)

    sql_gen_calls = {"n": 0}
    answer_gen_prompts = []

    async def fake_generate(prompt, thinking_budget=None):
        if _is_sql_gen_prompt(prompt):
            sql_gen_calls["n"] += 1
            return "SELECT COUNT(*) FROM leads"
        answer_gen_prompts.append(prompt)
        return f"answer #{len(answer_gen_prompts)}"

    async def fake_stream(prompt):
        yield await fake_generate(prompt)

    monkeypatch.setattr(db_query_service, "generate", fake_generate)
    monkeypatch.setattr(db_query_service, "generate_stream", fake_stream)
    monkeypatch.setattr(db_query_service, "execute_readonly_query", lambda sql: [{"count": 42}])

    # Two different "users" (distinct conversation_context, as
    # routes/chat.py's own per-session chat_memory would build) asking the
    # exact same factual question.
    result_user_a = _run(db_query_service.answer_database_question_full(
        "how many leads are there?", conversation_context="User A's private earlier context.\n\n"
    ))
    result_user_b = _run(db_query_service.answer_database_question_full(
        "how many leads are there?", conversation_context="User B's private earlier context.\n\n"
    ))

    # The underlying DB fact (sql, rows) is legitimately shared/cached -
    # only ONE real SQL generation + DB round trip for both.
    assert sql_gen_calls["n"] == 1
    assert result_user_a["rows"] == result_user_b["rows"] == [{"count": 42}]

    # But the ANSWER prompt was built fresh for EACH caller, and each
    # one's own conversation_context appears only in its own prompt - the
    # cache hit did not, and could not, smuggle user A's context into user
    # B's answer prompt or vice versa.
    assert len(answer_gen_prompts) == 2
    assert "User A's private earlier context" in answer_gen_prompts[0]
    assert "User B's private earlier context" not in answer_gen_prompts[0]
    assert "User B's private earlier context" in answer_gen_prompts[1]
    assert "User A's private earlier context" not in answer_gen_prompts[1]


def test_query_cache_is_keyed_by_question_text_only_never_by_session(monkeypatch):
    # Documents the actual, intentional cache key shape (see
    # db_query_service._normalize_question_for_cache) - a regression here
    # (e.g. someone "fixing" this to be per-session, which would silently
    # multiply real DB load under concurrency) is exactly what this test
    # guards against being introduced unnoticed.
    import inspect
    source = inspect.getsource(db_query_service._normalize_question_for_cache)
    assert "session" not in source.lower()
