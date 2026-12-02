"""
Lightweight schema retrieval: narrows the schema text SQL_PROMPT sends to
Gemini down to the tables a question actually looks relevant to, instead
of always dumping every allowed table's full column list (with its
distinct-value/date-range/JSONB/PK annotations) regardless of the
question.

Deliberately NOT an embeddings/vector-search "Agentic RAG" system - see
this project's own diagnostic notes on why the large-database accuracy
problem is mostly about missing business-rule/relationship/JSONB
context and silently-dropped distinct values, not about schema size
overflowing the model's context window. This module is the "stop
sending unnecessary information" half of the fix: simple keyword-overlap
scoring over the SAME schema text get_schema_description() already
produces (see db_client._load_schema) - no new database round trip, no
new cache, no embedding model, nothing that could turn into its own
source of latency or staleness.

SECURITY BOUNDARY: this module only ever narrows which of the ALREADY-
allowlisted tables (DB_QUERY_ALLOWED_TABLES, enforced in db_client._load_
schema before any table name reaches this module) are SHOWN to Gemini in
the prompt. It has no way to add a table that wasn't already in the
input text, and narrowing the prompt has no effect on sql_guard.py's own
independent table-allowlist check against the FULL allowlist - a
question this module fails to route to the right tables results in a
worse/NO_QUERY answer, never in a security gap. See
test_schema_retrieval.py's own boundary tests for this guarantee.
"""

import os
import re

from services import business_rules, schema_profiles, schema_relationships

# Below this many tables, narrowing isn't worth doing - the whole point
# is cutting an oversized prompt down, and a schema this small was never
# the problem. Also means every existing test that stubs
# get_schema_description() with a tiny one-or-two-table description (see
# tests/test_db_query_service_branching.py's _stub_schema) is untouched
# by this module: build_focused_schema() below returns such input
# unchanged. Configurable (SCHEMA_RETRIEVAL_MIN_TABLES) since a database
# with hundreds of tables may want narrowing to trigger far earlier than
# one with this project's own original ~11-table schema.
DEFAULT_MIN_TABLES_TO_TRIGGER_RETRIEVAL = int(os.getenv("SCHEMA_RETRIEVAL_MIN_TABLES", "6"))

# How many of the (scored) most relevant tables to keep once retrieval
# does trigger. Deliberately generous rather than aggressive - an
# under-selected schema silently produces NO_QUERY or a wrong table
# choice, which is a worse failure than a somewhat larger prompt.
# Configurable (SCHEMA_RETRIEVAL_MAX_TABLES) for the same reason as the
# trigger threshold above: a fixed "6" tuned for one project's own small
# schema has no reason to be right for a database with hundreds of
# tables, where the true set of tables a complex question needs can
# easily be larger.
DEFAULT_MAX_TABLES = int(os.getenv("SCHEMA_RETRIEVAL_MAX_TABLES", "6"))

# Ceiling for select_relevant_tables' own BOUNDED LOCAL EXPANSION (see its
# docstring): when strictly more than DEFAULT_MAX_TABLES candidates
# genuinely clear the relevance bar - a large/complex question against a
# 100+ table database, the exact scenario DEFAULT_MAX_TABLES=6 alone
# would otherwise silently truncate - retrieval is allowed to widen up to
# this many tables instead of hard-capping at 6. Still small relative to
# a 100-200 table database, and still entirely LOCAL (keyword/TF-IDF
# scoring plus curated/declared-FK/naming-convention relationships) - no
# extra Gemini call is ever added to decide this. Only takes effect when
# the caller leaves max_tables at ITS OWN default (None) - a caller that
# passes an explicit max_tables always gets that exact cap, never
# silently widened past it (see select_relevant_tables' own explicit_cap
# handling).
DEFAULT_EXPANDED_MAX_TABLES = int(os.getenv("SCHEMA_RETRIEVAL_EXPANDED_MAX_TABLES", "12"))

# How many tables from the SAME near-duplicate/partitioned "family" (see
# _table_stem) are allowed to occupy the front of a ranked candidate list
# before the rest of that family gets deprioritized - see
# _diversify_by_stem's own docstring for the crowding problem this fixes.
_NEAR_DUPLICATE_PER_STEM_CAP = int(os.getenv("SCHEMA_RETRIEVAL_PER_STEM_CAP", "2"))

_TABLE_BLOCK_RE = re.compile(r"^Table (\w+)\(.*$", re.MULTILINE)
_WORD_RE = re.compile(r"[a-z][a-z0-9]*")

# The RELATIONSHIPS:/BUSINESS RULES section headers db_client._load_schema
# always appends after the last table's own line (see its own "description
# += ..." lines) - matched at start-of-line, same style as _TABLE_BLOCK_RE,
# so _split_table_blocks below can bound the LAST table's block against
# them instead of running to end-of-string. No colon/parenthesis required
# after the header word, since db_client.py's real BUSINESS RULES header
# has parenthesized text after it ("BUSINESS RULES (apply these...):").
_SECTION_HEADER_RE = re.compile(r"^(?:RELATIONSHIPS:|BUSINESS RULES)", re.MULTILINE)

# Common English words that show up as column-name fragments (is_active ->
# "is", created_at -> "at") but carry no real topical signal - without
# excluding them, a question sharing nothing but ordinary English with a
# table's columns still scores > 0 and gets pulled in (e.g. "What IS the
# total..." matching users.is_active's "is" fragment, even though the
# question has nothing to do with the users table). Copied verbatim from
# db_client.py's own _COLUMN_FRAGMENT_STOPWORDS (not imported: db_client.py
# requires sqlalchemy for live schema introspection, a dependency this
# module deliberately does not have - see its own docstring on staying
# pure keyword logic over the text get_schema_description() already
# returns, no new I/O). Keep the two lists in sync if either changes.
_STOPWORDS = frozenset({
    "is", "are", "was", "were", "be", "been", "has", "have", "had",
    "at", "by", "of", "on", "to", "in", "or", "and", "the", "a", "an",
    "as", "for", "with", "from", "no", "not", "id",
})


