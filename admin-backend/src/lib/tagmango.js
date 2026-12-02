// TagMango sync for the Accounts and Operations pages (the user's call, 2026-11-20).
//
// For every converted lead (the app-wide LEAD_CONVERTED rule, test leads left out)
// we find the student on TagMango (phone, then email), then copy into our own
// tables:
//   tm_students        — lead (phone last 10) ↔ TagMango user, totals, last login
//   tm_subscriptions   — every membership / product access they hold
//   tm_transactions    — every TagMango payment (₹199 workshop, memberships …)
//   tm_course_daily    — one row per student × course × IST day (the day's latest
//                        %). "Today's watching" = today's % − the last earlier day's.
//   tm_chapters        — latest % of every chapter (video)
//   tm_chapter_changes — one row per chapter per day it moved (gained %), so the
//                        per-video daily history stays small.
// Page-owned tables (written from the pages): tm_ops (Ops-typed batch code) and
// tm_account_checks (Accounts → Mark verified / Needs fixing).
//
// L1/L2 money is NOT paid through TagMango (checked 2026-11-20: Zavien EMI /
// partial / bank), so Accounts compares the coach's entry with the TagMango
// ACCESS the student was given — not the amount.
//
// API: https://docs.tagmango.com — Bearer TAGMANGO_API_KEY (the tmk_ key) +
// x-whitelabel-host. Limit 120 requests / 10 s, so calls are spaced ~130 ms.

import pg from 'pg'

const BASE = () => (process.env.TAGMANGO_BASE || 'https://api-prod-new.tagmango.com/api/v1/external').replace(/\/$/, '')
export const tmConfigured = () => Boolean(process.env.TAGMANGO_API_KEY && process.env.TAGMANGO_HOST)

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let nextSlot = 0
async function slot() {
  const now = Date.now()
  const at = Math.max(now, nextSlot)
  nextSlot = at + 130
  if (at > now) await sleep(at - now)
}

async function tm(path, { method = 'GET', body } = {}) {
  for (let attempt = 0; attempt < 5; attempt++) {
    await slot()
    let r
    try {
      r = await fetch(BASE() + path, {
        method,
        headers: {
          Authorization: `Bearer ${process.env.TAGMANGO_API_KEY}`,
          'x-whitelabel-host': process.env.TAGMANGO_HOST,
          Accept: 'application/json',
          ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(45000),
      })
    } catch (e) {
      if (attempt === 4) throw e
      await sleep(1000 * 2 ** attempt)
      continue
    }
    if (r.status === 429 || r.status >= 500) { await sleep(1500 * 2 ** attempt); continue }
    const j = await r.json().catch(() => ({}))
    if (r.status === 404) return null
    if (!r.ok) throw new Error(`TagMango ${r.status}: ${j.message || 'request failed'}`)
    return j.result
  }
  throw new Error('TagMango is busy (too many requests) — try again later')
}

// Same rule as admin.js LEAD_CONVERTED (coach-approved paid, or the manual flag).
export const CONVERTED_SQL = `(converted IS TRUE OR (hc_status = 'done' AND (hc_data->>'status' = 'paid' AND COALESCE(hc_data->>'conv_pending', '') <> 'true')))`

export const phoneTail = (p) => String(p || '').replace(/\D/g, '').slice(-10)
export const TAIL_SQL = (p = '') => `right(regexp_replace(COALESCE(${p}phone,''),'\\D','','g'),10)`
const todayIst = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date())
const ts = (v) => (v ? new Date(v) : null)
const num = (v) => (v == null || v === '' || Number.isNaN(Number(v)) ? null : Number(v))

let _tables = false
export async function ensureTmTables(query) {
  if (_tables) return
  await query(`
    CREATE TABLE IF NOT EXISTS tm_students (
      phone_tail text PRIMARY KEY, tm_user_id text, tm_name text, tm_email text, matched_by text,
      courses_enrolled int, courses_completed int, last_login_at timestamptz, watch_seconds numeric,
      looked_up_at timestamptz, synced_at timestamptz, sync_error text);
    CREATE TABLE IF NOT EXISTS tm_subscriptions (
      sub_id text PRIMARY KEY, phone_tail text NOT NULL, tm_user_id text, mango_id text, mango_title text,
      status text, subscribed_at timestamptz, expired_at timestamptz, seen_at timestamptz);
    CREATE INDEX IF NOT EXISTS tm_subscriptions_tail ON tm_subscriptions (phone_tail);
    CREATE TABLE IF NOT EXISTS tm_transactions (
      txn_id text PRIMARY KEY, phone_tail text NOT NULL, tm_user_id text, mango_title text, status text,
      cycle text, amount numeric, gst numeric, discount numeric, currency text, coupon text,
      occurred_at timestamptz, refunded boolean, seen_at timestamptz);
    CREATE INDEX IF NOT EXISTS tm_transactions_tail ON tm_transactions (phone_tail);
    CREATE TABLE IF NOT EXISTS tm_course_daily (
      phone_tail text NOT NULL, course_id text NOT NULL, snap_date date NOT NULL, course_title text,
      pct numeric, status text, started_at timestamptz, completed_at timestamptz,
      last_activity_at timestamptz, watch_seconds numeric, updated_at timestamptz,
      PRIMARY KEY (phone_tail, course_id, snap_date));
    CREATE TABLE IF NOT EXISTS tm_chapters (
      phone_tail text NOT NULL, chapter_id text NOT NULL, course_id text, module_title text,
      chapter_title text, ord int, pct numeric, status text, updated_at timestamptz,
      PRIMARY KEY (phone_tail, chapter_id));
    CREATE TABLE IF NOT EXISTS tm_chapter_changes (
      phone_tail text NOT NULL, chapter_id text NOT NULL, snap_date date NOT NULL, pct numeric, gained numeric,
      PRIMARY KEY (phone_tail, chapter_id, snap_date));
    CREATE TABLE IF NOT EXISTS tm_ops (
      phone_tail text PRIMARY KEY, batch_code text, updated_by text, updated_at timestamptz);
    CREATE TABLE IF NOT EXISTS tm_account_checks (
      phone_tail text PRIMARY KEY, state text, note text, checked_by text, checked_at timestamptz);
    CREATE TABLE IF NOT EXISTS sms_students (
      phone_tail text PRIMARY KEY, patient_id text, batch_name text, batch_number int, course text, access_status text,
      hc_stage text, hc_name text, hc_tl_name text, l1_hc_name text, track text, hc_assigned_at timestamptz, synced_at timestamptz);
    ALTER TABLE sms_students ADD COLUMN IF NOT EXISTS matched_via text, ADD COLUMN IF NOT EXISTS frozen boolean,
      ADD COLUMN IF NOT EXISTS freeze_date text, ADD COLUMN IF NOT EXISTS freeze_reason text,
      ADD COLUMN IF NOT EXISTS refund_reason text, ADD COLUMN IF NOT EXISTS sms_source text;
    -- The rest of the SMS record (onboarding, calls, group, kit, L2 onboarding, every refund / freeze mark).
    ALTER TABLE sms_students ADD COLUMN IF NOT EXISTS sms_detail jsonb;
    CREATE TABLE IF NOT EXISTS sms_payments (
      id text PRIMARY KEY, phone_tail text NOT NULL, kind text, instalment_no int, utr text, amount numeric, mode text,
      status text, payment_date date, verified_by text, verified_at timestamptz, refund_status text, synced_at timestamptz);
    CREATE INDEX IF NOT EXISTS sms_payments_tail ON sms_payments (phone_tail);
    CREATE TABLE IF NOT EXISTS sms_cc_history (
      phone_tail text NOT NULL, course text NOT NULL, snap_date date NOT NULL, pct numeric,
      PRIMARY KEY (phone_tail, course, snap_date));`)
  _tables = true
}

