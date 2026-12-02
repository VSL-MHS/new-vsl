# LIVE, DISPOSABLE-POSTGRES tests proving the semantic planner works on a
# schema that has nothing to do with the VSL/Pramo database:
#     customers, products, orders, order_items, shipments, returns
#
# What is REAL here: Postgres DDL/data, schema introspection
# (db_client), schema retrieval, plan validation against the introspected
# columns, the runtime schema fingerprint, sql_guard, query execution.
# What is MOCKED: Gemini only - hand-written planner JSON and SQL - so this
# file makes ZERO real Gemini calls. It runs against
# `semantic_planner_generic_test`, a disposable database created (and
# dropped) on the same Postgres server the project already tunnels to -
# NEVER vsl_staging. Skipped, not failed, when that server is unreachable.
#
# No VSL rules or relationships are active: BUSINESS_RULES /
# CURATED_RELATIONSHIPS are emptied so everything below comes from the
# discovered schema alone.

import asyncio
import json
import os

import psycopg2
import pytest
from sqlalchemy import create_engine, text

from services import business_rules, db_client, schema_relationships
from services import db_query_service as dqs
from services import semantic_planner as sp

DB_NAME = "semantic_planner_generic_test"


def _admin_connect():
    return psycopg2.connect(
        host=os.getenv("PGHOST"), port=os.getenv("PGPORT"), user=os.getenv("PGUSER"),
        password=os.getenv("PGPASSWORD"), dbname="postgres",
    )


def _db_reachable():
    try:
        _admin_connect().close()
        return True
    except Exception:
        return False


pytestmark = pytest.mark.skipif(not _db_reachable(), reason="disposable Postgres server unreachable in this environment")


def _url():
    return (f"postgresql+psycopg2://{os.getenv('PGUSER')}:{os.getenv('PGPASSWORD')}"
            f"@{os.getenv('PGHOST')}:{os.getenv('PGPORT')}/{DB_NAME}")


@pytest.fixture(scope="module")
def engine():
    admin = _admin_connect()
    admin.autocommit = True
    cur = admin.cursor()
    cur.execute(f"DROP DATABASE IF EXISTS {DB_NAME}")
    cur.execute(f"CREATE DATABASE {DB_NAME}")
    cur.close()
    admin.close()
    eng = create_engine(_url())
    with eng.connect() as conn:
        conn.execute(text("""
            CREATE TABLE customers(id SERIAL PRIMARY KEY, name TEXT, region TEXT);
            CREATE TABLE products(id SERIAL PRIMARY KEY, name TEXT, category TEXT);
            CREATE TABLE orders(id SERIAL PRIMARY KEY, customer_id INT REFERENCES customers(id),
                                created_at TIMESTAMPTZ, status TEXT);
            CREATE TABLE order_items(id SERIAL PRIMARY KEY, order_id INT REFERENCES orders(id),
                                     product_id INT REFERENCES products(id), quantity INT, line_total NUMERIC);
            CREATE TABLE shipments(id SERIAL PRIMARY KEY, order_id INT REFERENCES orders(id), carrier TEXT);
            CREATE TABLE returns(id SERIAL PRIMARY KEY, order_id INT REFERENCES orders(id), refund_amount NUMERIC);
            CREATE TABLE payroll_secrets(id SERIAL PRIMARY KEY, employee TEXT, salary NUMERIC);
            INSERT INTO customers(name, region) VALUES ('Ann','north'),('Bo','south');
            INSERT INTO products(name, category) VALUES ('Widget','tools'),('Gadget','tools'),('Gizmo','toys');
            -- three orders LAST month (Widget 300+200, Gadget 450, Gizmo 100) and one THIS month (Gizmo 9000)
            INSERT INTO orders(customer_id, created_at, status) VALUES
              (1, date_trunc('month', now()) - interval '10 days', 'paid'),
              (2, date_trunc('month', now()) - interval '12 days', 'paid'),
              (1, date_trunc('month', now()) - interval '15 days', 'paid'),
              (2, date_trunc('month', now()) + interval '1 hour', 'paid');
            INSERT INTO order_items(order_id, product_id, quantity, line_total) VALUES
              (1, 1, 3, 300), (2, 1, 2, 200), (2, 2, 1, 450), (3, 3, 1, 100), (4, 3, 90, 9000);
            INSERT INTO payroll_secrets(employee, salary) VALUES ('X', 123456);
        """))
        conn.commit()
    try:
        yield eng
    finally:
        eng.dispose()
        admin = _admin_connect()
        admin.autocommit = True
        cur = admin.cursor()
        cur.execute(f"DROP DATABASE IF EXISTS {DB_NAME}")
        cur.close()
        admin.close()


ALLOWED = {"customers", "products", "orders", "order_items", "shipments", "returns"}  # payroll_secrets is NOT here


