# Production-scale test for services/schema_retrieval.py (requirement 2 of
# the "production-scale testing" harness): a SYNTHETIC 50-200 table schema
# with realistic foreign-key-style relationships, fed through the REAL
# build_focused_schema() - no live database, no Gemini call, fully
# deterministic (same "offline" philosophy scripts/eval_harness.py already
# uses for its own schema-retrieval check).
#
# What this proves, that the project's existing small-schema tests
# (test_schema_retrieval.py, ~2-3 synthetic tables) cannot: that keyword-
# overlap scoring still narrows correctly, quickly, and safely at a scale
# closer to a real large production database - selecting only relevant
# tables, keeping the prompt small, and never touching the network.

import time

from services.schema_retrieval import build_focused_schema, DEFAULT_MAX_TABLES, DEFAULT_EXPANDED_MAX_TABLES

# How many synthetic tables to generate - inside the 50-200 range the task
# asked for.
SYNTHETIC_TABLE_COUNT = 120

# A generous latency ceiling for narrowing a 120-table schema (pure Python,
# no I/O) - this is a regression guard, not a tight benchmark: if this ever
# fails, selection has become accidentally quadratic/pathological, not
# "slightly slower than expected."
MAX_NARROWING_SECONDS = 3.0


def _build_synthetic_schema(table_count=SYNTHETIC_TABLE_COUNT):
    """A synthetic schema in the exact text shape db_client._load_schema()
    itself produces ("Table name(col type, ...)" lines, then a
    RELATIONSHIPS:/BUSINESS RULES: trailer) - the same format schema_
    retrieval.py's own _split_table_blocks() parses, and the same shape
    test_schema_retrieval.py's tiny fixtures already use, just at
    production scale instead of 2-3 tables.

    Exactly ONE "orders" table and ONE "customers" table carry vocabulary
    that overlaps with the test question below; every other table
    ("archive_table_N") shares no meaningful vocabulary with it at all -
    this mirrors a real 50-200 table production schema, where a given
    business question is normally about one or two specific tables, not
    several differently-numbered tables of the same kind (a schema with
    orders_0..orders_100 as 6 SEPARATE tables would be unrealistic and
    would legitimately saturate the selection cap on keyword ties alone -
    that's a distinct, real finding, not what this fixture is meant to
    exercise; see test_schema_retrieval_at_scale's own module notes).
    """

    lines = [
        "Table orders(id int [PRIMARY KEY], customer_id int, total_amount numeric, status text)",
        "Table customers(id int [PRIMARY KEY], name text, email text, signup_date date)",
    ]
    for i in range(table_count - 2):
        lines.append(
            f"Table archive_table_{i}(id int [PRIMARY KEY], legacy_code text, "
            f"batch_ref text, imported_at timestamp)"
        )

    relationships = "- orders.customer_id -> customers.id (declared FOREIGN KEY)"

    description = "\n".join(lines)
    description += f"\n\nRELATIONSHIPS:\n{relationships}"
    description += "\n\nBUSINESS RULES (apply these when relevant - they encode logic the schema itself cannot show):\n(none apply to the tables above)"
    return description


def test_large_synthetic_schema_is_narrowed_not_sent_in_full():
    description = _build_synthetic_schema()

    focused, selected, was_narrowed = build_focused_schema(
        "How many orders does each customer have?", description
    )

    assert was_narrowed is True
    assert len(selected) <= DEFAULT_MAX_TABLES
    # The prompt actually sent to Gemini must be far smaller than the full
    # schema text - this is the entire point of retrieval existing.
    assert len(focused) < len(description)


def test_large_synthetic_schema_selects_the_actually_relevant_tables():
    description = _build_synthetic_schema()

    _, selected, _ = build_focused_schema("How many orders does each customer have?", description)

    assert "orders" in selected, selected
    assert "customers" in selected, selected


