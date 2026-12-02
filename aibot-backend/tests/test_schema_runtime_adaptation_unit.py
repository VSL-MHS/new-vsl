# Unit tests (mocked DB, no live connection) for RUNTIME SCHEMA ADAPTATION
# - services/db_client.py's two-tier schema refresh (a cheap fingerprint
# check between the full DB_SCHEMA_CACHE_TTL reloads) and services/
# db_query_service.py's refresh-on-unknown-column/table hook. See
# tests/test_schema_runtime_adaptation_live.py for the live, disposable-
# Postgres end-to-end version of the same requirement (new table/column/
# FK actually discovered and used, security boundary preserved).

import asyncio

import pytest

from services import db_client
from services import db_query_service as dqs
from services.db_client import DatabaseQuerySqlError


@pytest.fixture(autouse=True)
def _reset_schema_cache():
    # Module-level global, same "reset before and after" pattern this
    # project's other module-level-state tests already use.
    db_client._schema_cache = None
    yield
    db_client._schema_cache = None


def _run(coroutine):
    return asyncio.run(coroutine)


# ---------------------------------------------------------------------
# _hash_columns / _compute_schema_fingerprint
# ---------------------------------------------------------------------


def test_hash_columns_is_order_independent():
    a = db_client._hash_columns([("orders", "id", "integer"), ("orders", "total", "numeric")])
    b = db_client._hash_columns([("orders", "total", "numeric"), ("orders", "id", "integer")])
    assert a == b


def test_hash_columns_changes_when_a_column_is_added():
    before = db_client._hash_columns([("orders", "id", "integer")])
    after = db_client._hash_columns([("orders", "id", "integer"), ("orders", "discount", "numeric")])
    assert before != after


def test_compute_schema_fingerprint_returns_empty_hash_when_nothing_is_allowed(monkeypatch):
    monkeypatch.setattr(db_client, "_resolve_allowed_tables", lambda: set())
    fp = db_client._compute_schema_fingerprint()
    assert fp == db_client._hash_columns([])


def test_compute_schema_fingerprint_queries_only_allowed_tables(monkeypatch):
    monkeypatch.setattr(db_client, "_resolve_allowed_tables", lambda: {"orders"})

    captured = {}

    class FakeRow:
        def __init__(self, t, c, d):
            self.table_name, self.column_name, self.data_type = t, c, d

    class FakeConn:
        def execute(self, stmt, params):
            captured["tables"] = params["tables"]
            return [FakeRow("orders", "id", "integer"), FakeRow("orders", "total", "numeric")]

        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

    class FakeEngine:
        def connect(self):
            return FakeConn()

    monkeypatch.setattr(db_client, "get_engine", lambda: FakeEngine())

    fp = db_client._compute_schema_fingerprint()

    assert captured["tables"] == ["orders"]
    assert fp == db_client._hash_columns([("orders", "id", "integer"), ("orders", "total", "numeric")])


def test_compute_schema_fingerprint_returns_none_on_failure_rather_than_raising(monkeypatch):
    monkeypatch.setattr(db_client, "_resolve_allowed_tables", lambda: {"orders"})

    def boom():
        raise RuntimeError("connection blip")

    monkeypatch.setattr(db_client, "get_engine", boom)
    assert db_client._compute_schema_fingerprint() is None


# ---------------------------------------------------------------------
# _ensure_schema_loaded's three-tier logic
# ---------------------------------------------------------------------


def test_no_cache_yet_triggers_a_full_load(monkeypatch):
    calls = {"load": 0}

    def fake_load():
        calls["load"] += 1
        return {"description": "d", "cached_at": __import__("time").time(), "fingerprint": "fp1", "fingerprint_checked_at": __import__("time").time()}

    monkeypatch.setattr(db_client, "_load_schema", fake_load)
    result = db_client._ensure_schema_loaded()
    assert calls["load"] == 1
    assert result["description"] == "d"


def test_fresh_cache_within_both_ttls_does_no_db_work_at_all(monkeypatch):
    import time
    now = time.time()
    db_client._schema_cache = {
        "description": "cached", "cached_at": now, "fingerprint": "fp1", "fingerprint_checked_at": now,
    }

    def fail_load():
        raise AssertionError("must not reload - neither TTL elapsed")

    def fail_fingerprint():
        raise AssertionError("must not even check the fingerprint - its own TTL hasn't elapsed")

    monkeypatch.setattr(db_client, "_load_schema", fail_load)
    monkeypatch.setattr(db_client, "_compute_schema_fingerprint", fail_fingerprint)

    result = db_client._ensure_schema_loaded()
    assert result["description"] == "cached"