// ---- one sync run --------------------------------------------------------
const status = { running: false, phase: 'idle', done: 0, total: 0, startedAt: null, finishedAt: null,
  students: 0, matched: 0, inSms: null, errors: 0, lastError: null, note: null }
export const tmSyncStatus = () => ({ ...status, configured: tmConfigured(), sms: smsSource() })

async function pool(items, n, fn) {
  let i = 0
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) { const it = items[i++]; await fn(it) }
  }))
}

async function lookup(tail, email) {
  const byPhone = await tm(`/users/lookup?phone=${encodeURIComponent(tail)}`).catch(() => null)
  if (byPhone?._id) return { u: byPhone, by: 'phone' }
  if (email && /@/.test(email)) {
    const byEmail = await tm(`/users/lookup?email=${encodeURIComponent(String(email).trim().toLowerCase())}`).catch(() => null)
    if (byEmail?._id) return { u: byEmail, by: 'email' }
  }
  return null
}

async function syncStudent(query, s, day) {
  const firstSync = !s.synced_at
  // Course + chapter progress (paged, 50 courses a page).
  const courses = []
  for (let page = 1; page < 20; page++) {
    const r = await tm(`/users/${s.tm_user_id}/course-progress?level=chapter&limit=50&page=${page}`)
    const rows = r?.data || []
    courses.push(...rows)
    if (rows.length < 50 || courses.length >= (r?.total || 0)) break
  }
  const ov = await tm(`/courses/${s.tm_user_id}/overview`).catch(() => null)
  const watch = new Map((ov?.courseVideoWatchTimes || []).map((w) => [w.courseId, num(w.totalVideoWatchTimeInSeconds)]))
  const subsR = await tm(`/subscriptions/${s.tm_user_id}?limit=100`)
  const subs = Array.isArray(subsR) ? subsR : (subsR?.data || [])

  // Everything for one student is written in a few bulk statements (a remote DB
  // makes one-row-at-a-time writes slow: a student can have 300+ videos).
  const prevCh = new Map((await query(`SELECT chapter_id, pct FROM tm_chapters WHERE phone_tail = $1`, [s.phone_tail])).rows
    .map((r) => [r.chapter_id, Number(r.pct)]))
  const cRows = []; const chRows = new Map(); const gainRows = []
  for (const c of courses) {
    cRows.push({ course_id: c.courseId, course_title: c.courseTitle, pct: num(c.progressPercent) ?? 0, status: c.status || null,
      started_at: c.startedAt || null, completed_at: c.completedAt || null, last_activity_at: c.lastActivityAt || null,
      watch_seconds: watch.get(c.courseId) ?? null })
    let ord = 0
    for (const m of c.modules || []) {
      for (const ch of m.chapters || []) {
        ord++
        const pct = Math.min(100, num(ch.progressPercent) ?? 0)
        chRows.set(ch.chapterId, { chapter_id: ch.chapterId, course_id: c.courseId, module_title: m.moduleTitle || null,
          chapter_title: ch.chapterTitle || null, ord, pct, status: ch.status || null })
        // A first sync only sets the starting point — earlier watching is not "today".
        const gained = firstSync ? 0 : pct - (prevCh.get(ch.chapterId) ?? 0)
        if (gained > 0.01) gainRows.push({ chapter_id: ch.chapterId, pct, gained })
      }
    }
  }
  if (cRows.length) await query(`INSERT INTO tm_course_daily (phone_tail, course_id, snap_date, course_title, pct, status, started_at,
      completed_at, last_activity_at, watch_seconds, updated_at)
    SELECT $1, x.course_id, $2::date, x.course_title, x.pct, x.status, x.started_at, x.completed_at, x.last_activity_at, x.watch_seconds, now()
      FROM jsonb_to_recordset($3::jsonb) AS x(course_id text, course_title text, pct numeric, status text, started_at timestamptz,
           completed_at timestamptz, last_activity_at timestamptz, watch_seconds numeric)
    ON CONFLICT (phone_tail, course_id, snap_date) DO UPDATE SET course_title = EXCLUDED.course_title, pct = EXCLUDED.pct,
      status = EXCLUDED.status, started_at = EXCLUDED.started_at, completed_at = EXCLUDED.completed_at,
      last_activity_at = EXCLUDED.last_activity_at, watch_seconds = EXCLUDED.watch_seconds, updated_at = now()`,
  [s.phone_tail, day, JSON.stringify(cRows)])
  if (chRows.size) await query(`INSERT INTO tm_chapters (phone_tail, chapter_id, course_id, module_title, chapter_title, ord, pct, status, updated_at)
    SELECT $1, x.chapter_id, x.course_id, x.module_title, x.chapter_title, x.ord, x.pct, x.status, now()
      FROM jsonb_to_recordset($2::jsonb) AS x(chapter_id text, course_id text, module_title text, chapter_title text, ord int, pct numeric, status text)
    ON CONFLICT (phone_tail, chapter_id) DO UPDATE SET course_id = EXCLUDED.course_id, module_title = EXCLUDED.module_title,
      chapter_title = EXCLUDED.chapter_title, ord = EXCLUDED.ord, pct = EXCLUDED.pct, status = EXCLUDED.status, updated_at = now()`,
  [s.phone_tail, JSON.stringify([...chRows.values()])])
  if (gainRows.length) await query(`INSERT INTO tm_chapter_changes (phone_tail, chapter_id, snap_date, pct, gained)
    SELECT $1, x.chapter_id, $2::date, x.pct, x.gained FROM jsonb_to_recordset($3::jsonb) AS x(chapter_id text, pct numeric, gained numeric)
    ON CONFLICT (phone_tail, chapter_id, snap_date) DO UPDATE SET pct = EXCLUDED.pct, gained = tm_chapter_changes.gained + EXCLUDED.gained`,
  [s.phone_tail, day, JSON.stringify(gainRows)])
  const sRows = new Map()
  for (const x of subs) {
    const mango = x.mango && typeof x.mango === 'object' ? x.mango : { _id: x.mango }
    sRows.set(x._id, { sub_id: x._id, mango_id: mango?._id || null, mango_title: mango?.title || null, status: x.status || null,
      subscribed_at: x.latestSubscriptionDate || x.subscribedAt || x.createdAt || null, expired_at: x.expiredAt || null })
  }
  if (sRows.size) await query(`INSERT INTO tm_subscriptions (sub_id, phone_tail, tm_user_id, mango_id, mango_title, status, subscribed_at, expired_at, seen_at)
    SELECT x.sub_id, $1, $2, x.mango_id, x.mango_title, x.status, x.subscribed_at, x.expired_at, now()
      FROM jsonb_to_recordset($3::jsonb) AS x(sub_id text, mango_id text, mango_title text, status text, subscribed_at timestamptz, expired_at timestamptz)
    ON CONFLICT (sub_id) DO UPDATE SET status = EXCLUDED.status, mango_title = COALESCE(EXCLUDED.mango_title, tm_subscriptions.mango_title),
      subscribed_at = EXCLUDED.subscribed_at, expired_at = EXCLUDED.expired_at, seen_at = now()`,
  [s.phone_tail, s.tm_user_id, JSON.stringify([...sRows.values()])])
  await query(`UPDATE tm_students SET courses_enrolled = $2, courses_completed = $3, last_login_at = $4, watch_seconds = $5,
      synced_at = now(), sync_error = NULL WHERE phone_tail = $1`,
  [s.phone_tail, ov?.totalEnrolledCourses ?? courses.length, ov?.totalCompletedCourses ?? courses.filter((c) => c.status === 'completed').length,
    ts(ov?.lastLoginAt), [...watch.values()].reduce((a, b) => a + (b || 0), 0)])
}

