// Accounts + Operations pages (the user's call, 2026-11-20) — data comes from the
// TagMango copy in our own tables (lib/tagmango.js) joined to the CRM's converted leads.
//
// GET  /accounts?from&to          converted leads paid in the dates (IST payment day),
//                                 the coach's entry next to their TagMango access + payments
// POST /accounts/check            { tail, state: 'verified' | 'issue' | null, note }
// GET  /operations                every converted student: SMS batch + after-access coach, course progress
// GET  /operations/student/:tail  one student: courses, chapters, daily watching, access, payments
// GET  /tagmango/status, POST /tagmango/sync — sync state / start a sync now

import { ensureTmTables, runTmSync, tmSyncStatus, TAIL_SQL } from '../lib/tagmango.js'

const ymd = (s) => (/^\d{4}-\d{2}-\d{2}$/.test(String(s || '')) ? String(s) : null)
const NOT_TEST = `COALESCE(batch_code,'') <> 'TEST' AND COALESCE(source,'') <> 'test'`
// Memberships that count as "course access given".
const ACTIVE_SUB = `status IN ('active','manualactive','authenticated','completed','partpaid')`

function canPage(req, page) {
  if (req.role !== 'admin') return false
  if (!req.userId) return true // super admin
  const p = req.pages
  if (Array.isArray(p)) return p.includes(page)
  return Boolean(p && p[page] && p[page].view)
}