def test_fingerprint_check_due_but_unchanged_skips_the_full_reload(monkeypatch):
    import time
    stale_check = time.time() - db_client.DB_SCHEMA_FINGERPRINT_TTL - 1
    db_client._schema_cache = {
        "description": "cached", "cached_at": time.time(), "fingerprint": "fp1", "fingerprint_checked_at": stale_check,
    }

    def fail_load():
        raise AssertionError("must not do a full reload when the fingerprint is unchanged")

    monkeypatch.setattr(db_client, "_load_schema", fail_load)
    monkeypatch.setattr(db_client, "_compute_schema_fingerprint", lambda: "fp1")

    result = db_client._ensure_schema_loaded()
    assert result["description"] == "cached"
    # The check timestamp must still advance, so the next request within
    # DB_SCHEMA_FINGERPRINT_TTL doesn't re-check again immediately.
    assert result["fingerprint_checked_at"] > stale_check


def test_fingerprint_check_due_and_changed_triggers_an_immediate_full_reload(monkeypatch):
    import time
    stale_check = time.time() - db_client.DB_SCHEMA_FINGERPRINT_TTL - 1
    db_client._schema_cache = {
        "description": "stale", "cached_at": time.time(), "fingerprint": "fp1", "fingerprint_checked_at": stale_check,
    }

    def fake_load():
        return {"description": "fresh", "cached_at": time.time(), "fingerprint": "fp2", "fingerprint_checked_at": time.time()}

    monkeypatch.setattr(db_client, "_load_schema", fake_load)
    monkeypatch.setattr(db_client, "_compute_schema_fingerprint", lambda: "fp2")  # differs from cached "fp1"

    result = db_client._ensure_schema_loaded()
    assert result["description"] == "fresh"


def test_a_fingerprint_check_that_fails_degrades_to_assuming_unchanged(monkeypatch):
    import time
    stale_check = time.time() - db_client.DB_SCHEMA_FINGERPRINT_TTL - 1
    db_client._schema_cache = {
        "description": "cached", "cached_at": time.time(), "fingerprint": "fp1", "fingerprint_checked_at": stale_check,
    }

    def fail_load():
        raise AssertionError("a failed fingerprint check must not force a reload")

    monkeypatch.setattr(db_client, "_load_schema", fail_load)
    monkeypatch.setattr(db_client, "_compute_schema_fingerprint", lambda: None)  # best-effort failure signal

    result = db_client._ensure_schema_loaded()
    assert result["description"] == "cached"


def test_full_ttl_elapsed_always_reloads_even_if_fingerprint_would_say_unchanged(monkeypatch):
    import time
    expired = time.time() - db_client.DB_SCHEMA_CACHE_TTL - 1
    db_client._schema_cache = {
        "description": "stale", "cached_at": expired, "fingerprint": "fp1", "fingerprint_checked_at": time.time(),
    }

    calls = {"load": 0}

    def fake_load():
        calls["load"] += 1
        return {"description": "fresh", "cached_at": time.time(), "fingerprint": "fp1", "fingerprint_checked_at": time.time()}

    def fail_fingerprint():
        raise AssertionError("the outer TTL path must reload unconditionally, never consult the fingerprint first")

    monkeypatch.setattr(db_client, "_load_schema", fake_load)
    monkeypatch.setattr(db_client, "_compute_schema_fingerprint", fail_fingerprint)

    result = db_client._ensure_schema_loaded()
    assert calls["load"] == 1
    assert result["description"] == "fresh"


def test_invalidate_schema_cache_forces_the_next_call_to_fully_reload():
    import time
    db_client._schema_cache = {
        "description": "stale", "cached_at": time.time(), "fingerprint": "fp1", "fingerprint_checked_at": time.time(),
    }
    db_client.invalidate_schema_cache()
    assert db_client._schema_cache is None
    assert db_client._schema_cache_expired() is True