def _tokenize(text_value):
    return set(_WORD_RE.findall(text_value.lower()))


# Common cost/performance ACRONYMS from advertising analytics, expanded to
# concept words a real ad-spend/lead schema's own columns are likely to
# use (e.g. "spend", not just "cost") - generic ad-tech vocabulary (same
# spirit as _STOPWORDS above), not tied to any one connected database's
# specific table/column names. Found live: "why is CPL high?" shared ZERO
# literal characters with the one table that actually holds the relevant
# spend data (meta_ad_daily), so it never scored and was never selected,
# even though a human reading both instantly connects "CPL" to spend and
# leads. Purely additive - a question using none of these acronyms is
# completely unaffected.
_MARKETING_ACRONYM_EXPANSIONS = {
    "cpl": "cost spend per lead",
    "cpc": "cost spend per click",
    "cpm": "cost spend per impression thousand",
    "cpa": "cost spend per acquisition conversion",
    # "amount" (not just "revenue") added 2026-09-29: a live validation
    # ("which campaign has the best ROAS?") found `payments` never got
    # selected at all - `leads` is the only table lexically anchoring the
    # question, but leads has 8 curated relationship neighbors (see
    # schema_relationships.py), over _MAX_NEIGHBORS_TO_BOOST_FROM, so
    # _boost_via_relationships deliberately never uses it as a boosting
    # anchor (that hub-table exclusion is correct and load-bearing for
    # OTHER questions - see this file's own docstring - so it must stay).
    # Without `payments` in the retrieved schema, business_rules.py's own
    # payment_collected rule (the ALREADY-existing, already-correct fix
    # for "don't use leads.hc_data->>'paid_amount', that's a package
    # price, not collected revenue") never reaches the prompt either, and
    # Gemini fell back to paid_amount anyway - a live check found this
    # overstated one campaign's real ROAS (0.0219, from payments.amount)
    # by ~167x (3.65, from paid_amount). "amount" is payments' own most
    # distinctive real column name, so adding it here is the same fix
    # _expand_marketing_acronyms already applies for cpl/roas's other gap
    # (see the module's own docstring on that finding).
    "roas": "return spend revenue ad amount",
    "roi": "return investment revenue amount",
    "ctr": "click impression rate",
}

_MARKETING_ACRONYM_RE = re.compile(
    r"\b(" + "|".join(_MARKETING_ACRONYM_EXPANSIONS) + r")\b", re.IGNORECASE,
)

# The plain word "revenue" (not just the ROAS/ROI acronyms above) needs
# the SAME `payments` gap closed - a live validation (2026-09-29) found
# "which campaign generated the most revenue relative to its spend?"/
# "what is the total revenue and spend for each campaign?" still decline
# outright (a safer failure than the ROAS bug, but still a real gap)
# because neither spells out ROAS/ROI. Adding "revenue" -> "amount" to
# _MARKETING_ACRONYM_EXPANSIONS above (tried and reverted) fixed it, but
# broke test_plural_fix_does_not_reintroduce_the_two_hop_regression and
# test_revenue_question_still_excludes_genuinely_unrelated_tables: a
# blind lexical "amount" token match let a genuinely two-hops-away
# `returns` table (with its own unrelated refund_amount column) self-
# match as an ORIGINAL anchor on an unrelated e-commerce schema, leaking
# a two-hop table back in. "amount" alone is too common a column-name
# fragment (refund_amount, tax_amount, discount_amount, ...) to gate a
# schema-wide lexical scan.
#
# _boost_revenue_intent_neighbors (below) closes the same gap with THREE
# signals combined, not one blunt token: (1) the question carries an
# explicit revenue-intent word, (2) the candidate table is reached by a
# SINGLE hop from a table that was already an ORIGINAL, purely-lexical
# anchor (frozen before any boosting - never a table added BY boosting,
# which is exactly the discipline _boost_via_relationships itself already
# uses to prevent a two-hop leak), via a real curated/declared
# relationship - never a guess, and (3) that specific candidate table's
# OWN columns actually contain a monetary "amount" field - so it never
# fires purely because SOME other unrelated table elsewhere in the schema
# happens to have "amount" in a column name. On the e-commerce schema,
# the only original lexical anchor is `products` (no ROAS/leads-style
# domain there), and its one-hop neighbor `order_items` has no monetary
# column at all - so this never even reaches `returns`, which is two
# hops away regardless. On the real vsl_staging schema, `leads` is
# already an original lexical anchor for these questions (it shares
# "campaign" with the schema's own campaign_name/utm_campaign columns),
# `payments` is one real curated hop from it, and payments.amount is a
# genuine monetary column - so it fires exactly where it should, without
# needing leads to qualify as a boosting anchor for ANY neighbor (leads
# stays correctly excluded from ordinary _boost_via_relationships as a
# hub table - this is a narrower, intent-gated exception, not a removal
# of that cap).


_REVENUE_INTENT_WORDS = {"revenue", "roas", "roi"}


def _has_revenue_intent(question_tokens):
    return bool(question_tokens & _REVENUE_INTENT_WORDS)


