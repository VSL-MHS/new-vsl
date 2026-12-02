// ============================================================
// Converted-leads SYNC — keeps a dedicated Google Sheet ("Converted Leads" tab)
// in step with every converted lead in the CRM, in the SAME format as the
// Wellness Center "Enrolled Leads" sheet.
//   · A MIRROR of the converted set, one row per phone, rebuilt each cycle — so
//     the sheet's count always equals the CRM's converted count.
//   · Two kinds of columns. APP columns are rewritten from the CRM every cycle.
//     TEAM columns belong to the sales team: whatever is typed there is kept
//     (matched by phone) — the app only fills a TEAM cell while it is empty.
//   · Catches EVERY conversion path (coach HC form, payment webhook, or a
//     direct DB write) because it re-derives the converted set from the DB.
//   · Writes the data tab only when the content changed; a small "Sync Info" tab
//     records the last data change, the last check, count, and a fingerprint.
// Target sheet: the URL stored in settings key `converted_sheet_url`.
// ============================================================
import crypto from 'node:crypto'
import { query } from '../db.js'
import { accessToken, sheets, isConfigured, spreadsheetIdFromUrl } from './google-sheets.js'
import { getSettings } from './settings.js'

const TAB = 'Converted Leads'
const INFO_TAB = 'Sync Info'
// [header, kind] — 'app' = from the CRM every cycle, 'team' = kept once typed.
// Matches the Wellness "Enrolled Leads" sheet, column for column.
const COLUMNS = [
  ['Access Batch', 'team'],
  ['Web Batch/Course', 'team'],
  ['Paid Date', 'app'],
  ['Paid Name', 'app'],
  ['Phone Number', 'app'],
  ['Alternate number', 'team'],
  ['Email', 'app'],
  ['Payment mode', 'app'],
  ['Conversion Mode', 'app'],
  ['Type', 'app'],
  ['Caller Name', 'app'],
  ['Health Coach', 'app'],
  ['Lead status', 'app'],
  ['Remarks', 'team'],
  ['Freeze/Refund', 'team'],
]
const HEADER = COLUMNS.map(([h]) => h)
const LAST_COL = String.fromCharCode(64 + HEADER.length) // 14 columns → 'N'

const LEAD_CONVERTED = "(l.converted IS TRUE OR (l.hc_status='done' AND (l.hc_data->>'status'='paid' AND COALESCE(l.hc_data->>'conv_pending', '') <> 'true')))"
const NOT_TEST = "COALESCE(l.batch_code,'')<>'TEST' AND COALESCE(l.source,'')<>'test'"

const wa = (p) => { const d = String(p || '').replace(/\D/g, ''); return d ? (d.length === 10 ? `91${d}` : d) : '' }
const norm10 = (p) => { const d = String(p || '').replace(/\D/g, ''); return d.length >= 10 ? d.slice(-10) : d }
const cap = (s) => String(s || '').trim().replace(/\b\w/g, (m) => m.toUpperCase())
// EMI stays all-caps; everything else title-cased ("full payment" → "Full Payment").
const payModeLabel = (s) => { const v = String(s || '').trim().toLowerCase(); return v === 'emi' ? 'EMI' : cap(v) }
// Indian digit grouping without decimals: 128318 → "1,28,318".
const inr = (v) => {
  const n = Math.round(Number(String(v || '').replace(/[^0-9.]/g, '')))
  if (!Number.isFinite(n) || n <= 0) return ''
  const s = String(n)
  if (s.length <= 3) return s
  return s.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',') + ',' + s.slice(-3)
}
const levelLabel = (v) => { const s = String(v || '').toLowerCase(); return s === 'level 1' ? 'L1' : s === 'level 2' ? 'L2' : s === 'level 1 & 2' ? 'L1 & L2' : '' }   // coach picked "L1 & L2" (2026-11-19)
// Type = level + amount, like "L2 (29,000)" — the Wellness "Type" column.
const typeLabel = (level, amount) => {
  const lvl = levelLabel(level); const amt = inr(amount)
  if (lvl && amt) return `${lvl} (${amt})`
  if (lvl) return lvl
  return amt || ''
}
const nowIst = () => new Date().toLocaleString('en-GB', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })
  .replace(/(\d{2})\/(\d{2})\/(\d{4}),?\s*/, '$3-$2-$1 ') + ' IST'

async function convertedSheetId() {
  const { converted_sheet_url: url } = await getSettings(['converted_sheet_url'])
  return spreadsheetIdFromUrl(url)
}
export async function convertedSyncEnabled() {
  return isConfigured() && Boolean(await convertedSheetId())
}

