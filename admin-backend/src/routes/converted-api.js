import express from 'express'
import { query } from '../db.js'
import { ah } from '../lib/ah.js'
import { ensureApiKeys, hashKey } from './external.js'

// ============================================================
// Approved converted leads API — /api/converted/v1 (2026-11-25)
// For another app that needs ONLY the leads an admin approved on Sales → Requests →
// Converted Leads → Approved. Its own key type (vsl_conv_) opens this one list and
// nothing else: /api/v1 and MCP only accept vsl_ro_ keys, the report sheet only
// vsl_rpt_. GET only. Revoke from /api/admin/api-keys.
// Create one with createApiKey(name, createdBy, CONV_KEY_PREFIX).
//
//   GET /api/converted/v1/leads?from=YYYY-MM-DD&to=YYYY-MM-DD   (payment date, IST, both optional)
//   GET /api/converted/v1/leads?approved_since=ISO-time        (only newer approvals — for syncing)
//   &limit=1..1000 &offset=N — paging; the reply's `next` is the following page (null at the end)
//   Header:  X-API-Key: vsl_conv_…   (or Authorization: Bearer vsl_conv_…)
// Fields, order and formats = the onboarding team's import format (2026-11-25), like the page's Export.
// ============================================================

export const CONV_KEY_PREFIX = 'vsl_conv_'
const YMD = /^\d{4}-\d{2}-\d{2}$/

// The payment day as YYYY-MM-DD in IST (payment_date may be a date or a date-time).
function payDay(v) {
  const s = String(v || '').trim()
  if (!s) return ''
  if (YMD.test(s.slice(0, 10)) && s.length <= 10) return s.slice(0, 10)
  const t = Date.parse(s)
  if (Number.isNaN(t)) return YMD.test(s.slice(0, 10)) ? s.slice(0, 10) : ''
  return new Date(t + 5.5 * 3600e3).toISOString().slice(0, 10)
}

export const convertedApiRouter = express.Router()

convertedApiRouter.use(ah(async (req, res, next) => {
  if (req.method !== 'GET') return res.status(405).json({ error: 'read-only API — GET only' })
  const raw = String(req.headers['x-api-key'] || (req.headers.authorization || '').replace(/^Bearer\s+/i, '')).trim()
  if (!raw.startsWith(CONV_KEY_PREFIX)) return res.status(401).json({ error: 'missing or invalid API key' })
  await ensureApiKeys()
  const { rows: [k] } = await query('SELECT id FROM api_keys WHERE key_hash = $1 AND revoked_at IS NULL', [hashKey(raw)])
  if (!k) return res.status(401).json({ error: 'missing or invalid API key' })
  query('UPDATE api_keys SET last_used_at = now() WHERE id = $1', [k.id]).catch(() => {})
  next()
}))

// The onboarding team's import format (2026-11-25) — same fields, order and value
// formats as the Approved page's table and Export.
const PAY_SOURCE = { razorpay: 'Razorpay', upi: 'UPI', tagmango: 'TagMango', pos: 'POS', 'account transfer': 'Account transfer', emi: 'EMI' }
const SUGAR_BAND = { '300 above': '250+', '250-300': '250+', '200-250': '200-250', '160-200': '150-200', 'no sugar': 'No Diabetes' }
const COURSE = { 'level 1': 'L1', 'level 2': 'L2', 'level 1 & 2': 'L1+L2' }
const dmy = (ymd) => (ymd ? ymd.split('-').reverse().join('-') : '')
const MAX_LIMIT = 1000