def _boost_revenue_intent_neighbors(selected, table_blocks, question_tokens, original_anchors, declared_fks=None):
    """Adds a table one real (curated or declared-FK) hop from an
    ORIGINAL lexical anchor when the question carries explicit revenue
    intent AND that specific candidate table has its own monetary
    "amount" column - see this module's own comment above
    _REVENUE_INTENT_WORDS for the full reasoning and the regression this
    was designed to avoid repeating.

    original_anchors: the PURELY LEXICAL selection, captured before
    _boost_via_relationships runs - deliberately NOT `selected` itself
    (which may already include tables _boost_via_relationships added),
    so this can never chain a second hop off a table that only got in
    through boosting. Same anti-two-hop-leak discipline as
    _boost_via_relationships's own `original_selected` snapshot.
    """

    if not _has_revenue_intent(question_tokens):
        return selected

    relationship_pairs = _relationship_pairs(declared_fks)
    original_selected = set(selected)
    boosted = list(selected)
    added = set()

    for from_table, to_table in relationship_pairs:
        for anchor, other in ((from_table, to_table), (to_table, from_table)):
            if anchor not in original_anchors or other not in table_blocks:
                continue
            if other in original_selected or other in added:
                continue
            if "amount" not in _tokenize(table_blocks[other]):
                continue  # this specific candidate isn't itself monetary - no blind schema-wide match
            boosted.append(other)
            added.add(other)

    return boosted


def _apply_retrieval_bundles(selected, table_blocks, question_tokens, anchors):
    """Pins every table of a profile-declared BUNDLE into the result when
    the question's intent needs the whole set - applied AFTER the table cap.

    The failure this exists for (live, 2026-09-30): the ad_and_campaign_
    lead_attribution business rule was shown to Gemini - its recipe builds
    a campaign_map through af_campaigns - but af_campaigns was not among the
    tables retrieval handed over, so the recipe was impossible to follow.
    One question fell back to Meta's own campaign name and gave the wrong
    answer (C002 as the "best ROAS" campaign, when the real leader is C005);
    another declined outright. Root cause: a table NAME is deliberately
    never scored against the question (see _score_table), so the word
    "campaign" can never select a table called af_campaigns, and the cap
    (DEFAULT_MAX_TABLES, expanded to DEFAULT_EXPANDED_MAX_TABLES) then
    crowded out whatever relationship-boosting had added - both live
    selections sat at exactly the 12-table ceiling, filled with look-alike
    af_* tables.

    A bundle (schema_profiles/<profile>.json "retrieval_bundles") declares:
      requires_anchor_any: table names - at least one must already be a
          lexical anchor or in the selection (so a question that never
          touches ads is unaffected). Optional: left out, the trigger words
          alone decide;
      trigger_words_any: lowercase words - the question (after the
          marketing-acronym expansion, so "CPL" counts as "lead") must
          contain at least one (so a plain spend or hook-rate question is
          unaffected);
      add_tables: the tables to pin.
    Profile-driven on purpose: no table name lives in this module.

    Bounded and safe: adds at most len(add_tables) names per bundle, and
    ONLY names already present in table_blocks - the allowlisted schema
    text - so this can never introduce a table outside the allowlist (this
    module's own SECURITY BOUNDARY), exactly like _boost_via_relationships.
    Pinned tables may take the result a few tables past the cap; that is
    the point - a recipe whose own tables were dropped is worse than a
    slightly longer prompt. A profile with no retrieval_bundles key (every
    other database) behaves exactly as before.
    """

    bundles = schema_profiles.get_active_profile().get("retrieval_bundles", [])
    if not bundles:
        return selected

    present = set(selected) | set(anchors)
    result = list(selected)
    for bundle in bundles:
        # A bundle with no requires_anchor_any applies to any question that carries one of its trigger words: used for
        # topics (ads / creatives / editors) whose own words never match a table name, so no table anchors them.
        anchors_needed = bundle.get("requires_anchor_any")
        if anchors_needed and not (set(anchors_needed) & present):
            continue
        if not (set(bundle.get("trigger_words_any", [])) & question_tokens):
            continue
        for table in bundle.get("add_tables", []):
            name = table.lower()
            if name in table_blocks and name not in result:
                result.append(name)
    return result


def _expand_marketing_acronyms(question):
    """Appends each matched acronym's expansion words to the question
    TEXT USED FOR SCORING ONLY - the actual question sent to Gemini
    itself is never touched (see this function's callers: only fed into
    _tokenize()/_tfidf_rank(), never echoed into the output schema text).
    A question with no such acronym is returned completely unchanged."""

    matches = {m.lower() for m in _MARKETING_ACRONYM_RE.findall(question)}
    if not matches:
        return question
    extra = " ".join(_MARKETING_ACRONYM_EXPANSIONS[m] for m in matches)
    return f"{question} {extra}"


def _with_naive_plural_variants(tokens):
    """Expand a token set to also include each word's naive singular/
    plural counterpart - "ads" <-> "ad", "leads" <-> "lead". The exact
    same heuristic _score_table already applies to a bare TABLE name
    (see its own endswith('s') check below), generalized here so a
    COLUMN-NAME FRAGMENT (e.g. "ad" from splitting "ad_id"/"ad_name")
    can also match a plural word in the question, and vice versa - found
    live: "top 5 poor ads to kill" never matched meta_ad_daily at all,
    because the question says "ads" (plural) while the only matching
    fragment split out of ad_id/ad_name is "ad" (singular), and a plain
    set intersection treats those as two unrelated strings.

    Deliberately naive (doesn't handle irregular plurals like "child"/
    "children") - the same tradeoff the existing table-name check already
    accepts, and purely widens recall (never removes a token), so it can
    only ever help a previously-zero match, never break an existing one."""

    expanded = set(tokens)
    for token in tokens:
        if token.endswith("s") and len(token) > 1:
            expanded.add(token[:-1])
        else:
            expanded.add(token + "s")
    return expanded


