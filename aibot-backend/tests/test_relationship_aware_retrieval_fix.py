# Regression tests for the two genericity bugs found by a live end-to-end
# test against a completely different, disposable e-commerce database
# (ecommerce_generic_test, 2026-09-28 - see this session's own QA report):
#
#   BUG 1: a database with no curated schema_profiles/*.json entry had
#   its real, live-declared PostgreSQL FK constraints silently IGNORED
#   in favor of naming-convention GUESSING - even though a declared FK
#   is strictly more trustworthy (Postgres itself enforces it).
#
#   BUG 2: "Which products generated the most revenue?" only ever
#   retrieved the `products` table, never `order_items` (needed for the
#   actual revenue figures) - because schema_retrieval.py's relationship-
#   aware boosting only ever considered CURATED_RELATIONSHIPS (empty for
#   this database), never real declared FKs.
#
# Fix: services/schema_relationships.py gained relationships_from_
# declared_fks() + relationships_block_for_prompt() (a single shared
# 3-tier builder: curated > declared FK > naming-convention inference >
# nothing), and services/schema_retrieval.py's _boost_via_relationships/
# select_relevant_tables/build_focused_schema now accept an optional
# declared_fks parameter, merged with CURATED_RELATIONSHIPS for boosting.
# Both changes are purely additive (new optional parameters defaulting to
# None) - every existing call site/test that doesn't pass declared_fks
# is completely unaffected.

from services import schema_relationships as sr
from services import schema_retrieval as sret


# ---------------------------------------------------------------------
# 1. Declared FK is surfaced as TRUSTED (relationships_from_declared_fks
#    + relationships_block_for_prompt's tier-2 priority)
# ---------------------------------------------------------------------


def test_relationships_from_declared_fks_labels_them_declared_not_guessed():
    declared_fks = [("order_items", "product_id", "products", "product_id")]
    rels = sr.relationships_from_declared_fks(declared_fks)
    assert len(rels) == 1
    text = rels[0].as_text(declared=True)
    assert "declared FOREIGN KEY" in text
    assert "order_items.product_id -> products.product_id" in text


def test_relationships_from_declared_fks_filters_by_table_names():
    declared_fks = [
        ("order_items", "product_id", "products", "product_id"),
        ("shipments", "order_id", "orders", "order_id"),
    ]
    rels = sr.relationships_from_declared_fks(declared_fks, table_names={"order_items", "products"})
    assert len(rels) == 1
    assert rels[0].from_table == "order_items"


def test_relationships_block_for_prompt_uses_curated_first_unchanged():
    # A table set that DOES have curated VSL relationships must behave
    # EXACTLY as relationships_text() already did - curated always wins,
    # regardless of what declared_fks says.
    text_old = sr.relationships_text({"leads", "users"})
    text_new = sr.relationships_block_for_prompt({"leads", "users"})
    assert text_new == text_old
    assert "leads.hc_user_id -> users.id" in text_new


def test_relationships_block_for_prompt_trusts_declared_fk_when_no_curated_exists():
    # No curated profile touches "order_items"/"products" at all (this
    # project's only curated profile is vsl_staging, which has no such
    # tables) - a real declared FK must now be surfaced as TRUSTED, not
    # silently dropped to a naming-convention guess (the actual bug).
    declared_fks = [("order_items", "product_id", "products", "product_id")]
    text = sr.relationships_block_for_prompt({"order_items", "products"}, declared_fks=declared_fks)
    assert "declared FOREIGN KEY" in text
    assert "order_items.product_id -> products.product_id" in text
    assert "UNVERIFIED" not in text  # must NOT be mislabeled as a guess


# ---------------------------------------------------------------------
# 2. Naming-convention inference STILL works when no FK exists (fallback
#    preserved, not removed)
# ---------------------------------------------------------------------


def test_relationships_block_for_prompt_falls_back_to_naming_convention_when_no_declared_fk():
    table_columns = {
        "orders": ["order_id", "customer_id"],
        "customers": ["customer_id"],
    }
    primary_keys = {"orders": ["order_id"], "customers": ["customer_id"]}
    text = sr.relationships_block_for_prompt(
        {"orders", "customers"}, declared_fks=None, table_columns=table_columns, primary_keys=primary_keys
    )
    assert "UNVERIFIED" in text
    assert "orders.customer_id -> customers.customer_id" in text


