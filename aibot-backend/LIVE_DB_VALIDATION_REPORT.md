# Live DB Validation Report — Pramo AI Chatbot

**Type: LIVE, read-only test against the real `/chat` pipeline.** Every SQL statement, timing, and answer below is copied directly from actual server logs and actual HTTP responses — nothing here is simulated, mocked, or predicted.

**Target database: STAGING (`vsl_staging`), not production.** Connected via SSH tunnel (`localhost:5433` → `15.252.10.156:5432`) using the `sanjay` staging credentials provided this session. Production (`13.202.225.50`) remains unreachable from this environment and was not touched. This distinction matters for every number below — they reflect staging data, not live production traffic.

No `INSERT`/`UPDATE`/`DELETE`/`ALTER`/`DROP`/`CREATE`/`TRUNCATE`/`GRANT`/`REVOKE` was run. No code was modified during the test. No `.env`, credentials, or firewall/security-group settings were touched during the test itself (the `.env` DB target and an unrelated `PGHOST` typo were fixed in the *setup* step before this test began, at your explicit request, not during it).

---

## 1. DB connectivity result

Checked in order, per your instructions, before proceeding:

| Check | Result |
|---|---|
| `GET /health` | `{"status":"healthy","components":{"database":"ok","gemini":"configured"}}` |
| Database reachable | **Yes** |
| Gemini configured | **Yes** |
| FastAPI service running | **Yes** — `uvicorn`, PID 13324, `127.0.0.1:8899` |
| Schema loaded | **9 tables** (not 11 — see note below) |

**Note on table count:** `DB_QUERY_ALLOWED_TABLES` in `.env` lists 11 tables, but only 9 were actually introspected from staging: `leads, users, payments, submissions, slots, slot_days, unmatched_payments, testimonials, media`. **`meta_ads` and `ad_scripts` do not exist on this staging database** (confirmed via the live `DATABASE TERMS` vocabulary logged on every request, which lists only these 9 table names/singulars). This is expected — those two tables are populated by a separate Meta-sync script (`admin-backend/scripts/meta-sync.js`) that likely hasn't been run against staging.

Proceeded to the six questions since connectivity was confirmed healthy.

---

## 2–5. Per-question results, generated SQL, actual DB results, final answers

### Q1: "How many leads came today?"

- **HTTP status:** 200
- **Intent:** `database_query` → `data`
- **Tables selected by schema retrieval:** `['leads', 'testimonials', 'users']`
- **Business rules included:** all 11 (table-level filter includes `leads`)
- **Relationships included:** none rendered (not needed for this query)
- **Generated SQL:**
  ```sql
  SELECT COUNT(*) FROM leads WHERE COALESCE(batch_code, '') <> 'TEST' AND COALESCE(source, '') <> 'test' AND registered_at::date = CURRENT_DATE
  ```
- **SQL guard result:** accepted; re-rendered with `CAST(... AS DATE)` and `LIMIT 101` (the `probe_extra_row` truncation-detection limit, confirming that mechanism is live and firing correctly)
- **Actual DB result:** 1 row
- **Final AI answer:** *"There were 61 leads that came in today."*
- **Total execution time:** 10,852 ms
- **Breakdown:** schema_ms=2, sql_gen_ms=8,590, db_query_ms=185, answer_gen_ms=2,022
- **Truncation:** No (1 row, well under the 101 probe limit)
- **TEST exclusion applied:** **Yes**
- **Timeout/error:** None

---

### Q2: "How many leads converted this month?"

- **HTTP status:** 200
- **Intent:** `database_query` → `data`
- **Tables selected:** `['leads', 'unmatched_payments', 'users']`
- **Business rules included:** all 11
- **Relationships included:** none rendered
- **Generated SQL:**
  ```sql
  SELECT COUNT(*)
  FROM leads
  WHERE (converted IS TRUE OR (hc_status = 'done' AND hc_data->>'status' = 'paid'))
    AND COALESCE(batch_code, '') <> 'TEST'
    AND COALESCE(source, '') <> 'test'
    AND DATE_TRUNC('month', NULLIF(hc_data->>'payment_date', '')::date) = DATE_TRUNC('month', CURRENT_DATE)
  ```
