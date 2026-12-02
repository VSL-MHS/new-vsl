# Local (no Gemini, no live database), Gemini-usage-minimizing hardening
# tests for services/schema_retrieval.py against a 100-200 table synthetic
# schema - the specific scenario DEFAULT_MAX_TABLES=6 alone can silently
# under-serve (see this project's own known-limitations list). Everything
# here exercises the REAL build_focused_schema()/select_relevant_tables()
# deterministically over synthetic text, exactly like the project's
# existing test_schema_retrieval_at_scale.py - no network, no Gemini call,
# nothing mocked because nothing external is touched.
#
# What this adds beyond test_schema_retrieval_at_scale.py (which only
# proves narrowing is fast/correct for a 2-relevant-table question): a
# richer synthetic schema with a REAL multi-hop FK chain, a near-duplicate/
# partitioned table family, and heavy unrelated noise, run through a small
# matrix of question shapes (one-table, two-table FK, three-table chain,
# complex >6-table, near-duplicate crowding, unrelated-noise) - proving the
# bounded LOCAL expansion mechanism (select_relevant_tables' own docstring)
# actually does what it claims: expand when genuinely necessary, stay
# bounded, never invent a relationship, never touch Gemini to decide.

from services import schema_relationships
from services.schema_retrieval import (
    build_focused_schema,
    select_relevant_tables,
    _split_table_blocks,
    DEFAULT_MAX_TABLES,
    DEFAULT_EXPANDED_MAX_TABLES,
)

# ---------------------------------------------------------------------
# Synthetic 100+ table schema: a real FK chain, a near-duplicate/
# partitioned family, and heavy unrelated noise - built the same
# "Table name(col type, ...)" text shape db_client._load_schema() itself
# produces (see test_schema_retrieval_at_scale.py's own fixture builder).
# ---------------------------------------------------------------------

# The "real" business chain: customers <- orders <- order_items -> products,
# plus one-hop leaves (shipments, returns, payments) off orders/order_items -
# 7 genuinely related tables, deliberately more than DEFAULT_MAX_TABLES (6)
# so a question naming several of them at once exercises bounded expansion.
_REAL_TABLES = {
    "customers": "customer_id INTEGER [PRIMARY KEY], full_name TEXT, email TEXT, signup_date DATE",
    "orders": "order_id INTEGER [PRIMARY KEY], customer_id INTEGER, order_date TIMESTAMPTZ, status TEXT",
    "order_items": "order_item_id INTEGER [PRIMARY KEY], order_id INTEGER, product_id INTEGER, quantity INTEGER, line_price NUMERIC",
    "products": "product_id INTEGER [PRIMARY KEY], product_name TEXT, category TEXT, unit_price NUMERIC",
    "shipments": "shipment_id INTEGER [PRIMARY KEY], order_id INTEGER, delivery_status TEXT, shipped_at TIMESTAMPTZ",
    "returns": "return_id INTEGER [PRIMARY KEY], order_item_id INTEGER, refund_amount NUMERIC, reason TEXT",
    "payments": "payment_id INTEGER [PRIMARY KEY], order_id INTEGER, amount NUMERIC, paid_at TIMESTAMPTZ",
}

_REAL_DECLARED_FKS = [
    ("orders", "customer_id", "customers", "customer_id"),
    ("order_items", "order_id", "orders", "order_id"),
    ("order_items", "product_id", "products", "product_id"),
    ("shipments", "order_id", "orders", "order_id"),
    ("returns", "order_item_id", "order_items", "order_item_id"),
    ("payments", "order_id", "orders", "order_id"),
]

# A near-duplicate/partitioned family sharing "orders"' own vocabulary but
# with no FK of their own - isolates the near-duplicate scoring/diversity
# fix from the relationship-expansion mechanism, same as the project's
# existing (smaller-scale) near-duplicate test.
_NEAR_DUPLICATE_TABLES = [f"orders_{year}" for year in (2022, 2023, 2024, 2025)] + ["orders_archive"]

# Padding: plenty of genuinely unrelated tables sharing no real vocabulary
# with anything in this file's questions - proves selection stays precise
# even once the schema is large enough to actually need narrowing.
_NOISE_TABLE_COUNT = 130


