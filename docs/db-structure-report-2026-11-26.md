# VSL Database — Structure Report & Target Design (2026-11-26)

> **எதை வைத்து எழுதப்பட்டது:**
> - Staging copy-ன் structure (local, 5433): 38 tables, 456 columns, read-only catalog queries மட்டும்.
> - Production-ன் pg_dump structure (`docs/db-schemas/vsl_funnel.sql`, 6 Oct 2026, 33 tables).
> - Code-ல் உள்ள எல்லா `CREATE TABLE` / `ALTER TABLE` / `CREATE INDEX`.
>
> **எதை வைத்து எழுதப்படவில்லை:** இன்று production DB-ஐ நேரடியாகப் பார்க்க முடியவில்லை. Prod box-க்கு SSH (port 22) time-out ஆனது, local 5432 tunnel-உம் வேலை செய்யவில்லை. அதனால் row counts, index பயன்பாடு எல்லாம் staging-லிருந்து வந்தவை. Prod-ல் ஒரு முறை சரிபார்க்க வேண்டியவை ⚠ என்று குறிக்கப்பட்டுள்ளன.

---

## 1. இன்றைய நிலை — சுருக்கம்

| அளவு | மதிப்பு |
|---|---|
| Tables (prod, இன்று, கணிப்பு) | ~65 (Oct dump-ல் 33; பிறகு code தானே ~30 tables உருவாக்கியது) |
| Staging copy | 38 tables, 456 columns, 146 MB |
| Foreign keys | **4 மட்டும்** (af_* 3, leads→users 1) |
| CHECK constraints | **2 மட்டும்** |
| Enums / lookup tables | **0** — 43 "status / type / stage / funnel" columns எல்லாம் free text |
| JSON-ல் உள்ள முக்கிய data | `leads.hc_data` (conversion, payment, onboarding), `leads.appt_history`, `settings.value` (30-ல் 20 JSON-as-text), `users.pages` (permissions JSON-as-text), `adfarmer_docs` (Ad Farmer register முழுவதும்) |
| Runtime-ல் schema மாற்றம் | admin-backend: **48 CREATE TABLE + 38 ADD COLUMN + 41 CREATE INDEX, 21 files-ல் சிதறி** |
| Schema files | 4 `db/schema.sql` copies (admin, funnel, funnel2, 199) — **ஒன்றுக்கொன்று வேறுபடுகின்றன** |
| DB server | ~20 projects-ஓடு ஒரே Postgres 16 server, `max_connections = 100` → "too many connections" outages (Nov 24) |

---

## 2. முக்கிய பிரச்சனைகள் (முக்கியத்துவ வரிசையில்)

### 🔴 1. Lead-ன் identity = phone number (`leads.phone` primary key)
- `call_notes.lead_phone`, `calls.lead_phone`, `slots.lead_phone`, `lead_assignments.lead_phone`: எல்லாம் phone **text**-ஆல் இணைகின்றன. **Foreign key இல்லை.**
- ஒருவர் phone மாற்றினாலோ, typo இருந்தாலோ, அவருடைய call history, booking எல்லாம் "அனாதை" ஆகும்.
- ஒரே நபர் மீண்டும் register ஆனால்: PK phone என்பதால் ஒரே row-ல் overwrite ஆகும். அதனால் `lead_arrivals` என்று தனி table-ம், "re-registered" tags-ம் தேவைப்பட்டன. (Duplicate lead model-க்கு இது ஒரு workaround.)

### 🔴 2. `leads` = "எல்லாம் ஒரே table" (64 columns)
ஒரே row-ல் பல வேறு விஷயங்கள் கலந்திருக்கின்றன:
- registration
- video watch (`hit_25`, `hit_8min`…)
- slot booking (`slot_*`)
- Razorpay payment (`rzp_*`, `paid`, `refunded_at`)
- WhatsApp sends (`wa_*`)
- Meta CAPI tracking (`fbp`, `fbc`, `client_ip`, `client_user_agent`)
- setter assignment
- coach (`hc_*`)
- appointment (`appt_*`)
- last call note copies (`last_note_*`)

இதன் விளைவுகள்:
- ஒவ்வொரு update-உம் 64-column row-ஐ மீண்டும் எழுதுகிறது.
- எது "current state", எது "history" என்று பிரிக்க முடியவில்லை.
- Status 6–7 இடங்களில் சிதறியிருக்கிறது: `paid`, `converted`, `finished`, `slot_status`, `payment_status`, `hc_status`, `hc_data.status`, `hc_data.conv_pending`.