# ---------------------------------------------------------------------
# db_query_service._resolve_sql_and_rows' refresh_schema hook
# ---------------------------------------------------------------------


@pytest.fixture(autouse=True)
def _reset_query_cache():
    dqs._query_cache.clear()
    yield
    dqs._query_cache.clear()


def _stub_schema_and_execute(monkeypatch, fake_generate, fake_execute):
    monkeypatch.setattr(dqs, "generate", fake_generate)
    monkeypatch.setattr(dqs, "execute_readonly_query", fake_execute)


def test_refresh_schema_is_called_exactly_once_on_an_unknown_column_error(monkeypatch):
    generate_calls = []
    refresh_calls = {"n": 0}

    async def fake_generate(prompt, thinking_budget=None):
        generate_calls.append(prompt)
        if len(generate_calls) == 1:
            return "SELECT refunds_total FROM orders"  # references a column that doesn't exist YET
        return "SELECT discount_amount FROM orders"  # the "newly added" column, now visible post-refresh

    def fake_execute(sql):
        if "refunds_total" in sql:
            raise DatabaseQuerySqlError('column "refunds_total" does not exist')
        return [{"discount_amount": 42}]

    _stub_schema_and_execute(monkeypatch, fake_generate, fake_execute)

    async def fake_refresh():
        refresh_calls["n"] += 1
        return "Table orders(id int, discount_amount numeric)", {"orders"}

    timings = {}
    outcome = _run(dqs._resolve_sql_and_rows(
        "how much discount was given?", "Table orders(id int)", {"orders"}, timings,
        refresh_schema=fake_refresh,
    ))

    assert refresh_calls["n"] == 1
    assert outcome[0] == "ok"
    assert outcome[1].startswith("SELECT discount_amount FROM orders")


def test_refresh_schema_is_never_called_again_after_a_second_unknown_column_error(monkeypatch):
    # A SECOND unknown-column error after already refreshing once means
    # this is a genuine hallucination, not staleness - re-refreshing again
    # wouldn't fix that, so it must not be attempted again.
    refresh_calls = {"n": 0}

    async def fake_generate(prompt, thinking_budget=None):
        return "SELECT nonexistent_column FROM orders"

    def fake_execute(sql):
        raise DatabaseQuerySqlError('column "nonexistent_column" does not exist')

    _stub_schema_and_execute(monkeypatch, fake_generate, fake_execute)

    async def fake_refresh():
        refresh_calls["n"] += 1
        return "Table orders(id int)", {"orders"}

    timings = {}
    outcome = _run(dqs._resolve_sql_and_rows(
        "bogus question", "Table orders(id int)", {"orders"}, timings,
        refresh_schema=fake_refresh,
    ))

    assert refresh_calls["n"] == 1  # only once, even though every attempt failed
    assert outcome[0] == "fallback"


def test_omitting_refresh_schema_reproduces_original_behavior_unchanged(monkeypatch):
    # No refresh_schema passed at all - every existing caller/test that
    # doesn't pass this must be completely unaffected.
    async def fake_generate(prompt, thinking_budget=None):
        return "SELECT id FROM orders"

    def fake_execute(sql):
        return [{"id": 1}]

    _stub_schema_and_execute(monkeypatch, fake_generate, fake_execute)

    timings = {}
    outcome = _run(dqs._resolve_sql_and_rows(
        "how many orders?", "Table orders(id int)", {"orders"}, timings,
    ))
    assert outcome[0] == "ok"


def test_a_failing_refresh_degrades_to_retrying_with_the_original_schema(monkeypatch):
    async def fake_generate(prompt, thinking_budget=None):
        return "SELECT bogus_column FROM orders"

    def fake_execute(sql):
        raise DatabaseQuerySqlError('column "bogus_column" does not exist')

    _stub_schema_and_execute(monkeypatch, fake_generate, fake_execute)

    async def failing_refresh():
        raise RuntimeError("db connection blip during refresh")

    timings = {}
    # Must not raise/crash the whole request just because the refresh
    # attempt itself failed - degrades to the plain retry-exhausted
    # fallback, same as if refresh_schema had never been passed.
    outcome = _run(dqs._resolve_sql_and_rows(
        "bogus question", "Table orders(id int)", {"orders"}, timings,
        refresh_schema=failing_refresh,
    ))
    assert outcome[0] == "fallback"
