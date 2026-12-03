import { query, pool } from '../db.js'
import { adminRouter, tierSql } from './admin.js'
import { signRecordings } from '../lib/s3-media.js'

// ============================================================
// The MCP server's tools (see mcp.js for transport + auth). ALL READ-ONLY.
//
// Two kinds of tool:
//  · METRIC / PAGE tools call the CRM's OWN admin endpoints in-process
//    (callAdmin), so every number matches the page it comes from — Sales Board,
//    Lead registry, Analytics, Fixed Appointments, leaderboards, Ad reports.
//  · RECORD tools (calls, payments, checkouts, WhatsApp, audit log, one lead's
//    full history) read the raw tables directly with filters + paging. They
//    carry no business rule, so they can't drift from the dashboards.
//
// A tool returns { json } or { text }. Bad input throws ToolError, which the
// server hands back as a tool result with isError so the model can correct it.
// ============================================================

export class ToolError extends Error {}

// ---- input helpers --------------------------------------------------------
// The app's funnels, exactly as tierSql (admin.js) understands them. 'paid' =
// every paid landing page (₹199 + ₹50 tiers); a comma list is an OR.
export const FUNNELS = ['all', 'paid', '199', '199-mnj', 'spl-webinar', '50', '50-organic', 'free', 'pennovate', 'incoming', 'mdc-camp', 'retargeting']
const FUNNEL_ALIAS = { '199-mhs': '199', mhs: '199', mnj: '199-mnj', organic: '50-organic', '50-mhs': '50' }
const FUNNEL_HELP = "Funnel: all | paid (every ₹199/₹50 page) | 199 (doctorfarmer ₹199) | 199-mnj (myhealthschool ₹199) | spl-webinar (1to1consult SPL Webinar) | 50 | 50-organic | free | pennovate | incoming | mdc-camp | retargeting. Comma-separate several, e.g. '199,199-mnj'."
function funnelParam(f) {
  const raw = String(f ?? '').trim().toLowerCase().replace(/[₹\s]|rs\.?/g, '')
  if (!raw) return 'all'
  const parts = raw.split(',').filter(Boolean).map((p) => FUNNEL_ALIAS[p] || p)
  const bad = parts.filter((p) => !FUNNELS.includes(p))
  if (bad.length) throw new ToolError(`Unknown funnel "${bad.join(',')}". ${FUNNEL_HELP}`)
  return parts.includes('all') ? 'all' : [...new Set(parts)].join(',')
}

// Dates are IST calendar days. 'YYYY-MM' is accepted as a whole month.
const lastDay = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate()
function dateParam(v, name, end = false) {
  if (v == null || v === '') return undefined
  const s = String(v).trim()
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s
  const m = /^(\d{4})-(\d{2})$/.exec(s)
  if (m) return `${s}-${end ? String(lastDay(+m[1], +m[2])).padStart(2, '0') : '01'}`
  throw new ToolError(`"${name}" must be a date YYYY-MM-DD (or a month YYYY-MM), got "${s}".`)
}
const range = (a) => ({ from: dateParam(a.from, 'from'), to: dateParam(a.to, 'to', true) })
const period = ({ from, to }) => ({ from: from || 'all time', to: to || 'all time' })
function paging(a, def = 50, max = 500) {
  const limit = Math.min(Math.max(parseInt(a.limit, 10) || def, 1), max)
  const offset = Math.max(parseInt(a.offset, 10) || 0, 0)
  return { limit, offset }
}
const pageInfo = (total, { limit, offset }, shown) => {
  const hasMore = offset + shown < total
  return { total, offset, limit, shown, hasMore, nextOffset: hasMore ? offset + shown : null }
}
function phoneParam(v, required = true) {
  const d = String(v || '').replace(/\D/g, '').slice(-10)
  if (d.length === 10) return d
  if (!required && !v) return null
  throw new ToolError(`Give a 10-digit Indian phone number (got "${v ?? ''}").`)
}
const wa = (p) => { const d = String(p || '').replace(/\D/g, ''); return d.length === 10 ? `+91 ${d}` : (d ? `+${d}` : '') }
const pick = (o, keys) => Object.fromEntries(keys.filter((k) => o[k] !== undefined).map((k) => [k, o[k]]))
const IST_DAY = (col) => `(${col} AT TIME ZONE 'Asia/Kolkata')::date`
function dateConds(col, { from, to }, bind) {
  const c = []
  if (from) c.push(`${IST_DAY(col)} >= ${bind(from)}::date`)
  if (to) c.push(`${IST_DAY(col)} <= ${bind(to)}::date`)
  return c
}
// Staff referenced by name (case-insensitive, partial) → ids. Unknown → error.
async function staffIds(name) {
  if (name == null || name === '') return null
  const r = (await query(`SELECT id, name FROM users WHERE name ILIKE $1 ORDER BY name`, [`%${String(name).trim()}%`])).rows
  if (!r.length) throw new ToolError(`No staff member matches "${name}".`)
  return r.map((u) => u.id)
}
// Pages that filter by the staff member's exact NAME: resolve a partial name to
// exactly one person, or say who matched so the model can pick.
async function staffName(name) {
  if (name == null || name === '') return undefined
  const r = (await query(`SELECT name FROM users WHERE name ILIKE $1 ORDER BY name`, [`%${String(name).trim()}%`])).rows
  if (!r.length) throw new ToolError(`No staff member matches "${name}".`)
  const exact = r.find((u) => u.name.toLowerCase() === String(name).trim().toLowerCase())
  if (exact || r.length === 1) return (exact || r[0]).name
  throw new ToolError(`"${name}" matches several people: ${r.map((u) => u.name).join(', ')}. Use the full name.`)
}

// ---- in-process call into an admin GET handler -----------------------------
// Reuses the page's exact SQL (the "one rule per number" logic). `params` fills
// req.params for routes like /lead-timeline/:phone.
function adminHandler(path) {
  const layer = adminRouter.stack.find((l) => l.route && l.route.path === path && l.route.methods.get)
  return layer ? layer.route.stack[layer.route.stack.length - 1].handle : null
}
export function callAdmin(path, q, params) {
  const handle = adminHandler(path)
  if (!handle) return Promise.reject(new Error(`endpoint ${path} unavailable`))
  const clean = Object.fromEntries(Object.entries(q || {}).filter(([, v]) => v !== undefined && v !== null && v !== ''))
  return new Promise((resolve, reject) => {
    const req = { query: clean, params: params || {}, headers: {}, role: 'admin', isManager: true, method: 'GET' }
    const done = (b) => (res.statusCode >= 400 ? reject(new ToolError(b?.error || `${path} answered ${res.statusCode}`)) : resolve(b))
    const res = { statusCode: 200, status(c) { this.statusCode = c; return this }, set() { return this }, type() { return this }, json: done, send: done, end: () => resolve(null) }
    Promise.resolve(handle(req, res, reject)).catch(reject)
  })
}

// ---- shared schema fragments ----------------------------------------------
const S = {
  from: { type: 'string', description: 'start date YYYY-MM-DD in IST (or YYYY-MM for a whole month); omit for all time' },
  to: { type: 'string', description: 'end date YYYY-MM-DD in IST (or YYYY-MM); omit for all time' },
  funnel: { type: 'string', description: FUNNEL_HELP },
  phone: { type: 'string', description: '10-digit Indian phone number (country code optional)' },
  limit: (d, m) => ({ type: 'integer', description: `rows per page (default ${d}, max ${m})` }),
  offset: { type: 'integer', description: 'rows to skip, for the next page (default 0)' },
}
const obj = (properties, required) => ({ type: 'object', properties, ...(required ? { required } : {}) })

const LEAD_STATUS = ['all', 'paid', 'unpaid', 'failed', 'order', 'converted', 'duplicate', 'needs-wa', 'hold']
const APPT_KINDS = ['unassigned', 'assigned', 'followup', 'converted', 'not_converted', 'no_show']
const BOARD_CARDS = ['totalLeads', 'apptFixed', 'showedUp', 'consultDone', 'conversion', 'convByReg', 'setter', 'coach', 'coachLeads']

