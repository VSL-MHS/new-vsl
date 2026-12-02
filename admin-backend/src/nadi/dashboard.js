// ============================================================
// NADI Dashboard Module API v1 — the calculations.
//
// VSL computes its own aggregate numbers for NADI (the MHS CEO / operations
// dashboard) instead of NADI downloading the raw tables through /api/v1.
// Everything returned is a count, a rupee total, a rate or a label (source,
// campaign, call status, note outcome). No lead name, phone, e-mail, address,
// hc_data (other than three fields read inside the calculation), recording,
// note text, gateway id or click id is ever selected into a response.
//
// The rules are ported from NADI's own code so the numbers match its pages
// until NADI switches over (Mhs-nadi backend/src/vsl/aggregate.js overview(),
// vsl/live.js vslMatrixTotals / vslFunnelLive):
//   real lead  = NOT (source = 'test' OR batch_code = 'TEST'), no funnel filter
//   leads/paid = by registration IST day
//   converted  = converted flag OR hc_data.status 'paid' (trimmed, any case),
//                with a coach-typed paid amount > 0, by the coach payment day
//                (hc_data.payment_date, else hc_data.converted_date)
//   payments   = payments rows over Rs 1 (amount is rupees), by created_at day
//   ad spend   = meta_ad_daily rows by day
// All days are IST calendar days. Percentages are 0-100 (12.5, not 0.125).
//
// Read-only: every query runs inside ONE `BEGIN READ ONLY` transaction with a
// 5 s statement timeout on a single pooled client (see withReadOnly), each
// section behind a SAVEPOINT so one failing section gives nulls + a warning
// instead of failing the whole response.
// ============================================================

const IST_MS = 5.5 * 60 * 60 * 1000
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/
export const MAX_RANGE_DAYS = 366
export const STALE_ADS_HOURS = 36

// ---------- dates ----------

// IST calendar day (YYYY-MM-DD) of a timestamp / ISO string / Date. Same as
// NADI's istDay().
export function istDay(ts) {
  if (!ts) return null
  const t = ts instanceof Date ? ts.getTime() : Date.parse(ts)
  return Number.isNaN(t) ? null : new Date(t + IST_MS).toISOString().slice(0, 10)
}
export const istToday = (now = new Date()) => istDay(now)

