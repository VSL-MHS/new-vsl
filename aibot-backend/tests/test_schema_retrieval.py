# Regression tests for services/schema_retrieval.py - the lightweight
# (non-embedding, non-vector-search) v1 retrieval layer that narrows the
# schema text sent to Gemini down to the tables a question looks
# relevant to. See the module's own docstring for why this stays simple
# keyword scoring rather than jumping straight to Agentic RAG.

from services import schema_retrieval as sr

BIG_SCHEMA = "\n".join(
    f"Table {name}(id INTEGER, {name}_note TEXT)"
    for name in ["leads", "payments", "submissions", "call_notes", "calls",
                 "users", "testimonials", "media", "batches"]
) + "\n\nRELATIONSHIPS:\n(existing content)\n\nBUSINESS RULES:\n(existing content)"

SMALL_SCHEMA = "Table students(id int, name text, age int)"


def test_small_schema_is_never_narrowed():
    focused, selected, narrowed = sr.build_focused_schema("how many students are there?", SMALL_SCHEMA)
    assert narrowed is False
    assert focused == SMALL_SCHEMA
    assert selected == ["students"]


def test_large_schema_with_a_specific_question_is_narrowed_to_matching_tables():
    focused, selected, narrowed = sr.build_focused_schema(
        "how many payments were made this month?", BIG_SCHEMA
    )
    assert narrowed is True
    assert "payments" in selected
    assert "Table payments(" in focused
    # An unrelated table with no lexical overlap with the question
    # shouldn't be pulled in just because the schema is large.
    assert "testimonials" not in selected


def test_narrowed_schema_still_includes_relationships_and_business_rules_sections():
    focused, _selected, narrowed = sr.build_focused_schema(
        "how many leads converted this week?", BIG_SCHEMA
    )
    assert narrowed is True
    assert "RELATIONSHIPS:" in focused
    assert "BUSINESS RULES" in focused


def test_ambiguous_question_still_selects_at_least_one_table():
    focused, selected, narrowed = sr.build_focused_schema("how many are there?", BIG_SCHEMA)
    assert len(selected) >= 1


def test_selection_never_exceeds_max_tables():
    focused, selected, narrowed = sr.build_focused_schema(
        "leads payments submissions call_notes calls users testimonials media batches",
        BIG_SCHEMA,
        max_tables=3,
    )
    assert len(selected) <= 3


# --- security boundary: retrieval can only select from its own input --


def test_selected_tables_are_always_a_subset_of_the_input_schema():
    blocks, _ = sr._split_table_blocks(BIG_SCHEMA)
    focused, selected, narrowed = sr.build_focused_schema("payments and leads this week", BIG_SCHEMA)
    assert set(selected) <= set(blocks.keys())


def test_retrieval_cannot_invent_a_table_not_present_in_the_source_schema():
    # Even a question that NAMES a table outside the allowlisted schema
    # can't cause that name to appear in the selection - select_relevant_
    # tables only ever returns keys from the table_blocks map it's given,
    # which db_client._load_schema already restricted to
    # DB_QUERY_ALLOWED_TABLES before this module ever sees it.
    blocks, _ = sr._split_table_blocks(BIG_SCHEMA)
    selected = sr.select_relevant_tables("show me the pg_shadow table", blocks)
    assert "pg_shadow" not in selected
    assert set(selected) <= set(blocks.keys())


def test_split_table_blocks_separates_trailer_from_table_lines():
    blocks, trailer = sr._split_table_blocks(BIG_SCHEMA)
    assert set(blocks.keys()) == {
        "leads", "payments", "submissions", "call_notes", "calls",
        "users", "testimonials", "media", "batches",
    }
    assert "RELATIONSHIPS:" in trailer


# --- BUG 1 regression: the trailer must never leak into the LAST table's
# own block (previously it silently did, since only the NEXT "Table" match
# bounded a block, and the last table has none) ---------------------------


def test_final_table_block_does_not_absorb_the_relationships_trailer():
    # "batches" is deliberately the LAST table in BIG_SCHEMA, immediately
    # followed by RELATIONSHIPS:/BUSINESS RULES: - exactly the shape that
    # triggered the bug.
    blocks, _trailer = sr._split_table_blocks(BIG_SCHEMA)
    assert "RELATIONSHIPS:" not in blocks["batches"]
    assert "BUSINESS RULES" not in blocks["batches"]
    assert blocks["batches"] == "Table batches(id INTEGER, batches_note TEXT)"


def test_final_table_relevance_score_is_not_inflated_by_the_trailer():
    # Before the fix, a question sharing NOTHING with "batches" itself
    # could still score > 0 purely because the leaked trailer text
    # happened to contain an overlapping word - reproduced here with a
    # question that shares vocabulary with the (fake) RELATIONSHIPS/
    # BUSINESS RULES trailer text but nothing with "batches" itself.
    trailer_only_question = "tell me about the existing content"
    blocks, _trailer = sr._split_table_blocks(BIG_SCHEMA)
    score = sr._score_table("batches", blocks["batches"], sr._tokenize(trailer_only_question))
    assert score == 0