// ---- one lead's complete record -----------------------------------------
async function leadDetails(ph, { waLimit = 30 } = {}) {
  const { rows: [lead] } = await query(
    `SELECT l.*, su.name AS setter, hu.name AS coach
       FROM leads l LEFT JOIN users su ON su.id = l.assigned_user_id LEFT JOIN users hu ON hu.id = l.hc_user_id
      WHERE l.phone = $1`, [ph])
  if (!lead) return null
  delete lead.lead_id; delete lead.person_id // DB restructure link columns: not shown yet (same shape as before)
  const safe = async (fn) => { try { return await fn() } catch (e) { return { error: e.message } } }
  const [timeline, checkouts, arrivals, payments, calls, notes, assignments, coachMoves, whatsapp, pennovate] = await Promise.all([
    safe(() => callAdmin('/lead-timeline/:phone', {}, { phone: ph })),
    safe(async () => (await query(`SELECT created_at, amount, paid, paid_at, rzp_order_id, rzp_payment_id FROM submissions WHERE phone = $1 ORDER BY created_at`, [ph])).rows),
    safe(async () => (await query(`SELECT arrived_at, funnel, landing_page_url, utm_source, utm_medium, utm_campaign, utm_content, utm_term FROM lead_arrivals WHERE phone = $1 ORDER BY arrived_at`, [ph])).rows),
    safe(async () => (await query(`SELECT created_at, amount, currency, payment_id, order_id FROM payments WHERE phone = $1 ORDER BY created_at`, [ph])).rows),
    safe(async () => signRecordings((await query(
      `SELECT c.created_at, u.name AS caller, c.direction, c.status, c.duration_secs, c.hangup_at, c.recording_url, c.recording_s3_key, c.error
         FROM calls c LEFT JOIN users u ON u.id = c.caller_id WHERE c.lead_phone = $1 ORDER BY c.created_at DESC LIMIT 50`, [ph])).rows)),
    safe(async () => (await query(
      `SELECT n.*, u.name AS caller FROM call_notes n LEFT JOIN users u ON u.id = n.caller_id
        WHERE n.lead_phone = $1 ORDER BY n.created_at DESC LIMIT 50`, [ph])).rows.map(({ lead_id, ...n }) => n)),
    safe(async () => (await query(
      `SELECT a.created_at, a.kind, u.name AS to_user FROM lead_assignments a LEFT JOIN users u ON u.id = a.caller_id
        WHERE a.lead_phone = $1 ORDER BY a.created_at`, [ph])).rows),
    safe(async () => (await query(
      `SELECT m.created_at, f.name AS from_coach, t.name AS to_coach, m.moved_by_name, m.undone_at
         FROM hc_moves m LEFT JOIN users f ON f.id = m.from_coach_id LEFT JOIN users t ON t.id = m.to_coach_id
        WHERE m.lead_phone = $1 ORDER BY m.created_at`, [ph])).rows),
    safe(async () => (await query(
      `SELECT created_at, direction, type, text FROM wa_messages WHERE wa_id = $1 ORDER BY created_at DESC LIMIT $2`,
      [`91${ph}`, waLimit])).rows),
    safe(async () => (await query(`SELECT purchased_at, amount, status, sheet_row FROM pennovate_orders WHERE phone = $1 ORDER BY purchased_at`, [ph])).rows),
  ])
  return {
    lead: { ...lead, phone: wa(lead.phone) },
    timeline, checkoutVisits: checkouts, arrivals, payments, pennovateOrders: pennovate,
    calls, callNotes: notes, setterAssignments: assignments, coachMoves,
    whatsappLatest: whatsapp,
  }
}

// ---- ChatGPT search / fetch -------------------------------------------------
// ChatGPT's connectors (chat search + Deep Research) only call tools named
// `search` and `fetch`. Documents are leads ("lead:<phone>") and a few
// month reports ("report:<name>:<YYYY-MM>").
const REPORT_DOCS = {
  sales_summary: { title: 'Sales Board summary', words: ['sales', 'board', 'summary', 'leads', 'conversion', 'appointment', 'payment'] },
  analytics_summary: { title: 'Analytics (marketing) summary', words: ['analytics', 'marketing', 'spend', 'cpl', 'roas', 'ads', 'meta'] },
  appointment_breakdown: { title: 'Fixed Appointments breakdown', words: ['appointment', 'appointments', 'coach', 'no show', 'consult'] },
  setter_leaderboard: { title: 'Setter leaderboard', words: ['setter', 'setters', 'leaderboard', 'caller', 'telecaller'] },
  coach_leaderboard: { title: 'Health coach leaderboard', words: ['coach', 'coaches', 'health coach', 'leaderboard'] },
  funnel_comparison: { title: 'Funnel comparison', words: ['funnel', 'compare', 'comparison', '199', '50', 'pennovate'], tool: 'marketing_report', args: { section: 'funnel_comparison' } },
}
const ymNow = (back = 0) => {
  const d = new Date(Date.now() + 5.5 * 3600e3)
  d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() - back)
  return d.toISOString().slice(0, 7)
}

// Review note (open choice, default kept): rank lead search hits for ChatGPT's `search` tool.
// Called once per hit with the lead row ({ phone, name, email, funnel, converted,
// paid, registered_at }) and the user's query string. Return a number — higher
// sorts first. Returning 0 for everything keeps the database order (newest first).
function scoreLeadHit(hit, q) {
  return 0
}

async function searchDocs(q, baseUrl) {
  const term = String(q || '').trim()
  if (!term) return []
  const lower = term.toLowerCase()
  const digits = term.replace(/\D/g, '')
  const params = [`%${lower}%`]
  const conds = ['lower(l.name) LIKE $1', 'lower(l.email) LIKE $1']
  if (digits.length >= 4) { params.push(`%${digits.slice(-10)}%`); conds.push(`l.phone LIKE $${params.length}`) }
  const hits = (await query(
    `SELECT l.phone, l.name, l.email, l.funnel, l.paid, l.registered_at,
            (l.converted IS TRUE OR (l.hc_status = 'done' AND (l.hc_data->>'status' = 'paid' AND COALESCE(l.hc_data->>'conv_pending', '') <> 'true'))) AS converted
       FROM leads l WHERE ${conds.join(' OR ')} ORDER BY l.registered_at DESC LIMIT 40`, params)).rows
  const leads = hits
    .map((h, i) => ({ h, s: scoreLeadHit(h, term), i }))
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .slice(0, 20)
    .map(({ h }) => ({
      id: `lead:${h.phone}`,
      title: `${h.name || 'Unnamed lead'} · ${wa(h.phone)} · ${h.funnel || 'no funnel'}${h.converted ? ' · converted' : h.paid ? ' · paid' : ''}`,
      url: `${baseUrl}/?lead=${h.phone}`,
    }))
  const reports = []
  for (const [name, r] of Object.entries(REPORT_DOCS)) {
    if (!r.words.some((w) => lower.includes(w))) continue
    for (const ym of [ymNow(0), ymNow(1)]) reports.push({ id: `report:${name}:${ym}`, title: `${r.title} — ${ym}`, url: `${baseUrl}/` })
  }
  return [...reports, ...leads]
}

async function fetchDoc(id, baseUrl, run) {
  const s = String(id || '')
  let m = /^lead:(\d{10})$/.exec(s)
  if (m) {
    const d = await leadDetails(m[1])
    if (!d) throw new ToolError(`No lead ${s}.`)
    return { id: s, title: `${d.lead.name || 'Lead'} (${d.lead.phone})`, text: JSON.stringify(d), url: `${baseUrl}/?lead=${m[1]}`, metadata: { type: 'lead' } }
  }
  m = /^report:([a-z_]+):(\d{4}-\d{2})$/.exec(s)
  if (m && REPORT_DOCS[m[1]]) {
    const doc = REPORT_DOCS[m[1]]
    const out = await run(doc.tool || m[1], { ...doc.args, from: m[2], to: m[2] })
    return { id: s, title: `${REPORT_DOCS[m[1]].title} — ${m[2]}`, text: JSON.stringify(out.json ?? out.text), url: `${baseUrl}/`, metadata: { type: 'report', month: m[2] } }
  }
  throw new ToolError(`Unknown document id "${s}". Use an id returned by search.`)
}

