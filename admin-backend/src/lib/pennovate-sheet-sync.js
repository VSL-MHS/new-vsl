// ============================================================
// Pennovate LIVE SHEET — mirrors every Pennovate lead, with everything its
// setter and health coach recorded, into a dedicated Google Sheet:
//   · "Pennovate Leads" tab — one row per lead: Pennovate order details (from
//     Pennovate's own "Paid Leads" sheet: city, amount, order time/status),
//     setter work (assignment, every call's latest profile answers, outcome,
//     tags, appointment) and health-coach work (consult, show-up, payment,
//     remarks, conversion).
//   · "Summary" tab — totals, the funnel, and per-setter / per-coach tables.
// FULL MIRROR, not append-only: each cycle re-derives every row from the DB, so
// a setter's or coach's edit shows up on the next cycle. Writes only when the
// content actually changed (hash), so a quiet minute costs one DB read.
// Target sheet: the URL stored in settings key `pennovate_sheet_url` (a sheet
// shared with the service account as Editor). No .env needed.
// ============================================================
import crypto from 'node:crypto'
import { query } from '../db.js'
import { accessToken, sheets, isConfigured, spreadsheetIdFromUrl } from './google-sheets.js'
import { getSettings } from './settings.js'

const LEADS_TAB = 'Pennovate Leads'
const SUMMARY_TAB = 'Summary'
// Pennovate's checkout log (same sheet the importer reads) — for city / amount.
const SOURCE_SHEET_ID = (process.env.PENNOVATE_SHEET_ID || '154e6-3-Cd5QEEfvwJDomWMGbb_A4tagwZKhkhKuNT3Q').trim()
const SOURCE_RANGE = encodeURIComponent("'Paid Leads'!A1:H100000")

const HEADER = [
  // Lead + Pennovate order
  'REGISTERED DATE', 'NAME', 'PHONE', 'EMAIL', 'CITY', 'PENNOVATE AMOUNT', 'PENNOVATE ORDER TIME', 'PENNOVATE STATUS',
  'PAYMENT STATUS', 'BATCH',
  // Setter
  'SETTER', 'ASSIGNED AT', 'CALL ATTEMPTS', 'FIRST CALL', 'LAST CALL', 'LAST OUTCOME', 'SUB TAG', 'LEAD TAG',
  'INTERESTED', 'SUGAR LEVEL', 'HBA1C', 'MEDICINE', 'AGE', 'GENDER', 'PROFESSION', 'LOCATION',
  'APPOINTMENT', 'APPT STATUS', 'FOLLOW-UP AT', 'DECLINE REASON', 'UNREACHABLE REASON', 'SETTER REMARKS',
  // Health coach
  'HEALTH COACH', 'HC ASSIGNED AT', 'CONSULT', 'SHOW-UP', 'HC STATUS', 'PAYMENT MODE', 'EMI MODE',
  'PAID AMOUNT', 'PAYMENT DATE', 'ACCESS DATE', 'FOLLOW-UP DATE', 'PARTIAL FOLLOW-UP', 'HC REMARKS',
  'CONVERTED', 'CONVERTED DATE',
]
// The columns actually written to the sheet (the user's pick, 2026-10-13); the
// rest of HEADER is still computed (the Summary tab uses it) but not shown.
const SHOWN = ['REGISTERED DATE', 'NAME', 'PHONE', 'EMAIL', 'CITY', 'SUB TAG', 'LEAD TAG',
  'SUGAR LEVEL', 'AGE', 'GENDER', 'PROFESSION', 'LOCATION', 'CONVERTED', 'CONVERTED DATE']
const SHOWN_IX = SHOWN.map((h) => { const i = HEADER.indexOf(h); if (i === -1) throw new Error(`unknown column ${h}`); return i })
const LAST_COL = colLetter(SHOWN.length)