// A real calendar date in YYYY-MM-DD form (rejects 2026-02-30).
export function isDay(s) {
  if (typeof s !== 'string' || !DAY_RE.test(s)) return false
  const d = new Date(`${s}T00:00:00Z`)
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s
}
export function addDays(day, n) {
  const d = new Date(`${day}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}
export const daysInclusive = (from, to) =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000) + 1
export function eachDay(from, to) {
  const out = []
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d)
  return out
}

export class BadRequest extends Error {}

// Query → { from, to } (IST days, inclusive). Rules of the contract:
//   neither given  → first of this month .. today
//   only date_from → date_from .. today
//   only date_to   → first of date_to's month .. date_to
// Unknown parameters and malformed dates are a 400.
export function resolveRange(q = {}, now = new Date()) {
  for (const k of Object.keys(q)) {
    if (k !== 'date_from' && k !== 'date_to') throw new BadRequest(`unknown parameter: ${k}`)
  }
  const one = (v, name) => {
    if (v === undefined) return null
    if (Array.isArray(v) || !isDay(v)) throw new BadRequest(`${name} must be a date YYYY-MM-DD`)
    return v
  }
  let from = one(q.date_from, 'date_from')
  let to = one(q.date_to, 'date_to')
  const today = istToday(now)
  if (!from && !to) { to = today; from = `${today.slice(0, 7)}-01` }
  else if (from && !to) to = today
  else if (!from && to) from = `${to.slice(0, 7)}-01`
  if (from > to) throw new BadRequest('date_from is after date_to')
  if (daysInclusive(from, to) > MAX_RANGE_DAYS) throw new BadRequest(`range is longer than ${MAX_RANGE_DAYS} days`)
  return { from, to }
}

// The previous period of equal length, ending the day before `from`.
export function prevRange({ from, to }) {
  const n = daysInclusive(from, to)
  return { from: addDays(from, -n), to: addDays(from, -1) }
}

// ---------- coach-typed hc_data fields (ported from NADI aggregate.js) ----------

// "29000", "₹29,168" → number; anything unreadable → 0.
export function moneyLoose(v) {
  const n = Number(String(v ?? '').replace(/[^0-9.]/g, ''))
  return Number.isFinite(n) ? n : 0
}

// Coach-typed dates: "2026-06-29", "2026-06-29T18:30:00+05:30", "27 Aug 2026",
// "27 Aug 2026, 06:55 PM". Returns the IST YYYY-MM-DD day or null. A missing
// year means the current (IST) year.
const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 }
export function hcDay(v, now = new Date()) {
  const s = String(v ?? '').trim()
  if (!s) return null
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s
  if (/^\d{4}-\d{2}-\d{2}T/.test(s)) return istDay(s)
  const m = s.match(/^(\d{1,2})\s*[-/ ]?\s*([A-Za-z]{3})[A-Za-z]*\.?,?\s*[-/ ]?\s*(\d{4})?(?:\s*,?\s*\d{1,2}:\d{2}.*)?$/)
  if (!m || !MONTHS[m[2].toLowerCase()]) return null
  const year = m[3] || istToday(now).slice(0, 4)
  return `${year}-${String(MONTHS[m[2].toLowerCase()]).padStart(2, '0')}-${m[1].padStart(2, '0')}`
}

// ---------- SQL ----------

const REAL = `NOT (COALESCE(source, '') = 'test' OR COALESCE(batch_code, '') = 'TEST')`
// IST day of a TIMESTAMPTZ column, as text (independent of the pg type parser).
const IST_DAY = (col) => `((${col} AT TIME ZONE 'Asia/Kolkata')::date)::text`
// Sargable IST-day window on a TIMESTAMPTZ column: [$f 00:00 IST, $t+1 00:00 IST).
const IN_IST = (col, f, t) =>
  `${col} >= ((${f}::date)::timestamp AT TIME ZONE 'Asia/Kolkata') AND ${col} < (((${t}::date) + 1)::timestamp AT TIME ZONE 'Asia/Kolkata')`

// Every statement takes ($1, $2) = an IST day window. Per-day statements (in
// WINDOW_SQL) get previous-from .. current-to so one read serves both periods;
// breakdowns get the current period only.
const SQL = {
  leadsDaily: `SELECT ${IST_DAY('registered_at')} AS day,
      count(*)::int AS leads,
      count(*) FILTER (WHERE source = 'meta')::int AS meta_leads,
      count(*) FILTER (WHERE paid IS TRUE)::int AS paid,
      count(*) FILTER (WHERE refunded_at IS NOT NULL)::int AS refunded,
      count(*) FILTER (WHERE hit_25 IS TRUE)::int AS hit_25,
      count(*) FILTER (WHERE hit_8min IS TRUE)::int AS hit_8min,
      count(*) FILTER (WHERE hit_15min IS TRUE)::int AS hit_15min,
      count(*) FILTER (WHERE finished IS TRUE)::int AS finished,
      count(*) FILTER (WHERE form2_submitted IS TRUE)::int AS form2
    FROM leads WHERE ${REAL} AND ${IN_IST('registered_at', '$1', '$2')}
    GROUP BY 1`,
  leadsBySource: `SELECT COALESCE(NULLIF(source, ''), 'Unknown') AS k,
      count(*)::int AS leads, count(*) FILTER (WHERE paid IS TRUE)::int AS paid
    FROM leads WHERE ${REAL} AND ${IN_IST('registered_at', '$1', '$2')} GROUP BY 1`,
  leadsByCampaign: `SELECT COALESCE(NULLIF(utm_campaign, ''), '(none)') AS k,
      count(*)::int AS leads, count(*) FILTER (WHERE paid IS TRUE)::int AS paid
    FROM leads WHERE ${REAL} AND ${IN_IST('registered_at', '$1', '$2')} GROUP BY 1`,
  // Enrolled candidates — the ONLY hc_data read: three fields, parsed in JS.
  // Not date-bounded in SQL: the payment day lives in coach-typed free text.
  enrolled: `SELECT hc_data->>'paid_amount' AS amount, hc_data->>'payment_date' AS payment_date,
      hc_data->>'converted_date' AS converted_date,
      COALESCE(NULLIF(source, ''), 'Unknown') AS source,
      COALESCE(NULLIF(utm_campaign, ''), '(none)') AS campaign
    FROM leads
    WHERE ${REAL} AND (converted IS TRUE
      OR lower(regexp_replace(COALESCE(hc_data->>'status', ''), '^\\s+|\\s+$', '', 'g')) = 'paid' AND COALESCE(hc_data->>'conv_pending', '') <> 'true')`,
  latestLead: `SELECT max(registered_at) AS at FROM leads WHERE ${REAL}`,
  paymentsDaily: `SELECT ${IST_DAY('created_at')} AS day, count(*)::int AS n, COALESCE(sum(amount), 0)::float8 AS amount
    FROM payments WHERE amount > 1 AND ${IN_IST('created_at', '$1', '$2')} GROUP BY 1`,
  adsDaily: `SELECT day::text AS day, COALESCE(sum(spend), 0)::float8 AS spend,
      COALESCE(sum(impressions), 0)::float8 AS impressions, COALESCE(sum(clicks), 0)::float8 AS clicks,
      COALESCE(sum(landing_page_views), 0)::float8 AS lpv
    FROM meta_ad_daily WHERE day >= $1::date AND day <= $2::date GROUP BY 1`,
  adCampaigns: `SELECT COALESCE(NULLIF(campaign_name, ''), '(unnamed)') AS campaign,
      COALESCE(sum(spend), 0)::float8 AS spend, COALESCE(sum(impressions), 0)::float8 AS impressions,
      COALESCE(sum(clicks), 0)::float8 AS clicks, COALESCE(sum(landing_page_views), 0)::float8 AS lpv
    FROM meta_ad_daily WHERE day >= $1::date AND day <= $2::date
    GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT 20`,
  adsFreshness: `SELECT max(updated_at) AS at FROM meta_ad_daily`,
  callsDaily: `SELECT ${IST_DAY('created_at')} AS day, count(*)::int AS total,
      count(*) FILTER (WHERE customer_answered_at IS NOT NULL)::int AS answered,
      COALESCE(sum(duration_secs), 0)::float8 AS secs
    FROM calls WHERE ${IN_IST('created_at', '$1', '$2')} GROUP BY 1`,
  callsByStatus: `SELECT COALESCE(NULLIF(status, ''), 'unknown') AS k, count(*)::int AS n
    FROM calls WHERE ${IN_IST('created_at', '$1', '$2')} GROUP BY 1 ORDER BY 2 DESC, 1`,
  notesDaily: `SELECT ${IST_DAY('created_at')} AS day, count(*)::int AS n
    FROM call_notes WHERE ${IN_IST('created_at', '$1', '$2')} GROUP BY 1`,
  notesByOutcome: `SELECT COALESCE(NULLIF(outcome, ''), 'unknown') AS k, count(*)::int AS n
    FROM call_notes WHERE ${IN_IST('created_at', '$1', '$2')} GROUP BY 1 ORDER BY 2 DESC, 1`,
}
const WINDOW_SQL = new Set(['leadsDaily', 'paymentsDaily', 'adsDaily', 'callsDaily', 'notesDaily'])
// Staff performance — only when NADI_INCLUDE_STAFF=true. The user id is used
// to join inside VSL and is never returned; only display name and role leave.
const STAFF_SQL = {
  staffCalls: `SELECT caller_id AS uid, count(*)::int AS calls,
      count(*) FILTER (WHERE customer_answered_at IS NOT NULL)::int AS answered,
      COALESCE(sum(duration_secs), 0)::float8 AS secs
    FROM calls WHERE caller_id IS NOT NULL AND ${IN_IST('created_at', '$1', '$2')} GROUP BY 1`,
  staffNotes: `SELECT caller_id AS uid, count(*)::int AS notes
    FROM call_notes WHERE caller_id IS NOT NULL AND ${IN_IST('created_at', '$1', '$2')} GROUP BY 1`,
  staffAssigned: `SELECT assigned_user_id AS uid, count(*)::int AS assigned
    FROM leads WHERE ${REAL} AND assigned_user_id IS NOT NULL AND ${IN_IST('registered_at', '$1', '$2')} GROUP BY 1`,
  staffEnrolled: `SELECT assigned_user_id AS uid, hc_data->>'paid_amount' AS amount,
      hc_data->>'payment_date' AS payment_date, hc_data->>'converted_date' AS converted_date
    FROM leads
    WHERE ${REAL} AND assigned_user_id IS NOT NULL AND (converted IS TRUE
      OR lower(regexp_replace(COALESCE(hc_data->>'status', ''), '^\\s+|\\s+$', '', 'g')) = 'paid' AND COALESCE(hc_data->>'conv_pending', '') <> 'true')`,
  staffUsers: `SELECT id AS uid, COALESCE(NULLIF(name, ''), 'User ' || id) AS display, COALESCE(role, '') AS role FROM users`,
}
const SECTION_LABEL = {
  leadsDaily: 'leads', leadsBySource: 'leads by source', leadsByCampaign: 'leads by campaign',
  enrolled: 'converted leads', latestLead: 'latest lead', paymentsDaily: 'payments',
  adsDaily: 'ad spend', adCampaigns: 'ad campaigns', adsFreshness: 'ad data freshness',
  callsDaily: 'calls', callsByStatus: 'calls by status', notesDaily: 'call notes',
  notesByOutcome: 'notes by outcome', staffCalls: 'callers', staffNotes: 'callers',
  staffAssigned: 'callers', staffEnrolled: 'callers', staffUsers: 'callers',
}

// Runs fn(client) inside a read-only transaction with a 5 s statement timeout.
// The connection is held only for the queries; all JS work happens after release.
export async function withReadOnly(pool, fn, { timeoutMs = 5000 } = {}) {
  const client = await pool.connect()
  let broken = false
  try {
    await client.query('BEGIN READ ONLY')
    await client.query(`SET LOCAL statement_timeout = ${Number(timeoutMs) | 0}`)
    const out = await fn(client)
    await client.query('COMMIT')
    return out
  } catch (e) {
    try { await client.query('ROLLBACK') } catch { broken = true }
    throw e
  } finally {
    client.release(broken)
  }
}

// Reads every section; a failing section (timeout, missing column) becomes
// null + a warning. A broken connection still throws (→ 503 upstream).
export async function fetchData(pool, range, prev, { includeStaff = false } = {}) {
  const failed = new Set()
  const sql = includeStaff ? { ...SQL, ...STAFF_SQL } : SQL
  const rows = await withReadOnly(pool, async (client) => {
    const out = {}
    for (const [name, text] of Object.entries(sql)) {
      const params = !text.includes('$1') ? [] : WINDOW_SQL.has(name) ? [prev.from, range.to] : [range.from, range.to]
      await client.query(`SAVEPOINT nadi_${name}`)
      try {
        out[name] = (await client.query(text, params)).rows
        await client.query(`RELEASE SAVEPOINT nadi_${name}`)
      } catch (e) {
        await client.query(`ROLLBACK TO SAVEPOINT nadi_${name}`)
        out[name] = null
        failed.add(SECTION_LABEL[name] || name)
        // eslint-disable-next-line no-console
        console.error(`[nadi] section ${name} failed:`, e.code || '', e.message)
      }
    }
    return out
  })
  return { rows, failedSections: [...failed] }
}

// ---------- small-number floor ----------

// Breakdown tables (by source, by campaign, by caller, by status/outcome): a
// count of 1 or 2 is withheld so a single person can't be singled out. The
// overall KPIs and the funnel are totals and are never suppressed.
//
// suppressRow(row, keys) mutates and returns `row`: every key in `keys` whose
// value is a small count becomes null, and its name is listed in
// row.suppressed (only present when something was withheld).
export function suppressRow(row, keys) {
  const hidden = []
  for (const k of keys) {
    const v = row[k]
    // Any count strictly between 0 and 3 is withheld; 0 stays, null stays null.
    if (typeof v === 'number' && v > 0 && v < 3) { row[k] = null; hidden.push(k) }
  }
  if (hidden.length) row.suppressed = hidden
  return row
}

// ---------- the envelope ----------

const round = (v, dp) => (v == null || !Number.isFinite(v) ? null : Math.round(v * 10 ** dp) / 10 ** dp)
const pct = (a, b) => (a == null || b == null || !(b > 0) ? null : round((a / b) * 100, 2))
const div = (a, b, dp = 2) => (a == null || b == null || !(b > 0) ? null : round(a / b, dp))

const sumBy = (rows, from, to, field) => {
  if (!rows) return null
  let s = 0
  for (const r of rows) if (r.day >= from && r.day <= to) s += Number(r[field]) || 0
  return s
}

// Enrolled leads (NADI rule) with their payment day; plus how many had an
// amount but no readable day.
function enrolledOf(rows, now) {
  if (!rows) return { list: null, unreadable: 0 }
  const list = []
  let unreadable = 0
  for (const r of rows) {
    const amount = moneyLoose(r.amount)
    if (!(amount > 0)) continue
    const day = hcDay(r.payment_date, now) || hcDay(r.converted_date, now)
    if (!day) { unreadable += 1; continue }
    list.push({ ...r, amount, day })
  }
  return { list, unreadable }
}

function figures(data, { from, to }, enrolled) {
  const L = data.leadsDaily
  const leads = sumBy(L, from, to, 'leads')
  const metaLeads = sumBy(L, from, to, 'meta_leads')
  const paid = sumBy(L, from, to, 'paid')
  const E = enrolled ? enrolled.filter((e) => e.day >= from && e.day <= to) : null
  const converted = E ? E.length : null
  const convertedRevenue = E ? E.reduce((s, e) => s + e.amount, 0) : null
  const spend = sumBy(data.adsDaily, from, to, 'spend')
  const impressions = sumBy(data.adsDaily, from, to, 'impressions')
  const clicks = sumBy(data.adsDaily, from, to, 'clicks')
  const callsTotal = sumBy(data.callsDaily, from, to, 'total')
  const answered = sumBy(data.callsDaily, from, to, 'answered')
  const secs = sumBy(data.callsDaily, from, to, 'secs')
  return {
    leads, meta_leads: metaLeads, paid, converted,
    converted_revenue: round(convertedRevenue, 2),
    payment_count: sumBy(data.paymentsDaily, from, to, 'n'),
    payment_revenue: round(sumBy(data.paymentsDaily, from, to, 'amount'), 2),
    refunded: sumBy(L, from, to, 'refunded'),
    finished_video: sumBy(L, from, to, 'finished'),
    form2_submitted: sumBy(L, from, to, 'form2'),
    paid_rate: pct(paid, leads),
    converted_rate: pct(converted, leads),
    paid_to_converted: pct(converted, paid),
    ad_spend: round(spend, 2), impressions, clicks,
    landing_page_views: sumBy(data.adsDaily, from, to, 'lpv'),
    ctr: pct(clicks, impressions),
    cpl: div(spend, metaLeads), cost_per_paid: div(spend, paid), cost_per_conversion: div(spend, converted),
    roas: div(convertedRevenue, spend, 4),
    calls_total: callsTotal, calls_answered: answered,
    answer_rate: pct(answered, callsTotal),
    talk_minutes: secs == null ? null : round(secs / 60, 1),
    notes_total: sumBy(data.notesDaily, from, to, 'n'),
    _funnel: L && {
      hit_25: sumBy(L, from, to, 'hit_25'), hit_8min: sumBy(L, from, to, 'hit_8min'),
      hit_15min: sumBy(L, from, to, 'hit_15min'), finished: sumBy(L, from, to, 'finished'),
    },
    _enrolled: E,
  }
}

// key, label, unit, higher_is_better, extra note
const KPI_DEFS = [
  ['leads', 'Leads', 'count', true, 'Real leads (test leads excluded) by registration day, all funnels.'],
  ['meta_leads', 'Meta leads', 'count', true, 'Leads with source meta.'],
  ['paid', 'Paid (Rs 199 / Rs 50 funnel payment)', 'count', true, 'Leads flagged paid, by registration day.'],
  ['converted', 'Converted (enrolled)', 'count', true, 'Coach-recorded paid enrolments with an amount, by the coach payment day.'],
  ['converted_revenue', 'Converted revenue', 'inr', true, 'Sum of the coach-entered paid amounts of converted leads.'],
  ['payment_count', 'Online payments', 'count', true, 'Razorpay payments over Rs 1, by payment day.'],
  ['payment_revenue', 'Online payment revenue', 'inr', true, 'Sum of Razorpay payments over Rs 1 (rupees).'],
  ['refunded', 'Refunded', 'count', false, 'Leads registered in the range that were refunded.'],
  ['finished_video', 'Finished video', 'count', true, ''],
  ['form2_submitted', 'Form 2 submitted', 'count', true, ''],
  ['paid_rate', 'Paid rate', 'percent', true, 'Paid / leads.'],
  ['converted_rate', 'Converted rate', 'percent', true, 'Converted / leads.'],
  ['paid_to_converted', 'Paid to converted', 'percent', true, 'Converted / paid.'],
  ['ad_spend', 'Ad spend', 'inr', false, 'Meta ad spend by day.'],
  ['impressions', 'Impressions', 'count', true, ''],
  ['clicks', 'Clicks', 'count', true, ''],
  ['landing_page_views', 'Landing page views', 'count', true, ''],
  ['ctr', 'CTR', 'percent', true, 'Clicks / impressions.'],
  ['cpl', 'Cost per Meta lead', 'inr', false, 'Ad spend / Meta leads.'],
  ['cost_per_paid', 'Cost per paid', 'inr', false, 'Ad spend / paid.'],
  ['cost_per_conversion', 'Cost per conversion', 'inr', false, 'Ad spend / converted.'],
  ['roas', 'ROAS', 'ratio', true, 'Converted revenue / ad spend.'],
  ['calls_total', 'Calls', 'count', true, 'Telecaller calls by call day.'],
  ['calls_answered', 'Calls answered', 'count', true, 'Calls the customer answered.'],
  ['answer_rate', 'Answer rate', 'percent', true, 'Answered / calls.'],
  ['talk_minutes', 'Talk time', 'count', true, 'Total talk time in minutes.'],
  ['notes_total', 'Call notes', 'count', true, 'Call notes saved, by day (outcome only, never the text).'],
]

const TABLE_MAX = 200

export function buildDashboard(data, range, prev, { now = new Date(), includeStaff = false, failedSections = [] } = {}) {
  const warnings = failedSections.map((s) => `Could not read ${s}; those figures are null.`)
  const { list: enrolled, unreadable } = enrolledOf(data.enrolled, now)
  if (unreadable > 0) warnings.push(`${unreadable} converted lead${unreadable === 1 ? '' : 's'} had an unreadable payment date and ${unreadable === 1 ? 'is' : 'are'} not counted.`)

  const cur = figures(data, range, enrolled)
  const old = figures(data, prev, enrolled)
  const prevNote = `prev = ${prev.from} to ${prev.to} (previous period of equal length).`

  const kpis = KPI_DEFS.map(([key, label, unit, hib, note]) => ({
    key, label, value: cur[key], unit, prev: old[key], target: null, higher_is_better: hib,
    note: [note, prevNote].filter(Boolean).join(' '),
  }))

  // Freshness
  const latestAt = data.latestLead?.[0]?.at ?? null
  const hoursSince = latestAt ? round((now.getTime() - new Date(latestAt).getTime()) / 3600000, 1) : null
  kpis.push({
    key: 'hours_since_latest_lead', label: 'Hours since latest lead', value: hoursSince, unit: 'hours',
    prev: null, target: null, higher_is_better: false, note: 'Hours since the newest real lead registered (any date).',
  })
  const adsAt = data.adsFreshness?.[0]?.at ?? null
  if (data.adsFreshness && (!adsAt || now.getTime() - new Date(adsAt).getTime() > STALE_ADS_HOURS * 3600000)) {
    warnings.push(`Meta ad data was last updated ${adsAt ? `${Math.floor((now.getTime() - new Date(adsAt).getTime()) / 3600000)} hours ago` : 'never'} (over ${STALE_ADS_HOURS} hours); ad spend may be incomplete.`)
  }

  // Trend (one point per day of the current range)
  const days = eachDay(range.from, range.to)
  const perDay = (rows, field) => {
    if (!rows) return days.map((d) => ({ date: d, value: null }))
    const m = new Map(rows.map((r) => [r.day, Number(r[field]) || 0]))
    return days.map((d) => ({ date: d, value: round(m.get(d) || 0, 2) }))
  }
  const convPerDay = enrolled
    ? days.map((d) => ({ date: d, value: enrolled.filter((e) => e.day === d).length }))
    : days.map((d) => ({ date: d, value: null }))
  const trend = [
    { key: 'leads', label: 'Leads per day', points: perDay(data.leadsDaily, 'leads') },
    { key: 'paid', label: 'Paid per day (by registration day)', points: perDay(data.leadsDaily, 'paid') },
    { key: 'converted', label: 'Converted per day (by coach payment day)', points: convPerDay },
    { key: 'ad_spend', label: 'Ad spend per day', points: perDay(data.adsDaily, 'spend') },
    { key: 'payment_revenue', label: 'Online payment revenue per day', points: perDay(data.paymentsDaily, 'amount') },
  ]

  // Tables
  const tables = []
  const f = cur._funnel
  tables.push({
    key: 'funnel', label: 'Funnel',
    columns: [{ key: 'stage', label: 'Stage' }, { key: 'n', label: 'Leads', unit: 'count' }],
    rows: [
      ['Registered', cur.leads], ['Watched 25%', f?.hit_25], ['Watched 8 min', f?.hit_8min],
      ['Watched 15 min', f?.hit_15min], ['Finished video', f?.finished], ['Paid', cur.paid], ['Converted', cur.converted],
    ].map(([stage, n]) => ({ stage, n: n ?? null })),
  })

  const leadGroups = (rows, keyOf, labelKey) => {
    if (!rows) return []
    const m = new Map()
    const entry = (k) => {
      if (!m.has(k)) m.set(k, { [labelKey]: k, leads: 0, paid: 0, converted: 0 })
      return m.get(k)
    }
    for (const r of rows) { const e = entry(r.k); e.leads += r.leads; e.paid += r.paid }
    for (const e of cur._enrolled || []) entry(keyOf(e)).converted += 1
    return [...m.values()].sort((a, b) => b.leads - a.leads || b.converted - a.converted || String(a[labelKey]).localeCompare(String(b[labelKey])))
  }
  const countCols = [{ key: 'leads', label: 'Leads', unit: 'count' }, { key: 'paid', label: 'Paid', unit: 'count' }, { key: 'converted', label: 'Converted', unit: 'count' }]
  tables.push({
    key: 'by_source', label: 'By source',
    columns: [{ key: 'source', label: 'Source' }, ...countCols],
    rows: leadGroups(data.leadsBySource, (e) => e.source, 'source').slice(0, TABLE_MAX)
      .map((r) => suppressRow(r, ['leads', 'paid', 'converted'])),
  })
  tables.push({
    key: 'by_utm_campaign', label: 'By UTM campaign (top 15 by leads)',
    columns: [{ key: 'campaign', label: 'Campaign' }, ...countCols],
    rows: leadGroups(data.leadsByCampaign, (e) => e.campaign, 'campaign').slice(0, 15)
      .map((r) => suppressRow(r, ['leads', 'paid', 'converted'])),
  })
  tables.push({
    key: 'ad_campaigns', label: 'Ad campaigns (top 20 by spend)',
    columns: [
      { key: 'campaign', label: 'Campaign' }, { key: 'spend', label: 'Spend', unit: 'inr' },
      { key: 'impressions', label: 'Impressions', unit: 'count' }, { key: 'clicks', label: 'Clicks', unit: 'count' },
      { key: 'landing_page_views', label: 'Landing page views', unit: 'count' }, { key: 'ctr', label: 'CTR', unit: 'percent' },
    ],
    rows: (data.adCampaigns || []).map((r) => ({
      campaign: r.campaign, spend: round(Number(r.spend), 2), impressions: Number(r.impressions),
      clicks: Number(r.clicks), landing_page_views: Number(r.lpv), ctr: pct(Number(r.clicks), Number(r.impressions)),
    })),
  })
  tables.push({
    key: 'calls_by_status', label: 'Calls by status',
    columns: [{ key: 'status', label: 'Status' }, { key: 'n', label: 'Calls', unit: 'count' }],
    rows: (data.callsByStatus || []).slice(0, TABLE_MAX).map((r) => suppressRow({ status: r.k, n: r.n }, ['n'])),
  })
  tables.push({
    key: 'notes_by_outcome', label: 'Call notes by outcome',
    columns: [{ key: 'outcome', label: 'Outcome' }, { key: 'n', label: 'Notes', unit: 'count' }],
    rows: (data.notesByOutcome || []).slice(0, TABLE_MAX).map((r) => suppressRow({ outcome: r.k, n: r.n }, ['n'])),
  })
  if (includeStaff) tables.push(callersTable(data, range, now))

  return {
    version: 1,
    app: 'vsl',
    generated_at: istIso(now),
    range: { from: range.from, to: range.to },
    filters: {},
    kpis,
    trend,
    tables,
    warnings,
  }
}

function callersTable(data, range, now) {
  const users = new Map((data.staffUsers || []).map((u) => [String(u.uid), u]))
  const by = new Map()
  const entry = (uid) => {
    const k = String(uid)
    if (!by.has(k)) by.set(k, { calls: 0, answered: 0, secs: 0, notes: 0, assigned: 0, converted: 0 })
    return by.get(k)
  }
  for (const r of data.staffCalls || []) Object.assign(entry(r.uid), { calls: r.calls, answered: r.answered, secs: Number(r.secs) || 0 })
  for (const r of data.staffNotes || []) entry(r.uid).notes = r.notes
  for (const r of data.staffAssigned || []) entry(r.uid).assigned = r.assigned
  const { list } = enrolledOf(data.staffEnrolled, now)
  for (const e of list || []) if (e.day >= range.from && e.day <= range.to) entry(e.uid).converted += 1
  const rows = [...by.entries()]
    .filter(([, v]) => v.calls || v.notes || v.assigned)
    .map(([uid, v]) => ({
      caller: users.get(uid)?.display || 'Unknown user', role: users.get(uid)?.role || '',
      calls: v.calls, answered: v.answered, talk_minutes: round(v.secs / 60, 1),
      notes: v.notes, assigned_leads: v.assigned, converted: v.converted,
    }))
    .sort((a, b) => b.calls - a.calls || a.caller.localeCompare(b.caller))
    .slice(0, TABLE_MAX)
    .map((r) => suppressRow(r, ['calls', 'answered', 'notes', 'assigned_leads', 'converted']))
  return {
    key: 'callers', label: 'Callers',
    columns: [
      { key: 'caller', label: 'Caller' }, { key: 'role', label: 'Role' },
      { key: 'calls', label: 'Calls', unit: 'count' }, { key: 'answered', label: 'Answered', unit: 'count' },
      { key: 'talk_minutes', label: 'Talk minutes', unit: 'count' }, { key: 'notes', label: 'Notes', unit: 'count' },
      { key: 'assigned_leads', label: 'Assigned leads', unit: 'count' }, { key: 'converted', label: 'Converted', unit: 'count' },
    ],
    rows,
  }
}

// "2026-11-12T09:15:00+05:30"
export function istIso(now = new Date()) {
  return `${new Date(now.getTime() + IST_MS).toISOString().slice(0, 19)}+05:30`
}

// ---------- privacy guard ----------

// Refuses to serialise any key that names a credential or a personal field, or
// any string value that looks like an e-mail address. Run on every response.
const FORBIDDEN_KEY = /(phone|e_?mail|password|pass_(salt|hash)|token|secret|hash|api_?key|^rzp_|razorpay|payment_id|order_id|fbclid|gclid|recording|address|hc_data|wa_|remarks|note_text|^name$|username|^uid$|user_id|^id$)/i
const EMAIL_VALUE = /[^\s@]+@[^\s@]+\.[a-z]{2,}/i
export function assertNoPersonalFields(obj, path = '$') {
  if (Array.isArray(obj)) { obj.forEach((v, i) => assertNoPersonalFields(v, `${path}[${i}]`)); return }
  if (obj && typeof obj === 'object') {
    for (const [k, v] of Object.entries(obj)) {
      if (FORBIDDEN_KEY.test(k)) throw new Error(`privacy guard: forbidden key at ${path}.${k}`)
      assertNoPersonalFields(v, `${path}.${k}`)
    }
    return
  }
  if (typeof obj === 'string' && EMAIL_VALUE.test(obj)) throw new Error(`privacy guard: e-mail-like value at ${path}`)
}

export async function computeDashboard(pool, range, { now = new Date(), includeStaff = false } = {}) {
  const prev = prevRange(range)
  const { rows, failedSections } = await fetchData(pool, range, prev, { includeStaff })
  const body = buildDashboard(rows, range, prev, { now, includeStaff, failedSections })
  assertNoPersonalFields(body)
  return body
}