convertedApiRouter.get('/leads', ah(async (req, res) => {
  const from = String(req.query.from || '')
  const to = String(req.query.to || '')
  const since = String(req.query.approved_since || '')
  if ((from && !YMD.test(from)) || (to && !YMD.test(to))) return res.status(400).json({ error: 'from and to must be dates as YYYY-MM-DD' })
  if (from && to && from > to) return res.status(400).json({ error: 'from is after to' })
  if (since && Number.isNaN(Date.parse(since))) return res.status(400).json({ error: 'approved_since must be a date-time' })
  const limit = Math.min(MAX_LIMIT, Math.max(1, parseInt(req.query.limit, 10) || MAX_LIMIT))
  const offset = Math.max(0, parseInt(req.query.offset, 10) || 0)

  // Same rule as the Approved tab: coach marked Paid, an admin approved it, and
  // nothing is waiting for approval again. Oldest approval first, so paging and
  // approved_since syncing both move forward in time.
  const args = []
  let sinceSql = ''
  if (since) { args.push(new Date(since).toISOString()); sinceSql = `AND (l.hc_data->>'conv_approved_at')::timestamptz > $1` }
  const { rows } = await query(
    `SELECT l.phone, l.name, l.email, l.hc_data, hu.name AS coach_name, su.name AS setter_name,
            n.professional AS setter_profession, n.sugar_level AS setter_sugar
       FROM leads l
       LEFT JOIN users su ON su.id = l.assigned_user_id
       LEFT JOIN users hu ON hu.id = l.hc_user_id
       LEFT JOIN LATERAL (
         SELECT c.professional, c.sugar_level FROM call_notes c
          WHERE c.lead_phone = l.phone AND c.appt_dt IS NOT NULL AND c.outcome = 'completed'
          ORDER BY c.created_at DESC LIMIT 1) n ON true
      WHERE l.hc_status = 'done' AND lower(COALESCE(l.hc_data->>'status','')) = 'paid'
        AND COALESCE(l.batch_code,'') <> 'TEST'
        AND l.hc_data->>'conv_approved_at' IS NOT NULL
        AND COALESCE(l.hc_data->>'conv_pending','') <> 'true'
        ${sinceSql}
      ORDER BY (l.hc_data->>'conv_approved_at') ASC, l.phone`, args)

  const all = []
  for (const r of rows) {
    const h = r.hc_data || {}
    const ob = h.onboard || {}
    const day = payDay(h.payment_date)
    if ((from || to) && (!day || (from && day < from) || (to && day > to))) continue
    const mode = String(h.payment_mode || '').toLowerCase()
    all.push({
      // 1. mandatory
      full_name: r.name || '',
      phone_number: String(r.phone || '').replace(/\D/g, '').slice(-10),
      students_type: ob.studentCategory || '',                 // New / Old / Renewal / Referral / Special
      course_joined: COURSE[String(h.level || '').toLowerCase()] || '',   // L1 / L2 / L1+L2
      conversion_mode: ob.conversionMode || '',                // Online / Offline
      payment_amount: String(h.paid_amount ?? '').replace(/[^\d.]/g, ''),
      payment_date: dmy(day),                                  // DD-MM-YYYY
      payment_source: PAY_SOURCE[String(h.pay_via || '').toLowerCase()] || (mode === 'emi' ? 'EMI' : ''),
      kit_delivery_status: ob.kitDelivery || '',               // Collected in Person / Need to Dispatch
      // 2. additional
      app_access_no: ob.appAccessNo || '',
      email_id: ob.email ?? (/^void@razorpay\.com$/i.test(r.email || '') ? '' : r.email || ''),
      age: ob.age || '',
      profession: ob.profession ?? r.setter_profession ?? '',
      tag: ob.tag || 'VSL',
      address: ob.address || '',
      // 4. optional
      sales_done_by: r.coach_name || '',                       // the health coach who closed the sale
      alternate_number: ob.altPhone || '',
      sugar_level: ob.sugarLevel ?? (SUGAR_BAND[String(r.setter_sugar || '').trim().toLowerCase()] || ''),
      medical_history: ob.medicalHistory || '',
      kit_status: ob.kitStatus || '',                          // Pending / Dispatched / Delivered / Returned
      notes: h.hc_remarks || '',
      // extra context (not in their format)
      setter: r.setter_name || '',
      payment_plan: mode,                                      // full payment / partial payment / emi
      emi_provider: mode === 'emi' && h.emi_mode && h.emi_mode !== 'n/a' ? h.emi_mode : '',
      language: ob.language || '',
      approved_by: h.conv_approved_by || '',
      approved_at: h.conv_approved_at || '',
    })
  }
  const page = all.slice(offset, offset + limit)
  let next = null
  if (offset + limit < all.length) {
    const q = new URLSearchParams({ ...(from && { from }), ...(to && { to }), ...(since && { approved_since: since }), limit: String(limit), offset: String(offset + limit) })
    next = `${req.baseUrl}${req.path}?${q}`
  }
  res.json({ count: page.length, total: all.length, offset, limit, next, leads: page })
}))