function colLetter(n) { let s = ''; while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26) } return s }
const norm10 = (p) => { const d = String(p || '').replace(/\D/g, ''); return d.length >= 10 ? d.slice(-10) : d }
const wa = (p) => { const d = norm10(p); return d ? `91${d}` : '' }
// Timestamps → "2026-10-13 14:05" in IST; plain YYYY-MM-DD strings pass through.
const ist = (v) => {
  if (!v) return ''
  if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)) return v
  const d = v instanceof Date ? v : new Date(v)
  if (Number.isNaN(d.getTime())) return String(v)
  return new Date(d.getTime() + 330 * 60000).toISOString().slice(0, 16).replace('T', ' ')
}
// Date only (IST) — "2026-10-13".
const istDate = (v) => ist(v).slice(0, 10)
const txt = (v) => (v == null ? '' : String(v).trim())
const yesNo = (v) => (v === true || v === 'true' || v === 'yes' ? 'Yes' : v === false || v === 'false' || v === 'no' ? 'No' : txt(v))
const pretty = (v) => txt(v).replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())

const LEAD_CONVERTED = "(l.converted IS TRUE OR (l.hc_status='done' AND (l.hc_data->>'status'='paid' AND COALESCE(l.hc_data->>'conv_pending', '') <> 'true')))"
const NOT_TEST = "COALESCE(l.batch_code,'')<>'TEST' AND COALESCE(l.source,'')<>'test'"
// Latest non-empty value of a call-note field (setters fill profile answers on
// different calls, so the newest call alone often leaves them blank).
const latest = (col) => `(array_remove(array_agg(NULLIF(btrim(cn.${col}::text), '') ORDER BY cn.created_at DESC), NULL))[1]`

async function sheetId() {
  const { pennovate_sheet_url: url } = await getSettings(['pennovate_sheet_url'])
  return spreadsheetIdFromUrl(url)
}
export async function pennovateSheetSyncEnabled() {
  return isConfigured() && Boolean(await sheetId())
}

// Both tabs exist (a brand-new sheet's "Sheet1" becomes the leads tab), with a
// bold, frozen header row on the leads tab.
async function ensureTabs(id, token) {
  const meta = await sheets(`/${id}?fields=sheets.properties`, token, 'GET')
  const tabs = (meta.sheets || []).map((s) => s.properties)
  const grids = Object.fromEntries(tabs.map((p) => [p.title, p.gridProperties || {}]))
  const requests = []
  let leads = tabs.find((p) => p.title === LEADS_TAB)
  if (!leads) {
    const first = tabs.find((p) => p.title === 'Sheet1')
    if (first) {
      requests.push({ updateSheetProperties: { properties: { sheetId: first.sheetId, title: LEADS_TAB }, fields: 'title' } })
      leads = { ...first, title: LEADS_TAB }
    } else requests.push({ addSheet: { properties: { title: LEADS_TAB } } })
  }
  if (!tabs.some((p) => p.title === SUMMARY_TAB)) requests.push({ addSheet: { properties: { title: SUMMARY_TAB } } })
  if (requests.length) await sheets(`/${id}:batchUpdate`, token, 'POST', { requests })
  if (requests.length && leads) {
    // First setup only: freeze + bold the header, widen the grid to fit.
    await sheets(`/${id}:batchUpdate`, token, 'POST', { requests: [
      { updateSheetProperties: { properties: { sheetId: leads.sheetId, gridProperties: { frozenRowCount: 1, columnCount: Math.max(HEADER.length, 26) } }, fields: 'gridProperties.frozenRowCount,gridProperties.columnCount' } },
      { repeatCell: { range: { sheetId: leads.sheetId, startRowIndex: 0, endRowIndex: 1 },
        cell: { userEnteredFormat: { textFormat: { bold: true }, backgroundColor: { red: 0.93, green: 0.9, blue: 1 } } },
        fields: 'userEnteredFormat(textFormat,backgroundColor)' } },
    ] }).catch(() => {})
  }
  return grids
}