@pytest.fixture(autouse=True)
def wired(monkeypatch, engine):
    monkeypatch.setattr(db_client, "get_engine", lambda: engine)
    monkeypatch.setattr(db_client, "_resolve_allowed_tables", lambda: set(ALLOWED))
    monkeypatch.setattr(db_client, "DB_SCHEMA_CACHE_TTL", 3600)
    monkeypatch.setattr(db_client, "DB_SCHEMA_FINGERPRINT_TTL", 0)
    monkeypatch.setattr(business_rules, "BUSINESS_RULES", [])
    monkeypatch.setattr(schema_relationships, "CURATED_RELATIONSHIPS", [])
    monkeypatch.setattr(sp, "SEMANTIC_PLANNER_MODE", "auto")
    db_client._schema_cache = None
    dqs._query_cache.clear()
    sp.clear_plan_cache()
    yield
    db_client._schema_cache = None
    dqs._query_cache.clear()
    sp.clear_plan_cache()
    ALLOWED.discard("discounts")


def _ddl(engine, sql):
    with engine.connect() as conn:
        conn.execute(text(sql))
        conn.commit()


def _scalar_rows(engine, sql):
    with engine.connect() as conn:
        return [dict(r._mapping) for r in conn.execute(text(sql))]


class FakeGemini:
    def __init__(self, plan, sql):
        self.plan, self.sql = plan, sql
        self.plan_prompts, self.sql_prompts = [], []

    async def generate(self, prompt, thinking_budget=None):
        if prompt.startswith("You are a query analyst"):
            self.plan_prompts.append(prompt)
            return json.dumps(self.plan)
        if prompt.rstrip().endswith("SQL:"):
            self.sql_prompts.append(prompt)
            return self.sql
        return "the answer"

    async def stream(self, prompt):
        yield await self.generate(prompt)


def _ask(monkeypatch, fake, question):
    monkeypatch.setattr(dqs, "generate", fake.generate)
    monkeypatch.setattr(dqs, "generate_stream", fake.stream)
    return asyncio.run(dqs.answer_database_question_full(question))


PLAN = {
    "answerable": True, "intent": "ranking", "business_concepts": ["revenue"], "entities": ["product"],
    "metrics": [{"name": "revenue", "aggregation": "SUM", "source": "order_items.line_total"}],
    "dimensions": ["product"], "filters": [],
    "time_range": {"type": "last_month", "column": "orders.created_at"},
    "required_tables": ["products", "order_items", "orders"],
    "required_columns": ["order_items.line_total", "orders.created_at", "products.name", "products.made_up_column"],
    "required_relationships": ["order_items.product_id -> products.id", "order_items.order_id -> orders.id"],
    "aggregation_grain": "one row per product", "sorting": "revenue DESC", "limit": 1,
    "applied_business_rules": [], "assumptions": [], "risks": [], "ambiguities": [], "missing_data": [],
    "confidence": "high",
}

TOP_PRODUCT_SQL = (
    "SELECT p.name, SUM(oi.line_total) AS revenue FROM order_items oi "
    "JOIN orders o ON o.id = oi.order_id JOIN products p ON p.id = oi.product_id "
    "WHERE o.created_at >= date_trunc('month', now()) - interval '1 month' AND o.created_at < date_trunc('month', now()) "
    "GROUP BY p.name ORDER BY revenue DESC LIMIT 1"
)
QUESTION = "Which product generated the highest revenue last month?"


def test_generic_schema_end_to_end_plan_to_correct_answer(monkeypatch, engine):
    fake = FakeGemini(PLAN, TOP_PRODUCT_SQL)
    result = _ask(monkeypatch, fake, QUESTION)

    # independent ground truth, computed directly (not through the bot's SQL)
    truth = _scalar_rows(engine, """
        SELECT p.name, SUM(oi.line_total) AS revenue FROM order_items oi
        JOIN orders o ON o.id = oi.order_id JOIN products p ON p.id = oi.product_id
        WHERE o.created_at >= date_trunc('month', now()) - interval '1 month' AND o.created_at < date_trunc('month', now())
        GROUP BY p.name ORDER BY 2 DESC""")
    assert truth[0]["name"] == "Widget" and float(truth[0]["revenue"]) == 500  # Gadget 450, Gizmo 100; Gizmo's 9000 is THIS month
    assert result["rows"][0]["name"] == "Widget" and float(result["rows"][0]["revenue"]) == 500

    # the plan was validated against the REAL introspected columns
    assert "products.made_up_column" in result["plan"]["validation"]["unknown_columns"]
    assert "products.made_up_column" not in result["plan"]["required_columns"]
    # ...and reached SQL generation
    assert "SEMANTIC PLAN" in fake.sql_prompts[0] and "one result row represents: one row per product" in fake.sql_prompts[0]
    assert len(fake.plan_prompts) == 1 and len(fake.sql_prompts) == 1


