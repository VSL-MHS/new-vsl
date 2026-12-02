# Offline Six-Question Validation — Pramo AI Chatbot

**Type:** Code-path / offline trace only. No connection to the production database was made or attempted. No code was executed against live data.

**Method:** Each question was run through the *actual* `intent_router.classify_intent()` / `classify_database_question()` and `schema_retrieval.build_focused_schema()` functions (imported and executed directly, no mocking of their internal logic), against a schema text built from the **real** column list of all 11 tables in the deployed `DB_QUERY_ALLOWED_TABLES` (`leads, users, payments, submissions, slots, slot_days, unmatched_payments, testimonials, media, meta_ads, ad_scripts`), gathered by reading `admin-backend/db/schema.sql`, `migrate-hc-assign.mjs`, `migrate-setter.mjs`, `migrate-caller-engine.mjs`, and `admin-backend/scripts/meta-sync.js` this session. `business_rules.relevant_rules()` and `schema_relationships.relevant_relationships()` were likewise executed for real, not reasoned about by hand. SQL generation, SQL guard execution, and answer generation were **not** run (no Gemini calls were made) — those steps are analyzed from the actual prompt/guard source code.

**Headline finding:** this trace discovered two real, previously-untested bugs in `schema_retrieval.py` that directly undermine the just-added `leads.hc_user_id → users.id` relationship for exactly the kind of question it was built for. Details in each relevant section and in the closing summary. **No code was changed to fix them** — reported here per instructions, for a separate follow-up.

---

## Question 1: "How many leads came today?"

