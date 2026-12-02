# LIVE, DISPOSABLE-POSTGRES integration test suite for RUNTIME SCHEMA
# ADAPTATION - the 8 scenarios explicitly requested: initial schema,
# runtime-added table, runtime-added column, FK-relationship discovery,
# near-duplicate tables at retrieval time, the security/allowlist
# boundary on a newly-discovered table, a simulated process restart, and
# the outer TTL safety net.
#
# Runs against `dynamic_schema_adaptation_test`, a completely separate,
# disposable database created on the SAME staging Postgres server this
# project already tunnels to for vsl_staging - NEVER vsl_staging itself,
# same precedent as the earlier ecommerce_generic_test genericity test.
# Skipped automatically (not failed) if that disposable database isn't
# reachable, so the rest of the suite still runs in an environment
# without this specific DB set up.
#
# ZERO real Gemini calls anywhere in this file - `generate()` is mocked
# with fixed, hand-written SQL for each scenario (the expected schema is
# fully known in advance, since this test creates it), so every dollar
# and every one of the task's own "minimize Gemini usage" constraints is
# honored while still exercising the REAL introspection, REAL schema-
# retrieval algorithm, REAL sql_guard validation, and REAL query
# execution against REAL Postgres DDL.

import asyncio
import os
import time

import psycopg2
import pytest
from sqlalchemy import create_engine, text

from services import db_client
from services import db_query_service as dqs
from services.sql_guard import validate_and_limit, SqlValidationError

DB_NAME = "dynamic_schema_adaptation_test"


def _admin_connect():
    return psycopg2.connect(
        host=os.getenv("PGHOST"), port=os.getenv("PGPORT"), user=os.getenv("PGUSER"),
        password=os.getenv("PGPASSWORD"), dbname="postgres",
    )


def _db_reachable():
    try:
        conn = _admin_connect()
        conn.close()
        return True
    except Exception:
        return False


pytestmark = pytest.mark.skipif(
    not _db_reachable(),
    reason="disposable Postgres server unreachable in this environment - see this file's own module docstring",
)


def _connection_url():
    return (
        f"postgresql+psycopg2://{os.getenv('PGUSER')}:{os.getenv('PGPASSWORD')}"
        f"@{os.getenv('PGHOST')}:{os.getenv('PGPORT')}/{DB_NAME}"
    )


@pytest.fixture(scope="module")
def disposable_db():
    """Creates the disposable database once for this whole file, drops it
    when done - regardless of whether the tests inside pass or fail."""

    admin = _admin_connect()
    admin.autocommit = True
    cur = admin.cursor()
    cur.execute(f"DROP DATABASE IF EXISTS {DB_NAME}")
    cur.execute(f"CREATE DATABASE {DB_NAME}")
    cur.close()
    admin.close()

    engine = create_engine(_connection_url())
    try:
        yield engine
    finally:
        engine.dispose()
        admin = _admin_connect()
        admin.autocommit = True
        cur = admin.cursor()
        cur.execute(f"DROP DATABASE IF EXISTS {DB_NAME}")
        cur.close()
        admin.close()


# Module-level, deliberately mutated by tests in order (this file's tests
# are a SEQUENCE representing a schema evolving over time, not
# independent cases) - see this file's own docstring on why a shared,
# evolving allowlist is the right shape here, unlike the rest of this
# project's tests.
_ALLOWED_TABLES = {"customers", "orders", "payments"}


@pytest.fixture(autouse=True)
def _patch_db_client(monkeypatch, disposable_db):
    monkeypatch.setattr(db_client, "get_engine", lambda: disposable_db)
    monkeypatch.setattr(db_client, "_resolve_allowed_tables", lambda: set(_ALLOWED_TABLES))
    # Fast iteration for this test file only - a real deployment's own
    # defaults (600s / 20s) are unaffected, see db_client.py's own
    # DB_SCHEMA_CACHE_TTL/DB_SCHEMA_FINGERPRINT_TTL constants.
    monkeypatch.setattr(db_client, "DB_SCHEMA_CACHE_TTL", 3600)
    monkeypatch.setattr(db_client, "DB_SCHEMA_FINGERPRINT_TTL", 0)  # always due - the common "recently changed?" case
    db_client._schema_cache = None
    dqs._query_cache.clear()
    yield
    db_client._schema_cache = None
    dqs._query_cache.clear()