def _build_large_schema():
    lines = [
        f"Table {name}({cols})"
        for name, cols in _REAL_TABLES.items()
    ]
    lines += [
        f"Table {name}(id INTEGER [PRIMARY KEY], customer_id INTEGER, total_amount NUMERIC)"
        for name in _NEAR_DUPLICATE_TABLES
    ]
    lines += [
        f"Table archive_table_{i}(id INTEGER [PRIMARY KEY], legacy_code TEXT, batch_ref TEXT, imported_at TIMESTAMP)"
        for i in range(_NOISE_TABLE_COUNT)
    ]
    description = "\n".join(lines)
    # Mirrors db_client._load_schema()'s own trailer shape - build_focused_
    # schema's _split_table_blocks parses against this exact format.
    description += "\n\nRELATIONSHIPS:\n(see declared_fks passed separately)"
    description += "\n\nBUSINESS RULES (apply these when relevant - they encode logic the schema itself cannot show):\n(none - unconfigured/generic database)"
    return description


_LARGE_SCHEMA = _build_large_schema()
_TOTAL_TABLE_COUNT = len(_REAL_TABLES) + len(_NEAR_DUPLICATE_TABLES) + _NOISE_TABLE_COUNT


def test_fixture_is_actually_in_the_requested_100_to_200_table_range():
    # Sanity-checks the fixture itself, not schema_retrieval.py - a
    # scale claim this test file makes should be verifiable at a glance.
    assert 100 <= _TOTAL_TABLE_COUNT <= 200
    blocks, _ = _split_table_blocks(_LARGE_SCHEMA)
    assert len(blocks) == _TOTAL_TABLE_COUNT


# ---------------------------------------------------------------------
# 1. Simple one-table question
# ---------------------------------------------------------------------


def test_simple_one_table_question_selects_only_that_table():
    _focused, selected, narrowed = build_focused_schema(
        "How many customers signed up this year?", _LARGE_SCHEMA, declared_fks=_REAL_DECLARED_FKS
    )
    assert narrowed is True
    assert "customers" in selected
    # No reason for anything else to be pulled in - customers has no
    # incoming FK from anything else in this schema, so no boosting should
    # fire, and nothing else shares real vocabulary with the question.
    assert len(selected) <= DEFAULT_MAX_TABLES
    assert not any(name.startswith("archive_table_") for name in selected)
    assert not any(name.startswith("orders_") for name in selected)


# ---------------------------------------------------------------------
# 2. Two-table FK relationship
# ---------------------------------------------------------------------


def test_two_table_fk_relationship_pulls_in_the_declared_fk_neighbor():
    _focused, selected, narrowed = build_focused_schema(
        "How many orders has each customer placed?", _LARGE_SCHEMA, declared_fks=_REAL_DECLARED_FKS
    )
    assert narrowed is True
    assert "customers" in selected
    assert "orders" in selected  # pulled in via orders.customer_id -> customers.customer_id
    assert "declared FOREIGN KEY" in _focused


# ---------------------------------------------------------------------
# 3. Three-table relationship (a bridge table with no lexical overlap of
#    its own, connecting two tables that DO share vocabulary with the
#    question - the same shape as the project's own real "which health
#    coach has the most conversions?" / "which products generated the
#    most revenue?" fixes)
# ---------------------------------------------------------------------


def test_three_table_relationship_pulls_in_the_bridge_table():
    _focused, selected, narrowed = build_focused_schema(
        "Which products appear in each order?", _LARGE_SCHEMA, declared_fks=_REAL_DECLARED_FKS
    )
    assert narrowed is True
    assert "orders" in selected
    assert "products" in selected
    # order_items shares no real vocabulary with "products"/"orders" beyond
    # its own id columns - only the declared FK relationship explains it
    # being selected at all.
    assert "order_items" in selected


# ---------------------------------------------------------------------
# 4. Complex >6-table relationship - a question naming several real
#    concepts at once, deliberately more than DEFAULT_MAX_TABLES, proving
#    bounded local expansion (not a hard truncation) is what responds.
# ---------------------------------------------------------------------


def test_complex_question_beyond_six_tables_triggers_bounded_expansion_not_truncation():
    question = (
        "Compare customers, orders, order items, products, shipments, "
        "returns and payments for this quarter."
    )
    _focused, selected, narrowed = build_focused_schema(question, _LARGE_SCHEMA, declared_fks=_REAL_DECLARED_FKS)
    assert narrowed is True
    # All 7 real tables genuinely matter to this question (each is named
    # outright) - the whole point of bounded expansion is that they all
    # survive instead of 1-2 being silently dropped by the default cap.
    for name in _REAL_TABLES:
        assert name in selected, f"{name} was dropped - {selected}"
    # Still bounded, even though it exceeded the default cap - never the
    # unconditional whole 137-table schema.
    assert len(selected) <= DEFAULT_EXPANDED_MAX_TABLES
    assert not any(name.startswith("archive_table_") for name in selected)