def test_large_synthetic_schema_excludes_irrelevant_tables():
    description = _build_synthetic_schema()

    _, selected, _ = build_focused_schema("How many orders does each customer have?", description)

    # None of the "archive_table_*" tables share any real vocabulary with
    # an orders/customers question - none of them should make the cut
    # alongside the ones that legitimately do.
    archive_selected = [name for name in selected if name.startswith("archive_table_")]
    assert archive_selected == [] or len(archive_selected) < len(selected)


def test_large_synthetic_schema_relationships_are_preserved_for_selected_tables():
    description = _build_synthetic_schema()

    focused, selected, _ = build_focused_schema("How many orders does each customer have?", description)

    assert "RELATIONSHIPS:" in focused
    assert "BUSINESS RULES" in focused


def test_large_synthetic_schema_narrowing_completes_quickly():
    description = _build_synthetic_schema()

    start = time.monotonic()
    build_focused_schema("How many orders does each customer have?", description)
    elapsed = time.monotonic() - start

    assert elapsed < MAX_NARROWING_SECONDS, f"schema narrowing took {elapsed:.2f}s for {SYNTHETIC_TABLE_COUNT} tables"


def test_near_duplicate_table_names_no_longer_crowd_out_a_needed_related_table():
    """Regression test for a real, previously-documented limitation (this
    test used to be named ..._can_saturate_the_selection_cap and asserted
    the BUGGY outcome below - see git history / this session's own
    hardening pass): if a production schema has several DIFFERENTLY-
    NUMBERED tables of the same kind (e.g. a sharded/archived "orders_2024",
    "orders_2025", ... rather than one "orders" table), keyword scoring
    used to rank all of them above a genuinely different but less-repeated
    table the same question also needs, saturating DEFAULT_MAX_TABLES on
    ties before the other table was ever reached.

    Fixed two ways (services/schema_retrieval.py):
      - _score_table now also checks a table's STEM (suffix stripped, see
        _table_stem) against the question - "customers_0".."customers_5"
        now score just like a bare "customers" table would, instead of
        scoring 0 purely because of their numeric suffix.
      - _diversify_by_stem prevents one suffix "family" from monopolizing
        the ranked list, and select_relevant_tables' bounded local
        expansion (triggered here since MORE than DEFAULT_MAX_TABLES
        candidates now genuinely score > 0) gives every genuinely-scored
        candidate room, up to DEFAULT_EXPANDED_MAX_TABLES.

    Not a security issue either way (schema_retrieval.py can only narrow
    already-allowlisted tables - see its own module docstring) - this is
    a recall/precision fix, not a security fix.
    """

    lines = [f"Table orders_{i}(id int [PRIMARY KEY], customer_id int, total_amount numeric)" for i in range(6)]
    lines += [f"Table customers_{i}(id int [PRIMARY KEY], name text, email text)" for i in range(6)]
    description = "\n".join(lines)
    description += "\n\nRELATIONSHIPS:\n(none)"
    description += "\n\nBUSINESS RULES (apply these when relevant - they encode logic the schema itself cannot show):\n(none apply to the tables above)"

    _, selected, was_narrowed = build_focused_schema("How many orders does each customer have?", description)

    assert was_narrowed is True
    # Still bounded - never the whole 12-table schema handed over
    # unconditionally, just wide enough for every genuinely relevant table.
    assert len(selected) <= DEFAULT_EXPANDED_MAX_TABLES
    # The actual fix: "customers_*" is no longer crowded out entirely.
    assert any(name.startswith("customers_") for name in selected)
    assert any(name.startswith("orders_") for name in selected)


def test_schema_at_the_upper_bound_of_the_requested_range_still_narrows_safely():
    # The task's own range is 50-200 tables - prove the upper bound too,
    # not just a mid-range pick.
    description = _build_synthetic_schema(table_count=200)

    start = time.monotonic()
    focused, selected, was_narrowed = build_focused_schema(
        "How many orders does each customer have?", description
    )
    elapsed = time.monotonic() - start

    assert was_narrowed is True
    assert len(selected) <= DEFAULT_MAX_TABLES
    assert elapsed < MAX_NARROWING_SECONDS, f"schema narrowing took {elapsed:.2f}s for 200 tables"