async function ensureTabs(id, token) {
  const meta = await sheets(`/${id}?fields=sheets.properties`, token, 'GET')
  const tabs = (meta.sheets || []).map((s) => s.properties)
  const reqs = []
  if (!tabs.some((p) => p.title === TAB)) {
    const first = tabs.find((p) => p.title === 'Sheet1') || tabs[0]
    reqs.push((first && first.title === 'Sheet1')
      ? { updateSheetProperties: { properties: { sheetId: first.sheetId, title: TAB }, fields: 'title' } }
      : { addSheet: { properties: { title: TAB } } })
  }
  if (!tabs.some((p) => p.title === INFO_TAB)) reqs.push({ addSheet: { properties: { title: INFO_TAB } } })
  if (reqs.length) await sheets(`/${id}:batchUpdate`, token, 'POST', { requests: reqs })
}

// Team values keyed by phone, read by header NAME so they survive column moves.
function teamValuesByPhone(values) {
  const out = new Map()
  if (!values.length) return out
  const head = values[0].map((h) => String(h || '').trim().toLowerCase())
  const phoneIdx = head.findIndex((h) => h === 'phone number' || h === 'phone')
  if (phoneIdx < 0) return out
  const teamIdx = COLUMNS.map(([h, kind]) => (kind === 'team' ? head.indexOf(h.toLowerCase()) : -1))
  for (const row of values.slice(1)) {
    const p = norm10(row[phoneIdx])
    if (p.length !== 10) continue
    const kept = {}
    teamIdx.forEach((i, c) => { if (i >= 0 && String(row[i] ?? '').trim() !== '') kept[c] = row[i] })
    if (Object.keys(kept).length) out.set(p, kept)
  }
  return out
}

export async function buildConvertedSheet(existingValues = []) {
  const kept = teamValuesByPhone(existingValues)
  const { rows } = await query(
    `SELECT l.phone, l.name, l.email, l.payment_phone, l.payment_status,
            -- Paid date in the sheet's DD-Mon-YYYY form, and a sortable YYYY-MM-DD key.
            COALESCE(
              CASE
                WHEN l.hc_data->>'payment_date' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}' THEN (substring(l.hc_data->>'payment_date' for 10))::date
                WHEN l.hc_data->>'payment_date' ~ '^[0-9]{1,2} [A-Za-z]{3} [0-9]{4}' THEN to_date(substring(l.hc_data->>'payment_date' from '^[0-9]{1,2} [A-Za-z]{3} [0-9]{4}'), 'DD Mon YYYY')
                ELSE NULL
              END,
              (COALESCE(l.paid_at, l.registered_at) AT TIME ZONE 'Asia/Kolkata')::date
            ) AS sort_date,
            l.hc_data->>'payment_mode' AS pay_mode,
            l.hc_data->>'paid_amount'  AS amount,
            l.hc_data->>'hc_remarks'   AS hc_remarks,
            l.hc_data->>'level'        AS level,
            COALESCE(su.name, (SELECT u2.name FROM call_notes n JOIN users u2 ON u2.id = n.caller_id
                                 WHERE n.lead_phone = l.phone ORDER BY n.created_at DESC LIMIT 1)) AS setter_name,
            hu.name AS coach_name
       FROM leads l
       LEFT JOIN users su ON su.id = l.assigned_user_id
       LEFT JOIN users hu ON hu.id = l.hc_user_id
      WHERE (${NOT_TEST}) AND ${LEAD_CONVERTED}
      ORDER BY sort_date ASC NULLS LAST`,
  )
  const seen = new Set()
  const body = []
  for (const r of rows) {
    const p = norm10(r.phone)
    if (seen.has(p)) continue
    seen.add(p)
    const sortKey = r.sort_date ? new Date(r.sort_date).toISOString().slice(0, 10) : ''
    const d = r.sort_date ? new Date(r.sort_date) : null
    const paidDisp = d ? `${String(d.getUTCDate()).padStart(2, '0')}-${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getUTCMonth()]}-${d.getUTCFullYear()}` : ''
    const alt = r.payment_phone && norm10(r.payment_phone) !== p ? wa(r.payment_phone) : ''
    const app = {
      'Paid Date': paidDisp,
      'Paid Name': r.name || '',
      'Phone Number': wa(r.phone),
      Email: /^void@razorpay\.com$/i.test(String(r.email || '').trim()) ? '' : (r.email || ''),
      'Payment mode': payModeLabel(r.pay_mode),
      'Conversion Mode': r.payment_status === 'manual' ? 'Offline' : 'Online',
      Type: typeLabel(r.level, r.amount),
      'Caller Name': r.setter_name || '',
      'Health Coach': r.coach_name || '',
      'Lead status': 'Enrolled',
    }
    // Web Batch/Course is 'VSL' for every lead (the Wellness sheet's "LLWC"
    // equivalent) — pre-filled into the empty cell, but still team-editable.
    const prefill = { 'Web Batch/Course': 'VSL', 'Alternate number': alt, Remarks: r.hc_remarks || '' }
    const typed = kept.get(p) || {}
    const row = COLUMNS.map(([h, kind], c) => (kind === 'app' ? (app[h] ?? '') : (typed[c] ?? prefill[h] ?? '')))
    row._sort = sortKey
    body.push(row)
  }
  body.sort((a, b) => String(a._sort).localeCompare(String(b._sort)))
  const rowsOut = body.map((r) => { const c = [...r]; return c })
  return [HEADER, ...rowsOut]
}

