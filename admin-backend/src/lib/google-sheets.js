import crypto from 'node:crypto'
import { config } from '../config.js'
import { query } from '../db.js'
import { getSettings, setSetting } from './settings.js'

// ============================================================
// Google Sheets export — mirrors the Leads registry into a sheet.
// Service-account JWT flow (no per-request login, no expiring refresh token).
// Plain REST via fetch, so no extra npm dependency.
// ============================================================

export function isConfigured() {
  const g = config.google
  return Boolean(g.serviceAccountEmail && g.serviceAccountKey)
}

// Pull the spreadsheet id out of a full URL (or accept a bare id).
export function spreadsheetIdFromUrl(url) {
  const s = String(url || '').trim()
  const m = s.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/)
  if (m) return m[1]
  return /^[a-zA-Z0-9-_]{20,}$/.test(s) ? s : null
}

const b64url = (input) =>
  Buffer.from(input).toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_')

// Mint a short-lived access token by signing a JWT with the service-account
// private key (RS256) and exchanging it at Google's token endpoint.
export async function accessToken() {
  const { serviceAccountEmail, serviceAccountKey } = config.google
  if (!serviceAccountEmail || !serviceAccountKey) {
    throw new Error('Google service account is not configured on the server')
  }
  const now = Math.floor(Date.now() / 1000)
  const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))
  const claim = b64url(JSON.stringify({
    iss: serviceAccountEmail,
    scope: 'https://www.googleapis.com/auth/spreadsheets',
    aud: 'https://oauth2.googleapis.com/token',
    iat: now,
    exp: now + 3600,
  }))
  const unsigned = `${header}.${claim}`
  let signature
  try {
    signature = crypto.createSign('RSA-SHA256').update(unsigned).sign(serviceAccountKey)
  } catch (e) {
    throw new Error(`Google auth failed — bad service-account private key (${e.message})`)
  }
  const jwt = `${unsigned}.${b64url(signature)}`

  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: jwt,
    }),
  })
  const j = await res.json().catch(() => ({}))
  if (!res.ok || !j.access_token) {
    const detail = j.error_description || j.error || `${res.status}`
    throw new Error(`Google auth failed (${detail}) — check the service account key and that the Sheets API is enabled`)
  }
  return j.access_token
}

// Columns mirror the reference sheet (Leads tab).
const HEADER = [
  'DATE', 'NAME', 'WHATSAPP', 'AMOUNT', 'ORDER_ID', 'ORDER_STATUS',
  'UTM_SOURCE', 'UTM_MEDIUM', 'UTM_CAMPAIGN', 'UTM_CONTENT', 'UTM_TERM',
  'FBCLID', 'GCLID', 'LANDING_PAGE_URL', 'CONVERTED LEAD',
]
const ts = (v) => {
  if (!v) return ''
  const d = v instanceof Date ? v : new Date(v)
  return Number.isNaN(d.getTime()) ? String(v).slice(0, 19) : d.toISOString().slice(0, 19).replace('T', ' ')
}
const wa = (p) => { const d = String(p || '').replace(/\D/g, ''); return d ? (d.length === 10 ? `91${d}` : d) : '' }

// Per-ORDER status. When a row is a real order (submission) its own paid flag
// decides success vs order_created. Razorpay failures are NOT recorded per order
// (only on the lead), so an unpaid order reads "order_created"; a lead with no
// order at all keeps its own lead-level status (incl. payment_failed).
function orderStatus(r) {
  if (r.has_sub) {
    if (r.sub_paid) return 'payment_success'
    // This order wasn't paid. Razorpay failures aren't stored per order, so infer
    // from the person: if they FAILED and never paid at all, treat their unpaid
    // orders as failed attempts; otherwise it's just an order created (abandoned).
    if (!r.lead_paid && r.payment_status === 'failed') return 'payment_failed'
    return 'order_created'
  }
  if (r.lead_paid) return 'payment_success'
  if (r.payment_status === 'failed') return 'payment_failed'
  if (r.lead_order) return 'order_created'
  return ''
}

// ONE ROW PER ORDER: a customer who ordered or paid more than once appears once
// per order (no de-duplication). A lead with no order still gets a single row
// (blank order fields), so the leads flow stays complete.
function rowFor(r) {
  // For older leads (before granular capture) fall back to the source +
  // source_detail ("campaign › ad") we did record, so the columns aren't empty.
  const detail = String(r.source_detail || '').split(' › ')
  return [
    ts(r.has_sub ? r.sub_created : r.registered_at),
    r.lead_name || '',
    wa(r.phone),
    r.amount != null ? Number(r.amount) : '',
    (r.has_sub ? r.sub_order : r.lead_order) || '',
    orderStatus(r),
    r.utm_source || r.source || '',
    r.utm_medium || '',
    r.utm_campaign || detail[0] || '',
    r.utm_content || detail[1] || '',
    r.utm_term || '',
    r.fbclid || '',
    r.gclid || '',
    r.landing_page_url || '',
    r.converted ? 'yes' : '',
  ]
}