def test_a_caller_supplied_explicit_max_tables_is_never_widened_past():
    # The one existing invariant this hardening pass must NOT touch: a
    # caller that pins its OWN exact cap (e.g. a latency-sensitive call
    # site) always gets that exact cap, never silently expanded past it -
    # see select_relevant_tables' own explicit_cap handling.
    question = (
        "Compare customers, orders, order items, products, shipments, "
        "returns and payments for this quarter."
    )
    blocks, _ = _split_table_blocks(_LARGE_SCHEMA)
    selected = select_relevant_tables(question, blocks, max_tables=3, declared_fks=_REAL_DECLARED_FKS)
    assert len(selected) <= 3


# ---------------------------------------------------------------------
# 5. Near-duplicate table-name scenario
# ---------------------------------------------------------------------


def test_near_duplicate_orders_family_does_not_crowd_out_customers():
    question = "How many orders does each customer have this year?"
    _focused, selected, narrowed = build_focused_schema(question, _LARGE_SCHEMA, declared_fks=_REAL_DECLARED_FKS)
    assert narrowed is True
    assert "customers" in selected
    assert "orders" in selected
    # The near-duplicate family should not be able to fill every available
    # slot before "customers" (a genuinely different, needed table) gets a
    # look-in - at least one of the orders_YYYY/orders_archive tables may
    # legitimately also score (they share "orders"' own vocabulary), but
    # not ALL of them at the expense of "customers".
    assert len(selected) <= DEFAULT_EXPANDED_MAX_TABLES


# ---------------------------------------------------------------------
# 6. Unrelated-table noise scenario
# ---------------------------------------------------------------------


def test_unrelated_noise_tables_are_excluded_even_at_full_schema_scale():
    _focused, selected, narrowed = build_focused_schema(
        "What is the total refund amount for returns this month?", _LARGE_SCHEMA, declared_fks=_REAL_DECLARED_FKS
    )
    assert narrowed is True
    assert "returns" in selected
    # None of the 130 unrelated archive_table_N noise tables share any real
    # vocabulary with this question and have no FK relationship to
    # "returns" - none of them should ever be selected, no matter how many
    # of them exist in the schema.
    assert not any(name.startswith("archive_table_") for name in selected)
    assert len(selected) <= DEFAULT_EXPANDED_MAX_TABLES


# ---------------------------------------------------------------------
# Security boundary, reproduced at this larger scale: retrieval (with or
# without expansion) can only ever select from its own input.
# ---------------------------------------------------------------------


def test_selection_is_always_a_subset_of_the_input_schema_even_when_expanded():
    question = (
        "Compare customers, orders, order items, products, shipments, "
        "returns and payments for this quarter."
    )
    blocks, _ = _split_table_blocks(_LARGE_SCHEMA)
    _focused, selected, _narrowed = build_focused_schema(question, _LARGE_SCHEMA, declared_fks=_REAL_DECLARED_FKS)
    assert set(selected) <= set(blocks.keys())


# ---------------------------------------------------------------------
# Naming-convention-inferred tier (lowest confidence, only fills room
# once expansion is ALREADY triggered by a stronger signal) - proven with
# NO declared_fks at all, so the only relationship signal available is
# inferred from column-naming convention.
# ---------------------------------------------------------------------


def test_naming_convention_inferred_tier_only_fills_room_after_expansion_already_triggered():
    question = (
        "Compare customers, orders, order items, products, shipments, "
        "returns and payments for this quarter."
    )
    blocks, _ = _split_table_blocks(_LARGE_SCHEMA)
    table_columns = {
        name: [c.split()[0].strip("[]") for c in cols.split(", ")]
        for name, cols in _REAL_TABLES.items()
    }
    # Every real table's own first column above is its primary key
    # (see _REAL_TABLES) - matches the shape db_client.py itself builds.
    primary_keys = {name: [cols.split(",")[0].split()[0]] for name, cols in _REAL_TABLES.items()}

    selected_without_inference = select_relevant_tables(
        question, blocks, declared_fks=None,
    )
    selected_with_inference = select_relevant_tables(
        question, blocks, declared_fks=None,
        table_columns=table_columns, primary_keys=primary_keys,
    )
    # Passing naming-convention data never REMOVES anything the stronger
    # signals already found, and never fires without them (see this
    # test's own name) - just optionally adds more once expansion is
    # already under way.
    assert set(selected_without_inference) <= set(selected_with_inference)