// City / amount / order time / status per phone, from Pennovate's own sheet.
// Cached 10 min — that sheet rarely changes, and every Google read counts toward
// the service account's shared per-minute quota (the importers use it too).
const ORDERS_TTL_MS = 10 * 60 * 1000
let _orders = null
let _ordersAt = 0
async function pennovateOrders(token) {
  if (_orders && Date.now() - _ordersAt < ORDERS_TTL_MS) return _orders
  const fresh = await readPennovateOrders(token)
  if (fresh.size || !_orders) { _orders = fresh; _ordersAt = Date.now() }
  return _orders
}
async function readPennovateOrders(token) {
  const out = new Map()
  const j = await sheets(`/${SOURCE_SHEET_ID}/values/${SOURCE_RANGE}`, token, 'GET').catch(() => null)
  const rows = (j && j.values) || []
  if (rows.length < 2) return out
  const head = rows[0].map((h) => String(h || '').trim().toLowerCase())
  const find = (...names) => { for (const n of names) { const i = head.indexOf(n); if (i !== -1) return i } return -1 }
  const ix = { phone: find('phone no', 'phone', 'whatsapp', 'phone number', 'mobile'), city: find('city'),
    date: find('time', 'date', 'datetime'), amount: find('amount'), status: find('status') }
  if (ix.phone === -1) return out
  for (const r of rows.slice(1)) {
    const p = norm10(r[ix.phone])
    if (p.length !== 10) continue
    const g = (i) => (i === -1 ? '' : txt(r[i]))
    out.set(p, { city: g(ix.city), amount: g(ix.amount), time: g(ix.date), status: g(ix.status) }) // latest row wins
  }
  return out
}

async function leadRows() {
  const { rows } = await query(
    `SELECT l.phone, l.name, l.email, l.registered_at, l.payment_status, l.batch_code,
            su.name AS setter, l.assigned_at, l.last_note_at, l.last_note_outcome, l.last_note_outcome_subtag,
            l.lead_tag, l.follow_up_at, l.appt_at,
            hu.name AS coach, l.hc_assigned_at, l.hc_status, COALESCE(l.hc_data, '{}'::jsonb) AS hc,
            ${LEAD_CONVERTED} AS is_converted,
            n.attempts, n.first_call, n.interested, n.sugar, n.hba1c, n.medicine, n.age, n.gender, n.profession,
            n.location, n.appt_status, n.decline_reason, n.unreachable_reason, n.remarks
       FROM leads l
       LEFT JOIN users su ON su.id = l.assigned_user_id
       LEFT JOIN users hu ON hu.id = l.hc_user_id
       LEFT JOIN LATERAL (
         SELECT COUNT(*)::int AS attempts, MIN(cn.created_at) AS first_call,
                ${latest('interested')} AS interested, ${latest('sugar_level')} AS sugar, ${latest('hba1c')} AS hba1c,
                ${latest('medicine')} AS medicine, ${latest('age')} AS age, ${latest('gender')} AS gender,
                ${latest('professional')} AS profession, ${latest('location')} AS location,
                ${latest('appt_status')} AS appt_status, ${latest('decline_reason')} AS decline_reason,
                ${latest('unreachable_reason')} AS unreachable_reason, ${latest('remarks')} AS remarks
           FROM call_notes cn WHERE cn.lead_phone = l.phone
       ) n ON TRUE
      WHERE l.funnel = 'pennovate' AND ${NOT_TEST}
      ORDER BY l.registered_at DESC NULLS LAST, l.phone`)
  return rows
}