### 🔴 3. பணமும் conversion-உம் JSON-க்குள் (`leads.hc_data`)
- `paid_amount`, `payment_date`, `payment_mode`, `emi_mode`, `refund`, `converted_date`, `conv_pending`, `level`, `onboard`, `form_extra`, `payments[]`: எல்லாம் JSON-ல்.
- Admin backend-ல் **312 இடங்களில்** `hc_data` தொடப்படுகிறது.
- அதனால்:
  - Constraint இல்லை. "₹" text, தவறான தேதி, இல்லாத field எதுவும் நுழையலாம்.
  - Index பயன்படுத்துவது கடினம்.
  - RB Module, Accounts, Sales Board ஒவ்வொன்றும் JSON-ஐத் தனியாகப் parse பண்ணுகிறது. ஒரே எண் வேறு வேறு இடங்களில் வேறு மாதிரி வரலாம்.

### 🔴 4. ஒரே payment, நான்கு இடங்களில்
- `payments` (2,364), `submissions` (2,237 paid), `leads.rzp_*` (2,349), `unmatched_payments` (269).
- அதோடு course payments `hc_data`-ல், SMS-க்கு `sms_payments`, TagMango-க்கு `tm_transactions`, Pennovate-க்கு `pennovate_orders` (இதில் `amount` **text**).
- "இந்த மாதம் எவ்வளவு பணம் வந்தது?" என்ற கேள்விக்கு ஒரே source of truth இல்லை.

### 🟠 5. Status / type values = free text (43 columns)
- `leads.funnel`, `leads.hc_status`, `call_notes.call_status`, `calls.status`, `slots.status`, `users.role`, …
- CHECK ஒன்றில் மட்டும் உள்ளது (`call_notes.outcome`).
- Staging-லேயே `hc_status` = `NULL` / `''` / `'done'`: ஒரே அர்த்தத்துக்கு இரண்டு "empty" மதிப்புகள்.
- Funnel பெயர்களும் free text. `'199b'` போன்ற tags code-ல் hard-coded.

### 🟠 6. Call note answers = text columns
- `call_notes`-ல் 38 columns: `age`, `patient_age`, `sugar_level`, `hba1c`, `medicine`… எல்லாம் **text**.
- Settings → Forms-ல் admin புதிய கேள்விகள் சேர்க்கும்போது அவை `hc_data.form_extra`-க்குப் போகின்றன, column-ஆக இல்லை. அதனால் ஒரே மாதிரியான data இரண்டு வடிவங்களில் இருக்கிறது.

### 🟠 7. Schema-வை code ஓடும்போது மாற்றுகிறது
- 21 files-ல் `CREATE TABLE IF NOT EXISTS` / `ADD COLUMN IF NOT EXISTS`.
- Prod, staging, local மூன்றிலும் வேறு வேறு tables (staging 38 vs code ~60).
- புதிய column-ஐ யார், எப்போது சேர்த்தார்கள் என்று history இல்லை. Rollback-உம் இல்லை.
- 4 `schema.sql` copies ஒன்றுக்கொன்று வேறுபடுகின்றன.

### 🟠 8. Permissions, settings = JSON-as-text
- `users.pages` text-ல் JSON (`{"setter:dashboard":{"view":true,…}}`).
- `settings.value` text (20/30 JSON).
- `users.manager` / `assistant_manager` = **பெயர்கள் (text)**, user id இல்லை. பெயர் மாறினால் team உடையும்.

### 🟡 9. Ad Farmer: மூன்று வடிவங்கள் ஒரே நேரத்தில்
- `adfarmer_docs` (முழு register ஒரு JSON document)
- பழைய `af_*` tables (6,243 + 3,501 rows, இப்போது யாரும் படிப்பதில்லை, external API-ல் block)
- புதிய `adf_*` tables (Phase 1-ல் design ஆனது, local only)

### 🟡 10. மற்றவை
- `media`: files `bytea`-ஆக DB-க்குள் (14 MB). S3 இப்போது இருக்கிறது.
- `wa_messages`: பெரிய table (71 MB, 67k rows), retention / partition இல்லை.
- Time column: `slot_time` text, `af_ad_leads.date_text` / `time_text` / `month` text.
- Indexes: 17 indexes staging-ல் ஒரு முறையும் பயன்படவில்லை (⚠ prod-ல் `pg_stat_user_indexes` பார்க்க வேண்டும்). `calls` table-ல் 204k sequential scans: queries-க்குப் பொருந்தும் index இல்லை.
- `updated_at` சில tables-ல் மட்டும். Trigger இல்லை, code மறந்தால் update ஆகாது.
- Connection: 20 DBs ஒரே server, PgBouncer இல்லை, per-role limit 40.