async function syncTransactions(query, students) {
  const byUser = new Map(students.map((s) => [s.tm_user_id, s.phone_tail]))
  const ids = [...byUser.keys()]
  for (let i = 0; i < ids.length; i += 100) {
    const customers = ids.slice(i, i + 100)
    for (let page = 1; page < 50; page++) {
      const r = await tm('/transactions', { method: 'POST', body: { customers, status: 'all', limit: 100, page } })
      const rows = r?.data || []
      const tRows = new Map()
      for (const t of rows) {
        const tail = byUser.get(t.customer?._id) || phoneTail(t.customer?.phone)
        if (!tail || t.id == null) continue
        tRows.set(String(t.id), { txn_id: String(t.id), phone_tail: tail, tm_user_id: t.customer?._id || null, mango_title: t.mango?.title || null,
          status: t.status || null, cycle: t.payment?.type || null, amount: num(t.payment?.chargedAmount), gst: num(t.payment?.gstAmount),
          discount: num(t.payment?.discountAmount), currency: t.payment?.currency || null, coupon: t.couponCode || null,
          occurred_at: t.occurredAt || null, refunded: Boolean(t.refund && (t.refund.amount || t.refund.status)) || t.status === 'refunded' })
      }
      if (tRows.size) await query(`INSERT INTO tm_transactions (txn_id, phone_tail, tm_user_id, mango_title, status, cycle, amount, gst, discount,
          currency, coupon, occurred_at, refunded, seen_at)
        SELECT x.txn_id, x.phone_tail, x.tm_user_id, x.mango_title, x.status, x.cycle, x.amount, x.gst, x.discount, x.currency, x.coupon,
               x.occurred_at, x.refunded, now()
          FROM jsonb_to_recordset($1::jsonb) AS x(txn_id text, phone_tail text, tm_user_id text, mango_title text, status text, cycle text,
               amount numeric, gst numeric, discount numeric, currency text, coupon text, occurred_at timestamptz, refunded boolean)
        ON CONFLICT (txn_id) DO UPDATE SET status = EXCLUDED.status, refunded = EXCLUDED.refunded, seen_at = now()`, [JSON.stringify([...tRows.values()])])
      if (rows.length < 100) break
    }
  }
}

