// ============================================================
// Pennovate lead IMPORT — a sibling of sheet-import.js, but for the separate
// Pennovate product. Polls its own Google Sheet (tab "Paid Leads") where the
// Pennovate checkout logs every paid order, and upserts each row into the
// shared `leads` table:
//   · keyed by normalised phone — idempotent, safe to re-run every cycle
//   · funnel='pennovate' so it lands under the "Pennovate" funnel filter
//     everywhere (dropdowns read tierSql('pennovate') → funnel='pennovate')
//   · source='pennovate' → excluded from every Google-Sheet EXPORT (the
//     exporters fence on source), and never auto-assigned to VSL setters
//     (roundRobinAssign excludes funnel='pennovate')
//   · EVERY row is a payment success → paid ✓, payment_status='success'
//   · every sheet ROW (not just one per phone) is mirrored into pennovate_orders,
//     which the Lead registry's visit logic reads as its own visit — so a ₹199
//     buyer who later joins Pennovate, or a repeat Pennovate order, shows as a
//     tagged Duplicate row like any other re-registration
// Sheet columns (first tab "Paid Leads"):
//   0 Name · 1 Email · 2 Phone No · 3 City · 4 Time · 5 Amount · 6 Status
// Reads via the same service account as the exporter — the sheet is already
// shared with it. Override the sheet id with PENNOVATE_SHEET_ID if it ever moves.
// ============================================================
import { query, pool } from '../db.js'
import { accessToken, sheets, isConfigured } from './google-sheets.js'
import { leadLogItem } from './cron-registry.js'

const SHEET_ID = (process.env.PENNOVATE_SHEET_ID || '154e6-3-Cd5QEEfvwJDomWMGbb_A4tagwZKhkhKuNT3Q').trim()
// The data lives on the "Paid Leads" tab — name it explicitly so adding other
// tabs later can't shift the import onto the wrong sheet.
const RANGE = encodeURIComponent("'Paid Leads'!A1:H100000")

export const pennovateImportEnabled = () => Boolean(SHEET_ID) && isConfigured()

// "917980154641" → "7980154641" (DB stores bare 10-digit numbers). Sheets often
// hand phones back as floats ("7.98e11"/"...0"), so strip non-digits first.
const normPhone = (v) => {
  let d = String(v || '').replace(/\D/g, '')
  if (d.length === 12 && d.startsWith('91')) d = d.slice(2)
  if (d.length === 11 && d.startsWith('0')) d = d.slice(1)
  return d.length >= 10 ? d.slice(-10) : ''
}

// Pennovate logs IST wall-clock as "30-07-2026, 12:56 PM" (DD-MM-YYYY, h:mm AM/PM).
// Build the timestamp as IST (+05:30) so it doesn't drift a day like the ₹199
// sheet's naive to_timestamp did.
const parseDate = (v) => {
  const s = String(v || '').trim()
  if (!s) return null
  const m = /^(\d{1,2})-(\d{1,2})-(\d{4})[, ]+(\d{1,2}):(\d{2})\s*(AM|PM)?/i.exec(s)
  if (m) {
    let hh = +m[4]
    const ap = (m[6] || '').toUpperCase()
    if (ap === 'PM' && hh < 12) hh += 12
    if (ap === 'AM' && hh === 12) hh = 0
    const pad = (n) => String(n).padStart(2, '0')
    const iso = `${m[3]}-${pad(+m[2])}-${pad(+m[1])}T${pad(hh)}:${m[5]}:00+05:30`
    const d = new Date(iso)
    return Number.isNaN(d.getTime()) ? null : d.toISOString()
  }
  const d = new Date(s)
  return Number.isNaN(d.getTime()) ? null : d.toISOString()
}

// One row per Pennovate sheet row (a paid order). A MIRROR of the sheet, rebuilt
// each import, so edited/removed sheet rows never leave stale visits behind.
let _ordersReady = null
export function ensurePennovateOrders() {
  if (!_ordersReady) {
    _ordersReady = (async () => {
      // LOOK FIRST (2026-11-15). A catalog read never waits on a lock, but CREATE INDEX
      // IF NOT EXISTS takes a lock on pennovate_orders even when the index is already
      // there. That day a stalled import held the table for 2 hours, and on every
      // freshly started server each page that counts registry visits (Analytics, Sales
      // Board, Ad Farmer's leads) hung behind it. So only create what is missing.
      const { rows: [have] } = await query(
        `SELECT to_regclass('pennovate_orders') IS NOT NULL AS tbl,
                to_regclass('pennovate_orders_phone') IS NOT NULL AS idx`)
      if (!have?.tbl) {
        await query(`CREATE TABLE IF NOT EXISTS pennovate_orders (
          sheet_row INT PRIMARY KEY,
          phone TEXT NOT NULL,
          purchased_at TIMESTAMPTZ NOT NULL,
          name TEXT, amount TEXT, status TEXT,
          synced_at TIMESTAMPTZ NOT NULL DEFAULT now() )`)
      }
      if (!have?.idx) await query(`CREATE INDEX IF NOT EXISTS pennovate_orders_phone ON pennovate_orders (phone, purchased_at)`)
    })().catch((e) => { _ordersReady = null; throw e })
  }
  return _ordersReady
}

// Any fixed number unique to this job; pg_advisory_xact_lock frees it at COMMIT/ROLLBACK.
const PENNOVATE_ORDERS_LOCK = 7_310_428_001