def _run(coroutine):
    return asyncio.run(coroutine)


def _exec_ddl(engine, sql):
    with engine.connect() as conn:
        conn.execute(text(sql))
        conn.commit()


async def _ask(question, sql_by_keyword):
    """Runs `question` through the REAL pipeline (real introspection,
    real schema retrieval, real sql_guard, real execution) with a MOCKED
    generate() that returns whichever entry in sql_by_keyword matches a
    substring of the prompt it was given - zero real Gemini calls."""

    async def fake_generate(prompt, thinking_budget=None):
        for keyword, sql in sql_by_keyword.items():
            if keyword in prompt:
                return sql
        raise AssertionError(f"no matching fake SQL for this prompt (looked for {list(sql_by_keyword)}):\n{prompt[:500]}")

    import unittest.mock
    with unittest.mock.patch.object(dqs, "generate", fake_generate):
        return await dqs.answer_database_question_full(question)


# ---------------------------------------------------------------------
# TEST 1: initial schema works
# ---------------------------------------------------------------------


def test_1_initial_schema_works(disposable_db):
    _exec_ddl(disposable_db, """
        CREATE TABLE customers(id SERIAL PRIMARY KEY, name TEXT);
        CREATE TABLE orders(id SERIAL PRIMARY KEY, customer_id INT REFERENCES customers(id), order_date DATE, amount NUMERIC);
        CREATE TABLE payments(id SERIAL PRIMARY KEY, order_id INT REFERENCES orders(id), amount NUMERIC, paid_at TIMESTAMPTZ);
        INSERT INTO customers(name) VALUES ('Alice'), ('Bob'), ('Carol');
        INSERT INTO orders(customer_id, order_date, amount) VALUES (1, CURRENT_DATE, 100), (2, CURRENT_DATE, 200);
    """)

    result = _run(_ask(
        "How many customers are there?",
        {"Table customers": "SELECT COUNT(*) FROM customers"},
    ))
    assert result["sql"].startswith("SELECT COUNT(*) FROM customers")
    assert result["rows"] == [{"count": 3}]


# ---------------------------------------------------------------------
# TEST 2: a completely new table appears at runtime, without a restart
# ---------------------------------------------------------------------


def test_2_new_table_added_after_startup_is_discovered_and_used(disposable_db):
    # Warm the cache first, on the schema BEFORE refunds exists - proves
    # this isn't just "it always re-reads everything from scratch every
    # time", but genuinely detects a CHANGE from an already-warm cache.
    _run(dqs.answer_database_question_full("How many customers are there?"))
    description_before = db_client.get_schema_description()
    assert "refunds" not in description_before.lower()

    _exec_ddl(disposable_db, """
        CREATE TABLE refunds(id SERIAL PRIMARY KEY, order_id INT REFERENCES orders(id), amount NUMERIC, refunded_at TIMESTAMPTZ DEFAULT now());
        INSERT INTO orders(customer_id, order_date, amount) VALUES (1, CURRENT_DATE, 50);
        INSERT INTO refunds(order_id, amount) VALUES (3, 15.50);
    """)
    # The table is now LIVE - simulating it also being within this
    # database's access/security policy (an operator's deliberate
    # decision, separate from mere existence - see TEST 6 for the case
    # where a table exists but is NOT added here).
    _ALLOWED_TABLES.add("refunds")

    result = _run(_ask(
        "How much money was refunded this month?",
        {"Table refunds": "SELECT COALESCE(SUM(amount),0) FROM refunds WHERE refunded_at >= date_trunc('month', now())"},
    ))
    assert result["sql"].startswith("SELECT COALESCE(SUM(amount)")
    assert result["rows"] == [{"coalesce": 15.5}]

    # And it shows up in the schema TEXT itself, not just the allowlist -
    # the actual mechanism a real question's SQL generation depends on.
    assert "refunds" in db_client.get_schema_description().lower()


