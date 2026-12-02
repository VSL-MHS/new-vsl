// ============================================================
// Sheet lead IMPORT — the reverse of google-sheets.js (which exports).
//
// Polls the external Google Sheet (SHEET_IMPORT_ID, first tab) where another
// ₹199 site (consult.myhealthschool.in) logs its checkouts, and upserts every
// row into the shared `leads` table:
//   · keyed by normalised phone — idempotent, safe to re-run every cycle
//   · source='sheet' so these leads are identifiable AND excluded from every
//     Google-Sheet export (the exporters fence on it) — imported leads must
//     never round-trip back out to other sheets
//   · payment_success → paid ✓, payment_failed → failed, order_created → pending
//   · lands on the Leads page under 199 - MHS (consult host) and flows to
//     setters via the existing auto-assign scheduler (Leads Logic pool)
// Reads via the same service account as the exporter — share the sheet with it.
// ============================================================
import { query } from '../db.js'
import { accessToken, sheets, isConfigured } from './google-sheets.js'
import { leadLogItem } from './cron-registry.js'

// Inlined (not imported from routes/admin.js) so this module stays
// self-contained and can be deployed to prod on its own.
async function currentBatchCode() {
  const a = await query(
    `SELECT code FROM batches WHERE status = 'Active' AND end_date >= CURRENT_DATE ORDER BY start_date LIMIT 1`)
  if (a.rows[0]) return a.rows[0].code
  const u = await query(
    `SELECT code FROM batches WHERE status = 'Upcoming' AND end_date >= CURRENT_DATE ORDER BY start_date LIMIT 1`)
  return u.rows[0]?.code || null
}

const SHEET_ID = (process.env.SHEET_IMPORT_ID || '').trim()

export const sheetImportEnabled = () => Boolean(SHEET_ID) && isConfigured()

// "919942677763" → "9942677763" (DB stores bare 10-digit numbers)
const normPhone = (v) => {
  let d = String(v || '').replace(/\D/g, '')
  if (d.length === 12 && d.startsWith('91')) d = d.slice(2)
  if (d.length === 11 && d.startsWith('0')) d = d.slice(1)
  return d.length >= 10 ? d.slice(-10) : ''
}

// The sheet mixes ISO timestamps and dd/mm/yyyy strings.
const parseDate = (v) => {
  const s = String(v || '').trim()
  if (!s) return null
  const m = /^(\d{2})\/(\d{2})\/(\d{4})(?:[ T](\d{2}):(\d{2}))?/.exec(s)
  if (m) {
    const d = new Date(Date.UTC(+m[3], +m[2] - 1, +m[1], +(m[4] || 0), +(m[5] || 0)))
    return Number.isNaN(d.getTime()) ? null : d.toISOString()
  }
  const d = new Date(s)
  return Number.isNaN(d.getTime()) ? null : d.toISOString()
}