// ---- the tools ---------------------------------------------------------------
export const TOOLS = [
  // ===== Leads =====
  {
    name: 'find_lead',
    description: 'Quick lookup of leads by phone, name or email. A phone gives that lead\'s summary (use lead_details for the full history); a name/email gives a paged list with the total match count.',
    inputSchema: obj({ phone: S.phone, name: { type: 'string', description: 'full or partial name' }, email: { type: 'string', description: 'full or partial email' }, limit: S.limit(25, 200), offset: S.offset }),
    run: async (a) => {
      if (a.phone) {
        const ph = phoneParam(a.phone)
        const { rows: [l] } = await query(
          `SELECT l.phone, l.name, l.email, l.funnel, l.batch_code, l.registered_at, l.paid, l.payment_status,
                  (l.converted IS TRUE OR (l.hc_status='done' AND (l.hc_data->>'status'='paid' AND COALESCE(l.hc_data->>'conv_pending', '') <> 'true'))) AS converted,
                  l.hc_status, l.hc_data->>'status' hc_pay, l.hc_data->>'payment_date' paid_on, l.appt_at,
                  l.last_note_outcome, su.name setter, hu.name coach
             FROM leads l LEFT JOIN users su ON su.id=l.assigned_user_id LEFT JOIN users hu ON hu.id=l.hc_user_id
            WHERE l.phone=$1`, [ph])
        if (!l) return { text: `No lead found for phone ${wa(ph)}.` }
        return { json: { lead: { ...l, phone: wa(l.phone) }, hint: 'Call lead_details for calls, notes, payments, visits and WhatsApp.' } }
      }
      const term = String(a.name || a.email || '').trim()
      if (term.length < 2) throw new ToolError('Give a phone number, or at least 2 characters of a name or email.')
      const col = a.name ? 'l.name' : 'l.email'
      const pg = paging(a, 25, 200)
      const total = (await query(`SELECT count(*)::int n FROM leads l WHERE ${col} ILIKE $1`, [`%${term}%`])).rows[0].n
      const rows = (await query(
        `SELECT l.phone, l.name, l.email, l.funnel, l.registered_at, l.payment_status,
                (l.converted IS TRUE OR (l.hc_status='done' AND (l.hc_data->>'status'='paid' AND COALESCE(l.hc_data->>'conv_pending', '') <> 'true'))) AS converted, su.name setter, hu.name coach
           FROM leads l LEFT JOIN users su ON su.id=l.assigned_user_id LEFT JOIN users hu ON hu.id=l.hc_user_id
          WHERE ${col} ILIKE $1 ORDER BY l.registered_at DESC LIMIT $2 OFFSET $3`, [`%${term}%`, pg.limit, pg.offset])).rows
      return { json: { ...pageInfo(total, pg, rows.length), leads: rows.map((r) => ({ ...r, phone: wa(r.phone) })) } }
    },
  },
  {
    name: 'lead_details',
    description: 'EVERYTHING about one lead: full lead record (funnel, UTM/ad, payment, appointment, coach form data), the journey timeline, every checkout visit, payments, Pennovate orders, calls (status, duration, recording link), all call notes, setter assignment history, coach moves and recent WhatsApp messages.',
    inputSchema: obj({ phone: S.phone, whatsapp_limit: { type: 'integer', description: 'how many recent WhatsApp messages (default 30, max 300)' } }, ['phone']),
    run: async (a) => {
      const ph = phoneParam(a.phone)
      const d = await leadDetails(ph, { waLimit: Math.min(Math.max(parseInt(a.whatsapp_limit, 10) || 30, 1), 300) })
      return d ? { json: d } : { text: `No lead found for phone ${wa(ph)}.` }
    },
  },
  {
    name: 'list_leads',
    description: 'The Lead registry as a filterable, paged list — one row per VISIT (repeat visits are tagged is_duplicate), exactly like the Lead registry page, plus its tile counts (total, paid, failed, order created, duplicates, conversions). Status: all | paid | unpaid | failed | order (order created, not paid) | converted (dated by payment date) | duplicate | needs-wa | hold. Dates filter by visit/registration date (IST).',
    inputSchema: obj({ from: S.from, to: S.to, funnel: S.funnel, status: { type: 'string', enum: LEAD_STATUS }, search: { type: 'string', description: 'name or phone contains' }, batch: { type: 'string', description: 'batch code' }, limit: S.limit(25, 200), offset: S.offset }),
    run: async (a) => {
      const r = range(a); const pg = paging(a, 25, 200)
      const st = a.status ? String(a.status) : 'all'
      if (!LEAD_STATUS.includes(st)) throw new ToolError(`status must be one of ${LEAD_STATUS.join(', ')}`)
      const d = await callAdmin('/leads', { ...r, funnel: funnelParam(a.funnel), status: st, q: a.search, batch: a.batch, limit: String(pg.limit), offset: String(pg.offset) })
      const rows = (d.rows || []).map((x) => ({ ...x, phone: wa(x.phone) }))
      return { json: { period: period(r), funnel: funnelParam(a.funnel), status: st, tiles: d.stats, ...pageInfo(d.total ?? rows.length, pg, rows.length), rows } }
    },
  },
  {
    name: 'converted_leads',
    description: 'Converted leads (programme enrolments) in a period, dated by payment date — the Lead registry "Conversion" rule. Count plus a paged list with paid date, amount, payment mode, level, funnel, setter and coach.',
    inputSchema: obj({ from: S.from, to: S.to, funnel: S.funnel, limit: S.limit(50, 500), offset: S.offset }),
    run: async (a) => {
      const r = range(a); const pg = paging(a, 50, 500); const f = funnelParam(a.funnel)
      const d = await callAdmin('/leads', { ...r, funnel: f, status: 'converted', limit: String(pg.limit), offset: String(pg.offset) })
      const leads = (d.rows || []).map((x) => ({
        name: x.name, phone: wa(x.phone), paid_date: x.hc_data?.payment_date ?? null, amount: x.hc_data?.paid_amount ?? null,
        mode: x.hc_data?.payment_mode ?? null, level: x.hc_data?.level ?? null, funnel: x.funnel, setter: x.setter_name, coach: x.coach_name,
      }))
      return { json: { period: period(r), funnel: f, ...pageInfo(d.total ?? leads.length, pg, leads.length), leads } }
    },
  },

  // ===== Sales =====
  {
    name: 'sales_summary',
    description: 'The Sales Board headline numbers for a period, exactly as the page shows them: total leads (every visit, like the Lead registry), appointments fixed, consultations done, showed up, converted, payment success / failed / order created, and all conversion rates.',
    inputSchema: obj({ from: S.from, to: S.to, funnel: S.funnel, batch: { type: 'string', description: 'batch code' } }),
    run: async (a) => {
      const r = range(a); const f = funnelParam(a.funnel)
      const d = await callAdmin('/sales-dashboard', { ...r, funnel: f, batch: a.batch })
      const fu = d.funnel || {}; const v = d.visits || {}
      return { json: {
        period: period(r), funnel: f,
        totalLeads: v.totalLeads ?? fu.totalLeads ?? null, appointmentsFixed: fu.apptFixed ?? null,
        consultationsDone: fu.consultDone ?? null, showedUp: fu.showedUp ?? null, converted: d.conversion ?? null,
        paymentSuccess: v.paySuccess ?? fu.paySuccess ?? null, paymentFailed: v.payFailed ?? fu.payFailed ?? null,
        orderCreated: v.orderCreated ?? fu.orderCreated ?? null, rates: d.visitRates || d.rates || {},
      } }
    },
  },
  {
    name: 'sales_trend',
    description: 'Day-by-day series behind the Sales Board trend chart for a period (rows of day / coach / count).',
    inputSchema: obj({ from: S.from, to: S.to, funnel: S.funnel }),
    run: async (a) => {
      const r = range(a); const f = funnelParam(a.funnel)
      return { json: { period: period(r), funnel: f, ...(await callAdmin('/sales-dashboard-trend', { ...r, funnel: f })) } }
    },
  },
  {
    name: 'sales_board_leads',
    description: `The leads behind a Sales Board card (what you see when you click it). card: ${BOARD_CARDS.join(' | ')}. For card=setter give setter_name; for coach / coachLeads give coach_name. For payment success/failed lists use list_leads with status.`,
    inputSchema: obj({ card: { type: 'string', enum: BOARD_CARDS }, from: S.from, to: S.to, funnel: S.funnel, setter_name: { type: 'string' }, coach_name: { type: 'string' }, limit: S.limit(50, 500), offset: S.offset }, ['card']),
    run: async (a) => {
      if (!BOARD_CARDS.includes(a.card)) throw new ToolError(`card must be one of ${BOARD_CARDS.join(', ')}`)
      const r = range(a); const f = funnelParam(a.funnel); const pg = paging(a, 50, 500)
      const d = await callAdmin('/sales-dashboard-leads', { ...r, funnel: f, card: a.card, setterName: await staffName(a.setter_name), coachName: await staffName(a.coach_name) })
      const all = d.leads || []
      const rows = all.slice(pg.offset, pg.offset + pg.limit).map((x) => ({ ...x, phone: wa(x.phone) }))
      return { json: { period: period(r), funnel: f, card: a.card, ...pageInfo(all.length, pg, rows.length), leads: rows } }
    },
  },
  {
    name: 'appointment_breakdown',
    description: 'Fixed appointments in a period split by type, exactly as the Fixed Appointments page counts them: no coach yet, coach assigned, coach follow-up, converted, not converted, no-show.',
    inputSchema: obj({ from: S.from, to: S.to, funnel: S.funnel }),
    run: async (a) => {
      const r = range(a); const f = funnelParam(a.funnel)
      const labels = { unassigned: 'noCoachYet', assigned: 'coachAssigned', followup: 'coachFollowUp', converted: 'converted', not_converted: 'notConverted', no_show: 'noShow' }
      const out = { period: period(r), funnel: f }
      await Promise.all(Object.entries(labels).map(async ([k, label]) => {
        const d = await callAdmin('/appointments-page', { ...r, funnel: f, kinds: k, limit: '1', offset: '0' })
        out[label] = Number(d?.total) || 0
      }))
      return { json: out }
    },
  },
  {
    name: 'appointments_list',
    description: `The Fixed Appointments list, paged, exactly as the page shows it: lead, appointment time, setter, coach, kind, converted date. kinds (comma list): ${APPT_KINDS.join(' | ')}. Filter by coach / setter name, or search a name/phone.`,
    inputSchema: obj({ from: S.from, to: S.to, funnel: S.funnel, kinds: { type: 'string', description: `comma list of ${APPT_KINDS.join(', ')}` }, coach: { type: 'string', description: 'coach name' }, setter: { type: 'string', description: 'setter name' }, search: { type: 'string' }, limit: S.limit(50, 500), offset: S.offset }),
    run: async (a) => {
      const r = range(a); const f = funnelParam(a.funnel); const pg = paging(a, 50, 500)
      if (a.kinds) { const bad = String(a.kinds).split(',').filter((k) => !APPT_KINDS.includes(k.trim())); if (bad.length) throw new ToolError(`kinds must be from ${APPT_KINDS.join(', ')}`) }
      const coach = await staffIds(a.coach); const setter = await staffIds(a.setter)
      const d = await callAdmin('/appointments-page', { ...r, funnel: f, kinds: a.kinds, q: a.search, coach: coach?.join(','), setter: setter?.join(','), limit: String(pg.limit), offset: String(pg.offset) })
      const rows = (d.rows || []).map((x) => ({ ...x, phone: wa(x.phone) }))
      return { json: { period: period(r), funnel: f, ...pageInfo(d.total ?? rows.length, pg, rows.length), appointments: rows } }
    },
  },
  {
    name: 'setter_leaderboard',
    description: 'Per-setter appointments fixed and conversions for a period, exactly as the Setters leaderboard shows them.',
    inputSchema: obj({ from: S.from, to: S.to }),
    run: async (a) => {
      const r = range(a)
      const d = await callAdmin('/setters/leaderboard', { from: r.from || '1970-01-01', to: r.to || '2999-12-31' })
      return { json: { period: period(r), setters: (d.setters || []).map((s) => ({ setter: s.name, appointments: s.appointments, conversions: s.conversions })) } }
    },
  },
  {
    name: 'coach_leaderboard',
    description: 'Per-health-coach conversions for a period, exactly as the Health Coach leaderboard shows them.',
    inputSchema: obj({ from: S.from, to: S.to }),
    run: async (a) => {
      const r = range(a)
      const d = await callAdmin('/hc/leaderboard', { from: r.from || '1970-01-01', to: r.to || '2999-12-31' })
      return { json: { period: period(r), coaches: (d.coaches || []).map((c) => ({ coach: c.name, conversions: c.conversions })) } }
    },
  },
  {
    name: 'call_log',
    description: 'Every telephony call (setters\' dialler calls) with caller, lead, direction, status, duration and recording link, plus totals (calls, connected, talk minutes). Filter by date, setter name, lead phone, status or minimum duration.',
    inputSchema: obj({ from: S.from, to: S.to, setter: { type: 'string', description: 'setter name' }, phone: S.phone, status: { type: 'string', description: 'call status, e.g. completed, missed, failed' }, min_seconds: { type: 'integer', description: 'only calls at least this long' }, limit: S.limit(50, 500), offset: S.offset }),
    run: async (a) => {
      const r = range(a); const pg = paging(a, 50, 500)
      const p = []; const b = (v) => { p.push(v); return `$${p.length}` }
      const w = dateConds('c.created_at', r, b)
      const ids = await staffIds(a.setter); if (ids) w.push(`c.caller_id = ANY(${b(ids)})`)
      const ph = phoneParam(a.phone, false); if (ph) w.push(`c.lead_phone = ${b(ph)}`)
      if (a.status) w.push(`c.status ILIKE ${b(String(a.status))}`)
      if (a.min_seconds) w.push(`COALESCE(c.duration_secs,0) >= ${b(parseInt(a.min_seconds, 10) || 0)}`)
      const where = w.length ? `WHERE ${w.join(' AND ')}` : ''
      const { rows: [t] } = await query(
        `SELECT count(*)::int calls, count(*) FILTER (WHERE COALESCE(c.duration_secs,0) > 0)::int connected,
                round(COALESCE(sum(c.duration_secs),0) / 60.0)::int talk_minutes FROM calls c ${where}`, p)
      const rows = await signRecordings((await query(
        `SELECT c.created_at, u.name AS caller, c.lead_phone, l.name AS lead_name, c.direction, c.status, c.duration_secs,
                c.recording_url, c.recording_s3_key, n.outcome AS note_outcome, n.remarks AS note_remarks
           FROM calls c LEFT JOIN users u ON u.id = c.caller_id LEFT JOIN leads l ON l.phone = c.lead_phone
           LEFT JOIN call_notes n ON n.id = c.note_id ${where}
          ORDER BY c.created_at DESC LIMIT ${b(pg.limit)} OFFSET ${b(pg.offset)}`, p)).rows)
      return { json: { period: period(r), totals: t, ...pageInfo(t.calls, pg, rows.length), calls: rows.map((x) => ({ ...x, lead_phone: wa(x.lead_phone) })) } }
    },
  },
  {
    name: 'call_notes',
    description: 'Setters\' call-note forms (what was recorded after each call: outcome, sub-tag, interest, sugar level, age, profession, location, appointment, remarks), newest first. Search by lead name/phone.',
    inputSchema: obj({ search: { type: 'string', description: 'lead name or phone' }, limit: S.limit(50, 500), offset: S.offset }),
    run: async (a) => {
      const pg = paging(a, 50, 500)
      const rows = await callAdmin('/caller/completed-calls', { q: a.search, limit: String(pg.limit), offset: String(pg.offset) })
      const list = Array.isArray(rows) ? rows : (rows?.rows || [])
      return { json: { offset: pg.offset, limit: pg.limit, shown: list.length, hasMore: list.length === pg.limit, notes: list.map((x) => ({ ...x, lead_phone: wa(x.lead_phone) })) } }
    },
  },

  // ===== Marketing =====
  {
    name: 'analytics_summary',
    description: 'The Analytics page for a period: leads, payment success/failed/order created (every visit, like the Lead registry), conversions, consults, revenue, Meta spend/impressions/clicks/CTR/CPC/CPM/reach (with a daily series), and cost per paid lead (spend ÷ payment success). Optional campaign or ad code filter.',
    inputSchema: obj({ from: S.from, to: S.to, funnel: S.funnel, campaign: { type: 'string', description: 'Meta campaign id' }, ad_code: { type: 'string', description: 'ad code, e.g. AD12' } }),
    run: async (a) => {
      const r = range(a); const f = funnelParam(a.funnel)
      const d = await callAdmin('/marketing-dashboard', { ...r, funnel: f, campaign: a.campaign, adCode: a.ad_code })
      const paid = d.visits?.paySuccess
      const spend = d.meta?.spend
      return { json: { period: period(r), funnel: f, costPerPaidLead: paid && spend ? Math.round(spend / paid) : null, ...d } }
    },
  },
  {
    name: 'ad_performance',
    description: 'Per-ad results for a period, exactly as the Best Ads panel: spend, leads, payment success, conversions, cost per paid lead and ROAS.',
    inputSchema: obj({ from: S.from, to: S.to, funnel: S.funnel, limit: S.limit(50, 300), offset: S.offset }),
    run: async (a) => {
      const r = range(a); const f = funnelParam(a.funnel); const pg = paging(a, 50, 300)
      const d = await callAdmin('/meta-best-ads', { ...r, funnel: f })
      const all = (d.ads || []).map((x) => ({
        code: x.code, ad: x.name, campaign: x.campaignName, adset: x.adsetName,
        spend: x.spend != null ? Math.round(x.spend) : null, leads: x.leads, paid: x.paid, converted: x.conversion,
        cpl: x.cpl != null ? Math.round(x.cpl) : null, roas: x.roas != null ? Number(Number(x.roas).toFixed(2)) : null,
      }))
      const rows = all.slice(pg.offset, pg.offset + pg.limit)
      const totalSpend = d.totals?.spend != null ? Math.round(d.totals.spend) : all.reduce((n, x) => n + (x.spend || 0), 0)
      return { json: { period: period(r), funnel: f, totalSpend, ...pageInfo(all.length, pg, rows.length), ads: rows } }
    },
  },
  {
    name: 'marketing_report',
    description: 'Other marketing pages. section: ads_report (Meta ads report: every ad, adset and campaign with spend, impressions, hook/hold, leads, paid, consults, conversions, plus totals) | insights (the AI marketing analysis: score, headline, findings) | funnel_comparison (Comparing page: leads, paid, revenue, appointments, spend, CPL per funnel) | watch_stats (VSL watch: registered, 25%/8min/15min/finished, form 2, paid).',
    inputSchema: obj({ section: { type: 'string', enum: ['ads_report', 'insights', 'funnel_comparison', 'watch_stats'] }, from: S.from, to: S.to, funnel: S.funnel }, ['section']),
    run: async (a) => {
      const r = range(a); const f = funnelParam(a.funnel)
      const path = { ads_report: '/meta-ads-report', insights: '/marketing-analysis', funnel_comparison: '/funnel-comparison', watch_stats: '/stats' }[a.section]
      if (!path) throw new ToolError('section must be ads_report, insights, funnel_comparison or watch_stats')
      const d = await callAdmin(path, { ...r, ...(a.section === 'funnel_comparison' ? {} : { funnel: f }) })
      return { json: { section: a.section, period: period(r), ...(a.section === 'funnel_comparison' ? {} : { funnel: f }), data: d } }
    },
  },

  // ===== Money =====
  {
    name: 'payments_report',
    description: 'Payment records. section: payments (captured Razorpay payments, with count and ₹ total) | checkouts (every checkout attempt / order created, paid or not) | unmatched (payments that could not be matched to a lead) | double (leads who paid twice) | pennovate_orders (orders from the Pennovate sheet). Filter by date and phone; paged.',
    inputSchema: obj({ section: { type: 'string', enum: ['payments', 'checkouts', 'unmatched', 'double', 'pennovate_orders'] }, from: S.from, to: S.to, phone: S.phone, paid: { type: 'boolean', description: 'checkouts only: true = paid, false = not paid' }, resolved: { type: 'boolean', description: 'unmatched only' }, limit: S.limit(50, 500), offset: S.offset }, ['section']),
    run: async (a) => {
      const r = range(a); const pg = paging(a, 50, 500); const ph = phoneParam(a.phone, false)
      if (a.section === 'double') return { json: { section: 'double', ...(await callAdmin('/double-payments', {})) } }
      const spec = {
        payments: { t: 'payments', d: 'created_at', ph: 'phone', cols: 'created_at, name, phone, amount, currency, payment_id, order_id', sum: 'amount' },
        checkouts: { t: 'submissions', d: 'created_at', ph: 'phone', cols: 'created_at, name, phone, email, amount, paid, paid_at, rzp_order_id, rzp_payment_id', sum: 'CASE WHEN paid THEN amount ELSE 0 END' },
        unmatched: { t: 'unmatched_payments', d: 'received_at', ph: "right(regexp_replace(COALESCE(payer_phone,''),'\\D','','g'),10)", cols: 'received_at, amount, currency, payer_email, payer_phone, payment_id, order_id, notes, resolved, resolved_at', sum: 'amount' },
        pennovate_orders: { t: 'pennovate_orders', d: 'purchased_at', ph: 'phone', cols: 'purchased_at, name, phone, amount, status, sheet_row', sum: null },
      }[a.section]
      if (!spec) throw new ToolError('section must be payments, checkouts, unmatched, double or pennovate_orders')
      const p = []; const b = (v) => { p.push(v); return `$${p.length}` }
      const w = dateConds(spec.d, r, b)
      if (ph) w.push(`${spec.ph} = ${b(ph)}`)
      if (a.section === 'checkouts' && typeof a.paid === 'boolean') w.push(`paid IS ${a.paid ? 'TRUE' : 'NOT TRUE'}`)
      if (a.section === 'unmatched' && typeof a.resolved === 'boolean') w.push(`resolved IS ${a.resolved ? 'TRUE' : 'NOT TRUE'}`)
      const where = w.length ? `WHERE ${w.join(' AND ')}` : ''
      const { rows: [t] } = await query(`SELECT count(*)::int n${spec.sum ? `, COALESCE(sum(${spec.sum}),0)::numeric total_amount` : ''}${a.section === 'checkouts' ? ', count(*) FILTER (WHERE paid)::int paid' : ''} FROM ${spec.t} ${where}`, p)
      const rows = (await query(`SELECT ${spec.cols} FROM ${spec.t} ${where} ORDER BY ${spec.d} DESC LIMIT ${b(pg.limit)} OFFSET ${b(pg.offset)}`, p)).rows
      const { n, ...totals } = t
      return { json: { section: a.section, period: period(r), totals, ...pageInfo(n, pg, rows.length), rows } }
    },
  },

  // ===== Messages / team / audit =====
  {
    name: 'whatsapp_messages',
    description: 'WhatsApp (WATI) messages, newest first. Filter by lead phone, words in the text, direction (in = from the lead, out = sent by us) and date; paged.',
    inputSchema: obj({ phone: S.phone, search: { type: 'string', description: 'words in the message text' }, direction: { type: 'string', description: 'in | out' }, from: S.from, to: S.to, limit: S.limit(50, 500), offset: S.offset }),
    run: async (a) => {
      const r = range(a); const pg = paging(a, 50, 500)
      const p = []; const b = (v) => { p.push(v); return `$${p.length}` }
      const w = dateConds('created_at', r, b)
      const ph = phoneParam(a.phone, false); if (ph) w.push(`wa_id = ${b(`91${ph}`)}`)
      if (a.search) w.push(`text ILIKE ${b(`%${a.search}%`)}`)
      if (a.direction) w.push(`direction ILIKE ${b(`${a.direction}%`)}`)
      const where = w.length ? `WHERE ${w.join(' AND ')}` : ''
      const total = (await query(`SELECT count(*)::int n FROM wa_messages ${where}`, p)).rows[0].n
      const rows = (await query(`SELECT created_at, wa_id, name, direction, type, text FROM wa_messages ${where} ORDER BY created_at DESC LIMIT ${b(pg.limit)} OFFSET ${b(pg.offset)}`, p)).rows
      return { json: { period: period(r), ...pageInfo(total, pg, rows.length), messages: rows.map((x) => ({ ...x, phone: wa(x.wa_id) })) } }
    },
  },
  {
    name: 'team_report',
    description: 'Team & operations pages. section: staff (every user: role, department, manager, telephony account, active/enabled) | goals (monthly targets) | tactical_meetings | attendance (month YYYY-MM) | leave (leave requests) | setter_live (live setter queue: assigned/untouched per setter, unassigned pool) | coach_board (coach workload board) | slots (webinar/appointment slots).',
    inputSchema: obj({ section: { type: 'string', enum: ['staff', 'goals', 'tactical_meetings', 'attendance', 'leave', 'setter_live', 'coach_board', 'slots'] }, month: { type: 'string', description: 'attendance: YYYY-MM' }, funnel: S.funnel }, ['section']),
    run: async (a) => {
      const map = {
        staff: ['/users', {}], goals: ['/goal-targets', {}], tactical_meetings: ['/tactical-meetings', {}],
        attendance: ['/attendance', { month: a.month }], leave: ['/leave-requests', {}], setter_live: ['/caller/setter-stats', {}],
        coach_board: ['/hc/board', {}], slots: ['/slots', { funnel: a.funnel ? funnelParam(a.funnel) : undefined }],
      }[a.section]
      if (!map) throw new ToolError('unknown section')
      return { json: { section: a.section, data: await callAdmin(map[0], map[1]) } }
    },
  },
  {
    name: 'audit_logs',
    description: 'The admin Audit Logs: who did what and when (logins, edits, assignments, exports, deletions). Filter by date, user name, category/module or words in the description; paged.',
    inputSchema: obj({ from: S.from, to: S.to, user: { type: 'string', description: 'user name contains' }, category: { type: 'string' }, module: { type: 'string' }, search: { type: 'string', description: 'words in the description or target' }, limit: S.limit(50, 500), offset: S.offset }),
    run: async (a) => {
      const r = range(a); const pg = paging(a, 50, 500)
      const p = []; const b = (v) => { p.push(v); return `$${p.length}` }
      const w = dateConds('created_at', r, b)
      if (a.user) w.push(`user_name ILIKE ${b(`%${a.user}%`)}`)
      if (a.category) w.push(`category ILIKE ${b(a.category)}`)
      if (a.module) w.push(`module ILIKE ${b(a.module)}`)
      if (a.search) w.push(`(description ILIKE ${b(`%${a.search}%`)} OR target ILIKE $${p.length})`)
      const where = w.length ? `WHERE ${w.join(' AND ')}` : ''
      const total = (await query(`SELECT count(*)::int n FROM audit_logs ${where}`, p)).rows[0].n
      const rows = (await query(`SELECT created_at, user_name, user_role, action, category, module, description, target, ok, details FROM audit_logs ${where} ORDER BY created_at DESC LIMIT ${b(pg.limit)} OFFSET ${b(pg.offset)}`, p)).rows
      return { json: { period: period(r), ...pageInfo(total, pg, rows.length), logs: rows } }
    },
  },
]