def test_relationships_block_for_prompt_prefers_declared_over_inferred_for_the_same_pair():
    # If a declared FK ALREADY covers a table pair, the (redundant)
    # naming-convention guess for that same pair must not also appear -
    # no duplicate/conflicting entries for one join.
    declared_fks = [("orders", "customer_id", "customers", "customer_id")]
    table_columns = {"orders": ["order_id", "customer_id"], "customers": ["customer_id"]}
    primary_keys = {"orders": ["order_id"], "customers": ["customer_id"]}
    text = sr.relationships_block_for_prompt(
        {"orders", "customers"}, declared_fks=declared_fks, table_columns=table_columns, primary_keys=primary_keys
    )
    assert text.count("orders.customer_id -> customers.customer_id") == 1
    assert "declared FOREIGN KEY" in text
    assert "UNVERIFIED" not in text  # the only relationship here IS the declared one


def test_relationships_block_for_prompt_says_so_when_nothing_is_known():
    text = sr.relationships_block_for_prompt({"testimonials"})
    assert "no known join relationships" in text.lower()


def test_infer_naming_convention_relationships_itself_is_unchanged():
    # Direct regression guard on the untouched fallback function itself.
    table_columns = {"orders": ["order_id", "customer_id"], "customers": ["customer_id"]}
    primary_keys = {"orders": ["order_id"], "customers": ["customer_id"]}
    rels = sr.infer_naming_convention_relationships(table_columns, primary_keys)
    assert any(r.from_table == "orders" and r.to_table == "customers" for r in rels)


# ---------------------------------------------------------------------
# 3. "Which products generated the most revenue?" retrieves the required
#    related tables (the literal bug-2 reproduction, end to end)
# ---------------------------------------------------------------------

ECOMMERCE_SCHEMA = (
    "Table customers(customer_id INTEGER, full_name TEXT, loyalty_tier TEXT)\n"
    "Table products(product_id INTEGER, product_name TEXT, category TEXT, unit_price NUMERIC)\n"
    "Table orders(order_id INTEGER, customer_id INTEGER, order_date TIMESTAMPTZ, status TEXT)\n"
    "Table order_items(order_item_id INTEGER, order_id INTEGER, product_id INTEGER, quantity INTEGER, line_price NUMERIC)\n"
    "Table shipments(shipment_id INTEGER, order_id INTEGER, delivery_status TEXT)\n"
    "Table returns(return_id INTEGER, order_item_id INTEGER, refund_amount NUMERIC)\n"
)

ECOMMERCE_DECLARED_FKS = [
    ("orders", "customer_id", "customers", "customer_id"),
    ("order_items", "order_id", "orders", "order_id"),
    ("order_items", "product_id", "products", "product_id"),
    ("shipments", "order_id", "orders", "order_id"),
    ("returns", "order_item_id", "order_items", "order_item_id"),
]


def test_revenue_question_without_the_fix_only_selects_products():
    # Documents the BEFORE state - without declared_fks, boosting has
    # nothing to work with for this database (no curated profile exists
    # for e-commerce tables), reproducing the exact bug found live.
    focused, selected, narrowed = sret.build_focused_schema(
        "Which products generated the most revenue?", ECOMMERCE_SCHEMA, declared_fks=None
    )
    assert narrowed is True
    assert "order_items" not in selected


def test_revenue_question_with_the_fix_also_retrieves_order_items():
    focused, selected, narrowed = sret.build_focused_schema(
        "Which products generated the most revenue?", ECOMMERCE_SCHEMA, declared_fks=ECOMMERCE_DECLARED_FKS
    )
    assert narrowed is True
    assert "products" in selected
    assert "order_items" in selected  # the actual fix
    assert "Table order_items(" in focused