export function registerTmPages(router, { query, ah, LEAD_CONVERTED, CONV_AT, revenueSql, hcPayDay, payEntries }) {
  const CONV_DAY = `(${CONV_AT} AT TIME ZONE 'Asia/Kolkata')::date`
  const who = async (req) => (req.userId
    ? (await query(`SELECT name FROM users WHERE id = $1`, [req.userId])).rows[0]?.name || `User ${req.userId}`
    : 'Admin')
  const guard = (page) => (req, res, next) => (canPage(req, page) ? next() : res.status(403).json({ error: `No access to ${page}` }))
  const either = (req, res, next) => (canPage(req, 'accounts') || canPage(req, 'operations') ? next() : res.status(403).json({ error: 'No access' }))

  // The latest lead row per person (phone last 10) among converted leads.
  const convertedLeads = (extra = '') => `
    SELECT DISTINCT ON (tail) * FROM (
      SELECT ${TAIL_SQL()} AS tail, name, phone, email, hc_user_id, registered_at,
             hc_data->>'level' AS level, hc_data->>'payment_mode' AS mode, NULLIF(hc_data->>'emi_mode','') AS emi,
             ${revenueSql()} AS amount, ${CONV_AT} AS conv_at, ${CONV_DAY} AS conv_day,
             -- Our own CRM's refund (approved = hc_data.refund; filed, waiting = refund_pending)
             -- and the sale details the student panel shows.
             hc_data->'refund' AS crm_refund, hc_data->'refund_pending' AS crm_refund_req,
             hc_data->>'course_amount' AS course_amount, hc_data->>'paid_amount' AS paid_amount,
             hc_data->>'payment_date' AS pay_date, hc_data->'payments' AS pay_entries,
             COALESCE(hc_data->>'conv_pending','') = 'true' AS conv_pending, hc_data->>'consult_date' AS consult_date
        FROM leads WHERE ${LEAD_CONVERTED} AND ${NOT_TEST} ${extra}) x
     WHERE length(tail) = 10 ORDER BY tail, conv_at DESC`

  router.get('/tagmango/status', either, ah(async (_req, res) => {
    await ensureTmTables(query)
    const { rows: [r] } = await query(`SELECT count(*)::int AS students, count(tm_user_id)::int AS matched,
      max(synced_at) AS last_synced, (SELECT count(*)::int FROM sms_students) AS in_sms,
      (SELECT max(synced_at) FROM sms_students) AS sms_synced FROM tm_students`)
    res.json({ ...tmSyncStatus(), ...r })
  }))

  router.post('/tagmango/sync', either, ah(async (_req, res) => {
    const st = tmSyncStatus()
    if (!st.configured) return res.status(400).json({ error: 'TagMango key is not set on this server' })
    if (!st.running) runTmSync({ query, convertedSql: LEAD_CONVERTED }).catch((e) => console.error('[tagmango] sync failed:', e.message)) // eslint-disable-line no-console
    res.json({ ...tmSyncStatus(), running: true })
  }))

  // ---- Accounts --------------------------------------------------------------
  router.get('/accounts', guard('accounts'), ah(async (req, res) => {
    await ensureTmTables(query)
    const from = ymd(req.query?.from); const to = ymd(req.query?.to)
    const params = []
    let extra = ''
    if (from && to) { params.push(from, to); extra = `AND ${CONV_DAY} BETWEEN $1::date AND $2::date` }
    const { rows } = await query(`
      WITH l AS (${convertedLeads(extra)})
      SELECT l.tail, l.name, l.phone, l.email, l.level, l.mode, l.emi, l.amount::float AS amount, l.conv_at,
             to_char(l.conv_day, 'YYYY-MM-DD') AS conv_day,
             (sm.phone_tail IS NOT NULL) AS in_sms, sm.batch_name AS batch, sm.refund_reason, COALESCE(sm.frozen, false) AS frozen,
             (SELECT COALESCE(json_agg(json_build_object('kind', kind, 'no', instalment_no, 'utr', utr, 'amount', amount::float,
                       'mode', mode, 'status', status, 'date', to_char(payment_date, 'YYYY-MM-DD'), 'by', verified_by,
                       'refund', refund_status) ORDER BY payment_date, kind), '[]')
                FROM sms_payments WHERE phone_tail = l.tail) AS sms_pays,
             u.name AS coach, s.tm_user_id, s.tm_name, s.matched_by, s.looked_up_at, s.synced_at, s.last_login_at,
             c.state AS check_state, c.note AS check_note, c.checked_by, c.checked_at,
             (SELECT COALESCE(json_agg(json_build_object('title', mango_title, 'status', status,
                       'active', ${ACTIVE_SUB}, 'since', subscribed_at, 'until', expired_at) ORDER BY subscribed_at DESC NULLS LAST), '[]')
                FROM tm_subscriptions WHERE phone_tail = l.tail) AS subs,
             (SELECT COALESCE(json_agg(json_build_object('title', mango_title, 'status', status, 'amount', amount,
                       'gst', gst, 'cycle', cycle, 'at', occurred_at, 'refunded', refunded, 'id', txn_id) ORDER BY occurred_at DESC), '[]')
                FROM tm_transactions WHERE phone_tail = l.tail) AS txns
        FROM l
        LEFT JOIN users u ON u.id = l.hc_user_id
        LEFT JOIN tm_students s ON s.phone_tail = l.tail
        LEFT JOIN tm_account_checks c ON c.phone_tail = l.tail
        LEFT JOIN sms_students sm ON sm.phone_tail = l.tail
       ORDER BY l.conv_at DESC`, params)
    res.json({ rows, sync: tmSyncStatus() })
  }))

  // ---- Accounts: one row per payment the health coach entered (2026-11-23) ----
  // A full / EMI sale = one payment; a partial sale = each of its payment entries
  // (the 2nd, 3rd … too). "Verified" = a payment the SMS CRM accounts team verified
  // for that student: amount within ₹100 (an EMI may be up to 10% lower — the
  // provider's fee), dated 15 days before to 30 days after; each SMS payment is
  // used for one entry only.
  router.get('/accounts/payments', guard('accounts'), ah(async (req, res) => {
    await ensureTmTables(query)
    const from = ymd(req.query?.from); const to = ymd(req.query?.to)
    const { rows: leads } = await query(`
      SELECT ${TAIL_SQL('l.')} AS tail, l.phone, l.name, l.hc_data, u.name AS coach
        FROM leads l LEFT JOIN users u ON u.id = l.hc_user_id
       WHERE l.hc_status = 'done' AND lower(COALESCE(l.hc_data->>'status','')) IN ('paid','refunded')
         AND COALESCE(l.batch_code,'') <> 'TEST' AND COALESCE(l.source,'') <> 'test'`)
    const money = (x) => { const m = String(x ?? '').replace(/,/g, '').match(/\d+(?:\.\d+)?/); return m ? Number(m[0]) : 0 }
    const out = []
    for (const l of leads) {
      const hd = l.hc_data || {}
      const mode = String(hd.payment_mode || '').toLowerCase()
      const list = payEntries(hd)
      const entries = list.length
        ? list.map((p, i) => ({ amount: money(p.amount), day: hcPayDay(p.date), no: i + 1, of: list.length }))
        : [{ amount: money(hd.paid_amount), day: hcPayDay(hd.payment_date), no: 1, of: 1 }]
      for (const e of entries) {
        if (!e.amount || !e.day) continue
        out.push({ key: `${l.phone}|${e.no}`, tail: l.tail, phone: l.phone, name: l.name, coach: l.coach,
          level: hd.level || '', mode, emi: mode === 'emi' ? (hd.emi_mode || '') : '', no: e.no, of: e.of,
          partial: mode.startsWith('partial'), amount: e.amount, day: e.day })
      }
    }
    // Match against SMS for EVERY entry of a student (not just the dates shown), so a
    // payment shown today can't take the SMS payment that belongs to an older one.
    const tails = [...new Set(out.map((r) => r.tail).filter((t) => t && t.length === 10))]
    const { rows: sms } = tails.length ? await query(`
      SELECT id, phone_tail, amount::float AS amount, to_char(payment_date,'YYYY-MM-DD') AS day, mode, utr, verified_by
        FROM sms_payments WHERE status = 'Verified' AND phone_tail = ANY($1::text[]) AND payment_date IS NOT NULL`, [tails]) : { rows: [] }
    const smsBy = new Map()
    for (const p of sms) (smsBy.get(p.phone_tail) || smsBy.set(p.phone_tail, []).get(p.phone_tail)).push(p)
    const DAY = 86400000
    const byTail = new Map()
    for (const r of out) (byTail.get(r.tail) || byTail.set(r.tail, []).get(r.tail)).push(r)
    for (const [tail, rs] of byTail) {
      const pool = [...(smsBy.get(tail) || [])]
      for (const r of rs.sort((a, b) => a.day.localeCompare(b.day))) {
        let best = -1; let bestGap = Infinity
        pool.forEach((p, i) => {
          const amtOk = Math.abs(p.amount - r.amount) <= 100 || (r.mode === 'emi' && p.amount < r.amount && p.amount >= r.amount * 0.9)
          const gap = (Date.parse(p.day) - Date.parse(r.day)) / DAY
          if (amtOk && gap >= -15 && gap <= 30 && Math.abs(gap) < bestGap) { best = i; bestGap = Math.abs(gap) }
        })
        if (best >= 0) {
          const [p] = pool.splice(best, 1)
          r.verified = { amount: p.amount, day: p.day, mode: p.mode, utr: p.utr, by: p.verified_by }
        } else r.verified = null
      }
    }
    const rows = out.filter((r) => (!from || r.day >= from) && (!to || r.day <= to))
      .sort((a, b) => b.day.localeCompare(a.day) || String(a.name || '').localeCompare(String(b.name || '')))
    const { rows: [st] } = await query(`SELECT max(synced_at) AS sms_synced FROM sms_payments`)
    res.json({ rows, smsSynced: st?.sms_synced || null })
  }))

  router.post('/accounts/check', guard('accounts'), ah(async (req, res) => {
    await ensureTmTables(query)
    const tail = String(req.body?.tail || '').replace(/\D/g, '').slice(-10)
    const state = ['verified', 'issue'].includes(req.body?.state) ? req.body.state : null
    if (tail.length !== 10) return res.status(400).json({ error: 'Bad phone' })
    if (!state) { await query(`DELETE FROM tm_account_checks WHERE phone_tail = $1`, [tail]); return res.json({ ok: true }) }
    const by = await who(req)
    const { rows: [r] } = await query(`INSERT INTO tm_account_checks (phone_tail, state, note, checked_by, checked_at)
      VALUES ($1,$2,$3,$4, now()) ON CONFLICT (phone_tail) DO UPDATE SET state = EXCLUDED.state, note = EXCLUDED.note,
      checked_by = EXCLUDED.checked_by, checked_at = now() RETURNING *`, [tail, state, String(req.body?.note || '').slice(0, 500) || null, by])
    res.json({ ok: true, check: r })
  }))

  // ---- Operations ------------------------------------------------------------
  // Students status — the SAME rule as statusOf in OperationsPage.jsx (keep both in step).
  const opsStatus = (r, today) => {
    const now = Date.now(), DAY3 = 3 * 86400000
    if (r.refunded) return 'refunded'
    if (r.frozen) return 'frozen'
    if (!r.tm_user_id) return r.looked_up_at ? 'noacc' : 'waiting'
    if (!r.synced_at) return 'waiting'
    if (!r.started) return now - new Date(r.conv_at) < DAY3 ? 'new' : 'notstarted'
    if (Number(r.daily?.[today]) > 0) return 'today'
    if (r.enrolled && r.completed >= r.started && r.avg_pct >= 100) return 'done'
    const watchedSincePaid = r.last_activity && new Date(r.last_activity) >= new Date(r.conv_at)
    if (now - new Date(r.conv_at) < DAY3 && !watchedSincePaid) return 'new'
    if (!r.last_activity || now - new Date(r.last_activity) > DAY3) return 'behind'
    return 'on'
  }
  const NO_BATCH = '__none__'

  // No ?limit → every student (the Operation Board's cards need them all).
  // ?limit=&offset= (+ batch, coach, level, stat, q) → one page for the Students
  // table (2026-11-23), with the batch tiles and coach list worked out here.
  router.get('/operations', guard('operations'), ah(async (req, res) => {
    await ensureTmTables(query)
    const { rows } = await query(`
      WITH l AS (${convertedLeads()}),
      latest AS (
        SELECT DISTINCT ON (phone_tail, course_id) phone_tail, course_id, pct, status, last_activity_at
          FROM tm_course_daily ORDER BY phone_tail, course_id, snap_date DESC),
      agg AS (
        SELECT phone_tail, count(*)::int AS enrolled, count(*) FILTER (WHERE pct > 0)::int AS started,
               count(*) FILTER (WHERE pct >= 100)::int AS completed,
               round(avg(pct) FILTER (WHERE pct > 0), 1)::float AS avg_pct, max(last_activity_at) AS last_activity
          FROM latest GROUP BY 1),
      gains AS (
        SELECT phone_tail, snap_date, sum(GREATEST(pct - prev, 0))::float AS gained FROM (
          SELECT phone_tail, snap_date, pct, lag(pct) OVER (PARTITION BY phone_tail, course_id ORDER BY snap_date) AS prev
            FROM tm_course_daily WHERE snap_date >= (now() AT TIME ZONE 'Asia/Kolkata')::date - 15) d
         WHERE prev IS NOT NULL GROUP BY 1, 2)
      SELECT l.tail, l.name, l.phone, l.level, l.conv_at, u.name AS sales_coach,
             sm.batch_name AS batch, sm.batch_number, sm.hc_name AS coach, sm.hc_tl_name AS coach_tl, sm.track, sm.course AS sms_course,
             (sm.phone_tail IS NOT NULL) AS in_sms, sm.synced_at AS sms_synced_at, sm.matched_via,
             COALESCE(sm.frozen, false) AS frozen, (sm.refund_reason IS NOT NULL OR l.crm_refund IS NOT NULL) AS refunded,
             s.tm_user_id, s.looked_up_at, s.synced_at, s.last_login_at,
             a.enrolled, a.started, a.completed, a.avg_pct, a.last_activity,
             (SELECT COALESCE(json_object_agg(to_char(snap_date,'YYYY-MM-DD'), round(gained::numeric, 1)), '{}')
                FROM gains g WHERE g.phone_tail = l.tail) AS daily
        FROM l
        LEFT JOIN users u ON u.id = l.hc_user_id
        LEFT JOIN sms_students sm ON sm.phone_tail = l.tail
        LEFT JOIN tm_students s ON s.phone_tail = l.tail
        LEFT JOIN agg a ON a.phone_tail = l.tail
       ORDER BY l.conv_at DESC`)
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date())
    if (req.query.limit == null) return res.json({ rows, today, sync: tmSyncStatus() })

    const limit = Math.min(200, Math.max(1, parseInt(req.query.limit, 10) || 50))
    const offset = Math.max(0, parseInt(req.query.offset, 10) || 0)
    const batch = String(req.query.batch || 'all'), coach = String(req.query.coach || ''), level = String(req.query.level || '')
    const stat = String(req.query.stat || ''), qs = String(req.query.q || '').trim().toLowerCase(), digits = qs.replace(/\D/g, '')
    for (const r of rows) r.st = opsStatus(r, today)
    // Batch tiles: every student (filters don't change them — same as before).
    const bm = new Map()
    for (const r of rows) {
      const k = r.batch || NO_BATCH
      const t = bm.get(k) || { batch: k, n: 0, sum: 0, cnt: 0, no: r.batch_number ?? -1 }
      t.n++; if (r.avg_pct != null) { t.sum += r.avg_pct; t.cnt++ }
      bm.set(k, t)
    }
    const batches = [...bm.values()]
      .sort((x, y) => (x.batch === NO_BATCH) - (y.batch === NO_BATCH) || y.no - x.no || x.batch.localeCompare(y.batch))
      .map((t) => ({ batch: t.batch, n: t.n, avg: t.cnt ? Math.round(t.sum / t.cnt) : null }))
    const coaches = [...new Set(rows.map((r) => r.coach).filter(Boolean))].sort()
    const hit = rows.filter((r) => (batch === 'all' || (r.batch || NO_BATCH) === batch)
      && (!coach || r.coach === coach) && (!level || r.level === level) && (!stat || r.st === stat)
      && (!qs || String(r.name || '').toLowerCase().includes(qs) || (digits.length >= 3 && String(r.phone || '').includes(digits))))
    res.json({ rows: hit.slice(offset, offset + limit), total: hit.length, all: rows.length, batches, coaches, today, sync: tmSyncStatus() })
  }))

  router.get('/operations/student/:tail', guard('operations'), ah(async (req, res) => {
    await ensureTmTables(query)
    const tail = String(req.params.tail || '').replace(/\D/g, '').slice(-10)
    const { rows: [lead] } = await query(`
      WITH l AS (${convertedLeads(`AND ${TAIL_SQL()} = $1`)})
      SELECT l.*, l.amount::float AS amount, u.name AS sales_coach, sm.batch_name AS batch, sm.batch_number, sm.hc_name AS coach,
             sm.hc_tl_name AS coach_tl, sm.l1_hc_name AS l1_coach, sm.track, sm.course AS sms_course, sm.access_status AS sms_access,
             sm.hc_assigned_at, (sm.phone_tail IS NOT NULL) AS in_sms, sm.matched_via, sm.sms_source,
             COALESCE(sm.frozen, false) AS frozen, sm.freeze_date, sm.freeze_reason, sm.refund_reason, sm.sms_detail, sm.synced_at AS sms_synced_at,
             (sm.refund_reason IS NOT NULL OR l.crm_refund IS NOT NULL) AS refunded,
             s.tm_user_id, s.tm_name, s.tm_email,
             s.matched_by, s.courses_enrolled, s.courses_completed, s.last_login_at, s.watch_seconds::float AS watch_seconds, s.synced_at
        FROM l LEFT JOIN users u ON u.id = l.hc_user_id LEFT JOIN sms_students sm ON sm.phone_tail = l.tail
        LEFT JOIN tm_students s ON s.phone_tail = l.tail`, [tail])
    if (!lead) return res.status(404).json({ error: 'Not a converted student' })
    const [courses, chapters, daily, subs, txns, smsHist, smsPays] = await Promise.all([
      query(`SELECT DISTINCT ON (course_id) course_id, course_title, pct::float, status, started_at, completed_at,
               last_activity_at, watch_seconds::float FROM tm_course_daily WHERE phone_tail = $1
             ORDER BY course_id, snap_date DESC`, [tail]),
      query(`SELECT course_id, chapter_id, module_title, chapter_title, ord, pct::float, status FROM tm_chapters
              WHERE phone_tail = $1 ORDER BY course_id, ord`, [tail]),
      query(`SELECT to_char(snap_date,'YYYY-MM-DD') AS day, course_id, GREATEST(pct - prev, 0)::float AS gained FROM (
               SELECT snap_date, course_id, pct, lag(pct) OVER (PARTITION BY course_id ORDER BY snap_date) AS prev
                 FROM tm_course_daily WHERE phone_tail = $1) d WHERE prev IS NOT NULL AND pct > prev
              AND snap_date >= (now() AT TIME ZONE 'Asia/Kolkata')::date - 30 ORDER BY 1`, [tail]),
      query(`SELECT mango_title AS title, status, ${ACTIVE_SUB} AS active, subscribed_at AS since, expired_at AS until
               FROM tm_subscriptions WHERE phone_tail = $1 ORDER BY subscribed_at DESC NULLS LAST`, [tail]),
      query(`SELECT mango_title AS title, status, amount::float, cycle, occurred_at AS at, refunded FROM tm_transactions
              WHERE phone_tail = $1 ORDER BY occurred_at DESC`, [tail]),
      // SMS CRM's course-% uploads since August (sms_cc_history), oldest first.
      query(`SELECT course, to_char(snap_date,'YYYY-MM-DD') AS day, pct::float FROM sms_cc_history
              WHERE phone_tail = $1 ORDER BY course, snap_date`, [tail]),
      // Every payment SMS CRM holds for the student (L1 + L2, voided / duplicates left out).
      query(`SELECT kind, instalment_no AS no, utr, amount::float, mode, status, to_char(payment_date,'YYYY-MM-DD') AS date,
               verified_by AS by, verified_at, refund_status AS refund FROM sms_payments
              WHERE phone_tail = $1 ORDER BY payment_date NULLS LAST, kind`, [tail]),
    ])
    const chByCourse = {}
    for (const c of chapters.rows) (chByCourse[c.course_id] ||= []).push(c)
    const { rows: chDays } = await query(`SELECT to_char(snap_date,'YYYY-MM-DD') AS day, chapter_id, gained::float
      FROM tm_chapter_changes WHERE phone_tail = $1 AND snap_date >= (now() AT TIME ZONE 'Asia/Kolkata')::date - 30`, [tail])
    res.json({
      lead,
      courses: courses.rows.sort((a, b) => (b.last_activity_at ? new Date(b.last_activity_at) : 0) - (a.last_activity_at ? new Date(a.last_activity_at) : 0))
        .map((c) => ({ ...c, chapters: chByCourse[c.course_id] || [] })),
      daily: daily.rows, chapterDays: chDays, subs: subs.rows, txns: txns.rows, smsHistory: smsHist.rows, smsPays: smsPays.rows,
      payEntries: payEntries({ payments: lead.pay_entries, payment_mode: lead.mode, paid_amount: lead.paid_amount, payment_date: lead.pay_date }),
    })
  }))
}