// ---- Whole-database access (everything except credentials) -------------------
// The schema is read live, minus credentials: password salt/hash, API-key and
// OAuth token hashes (whole tables), and binary blobs. Identifiers are only
// ever taken from this catalogue (never from the model's text) and every value
// is a bind parameter, so query_table can read anything allowed but nothing else.
// + Ad Farmer's frozen mirror tables (rebuild phase 0, 2026-11-26): they stopped updating in
// Sep/Oct, so the assistant must not answer from them — leads / meta_ad_daily are the live data.
const BLOCK_TABLES = new Set(['api_keys', 'oauth_tokens', 'oauth_clients', 'af_ad_leads', 'af_spend_rows', 'af_conversion_rows'])
const BLOCK_COL = /(^pass_|password|passwd|secret|token|salt|key_hash|refresh_hash)/i
// Staff references → a readable "<x>_name" virtual column.
const USER_FK = { caller_id: 'caller_name', assigned_user_id: 'assigned_user_name', hc_user_id: 'hc_user_name', user_id: 'user_name_of',
  from_coach_id: 'from_coach_name', to_coach_id: 'to_coach_name', moved_by_id: 'moved_by_user_name', created_by: 'created_by_name',
  updated_by: 'updated_by_name', uploaded_by: 'uploaded_by_user_name' }
