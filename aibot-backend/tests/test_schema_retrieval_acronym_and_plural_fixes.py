# Regression tests for two real schema-retrieval gaps found via a live
# user session (2026-09-29):
#
#   1. "why Cpl is high from yesterday?" never selected meta_ad_daily at
#      all - "CPL" shares zero literal characters with any column name
#      (spend, campaign_name, ...), so it never scored and Gemini
#      correctly (but unhelpfully) returned NO_QUERY for a schema with no
#      spend data in it.
#   2. "top 5 poor ads to kill?" also never selected meta_ad_daily -
#      the question says "ads" (plural), but the only matching fragment
#      split out of ad_id/ad_name is "ad" (singular) - a plain set
#      intersection treats those as unrelated strings.
#
# Fixed via _expand_marketing_acronyms (CPL/CPC/CPM/CPA/ROAS/ROI/CTR ->
# their constituent concept words, generic ad-tech vocabulary, scoring-
# only) and _with_naive_plural_variants (singular/plural normalization on
# the column-fragment overlap check, withheld for any fragment that
# exactly names another real table - see _score_table's own docstring for
# why, and test_plural_fix_does_not_reintroduce_the_two_hop_regression
# below for the precision guard this required).

from services.schema_retrieval import (
    build_focused_schema,
    _score_table,
    _expand_marketing_acronyms,
    _with_naive_plural_variants,
    _tokenize,
)

# A minimal but realistic slice of the real vsl_staging schema - just
# enough to reproduce both live failures faithfully.
_AD_SCHEMA = (
    "Table meta_ad_daily(ad_id TEXT, day DATE, ad_name TEXT, campaign_name TEXT, spend NUMERIC, impressions BIGINT, clicks BIGINT)\n"
    "Table leads(phone TEXT, source TEXT, converted BOOLEAN, registered_at TIMESTAMPTZ, utm_campaign TEXT, batch_code TEXT)\n"
    "Table submissions(id INTEGER, phone TEXT, created_at TIMESTAMPTZ)\n"
    "Table call_notes(id INTEGER, lead_phone TEXT, caller_id INTEGER)\n"
    "Table users(id INTEGER, name TEXT, role TEXT)\n"
    "Table payments(id INTEGER, phone TEXT, amount NUMERIC, created_at TIMESTAMPTZ)\n"
)


# ---------------------------------------------------------------------
# 1. Marketing-acronym expansion
# ---------------------------------------------------------------------


def test_expand_marketing_acronyms_adds_concept_words_for_cpl():
    expanded = _expand_marketing_acronyms("why is CPL high from yesterday?")
    assert "spend" in expanded.lower()
    assert "lead" in expanded.lower()


def test_expand_marketing_acronyms_is_case_insensitive():
    assert _expand_marketing_acronyms("cpl") != "cpl"
    assert _expand_marketing_acronyms("CPL") != "CPL"


def test_expand_marketing_acronyms_leaves_a_question_with_no_acronym_unchanged():
    question = "How many leads are there in total?"
    assert _expand_marketing_acronyms(question) == question


def test_expand_marketing_acronyms_does_not_false_positive_on_a_substring():
    # "cpl" must not fire inside an unrelated word containing that
    # substring - word-boundary matching, not a bare substring check.
    question = "scpldata is unrelated"
    assert _expand_marketing_acronyms(question) == question


def test_cpl_question_now_selects_meta_ad_daily():
    # The exact live-failure reproduction: previously selected only
    # leads/submissions, with meta_ad_daily (the ONLY table with spend
    # data) missing entirely.
    _focused, selected, narrowed = build_focused_schema(
        "why Cpl is high from yesterday ?", _AD_SCHEMA,
    )
    assert narrowed is True
    assert "meta_ad_daily" in selected


def test_roas_question_also_selects_meta_ad_daily():
    _focused, selected, narrowed = build_focused_schema(
        "which source has the best ROAS this month?", _AD_SCHEMA,
    )
    assert narrowed is True
    assert "meta_ad_daily" in selected


# ---------------------------------------------------------------------
# 2. Plural/singular column-fragment matching
# ---------------------------------------------------------------------


def test_with_naive_plural_variants_adds_both_directions():
    expanded = _with_naive_plural_variants({"ad", "leads"})
    assert {"ad", "ads", "lead", "leads"} <= expanded


def test_ad_fragment_now_scores_against_the_plural_ads_in_the_question():
    block = "Table meta_ad_daily(ad_id TEXT, ad_name TEXT, spend NUMERIC)"
    score = _score_table("meta_ad_daily", block, _tokenize("top 5 poor ads to kill"))
    assert score > 0


def test_poor_ads_to_kill_question_now_selects_meta_ad_daily():
    # The exact live-failure reproduction.
    _focused, selected, narrowed = build_focused_schema(
        "top 5 poor ads to kill ?", _AD_SCHEMA,
    )
    assert narrowed is True
    assert "meta_ad_daily" in selected