// On a coach's books: a coach is linked, or a consult form exists (some consults
// were filed without the coach being linked to the lead).
const hasHc = (r) => Boolean(r.coach || r.hc_status || Object.keys(r.hc || {}).length)
function toSheetRow(r, o) {
  const h = r.hc || {}
  return [
    // CITY: Pennovate's own column (often blank) → else the setter-recorded location.
    istDate(r.registered_at), txt(r.name), wa(r.phone), txt(r.email), o.city || txt(r.location), o.amount || '', o.time || '', o.status || '',
    pretty(r.payment_status), txt(r.batch_code),
    txt(r.setter) || 'Unassigned', ist(r.assigned_at), r.attempts || 0, ist(r.first_call), ist(r.last_note_at),
    pretty(r.last_note_outcome), txt(r.last_note_outcome_subtag), txt(r.lead_tag),
    yesNo(r.interested), txt(r.sugar), txt(r.hba1c), txt(r.medicine), txt(r.age), txt(r.gender), txt(r.profession), txt(r.location),
    ist(r.appt_at), pretty(r.appt_status), ist(r.follow_up_at), txt(r.decline_reason), txt(r.unreachable_reason), txt(r.remarks),
    txt(r.coach) || (hasHc(r) ? 'No coach recorded' : ''), ist(r.hc_assigned_at), r.hc_status === 'done' ? 'Done' : hasHc(r) ? 'Pending' : '', yesNo(h.showup), pretty(h.status),
    pretty(h.payment_mode), txt(h.emi_mode), txt(h.paid_amount), txt(h.payment_date), txt(h.access_date),
    txt(h.followup_date), txt(h.partial_followup), txt(h.hc_remarks),
    r.is_converted ? 'Yes' : 'No', r.is_converted ? txt(h.converted_date || h.payment_date) : '',
  ]
}

// Summary tab: headline numbers, the funnel, per-setter and per-coach tables.
function summaryRows(rows, syncedAt) {
  const num = (v) => { const n = Number(String(v || '').replace(/[^0-9.]/g, '')); return Number.isFinite(n) ? n : 0 }
  const pct = (a, b) => (b ? `${((a / b) * 100).toFixed(1)}%` : '—')
  const total = rows.length
  const assigned = rows.filter((r) => r.setter).length
  const called = rows.filter((r) => (r.attempts || 0) > 0).length
  const appt = rows.filter((r) => r.appt_at).length
  const withCoach = rows.filter(hasHc).length
  const consultDone = rows.filter((r) => r.hc_status === 'done').length
  const showed = rows.filter((r) => yesNo((r.hc || {}).showup) === 'Yes').length
  const conv = rows.filter((r) => r.is_converted)
  const revenue = conv.reduce((s, r) => s + num((r.hc || {}).paid_amount), 0)
  const out = [
    ['PENNOVATE — LIVE SUMMARY', ''],
    ['Last updated (IST)', syncedAt],
    [],
    ['Metric', 'Value', '% of leads'],
    ['Total Pennovate leads', total, ''],
    ['Assigned to a setter', assigned, pct(assigned, total)],
    ['Called at least once', called, pct(called, total)],
    ['Not called yet', total - called, pct(total - called, total)],
    ['Appointment fixed', appt, pct(appt, total)],
    ['Handed to a health coach', withCoach, pct(withCoach, total)],
    ['Showed up for consult', showed, pct(showed, total)],
    ['Consult done', consultDone, pct(consultDone, total)],
    ['Converted', conv.length, pct(conv.length, total)],
    ['Revenue from conversions (₹)', revenue, ''],
    [],
  ]
  const by = (key) => {
    const m = new Map()
    for (const r of rows) {
      const k = txt(r[key]) || (key === 'setter' ? 'Unassigned' : hasHc(r) ? 'No coach recorded' : '')
      if (!k) continue
      if (!m.has(k)) m.set(k, [])
      m.get(k).push(r)
    }
    return [...m.entries()].sort((a, b) => b[1].length - a[1].length)
  }
  out.push(['BY SETTER', 'Leads', 'Called', 'Appointment fixed', 'Converted', 'Lead → Conversion'])
  for (const [k, rs] of by('setter')) {
    const c = rs.filter((r) => r.is_converted).length
    out.push([k, rs.length, rs.filter((r) => (r.attempts || 0) > 0).length, rs.filter((r) => r.appt_at).length, c, pct(c, rs.length)])
  }
  out.push([])
  out.push(['BY HEALTH COACH', 'Leads', 'Consult done', 'Converted', 'Revenue (₹)', 'Lead → Conversion'])
  for (const [k, rs] of by('coach')) {
    const cv = rs.filter((r) => r.is_converted)
    out.push([k, rs.length, rs.filter((r) => r.hc_status === 'done').length, cv.length,
      cv.reduce((s, r) => s + num((r.hc || {}).paid_amount), 0), pct(cv.length, rs.length)])
  }
  return out
}