def _tfidf_rank(question, blocks, candidate_names):
    """Rank candidate_names by TF-IDF cosine similarity between `question`
    and each candidate's own block text, most-similar first.

    This is the "at scale, exact keyword overlap alone has poor recall/
    precision" fix: with hundreds of tables, (a) an ambiguous question
    that shares no exact token with anything has to pick SOME table, and
    arbitrary dict-insertion-order (the old fallback) is worse than
    ranking by actual textual similarity even without exact overlap; (b)
    once more tables score above zero than max_tables allows, which ones
    get truncated away should be the least topically relevant, not
    whichever the table-name-sorted iteration happened to visit last.

    Deliberately NOT a replacement for the exact-token-overlap gate in
    select_relevant_tables (a table must still score > 0 there to count
    as "relevant" at all, for every existing correctness/security
    guarantee this module's own test suite already pins down - see e.g.
    test_users_is_not_selected_for_a_question_that_only_shares_stopwords)
    - this only re-orders CANDIDATES that already exist, using the exact
    same reuse of scikit-learn's TfidfVectorizer this project's own
    services/pdf_retrieval.py already depends on for document retrieval,
    so this adds no new dependency.

    Falls back to the input order unchanged on any failure (e.g. every
    candidate's text is empty after TF-IDF's own stopword/tokenization
    filtering leaves it with zero vocabulary) - a worse ranking is an
    acceptable degradation, a crash is not.
    """

    if len(candidate_names) <= 1:
        return list(candidate_names)

    try:
        from sklearn.feature_extraction.text import TfidfVectorizer
        from sklearn.metrics.pairwise import cosine_similarity

        documents = [blocks[name] for name in candidate_names] + [question]
        matrix = TfidfVectorizer(stop_words="english").fit_transform(documents)
        similarities = cosine_similarity(matrix[-1], matrix[:-1])[0]
    except Exception:
        return list(candidate_names)

    order = sorted(range(len(candidate_names)), key=lambda i: similarities[i], reverse=True)
    return [candidate_names[i] for i in order]


def _split_table_blocks(description):
    """Split the combined schema description (see db_client._load_schema)
    into its per-table "Table name(...)" lines, plus whatever text comes
    after the last one (the RELATIONSHIPS:/BUSINESS RULES: sections this
    project's schema always appends, or nothing for a bare test stub).

    Returns (blocks: dict[lower_table_name, full_line], trailer: str).
    A description with no "Table x(" lines at all (shouldn't happen
    against a real schema, but guards a malformed/empty stub) yields an
    empty blocks dict - build_focused_schema() treats that as "nothing
    to narrow" and returns the input unchanged.
    """

    matches = list(_TABLE_BLOCK_RE.finditer(description))
    if not matches:
        return {}, ""

    # Bounds EVERY table's block, including the last one, at whichever
    # comes first: the next "Table" line, or the RELATIONSHIPS/BUSINESS
    # RULES trailer. Previously only the next "Table" match bounded a
    # block, so the LAST table (which has no next match) silently
    # absorbed the entire trailer instead of stopping at it.
    section_match = _SECTION_HEADER_RE.search(description)
    trailer_start = section_match.start() if section_match else len(description)

    blocks = {}
    for i, match in enumerate(matches):
        start = match.start()
        next_start = matches[i + 1].start() if i + 1 < len(matches) else len(description)
        end = min(next_start, trailer_start)
        block_text = description[start:end]
        blocks[match.group(1).lower()] = block_text.rstrip("\n")

    trailer = description[trailer_start:]
    return blocks, trailer


# A trailing partition/archive/version-style decoration - a year or other
# digit run, "_archive", "_old", "_v2", etc. Generic partitioning/
# versioning VOCABULARY, never a specific business word (same spirit as
# _STOPWORDS above) - a table name that doesn't end in one of these is
# returned unchanged by _table_stem, so this never affects an ordinarily-
# named table.
_NEAR_DUPLICATE_SUFFIX_RE = re.compile(
    r"_(?:\d{1,4}|v\d+|archive|old|legacy|bak|hist|history|copy|tmp|temp)$",
    re.IGNORECASE,
)


def _table_stem(lower_name):
    """Strip a trailing partition/archive/version-style suffix to recover
    the semantic "family" a near-duplicate/partitioned table belongs to -
    e.g. "orders_2024" and "orders_archive" both stem to "orders". Applied
    repeatedly so a compound suffix ("orders_2024_archive") reduces fully.

    This is what lets _score_table recognize that a suffixed table still
    deserves credit for matching its semantic name (issue: a real, needed
    table like "customers_2024" previously scored 0 for a question about
    "customers" purely because the exact-name/singular-plural checks
    compare against the WHOLE decorated name), and what _diversify_by_stem
    groups by to stop one family from crowding out another."""

    stem = lower_name
    while True:
        stripped = _NEAR_DUPLICATE_SUFFIX_RE.sub("", stem)
        if stripped == stem or not stripped:
            return stem
        stem = stripped