- **SQL guard result:** accepted; `LIMIT 101` applied
- **Actual DB result:** 1 row
- **Final AI answer:** *"150 leads converted this month."*
- **Total execution time:** 25,752 ms
- **Breakdown:** schema_ms=1, sql_gen_ms=23,388, db_query_ms=187, answer_gen_ms=2,156
- **Truncation:** No
- **TEST exclusion applied:** **Yes**
- **Notable positive result:** Gemini used the **canonical `converted` business rule exactly as documented** (`converted IS TRUE OR (hc_status='done' AND hc_data->>'status'='paid')`), and — directly resolving the ambiguity flagged in the earlier offline report — filtered by `hc_data->>'payment_date'`, exactly the field `jsonb_schema.py` documents as *"THE conversion date... there is no separate 'converted at' column."* This is a real, live confirmation that the JSONB documentation fix is working as intended.
- **Timeout/error:** None

---

### Q3: "What is the total payment collected this month?"

- **HTTP status:** 200
- **Intent:** `database_query` → `data`
- **Tables selected:** `['leads', 'payments', 'submissions', 'unmatched_payments']`
- **Business rules included:** all 11 (none define "total payment collected" — correctly, none was invented)
- **Relationships included:** none rendered
- **Generated SQL:**
  ```sql
  SELECT SUM(amount) FROM payments
  WHERE created_at >= DATE_TRUNC('month', CURRENT_DATE)
    AND created_at < DATE_TRUNC('month', CURRENT_DATE) + INTERVAL '1 month'
  ```
- **SQL guard result:** accepted; `LIMIT 101` applied
- **Actual DB result:** 1 row
- **Final AI answer:** *"The total payment collected this month is 176,770."*
- **Total execution time:** **60,152 ms — first attempt exceeded my 60s test-client timeout and appeared to fail; a retry with a 90s client timeout succeeded and reproduced the same ~60s duration.** This is a real, reproducible latency issue, not a one-off blip.
- **Breakdown:** schema_ms=1, **sql_gen_ms=57,908** (nearly 58 seconds for the Gemini SQL-generation call alone — 2.4× slower than the next-slowest question), db_query_ms=154, answer_gen_ms=2,076
- **Truncation:** No
- **TEST exclusion applied:** **No — and the `payments` table has no `batch_code`/`source` column to filter on at all.** The generated query sums `payments.amount` directly with no join back to `leads` to exclude test/QA rows. Any test transactions recorded in `payments` are included in this total.
- **Timeout/error:** No hard error, but a severe, reproducible latency spike (~58s in Gemini SQL generation specifically) — see Root Causes.

**Which of the 3 known-conflicting definitions did the live system actually use?** The **`payments`-table summed-amount definition** — the one `admin-backend/src/lib/google-sheets.js:196-199`'s own comment flags as double-counting repeat payers. **Per your instruction, I am not declaring this the canonical definition** — it is simply what the system did, and it is one of three conflicting real definitions found in `admin-backend`, not validated here as correct.

---

### Q4: "Show me conversion by source."

- **HTTP status:** 200
- **Intent:** `database_query` → `data`
- **Tables selected:** `['leads']` only
- **Business rules included:** all 11
- **Relationships included:** none (not needed)
- **Generated SQL:**
  ```sql
  SELECT
    source,
    COUNT(*) AS total_leads,
    COUNT(*) FILTER (WHERE converted IS TRUE OR (hc_status = 'done' AND hc_data->>'status' = 'paid')) AS converted_leads,
    ROUND(100.0 * COUNT(*) FILTER (WHERE converted IS TRUE OR (hc_status = 'done' AND hc_data->>'status' = 'paid')) / NULLIF(COUNT(*), 0), 2) AS conversion_rate_pct
  FROM leads
  WHERE COALESCE(batch_code, '') <> 'TEST' AND COALESCE(source, '') <> 'test'
  GROUP BY source
  ORDER BY converted_leads DESC
  ```
- **SQL guard result:** accepted; `LIMIT 101` applied
- **Actual DB result:** 5 rows
- **Final AI answer:**
  > Sheet-import: 12.12% (4/33) · Sheet: 8.30% (82/988) · Pennovate: 6.52% (3/46) · Meta: 5.00% (247/4,939) · Unspecified (None): 1.32% (4/303)
- **Total execution time:** 9,077 ms
- **Breakdown:** schema_ms=2, sql_gen_ms=6,214, db_query_ms=373, answer_gen_ms=2,457
- **Truncation:** No (5 rows, far under 101)
- **TEST exclusion applied:** **Yes**
- **Notable finding:** the earlier offline report couldn't confirm `leads.source`'s real values without live access — now confirmed: they are **`Sheet-import`, `Sheet`, `Pennovate`, `Meta`, and NULL**. This is **broader than `schema.sql`'s own comment** (`source TEXT; -- 'meta' | null/other = WhatsApp/organic`), which describes only a binary meta/organic split. The live data shows legacy-import-tool provenance tags as well — the schema comment is incomplete relative to actual data.
- **Timeout/error:** None