let _running = false
export async function importSheetLeads() {
  if (!sheetImportEnabled() || _running) return { skipped: true }
  _running = true
  try {
    const token = await accessToken()
    // No tab prefix in the range → the FIRST tab ("Sheet 1"), whatever its name.
    const j = await sheets(`/${SHEET_ID}/values/A1:P100000`, token)
    const rows = j.values || []
    if (rows.length < 2) return { rows: 0, upserted: 0 }
    const head = rows[0].map((h) => String(h || '').trim().toUpperCase())
    const col = (name) => head.indexOf(name)
    const ix = {
      date: col('DATE'), name: col('NAME'), email: col('EMAIL'), phone: col('WHATSAPP'),
      orderId: col('ORDER_ID'), status: col('ORDER_STATUS'),
      utmSource: col('UTM_SOURCE'), utmMedium: col('UTM_MEDIUM'), utmCampaign: col('UTM_CAMPAIGN'),
      utmContent: col('UTM_CONTENT'), utmTerm: col('UTM_TERM'),
      fbclid: col('FBCLID'), gclid: col('GCLID'), landing: col('LANDING_PAGE_URL'),
      converted: col('CONVERTED LEAD'),
    }
    if (ix.phone === -1) throw new Error('WHATSAPP column not found — sheet layout changed?')

    // Collapse repeat rows per phone: best payment status wins; latest row's
    // details win otherwise (later attempts carry fresher utm/order data).
    const rank = { payment_success: 3, payment_failed: 2, order_created: 1 }
    const byPhone = new Map()
    for (const r of rows.slice(1)) {
      const phone = normPhone(r[ix.phone])
      if (!phone) continue
      const cur = byPhone.get(phone)
      const status = String(r[ix.status] || '').trim().toLowerCase()
      if (!cur || (rank[status] || 0) >= (rank[cur.status] || 0)) {
        byPhone.set(phone, { r, status, converted: cur?.converted || /converted/i.test(String(r[ix.converted] || '')) })
      } else if (/converted/i.test(String(r[ix.converted] || ''))) {
        cur.converted = true
      }
    }

    const batch = await currentBatchCode().catch(() => null)
    // The rows as they were before this run — for the run log (read only).
    const { rows: was } = await query(
      'SELECT phone, name, email, paid, payment_status, converted, funnel FROM leads WHERE phone = ANY($1::text[])', [[...byPhone.keys()]])
    const before = new Map(was.map((w) => [w.phone, w]))
    const items = []
    let upserted = 0
    for (const [phone, { r, status, converted }] of byPhone) {
      const g = (i) => (i === -1 ? null : (String(r[i] ?? '').trim() || null))
      const paid = status === 'payment_success'
      const payStatus = paid ? 'success' : status === 'payment_failed' ? 'failed' : null
      const regAt = parseDate(g(ix.date))
      const { rows: [after] } = await query(
        `INSERT INTO leads (phone, name, email, registered_at, funnel, source, source_detail,
            rzp_order_id, paid, paid_at, payment_status, converted, batch_code,
            utm_source, utm_medium, utm_campaign, utm_content, utm_term, fbclid, gclid, landing_page_url)
         VALUES ($1, $2, $3, COALESCE($4::timestamptz, now()), 'paid', 'sheet', 'mhs-199-sheet',
            $5, $6, CASE WHEN $6 THEN COALESCE($4::timestamptz, now()) END, $7, $8, $9,
            $10, $11, $12, $13, $14, $15, $16, $17)
         ON CONFLICT (phone) DO UPDATE SET
            -- never clobber richer existing data; only fill gaps / upgrade payment
            name             = COALESCE(NULLIF(leads.name, ''), EXCLUDED.name),
            email            = COALESCE(NULLIF(leads.email, ''), EXCLUDED.email),
            rzp_order_id     = COALESCE(leads.rzp_order_id, EXCLUDED.rzp_order_id),
            paid             = leads.paid OR EXCLUDED.paid,
            paid_at          = COALESCE(leads.paid_at, EXCLUDED.paid_at),
            payment_status   = CASE WHEN leads.paid OR leads.payment_status IN ('success','manual')
                                    THEN leads.payment_status
                                    ELSE COALESCE(EXCLUDED.payment_status, leads.payment_status) END,
            -- The sheet never marks a lead converted (2026-11-23): a conversion counts
            -- only once a coach records it and a manager approves it.
            converted        = leads.converted,
            utm_source       = COALESCE(leads.utm_source, EXCLUDED.utm_source),
            utm_medium       = COALESCE(leads.utm_medium, EXCLUDED.utm_medium),
            utm_campaign     = COALESCE(leads.utm_campaign, EXCLUDED.utm_campaign),
            utm_content      = COALESCE(leads.utm_content, EXCLUDED.utm_content),
            utm_term         = COALESCE(leads.utm_term, EXCLUDED.utm_term),
            fbclid           = COALESCE(leads.fbclid, EXCLUDED.fbclid),
            gclid            = COALESCE(leads.gclid, EXCLUDED.gclid),
            landing_page_url = COALESCE(leads.landing_page_url, EXCLUDED.landing_page_url),
            updated_at       = now()
         RETURNING (xmax = 0) AS inserted, name, email, paid, payment_status, converted, funnel`,
        [phone, g(ix.name), g(ix.email), regAt,
          g(ix.orderId), paid, payStatus, false /* never converted from the sheet */, batch,
          g(ix.utmSource), g(ix.utmMedium), g(ix.utmCampaign), g(ix.utmContent), g(ix.utmTerm),
          g(ix.fbclid), g(ix.gclid), g(ix.landing)],
      )
      upserted += 1
      const it = leadLogItem(phone, before.get(phone), after)
      if (it) items.push({ ...it, at: regAt })
    }
    return { rows: rows.length - 1, people: byPhone.size, upserted, items,
      added: items.filter((i) => i.what === 'New lead').length, changed: items.filter((i) => i.what === 'Updated').length }
  } finally {
    _running = false
  }
}