def _score_table(table_name, block_text, question_tokens, other_table_names=None):
    """Relevance score: does the table's own name, or any of its column
    names/fragments, appear in the question? Reuses the exact same
    "whole word from a snake_case column" idea db_client._load_schema
    already builds for intent_router's routing vocabulary - deliberately
    not a new/different heuristic, just applied per-table here instead of
    per-schema. Stopwords are excluded from the column-name side of the
    comparison only (not the question's own tokens), matching db_client.py's
    own _COLUMN_FRAGMENT_STOPWORDS usage - see this module's _STOPWORDS.

    other_table_names: optional, the lowercase names of every OTHER table
    in this same schema - used only to withhold the plural/singular
    leniency (see _with_naive_plural_variants) from a column fragment
    that exactly names one of them (e.g. order_items.product_id's
    "product" fragment, when a real "products" table also exists). Such
    a fragment still counts via plain EXACT overlap below, same as
    always - it just doesn't ALSO get plural-variant credit, which would
    double-count a relationship _boost_via_relationships already handles
    more precisely, and could wrongly make this table qualify as an
    ORIGINAL match (not just a boosted one), letting IT become a new
    anchor for further, unwanted two-hop boosting. Omitting this
    (default None) reproduces the exact original behavior for every
    existing direct caller/test of this function."""

    score = 0
    lower_name = table_name.lower()
    if lower_name in question_tokens:
        score += 3
    if lower_name.endswith("s") and lower_name[:-1] in question_tokens:
        score += 3

    # A near-duplicate/partitioned table (see _table_stem) still deserves
    # credit for matching its semantic family, even though the decorated
    # name itself doesn't literally appear in the question - e.g.
    # "customers_2024" should score the same way a bare "customers" table
    # already does for a question about "customer"s. Only checked when
    # stemming actually changed something, so an ordinary table's score is
    # completely unaffected (byte-identical to before this was added).
    stem = _table_stem(lower_name)
    if stem != lower_name:
        if stem in question_tokens:
            score += 3
        if stem.endswith("s") and stem[:-1] in question_tokens:
            score += 3

    block_tokens = _tokenize(block_text) - {lower_name, stem} - _STOPWORDS

    # Plain exact overlap - completely unchanged from before the plural/
    # singular fix below existed.
    exact_matches = block_tokens & question_tokens

    # ADDITIONAL plural/singular leniency - see _with_naive_plural_
    # variants' own docstring for the exact bug this fixes ("ads" in the
    # question vs "ad" as a column-name fragment). Withheld for any
    # fragment that exactly names another real table in this schema (see
    # other_table_names' own docstring above) - those already get their
    # own, more precise credit via relationship-aware boosting.
    other_names = {name for name in (other_table_names or ()) if name != lower_name}
    fk_style_fragments = {name.rstrip("s") for name in other_names} | other_names
    plural_eligible_block = block_tokens - fk_style_fragments
    plural_matches = _with_naive_plural_variants(plural_eligible_block) & _with_naive_plural_variants(question_tokens)

    score += len(exact_matches | plural_matches)
    return score


def _diversify_by_stem(ranked_names, per_stem_cap=_NEAR_DUPLICATE_PER_STEM_CAP):
    """Reorder an already-ranked (best-first) name list so no single near-
    duplicate/partitioned "family" (see _table_stem) can monopolize the
    front of the list - the fix for near-duplicate table names consuming
    the whole retrieval cap. Within the same rank order, the first
    `per_stem_cap` tables of each stem family are kept in place; anything
    beyond that per-family cap is moved to the back (still present, just
    deprioritized), so a genuinely different, lower-scoring table gets a
    real chance to survive the eventual [:max_tables] cut instead of
    losing every slot to several near-identical siblings.

    Purely a reordering - never drops a name, so a caller that never hits
    the cap at all sees no behavior change whatsoever."""

    primary = []
    deferred = []
    counts = {}
    for name in ranked_names:
        stem = _table_stem(name)
        seen = counts.get(stem, 0)
        if seen < per_stem_cap:
            primary.append(name)
        else:
            deferred.append(name)
        counts[stem] = seen + 1
    return primary + deferred


# A table connected to more distinct OTHER tables than this is treated
# as a "hub" (this project's own `leads` table is the clearest example -
# call_notes, calls, lead_assignments, payments, submissions, slots and
# users all curate a relationship to it) and is never used as a boosting
# SOURCE (see _boost_via_relationships) - fanning out to every one of a
# hub's neighbors for every ordinary question that happens to mention it
# would undo this project's own documented precision win (narrowing to
# exactly the table(s) a question needs - see this module's own
# docstring). A non-hub table (e.g. `users`, with far fewer curated
# relationships) is still a safe, targeted boosting source - this is
# what lets "which health coach has the most conversions?" (anchored on
# `users` via its own role-value match, not on the hub `leads`) still
# pull `leads` in.
_MAX_NEIGHBORS_TO_BOOST_FROM = 5


def _relationship_pairs(declared_fks=None):
    """(from_table, to_table) lowercase pairs from CURATED_RELATIONSHIPS
    plus any given real declared FK tuples - the combined, TRUSTED
    relationship graph used for retrieval boosting below.

    declared_fks added after a live genericity test (a completely
    different, disposable e-commerce schema, 2026-09-28) found that
    _boost_via_relationships only ever considered CURATED_RELATIONSHIPS -
    empty for any database with no schema_profiles/*.json entry, which
    meant a real, Postgres-declared FK (e.g. order_items.product_id ->
    products.product_id) could never help pull a needed table in, even
    though it's every bit as trustworthy as a curated entry. Naming-
    convention-INFERRED guesses (schema_relationships.
    infer_naming_convention_relationships) are deliberately NOT included
    here - boosting can pull a table into the prompt with zero lexical
    relevance of its own, so it only ever draws on sources verified some
    other way (curated or a real declared FK), never an unverified guess
    (see this module's own "prevent unrelated tables from flooding the
    prompt" security boundary)."""

    pairs = {(r.from_table, r.to_table) for r in schema_relationships.CURATED_RELATIONSHIPS}
    for from_table, _from_col, to_table, _to_col in (declared_fks or []):
        pairs.add((from_table.lower(), to_table.lower()))
    return pairs