---

### Q5: "Which health coach has the most conversions?"

This is the question the last two rounds of code fixes were most directly aimed at.

- **HTTP status:** 200
- **Intent:** `database_query` → `data`
- **Tables selected:** `['leads', 'users']` — **`users` IS present.**
- **Business rules included:** all 11
- **Relationships included:** rendered in context (both endpoints selected)
- **Whether `leads.hc_user_id → users.id` reached the SQL-generation context:** **Yes, confirmed directly — and Gemini used it correctly.**
- **Generated SQL:**
  ```sql
  SELECT u.id, u.name, COUNT(*) AS conversions
  FROM leads l
  JOIN users u ON l.hc_user_id = u.id
  WHERE COALESCE(l.batch_code, '') <> 'TEST'
    AND COALESCE(l.source, '') <> 'test'
    AND (l.converted IS TRUE OR (l.hc_status = 'done' AND l.hc_data->>'status' = 'paid'))
  GROUP BY u.id, u.name
  ORDER BY conversions DESC
  LIMIT 1
  ```
- **SQL guard result:** accepted; re-rendered as `LEFT`-style explicit `AS` aliases, model's own `LIMIT 1` preserved (below the 100-row cap, so left untouched per `sql_guard`'s "smaller explicit LIMIT stays as-is" rule)
- **Actual DB result:** 1 row
- **Final AI answer:** *"Gokila has the most conversions, with a total of 140."*
- **Total execution time:** 6,503 ms (the fastest of all 6 questions)
- **Breakdown:** schema_ms=1, sql_gen_ms=4,078, db_query_ms=193, answer_gen_ms=2,205
- **Truncation:** No
- **TEST exclusion applied:** **Yes**
- **Health-coach join:** **Correct and used exactly as intended** — the exact join, exact `converted` rule, and exact TEST exclusion all appear together in one query.
- **Timeout/error:** None

**This is a materially different result from the offline trace's prediction.** The offline validation (using a hand-built mock schema matching production's `DB_QUERY_ALLOWED_TABLES`) predicted `users` would score 0 and be excluded for this exact question. Against the **real, live** staging schema, `users` was selected. The most likely explanation: **staging has only 9 tables loaded (not 11)** — `schema_retrieval`'s selection is relative to the other tables competing for the same slots, and with 2 fewer competing tables (no `meta_ads`/`ad_scripts` diluting the field), `users` cleared the bar this time. This doesn't mean the underlying scoring limitation identified offline (no relationship-aware boosting) is wrong — it means the real table count/competition on staging happens to favor `users` here. **This should be re-verified once the same test can run against the full 11-table production allowlist**, where the offline prediction may still hold.

---

### Q6: "How many leads are there in each status?"

- **HTTP status:** 200
- **Intent:** `database_query` → `data`
- **Tables selected:** `['leads', 'slots', 'users']`
- **Business rules included:** all 11
- **Relationships included:** none actually used in the query
- **Generated SQL:**
  ```sql
  SELECT payment_status, COUNT(*) FROM leads WHERE COALESCE(batch_code, '') <> 'TEST' AND COALESCE(source, '') <> 'test' GROUP BY payment_status
  ```
- **SQL guard result:** accepted; `LIMIT 101` applied
- **Actual DB result:** 4 rows
- **Final AI answer:**
  > No status specified: 3,439 · Success: 2,029 · Failed: 783 · Manual: 58
- **Total execution time:** 25,597 ms
- **Breakdown:** schema_ms=2, sql_gen_ms=23,336, db_query_ms=200, answer_gen_ms=2,041
- **Truncation:** No (4 rows)
- **TEST exclusion applied:** **Yes**

**Which "status" definition did the live system actually use?** It picked the **raw `leads.payment_status` column** (`success`/`failed`/`manual`/NULL) directly, via a plain `GROUP BY` — **not** any of the three CASE-expression "lead status" definitions found in `admin-backend` (`admin.js:6039-6044`, `:6243-6247`, `:7618-7636`), and **not** the fuller `payment_success`/`payment_failed`/`order_created_only` business rules that *were* present in its own prompt context (`(COALESCE(paid, false) OR COALESCE(payment_status,'')='success')`, etc.). **Per your instruction, I am not choosing or endorsing this as correct** — it is what the live system did. Concretely: this means the "Success" count (2,029) reflects only rows where `payment_status` literally equals `'success'`, and would **undercount** any lead where `leads.paid = true` but `payment_status` is NULL or different — exactly the gap `admin-backend`'s own code comment about `payment_success` warns is possible ("payment_status is NULL for a lead that never started a checkout... COALESCE is load-bearing").
- **Timeout/error:** None