// SMS CRM (the user's call, 2026-11-20): the batch and the health coach a student
// is given AFTER access live in the SMS CRM, with the payments and course % history.
// Two ways in, same result:
//   * SMS_API_KEY (preferred, the user's call 2026-11-20): the "VSL Data" key, scope
//     data:read, on SMS's /api/v1/data — read-only, every read logged on the SMS side.
//   * SMS_DB_URL: the read-only login sms_readonly (SELECT on schema onboarding only).
// Both readers hand back the same three lists; one writer below stores them.
const SMS_API_URL = () => (process.env.SMS_API_URL || 'https://sms.myhealthschool.in/api/v1/data').replace(/\/+$/, '')
export const smsSource = () => (process.env.SMS_API_KEY ? 'api' : process.env.SMS_DB_URL ? 'db' : null)
export const smsConfigured = () => Boolean(smsSource())
const HISTORY_FROM = '2026-08-01'
const courseName = (v) => String(v ?? '').trim() || 'Course'
const pctOf = (v) => { const s = String(v ?? '').replace(/[^0-9.]/g, ''); const n = s === '' ? null : Number(s); return Number.isFinite(n) ? n : null }
// Each phone the student is known by, best first (main phone, WhatsApp, alternate,
// earlier numbers, phone-change log). A family member's number is left out.
const MATCH_VIA = ['phone', 'WhatsApp number', 'alternate number', 'earlier number', 'earlier number']

async function readSmsDb(tails) {
  const c = new pg.Client({ connectionString: process.env.SMS_DB_URL, connectionTimeoutMillis: 15000 })
  await c.connect()
  const D = (col) => `right(regexp_replace(COALESCE(${col}::text,''),'\\D','','g'),10)`
  try {
    const { rows } = await c.query(`
      WITH cand AS (
        SELECT ${D('phone')} AS t, patient_id, 0 AS pr, 'phone' AS via FROM onboarding.customers
        UNION ALL SELECT ${D('whatsapp_number')}, patient_id, 1, 'WhatsApp number' FROM onboarding.customers
        UNION ALL SELECT ${D('alt_phone')}, patient_id, 2, 'alternate number' FROM onboarding.customers
        UNION ALL SELECT right(m[1], 10), patient_id, 3, 'earlier number' FROM onboarding.customers,
                         regexp_matches(COALESCE(previous_phones::text, ''), '([0-9]{10,})', 'g') AS m
        UNION ALL SELECT ${D('old_phone')}, patient_id, 4, 'earlier number' FROM onboarding.customer_phone_history),
      pick AS (
        SELECT DISTINCT ON (k.t) k.t, k.patient_id, k.via FROM cand k JOIN onboarding.customers c ON c.patient_id = k.patient_id
         WHERE k.t = ANY($1::text[]) ORDER BY k.t, k.pr, c.updated_at DESC NULLS LAST)
      SELECT p.t AS phone_tail, p.via AS matched_via, ${D('c.phone')} AS sms_tail, c.patient_id,
             COALESCE(b.name, NULLIF(c.batch_name,'')) AS batch_name, b.batch_number, c.course, c.access_status,
             h.stage AS hc_stage, h.hc_name, h.tl_name AS hc_tl_name, h.l1_hc_name, h.track, h.assigned_hc_at AS hc_assigned_at,
             COALESCE(c.frozen, false) AS frozen, c.freeze_date::text AS freeze_date, NULLIF(trim(COALESCE(c.freeze_reason,'')),'') AS freeze_reason,
             NULLIF(trim(COALESCE(c.refund_reason,'')),'') AS refund_reason, c.source AS sms_source
        FROM pick p JOIN onboarding.customers c ON c.patient_id = p.patient_id
        LEFT JOIN onboarding.batches b ON b.id = c.batch_id
        LEFT JOIN onboarding.hc_leads h ON h.patient_id = c.patient_id`, [tails])
    const smsTails = [...oursMap(rows).keys()]
    const { rows: hist } = await c.query(`
      SELECT phone_tail AS t, COALESCE(NULLIF(trim(course_name),''),'Course') AS course,
             to_char((uploaded_at AT TIME ZONE 'Asia/Kolkata')::date, 'YYYY-MM-DD') AS d,
             max(NULLIF(regexp_replace(COALESCE(progress::text,''), '[^0-9.]', '', 'g'), '')::numeric)::float AS pct
        FROM onboarding.cc_progress
       WHERE phone_tail = ANY($1::text[]) AND uploaded_at >= '${HISTORY_FROM}'
       GROUP BY 1, 2, 3`, [smsTails])
    const { rows: pays } = await c.query(`
      SELECT 'l2:' || id AS id, phone_tail AS t, NULL AS pid, 'L2' AS kind, instalment_no, NULLIF(trim(utr),'') AS utr, amount::float,
             mode, payment_status AS status, payment_date::text, verified_by_name AS verified_by, verified_at, NULL AS refund_status
        FROM onboarding.l2_payments WHERE voided_at IS NULL AND COALESCE(is_duplicate, false) = false AND phone_tail = ANY($1::text[])
      UNION ALL
      SELECT 'l1:' || id, phone_tail, patient_id, 'L1', NULL, NULLIF(trim(utr),''), amount::float, mode, payment_status,
             payment_date::text, verified_by, verified_at, refund_status
        FROM onboarding.payments WHERE voided_at IS NULL AND (patient_id = ANY($2::text[]) OR phone_tail = ANY($1::text[]))`,
    [smsTails, rows.map((r) => r.patient_id)])
    return { rows, hist, pays }
  } finally { await c.end().catch(() => {}) }
}

