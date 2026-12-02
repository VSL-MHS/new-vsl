# Offline Six-Question Validation — v2 (post schema_retrieval bug fixes)

**Type:** Code-path / offline trace only. No connection to the production database was made or attempted. No code was changed during this validation.

**Method:** Identical to v1 — each question run through the actual `intent_router.classify_intent()`/`classify_database_question()` and the now-**fixed** `schema_retrieval.build_focused_schema()` (executed directly, not reasoned about by hand), against the same schema text built from the real 11-table `DB_QUERY_ALLOWED_TABLES` column list gathered from `admin-backend/db/schema.sql` and its migration scripts. Same mock schema as v1, byte-for-byte, so this is a true before/after comparison — only the code under test changed.

---

## Question 1: "How many leads came today?"

- **Intent selected:** `database_query` / `data` (unchanged from v1).
- **Tables selected:** `['leads', 'testimonials']`. **`ad_scripts` is gone** (was present in v1 purely due to the trailer-leak bug). `testimonials` is minor residual noise, unrelated to either fixed bug (weak incidental lexical overlap) — harmless, doesn't affect correctness since `leads` is present.
- **Business rules selected:** All 11 (unchanged — `business_rules.py` has no per-rule granularity yet, only per-table).
- **Relationships selected:** None (single-table question, same as v1).
- **Q5 relationship check:** N/A for this question.
- **Expected SQL structure:** Unchanged from v1 — `SELECT COUNT(*) FROM leads WHERE (registered_at ...) = CURRENT_DATE AND COALESCE(batch_code,'')<>'TEST' AND COALESCE(source,'')<>'test'`.
- **SQL guard behavior:** Unchanged — would accept (single SELECT, allowed table, no forbidden functions).
- **Anti-fabrication validation:** Unchanged — `_is_single_day_question("today")` → True, exact-`CURRENT_DATE` filter is structurally checked.
- **Truncation relevance:** Not applicable (single aggregate).
- **Remaining risks:** None new. Same as v1 (no rule documents which timestamp column means "came").
- **Status: PASS** (unchanged from v1 — now with a cleaner, noise-reduced context).

---

## Question 2: "How many leads converted this month?"