---

## 6. PASS / REVIEW / FAIL / BLOCKED

| # | Question | Status | Why |
|---|---|---|---|
| 1 | Leads today | **PASS** | Correct table, correct exact-date filter, TEST exclusion applied, fast |
| 2 | Converted this month | **PASS** | Canonical `converted` rule + correctly-chosen `payment_date` field, both applied live and correctly |
| 3 | Total payment collected | **REVIEW** | Executed successfully and TEST-excluded rows aside, used one of 3 conflicting definitions (expected — no canonical one exists); **severe, reproducible ~58s latency is a real operational problem independent of correctness** |
| 4 | Conversion by source | **PASS** | Correct table, correct rule, correct TEST exclusion; live data also revealed `schema.sql`'s comment on `source` is incomplete (informational, not a chatbot defect) |
| 5 | Health coach leaderboard | **PASS (this run)** | Join, business rules, and TEST exclusion all correct — but see the note above; this result may not hold once the full 11-table allowlist (matching production) is tested |
| 6 | Leads by status | **REVIEW** | Executed successfully, but picked a narrower raw column over the more complete `payment_success`/`payment_failed` business rules already in its own context — a real definitional gap, not a crash |

**4 PASS / 2 REVIEW / 0 FAIL / 0 BLOCKED.** This is a substantially better outcome than the offline trace predicted (1 PASS / 2 REVIEW / 3 BLOCKED) — largely because the smaller, 9-table staging schema gave `schema_retrieval` a much easier job than the full 11-table production allowlist would.

---

## 7. Accuracy discrepancies against Admin Dashboard