// Write `values` from A1, then blank anything left below / to the right from a
// previous, longer write — no "cleared then refilled" flicker for viewers.
async function writeTab(id, token, tab, values, lastCol, grid = {}) {
  await sheets(`/${id}/values/${encodeURIComponent(`'${tab}'!A1`)}?valueInputOption=RAW`, token, 'PUT',
    { range: `'${tab}'!A1`, values })
  // Only clear when the tab really has rows / columns past the new data (a range
  // beyond the grid is an API error). Sizes come from ensureTabs (taken before
  // this write, which can only have grown the grid to fit `values`).
  const rowCount = Math.max(grid.rowCount || 0, values.length)
  const colCount = grid.columnCount || 0
  if (rowCount > values.length) {
    await sheets(`/${id}/values/${encodeURIComponent(`'${tab}'!A${values.length + 1}:${lastCol}${rowCount}`)}:clear`, token, 'POST', {})
  }
  // Columns to the right of the data (left over from a wider layout).
  const width = Math.max(...values.map((r) => r.length), 1)
  if (colCount > width && rowCount) {
    await sheets(`/${id}/values/${encodeURIComponent(`'${tab}'!${colLetter(width + 1)}1:${colLetter(colCount)}${rowCount}`)}:clear`, token, 'POST', {})
  }
}

let _running = false
let _lastHash = ''
let _lastRows = null   // phone → the row last written (run log)
export async function syncPennovateSheet({ force = false } = {}) {
  if (_running) return { skipped: true }
  const id = await sheetId()
  if (!isConfigured() || !id) return { skipped: true }
  _running = true
  try {
    const token = await accessToken()
    const [rows, orders] = await Promise.all([leadRows(), pennovateOrders(token)])
    const pick = (row) => SHOWN_IX.map((i) => row[i])
    const leadValues = [SHOWN, ...rows.map((r) => pick(toSheetRow(r, orders.get(norm10(r.phone)) || {})))]
    const hash = crypto.createHash('sha1').update(JSON.stringify(leadValues)).digest('hex')
    if (!force && hash === _lastHash) return { leads: rows.length, unchanged: true }
    // Run log: which leads' rows differ from the last write (none listed on the
    // first write after a restart — there is nothing to compare with).
    const byPhone = new Map(rows.map((r, i) => [norm10(r.phone), { r, row: leadValues[i + 1] }]))
    const items = []
    if (_lastRows) {
      for (const [ph, { r, row }] of byPhone) {
        const old = _lastRows.get(ph)
        if (!old) { items.push({ phone: ph, name: r.name || '', what: 'Added to sheet', detail: '' }); continue }
        const diff = SHOWN.filter((h, k) => String(old[k] ?? '') !== String(row[k] ?? ''))
          .map((h) => { const k = SHOWN.indexOf(h); return `${h.toLowerCase()}: ${old[k] || 'empty'} → ${row[k] || 'empty'}` })
        if (diff.length) items.push({ phone: ph, name: r.name || '', what: 'Row changed', detail: diff.join(' · ') })
      }
      for (const [ph, old] of _lastRows) if (!byPhone.has(ph)) items.push({ phone: ph, name: old[SHOWN.indexOf('NAME')] || '', what: 'Left the sheet', detail: '' })
    }
    const first = !_lastRows
    const grids = await ensureTabs(id, token)
    await writeTab(id, token, LEADS_TAB, leadValues, LAST_COL, grids[LEADS_TAB])
    await writeTab(id, token, SUMMARY_TAB, summaryRows(rows, ist(new Date())), 'H', grids[SUMMARY_TAB])
    _lastHash = hash
    _lastRows = new Map([...byPhone].map(([ph, { row }]) => [ph, row]))
    return { leads: rows.length, written: true, items, first }
  } finally {
    _running = false
  }
}