---

## 3. Target design — "best structure"

### 3.1 அடிப்படை விதிகள் (எல்லா tables-க்கும்)
1. **Primary key = `bigint generated always as identity`.** Phone, email, number எதுவும் PK ஆகாது. அவை `UNIQUE` ஆக மட்டும் இருக்கும்.
2. **எல்லா relationship-க்கும் FOREIGN KEY.** Default `ON DELETE RESTRICT`. History tables-க்கு `CASCADE` தேவையென்றால் மட்டும்.
3. **Status = lookup table + FK** (UI-ல் admin புதிய மதிப்பு சேர்க்க வேண்டியவை), அல்லது **`CHECK`** (மாறாதவை). Free text இல்லை.
4. **பணம் = `numeric(12,2)` + `currency char(3)`**, ஒரே ledger table-ல். JSON-ல் பணம் இல்லை.
5. **நேரம் = `timestamptz`**, தேதி = `date`. Text-ல் தேதி இல்லை.
6. **JSON = உண்மையில் வடிவமில்லாதவை மட்டும்** (provider raw payload, audit details). Business fields JSON-ல் இல்லை.
7. **`created_at`, `updated_at` எல்லா tables-லும்**, `updated_at` trigger மூலம்.
8. **Current state ≠ history.** History தனி `*_events` table-ல், current state main table-ல்.
9. **Schema மாற்றம் = numbered migration files மட்டும்** (`migrations/0002_….sql`). Code ஓடும்போது DDL இல்லை.

### 3.2 Domain-wise schemas
Postgres schemas-ஆக பிரித்தால், permissions-ஐ schema அளவில் கொடுக்கலாம்: funnel apps-க்கு `crm` insert மட்டும், `vsl_readonly`-க்கு எல்லாம் read.

```
core       – people, staff, permissions, teams, funnels (lookups)
crm        – leads, lead_attribution, lead_events, assignments, forms/answers
calls      – calls, call_outcomes
sales      – slots, appointments, consultations, conversions, payments (ledger), refunds
marketing  – meta_*, adf_* (Ad Farmer), guide_clicks, page tests
comms      – wa_messages, chat_*, queries, notifications, push_subscriptions
ops        – students (SMS/TagMango/Pennovate), operations
sys        – settings, audit_log, api_keys, oauth_*, jobs, schema_migrations, files
```

### 3.3 Core tables (முக்கியமானவை மட்டும்)