**Could not be directly compared this session.** `admin-backend` (which serves the actual Marketing/Analytics dashboard) is configured to connect to a different database target (`127.0.0.1:5432`, a local tunnel/Postgres that wasn't set up this session) — it was not pointed at this same staging DB, and per this test's scope, no code or config in `admin-backend` was touched. A real comparison would require running `admin-backend` against this exact same `vsl_staging` database and comparing its dashboard numbers to the answers above — worth doing as a dedicated next step, but not done here.

---

## 8. Q5 relationship behavior (detailed)

Confirmed via live log, not inference: `leads.hc_user_id → users.id` reached the SQL-generation prompt (both `leads` and `users` were in `SCHEMA NARROWED TO`), and Gemini used it precisely as intended — a proper `JOIN`, grouped by coach, ordered descending, limited to 1. This is the intended end-to-end behavior the relationship fix was built for, and it worked. The caveat (table-count-dependent selection, see Q5 section above) is the one open question worth re-testing at full scale.

## 9. Q3 payment-definition behavior (detailed)

Live system used: `SUM(payments.amount)` for the current calendar month, no join to `leads`, **no TEST/QA exclusion possible on this table** (it has no `batch_code`/`source` column). This is one of the three conflicting definitions identified in `admin-backend` — specifically the one flagged by `admin-backend`'s own code comment as prone to double-counting repeat payers. **No definition is endorsed as canonical here**, per your instruction — this section records only what actually happened.

## 10. Q6 status-definition behavior (detailed)

Live system used the raw `leads.payment_status` column via a plain `GROUP BY`, not any of the three `admin-backend` CASE-expression "lead status" definitions, and not the fuller `payment_success` business rule already present in its own prompt. **No definition is endorsed as canonical here.**

## 11. Performance/timing

| Q | sql_gen_ms | db_query_ms | answer_gen_ms | total_ms |
|---|---|---|---|---|
| 1 | 8,590 | 185 | 2,022 | 10,852 |
| 2 | 23,388 | 187 | 2,156 | 25,752 |
| 3 | **57,908** | 154 | 2,076 | **60,152** |
| 4 | 6,214 | 373 | 2,457 | 9,077 |
| 5 | 4,078 | 193 | 2,205 | 6,503 |
| 6 | 23,336 | 200 | 2,041 | 25,597 |

**The database itself was never the bottleneck** — `db_query_ms` stayed under 400ms for every single question, confirming `DB_QUERY_TIMEOUT_MS` (5,000ms) was never close to being exercised. **Every slow question was slow because of Gemini's SQL-generation call, not the database or the answer-generation call** (which stayed a consistent ~2–2.5s throughout). Three questions (2, 3, 6) took 23–58 seconds purely in `sql_gen_ms` — a real, observed pattern worth investigating, not a one-off.

## 12. Truncation/timeout behavior

- **Truncation:** the `probe_extra_row` mechanism (LIMIT 101) fired correctly on every query; no question actually returned more than the limit, so `truncated` was `False` in all 6 cases. The mechanism is confirmed live and working, just never exercised by real truncation this run.
- **Timeout:** no `DatabaseQueryTimeoutError` was raised for any question — the database itself was always fast. **The one real timeout-adjacent event was client-side** (Q3's first attempt exceeded my 60s test-client timeout, not any server-side timeout) — the server-side `DB_QUERY_TIMEOUT_MS` was never at risk since the DB portion of Q3 only took 154ms.

## 13. Root causes of failures/slowness

1. **Q3's ~58-second SQL-generation latency (the most significant finding of this test).** Root cause not fully determined from these logs alone — candidates, not confirmed: (a) Gemini API-side latency variance for this specific prompt shape (a plain aggregate `SUM()` question, no obviously more complex prompt than Q1/Q5 which were fast); (b) the corrective-retry path being silently exercised (not logged as a separate retry event here, but `sql_gen_ms` includes any retry time); (c) a transient Gemini API slowdown unrelated to this codebase. **This needs at least 2–3 more repeated live runs of Q3 alone to determine whether it's consistently this question, or an intermittent Gemini-side issue that could hit any question.**
2. **`services/chat_memory.py` is completely broken — confirmed live, unrelated to anything tested in this validation's actual scope.** Every single one of the 7 `/chat` requests logged: `Chat memory unavailable, answering without it: name 'text' is not defined` and `Could not persist assistant message / update summary: name 'text' is not defined`. Root cause, confirmed by reading the file: `chat_memory.py` calls SQLAlchemy's `text(...)` helper in at least 10 places (lines 111, 113, 124, 130, 159, 178, 200, 221, 258, 292) but **never imports it** — its import block (lines 34–40) has `logging`, `os`, `threading`, and `from services.db_client import get_engine`, with no `from sqlalchemy import text`. This means **conversation memory has never actually worked** in this deployment — every session starts fresh, follow-up question context (`previous_question`) is never available, and the rolling summary feature never activates. This degrades gracefully (by design — `_load_conversation_context`/`_remember_answer` in `routes/chat.py` catch and swallow the error) so it never broke an answer, but it silently disables a real, documented feature on every single request.
3. **Q3's missing TEST-exclusion is structural, not a prompt-quality issue** — the `payments` table genuinely has no `batch_code`/`source` column, so no SQL against it alone can filter test rows without an explicit join back to `leads`. `business_rules.py`'s `exclude_test_data` rule is scoped to `{"leads"}` only, so it never surfaces as an instruction for a `payments`-only query.
4. **Q6's use of the narrower `payment_status` column over the fuller `payment_success`/`payment_failed` rules** is a prompt-following gap, not a data-access gap — both were present in Gemini's own context, and it chose the simpler literal column-match over composing the documented rule.

## 14. Recommended code changes (suggestions only — nothing implemented)

1. **Fix the missing `sqlalchemy.text` import in `services/chat_memory.py`.** This is an unambiguous, one-line bug (add `from sqlalchemy import text` to the import block) with no design ambiguity — chat memory has been silently non-functional.
2. **Investigate Q3's SQL-generation latency** with several repeated live calls (ideally with Gemini-side request/response timing captured, not just this app's own wall-clock) before concluding whether it's prompt-specific or intermittent.
3. **Extend `exclude_test_data` (or add a new rule) to cover the `payments` table via its `phone → leads.phone` relationship**, so a `payments`-only question like Q3 has an explicit, documented instruction to join back to `leads` for test exclusion, rather than silently having no way to know test rows exist in `payments` at all.
4. **Consider strengthening `SQL_PROMPT`'s instruction to prefer the composed business rule over a raw column match** when both are available for the same concept (Q6's gap) — today the instruction says to *apply* relevant rules, but doesn't explicitly say to prefer them over a superficially-simpler raw-column equivalent.
5. **Re-run Q5 against the full 11-table `DB_QUERY_ALLOWED_TABLES`** (once `meta_ads`/`ad_scripts` exist on a test database, or against production once reachable) to confirm whether the health-coach join still surfaces reliably at full table count, since this run's success may be specific to staging's smaller 9-table schema.

---

**Summary: 4/6 questions passed cleanly with correct business-rule application, correct TEST exclusion, and correct use of the health-coach relationship. The two REVIEW items are genuine, evidence-backed gaps (Q3's latency and definition ambiguity; Q6's rule-selection gap) — not fabricated, not glossed over. The most significant unexpected finding is `chat_memory.py`'s broken import, discovered only because this was a real, live test rather than a mocked one.**