// ── The API reader ───────────────────────────────────────────────────────────────
// The data API reads a table whole, 5,000 rows a page in primary-key order (no filter
// by phone). Six tables are 1–2 pages; cc_progress (1.78M rows, ~4 min) is boiled down
// page by page to our students' day-highest %, and skipped when its row count has not
// moved since the last full read in this process (SMS only adds rows on upload days).
let ccSeen = { count: null, at: 0 }
async function smsApi(path) {
  for (let i = 0; ; i++) {
    const r = await fetch(SMS_API_URL() + path, { headers: { 'x-api-key': process.env.SMS_API_KEY }, signal: AbortSignal.timeout(90000) })
    if (r.ok) return r.json()
    if ([429, 502, 503, 504].includes(r.status) && i < 6) { await new Promise((s) => setTimeout(s, 2000 * (i + 1))); continue }
    const body = await r.json().catch(() => ({}))
    throw new Error(`SMS API ${path.split('?')[0]} → ${r.status}${body.error ? ` ${body.error}` : ''}`)
  }
}
async function smsApiAll(table, onPage) {
  const keep = []; let cursor = null
  do {
    const p = await smsApi(`/tables/${table}?limit=5000${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`)
    if (onPage) onPage(p.data); else keep.push(...p.data)
    cursor = p.hasMore ? p.nextCursor : null
  } while (cursor)
  return keep
}

