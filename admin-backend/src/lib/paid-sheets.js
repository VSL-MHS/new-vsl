// Sales → Paid Leads (the user's call, 2026-11-30): the L1 and L2 paid Google Sheets → public.paid_leads.
//
// Each sheet's first tab is read whole (it is small: a few thousand rows × a few columns) and its
// rows REPLACE that sheet's own rows (source = 'sheet:<id>') — so a row added, edited or deleted in
// the sheet shows the same way here. The 2026-11-30 L1 CSV (source 'csv') is never touched.
// A sheet whose values have not changed since the last run is skipped (sha1 of the values).
//
// Columns are found by their header text, so moving a column in the sheet doesn't break anything:
//   name  · "Paid Name" / "Name"        phone · "Phone Number" / "Number" / "Mobile"
//   alt   · "Alternate …"                 date  · "… Paid Date" / "Date"
//
// Runs every minute on the server (index.js, 'paid-sheets' job — off where SHEET_JOBS_OFF=true),
// and on demand when Sales → Paid Leads opens and the last run is over a minute old (syncIfStale).
import crypto from 'node:crypto'
import { pool } from '../db.js'
import { accessToken, sheets, isConfigured } from './google-sheets.js'
import { normalizePhone } from './lead-sheet-import.js'

export const PAID_SHEETS = [
  { level: 'L1', id: process.env.PAID_L1_SHEET_ID || '1UOE9gkFQU2gYG2TmLvyzEBmFCF2l3habOcgpxl9WK38', label: 'L1 PAID VSL' },
  { level: 'L2', id: process.env.PAID_L2_SHEET_ID || '15fZ9EZKkLjGCmYlHrEp1wUwMGoYb1joy5UsXW4h0SAw', label: 'L2 Paid Vsl' },
]
export const paidSheetsEnabled = () => isConfigured() && PAID_SHEETS.some((s) => s.id)

const MON = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 }
const ymd = (y, m, d) => {
  const t = new Date(Date.UTC(y, m, d))
  return y >= 2000 && y <= 2100 && t.getUTCMonth() === m && t.getUTCDate() === d ? t.toISOString().slice(0, 10) : null
}
// "1-Jan-2026", "24-Sep-2026", "24/09/2026", "2026-09-24" → "2026-09-24"; anything else → null.
export function paidDay(raw) {
  const v = String(raw ?? '').trim()
  let m = /^(\d{1,2})[-\s/]([A-Za-z]{3,9})[-\s/,]+(\d{4})$/.exec(v)
  if (m && MON[m[2].toLowerCase().slice(0, 3)] != null) return ymd(+m[3], MON[m[2].toLowerCase().slice(0, 3)], +m[1])
  m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(v)
  if (m) return ymd(+m[3], +m[2] - 1, +m[1])
  m = /^(\d{4})-(\d{2})-(\d{2})/.exec(v)
  if (m) return ymd(+m[1], +m[2] - 1, +m[3])
  return null
}

// Header row → the column index of each field we keep.
export function headerMap(head) {
  const h = head.map((c) => String(c || '').trim().toLowerCase().replace(/\s+/g, ' '))
  const find = (...tests) => { for (const t of tests) { const i = h.findIndex(t); if (i >= 0) return i } return -1 }
  return {
    name: find((x) => x === 'paid name', (x) => x === 'name', (x) => /\bname\b/.test(x) && !/batch|course|group|caller/.test(x)),
    phone: find((x) => x === 'phone number', (x) => x === 'number', (x) => /^(mobile|phone|whatsapp)/.test(x)),
    alt: find((x) => x.startsWith('alternate')),
    date: find((x) => /paid date/.test(x), (x) => x === 'date'),
  }
}

// Sheet values (first row = header) → rows for paid_leads. Rows with no name, number or date are skipped.
export function sheetRows(values, sheet) {
  const [head = [], ...body] = values || []
  const col = headerMap(head)
  if (col.phone < 0) throw new Error(`${sheet.label}: no phone-number column in the header`)
  const cell = (r, i) => (i >= 0 ? String(r[i] ?? '').trim() : '')
  const out = []
  body.forEach((r, k) => {
    const name = cell(r, col.name); const raw = cell(r, col.phone); const when = cell(r, col.date)
    if (!name && !raw && !when) return
    out.push({ phone: normalizePhone(raw), phone_raw: raw || null, alt_phone: normalizePhone(cell(r, col.alt)),
      name: name || null, paid_on: paidDay(when), sheet_row: k + 2 })
  })
  return out
}

const state = { at: 0, running: null, last: {} }   // last[level] = { hash, rows, at, error }

async function syncOne(token, sheet) {
  const meta = await sheets(`/${sheet.id}?fields=sheets.properties.title`, token, 'GET')
  const tab = meta.sheets?.[0]?.properties?.title
  if (!tab) throw new Error(`${sheet.label}: the sheet has no tabs`)
  const v = await sheets(`/${sheet.id}/values/${encodeURIComponent(`'${tab}'!A:Z`)}`, token, 'GET')
  const hash = crypto.createHash('sha1').update(JSON.stringify(v.values || [])).digest('hex')
  const prev = state.last[sheet.level]
  if (prev?.hash === hash && !prev.error) { state.last[sheet.level] = { ...prev, checkedAt: new Date().toISOString() }; return { level: sheet.level, changed: false, rows: prev.rows } }
  const rows = sheetRows(v.values, sheet)
  const source = `sheet:${sheet.id}`
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    // One writer at a time per sheet (the server job and a page-open sync can overlap).
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [source])
    await client.query('DELETE FROM paid_leads WHERE source = $1', [source])
    if (rows.length) {
      const pick = (k) => rows.map((r) => r[k])
      await client.query(
        `INSERT INTO paid_leads (phone, phone_raw, alt_phone, name, paid_on, sheet_row, level, source, source_file)
         SELECT u.*, $7::text, $8::text, $9::text
           FROM unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::date[], $6::int[]) AS u`,
        [pick('phone'), pick('phone_raw'), pick('alt_phone'), pick('name'), pick('paid_on'), pick('sheet_row'), sheet.level, source, sheet.label],
      )
    }
    await client.query('COMMIT')
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {})
    throw e
  } finally { client.release() }
  const at = new Date().toISOString()
  state.last[sheet.level] = { hash, rows: rows.length, at, checkedAt: at, error: null }
  return { level: sheet.level, changed: true, rows: rows.length }
}

// Read both sheets now. Never two runs at once in this process.
export function syncPaidSheets() {
  if (state.running) return state.running
  state.running = (async () => {
    const token = await accessToken()
    const out = []
    for (const s of PAID_SHEETS.filter((x) => x.id)) {
      try { out.push(await syncOne(token, s)) } catch (e) {
        state.last[s.level] = { ...(state.last[s.level] || {}), error: e.message, checkedAt: new Date().toISOString() }
        out.push({ level: s.level, error: e.message })
      }
    }
    state.at = Date.now()
    return out
  })().finally(() => { state.running = null })
  return state.running
}

// Sales → Paid Leads opening: sync first when the last run is over `maxAgeMs` old (waits at most `waitMs`).
export async function syncIfStale(maxAgeMs = 60e3, waitMs = 15e3) {
  if (!paidSheetsEnabled() || Date.now() - state.at < maxAgeMs) return
  await Promise.race([syncPaidSheets().catch(() => {}), new Promise((r) => setTimeout(r, waitMs))])
}

export const paidSheetsStatus = () => PAID_SHEETS.map((s) => ({ level: s.level, label: s.label, ...(state.last[s.level] || {}) }))