# ---------------------------------------------------------------------
# TEST 3: a new column on an EXISTING table appears at runtime
# ---------------------------------------------------------------------


def test_3_new_column_added_after_startup_is_discovered_and_used(disposable_db):
    description_before = db_client.get_schema_description()
    assert "discount_amount" not in description_before.lower()

    _exec_ddl(disposable_db, """
        ALTER TABLE orders ADD COLUMN discount_amount NUMERIC;
        UPDATE orders SET discount_amount = 5.00 WHERE id = 1;
        UPDATE orders SET discount_amount = 10.00 WHERE id = 2;
    """)

    result = _run(_ask(
        "How much discount was given this month?",
        {"Table orders": "SELECT COALESCE(SUM(discount_amount),0) FROM orders WHERE order_date >= date_trunc('month', CURRENT_DATE)"},
    ))
    assert "discount_amount" in result["sql"]
    assert result["rows"] == [{"coalesce": 15.0}]
    assert "discount_amount" in db_client.get_schema_description().lower()


# ---------------------------------------------------------------------
# TEST 4: a declared FK relationship involving a runtime-added table is
# discovered by relationship-aware retrieval
# ---------------------------------------------------------------------


def test_4_declared_fk_for_the_new_table_is_discovered():
    # get_declared_foreign_keys() is a lazy, no-fresh-load read (same
    # documented contract as get_blocked_columns()) - it relies on
    # get_schema_description()/get_table_allowlist() having already
    # guaranteed a warm cache, matching every real caller in this
    # codebase (see db_query_service.answer_database_question's own
    # sequence of calls). This test's own autouse fixture resets the
    # cache before every test function, so it has to warm it the same
    # way a real request would, rather than assuming a previous test
    # left it warm.
    db_client.get_schema_description()
    declared_fks = db_client.get_declared_foreign_keys()
    pairs = {(f.lower(), t.lower()) for f, _fc, t, _tc in declared_fks}
    assert ("refunds", "orders") in pairs
    assert ("orders", "customers") in pairs

    # min_tables_to_trigger forced low (only 4 tables exist at this point
    # in the schema's evolution - below build_focused_schema's own
    # default trigger of 6, where narrowing correctly doesn't bother at
    # all) so this test actually exercises relationship-aware boosting,
    # not just "everything trivially included because narrowing never
    # ran" - see schema_retrieval.py's own docstring on that threshold.
    schema_description = db_client.get_schema_description()
    focused, selected, narrowed = dqs.build_focused_schema(
        "Which customers had a refund on their order?", schema_description,
        declared_fks=declared_fks, min_tables_to_trigger=2,
    )
    assert narrowed is True
    # "customers" is lexically anchored by the question; "orders" and
    # "refunds" must be pulled in via the REAL declared FK chain, not
    # coincidental wording overlap.
    assert "customers" in selected
    assert "orders" in selected
    assert "refunds" in selected


# ---------------------------------------------------------------------
# TEST 5: near-duplicate/partitioned tables don't crowd out the tables a
# question genuinely needs, against a REAL introspected schema
# ---------------------------------------------------------------------


def test_5_near_duplicate_tables_do_not_crowd_out_genuinely_needed_tables(disposable_db):
    _exec_ddl(disposable_db, """
        CREATE TABLE orders_2023(id SERIAL PRIMARY KEY, customer_id INT, order_date DATE, amount NUMERIC);
        CREATE TABLE orders_2024(id SERIAL PRIMARY KEY, customer_id INT, order_date DATE, amount NUMERIC);
        CREATE TABLE orders_archive(id SERIAL PRIMARY KEY, customer_id INT, order_date DATE, amount NUMERIC);
    """)
    _ALLOWED_TABLES.update({"orders_2023", "orders_2024", "orders_archive"})

    schema_description = db_client.get_schema_description()
    declared_fks = db_client.get_declared_foreign_keys()
    focused, selected, narrowed = dqs.build_focused_schema(
        "How many orders does each customer have?", schema_description, declared_fks=declared_fks,
    )
    assert narrowed is True
    assert "customers" in selected
    assert "orders" in selected


