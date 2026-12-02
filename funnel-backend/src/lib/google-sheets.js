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

// Columns mirror the reference sheet (Leads tab).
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

// THIS funnel's OWN leads — the old ₹50-MHS site, now ₹199. Its landing host is
// the apex doctorfarmer.org (consult.* is the ₹199 consult funnel; organic.*/
// :6004/support/utm_campaign=organic is the ₹50-organic funnel — both excluded).
// These leads live ONLY in the dedicated sheet (config.sheets50mhsUrl); the
// shared vsl-crm sheet explicitly excludes them (see syncLeadsToSheet).
const MHS50_WHERE = `(
     substring(l.landing_page_url from '^https?://([^/?#]+)') IN ('doctorfarmer.org', 'www.doctorfarmer.org')
     AND l.landing_page_url NOT ILIKE '%consult%'
     AND l.landing_page_url NOT ILIKE '%organic%'
     AND l.landing_page_url NOT ILIKE '%:6004%'
     AND l.landing_page_url !~* '^https?://[^/?#]+/support(/|\\?|#|$)'
     AND l.landing_page_url !~* '[?&]utm_campaign=organic'
   )`
// The dedicated sheet holds ONLY the "new ₹199" era of this funnel — leads
// registered on/after the ₹199 go-live (2026-09-12 IST). Earlier leads are the
// old ₹50 site and are intentionally dropped (not this funnel's ₹199 leads).
const NEW199_SINCE = '2026-09-12'

// Overwrite the linked sheet with the full leads registry (newest first) in the
// reference format, plus a REPORT metrics tab.
export async function syncLeadsToSheet() {
  const { sheets_url: url } = await getSettings(['sheets_url'])
  const id = spreadsheetIdFromUrl(url)
  if (!id) throw new Error('No Google Sheet linked — paste the sheet link in Settings first')

  const token = await accessToken()
  await ensureTabs(id, token)

  const { rows } = await query(
    `SELECT l.phone, l.name, l.email, l.registered_at, l.paid, l.paid_at, l.payment_status,
            l.rzp_order_id, l.converted, l.source, l.source_detail,
            l.utm_source, l.utm_medium, l.utm_campaign, l.utm_content, l.utm_term,
            l.fbclid, l.gclid, l.landing_page_url,
            (SELECT p.amount FROM payments p WHERE p.phone = l.phone ORDER BY p.created_at DESC LIMIT 1) AS amount
       FROM leads l
      -- Exclude ₹199-consult leads (their own dedicated consult sheet) via the
      -- consult.doctorfarmer.org landing page. ALSO exclude THIS funnel's own
      -- leads (doctorfarmer.org apex, old-50-now-199) — they live ONLY in their
      -- dedicated sheet (MHS50_WHERE), never here. What remains: organic + older/
      -- no-landing leads.
      WHERE (l.landing_page_url IS NULL OR l.landing_page_url NOT ILIKE '%consult%')
        AND (l.landing_page_url IS NULL OR l.landing_page_url !~* '^https?://(mycare|myjourney)\\.myhealthschool\\.in([/?#:]|$)') -- squeeze pages are ₹199 (consult sheet)
        AND ${MHS50_WHERE} IS NOT TRUE
        AND l.source IS DISTINCT FROM 'sheet' -- imported sheet leads never re-export
      ORDER BY l.registered_at DESC`,
  )
  const values = [HEADER, ...rows.map(rowFor)]

  // Leads tab
  await sheets(`/${id}/values/Leads!A:Z:clear`, token, 'POST', {})
  await sheets(`/${id}/values/Leads!A1?valueInputOption=RAW`, token, 'PUT', { range: 'Leads!A1', values })

  // REPORT tab — headline metrics
  const paid = rows.filter((r) => r.paid)
  const revenue = paid.reduce((s, r) => s + Number(r.amount || 0), 0)
  const report = [
    ['METRIC', 'COUNT'],
    ['Total leads', rows.length],
    ['Paid customers', paid.length],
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

export async function sync50mhsSheet() {
  const url = config.sheets50mhsUrl
  const id = spreadsheetIdFromUrl(url)
  if (!id) throw new Error('No dedicated ₹199(old-50-MHS) sheet configured — set SHEET_50MHS_URL in the env')

  const token = await accessToken()
  await ensureTabs(id, token)

  const { rows } = await query(
    `SELECT l.phone, l.name, l.email, l.registered_at, l.paid, l.paid_at, l.payment_status,
            l.rzp_order_id, l.converted, l.source, l.source_detail,
            l.utm_source, l.utm_medium, l.utm_campaign, l.utm_content, l.utm_term,
            l.fbclid, l.gclid, l.landing_page_url,
            (SELECT p.amount FROM payments p WHERE p.phone = l.phone ORDER BY p.created_at DESC LIMIT 1) AS amount
       FROM leads l
      WHERE ${MHS50_WHERE}
        AND (l.registered_at AT TIME ZONE 'Asia/Kolkata')::date >= '${NEW199_SINCE}'::date -- new ₹199 era only
        AND l.source IS DISTINCT FROM 'sheet' -- imported sheet leads never re-export
      ORDER BY l.registered_at DESC`,
  )
  const values = [HEADER, ...rows.map(rowFor)]

  await sheets(`/${id}/values/Leads!A:Z:clear`, token, 'POST', {})
  await sheets(`/${id}/values/Leads!A1?valueInputOption=RAW`, token, 'PUT', { range: 'Leads!A1', values })

  const paid = rows.filter((r) => r.paid)
  const revenue = paid.reduce((s, r) => s + Number(r.amount || 0), 0)
  const report = [
    ['METRIC', 'COUNT'],
    ['Total leads', rows.length],
    ['Paid customers', paid.length],
    ['Failed payments', rows.filter((r) => r.payment_status === 'failed').length],
    ['Conversion rate', rows.length ? `${((paid.length / rows.length) * 100).toFixed(1)}%` : '0%'],
    ['Total revenue (₹)', revenue],
    ['Last synced', ts(new Date().toISOString())],
  ]
  await sheets(`/${id}/values/REPORT!A:Z:clear`, token, 'POST', {})
  await sheets(`/${id}/values/REPORT!A1?valueInputOption=RAW`, token, 'PUT', { range: 'REPORT!A1', values: report })
  return rows.length
}

// Fire-and-forget — used after a new lead / payment so the sheet stays live.
// Silently no-ops when Google or the sheet link isn't set up yet. Runs the
// shared vsl-crm sheet AND this funnel's dedicated sheet, each independently so
// one failing (or being unconfigured) never blocks the other.
export async function syncLeadsToSheetSafe() {
  if (!isConfigured()) return
  try {
    const { sheets_url: url } = await getSettings(['sheets_url'])
    if (spreadsheetIdFromUrl(url)) await syncLeadsToSheet()
  } catch (e) {
    // eslint-disable-next-line no-console
    console.error('[sheets] shared auto-sync skipped:', e.message)
  }
  try {
    if (spreadsheetIdFromUrl(config.sheets50mhsUrl)) await sync50mhsSheet()
  } catch (e) {
    // eslint-disable-next-line no-console
    console.error('[sheets] 50mhs auto-sync skipped:', e.message)
  }
}