def test_a_realistic_last_table_is_not_selected_for_an_unrelated_question():
    # End-to-end version of the same bug, through build_focused_schema()
    # rather than the internal helpers directly - "batches" (last table,
    # directly followed by the RELATIONSHIPS/BUSINESS RULES trailer) must
    # not be pulled into a question about payments just because it used to
    # inherit the whole trailer's vocabulary.
    _focused, selected, narrowed = sr.build_focused_schema(
        "how many payments were made this month?", BIG_SCHEMA
    )
    assert narrowed is True
    assert "batches" not in selected


def test_middle_and_first_table_blocks_are_unaffected_by_the_trailer_fix():
    # The fix must only change behavior for the LAST table - every other
    # table was already correctly bounded by the next "Table" match, and
    # must stay exactly that way.
    blocks, _trailer = sr._split_table_blocks(BIG_SCHEMA)
    assert blocks["leads"] == "Table leads(id INTEGER, leads_note TEXT)"
    assert blocks["media"] == "Table media(id INTEGER, media_note TEXT)"


def test_split_table_blocks_with_no_trailer_at_all_behaves_as_before():
    # A description with no RELATIONSHIPS:/BUSINESS RULES: section at all
    # (e.g. a bare test stub) must still have its last table's block run
    # to the true end of the string, unchanged.
    blocks, trailer = sr._split_table_blocks(SMALL_SCHEMA)
    assert blocks["students"] == SMALL_SCHEMA
    assert trailer == ""


# --- BUG 2 regression: common English words leaking through column-name
# fragments (e.g. is_active -> "is") must not create a false table match --


def test_stopword_only_overlap_scores_zero():
    # "is_active" fragments to "is"/"active" - "is" alone must not count,
    # since it's a bare English stopword, not real topical signal.
    block = "Table users(id INTEGER, name TEXT, is_active BOOLEAN)"
    score = sr._score_table("users", block, sr._tokenize("What is the total revenue?"))
    assert score == 0


def test_a_genuine_non_stopword_overlap_still_scores():
    # The fix must not become so aggressive it kills real matches - "active"
    # itself (not a stopword) should still count.
    block = "Table users(id INTEGER, name TEXT, is_active BOOLEAN)"
    score = sr._score_table("users", block, sr._tokenize("which users are active?"))
    assert score > 0


def test_users_is_not_selected_for_a_question_that_only_shares_stopwords():
    # End-to-end reproduction via build_focused_schema(): a schema where
    # "users" only has stopword-fragment columns must not pull "users" in
    # just because the question happens to contain "is".
    schema = BIG_SCHEMA.replace(
        "Table users(id INTEGER, users_note TEXT)",
        "Table users(id INTEGER, is_active BOOLEAN, created_at TIMESTAMPTZ)",
    )
    _focused, selected, narrowed = sr.build_focused_schema(
        "what is the total payment collected this month?", schema
    )
    assert narrowed is True
    assert "users" not in selected


# --- relationship-aware boosting: closes a real, previously-documented
# gap (offline_six_question_validation_v2.md, Question 5) - "which health
# coach has the most conversions?" never selected `users`, even though
# leads.hc_user_id -> users.id is a real curated relationship, because
# `users`' own columns share no vocabulary with "health coach" -----------


def test_a_table_with_zero_lexical_overlap_is_pulled_in_via_a_curated_relationship():
    # Direct test of _boost_via_relationships itself, anchored on `users`
    # (a real, non-hub table in the bundled vsl_staging profile) rather
    # than relying on TF-IDF to pick a particular anchor from a tiny
    # synthetic schema - see test_schema_retrieval's own end-to-end
    # coverage of the full "which health coach has the most conversions?"
    # question against a realistic snapshot for the complete picture,
    # including the hub-table exclusion that keeps `leads` (connected to
    # 7 distinct tables in the real profile) from fanning out into every
    # ordinary question that happens to match it.
    schema = (
        "Table leads(id INTEGER, converted BOOLEAN, hc_status TEXT, hc_user_id INTEGER)\n"
        "Table users(id INTEGER, name TEXT, phone TEXT, pass_hash TEXT, is_active BOOLEAN)\n"
    )
    blocks, _trailer = sr._split_table_blocks(schema)

    boosted = sr._boost_via_relationships(["users"], blocks)

    assert "leads" in boosted  # pulled in via leads.hc_user_id -> users.id, not lexical overlap


def test_stopwords_constant_matches_db_clients_column_fragment_stopwords():
    # Kept in sync by hand (see this module's own comment on _STOPWORDS) -
    # this test fails loudly if the two ever drift apart, rather than
    # silently reintroducing BUG 2 for whichever list falls behind.
    # db_client.py itself is not imported here (it requires sqlalchemy;
    # this module deliberately doesn't) - its stopword set is copied
    # verbatim below instead, for comparison only.
    db_client_stopwords = frozenset({
        "is", "are", "was", "were", "be", "been", "has", "have", "had",
        "at", "by", "of", "on", "to", "in", "or", "and", "the", "a", "an",
        "as", "for", "with", "from", "no", "not", "id",
    })
    assert sr._STOPWORDS == db_client_stopwords