// How a table's rows point at a lead, for "lead.<column>" references.
const LEAD_LINK = { lead_phone: (a) => `${a}.lead_phone`, phone: (a) => `${a}.phone`, wa_id: (a) => `right(${a}.wa_id, 10)` }
const LEAD_CONVERTED_SQL = (a) => `(${a}.converted IS TRUE OR (${a}.hc_status = 'done' AND (${a}.hc_data->>'status' = 'paid' AND COALESCE(${a}.hc_data->>'conv_pending', '') <> 'true')))`
const TABLE_NOTES = {
  leads: 'one row per person (phone). funnel + landing_page_url = which funnel; hc_data = coach consult form (status paid/not paid/follow up, payment_date, paid_amount, payment_mode, level); appt_at = setter-booked 1:1; virtual is_converted.',
  call_notes: 'setter call forms — demographics live here: age, gender, sugar_level, professional (profession), location; plus outcome, interested, remarks, appointment.',
  calls: 'telephony calls: caller, status, duration_secs, recording_url.',
  submissions: 'checkout attempts (orders); paid = payment captured. Visits = checkouts grouped with a 1-hour gap.',
  payments: 'captured Razorpay payments.', lead_arrivals: 'every funnel arrival with its own UTM / landing page.',
  wa_messages: 'WhatsApp messages; wa_id = 91 + phone.', meta_ad_daily: 'Meta spend / impressions / clicks per ad per day.',
  audit_logs: 'who did what in the admin.',
  settings: 'app settings (no credentials are stored here).', users: 'staff accounts (password fields removed).',
}
let _catalog = null; let _catalogAt = 0
async function catalog() {
  if (_catalog && Date.now() - _catalogAt < 10 * 60e3) return _catalog
  const rows = (await query(
    `SELECT c.table_name t, c.column_name col, c.data_type typ
       FROM information_schema.columns c JOIN information_schema.tables x ON x.table_name = c.table_name AND x.table_schema = c.table_schema
      WHERE c.table_schema = 'public' AND x.table_type = 'BASE TABLE' ORDER BY c.table_name, c.ordinal_position`)).rows
  const tables = {}
  for (const r of rows) {
    if (BLOCK_TABLES.has(r.t) || BLOCK_COL.test(r.col) || r.typ === 'bytea') continue
    // DB restructure link columns (2026-11-26) are not offered yet — same shapes as before.
    // paid_leads (2026-11-30): the L1 / L2 paid sheets — Sales → Paid Leads only, not offered here.
    // lead_ids (2026-12-03): every Lead ID ever given (0017) — not offered yet either.
    if (['lead_id', 'person_id', 'manager_id', 'assistant_manager_id'].includes(r.col) || ['people', 'funnels', 'data_rule_breaks', 'paid_leads', 'lead_ids'].includes(r.t)) continue
    ;(tables[r.t] ||= {})[r.col] = r.typ
  }
  _catalog = tables; _catalogAt = Date.now()
  return tables
}