```sql
-- Person: one human, ever. Phone is unique, NOT the key.
core.people (
  person_id     bigint PK identity,
  phone_e164    text NOT NULL UNIQUE,          -- +91XXXXXXXXXX, normalised once
  name          text NOT NULL,
  email         citext,
  created_at, updated_at
)

core.funnels (funnel_id smallint PK, code text UNIQUE,  -- '199-mhs', '199-tfs', 'spl-webinar', 'mdc-camp'…
              name text, price numeric(12,2), is_paid bool, is_on bool, redirect_to smallint FK funnels)

-- Lead: one registration. A re-registration is a NEW row (matches the duplicate-lead rule).
crm.leads (
  lead_id        bigint PK identity,
  person_id      bigint NOT NULL FK core.people,
  funnel_id      smallint NOT NULL FK core.funnels,
  registered_at  timestamptz NOT NULL,
  stage          text NOT NULL FK crm.lead_stages,   -- one current stage, not 7 flags
  is_repeat      bool NOT NULL DEFAULT false,
  repeat_of      bigint FK crm.leads,
  setter_id      bigint FK core.staff,
  coach_id       bigint FK core.staff,
  next_follow_up timestamptz,
  created_at, updated_at
)
INDEX (funnel_id, registered_at), (setter_id, stage), (coach_id, stage), (person_id)

crm.lead_attribution (lead_id PK FK, utm_source, utm_medium, utm_campaign, utm_content, utm_term,
                      meta_ad_id, fbclid, gclid, fbp, fbc, landing_page_url, client_ip inet, user_agent)
crm.lead_watch       (lead_id PK FK, watch_percent smallint, hit_25 bool, hit_8min bool, hit_15min bool,
                      finished bool, time_on_page_s int)
crm.lead_events      (event_id PK, lead_id FK, type FK crm.event_types, actor_id FK core.staff,
                      at timestamptz, data jsonb)      -- timeline: assigned, called, booked, moved, paid…
crm.assignments      (lead_id FK, role 'setter'|'coach', staff_id FK, from_at, to_at, reason)

-- Forms: fixed questions as columns where reports need them; admin-added ones as rows.
crm.form_questions   (question_id PK, form 'setter'|'coach', key, label, type, options jsonb, is_active)
crm.lead_answers     (lead_id FK, question_id FK, value text, answered_by FK staff, answered_at,
                      PRIMARY KEY (lead_id, question_id))

calls.calls          (call_id PK, lead_id FK, staff_id FK, provider, provider_call_id UNIQUE,
                      direction, status FK, started_at, answered_at, ended_at, duration_s,
                      recording_s3_key)
calls.call_outcomes  (outcome_id PK, call_id FK NULL, lead_id FK, staff_id FK, outcome FK,
                      subtag FK, interested, follow_up_at, remarks, created_at)

sales.slots          (slot_id PK, funnel_id FK, starts_at timestamptz, status FK, held_by_lead FK, hold_expires_at)
sales.appointments   (appointment_id PK, lead_id FK, slot_id FK, coach_id FK, scheduled_at,
                      status FK ('booked','rescheduled','cancelled','attended','no_show'),
                      booked_by FK staff, round smallint, created_at)
                      UNIQUE (lead_id) WHERE status IN ('booked','rescheduled')   -- one live booking
sales.consultations  (consultation_id PK, appointment_id FK UNIQUE, coach_id FK, started_at, ended_at,
                      showed_up bool, level FK ('L1','L2','L1&L2'), meet_recording_id FK)
sales.conversions    (conversion_id PK, lead_id FK, consultation_id FK, course_amount numeric(12,2),
                      status FK ('pending','approved','rejected'), requested_by, approved_by, approved_at,
                      converted_on date, emi_provider)
sales.payments       (payment_id PK, lead_id FK, conversion_id FK NULL,
                      kind ('tripwire','course','installment','refund'),
                      method ('razorpay','transfer','emi','tagmango','pennovate'),
                      provider_ref text, UNIQUE (method, provider_ref),
                      amount numeric(12,2) NOT NULL, currency char(3) NOT NULL DEFAULT 'INR',
                      paid_at timestamptz NOT NULL, status FK, verified_by, raw jsonb)
                      -- unmatched payment = lead_id NULL; refunds = negative kind rows. ONE ledger.

core.staff           (staff_id PK, person fields…, role FK core.roles, manager_id FK core.staff,
                      seniority FK, is_active, is_enabled, telephony ext…)
core.permissions     (staff_id FK, page_key text, can_view bool, can_edit bool, PRIMARY KEY (staff_id, page_key))

sys.settings         (key text, funnel_id FK NULL, value jsonb NOT NULL, updated_by, updated_at,
                      PRIMARY KEY (key, funnel_id))
sys.files            (file_id PK, s3_key UNIQUE, mime, bytes, uploaded_by, created_at)   -- no bytea
sys.audit_log        (…, PARTITION BY RANGE (at))  -- monthly
comms.wa_messages    (…, PARTITION BY RANGE (created_at))  -- monthly, retention policy
```

**Ad Farmer:** Phase 1-ல் design ஆன `adf_*` tables-ஐ `marketing` schema-வுக்கு நகர்த்தி, அவற்றையே பயன்படுத்தலாம். `adfarmer_docs` JSON register-உம், பழைய `af_*` tables-உம் drop ஆகும் (backup எடுத்த பிறகு).

### 3.4 Reports: ஒரே விதி, ஒரே இடம்
- **`unified funnel rules` (`funnelStageSql`) → ஒரு SQL VIEW** (`sales.v_lead_funnel`). Sales Board, Analytics, RB Module, Goals, MCP/API எல்லாம் அதையே படிக்கும்.
- அதிகம் படிக்கப்படும் daily totals → **materialized view** (`refresh … concurrently`, cron மூலம் 5–15 நிமிடத்துக்கு ஒரு முறை).
- AI bot, external API, MCP → **read-only role** + (பிறகு) **read replica**. அப்போது reports production-ன் வேகத்தைப் பாதிக்காது.

### 3.5 Infrastructure
- VSL-க்கு தனி DB server, அல்லது குறைந்தது **PgBouncer** (transaction pooling) + ஒவ்வொரு role-க்கும் `CONNECTION LIMIT`. Nov 24 outage மீண்டும் வராமல் இருக்க இது அவசியம்.
- **Point-in-time recovery** (WAL archiving → S3), daily `pg_dump`, மாதம் ஒரு முறை restore test.
- Local dev → **staging DB மட்டும்**. Prod tunnel-ஐ dev-க்குப் பயன்படுத்தக் கூடாது.