function buildSyncInfo(values, fingerprint, dataChangedAt) {
  const count = values.length - 1
  const firstDate = values.length > 1 ? values[1][HEADER.indexOf('Paid Date')] : ''
  return [
    ['Converted Leads', 'Written automatically from the CRM'],
    ['Data synced (last data change)', dataChangedAt || ''],
    ['Converted leads in sheet', String(count)],
    ['Converted from', firstDate || ''],
    ['Typed by hand', 'Access Batch, Web Batch/Course, Alternate number, Remarks and Freeze/Refund are kept (matched by phone number). Every other column is written from the CRM each cycle.'],
    ['Database', 'vsl_funnel'],
    ['Status', 'OK'],
    ['Sheet synced (last check)', nowIst()],
    ['Data fingerprint', fingerprint],
  ]
}

let _running = false
let _lastHash = ''
let _dataChangedAt = ''
export async function syncConvertedLeads() {
  if (_running) return { skipped: true }
  const id = await convertedSheetId()
  if (!isConfigured() || !id) return { skipped: true }
  _running = true
  try {
    const token = await accessToken()
    await ensureTabs(id, token)
    const cur = await sheets(`/${id}/values/${encodeURIComponent(`${TAB}!A:Z`)}`, token, 'GET')
    const existing = cur.values || []
    const next = await buildConvertedSheet(existing)
    const hash = crypto.createHash('sha1').update(JSON.stringify(next)).digest('hex')
    const changed = !(hash === _lastHash && existing.length === next.length)
    let appended = 0
    let newRows = []
    if (changed) {
      const head = (existing[0] || []).map((h) => String(h || '').trim().toLowerCase())
      const pi = head.findIndex((h) => h === 'phone number' || h === 'phone')
      const before = new Set(pi < 0 ? [] : existing.slice(1).map((r) => norm10(r[pi])))
      const added = next.slice(1).filter((r) => !before.has(norm10(r[HEADER.indexOf('Phone Number')])))
      appended = added.length
      // Run log: the people added to the sheet this run.
      newRows = added.map((r) => ({
        phone: norm10(r[HEADER.indexOf('Phone Number')]), name: r[HEADER.indexOf('Paid Name')] || '', what: 'Added to sheet',
        detail: [r[HEADER.indexOf('Paid Date')], r[HEADER.indexOf('Caller Name')] && `setter ${r[HEADER.indexOf('Caller Name')]}`,
          r[HEADER.indexOf('Health Coach')] && `coach ${r[HEADER.indexOf('Health Coach')]}`].filter(Boolean).join(' · '),
      }))
      await sheets(`/${id}/values/${encodeURIComponent(`${TAB}!A1:${LAST_COL}${next.length}`)}?valueInputOption=RAW`,
        token, 'PUT', { range: `${TAB}!A1:${LAST_COL}${next.length}`, values: next })
      const lastRow = Math.max(existing.length, next.length) + 5
      await sheets(`/${id}/values/${encodeURIComponent(`${TAB}!A${next.length + 1}:Z${lastRow}`)}:clear`, token, 'POST', {})
      await sheets(`/${id}/values/${encodeURIComponent(`${TAB}!${String.fromCharCode(65 + HEADER.length)}1:Z${lastRow}`)}:clear`, token, 'POST', {})
      _lastHash = hash
      _dataChangedAt = nowIst()
    }
    // Sync Info tab — small; refreshed every cycle so "last check" stays current.
    const info = buildSyncInfo(next, hash, _dataChangedAt || nowIst())
    await sheets(`/${id}/values/${encodeURIComponent(`${INFO_TAB}!A1:B${info.length}`)}?valueInputOption=RAW`,
      token, 'PUT', { range: `${INFO_TAB}!A1:B${info.length}`, values: info })
    return { converted: next.length - 1, appended, items: newRows, written: changed }
  } finally {
    _running = false
  }
}