def test_plural_fix_still_excludes_stopword_only_overlap():
    # Regression guard: the plural leniency must not resurrect BUG 2
    # (a bare stopword fragment like "is" from is_active counting as a
    # real match).
    block = "Table users(id INTEGER, name TEXT, is_active BOOLEAN)"
    score = _score_table("users", block, _tokenize("What is the total revenue?"))
    assert score == 0


def test_plural_fix_does_not_reintroduce_the_two_hop_regression():
    # The precision guard this fix required: a foreign-key-style column
    # (order_items.product_id) sharing a word with another REAL table
    # name (products) must not ALSO get plural-variant credit on top of
    # the dedicated relationship-boosting mechanism - otherwise
    # order_items falsely qualifies as an ORIGINAL match and becomes a
    # new anchor, leaking a genuinely two-hop-away table (returns) in.
    schema = (
        "Table products(product_id INTEGER, product_name TEXT)\n"
        "Table order_items(order_item_id INTEGER, order_id INTEGER, product_id INTEGER)\n"
        "Table returns(return_id INTEGER, order_item_id INTEGER, refund_amount NUMERIC)\n"
        "Table customers(customer_id INTEGER, full_name TEXT)\n"
        "Table orders(order_id INTEGER, customer_id INTEGER)\n"
        "Table shipments(shipment_id INTEGER, order_id INTEGER)\n"
    )
    declared_fks = [
        ("order_items", "product_id", "products", "product_id"),
        ("returns", "order_item_id", "order_items", "order_item_id"),
        ("orders", "customer_id", "customers", "customer_id"),
        ("shipments", "order_id", "orders", "order_id"),
    ]
    _focused, selected, _narrowed = build_focused_schema(
        "Which products generated the most revenue?", schema, declared_fks=declared_fks,
    )
    assert "products" in selected
    assert "order_items" in selected  # still correctly pulled in via relationship-boosting
    assert "returns" not in selected  # still correctly excluded - two hops away
    assert "shipments" not in selected


def test_omitting_other_table_names_reproduces_original_score_table_behavior():
    # Every existing direct caller/test of _score_table that doesn't pass
    # other_table_names (the default) must be completely unaffected.
    block = "Table users(id INTEGER, name TEXT, is_active BOOLEAN)"
    assert _score_table("users", block, _tokenize("which users are active?")) > 0


# ---------------------------------------------------------------------
# 3. ROAS/ROI must also select `payments` - not just `meta_ad_daily`
# ---------------------------------------------------------------------
#
# Live validation (2026-09-29) found "which campaign has the best ROAS?"
# never selected `payments` at all - `leads` is the only lexical anchor,
# but leads has 8 curated relationship neighbors (over
# _MAX_NEIGHBORS_TO_BOOST_FROM), so the hub-table exclusion in
# _boost_via_relationships correctly refuses to use it as a boosting
# anchor (that exclusion is itself load-bearing for other questions, so
# it must not be relaxed). Without `payments` in the retrieved schema,
# business_rules.py's payment_collected rule (which says to use
# payments.amount, not leads.hc_data->>'paid_amount', for real collected
# revenue) never reached the prompt either, and Gemini fell back to
# paid_amount - overstating one campaign's real ROAS (0.0219) by ~167x
# (3.65). Fixed by adding "amount" (payments' own most distinctive real
# column) to the roas/roi acronym expansion - see
# _MARKETING_ACRONYM_EXPANSIONS' own comment for the full arithmetic.


def test_roas_question_now_also_selects_payments_not_just_meta_ad_daily():
    _focused, selected, narrowed = build_focused_schema(
        "which campaign has the best ROAS ?", _AD_SCHEMA,
    )
    assert narrowed is True
    assert "meta_ad_daily" in selected
    assert "payments" in selected


def test_roi_question_also_selects_payments():
    _focused, selected, narrowed = build_focused_schema(
        "what is our ROI on this campaign ?", _AD_SCHEMA,
    )
    assert narrowed is True
    assert "payments" in selected


def test_plain_revenue_wording_now_also_selects_payments():
    # Live validation (2026-09-29): "which campaign generated the most
    # revenue relative to its spend?" and "what is the total revenue and
    # spend for each campaign?" were both declined outright (Gemini had no
    # payments-like column in the schema it was given) because neither
    # spells out "ROAS"/"ROI" literally, so the acronym-based fix above
    # never fired for them. A first attempt (expanding "revenue" itself in
    # _MARKETING_ACRONYM_EXPANSIONS) caused a real precision regression on
    # an unrelated e-commerce schema and was reverted. Properly fixed by
    # _boost_revenue_intent_neighbors - see that function's own docstring
    # and the module's comment above _REVENUE_INTENT_WORDS for the
    # three-signal design (explicit intent word + single real hop from an
    # ORIGINAL lexical anchor + the specific candidate table itself being
    # monetary) that closes this gap without reintroducing that
    # regression - see the next test for proof it doesn't.
    for question in (
        "which campaign generated the most revenue relative to its spend ?",
        "what is the total revenue and spend for each campaign ?",
    ):
        _focused, selected, narrowed = build_focused_schema(question, _AD_SCHEMA)
        assert narrowed is True
        assert "payments" in selected, f"payments missing for: {question}"