- **Intent selected:** `database_query` / `data`.
- **Tables selected:** `['leads', 'unmatched_payments']`. `ad_scripts` gone.
- **Business rules selected:** All 11; load-bearing: `converted`, `exclude_test_data` (unchanged).
- **Relationships selected:** None.
- **Q5 relationship check:** N/A.
- **Expected SQL structure:** Unchanged from v1.
- **SQL guard behavior:** Unchanged — would accept.
- **Anti-fabrication validation:** Unchanged — `_is_single_day_question` → False (correct, "this month" isn't a single-day question); `_all_values_zero_or_null` remains the only generic safety net.
- **Truncation relevance:** Not applicable.
- **Remaining risks:** **Unchanged from v1** — no rule documents that `hc_data->>'payment_date'` is the intended "conversion date" column; this gap is unrelated to either fixed bug.
- **Status: REVIEW** (unchanged from v1).

---

## Question 3: "What is the total payment collected this month?"

- **Intent selected:** `database_query` / `data`.
- **Tables selected:** `['leads', 'payments', 'submissions', 'unmatched_payments']`. **`ad_scripts` and `users` are both gone.**
- **`users`'s v1 inclusion was itself the stopword-pollution bug**, not genuine relevance — confirmed directly: `users`' score for this exact question is now **0** (was >0 in v1 solely from `is_active` colliding with "what **is** the..."). Its absence now is the *correct* behavior, not a regression.
- **Business rules selected:** All 11; none define "total payment collected" (unchanged — correctly, no rule was invented).
- **Relationships selected:** `payments.phone → leads.phone`, `submissions.phone → leads.phone`. The two `users`-side relationships from v1 (`assigned_user_id`, `hc_user_id`) are correctly gone along with `users` itself — they were never genuinely relevant to this question.
- **Q5 relationship check:** N/A (different question).
- **Expected SQL structure:** Unchanged from v1 — still genuinely unclear which of the 3 conflicting definitions applies.
- **SQL guard behavior:** Would accept whatever aggregate SQL is generated — unchanged, out of scope for the safety layer.
- **Anti-fabrication validation:** `_all_values_zero_or_null` still the only generic net; still cannot detect "plausible but wrong definition."
- **Truncation relevance:** Not applicable (single aggregate).
- **Remaining risks: `BUSINESS DEFINITION AMBIGUOUS`** — per your standing instruction, unchanged. Three conflicting `admin-backend` definitions (summed real `payments`, synthetic `conversions × ₹29,000`, unaggregated `hc_data->>'paid_amount'`) still exist; none is chosen here.
- **Status: BLOCKED** (unchanged from v1 — for the same business-definition reason; the table/relationship context is now *more accurate*, not less, but that was never what was blocking this question).

---

## Question 4: "Show me conversion by source."

- **Intent selected:** `database_query` / `data`.
- **Tables selected:** `['leads']` only. **`ad_scripts` and `slots` are both gone** — v1's `slots.lead_phone → leads.phone` relationship (unneeded for this question) no longer appears either. This is a real precision improvement: the context is now exactly the one table this question needs.
- **Business rules selected:** All 11; load-bearing: `converted`, `exclude_test_data`.
- **Relationships selected:** None (correctly — none needed for a single-table breakdown).
- **Q5 relationship check:** N/A.
- **Expected SQL structure:** Unchanged from v1 — `SELECT source, COUNT(*) FILTER (WHERE converted...) FROM leads WHERE ... GROUP BY source`.
- **SQL guard behavior:** Would accept (SELECT + GROUP BY + aggregate).
- **Anti-fabrication validation:** Generic zero-rows/all-zero guards apply; nothing validates which raw column (`source` vs `source_detail` vs `utm_source`) matches "source" as the business means it.
- **Truncation relevance:** Applicable in principle (GROUP BY breakdown); real cardinality unconfirmed without live access.
- **Remaining risks: unchanged from v1** — `schema.sql`'s own comment documenting `source`'s meaning (`'meta'` vs null/other = organic) is not carried into `business_rules.py`; this gap is unrelated to either fixed bug and needs a live-DB check of real distinct values to confirm.
- **Status: REVIEW** (unchanged from v1 — code path is now cleaner and more precise, but the underlying column-semantics gap is untouched by this fix).

---

## Question 5: "Which health coach has the most conversions?"

This is the question the two bug fixes were most directly motivated by. Result: **the bugs are confirmed fixed, but the question is still blocked — for a different, now much more precisely understood reason.**

- **Intent selected:** `database_query` / `data`.
- **Tables selected:** `['leads']` only. **`users` is still not selected — confirmed NOT due to either fixed bug.**
- **Direct verification:** Executed `schema_retrieval._score_table("users", ..., question_tokens)` for this exact question: **score = 0**, genuinely, not "outscored by noise." `users`' real columns (`id, name, phone, pass_salt, pass_hash, created_at, is_active, auto_paused_at, auto_pause_reason, last_active_at`) share zero real vocabulary with "which health coach has the most conversions" — nothing in `users`' own schema says "coach" or "health." This is exactly the "Issue A" limitation identified (but kept separate from Bugs A/B) in the v1 report: keyword-only retrieval has no way to know a table is relevant *only* because of a relationship pointing at it, when the table's own columns carry none of the question's vocabulary.
- **Whether `leads.hc_user_id → users.id` is surfaced (your explicit question):** **No — confirmed directly, not merely inferred.** `schema_relationships.relevant_relationships({'leads'})` (the actual selected-table set) returns `[]`, because the relationship requires *both* `leads` and `users` to be present, and `users` isn't selected. The relationship is correctly present and correctly labeled in `schema_relationships.py` (confirmed separately, unchanged from the earlier fix) — it simply never reaches the focused prompt for this question's phrasing.
- **Business rules selected:** All 11; `converted`/`exclude_test_data` relevant, but neither helps identify a coach's name without the `users` join.
- **Relationships selected:** None.
- **Expected SQL structure (what SHOULD be generated):** Unchanged from v1 — `SELECT u.name, COUNT(*) FROM leads l JOIN users u ON u.id = l.hc_user_id WHERE (l.converted IS TRUE OR (l.hc_status='done' AND l.hc_data->>'status'='paid')) AND COALESCE(l.batch_code,'')<>'TEST' AND COALESCE(l.source,'')<>'test' GROUP BY u.name ORDER BY COUNT(*) DESC`.
- **SQL guard behavior:** Whatever gets generated with only `leads` in context would still pass SQL Guard if syntactically safe — the guard cannot detect a missing-but-needed table.
- **Anti-fabrication validation:** No existing guard catches "answered using a numeric ID instead of a name because the join table wasn't in context" — this failure class remains entirely uncovered, unchanged from v1.
- **Truncation relevance:** Would apply in principle to a coach leaderboard; realistic row counts (8 coaches per the PRD) make it a non-issue in practice.
- **Remaining risks:** The relationship data is correct and the retrieval bugs that could have *additionally* hidden it are now fixed — but the retrieval layer's fundamental design (score tables only by their own column vocabulary) still cannot resolve a question that identifies its subject only by a functional role name. This is precisely the "fix #3 — relationship-aware boosting" recommendation from the v1 report, which was explicitly not implemented in the bug-fix turn (out of scope, flagged as needing its own separate decision).
- **Status: BLOCKED** — same overall verdict as v1, but the reason is now narrower and fully evidence-confirmed rather than partly attributed to the two now-fixed bugs.

---

## Question 6: "How many leads are there in each status?"

- **Intent selected:** `database_query` / `data`.
- **Tables selected:** `['leads', 'slots']`. `ad_scripts` gone.
- **Business rules selected:** All 11; none define a single "status" (unchanged, correctly no rule was invented).
- **Relationships selected:** `slots.lead_phone → leads.phone` — present but not actually needed for this question (same minor imprecision as v1, harmless, unrelated to either fixed bug).
- **Q5 relationship check:** N/A.
- **Expected SQL structure:** Unchanged from v1 — genuinely unclear which of `hc_status`/`payment_status`/`slot_status`, or a derived CASE label, "status" refers to.
- **SQL guard behavior:** Would accept whichever single real column Gemini picks as a normal GROUP BY.
- **Anti-fabrication validation:** Generic guards only; nothing validates the chosen status column against business intent.
- **Truncation relevance:** Applicable (GROUP BY breakdown); realistic cardinality low, unlikely in practice.
- **Remaining risks: `BUSINESS DEFINITION AMBIGUOUS`** — per your standing instruction, unchanged. Three conflicting CASE expressions in `admin-backend` (`admin.js:6039-6044`, `:6243-6247`, `:7618-7636`) remain undocumented in `business_rules.py`; none is chosen here.
- **Status: BLOCKED** (unchanged from v1 — business-definition reason, unrelated to either fixed bug).

---

## Comparison against v1

| # | Question | v1 | v2 | Changed? |
|---|---|---|---|---|
| 1 | Leads today | PASS | **PASS** | No — cleaner context (`ad_scripts` noise removed) |
| 2 | Converted this month | REVIEW | **REVIEW** | No — same undocumented date-column gap |
| 3 | Total payment collected | BLOCKED | **BLOCKED** | No — same business-definition ambiguity; `users`'s v1 presence is now confirmed to have been the stopword bug, correctly absent now |
| 4 | Conversion by source | REVIEW | **REVIEW** | No — same undocumented column-semantics gap; context is now maximally precise (`leads` only) |
| 5 | Health coach leaderboard | BLOCKED | **BLOCKED** | No — but root cause is now fully isolated: not the two fixed bugs, but the retrieval design's lack of relationship-aware table boosting |
| 6 | Leads by status | BLOCKED | **BLOCKED** | No — same business-definition ambiguity |

**Both targeted bugs are confirmed fixed by direct execution:**
- **Trailer-leak:** `ad_scripts` (the table that absorbed the ~5,300-character `RELATIONSHIPS`/`BUSINESS RULES` trailer in v1) no longer appears in *any* of the 6 results — it appeared in *all 6* in v1.
- **Stopword pollution:** `users`' relevance score for Q3 ("What **is** the total...") is now genuinely 0, confirmed directly, versus the false positive in v1 caused by `is_active` colliding with "is".

---

## 1. New PASS / REVIEW / BLOCKED counts

**Unchanged in aggregate: 1 PASS / 2 REVIEW / 3 BLOCKED** — identical to v1. The two bugs fixed real defects and measurably improved context precision on every single question (less irrelevant table/relationship noise, no duplicated trailer text), but neither bug was the root cause of any of the 5 non-PASS verdicts — those were always business-definition gaps (Q3, Q6), undocumented column semantics (Q2, Q4), or a retrieval-design limitation distinct from these two bugs (Q5).

## 2. What improved from v1

- No more irrelevant tables (`ad_scripts`, and in Q4's case `slots`) polluting the focused context on any question.
- No more duplicated `RELATIONSHIPS`/`BUSINESS RULES` text wasting prompt tokens.
- `users` is no longer falsely included on Q3 via a stopword collision — the context Gemini would actually see is now accurate to what's genuinely relevant, not accidentally padded.
- Q5's failure mode is now fully and precisely diagnosed rather than partly attributed to a confirmed-fixed bug — this is a real, valuable clarification even though the question's status didn't change.

## 3. Remaining code bugs

None newly discovered in this pass. The one previously-identified, not-yet-implemented design gap remains: **schema_retrieval.py has no mechanism to pull in a table solely because it participates in a relationship relevant to the question** — it only scores a table by its own column vocabulary. This is what keeps Q5 blocked and was explicitly scoped out of this bug-fix turn (flagged in the v1 report as recommended fix #3, needing its own separate go-ahead).

## 4. Remaining business decisions

Unchanged from v1:
- **Total payment/revenue collected** (Q3) — which of the three conflicting `admin-backend` definitions is authoritative, or whether to expose them as separately-named concepts.
- **Lead status** (Q6) — which of the three CASE expressions (or a new one) is canonical, if any single label is wanted.
- **"Conversion date"** (Q2) — whether `hc_data->>'payment_date'` should be formalized as a business rule (currently only documented as a JSONB key description, not an actionable rule).

## 5. What must wait for live DB access

Unchanged from v1:
- Real cardinality/stored values of `leads.source` (Q4) — needed to confirm the distinct-value annotation actually captures it usefully.
- Confirmation that `hc_user_id`/`assigned_user_id` are enforced as live FK constraints (expected, per the migration's `REFERENCES users(id)`, not directly observable offline).
- Actual row counts / real truncation behavior for any of the 6 questions.
- End-to-end confirmation that Gemini, given the now-cleaner schema context, actually produces the SQL shapes described above — this trace determines what the pipeline is *designed* to produce, not what Gemini will *actually* write.

## 6. Whether another code change is actually justified before live testing

**Not required to proceed to live testing of Q1–Q4 and Q6** — their code paths are as good as they can offline-verifiably be; the remaining gaps there are business decisions or require live data, not more code.

**For Q5 specifically, a code change would help but is not strictly required before a first live test.** A first live run could still be informative even with `users` absent from context (it would likely show Gemini either failing gracefully with `NO_QUERY`, answering with a raw numeric ID instead of a name, or occasionally guessing the join correctly from general schema-shape reasoning) — that live result would itself be useful evidence for deciding whether the relationship-aware retrieval boost (fix #3) is worth implementing next, rather than implementing it speculatively without confirming the failure mode live first. Recommend: proceed to live testing as-is, treat Q5's live result as the deciding evidence for whether fix #3 is justified.