def _distinct_neighbors(table_name, relationship_pairs):
    neighbors = set()
    for from_table, to_table in relationship_pairs:
        if from_table == table_name:
            neighbors.add(to_table)
        elif to_table == table_name:
            neighbors.add(from_table)
    return neighbors


def _boost_via_relationships(selected, table_blocks, declared_fks=None):
    """Expand `selected` (lowercase table names already lexically
    relevant) to also include any table connected to one of them by a
    TRUSTED relationship - a CURATED one (schema_relationships.py) or a
    real, live-declared PostgreSQL FK constraint (see declared_fks and
    _relationship_pairs above) - even when that other table's own columns
    share zero vocabulary with the question.

    This closes two real, previously-documented gaps:
    - offline_six_question_validation_v2.md, Question 5 (VSL, curated
      relationships): "which health coach has the most conversions?"
      only ever selected `leads`, never `users`, because users' own
      columns share zero words with "health coach" - "is this table
      connected to one I already know is relevant" (CURATED_RELATIONSHIPS)
      was the intended fix, but a 2026-09-30 re-check found it was never
      actually reaching this case: `leads` has 8 curated relationships -
      over _MAX_NEIGHBORS_TO_BOOST_FROM - so it has always been excluded
      below as a hub-table anchor, for THIS relationship exactly as much
      as any other. The question only ever appeared to work via an
      incidental lexical match on real sampled data (users.role
      containing 'health_coach') that has nothing to do with this
      function - see schema_relationships.always_boost_pairs' own
      docstring for the actual fix: a narrow, per-relationship exception
      to the hub-table cap immediately below, not a change to this
      function's general single-hop/hub-exclusion design.
    - A live genericity test against a completely different, disposable
      e-commerce schema (2026-09-28, no curated profile at all): "which
      products generated the most revenue?" only ever selected
      `products`, never `order_items` (needed for the actual revenue
      figures), because CURATED_RELATIONSHIPS was empty for this
      database and a real declared FK (order_items.product_id ->
      products.product_id) was never being considered for boosting at
      all. Passing declared_fks here fixes that the same way, using this
      SAME existing single-hop mechanism - no new architecture, no
      blindly-raised table limit.

    declared_fks: optional iterable of (from_table, from_col, to_table,
    to_col) tuples (same shape db_client.get_declared_foreign_keys()
    returns) - merged with CURATED_RELATIONSHIPS via _relationship_pairs.
    Omit (default) to reproduce the exact original curated-only behavior.

    Deliberately single-hop only (checks relationships FROM the
    already-lexically-selected set, not transitively from tables this
    function itself just added) - a table two hops away from the
    original match is much more likely to be genuinely unrelated noise
    than one hop away, and this project's own test suite pins down that
    a lexically-unrelated table must NOT be pulled in just because it's
    loosely, transitively reachable (see
    test_users_is_not_selected_for_a_question_that_only_shares_stopwords).

    Only ever adds names already present in table_blocks - this module's
    own SECURITY BOUNDARY (see this file's module docstring): a
    relationship pointing at a table outside the allowlisted schema text
    is silently skipped, never a way to leak a name in.
    """

    relationship_pairs = _relationship_pairs(declared_fks)

    # Frozen snapshot of the ORIGINAL selection - deliberately never
    # updated mid-loop, so a table added by this pass can't itself become
    # an anchor for a second hop within the same call (see this
    # function's own docstring on why single-hop only, regardless of
    # relationship_pairs' own iteration order).
    original_selected = set(selected)
    boosted = list(selected)
    added = set()
    # A narrow, per-relationship, human-reviewed exception to the
    # hub-table cap below - see schema_relationships.always_boost_pairs'
    # own docstring for exactly why this exists (the health-coach
    # retrieval gap) and why a blanket cap increase was rejected instead.
    always_boost = schema_relationships.always_boost_pairs()

    for from_table, to_table in relationship_pairs:
        for anchor, other in ((from_table, to_table), (to_table, from_table)):
            if anchor not in original_selected or other not in table_blocks:
                continue
            if other in original_selected or other in added:
                continue
            is_always_boost_pair = (from_table, to_table) in always_boost
            if not is_always_boost_pair and len(_distinct_neighbors(anchor, relationship_pairs)) > _MAX_NEIGHBORS_TO_BOOST_FROM:
                continue  # anchor is a hub table - see this function's own docstring
            boosted.append(other)
            added.add(other)

    return boosted