def test_revenue_intent_fix_does_not_reintroduce_the_two_hop_regression():
    # The exact e-commerce scenario the reverted "revenue" -> "amount"
    # acronym-expansion attempt broke: `returns` is two hops from
    # `products` (products -> order_items -> returns) and has its own
    # unrelated refund_amount column. _boost_revenue_intent_neighbors
    # must not leak it in just because the question says "revenue" - the
    # single hop from the ORIGINAL lexical anchor (`products`) is
    # `order_items`, which has no monetary column of its own, so the
    # chain must stop there.
    schema = (
        "Table products(product_id INTEGER, product_name TEXT)\n"
        "Table order_items(order_item_id INTEGER, order_id INTEGER, product_id INTEGER)\n"
        "Table returns(return_id INTEGER, order_item_id INTEGER, refund_amount NUMERIC)\n"
        "Table customers(customer_id INTEGER, full_name TEXT)\n"
        "Table orders(order_id INTEGER, customer_id INTEGER)\n"
        "Table shipments(shipment_id INTEGER, order_id INTEGER)\n"
    )
    declared_fks = [
        ("order_items", "product_id", "products", "product_id"),
        ("returns", "order_item_id", "order_items", "order_item_id"),
        ("orders", "customer_id", "customers", "customer_id"),
        ("shipments", "order_id", "orders", "order_id"),
    ]
    _focused, selected, _narrowed = build_focused_schema(
        "Which products generated the most revenue?", schema, declared_fks=declared_fks,
    )
    assert "products" in selected
    assert "order_items" in selected  # still correctly pulled in via ordinary relationship-boosting
    assert "returns" not in selected  # still correctly excluded - two hops away, no monetary one-hop neighbor
    assert "shipments" not in selected


def test_revenue_intent_boost_requires_the_candidate_itself_to_be_monetary():
    # A one-hop neighbor of an original lexical anchor that has NO
    # monetary column of its own must not be added just because the
    # question has revenue intent - only order_items' own hop target
    # (nothing, here) would ever qualify; this schema has no monetary
    # neighbor at all, so revenue intent must add nothing beyond ordinary
    # relationship-boosting.
    schema = (
        "Table products(product_id INTEGER, product_name TEXT)\n"
        "Table order_items(order_item_id INTEGER, order_id INTEGER, product_id INTEGER)\n"
    )
    declared_fks = [("order_items", "product_id", "products", "product_id")]
    _focused, selected, _narrowed = build_focused_schema(
        "Which products generated the most revenue?", schema, declared_fks=declared_fks,
        min_tables_to_trigger=1,
    )
    assert set(selected) == {"products", "order_items"}


def test_ad_performance_question_now_also_selects_af_spend_ads_for_status_context():
    # Live validation (2026-09-30): "which ad has the best hook rate and
    # hold rate?" only ever selected meta_ad_daily - af_spend_ads (which
    # carries the ad's current delivery status: ACTIVE/PAUSED/...) was
    # never retrieved, so the new ad_performance_ranking_needs_status_
    # and_sample_size_context business rule never reached the prompt
    # either. Fixed via the new meta_ad_daily -> af_spend_ads curated
    # relationship (schema_profiles/vsl_staging.json) - meta_ad_daily is
    # already a lexical anchor for this question (shares "ad"), and
    # af_spend_ads is a real single hop from it, well under the hub cap.
    schema = (
        "Table meta_ad_daily(ad_id TEXT, day DATE, ad_name TEXT, campaign_name TEXT, spend NUMERIC, "
        "impressions BIGINT, video_3s BIGINT, video_thruplay BIGINT)\n"
        "Table af_spend_ads(ad_number TEXT, meta_ad_id TEXT, status TEXT, title TEXT)\n"
        "Table leads(phone TEXT, utm_campaign TEXT)\n"
        "Table submissions(id INTEGER, phone TEXT)\n"
        "Table users(id INTEGER, name TEXT)\n"
        "Table payments(id INTEGER, phone TEXT, amount NUMERIC)\n"
    )
    declared_fks = [("meta_ad_daily", "ad_id", "af_spend_ads", "meta_ad_id")]
    _focused, selected, narrowed = build_focused_schema(
        "which ad has the best hook rate and hold rate ?", schema, declared_fks=declared_fks,
    )
    assert narrowed is True
    assert "meta_ad_daily" in selected
    assert "af_spend_ads" in selected


def test_roas_fix_does_not_affect_cpl_or_cpc_acronyms():
    # "amount" was added only to roas/roi, not the cost-side acronyms
    # (cpl/cpc/cpm/cpa) - those never needed a revenue table, and adding
    # "amount" there too would just be unnecessary noise.
    for acronym, question in (
        ("cpl", "why is our CPL so high this week ?"),
        ("cpc", "what is our CPC by campaign ?"),
    ):
        expanded = _expand_marketing_acronyms(question)
        assert "amount" not in expanded.lower(), f"{acronym} unexpectedly pulled in 'amount'"
