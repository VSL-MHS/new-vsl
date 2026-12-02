import crypto from 'node:crypto'
import { config } from '../config.js'
import { query } from '../db.js'
import { setSetting } from './settings.js'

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
async function accessToken() {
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

// Columns mirror the reference sheet (Leads tab). No TYPE column — the tab lists
// checkout/payment activity only (one row per attempt), and ORDER_STATUS already
// says whether it was payment_success / order_created / payment_failed.
const HEADER = [
  'DATE', 'NAME', 'WHATSAPP', 'AMOUNT', 'ORDER_ID', 'ORDER_STATUS',
  'UTM_SOURCE', 'UTM_MEDIUM', 'UTM_CAMPAIGN', 'UTM_CONTENT', 'UTM_TERM',
  'FBCLID', 'GCLID', 'LANDING_PAGE_URL', 'CONVERTED LEAD',
]
// IST wall-clock as 'YYYY-MM-DD HH:MM:SS'. Timestamps are stored in UTC, so shift
// by +5:30 and format off the (now IST-shifted) UTC fields. Keeping this fixed
// layout means a plain string sort is still a chronological sort.
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000
const ts = (v) => {
  if (!v) return ''
  const d = v instanceof Date ? v : new Date(v)
  if (Number.isNaN(d.getTime())) return String(v).slice(0, 19)
  return new Date(d.getTime() + IST_OFFSET_MS).toISOString().slice(0, 19).replace('T', ' ')
}
const wa = (p) => { const d = String(p || '').replace(/\D/g, ''); return d ? (d.length === 10 ? `91${d}` : d) : '' }

function orderStatus(l) {
  if (l.paid) return 'payment_success'
  if (l.payment_status === 'failed') return 'payment_failed'
  if (l.rzp_order_id) return 'order_created'
  return ''
}

// One row per checkout attempt (repeat payments each get their own row).
function rowFor(l) {
  // For older leads (before granular capture) fall back to the source +
  // source_detail ("campaign › ad") we did record, so the columns aren't empty.
  const detail = String(l.source_detail || '').split(' › ')
  return [
    ts(l.registered_at),
    l.name || '',
    wa(l.phone),
    l.amount != null ? Number(l.amount) : '',
    l.rzp_order_id || '',
    orderStatus(l),
    l.utm_source || l.source || '',
    l.utm_medium || '',
    l.utm_campaign || detail[0] || '',
    l.utm_content || detail[1] || '',
    l.utm_term || '',
    l.fbclid || '',
    l.gclid || '',
    l.landing_page_url || '',
    l.converted ? 'yes' : '',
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

async function sheets(path, token, method, body) {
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
  // The ₹199 funnel writes to its OWN dedicated sheet (config.sheets199Url) and
  // ONLY its own leads — identified by application_event_id (set by the ₹199
  // register flow) or the consult.doctorfarmer.org landing page. The ₹50 funnel
  // keeps its shared vsl-crm sheet, minus these ₹199 leads.
  const url = config.sheets199Url
  const id = spreadsheetIdFromUrl(url)
  if (!id) throw new Error('No ₹199 Google Sheet configured — set SHEET_199_URL in the env')

  const token = await accessToken()
  await ensureTabs(id, token)

  const { rows } = await query(
    `SELECT l.phone, l.name, l.email, l.registered_at, l.paid, l.paid_at, l.payment_status,
            l.rzp_order_id, l.converted, l.source, l.source_detail,
            l.utm_source, l.utm_medium, l.utm_campaign, l.utm_content, l.utm_term,
            l.fbclid, l.gclid, l.landing_page_url,
            (SELECT p.amount FROM payments p WHERE p.phone = l.phone ORDER BY p.created_at DESC LIMIT 1) AS amount
       FROM leads l
      WHERE (l.landing_page_url ILIKE '%consult%' OR l.landing_page_url ~* '^https?://(mycare|myjourney)\\.myhealthschool\\.in([/?#:]|$)') -- + squeeze pages
        AND l.landing_page_url !~* '^https?://1to1consult\\.myhealthschool\\.in([/?#:]|$)' -- SPL Webinar is its own funnel
        AND l.source IS DISTINCT FROM 'sheet' -- imported sheet leads never re-export
      ORDER BY l.registered_at DESC`,
  )

  // Every checkout gets its OWN row, so repeat payments / repeat registrations
  // from the same number are visible instead of being collapsed into the one
  // lead row (whose date stays at first signup). `submissions` already logs one
  // row per attempt, so we just shape them like a lead row and merge.
  const { rows: subs } = await query(
    `SELECT s.phone, s.name, s.amount, s.rzp_order_id, s.paid, s.paid_at, s.created_at
       FROM submissions s
       JOIN leads l ON l.phone = s.phone
      WHERE (l.landing_page_url ILIKE '%consult%' OR l.landing_page_url ~* '^https?://(mycare|myjourney)\\.myhealthschool\\.in([/?#:]|$)') -- + squeeze pages
        AND l.landing_page_url !~* '^https?://1to1consult\\.myhealthschool\\.in([/?#:]|$)' -- SPL Webinar is its own funnel
        AND l.source IS DISTINCT FROM 'sheet' -- imported sheet leads never re-export
                                              -- (same fence as the leads query above);
                                              -- keeps their checkouts out too, so no
                                              -- blank-number rows leak into the sheet
      ORDER BY s.created_at DESC`,
  )
  const leadByPhone = new Map(rows.map((l) => [l.phone, l]))
  const subRows = subs.map((s) => {
    const l = leadByPhone.get(s.phone) || {}
    return rowFor({
      ...l,                       // keep the lead's attribution (utm / fbclid / landing page)
      name: s.name || l.name,
      registered_at: s.created_at, // DATE = when this checkout happened
      amount: s.amount,
      rzp_order_id: s.rzp_order_id,
      paid: s.paid,
      paid_at: s.paid_at,
      payment_status: s.paid ? 'success' : null,
    })
  })
  // Checkout/payment activity only — newest first. DATE is 'YYYY-MM-DD HH:MM:SS',
  // so a string sort == a time sort.
  const activity = subRows.sort((a, b) => String(b[0]).localeCompare(String(a[0])))
  const values = [HEADER, ...activity]

  // Leads tab
  await sheets(`/${id}/values/Leads!A:Z:clear`, token, 'POST', {})
  await sheets(`/${id}/values/Leads!A1?valueInputOption=RAW`, token, 'PUT', { range: 'Leads!A1', values })

  // REPORT tab — headline metrics
  // Metrics stay lead-based (one per person); payments are counted separately so
  // repeat purchases show up in revenue without inflating the lead count.
  const paid = rows.filter((r) => r.paid)
  const paidSubs = subs.filter((s) => s.paid)
  const revenue = paidSubs.reduce((s, r) => s + Number(r.amount || 0), 0)
  const payerPhones = new Set(paidSubs.map((s) => s.phone))
  const repeatPayments = paidSubs.length - payerPhones.size // extra purchases beyond the first
  const report = [
    ['METRIC', 'COUNT'],
    ['Total leads', rows.length],
    ['Paid customers', paid.length],
    ['Payments (incl. repeats)', paidSubs.length],
    ['Repeat payments', repeatPayments > 0 ? repeatPayments : 0],
    ['Failed payments', rows.filter((r) => r.payment_status === 'failed').length],
    ['Conversion rate', rows.length ? `${((paid.length / rows.length) * 100).toFixed(1)}%` : '0%'],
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
    if (!spreadsheetIdFromUrl(config.sheets199Url)) return
    await syncLeadsToSheet()
  } catch (e) {
    // eslint-disable-next-line no-console
    console.error('[sheets] auto-sync skipped:', e.message)
  }
}