// Make sure the "Leads" and "REPORT" tabs exist (rename the default Sheet1 → Leads).
async function ensureTabs(id, token) {
  const meta = await sheets(`/${id}?fields=sheets.properties`, token, 'GET')
  const tabs = (meta.sheets || []).map((s) => s.properties)
  const has = (t) => tabs.some((p) => p.title === t)
  const requests = []
  if (!has('Leads')) {
    const first = tabs.find((p) => p.title === 'Sheet1') || tabs[0]
    if (first) requests.push({ updateSheetProperties: { properties: { sheetId: first.sheetId, title: 'Leads' }, fields: 'title' } })
    else requests.push({ addSheet: { properties: { title: 'Leads' } } })
  }
  if (!has('REPORT')) requests.push({ addSheet: { properties: { title: 'REPORT' } } })
  if (requests.length) await sheets(`/${id}:batchUpdate`, token, 'POST', { requests })
}

export async function sheets(path, token, method, body) {
  const res = await fetch(`https://sheets.googleapis.com/v4/spreadsheets${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  })
  if (!res.ok) {
    const t = await res.text().catch(() => '')
    throw new Error(`Sheets API ${res.status}: ${t.slice(0, 160)}`)
  }
  return res.json().catch(() => ({}))
}

// Overwrite the linked sheet with the full leads registry (newest first) in the
// reference format, plus a REPORT metrics tab.
export async function syncLeadsToSheet() {
  const { sheets_url: url } = await getSettings(['sheets_url'])
  const id = spreadsheetIdFromUrl(url)
  if (!id) throw new Error('No Google Sheet linked — paste the sheet link in Settings first')

  const token = await accessToken()
  await ensureTabs(id, token)

  // ONE ROW PER ORDER (submission), not per person. LEFT JOIN so a lead with no
  // order still contributes one row (its order fields blank) — repeat orders /
  // repeat payments each get their own row, so a double payer shows twice.
  const { rows } = await query(
    `SELECT l.phone, l.name AS lead_name, l.registered_at, l.paid AS lead_paid, l.payment_status,
            l.rzp_order_id AS lead_order,
            -- Converted = the app-wide rule (coach marked the 1:1 paid OR the manual
            -- flag) — the bare flag stopped being set when coaches mark paid.
            (l.converted IS TRUE OR (l.hc_status = 'done' AND (l.hc_data->>'status' = 'paid' AND COALESCE(l.hc_data->>'conv_pending', '') <> 'true'))) AS converted,
            l.source, l.source_detail,
            l.utm_source, l.utm_medium, l.utm_campaign, l.utm_content, l.utm_term,
            l.fbclid, l.gclid, l.landing_page_url,
            (s.id IS NOT NULL) AS has_sub, s.rzp_order_id AS sub_order,
            s.paid AS sub_paid, s.created_at AS sub_created,
            COALESCE(s.amount, (SELECT p.amount FROM payments p WHERE p.phone = l.phone ORDER BY p.created_at DESC LIMIT 1)) AS amount
       FROM leads l
       LEFT JOIN submissions s ON s.phone = l.phone
      -- Imported sheet leads aren't re-exported UNLESS they later transacted here
      -- (any real order/payment in our funnel), so a returning payer still shows.
      WHERE l.source IS DISTINCT FROM 'sheet'
         OR EXISTS (SELECT 1 FROM submissions x WHERE x.phone = l.phone)
      ORDER BY COALESCE(s.created_at, l.registered_at) DESC`,
  )
  const values = [HEADER, ...rows.map(rowFor)]

  // Leads tab
  await sheets(`/${id}/values/Leads!A:Z:clear`, token, 'POST', {})
  await sheets(`/${id}/values/Leads!A1?valueInputOption=RAW`, token, 'PUT', { range: 'Leads!A1', values })

  // REPORT tab — rows are now per ORDER, so people-level metrics dedupe by phone
  // first (each lead appears at least once). Revenue sums PAID orders, so a double
  // payer is counted twice — matching the un-deduped rows above.
  const people = new Map()
  for (const r of rows) if (!people.has(r.phone)) people.set(r.phone, r)
  const peopleArr = [...people.values()]
  const paidPeople = peopleArr.filter((r) => r.lead_paid)
  const orders = rows.filter((r) => r.has_sub)
  const paidOrders = orders.filter((r) => r.sub_paid)
  const revenue = paidOrders.reduce((s, r) => s + Number(r.amount || 0), 0)
  const report = [
    ['METRIC', 'COUNT'],
    ['Total leads (people)', peopleArr.length],
    ['Total orders', orders.length],
    ['Paid orders', paidOrders.length],
    ['Paid customers', paidPeople.length],
    ['Failed payments', peopleArr.filter((r) => r.payment_status === 'failed' && !r.lead_paid).length],
    ['Conversion rate', peopleArr.length ? `${((paidPeople.length / peopleArr.length) * 100).toFixed(1)}%` : '0%'],
    ['Total revenue (₹)', revenue],
    ['Last synced', ts(new Date().toISOString())],
  ]
  await sheets(`/${id}/values/REPORT!A:Z:clear`, token, 'POST', {})
  await sheets(`/${id}/values/REPORT!A1?valueInputOption=RAW`, token, 'PUT', { range: 'REPORT!A1', values: report })

  await setSetting('sheets_last_sync', new Date().toISOString())
  return rows.length
}

// Fire-and-forget — used after a new lead / payment so the sheet stays live.
// Silently no-ops when Google or the sheet link isn't set up yet.
export async function syncLeadsToSheetSafe() {
  try {
    if (!isConfigured()) return
    const { sheets_url: url } = await getSettings(['sheets_url'])
    if (!spreadsheetIdFromUrl(url)) return
    await syncLeadsToSheet()
  } catch (e) {
    // eslint-disable-next-line no-console
    console.error('[sheets] auto-sync skipped:', e.message)
  }
}