def _expand_bounded(core, ranked_all, table_blocks, declared_fks, table_columns, primary_keys, expanded_max_tables):
    """Bounded, LOCAL (no Gemini call) widening of `core` past the default
    cap - only ever reached from select_relevant_tables when strictly more
    genuinely score>0 candidates existed than DEFAULT_MAX_TABLES allowed,
    i.e. exactly the "large/complex question, small default cap" scenario
    that would otherwise silently drop a needed table. Strictly bounded by
    expanded_max_tables, so even a 100-200 table database never has its
    whole schema sent.

    Fills remaining room in confidence order:
      1. Further genuinely relevant (score>0) candidates the default cap
         cut off - the direct fix for silently-incomplete retrieval.
      2. Curated/declared-FK single-hop neighbors of `core` not yet
         included - same trusted-relationship logic and hub-table
         exclusion as _boost_via_relationships, just given more room.
      3. Naming-convention-INFERRED single-hop neighbors of `core` (lowest
         confidence - see _relationship_pairs' own docstring on why this
         source is excluded from ordinary boosting) - only used here to
         fill whatever room is left after the two stronger signals above,
         never as a reason to expand on its own. Skipped entirely if
         table_columns/primary_keys weren't supplied.

    Only ever adds names already present in table_blocks - same SECURITY
    BOUNDARY as _boost_via_relationships (see this module's own docstring):
    it can only select from its input, never invent a table."""

    result = list(core)
    result_set = set(result)

    for name in ranked_all[len(core):]:
        if len(result) >= expanded_max_tables:
            return result
        if name not in result_set:
            result.append(name)
            result_set.add(name)

    if len(result) >= expanded_max_tables:
        return result

    trusted_pairs = _relationship_pairs(declared_fks)
    for anchor in core:
        if len(result) >= expanded_max_tables:
            break
        neighbors = _distinct_neighbors(anchor, trusted_pairs)
        if len(neighbors) > _MAX_NEIGHBORS_TO_BOOST_FROM:
            continue  # anchor is a hub table - see _boost_via_relationships' own docstring
        for other in neighbors:
            if len(result) >= expanded_max_tables:
                break
            if other in table_blocks and other not in result_set:
                result.append(other)
                result_set.add(other)

    if len(result) >= expanded_max_tables or not (table_columns and primary_keys):
        return result

    inferred = schema_relationships.infer_naming_convention_relationships(table_columns, primary_keys)
    inferred_pairs = {(r.from_table, r.to_table) for r in inferred}
    for anchor in core:
        if len(result) >= expanded_max_tables:
            break
        for other in _distinct_neighbors(anchor, inferred_pairs):
            if len(result) >= expanded_max_tables:
                break
            if other in table_blocks and other not in result_set:
                result.append(other)
                result_set.add(other)

    return result


def select_relevant_tables(
    question,
    table_blocks,
    max_tables=None,
    declared_fks=None,
    expanded_max_tables=None,
    table_columns=None,
    primary_keys=None,
):
    """Return the names (lowercase) of the most relevant tables for this
    question, from the given {table_name: block_text} map - at least one
    (the single highest-scoring table) if the map isn't empty, so a real
    question is never left with zero tables to work from. Every returned
    name is one of table_blocks' own keys - this function can only SELECT
    FROM its input, never invent a name (see this module's own SECURITY
    BOUNDARY docstring).

    max_tables: omit (or pass None, the default) to use DEFAULT_MAX_TABLES
    WITH bounded local expansion enabled (see below). Pass an explicit
    number to get the exact legacy behavior instead - a hard cap, never
    widened - which is what every existing caller that customizes this
    (e.g. a test pinning "at most 3 tables") already relies on.

    declared_fks: optional real, live-declared FK tuples (see
    _boost_via_relationships's own docstring) - also trusted for
    relationship-aware boosting, alongside curated relationships.
    Omitting it (default) reproduces the exact original curated-only
    behavior.

    expanded_max_tables/table_columns/primary_keys: see _expand_bounded's
    own docstring - all optional, and only ever consulted when max_tables
    is left at its own default (None) AND strictly more score>0 candidates
    exist than DEFAULT_MAX_TABLES allows. table_columns/primary_keys are
    used ONLY for expansion's lowest-confidence naming-convention-inferred
    tier; omitting them just skips that one tier, everything else still
    works.
    """

    if not table_blocks:
        return []

    explicit_cap = max_tables is not None
    effective_max = max_tables if explicit_cap else DEFAULT_MAX_TABLES

    # Scoring-only expansion (see _expand_marketing_acronyms' own
    # docstring - never affects the question actually sent to Gemini,
    # only what's tokenized/TF-IDF-ranked below).
    question = _expand_marketing_acronyms(question)
    question_tokens = _tokenize(question)
    all_table_names = set(table_blocks.keys())
    scored = sorted(
        table_blocks.keys(),
        key=lambda name: _score_table(name, table_blocks[name], question_tokens, other_table_names=all_table_names),
        reverse=True,
    )
    # Keep only tables that actually scored above zero, but always keep
    # at least the top one - an ambiguous question ("how many are there")
    # that matches nothing specific still needs SOME table to attempt.
    top_score = _score_table(scored[0], table_blocks[scored[0]], question_tokens, other_table_names=all_table_names)
    if top_score == 0:
        # Nothing shares literal vocabulary with the question at all -
        # TF-IDF picks the closest anchor, then relationship-aware
        # boosting (see _boost_via_relationships) gets one more chance
        # to pull in whatever that anchor is actually joined to.
        relevant = _tfidf_rank(question, table_blocks, scored)[:1]
    else:
        relevant = [
            name for name in scored
            if _score_table(name, table_blocks[name], question_tokens, other_table_names=all_table_names) > 0
        ] or _tfidf_rank(question, table_blocks, scored)[:1]

    # Frozen BEFORE any boosting - see _boost_revenue_intent_neighbors'
    # own docstring on why this must stay the purely-lexical set, never
    # a snapshot taken after _boost_via_relationships has already run.
    original_lexical_anchors = set(relevant)

    # Relationship-aware boosting: a table connected by a real curated
    # join to an already-selected table is pulled in even with zero
    # lexical overlap of its own - see _boost_via_relationships' own
    # docstring for the exact gap this closes (and its own hub-table
    # exclusion for why this doesn't just fan out to every neighbor of
    # an ordinary, already-well-matched table like `leads`).
    relevant = _boost_via_relationships(relevant, table_blocks, declared_fks=declared_fks)

    # A narrower, intent-gated exception to that same hub-table exclusion
    # - see _boost_revenue_intent_neighbors' own docstring/the module's
    # own comment above _REVENUE_INTENT_WORDS for why this is safe.
    relevant = _boost_revenue_intent_neighbors(
        relevant, table_blocks, question_tokens, original_lexical_anchors, declared_fks=declared_fks,
    )

    def _finish(result):
        # Bundles are applied LAST, past the cap - see
        # _apply_retrieval_bundles' own docstring for why they must not
        # be subject to the truncation that dropped af_campaigns live.
        return _apply_retrieval_bundles(result, table_blocks, question_tokens, original_lexical_anchors)

    if len(relevant) <= effective_max:
        return _finish(relevant)

    # More tables cleared the bar (lexical relevance, the zero-score
    # fallback, or relationship boosting) than the cap allows. Rank by
    # TF-IDF similarity, then diversify so a near-duplicate/partitioned
    # table family (see _table_stem) can't monopolize the front of the
    # list and crowd out a genuinely different table that scored lower
    # only because it has fewer look-alike siblings.
    ranked = _diversify_by_stem(_tfidf_rank(question, table_blocks, relevant))

    if not explicit_cap:
        # Local, Gemini-free "is this clearly incomplete?" signal: MORE
        # than the default cap's worth of candidates genuinely cleared the
        # relevance bar - silently truncating here is exactly the "large/
        # complex question, small default cap" failure mode bounded
        # expansion exists for. A caller that passed its OWN explicit
        # max_tables always gets the strict legacy behavior below instead -
        # this expansion path only ever widens the MODULE'S OWN default
        # cap, never a cap a caller chose on purpose.
        effective_expanded_max = (
            expanded_max_tables if expanded_max_tables is not None else DEFAULT_EXPANDED_MAX_TABLES
        )
        if effective_expanded_max > effective_max:
            return _finish(_expand_bounded(
                core=ranked[:effective_max],
                ranked_all=ranked,
                table_blocks=table_blocks,
                declared_fks=declared_fks,
                table_columns=table_columns,
                primary_keys=primary_keys,
                expanded_max_tables=effective_expanded_max,
            ))

    return _finish(ranked[:effective_max])