- **Expected intent:** `database_query` / `data` — confirmed by executing `classify_intent()` (matches "how many" tier-1 phrase).
- **Expected relevant tables:** Executed `schema_retrieval.build_focused_schema()` → selected `['ad_scripts', 'leads', 'testimonials']`. **`leads` is correctly selected** (scores 3, exact table-name match). `ad_scripts` and `testimonials` are noise — see "Remaining code issues" below (the `ad_scripts` selection is a direct symptom of Bug B).
- **Expected business rules:** All 11 rules in `business_rules.py` included (they're all scoped to `{"leads"}`, and `leads` was selected). Most relevant: `exclude_test_data`.
- **Expected relationships:** None needed or returned (single-table question).
- **Expected SQL shape:** `SELECT COUNT(*) FROM leads WHERE (registered_at AT TIME ZONE ...) = CURRENT_DATE AND COALESCE(batch_code,'')<>'TEST' AND COALESCE(source,'')<>'test'` — a single-day exact-match aggregate, per `SQL_PROMPT`'s explicit "today"/"yesterday" instruction and the `exclude_test_data` rule.
- **SQL safety checks:** Would pass `sql_guard.validate_and_limit` — single SELECT, `leads` is in the allowlist, no forbidden functions. **Risk:** `SQL_PROMPT` does not itself specify *which* timestamp column means "came" (`registered_at` is the only sensible choice and is documented nowhere as canonical for this phrasing — Gemini has to infer it from the column name alone, a reasonable but not-guaranteed-correct inference).
- **Truncation relevance:** Not applicable — a `COUNT(*)` with no `GROUP BY` always returns exactly one row.
- **Validation/anti-fabrication behavior:** `_is_single_day_question("today")` → **True**, so `_sql_has_exact_day_filter` structurally checks the generated SQL for an exact `= CURRENT_DATE` match; if Gemini instead writes `<= CURRENT_DATE` (a running total), `_UNVERIFIED_SINGLE_DAY_ANSWER` fires and the wrong number is never shown. This is a real, working safety net for this exact question shape.
- **Remaining risks:** None specific to this question beyond the general `ad_scripts`/noise-table selection bug (harmless here, since `leads` is still correctly present).
- **Status: PASS** (code path is correctly prepared; the noise-table selection is cosmetic for this particular question since `leads` is present).

---

## Question 2: "How many leads converted this month?"

- **Expected intent:** `database_query` / `data` — confirmed.
- **Expected relevant tables:** Executed → `['ad_scripts', 'leads', 'unmatched_payments']`. `leads` correctly present.
- **Expected business rules:** All 11 included; the load-bearing one is `converted` (`admin.js:1352`, single canonical, though duplicated harmlessly as `AF_CONVERTED` at `admin.js:7605` — not visible to Gemini either way, doesn't matter here) and `exclude_test_data`.
- **Expected relationships:** None needed (single-table).
- **Expected SQL shape:** `SELECT COUNT(*) FROM leads WHERE (converted IS TRUE OR (hc_status='done' AND hc_data->>'status'='paid')) AND (registered_at or a conversion-date column) >= DATE_TRUNC('month', CURRENT_DATE) AND COALESCE(batch_code,'')<>'TEST' AND COALESCE(source,'')<>'test'`.
- **SQL safety checks:** Would pass SQL Guard structurally, same as Q1.
- **Truncation relevance:** Not applicable (single aggregate, no `GROUP BY`).
- **Validation/anti-fabrication behavior:** `_is_single_day_question` → **False** ("this month" is not "today"/"yesterday" — correctly out of scope for that guard by design). `_all_values_zero_or_null` would catch a 0-result (e.g. if the wrong date column were used and matched nothing) — a real but generic safety net, not concept-specific.
- **Remaining risks:** **`SQL_PROMPT` doesn't say which date column represents "when a lead converted."** Per `jsonb_schema.py`, the closest field is `hc_data->>'payment_date'` — documented in code as *"THE conversion date for revenue/conversion-by-date questions"* — but `business_rules.py` has **no rule pointing at this**; it's only in the JSONB-key description text, easy for the model to miss versus grabbing `registered_at` instead (which would silently answer "how many *leads* registered this month who eventually converted," not "how many conversions happened this month" — a real logical-correctness gap, not a safety one).
- **Status: REVIEW** (code path is prepared, but the date-column ambiguity for "converted this month" is a genuine, undocumented risk of a logically-wrong-but-syntactically-valid query — exactly the failure mode the earlier diagnostic report flagged as root cause #1 territory).

---

## Question 3: "What is the total payment collected this month?"

- **Expected intent:** `database_query` / `data` — confirmed.
- **Expected relevant tables:** Executed → `['ad_scripts', 'leads', 'payments', 'submissions', 'unmatched_payments', 'users']`. **Important finding:** `users` was selected here, but **only because of a scoring bug**, not genuine relevance — see "Remaining code issues."
- **Expected business rules:** All 11 included. **None of them define "total payment collected."**
- **Expected relationships:** `leads.assigned_user_id → users.id`, `leads.hc_user_id → users.id`, `payments.phone → leads.phone`, `submissions.phone → leads.phone` — all present in this run (the `users`-side ones are only there because `users` was accidentally selected — see below).
- **Expected SQL shape:** Genuinely unclear which of three real, conflicting `admin-backend` definitions applies:
  - `SUM(amount)` over `payments` (real transactions, but `admin-backend/src/lib/google-sheets.js:196-199` explicitly notes this double-counts repeat payers);
  - `conversions × ₹29,000` synthetic estimate (`admin.js:3905`, `:4470`) — not a real sum at all;
  - `hc_data->>'paid_amount'` per lead — free text, never aggregated anywhere in `admin-backend`.
- **SQL safety checks:** Whatever Gemini generates would likely pass SQL Guard structurally (a `SUM()` over `payments` or `leads` is a normal single SELECT). The safety layer cannot detect that the *chosen definition* may not match the business's actual intent — that's outside its scope by design (SQL safety ≠ SQL correctness).
- **Truncation relevance:** Not applicable (single aggregate).
- **Validation/anti-fabrication behavior:** `_all_values_zero_or_null` would catch a literal 0/null result, but would **not** catch a plausible-looking but definitionally-wrong number (e.g. the double-counted `payments`-table sum, or the synthetic estimate) — this is a real gap, expected, and out of scope for a statistical guard.
- **Remaining risks:** **`BUSINESS DEFINITION AMBIGUOUS`** — per your explicit instruction, this concept must not be resolved by picking one of the three conflicting `admin-backend` definitions. No rule for it exists in `business_rules.py`, correctly (adding one would mean inventing which is "true").
- **Status: BLOCKED** — not because the code path is broken, but because there is no canonical business definition to encode; any generated SQL here answers *a* revenue question, not necessarily *the* one the business means, and no amount of safe SQL generation resolves that.

---

## Question 4: "Show me conversion by source."

- **Expected intent:** `database_query` / `data` — confirmed.
- **Expected relevant tables:** Executed → `['ad_scripts', 'leads', 'slots']`. `leads` correctly present; `slots` is weak/incidental (shares no obvious strong signal with "conversion by source" beyond generic overlap); `ad_scripts` is the same noise-selection bug as Q1.
- **Expected business rules:** All 11 included; `converted` and `exclude_test_data` are the load-bearing ones. **No rule documents "source" grouping** (see below).
- **Expected relationships:** `slots.lead_phone → leads.phone` returned, but not actually needed for this question (another symptom of imprecise table selection, not a correctness risk here since it's simply unused, not wrong).
- **Expected SQL shape:** `SELECT source, COUNT(*) FILTER (WHERE converted...) FROM leads WHERE COALESCE(batch_code,'')<>'TEST' AND COALESCE(source,'')<>'test' GROUP BY source`.
- **SQL safety checks:** Would pass SQL Guard (SELECT + GROUP BY + aggregate is fine).
- **Truncation relevance:** **Applicable in principle** — this is a `GROUP BY` breakdown, so `sql_guard`'s `probe_extra_row` mechanism is exercised. In practice `leads.source` is documented (per `schema.sql:139-140`'s own comment, not currently in `business_rules.py`) as effectively binary (`'meta'` vs. null/other), so real truncation is unlikely — but the mechanism is correctly wired regardless of how many distinct values actually exist.
- **Validation/anti-fabrication behavior:** `_all_values_zero_or_null` applies per-row-set; a genuinely empty breakdown would be caught. No guard validates that the *grouping column itself* (`source` vs `source_detail` vs `utm_source`) matches what "source" means to the business.
- **Remaining risks:** `schema.sql`'s comment (`source TEXT; -- 'meta' (came from a Meta/FB ad) | null/other = WhatsApp/organic`) is the one place this is documented, and it is **not** carried into `business_rules.py` or `jsonb_schema.py` — it's a plain SQL comment, invisible to runtime schema introspection. Live distinct-value annotation (a separate, already-working mechanism) would likely surface the real stored values (`'meta'`, null, etc.) if cardinality is ≤12 — **this can only be confirmed with live DB access**, not offline.
- **Status: REVIEW** (code path correctly generates a safe, well-formed breakdown query; whether it groups by the column the business actually means by "source" is undocumented and unconfirmed without live data).

---

## Question 5: "Which health coach has the most conversions?"

This is the most important result of this validation pass.

- **Expected intent:** `database_query` / `data` — confirmed.
- **Expected relevant tables:** Executed → `['ad_scripts', 'leads', 'unmatched_payments']`. **`users` was NOT selected.**
- **Whether `leads.hc_user_id → users.id` is correctly surfaced (your explicit question #5):** **No.** Executed `schema_relationships.relevant_relationships(selected_tables)` → returned `[]` (empty) for this exact question, because `users` wasn't among the selected tables. The relationship I added last turn is present and correct in `CURATED_RELATIONSHIPS`, and *would* render correctly if `users` were selected (confirmed separately — see Q3, where it does appear) — **but the retrieval layer fails to select `users` for this specific question.**
- **Root cause, confirmed by direct execution, not inference:**
  1. **Stopword pollution** (confirmed for Q3, applies identically here in reverse — absence of the collision): `schema_retrieval._score_table()` tokenizes each table's own column list and checks raw overlap with the question — but does **not** filter common English stopwords the way `db_client.py`'s own `_COLUMN_FRAGMENT_STOPWORDS` set does elsewhere in this same codebase specifically to prevent this. `users`' real columns (`id, name, phone, pass_salt, pass_hash, created_at, is_active, auto_paused_at, auto_pause_reason, last_active_at`) share **no genuine word** with "which health coach has the most conversions" — nothing in `users`' own schema says "coach" or "health." The *only* place that connection exists is in the curated `Relationship.note` text I wrote (`"the health coach currently assigned..."`) — which is never consulted during table *selection*, only after tables are already chosen.
  2. This means: **for any question that identifies a person only by their functional role ("health coach", "telecaller", "setter") rather than a `users`-table column name, `users` will not be selected**, and any relationship pointing at it (both the new `hc_user_id` one and the pre-existing `assigned_user_id` one) will be silently dropped from the prompt.
- **Expected SQL shape (what SHOULD be generated, if `users` were present):** `SELECT u.name, COUNT(*) FROM leads l JOIN users u ON u.id = l.hc_user_id WHERE (l.converted IS TRUE OR (l.hc_status='done' AND l.hc_data->>'status'='paid')) AND COALESCE(l.batch_code,'')<>'TEST' AND COALESCE(l.source,'')<>'test' GROUP BY u.name ORDER BY COUNT(*) DESC`.
- **What will actually likely happen:** with only `leads` (and noise tables) in context, Gemini either (a) invents a join to `users` anyway from general knowledge of the schema shape and gets lucky, (b) answers using only `leads.hc_user_id` as a raw ID with no name, producing a numeric ID instead of a coach's name, or (c) returns `NO_QUERY` since it can't identify "health coach" as answerable from what it was shown.
- **SQL safety checks:** Whatever gets generated would still pass SQL Guard (the guard validates safety of whatever SQL exists, not whether the "right" tables were considered) — this is a correctness gap, not a security one.
- **Truncation relevance:** Would apply in principle to the coach-leaderboard breakdown, but per the PRD (8 health coaches), realistic row counts are far below `DB_QUERY_ROW_LIMIT` (100) — not a practical risk even if the query were generated correctly.
- **Validation/anti-fabrication behavior:** None of the existing guards catch "the wrong/missing join produced a technically-valid but semantically-hollow answer" — this class of failure is entirely outside what `_all_values_zero_or_null`/`_sql_has_exact_day_filter` check.
- **Remaining risks:** This is the clearest, most concrete finding of this validation. The fix from two turns ago (adding the curated relationship) was correct and necessary but **not sufficient** — it's currently undermined by a retrieval-layer bug that exists independently of it.
- **Status: BLOCKED** — the relationship data is correct, but the code path as currently wired does not reliably deliver it to the SQL-generation prompt for this question's actual phrasing.

---

## Question 6: "How many leads are there in each status?"

- **Expected intent:** `database_query` / `data` — confirmed.
- **Expected relevant tables:** Executed → `['ad_scripts', 'leads', 'slots']`. `leads` correctly present.
- **Expected business rules:** All 11 included. **None define a single "status."**
- **Expected relationships:** `slots.lead_phone → leads.phone` returned but not needed (same imprecision as Q4, not a correctness problem here).
- **Expected SQL shape:** Genuinely unclear — "status" isn't one column. Real candidates in `leads` alone: `hc_status`, `payment_status`, `slot_status`, plus the derived/never-materialized labels found in `admin-backend` (`admin.js:6039-6044`, `:6243-6247`, `:7618-7636` — three separate CASE expressions with three different value sets, none of them a stored column, none of them mirrored into `business_rules.py`).
- **SQL safety checks:** Whatever single real column Gemini picks (most likely `hc_status` or `payment_status`, since those are literal column names it can see) would pass SQL Guard as a normal `GROUP BY`.
- **Truncation relevance:** Applicable (a `GROUP BY status` breakdown) — mechanism correctly wired regardless of which column is chosen; realistic cardinality for any of the 3 candidate status columns is well under 100, so truncation is unlikely in practice but the safety net is present either way.
- **Validation/anti-fabrication behavior:** `_all_values_zero_or_null` and the zero-rows guard both apply generically; neither validates that the chosen status column matches what the business means by "status."
- **Remaining risks:** **`BUSINESS DEFINITION AMBIGUOUS`** — per your explicit instruction. Three real, non-reconciled "lead status" CASE expressions exist in `admin-backend` and none is encoded as a `business_rules.py` rule. Gemini will pick *some* real column and produce a syntactically valid, plausible-looking breakdown that may not match any of the three intended definitions, or may match one accidentally without disclosing which.
- **Status: BLOCKED** — same reasoning as Q3: this isn't a broken code path, it's an undecided business definition that no safe amount of SQL generation can resolve on its own.

---

## Overall offline validation summary

| # | Question | Status |
|---|---|---|
| 1 | Leads today | **PASS** |
| 2 | Converted this month | **REVIEW** (date-column ambiguity for "conversion date") |
| 3 | Total payment collected | **BLOCKED** (business definition ambiguous; `users` selection here was accidental, not reliable) |
| 4 | Conversion by source | **REVIEW** (source-grouping semantics undocumented, needs live confirmation) |
| 5 | Health coach leaderboard | **BLOCKED** (retrieval-layer bug prevents the correct, already-curated relationship from reaching the prompt) |
| 6 | Leads by status | **BLOCKED** (business definition ambiguous — 3 conflicting definitions in source) |

**"PASS" here means the code path is correctly prepared — it does not mean the production answer would be correct**, exactly as scoped. Only question 1 fully passes that bar; the other five each surface a real, specific, evidence-backed gap rather than a hypothetical one.

## Remaining code issues (found this session, not yet fixed)

1. **Bug A — `_split_table_blocks()` doesn't bound the last table's block.** Confirmed by direct execution: with `ad_scripts` sorting last, its "block" absorbed the entire 5,381-character `RELATIONSHIPS`/`BUSINESS RULES` trailer verbatim, inflating its relevance score for every question tested (it appeared in all 6 results, including totally unrelated ones) and duplicating that text in the final focused prompt (once leaked inside `ad_scripts`' malformed block, once again correctly appended by `build_focused_schema` itself). This is a genuine defect in `services/schema_retrieval.py`, not a hypothesis — none of the existing `test_schema_retrieval.py` tests caught it because the test fixture's assertions (`"RELATIONSHIPS:" in focused`) pass regardless of whether the leak also occurred.
2. **Bug B — `_score_table()` doesn't filter common English stopwords from column-name tokens.** Confirmed by direct execution: `users` was selected for Q3 purely because `is_active` splits to include the token `"is"`, which also appears in "What **is** the total...". `db_client.py` already solved this exact problem elsewhere with its own `_COLUMN_FRAGMENT_STOPWORDS` set — `schema_retrieval.py` was built independently and doesn't reuse it.
3. Neither bug was introduced today — both existed since `schema_retrieval.py` was written 2 turns ago, and were **not caught by its own unit tests**, which used small, hand-picked fixtures that happened not to trigger either failure mode.

## Which issues require live DB testing

- Whether `leads.source`'s real cardinality is low enough (≤12) to get the existing distinct-value annotation, and what its actual stored values are (Q4).
- Whether the `hc_user_id`/`assigned_user_id` FKs are actually enforced as declared constraints in production (expected, per the migration's `REFERENCES users(id)`, but not directly observable offline).
- Real row counts / actual truncation behavior for any of the 6 questions.
- End-to-end confirmation that Gemini, given the corrected schema (once Bugs A/B are fixed), actually produces the expected SQL shapes described above — this trace determines what the pipeline is *designed* to produce, not what Gemini will *actually* write.

## Which issues require a human business decision

- **Total payment/revenue collected** (Q3) — which of the three real, conflicting definitions is authoritative, or whether they should be exposed as separately-named concepts.
- **Lead status** (Q6) — which of the three CASE expressions (or a new one) is the canonical single-label definition, if one is wanted at all.
- **"Conversion date" for month/period questions** (Q2) — whether `hc_data->>'payment_date'` (documented as the conversion date) should be formalized as a business rule, since it's currently only mentioned in JSONB key documentation, not as an actionable rule.

## Whether any code change should be made before the live DB test

**Yes, recommended before the next live test, but not made in this session per your instruction to report separately first:**

1. Fix Bug A (bound the last table's block correctly in `_split_table_blocks`) — small, mechanical, high-confidence fix.
2. Fix Bug B (reuse or mirror `_COLUMN_FRAGMENT_STOPWORDS` in `schema_retrieval._score_table`) — small, mechanical, high-confidence fix.
3. Add relationship-aware boosting to table selection so a table is pulled in when a *relationship it participates in* is textually relevant, not only when the table's own columns are — this is the structural fix that would make Q5 reliably work, and is a slightly larger, more deliberate design change than 1–2, better scoped as its own follow-up rather than bundled in.

Both (1) and (2) are narrowly-scoped bug fixes with no ambiguity about correct behavior; (3) is a real design decision worth its own explicit go-ahead given it changes retrieval behavior more broadly. None of the three were implemented in this session.