async function readSmsApi(tails) {
  const want = new Set(tails)
  const customers = await smsApiAll('customers')
  const batches = new Map((await smsApiAll('batches')).map((b) => [b.id, b]))
  const hc = new Map((await smsApiAll('hc_leads')).map((h) => [h.patient_id, h]))
  const phoneHist = await smsApiAll('customer_phone_history')
  const byPid = new Map(customers.map((c) => [c.patient_id, c]))
  const l2Pays = await smsApiAll('l2_payments')
  const l1Pays = await smsApiAll('payments')
  // SMS L2 onboarding record (one per student; the newest, deleted ones left out).
  const l2on = new Map()
  for (const o of await smsApiAll('l2_onboarding_leads')) {
    if (o.deleted_at) continue
    for (const k of [o.patient_id ? `p:${o.patient_id}` : null, phoneTail(o.phone) ? `t:${phoneTail(o.phone)}` : null].filter(Boolean)) {
      const cur = l2on.get(k)
      if (!cur || String(o.updated_at || '') > String(cur.updated_at || '')) l2on.set(k, o)
    }
  }

  // Same pick as the SQL: for each of our phones, the best-ranked number, then the most
  // recently updated SMS record.
  const best = new Map()
  const offer = (t, c, pr) => {
    if (!c || t.length !== 10 || !want.has(t)) return
    const cur = best.get(t)
    if (!cur || pr < cur.pr || (pr === cur.pr && String(c.updated_at || '') > String(cur.c.updated_at || ''))) best.set(t, { c, pr })
  }
  for (const c of customers) {
    offer(phoneTail(c.phone), c, 0); offer(phoneTail(c.whatsapp_number), c, 1); offer(phoneTail(c.alt_phone), c, 2)
    const prev = Array.isArray(c.previous_phones) ? c.previous_phones.join(',') : String(c.previous_phones ?? '')
    for (const m of prev.match(/[0-9]{10,}/g) || []) offer(m.slice(-10), c, 3)
  }
  for (const h of phoneHist) offer(phoneTail(h.old_phone), byPid.get(h.patient_id), 4)

  const blank = (v) => (String(v ?? '').trim() === '' ? null : String(v).trim())
  // SMS keeps a refund / freeze in FIVE places (the user's ask, 2026-11-24: "every
  // converted lead must show refund, else its current status"). Before, only the
  // customer's refund_reason / frozen were read and 5 refunds + 4 freezes were missed.
  const payMarks = new Map() // patient_id or tail → refund marks from its payments
  const markPay = (k, m) => { if (!k) return; const s = payMarks.get(k) || new Set(); s.add(m); payMarks.set(k, s) }
  for (const x of l1Pays) {
    if (x.voided_at) continue
    const ms = []
    if (/refund/i.test(x.payment_status || '')) ms.push('payment refunded')
    if (blank(x.refund_status)) ms.push(`payment refund ${String(x.refund_status).toLowerCase()}`)
    if (/refund/i.test(x.access_status || '')) ms.push('payment access set to refund')
    for (const m of ms) { markPay(x.patient_id && `p:${x.patient_id}`, m); markPay(phoneTail(x.phone) && `t:${phoneTail(x.phone)}`, m) }
  }
  const detailOf = (c, h, t) => {
    const o = l2on.get(`p:${c.patient_id}`) || l2on.get(`t:${t}`) || l2on.get(`t:${phoneTail(c.phone)}`)
    const refund = []; const freeze = []
    if (blank(c.refund_reason)) refund.push('refund reason filled')
    if (c.tab1_status === 'REFUND') refund.push('intro call closed as Refund')
    if (/refund/i.test(h?.active_status || '')) refund.push('health coach marked Refund')
    if (/refund/i.test(o?.status || '')) refund.push('L2 onboarding marked Refund')
    for (const k of [`p:${c.patient_id}`, `t:${t}`, `t:${phoneTail(c.phone)}`]) for (const m of payMarks.get(k) || []) if (!refund.includes(m)) refund.push(m)
    if (c.frozen) freeze.push('frozen')
    if (c.tab1_status === 'FROZEN') freeze.push('intro call closed as Frozen')
    if (/freeze|frozen/i.test(h?.active_status || '')) freeze.push('health coach marked Freeze')
    if (/frozen|freeze/i.test(o?.status || '')) freeze.push('L2 onboarding marked Frozen')
    return {
      refund, freeze,
      onboarding_status: blank(c.onboarding_status), intro_call: blank(c.tab1_status), second_call: blank(c.tab2_status),
      whatsapp_group: blank(c.group_join_status), community: blank(c.community_join_status), l2_stage: blank(c.l2_stage),
      kit: blank(c.kit_status), app_download: blank(c.app_download_status), lead_type: blank(c.lead_type),
      conversion_mode: blank(c.conversion_mode), payment_source: blank(c.payment_source), payment_amount: blank(c.payment_amount),
      payment_date: blank(c.payment_date), sales_done_by: blank(c.sales_done_by), registered_at: c.registered_at ?? null,
      unfreeze_date: blank(c.unfreeze_date) || blank(c.freeze_restart_date), coach_active_status: blank(h?.active_status),
      l2_onboarding: o ? {
        status: blank(o.status), l2_batch: blank(o.l2_batch_name), l1_batch: blank(o.l1_batch_name), payment_type: blank(o.payment_type),
        payment_amount: blank(o.payment_amount), payment_date: blank(o.payment_date), payment_status: blank(o.payment_status),
        caller: blank(o.caller_name), call_remark: blank(o.call_remark), escalation: blank(o.escalation_reason),
      } : null,
    }
  }
  const rows = [...best].map(([t, { c, pr }]) => {
    const b = batches.get(c.batch_id); const h = hc.get(c.patient_id)
    const det = detailOf(c, h, t)
    return {
      phone_tail: t, matched_via: MATCH_VIA[pr], sms_tail: phoneTail(c.phone), patient_id: c.patient_id,
      batch_name: b?.name ?? blank(c.batch_name), batch_number: b?.batch_number ?? null, course: c.course ?? null, access_status: c.access_status ?? null,
      hc_stage: h?.stage ?? null, hc_name: h?.hc_name ?? null, hc_tl_name: h?.tl_name ?? null, l1_hc_name: h?.l1_hc_name ?? null,
      track: h?.track ?? null, hc_assigned_at: h?.assigned_hc_at ?? null,
      // Any freeze / refund mark counts; refund outranks freeze on the pages.
      frozen: det.freeze.length > 0, freeze_date: c.freeze_date ?? null,
      freeze_reason: blank(c.freeze_reason) || (det.freeze.length ? `Marked in SMS: ${det.freeze.join(', ')}` : null),
      refund_reason: blank(c.refund_reason) || (det.refund.length ? `Marked in SMS: ${det.refund.join(', ')}` : null),
      sms_source: c.source ?? null, sms_detail: det,
    }
  })
  const smsTails = new Set(oursMap(rows).keys())
  const pids = new Set(rows.map((r) => r.patient_id))

  const pays = []
  for (const x of l2Pays) {
    if (x.voided_at || x.is_duplicate || !smsTails.has(x.phone_tail)) continue
    pays.push({ id: `l2:${x.id}`, t: x.phone_tail, pid: null, kind: 'L2', instalment_no: x.instalment_no ?? null, utr: blank(x.utr),
      amount: x.amount == null ? null : Number(x.amount), mode: x.mode ?? null, status: x.payment_status ?? null,
      payment_date: x.payment_date ?? null, verified_by: x.verified_by_name ?? null, verified_at: x.verified_at ?? null, refund_status: null })
  }
  for (const x of l1Pays) {
    if (x.voided_at || !(pids.has(x.patient_id) || smsTails.has(x.phone_tail))) continue
    pays.push({ id: `l1:${x.id}`, t: x.phone_tail, pid: x.patient_id, kind: 'L1', instalment_no: null, utr: blank(x.utr),
      amount: x.amount == null ? null : Number(x.amount), mode: x.mode ?? null, status: x.payment_status ?? null,
      payment_date: x.payment_date ?? null, verified_by: x.verified_by ?? null, verified_at: x.verified_at ?? null, refund_status: x.refund_status ?? null })
  }

  // Course % history — the heavy one. null = unchanged since the last full read: keep what we have.
  let hist = null
  const { data: { count } } = await smsApi('/tables/cc_progress/count')
  if (count !== ccSeen.count || Date.now() - ccSeen.at > 24 * 3600 * 1000) {
    const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' })
    const agg = new Map()
    status.phase = 'Reading SMS course %'; status.done = 0; status.total = count
    await smsApiAll('cc_progress', (page) => {
      status.done += page.length
      for (const r of page) {
        if (!smsTails.has(r.phone_tail) || !r.uploaded_at || r.uploaded_at < HISTORY_FROM) continue
        const pct = pctOf(r.progress); if (pct == null) continue
        const k = `${r.phone_tail}|${courseName(r.course_name)}|${day.format(new Date(r.uploaded_at))}`
        if (!(agg.get(k) >= pct)) agg.set(k, pct)
      }
    })
    hist = [...agg].map(([k, pct]) => { const [t, course, d] = k.split('|'); return { t, course, d, pct } })
    ccSeen = { count, at: Date.now() }
  }
  return { rows, hist, pays }
}

// Our phone (last 10) for every number a matched student is known by in SMS.
function oursMap(rows) {
  const toOurs = new Map()
  for (const r of rows) { toOurs.set(r.phone_tail, r.phone_tail); if (r.sms_tail?.length === 10 && !toOurs.has(r.sms_tail)) toOurs.set(r.sms_tail, r.phone_tail) }
  return toOurs
}

// One SMS write at a time: the 10-minute SMS job and the 3-hourly full sync both
// rewrite the sms_* tables, so each run waits for the one before it.
let smsChain = Promise.resolve()
export function syncSms(query, tails) {
  const run = smsChain.then(() => syncSmsNow(query, tails))
  smsChain = run.catch(() => {})
  return run
}