def build_focused_schema(
    question,
    description,
    min_tables_to_trigger=DEFAULT_MIN_TABLES_TO_TRIGGER_RETRIEVAL,
    max_tables=None,
    declared_fks=None,
    expanded_max_tables=None,
    table_columns=None,
    primary_keys=None,
    force_tables=None,
):
    """Return (focused_description, selected_tables, was_narrowed).

    Narrows `description` (get_schema_description()'s own return value -
    already scoped to DB_QUERY_ALLOWED_TABLES) to the tables most
    relevant to `question`, plus a RELATIONSHIPS/BUSINESS RULES section
    recomputed for just that subset (business_rules.py/schema_
    relationships.py are pure Python - no DB call - so this is cheap).

    max_tables: see select_relevant_tables' own docstring - omit (or pass
    None, the default) for DEFAULT_MAX_TABLES with bounded local expansion
    enabled; pass an explicit number for the exact legacy hard-cap
    behavior (what every existing caller/test that customizes this
    already relies on).

    declared_fks: optional real, live-declared FK tuples (see
    db_client.get_declared_foreign_keys()) - passed through to BOTH the
    relationship-aware selection BOOSTING (select_relevant_tables) and
    the narrowed schema's own RELATIONSHIPS text (schema_relationships.
    relationships_block_for_prompt), so a database with no curated
    profile but real declared FKs gets the same trusted-relationship
    treatment at every stage, not just in the full, unnarrowed schema
    db_client.py itself already builds. Omitting it (default) reproduces
    the exact original curated-only behavior - every existing caller/test
    that doesn't pass this is completely unaffected.

    expanded_max_tables/table_columns/primary_keys: passed straight
    through to select_relevant_tables' own bounded local expansion (see
    its docstring) - all optional, all additive, all no-ops when omitted.

    Below min_tables_to_trigger tables, or on any parsing failure,
    returns the input completely unchanged (was_narrowed=False) - the
    safe default for a small schema, a test's own tiny stub description,
    or a description shape this parser doesn't recognize (schema
    retrieval degrading to "send everything" is a prompt-size problem at
    worst, never a correctness or security one).
    """

    blocks, _trailer = _split_table_blocks(description)

    if len(blocks) < min_tables_to_trigger:
        return description, sorted(blocks.keys()), False

    selected = select_relevant_tables(
        question,
        blocks,
        max_tables=max_tables,
        declared_fks=declared_fks,
        expanded_max_tables=expanded_max_tables,
        table_columns=table_columns,
        primary_keys=primary_keys,
    )
    selected_set = set(selected)

    # force_tables: tables the semantic planner (services/semantic_planner.py)
    # says the question needs. Only names that already exist in `blocks`
    # (i.e. in get_schema_description(), already scoped to the allowlist) are
    # added - the planner can neither invent a table nor reach outside the
    # allowlist through this parameter. Omitted (default) = unchanged.
    if force_tables:
        selected_set |= {t.lower() for t in force_tables if t.lower() in blocks}

    schema_section = "\n".join(blocks[name] for name in blocks if name in selected_set)
    relationships_section = schema_relationships.relationships_block_for_prompt(
        selected_set, declared_fks=declared_fks
    )
    business_rules_section = business_rules.rules_text(selected_set)

    focused = (
        f"{schema_section}\n\n"
        f"RELATIONSHIPS:\n{relationships_section}\n\n"
        "BUSINESS RULES (apply these when relevant - they encode logic the schema itself cannot show):\n"
        f"{business_rules_section}"
    )
    return focused, sorted(selected_set), True