// Turn a column reference from the model into SQL, or throw with what exists.
//   col · json_col.key · lead.col · <staff>_name · is_converted (leads)
//   day(col) / week(col) / month(col) for date buckets (IST).
function colSql(ref, ctx) {
  const raw = String(ref || '').trim()
  const bucket = /^(day|week|month)\((.+)\)$/i.exec(raw)
  if (bucket) {
    const inner = colSql(bucket[2], ctx)
    return `to_char(date_trunc('${bucket[1].toLowerCase()}', (${inner}) AT TIME ZONE 'Asia/Kolkata'), 'YYYY-MM-DD')`
  }
  let alias = 't'; let table = ctx.table; let name = raw
  if (raw.startsWith('lead.')) {
    if (ctx.table === 'leads') name = raw.slice(5)
    else if (!ctx.leadLink) throw new ToolError(`Table ${ctx.table} has no lead link, so "${raw}" is not available.`)
    else { alias = 'l'; table = 'leads'; name = raw.slice(5); ctx.needLead = true }
  }
  const cols = ctx.cat[table]
  if (name === 'is_converted' && table === 'leads') return LEAD_CONVERTED_SQL(alias)
  const fk = Object.entries(USER_FK).find(([, v]) => v === name)
  if (fk && cols[fk[0]]) return `(SELECT u.name FROM users u WHERE u.id = ${alias}."${fk[0]}")`
  const dot = name.indexOf('.')
  if (dot > 0) {
    const base = name.slice(0, dot); const key = name.slice(dot + 1)
    if (cols[base] === 'jsonb' && /^[A-Za-z0-9_ -]+$/.test(key)) return `${alias}."${base}"->>'${key}'`
  }
  if (cols[name]) return `${alias}."${name}"`
  throw new ToolError(`Unknown column "${raw}" for ${table}. Columns: ${Object.keys(cols).join(', ')}${table === 'leads' ? ', is_converted' : ''}${Object.keys(USER_FK).filter((k) => cols[k]).map((k) => `, ${USER_FK[k]}`).join('')}.`)
}