def test_no_vsl_names_appear_in_the_planner_prompt(monkeypatch):
    fake = FakeGemini(PLAN, TOP_PRODUCT_SQL)
    _ask(monkeypatch, fake, QUESTION)
    for vsl_word in ("meta_ad_daily", "af_ads", "leads", "utm_", "hc_status"):
        assert vsl_word not in fake.plan_prompts[0]


def test_new_column_is_seen_by_the_planner_and_invalidates_the_cached_plan(monkeypatch, engine):
    fake = FakeGemini(PLAN, TOP_PRODUCT_SQL)
    _ask(monkeypatch, fake, QUESTION)
    assert "discount_amount" not in fake.plan_prompts[0]

    _ddl(engine, "ALTER TABLE orders ADD COLUMN discount_amount NUMERIC")
    dqs._query_cache.clear()  # the 45s result cache is a separate mechanism
    fake.plan = {**PLAN, "required_columns": ["orders.discount_amount", "orders.created_at"]}
    result = _ask(monkeypatch, fake, QUESTION)

    assert len(fake.plan_prompts) == 2, "the schema fingerprint changed, so the old plan must not be reused"
    assert "discount_amount" in fake.plan_prompts[1]  # the planner saw the refreshed schema
    assert "orders.discount_amount" in result["plan"]["required_columns"]  # ...and the new column validates
    _ddl(engine, "ALTER TABLE orders DROP COLUMN discount_amount")


def test_unchanged_schema_reuses_the_plan(monkeypatch):
    fake = FakeGemini(PLAN, TOP_PRODUCT_SQL)
    _ask(monkeypatch, fake, QUESTION)
    dqs._query_cache.clear()
    _ask(monkeypatch, fake, QUESTION)
    assert len(fake.plan_prompts) == 1 and len(fake.sql_prompts) == 2


def test_new_table_is_seen_and_pulled_in_by_the_plan(monkeypatch, engine):
    fake = FakeGemini({**PLAN, "required_tables": ["products", "discounts"]}, "SELECT COUNT(*) AS n FROM products")
    first = _ask(monkeypatch, fake, QUESTION)
    assert "discounts" in first["plan"]["validation"]["unknown_tables"]  # does not exist yet - dropped, not invented
    assert "discounts" not in first["plan"]["required_tables"]

    _ddl(engine, "CREATE TABLE discounts(id SERIAL PRIMARY KEY, order_id INT REFERENCES orders(id), amount NUMERIC)")
    try:
        ALLOWED.add("discounts")  # the operator's deliberate allowlist step
        dqs._query_cache.clear()
        second = _ask(monkeypatch, fake, QUESTION)
        assert "discounts" in second["plan"]["required_tables"]
        assert "Table discounts(" in fake.sql_prompts[-1]
    finally:
        ALLOWED.discard("discounts")
        _ddl(engine, "DROP TABLE IF EXISTS discounts")


def test_an_existing_table_outside_the_allowlist_is_invisible_to_planner_and_guard(monkeypatch, engine):
    plan = {**PLAN, "required_tables": ["products", "payroll_secrets"],
            "required_columns": ["payroll_secrets.salary", "products.name"]}
    fake = FakeGemini(plan, "SELECT salary FROM payroll_secrets")
    result = _ask(monkeypatch, fake, QUESTION)

    assert "payroll_secrets" not in fake.plan_prompts[0]  # never shown to the planner
    assert "payroll_secrets" in result["plan"]["validation"]["unknown_tables"]
    assert "payroll_secrets.salary" not in result["plan"]["required_columns"]
    assert "payroll_secrets" not in fake.sql_prompts[0]
    # ...and even if Gemini writes SQL for it anyway, SQL Guard stops it before the database
    assert result["answer"] == dqs.FALLBACK_ANSWER and result["rows"] is None


def test_a_write_statement_is_still_rejected_on_the_planned_path(monkeypatch, engine):
    fake = FakeGemini(PLAN, "DELETE FROM orders")
    result = _ask(monkeypatch, fake, QUESTION)
    assert result["answer"] == dqs.FALLBACK_ANSWER
    assert _scalar_rows(engine, "SELECT COUNT(*) AS n FROM orders")[0]["n"] == 4


def test_ambiguous_revenue_on_the_generic_schema_asks_instead_of_answering(monkeypatch):
    plan = {**PLAN, "confidence": "low", "ambiguities": ["Revenue could mean order_items.line_total or returns-adjusted net revenue"]}
    fake = FakeGemini(plan, TOP_PRODUCT_SQL)
    result = _ask(monkeypatch, fake, QUESTION)
    assert fake.sql_prompts == [] and "order_items.line_total" in result["answer"]