// SMS CRM only, every 10 minutes on the live server (the user's call, 2026-11-24:
// "run a 10-minute scheduler to update all from SMS CRM"): batch, coach, payments,
// refund / freeze marks and the whole SMS record for every converted student. The
// TagMango course-progress part stays on the 3-hourly full sync (it calls TagMango
// once per student). Skipped while a run is already going.
let smsJobBusy = false
export async function runSmsSync({ query, convertedSql = CONVERTED_SQL }) {
  if (!smsConfigured()) return { note: 'SMS CRM key not set' }
  if (smsJobBusy || status.running) return { note: 'skipped — a sync is already running' }
  smsJobBusy = true
  try {
    await ensureTmTables(query)
    const { rows } = await query(`SELECT DISTINCT ${TAIL_SQL()} AS t FROM leads WHERE ${convertedSql}
      AND COALESCE(batch_code,'') <> 'TEST' AND COALESCE(source,'') <> 'test'`)
    const tails = rows.map((r) => r.t).filter((t) => t.length === 10)
    const r = await syncSms(query, tails)
    status.inSms = r.matched
    const { rows: [c] } = await query(`SELECT count(*) FILTER (WHERE refund_reason IS NOT NULL)::int AS refunded,
      count(*) FILTER (WHERE frozen AND refund_reason IS NULL)::int AS frozen FROM sms_students`)
    return { note: `${r.matched} of ${tails.length} students in SMS · ${r.payments} payments · ${c.refunded} refunded · ${c.frozen} frozen`,
      counts: { students: tails.length, inSms: r.matched, payments: r.payments, refunded: c.refunded, frozen: c.frozen } }
  } finally { smsJobBusy = false }
}

async function syncSmsNow(query, tails) {
  const { rows, hist, pays } = await (smsSource() === 'api' ? readSmsApi : readSmsDb)(tails)
  await query(`DELETE FROM sms_students WHERE NOT (phone_tail = ANY($1::text[]))`, [rows.map((r) => r.phone_tail)])
  if (rows.length) await query(`INSERT INTO sms_students (phone_tail, patient_id, batch_name, batch_number, course, access_status,
      hc_stage, hc_name, hc_tl_name, l1_hc_name, track, hc_assigned_at, matched_via, frozen, freeze_date, freeze_reason,
      refund_reason, sms_source, sms_detail, synced_at)
    SELECT x.phone_tail, x.patient_id, x.batch_name, x.batch_number, x.course, x.access_status, x.hc_stage, x.hc_name,
           x.hc_tl_name, x.l1_hc_name, x.track, x.hc_assigned_at, x.matched_via, x.frozen, x.freeze_date, x.freeze_reason,
           x.refund_reason, x.sms_source, x.sms_detail, now()
      FROM jsonb_to_recordset($1::jsonb) AS x(phone_tail text, patient_id text, batch_name text, batch_number int, course text,
           access_status text, hc_stage text, hc_name text, hc_tl_name text, l1_hc_name text, track text, hc_assigned_at timestamptz,
           matched_via text, frozen boolean, freeze_date text, freeze_reason text, refund_reason text, sms_source text, sms_detail jsonb)
    ON CONFLICT (phone_tail) DO UPDATE SET patient_id = EXCLUDED.patient_id, batch_name = EXCLUDED.batch_name,
      batch_number = EXCLUDED.batch_number, course = EXCLUDED.course, access_status = EXCLUDED.access_status,
      hc_stage = EXCLUDED.hc_stage, hc_name = EXCLUDED.hc_name, hc_tl_name = EXCLUDED.hc_tl_name, l1_hc_name = EXCLUDED.l1_hc_name,
      track = EXCLUDED.track, hc_assigned_at = EXCLUDED.hc_assigned_at, matched_via = EXCLUDED.matched_via,
      frozen = EXCLUDED.frozen, freeze_date = EXCLUDED.freeze_date, freeze_reason = EXCLUDED.freeze_reason,
      refund_reason = EXCLUDED.refund_reason, sms_source = EXCLUDED.sms_source, sms_detail = EXCLUDED.sms_detail, synced_at = now()`, [JSON.stringify(rows)])

  // Course % history since August: SMS keeps every TagMango course-% upload in
  // onboarding.cc_progress. One row per student × course × upload day (the day's
  // highest %), kept under our phone.
  const toOurs = oursMap(rows)
  let histCount = null
  if (hist) {
    const hmap = new Map()
    for (const h of hist) {
      if (h.pct == null) continue
      const ours = toOurs.get(h.t)
      if (!ours) continue
      const k = `${ours}|${h.course}|${h.d}`
      const prev = hmap.get(k)
      if (!prev || h.pct > prev.pct) hmap.set(k, { phone_tail: ours, course: h.course, snap_date: h.d, pct: Math.min(100, h.pct) })
    }
    await query(`DELETE FROM sms_cc_history WHERE phone_tail = ANY($1::text[])`, [tails])
    const all = [...hmap.values()]
    for (let i = 0; i < all.length; i += 5000) {
      await query(`INSERT INTO sms_cc_history (phone_tail, course, snap_date, pct)
        SELECT x.phone_tail, x.course, x.snap_date::date, x.pct FROM jsonb_to_recordset($1::jsonb)
          AS x(phone_tail text, course text, snap_date text, pct numeric)
        ON CONFLICT (phone_tail, course, snap_date) DO UPDATE SET pct = EXCLUDED.pct`, [JSON.stringify(all.slice(i, i + 5000))])
    }
    histCount = all.length
  }

  // Payments the SMS accounts team recorded (the Accounts dashboard checks the coach's
  // entry against these): payments (by patient or phone) + l2_payments (EMI /
  // instalments, by phone). Voided rows are left out. The same UTR twice for one
  // student is kept once (L2 copy wins).
  const byPid = new Map(rows.map((r) => [r.patient_id, r.phone_tail]))
  const seenUtr = new Set(); const payRows = []
  for (const x of pays.sort((a, b) => (a.kind === 'L2' ? 0 : 1) - (b.kind === 'L2' ? 0 : 1))) {
    const ours = (x.pid && byPid.get(x.pid)) || toOurs.get(x.t)
    if (!ours) continue
    const key = x.utr ? `${ours}|${x.utr.toUpperCase()}` : null
    if (key && seenUtr.has(key)) continue
    if (key) seenUtr.add(key)
    payRows.push({ ...x, phone_tail: ours })
  }
  await query(`DELETE FROM sms_payments WHERE phone_tail = ANY($1::text[])`, [tails])
  for (let i = 0; i < payRows.length; i += 3000) {
    await query(`INSERT INTO sms_payments (id, phone_tail, kind, instalment_no, utr, amount, mode, status, payment_date, verified_by,
        verified_at, refund_status, synced_at)
      SELECT x.id, x.phone_tail, x.kind, x.instalment_no, x.utr, x.amount, x.mode, x.status, x.payment_date::date, x.verified_by,
             x.verified_at, x.refund_status, now()
        FROM jsonb_to_recordset($1::jsonb) AS x(id text, phone_tail text, kind text, instalment_no int, utr text, amount numeric,
             mode text, status text, payment_date text, verified_by text, verified_at timestamptz, refund_status text)
      ON CONFLICT (id) DO NOTHING`, [JSON.stringify(payRows.slice(i, i + 3000))])
  }
  return { via: smsSource(), matched: rows.length, history: histCount, payments: payRows.length }
}