let _running = false
export async function importPennovateLeads() {
  if (!pennovateImportEnabled() || _running) return { skipped: true }
  _running = true
  try {
    const token = await accessToken()
    const j = await sheets(`/${SHEET_ID}/values/${RANGE}`, token)
    const rows = j.values || []
    if (rows.length < 2) return { rows: 0, upserted: 0 }
    const head = rows[0].map((h) => String(h || '').trim().toLowerCase())
    const find = (...names) => {
      for (const n of names) { const i = head.indexOf(n); if (i !== -1) return i }
      return -1
    }
    const ix = {
      name: find('name'),
      email: find('email'),
      phone: find('phone no', 'phone', 'whatsapp', 'phone number', 'mobile'),
      city: find('city'),
      date: find('time', 'date', 'datetime'),
      amount: find('amount'),
      status: find('status'),
    }
    if (ix.phone === -1) throw new Error('Phone column not found — Pennovate sheet layout changed?')

    // One row per phone; the latest row wins (fresher details / newest order).
    // `orders` keeps EVERY row — each is its own paid order / registry visit.
    const byPhone = new Map()
    const orders = []
    rows.slice(1).forEach((r, i) => {
      const phone = normPhone(r[ix.phone])
      if (!phone) return
      byPhone.set(phone, r) // later rows overwrite earlier → last occurrence kept
      orders.push({ sheetRow: i + 2, phone, r })
    })

    // The rows as they were before this run — for the run log (read only).
    const { rows: was } = await query(
      'SELECT phone, name, email, paid, payment_status, converted, funnel FROM leads WHERE phone = ANY($1::text[])', [[...byPhone.keys()]])
    const before = new Map(was.map((w) => [w.phone, w]))
    const items = []
    let upserted = 0
    for (const [phone, r] of byPhone) {
      const g = (i) => (i === -1 ? null : (String(r[i] ?? '').trim() || null))
      const regAt = parseDate(g(ix.date))
      // Every Pennovate sheet row is a completed payment.
      const { rows: [after] } = await query(
        `INSERT INTO leads (phone, name, email, registered_at, funnel, source, source_detail,
            paid, paid_at, payment_status)
         VALUES ($1, $2, $3, COALESCE($4::timestamptz, now()), 'pennovate', 'pennovate', 'pennovate-sheet',
            TRUE, COALESCE($4::timestamptz, now()), 'success')
         ON CONFLICT (phone) DO UPDATE SET
            -- never clobber richer existing data; only fill gaps / upgrade payment
            name             = COALESCE(NULLIF(leads.name, ''), EXCLUDED.name),
            email            = COALESCE(NULLIF(leads.email, ''), EXCLUDED.email),
            funnel           = 'pennovate',
            source           = COALESCE(NULLIF(leads.source, ''), 'pennovate'),
            source_detail    = COALESCE(NULLIF(leads.source_detail, ''), 'pennovate-sheet'),
            paid             = TRUE,
            paid_at          = COALESCE(leads.paid_at, EXCLUDED.paid_at),
            payment_status   = 'success',
            updated_at       = now()
         RETURNING (xmax = 0) AS inserted, name, email, paid, payment_status, converted, funnel`,
        [phone, g(ix.name), g(ix.email), regAt],
      )
      upserted += 1
      const it = leadLogItem(phone, before.get(phone), after)
      if (it) items.push({ ...it, at: regAt })
    }

    // Rebuild the order mirror in one transaction (readers never see it half
    // empty). A row without a parseable time takes the lead's registration date.
    // The advisory lock serialises rebuilds across PROCESSES (prod + a local dev
    // backend on the same DB): a second run waits for the first to commit, then
    // its DELETE sees those rows, so the inserts can't hit a duplicate sheet_row.
    await ensurePennovateOrders()
    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      // A run that stalls mid-rebuild (a laptop's local backend going to sleep) must not
      // hold this table and lock for hours — on 2026-11-15 one did for 2 h, blocking the
      // live import. The DB now ends a session left idle inside this transaction after
      // 2 minutes, and a run waiting for the lock gives up after 60 s and tries again on
      // the next tick instead of piling up connections behind it.
      await client.query("SET LOCAL idle_in_transaction_session_timeout = '2min'")
      await client.query("SET LOCAL lock_timeout = '60s'")
      await client.query('SELECT pg_advisory_xact_lock($1::bigint)', [PENNOVATE_ORDERS_LOCK])
      await client.query('DELETE FROM pennovate_orders')
      for (const o of orders) {
        const g = (i) => (i === -1 ? null : (String(o.r[i] ?? '').trim() || null))
        await client.query(
          `INSERT INTO pennovate_orders (sheet_row, phone, purchased_at, name, amount, status)
           VALUES ($1, $2, COALESCE($3::timestamptz,
                     (SELECT registered_at FROM leads WHERE phone = $2), now()), $4, $5, $6)`,
          [o.sheetRow, o.phone, parseDate(g(ix.date)), g(ix.name), g(ix.amount), g(ix.status)],
        )
      }
      await client.query('COMMIT')
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {})
      throw e
    } finally {
      client.release()
    }
    return { rows: rows.length - 1, people: byPhone.size, upserted, orders: orders.length, items,
      added: items.filter((i) => i.what === 'New lead').length, changed: items.filter((i) => i.what === 'Updated').length }
  } finally {
    _running = false
  }
}