// Run read-only SQL with a time limit, so nothing here can write or hang the DB.
async function readOnly(fn) {
  const client = await pool.connect()
  try {
    await client.query('BEGIN READ ONLY')
    await client.query("SET LOCAL statement_timeout = '25s'")
    return await fn((sql, params) => client.query(sql, params))
  } finally {
    await client.query('ROLLBACK').catch(() => {})
    client.release()
  }
}

const OPS = { eq: '=', neq: '<>', gt: '>', gte: '>=', lt: '<', lte: '<=' }
const METRIC = /^(count|count_distinct|sum|avg|min|max)(?:\((.+)\))?$/i

// Demographics: each lead's LATEST filled-in answer from the setter call form.
const DEMO_COL = { age: 'age', gender: 'gender', sugar_level: 'sugar_level', profession: 'professional', location: 'location' }

TOOLS.push(
  {
    name: 'data_catalog',
    description: 'Lists every table and column the assistant can read (the whole CRM database except passwords and API/OAuth credentials), with row counts and what the main tables mean. Call this first when a question is not covered by the page tools, then use query_table.',
    inputSchema: obj({ table: { type: 'string', description: 'optional: one table for its full column list' } }),
    run: async (a) => {
      const cat = await catalog()
      const counts = Object.fromEntries((await query(`SELECT relname, n_live_tup::bigint n FROM pg_stat_user_tables`)).rows.map((r) => [r.relname, Number(r.n)]))
      const one = (t) => ({ table: t, approxRows: counts[t] ?? null, note: TABLE_NOTES[t] || undefined,
        leadLink: Object.keys(LEAD_LINK).find((k) => cat[t][k]) || (t === 'leads' ? 'self' : null),
        columns: { ...cat[t], ...Object.fromEntries(Object.keys(USER_FK).filter((k) => cat[t][k]).map((k) => [USER_FK[k], 'staff name (virtual)'])), ...(t === 'leads' ? { is_converted: 'boolean (virtual, the app conversion rule)' } : {}) } })
      if (a.table) {
        if (!cat[a.table]) throw new ToolError(`No readable table "${a.table}". Tables: ${Object.keys(cat).join(', ')}`)
        return { json: one(a.table) }
      }
      return { json: { howTo: 'query_table: filters [{column, op, value}], group_by, metrics like count / sum(amount) / count_distinct(lead_phone), order_by "count desc". Columns: plain, json_col.key, lead.<leads column> (tables with a phone), <staff>_name, day()/week()/month() buckets.', tables: Object.keys(cat).map(one) } }
    },
  },
  {
    name: 'query_table',
    description: 'Read ANY table in the CRM (see data_catalog): list rows, or group and count/sum. Filters: [{column, op, value}] with op eq|neq|gt|gte|lt|lte|contains|starts|in|not_in|is_null|not_null. date_column + from/to filter by IST day. group_by + metrics (count, count_distinct(col), sum(col), avg(col), min(col), max(col)) for breakdowns. Columns can be json fields (hc_data.status), the linked lead (lead.funnel, lead.is_converted on any table with a phone) and staff names (caller_name, hc_user_name, assigned_user_name), and day(col)/week(col)/month(col) buckets. Read-only.',
    inputSchema: obj({
      table: { type: 'string' },
      columns: { type: 'array', items: { type: 'string' }, description: 'columns to return in row mode (default: all readable)' },
      filters: { type: 'array', items: { type: 'object', properties: { column: { type: 'string' }, op: { type: 'string' }, value: {} }, required: ['column', 'op'] } },
      date_column: { type: 'string', description: 'timestamp/date column for from/to' }, from: S.from, to: S.to,
      group_by: { type: 'array', items: { type: 'string' } },
      metrics: { type: 'array', items: { type: 'string' }, description: 'e.g. ["count", "sum(amount)", "count_distinct(lead_phone)"]' },
      order_by: { type: 'string', description: 'column or metric name, optionally followed by asc/desc, e.g. "count desc"' },
      limit: S.limit(50, 1000), offset: S.offset,
    }, ['table']),
    run: async (a) => {
      const cat = await catalog()
      if (!cat[a.table]) throw new ToolError(`No readable table "${a.table}". Tables: ${Object.keys(cat).join(', ')}`)
      const linkKey = a.table === 'leads' ? null : Object.keys(LEAD_LINK).find((k) => cat[a.table][k])
      const ctx = { cat, table: a.table, leadLink: linkKey ? LEAD_LINK[linkKey]('t') : null, needLead: false }
      const p = []; const b = (v) => { p.push(v); return `$${p.length}` }
      const where = []
      for (const f of a.filters || []) {
        const c = colSql(f.column, ctx); const op = String(f.op || '').toLowerCase()
        if (OPS[op]) where.push(`${c} ${OPS[op]} ${b(f.value)}`)
        else if (op === 'contains') where.push(`(${c})::text ILIKE ${b(`%${f.value}%`)}`)
        else if (op === 'starts') where.push(`(${c})::text ILIKE ${b(`${f.value}%`)}`)
        else if (op === 'in' || op === 'not_in') where.push(`${op === 'in' ? '' : 'NOT '}(${c})::text = ANY(${b((Array.isArray(f.value) ? f.value : [f.value]).map(String))})`)
        else if (op === 'is_null') where.push(`${c} IS NULL`)
        else if (op === 'not_null') where.push(`${c} IS NOT NULL`)
        else throw new ToolError(`Unknown op "${f.op}". Use eq, neq, gt, gte, lt, lte, contains, starts, in, not_in, is_null, not_null.`)
      }
      if (a.from || a.to) {
        if (!a.date_column) throw new ToolError('Give date_column with from/to.')
        where.push(...dateConds(colSql(a.date_column, ctx), range(a), b))
      }
      const agg = (a.group_by && a.group_by.length) || (a.metrics && a.metrics.length)
      const pg = paging(a, agg ? 200 : 50, 1000)
      const sel = []; const names = []
      if (agg) {
        for (const g of a.group_by || []) { sel.push(`${colSql(g, ctx)} AS "${g.replace(/"/g, '')}"`); names.push(g) }
        for (const m of (a.metrics && a.metrics.length ? a.metrics : ['count'])) {
          const mm = METRIC.exec(String(m).trim())
          if (!mm) throw new ToolError(`Bad metric "${m}". Use count, count_distinct(col), sum(col), avg(col), min(col), max(col).`)
          const fn = mm[1].toLowerCase(); const alias = mm[2] ? `${fn}_${mm[2].replace(/[^A-Za-z0-9_]/g, '_')}` : fn
          const expr = fn === 'count' ? (mm[2] ? `count(${colSql(mm[2], ctx)})` : 'count(*)')
            : fn === 'count_distinct' ? `count(DISTINCT ${colSql(mm[2], ctx)})`
            : `${fn}((${colSql(mm[2], ctx)})${['sum', 'avg'].includes(fn) ? '::numeric' : ''})`
          sel.push(`${expr} AS "${alias}"`); names.push(alias)
        }
      } else {
        for (const c of (a.columns && a.columns.length ? a.columns : Object.keys(cat[a.table]))) { sel.push(`${colSql(c, ctx)} AS "${c.replace(/"/g, '')}"`); names.push(c) }
      }
      let order = ''
      if (a.order_by) {
        const m = /^(.+?)(?:\s+(asc|desc))?$/i.exec(String(a.order_by).trim())
        const key = m[1]; const dir = (m[2] || 'asc').toUpperCase()
        order = names.includes(key) ? `ORDER BY "${key.replace(/"/g, '')}" ${dir} NULLS LAST` : `ORDER BY ${colSql(key, ctx)} ${dir} NULLS LAST`
      } else if (agg) order = `ORDER BY ${(a.group_by || []).length + 1} DESC`
      const from = `FROM "${a.table}" t${ctx.needLead ? ` LEFT JOIN leads l ON l.phone = ${ctx.leadLink}` : ''}`
      const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : ''
      const groupSql = agg && (a.group_by || []).length ? `GROUP BY ${(a.group_by || []).map((_, i) => i + 1).join(', ')}` : ''
      const out = await readOnly(async (q) => {
        // grouped → number of groups; metrics only → one summary row; rows → matching rows
        const nGroups = (a.group_by || []).length
        const total = agg && !nGroups ? 1 : Number((await q(agg
          ? `SELECT count(*) n FROM (SELECT ${sel.slice(0, nGroups).join(', ')} ${from} ${whereSql} ${groupSql}) z`
          : `SELECT count(*) n ${from} ${whereSql}`, p)).rows[0].n)
        const rows = (await q(`SELECT ${sel.join(', ')} ${from} ${whereSql} ${groupSql} ${order} LIMIT ${b(pg.limit)} OFFSET ${b(pg.offset)}`, p)).rows
        return { total, rows }
      })
      return { json: { table: a.table, mode: agg ? 'grouped' : 'rows', ...pageInfo(out.total, pg, out.rows.length), rows: out.rows } }
    },
  },
  {
    name: 'demographics',
    description: 'Lead demographics from the setters\' call forms — age, gender, sugar_level, profession, location (each lead\'s latest answer) — broken down by one or two of them, with leads, appointments fixed, consultations done, payment success, conversions and the rates per group. Filter by funnel and registration date. "Unknown" = no form answer yet (only called leads have one).',
    inputSchema: obj({
      by: { type: 'array', items: { type: 'string', enum: Object.keys(DEMO_COL) }, description: 'one or two of age, gender, sugar_level, profession, location' },
      from: S.from, to: S.to, funnel: S.funnel,
      only: { type: 'string', enum: ['all', 'paid', 'converted', 'appointment'], description: 'restrict to leads that paid / converted / had an appointment (default all)' },
      limit: S.limit(100, 500),
    }, ['by']),
    run: async (a) => {
      const by = (Array.isArray(a.by) ? a.by : [a.by]).filter(Boolean)
      if (!by.length || by.length > 2 || by.some((k) => !DEMO_COL[k])) throw new ToolError(`by must be one or two of ${Object.keys(DEMO_COL).join(', ')}`)
      const r = range(a); const f = funnelParam(a.funnel); const pg = paging(a, 100, 500)
      const p = []; const b = (v) => { p.push(v); return `$${p.length}` }
      const conds = ["COALESCE(l.batch_code,'') <> 'TEST'", "COALESCE(l.source,'') <> 'test'", ...dateConds('l.registered_at', r, b)]
      const tier = f === 'all' ? '' : tierSql(f, { col: 'l.funnel', lp: 'l.landing_page_url' })
      if (tier) conds.push(`(${tier})`)
      const PAID = "(l.paid IS TRUE OR l.payment_status = 'success')"
      const CONV = LEAD_CONVERTED_SQL('l')
      if (a.only === 'paid') conds.push(PAID)
      if (a.only === 'converted') conds.push(CONV)
      if (a.only === 'appointment') conds.push('l.appt_at IS NOT NULL')
      const ctes = by.map((k, i) => `d${i} AS (SELECT DISTINCT ON (lead_phone) lead_phone,
          ${k === 'age' ? 'trim' : 'initcap'}(lower(trim(${DEMO_COL[k]}))) v
          FROM call_notes WHERE NULLIF(trim(${DEMO_COL[k]}), '') IS NOT NULL ORDER BY lead_phone, created_at DESC)`)
      const sql = `WITH ${ctes.join(', ')}
        SELECT ${by.map((k, i) => `COALESCE(d${i}.v, 'Unknown') AS "${k}"`).join(', ')},
               count(*)::int AS leads,
               count(*) FILTER (WHERE l.appt_at IS NOT NULL)::int AS appointments,
               count(*) FILTER (WHERE l.hc_status = 'done')::int AS consults_done,
               count(*) FILTER (WHERE ${PAID})::int AS payment_success,
               count(*) FILTER (WHERE ${CONV})::int AS converted
          FROM leads l ${by.map((_, i) => `LEFT JOIN d${i} ON d${i}.lead_phone = l.phone`).join(' ')}
         WHERE ${conds.join(' AND ')}
         GROUP BY ${by.map((_, i) => i + 1).join(', ')} ORDER BY leads DESC`
      const rows = await readOnly(async (q) => (await q(sql, p)).rows)
      const pct = (n, d) => (d ? Math.round((n / d) * 1000) / 10 : null)
      const groups = rows.map((x) => ({ ...x, conversion_rate: pct(x.converted, x.leads), appointment_rate: pct(x.appointments, x.leads), pay_success_rate: pct(x.payment_success, x.leads) }))
      const tot = groups.reduce((t, x) => { t.leads += x.leads; t.converted += x.converted; if (by.every((k) => x[k] !== 'Unknown')) t.withAnswer += x.leads; return t }, { leads: 0, converted: 0, withAnswer: 0 })
      return { json: { period: period(r), funnel: f, by, only: a.only || 'all', coverage: { leads: tot.leads, withFormAnswer: tot.withAnswer, converted: tot.converted }, groupCount: groups.length, groups: groups.slice(0, pg.limit) } }
    },
  },
)

// ---- ChatGPT's two required tools (also usable by Claude) --------------------
const TOOL_BY_NAME = new Map(TOOLS.map((t) => [t.name, t]))
const runTool = (name, args) => TOOL_BY_NAME.get(name).run(args)
TOOLS.push(
  {
    name: 'search',
    description: 'Search the CRM. Finds leads by name, phone or email, and month reports (Sales Board, Analytics, appointments, setter/coach leaderboards, funnel comparison) when the query mentions them. Returns ids to pass to fetch.',
    inputSchema: obj({ query: { type: 'string', description: 'a name, phone, email, or a topic like "sales", "analytics", "setter"' } }, ['query']),
    run: async (a, ctx) => ({ json: { results: await searchDocs(a.query, ctx.baseUrl) } }),
  },
  {
    name: 'fetch',
    description: 'Fetch the full document for an id returned by search: a lead\'s complete record (lead:<phone>) or a month report (report:<name>:<YYYY-MM>).',
    inputSchema: obj({ id: { type: 'string', description: 'id from search' } }, ['id']),
    run: async (a, ctx) => ({ json: await fetchDoc(a.id, ctx.baseUrl, runTool) }),
  },
)