---

## 4. எப்படி மாற்றுவது: பாதுகாப்பான வரிசை (big-bang இல்லை)

ஒவ்வொரு படியும்: staging-ல் முதலில் → backup → prod. பழைய columns உடனே drop ஆகாது. சில வாரங்கள் இரண்டும் சேர்ந்து ஓடும் ("expand → migrate → contract").

| படி | என்ன | ஆபத்து | பலன் |
|---|---|---|---|
| **A. அடித்தளம்** (1 வாரம்) | Migration tool + `schema_migrations`. இன்றைய runtime DDL-ஐ `0002_baseline.sql`-க்கு நகர்த்துவது. 4 `schema.sql` copies → ஒன்று. PgBouncer / connection limits. | குறைவு | Prod / staging / local ஒரே schema; outages குறையும் |
| **B. Constraints** (1 வாரம்) | `core.funnels`, status lookup tables. இன்றைய text columns-க்கு `CHECK … NOT VALID` → data சுத்தம் → `VALIDATE`. FKs (`NOT VALID` → `VALIDATE`). `settings.value`, `users.pages` → `jsonb`. `users.manager` → `manager_id`. | குறைவு–நடுத்தரம் | தவறான data நுழையாது |
| **C. Lead identity** (2 வாரம்) | `leads`-ல் `lead_id bigint identity` சேர்ப்பது. `people` table. Child tables-ல் `lead_id` சேர்த்து backfill. Code இரண்டையும் எழுதும் (dual-write). பிறகு reads `lead_id`-க்கு மாறும். Phone `UNIQUE` ஆகத் தங்கும். | நடுத்தரம் | Phone மாறினாலும் history உடையாது; re-registration = தனி lead |
| **D. பணம்** (2–3 வாரம்) | `sales.payments` ledger. இன்றைய 4 + 4 sources-லிருந்து backfill. ஒவ்வொரு மாதத்துக்கும் totals பழையதோடு பொருந்துகிறதா reconcile பண்ணுவது. பிறகு `hc_data` பணம் → `conversions` / `payments`. | அதிகம் (அதனால் reconcile கட்டாயம்) | ஒரே "எவ்வளவு பணம் வந்தது" பதில் |
| **E. Lifecycle** (2–3 வாரம்) | `appointments`, `consultations`, `conversions`, `lead_events`. `leads`-லிருந்து `slot_*`, `appt_*`, `hc_*`, `last_note_*`, `appt_history` பிரிப்பது. Forms → `lead_answers`. | நடுத்தரம் | `leads` 64 → ~15 columns; ஒரே status |
| **F. சுத்தம்** (1 வாரம்) | `af_*` / `adfarmer_docs` drop (backup பிறகு), `media` → S3, `wa_messages` / audit partition, பயன்படாத indexes (prod stats பார்த்த பிறகு), report views. | குறைவு | இடம், வேகம் |

**எல்லா படிகளுக்கும்:** ஒவ்வொரு படிக்கும் முன் `pg_dump` + row count / total checks. Staging-ல் முழு rehearsal. Funnel backends (199, funnel, funnel2) அதே migrations-ஐப் பயன்படுத்தும்.

---

## 5. Production-ல் சரிபார்க்க வேண்டியவை (⚠ இன்று அணுக முடியவில்லை)
1. `pg_stat_user_indexes`: இந்த 17 indexes prod-லும் 0 scans தானா? (`idx_leads_paid`, `idx_leads_follow_up_at`, `idx_leads_assigned_open`, `idx_calls_active`, `idx_slots_*`, …)
2. `pg_stat_user_tables`: அதிக `seq_scan` உள்ள tables (staging-ல் `calls` 204k).
3. Orphans: `call_notes` / `calls` / `slots` / `lead_assignments` → `leads` (staging-ல் 0; prod-ல் ⚠).
4. Phone format: staging-ல் 100% 10-digit. Prod-ல் `+91` / `91` கலப்பு உள்ளதா?
5. `hc_status` / `funnel` / `call_status` values: prod-ல் எத்தனை வேறு spellings?
6. Lazy tables (`chat_*`, `tata_calls`, `tm_*`, `meet_*`, …): அவற்றின் உண்மையான columns. ஒரு புதிய `pg_dump --schema-only` எடுத்தால் போதும்.