// convertedSql = the app-wide converted rule; runs everything once, never twice at a time.
export async function runTmSync({ query, convertedSql = CONVERTED_SQL }) {
  if (!tmConfigured()) return { skipped: 'TAGMANGO_API_KEY / TAGMANGO_HOST not set' }
  if (status.running) return { skipped: 'a sync is already running' }
  Object.assign(status, { running: true, phase: 'Finding students', done: 0, total: 0, startedAt: new Date().toISOString(),
    finishedAt: null, errors: 0, lastError: null, note: null })
  const day = todayIst()
  try {
    await ensureTmTables(query)
    const { rows: leads } = await query(`
      SELECT DISTINCT ON (tail) tail, email FROM (
        SELECT ${TAIL_SQL()} AS tail, NULLIF(trim(email),'') AS email, registered_at FROM leads
         WHERE ${convertedSql} AND COALESCE(batch_code,'') <> 'TEST' AND COALESCE(source,'') <> 'test') x
       WHERE length(tail) = 10 ORDER BY tail, (email IS NULL), registered_at DESC`)
    status.students = leads.length
    // 0. SMS CRM: batch, health coach, payments, course % history (API key, else DB login).
    if (smsConfigured()) {
      status.phase = 'Reading SMS CRM'
      try { status.inSms = (await syncSms(query, leads.map((l) => l.tail))).matched } catch (e) { status.errors++; status.lastError = `SMS CRM: ${e.message}` }
    }
    // 1. Look up students we have not matched (unmatched ones are retried once a day).
    const { rows: known } = await query(`SELECT phone_tail, tm_user_id, looked_up_at FROM tm_students`)
    const kmap = new Map(known.map((k) => [k.phone_tail, k]))
    const toFind = leads.filter((l) => { const k = kmap.get(l.tail); return !k || (!k.tm_user_id && Date.now() - new Date(k.looked_up_at) > 20 * 3600 * 1000) })
    status.phase = 'Matching leads to TagMango'; status.total = toFind.length
    await pool(toFind, 3, async (l) => {
      try {
        const hit = await lookup(l.tail, l.email)
        await query(`INSERT INTO tm_students (phone_tail, tm_user_id, tm_name, tm_email, matched_by, looked_up_at)
          VALUES ($1,$2,$3,$4,$5, now())
          ON CONFLICT (phone_tail) DO UPDATE SET tm_user_id = EXCLUDED.tm_user_id, tm_name = EXCLUDED.tm_name,
            tm_email = EXCLUDED.tm_email, matched_by = EXCLUDED.matched_by, looked_up_at = now()`,
        [l.tail, hit?.u?._id || null, hit?.u?.name || null, hit?.u?.email || null, hit?.by || null])
      } catch (e) { status.errors++; status.lastError = e.message }
      status.done++
    })
    // 2. Progress + subscriptions for every matched converted student.
    const tails = leads.map((l) => l.tail)
    const { rows: students } = await query(`SELECT phone_tail, tm_user_id, synced_at FROM tm_students
      WHERE tm_user_id IS NOT NULL AND phone_tail = ANY($1::text[])`, [tails])
    status.matched = students.length
    status.phase = 'Reading course progress'; status.done = 0; status.total = students.length
    await pool(students, 4, async (s) => {
      try { await syncStudent(query, s, day) } catch (e) {
        status.errors++; status.lastError = e.message
        await query(`UPDATE tm_students SET sync_error = $2 WHERE phone_tail = $1`, [s.phone_tail, String(e.message).slice(0, 300)]).catch(() => {})
      }
      status.done++
    })
    // 3. Payments.
    status.phase = 'Reading payments'
    try { await syncTransactions(query, students) } catch (e) { status.errors++; status.lastError = e.message }
    status.note = `${students.length} of ${leads.length} converted students found on TagMango${status.inSms != null ? `, ${status.inSms} in SMS CRM` : ''}`
    return { note: status.note + (status.errors ? ` · ${status.errors} errors` : ''),
      counts: { Students: leads.length, 'On TagMango': students.length, Errors: status.errors } }
  } finally {
    Object.assign(status, { running: false, phase: 'idle', finishedAt: new Date().toISOString() })
  }
}