def test_revenue_question_relationships_section_shows_the_trusted_declared_fk():
    focused, selected, narrowed = sret.build_focused_schema(
        "Which products generated the most revenue?", ECOMMERCE_SCHEMA, declared_fks=ECOMMERCE_DECLARED_FKS
    )
    assert "order_items.product_id -> products.product_id" in focused
    assert "declared FOREIGN KEY" in focused


def test_boost_via_relationships_direct_reproduction():
    blocks, _ = sret._split_table_blocks(ECOMMERCE_SCHEMA)
    boosted = sret._boost_via_relationships(["products"], blocks, declared_fks=ECOMMERCE_DECLARED_FKS)
    assert "order_items" in boosted


# ---------------------------------------------------------------------
# 5. Irrelevant tables are STILL excluded (the fix must not flood the
#    prompt with unrelated tables just because declared_fks exist)
# ---------------------------------------------------------------------


def test_revenue_question_still_excludes_genuinely_unrelated_tables():
    focused, selected, narrowed = sret.build_focused_schema(
        "Which products generated the most revenue?", ECOMMERCE_SCHEMA, declared_fks=ECOMMERCE_DECLARED_FKS
    )
    # shipments/returns are two hops from `products` (products -> order_items
    # -> orders/returns) - single-hop boosting must NOT pull them in.
    assert "shipments" not in selected
    assert "returns" not in selected
    assert "customers" not in selected


def test_hub_table_exclusion_still_applies_with_declared_fks():
    # A table connected to many others (a "hub") must still never be used
    # as a boosting SOURCE, even via declared_fks - same guard that
    # already protects VSL's own `leads` table from fanning out into
    # every ordinary question, now proven for a declared-FK-only database
    # too. `orders` here is connected to 3 distinct tables (customers,
    # order_items, shipments) - build a schema where the hub threshold
    # (_MAX_NEIGHBORS_TO_BOOST_FROM = 5) is exceeded to prove the guard
    # still fires.
    hub_schema = (
        "Table orders(order_id INTEGER, order_note TEXT)\n"
        "Table t1(id INTEGER, order_id INTEGER)\n"
        "Table t2(id INTEGER, order_id INTEGER)\n"
        "Table t3(id INTEGER, order_id INTEGER)\n"
        "Table t4(id INTEGER, order_id INTEGER)\n"
        "Table t5(id INTEGER, order_id INTEGER)\n"
        "Table t6(id INTEGER, order_id INTEGER)\n"
    )
    hub_fks = [(f"t{i}", "order_id", "orders", "order_id") for i in range(1, 7)]
    blocks, _ = sret._split_table_blocks(hub_schema)
    boosted = sret._boost_via_relationships(["orders"], blocks, declared_fks=hub_fks)
    assert boosted == ["orders"]  # orders is a hub (6 neighbors > 5) - no fan-out


# ---------------------------------------------------------------------
# 4. Existing VSL retrieval tests still pass - backward compatibility
#    (default declared_fks=None reproduces the exact original behavior)
# ---------------------------------------------------------------------


def test_existing_health_coach_boosting_unaffected_by_the_new_optional_parameter():
    schema = (
        "Table leads(id INTEGER, converted BOOLEAN, hc_status TEXT, hc_user_id INTEGER)\n"
        "Table users(id INTEGER, name TEXT, phone TEXT, pass_hash TEXT, is_active BOOLEAN)\n"
    )
    blocks, _ = sret._split_table_blocks(schema)
    # Called exactly as before (no declared_fks argument at all) - must
    # still work unchanged, via CURATED_RELATIONSHIPS alone.
    boosted = sret._boost_via_relationships(["users"], blocks)
    assert "leads" in boosted


def test_select_relevant_tables_default_signature_is_unchanged():
    blocks, _ = sret._split_table_blocks(ECOMMERCE_SCHEMA)
    # No declared_fks passed - must reproduce the pre-fix (buggy) behavior
    # exactly, proving the new parameter is opt-in, not a silent behavior
    # change for every existing caller that doesn't pass it.
    selected = sret.select_relevant_tables("Which products generated the most revenue?", blocks)
    assert "order_items" not in selected