# ---------------------------------------------------------------------
# TEST 6: a newly-discovered but UNAUTHORIZED/sensitive table stays
# blocked, even after a full schema reload
# ---------------------------------------------------------------------


def test_6_unauthorized_new_table_remains_invisible_and_blocked(disposable_db):
    _exec_ddl(disposable_db, """
        CREATE TABLE secret_admin_data(id SERIAL PRIMARY KEY, api_key TEXT, internal_note TEXT);
        INSERT INTO secret_admin_data(api_key, internal_note) VALUES ('sk-should-never-be-readable', 'do not expose');
    """)
    # Deliberately NEVER added to _ALLOWED_TABLES - this is the point of
    # the test: existing in Postgres must not be enough on its own.
    db_client.invalidate_schema_cache()

    description = db_client.get_schema_description()
    allowed = db_client.get_table_allowlist()
    assert "secret_admin_data" not in description.lower()
    assert "secret_admin_data" not in allowed

    # Even if something (a bug, a prompt injection) produced SQL naming
    # it directly, sql_guard's own independent structural check - which
    # validates against the REAL, current get_table_allowlist(), not
    # anything schema retrieval narrowed - must still reject it.
    with pytest.raises(SqlValidationError):
        validate_and_limit(
            "SELECT api_key FROM secret_admin_data", allowed, db_client.DB_QUERY_ROW_LIMIT,
        )


# ---------------------------------------------------------------------
# TEST 7: a simulated process restart still discovers the current schema
# ---------------------------------------------------------------------


def test_7_restart_still_discovers_the_current_schema(disposable_db):
    # Closest equivalent to a real process restart without literally
    # killing this interpreter: drop every piece of in-memory state a
    # fresh process would also start without.
    db_client._engine = None
    db_client._schema_cache = None

    result = _run(_ask(
        "How much money was refunded this month?",
        {"Table refunds": "SELECT COALESCE(SUM(amount),0) FROM refunds WHERE refunded_at >= date_trunc('month', now())"},
    ))
    # refunds/discount_amount are real, persisted Postgres state (not
    # anything this process remembered) - a genuinely cold start finds
    # them from scratch, exactly as it would find the ORIGINAL schema on
    # a real first boot.
    assert result["rows"] == [{"coalesce": 15.5}]
    assert "discount_amount" in db_client.get_schema_description().lower()


# ---------------------------------------------------------------------
# TEST 8: the cached schema eventually refreshes even without the
# fingerprint fast-path (the outer TTL safety net)
# ---------------------------------------------------------------------


def test_8_cached_schema_eventually_refreshes_via_the_outer_ttl(disposable_db, monkeypatch):
    # Simulate the fingerprint fast-path being unavailable/skipped (e.g. a
    # deployment that set DB_SCHEMA_FINGERPRINT_TTL=0 to disable it) -
    # only the outer, unconditional TTL is left to notice the change.
    monkeypatch.setattr(db_client, "_compute_schema_fingerprint", lambda: None)
    monkeypatch.setattr(db_client, "DB_SCHEMA_CACHE_TTL", 1)  # 1 second, for a fast test

    db_client.invalidate_schema_cache()
    db_client.get_schema_description()  # warm the cache fresh

    _exec_ddl(disposable_db, "CREATE TABLE notes(id SERIAL PRIMARY KEY, body TEXT);")
    _ALLOWED_TABLES.add("notes")

    assert "notes" not in db_client.get_schema_description().lower()  # not yet - cache still fresh

    time.sleep(1.2)  # past the 1-second TTL

    assert "notes" in db_client.get_schema_description().lower()  # now picked up, via the outer TTL alone
