import crypto from 'node:crypto'
import { Router } from 'express'
import multer from 'multer'
import { storeMedia, deleteMedia } from '../lib/storage.js'
import { REG_VISIT_CTE } from '../lib/reg-visits.js'
import { photoToStored, dropReplacedPhotos, signRecordings } from '../lib/s3-media.js'
import { query, pool } from '../db.js'
import { config } from '../config.js'
import { releaseExpiredHolds } from '../lib/holds.js'
import { ensurePennovateOrders } from '../lib/pennovate-import.js'
import { applyDripAll, applySlotDrip } from '../lib/drip.js'
import { isoDate, isPastSlot, slotStartEpoch } from './slots.js'
import { ah } from '../lib/ah.js'
import { setSetting, getSettings } from '../lib/settings.js'
import { parseFunnel } from '../lib/funnel.js'
import { syncLeadsToSheet, syncLeadsToSheetSafe, spreadsheetIdFromUrl, isConfigured as googleConfigured } from '../lib/google-sheets.js'
import { sendSessionMessage, watiConfigured, watiPaymentSuccess } from '../lib/wati.js'
import { sendWhatsApp, confirmationMessage } from '../lib/whapi.js'
import { paymentContact, orderPaymentContact } from '../lib/razorpay.js'
import { sendCapiEvent, hashPhone } from '../lib/meta-capi.js'
import { publish, publishAdmin, issueTicket } from '../lib/realtime.js'
import { placeCall } from '../lib/telephony/index.js'
import { fetchSmartfloRecords, last10 } from '../lib/telephony/records.smartflo.js'
import { tataCallsReady, tataRecordingSql } from '../lib/telephony/tata-calls.js'
import { visitLeadIdSql } from '../lib/lead-ids.js'
import { enrichFindings, webSearchEnabled } from '../lib/web-insights.js'
import { createApiKey, listApiKeys, revokeApiKey } from './external.js'
import { importLeadRows, parseLeadSheet, normalizePhone as normalizeSheetPhone, UPLOAD_FUNNELS } from '../lib/lead-sheet-import.js'
import { setCustomFunnels, customFunnelLabel, isCustomFunnel, customFunnelList } from '../lib/custom-funnels.js'
import { FUNNEL_KEYS, SWITCH_KEY, readFunnelSwitches, mergeSwitches, movedCounts, runFunnelSwitch } from '../lib/funnel-switch.js'
import { auditRequests, auditRouter, auditStaffLogin, auditAdminLoginFailed, canViewAudit, noteAudit, auditSystem } from '../lib/audit.js'
import { cronJobsReport, cronJobRuns, cronJobRun } from '../lib/cron-registry.js'
import { queriesRouter } from './queries.js'
import { chatRouter } from './chat.js'
import { paySupportRouter } from './paysupport.js'
import { meetRouter } from './meet.js'
import { pushRouter } from './push.js'
import { sendPush, usersWithPage } from '../lib/push.js'
import { organicRouter } from './organic.js'
import { inactiveLeadsRouter } from './inactive-leads.js'
import { paidLeadsRouter } from './paid-leads.js'
import { metaAudienceSyncStatus } from '../lib/meta-audience-sync.js'
import { callAuditRouter } from './call-audit.js'
import { waRetargetRouter } from './wa-retarget.js'
import { onLeadStatus as waRetargetOnStatus } from '../lib/wa-retarget.js'
import { registerRbVsl } from './rb-vsl.js'
import { registerTmPages } from './tagmango-pages.js'
// Converted Leads → SMS Status (2026-12-02): the same last-10-digits match as Operations.
import { TAIL_SQL } from '../lib/tagmango.js'
import { checkinsRouter } from './checkins.js'
import { shareInRotation } from '../lib/lead-rotation.js'
import { getSetterAgent, setSetterAgent, logSetterShares, setterAgentLog, setterAgentLogPage } from '../lib/setter-agent.js'
// HC Lead Assign Agent — live in production since c20bb62; brought back into this copy 2026-11-16.
import { ensureAgentTables, getAgentSettings, saveAgentSettings, hcAgentTick, FACTORS as HC_AGENT_FACTORS } from '../lib/hc-agent.js'
import { repeatSql, repeatSqlNow, repeatReady, noteRepeatAssigned, HELD_ROWS_SQL, fileUploadRepeat, uploadRepeatDecision, repeatLeadsTick, getRepeatSettings, saveRepeatSettings, STATE_LABEL as REPEAT_STATE_LABEL, ACTION_LABEL as REPEAT_ACTION_LABEL } from '../lib/repeat-leads.js'

export const adminRouter = Router()

// Which funnel the admin is viewing. The admin client sends ?funnel=paid|free
// on every request; leads / slots / content / testimonials are scoped to it.
const funnelOf = (req) => parseFunnel(req.query?.funnel)

// Lead-tier scope for the admin filter. ?funnel can be
//   all | paid | free | 50 | 50-organic | 199.
// The funnel column only stores paid/free, so the price + campaign is inferred
// from the landing page. Three named paid funnels:
//   199         → consult host                      ("199 - MHS")
//   50-organic  → the organic subdomain / :6004 host ("50 - Organic")
//   50          → the original ₹50 site (everything paid that's neither of the above)
// Returns a WHERE fragment built ONLY from fixed literals (no user input
// interpolated), so it is injection-safe.
import { ORGANIC_LP, SQUEEZE199_LP, SQUEEZE199_RE, hostOfLp, pathOfLp, TEST_LP_RX, notTestLp, SPLWEB_LP, SPLWEB_RE, tierSql,
  convertedSql, LEAD_CONVERTED, PD_DATE_SQL } from '../lib/funnel-rules.js'
// Fixed Appointments → G Meet + Recording columns (2026-12-02): reads only, never creates.
import { meetTablesExist } from '../lib/meet-recordings.js'
// Funnel / test / converted / payment-date rules live in lib/funnel-rules.js (shared with
// Ad Farmer, 2026-11-26); re-exported for anything that imported them from here.
export { SQUEEZE199_LP, TEST_LP_RX, notTestLp, SPLWEB_LP, tierSql }
// The Comparing page's classification: it SPLITS the "50" catch-all into "50"
// (leads that landed on the ₹50 site) and "unclassified" (paid, no landing page),
// and its "Total" column is all paid. Everything else falls back to tierSql.
function cmpTierSql(value, opts = {}) {
  const f = String(value || '').toLowerCase()
  const col = opts.col || 'funnel'
  const lp = opts.lp || 'landing_page_url'
  if (f === '50') return `${col} = 'paid' AND ${lp} IS NOT NULL AND ${lp} NOT ILIKE '%consult%' AND NOT ${ORGANIC_LP(lp)} AND NOT ${SQUEEZE199_LP(lp)}`
  if (f === 'unclassified') return `${col} = 'paid' AND ${lp} IS NULL`
  if (f === 'all' || f === 'total') return `${col} = 'paid'`
  return tierSql(value, opts)
}
function leadTierWhere(req, opts) { return tierSql(req.query?.funnel, opts) }

// Uploads are held in memory just long enough to store them — in S3 when the
// server has a bucket configured, else in the media table (see lib/storage.js).
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 150 * 1024 * 1024 } })


// Staff session token = "staff.<id>.<hmac>" signed with the admin token.
function staffToken(id) {
  const body = `staff.${id}`
  const sig = crypto.createHmac('sha256', config.staffTokenSecret).update(body).digest('hex').slice(0, 32)
  return `${body}.${sig}`
}
function verifyStaffToken(token) {
  const m = /^staff\.(\d+)\.([a-f0-9]{32})$/.exec(token || '')
  if (!m) return null
  const expected = crypto.createHmac('sha256', config.staffTokenSecret).update(`staff.${m[1]}`).digest('hex').slice(0, 32)
  return m[2] === expected ? { id: Number(m[1]) } : null
}

// Staff login (email + password) — mounted publicly in index.js, before auth.
// Legacy accounts without an email can still type their phone number in the
// same field (an identifier without "@" is treated as a phone).
export async function staffLogin(req, res) {
  const ident = String(req.body?.email ?? req.body?.phone ?? '').trim()
  const password = String(req.body?.password || '')
  if (!ident || !password) return res.status(400).json({ error: 'email and password required' })
  const isEmail = ident.includes('@')
  const { rows } = isEmail
    ? await query(
      `SELECT id, name, phone, email, role, pass_salt, pass_hash FROM users
        WHERE lower(email) = lower($1) LIMIT 1`, [ident])
    : await query(
      `SELECT id, name, phone, email, role, pass_salt, pass_hash FROM users
        WHERE phone = $1 LIMIT 1`, [ident.replace(/\D/g, '')])
  const u = rows[0]
  if (!u) { auditStaffLogin(req, { ident, ok: false, reason: 'no such account' }); return res.status(401).json({ error: 'invalid email or password' }) }
  const hash = crypto.scryptSync(password, u.pass_salt, 64).toString('hex')
  if (hash !== u.pass_hash) { auditStaffLogin(req, { user: u, ident, ok: false, reason: 'wrong password' }); return res.status(401).json({ error: 'invalid email or password' }) }
  auditStaffLogin(req, { user: u, ident, ok: true })
  res.json({ token: staffToken(u.id), role: 'staff', name: u.name, phone: u.phone, email: u.email })
}

// Auth: super-admin shared token (full access) OR a signed staff token.
// A staff user whose org role is 'manager' is ELEVATED to admin-level API access
// (req.role='admin' + req.isManager) so every admin handler accepts them; the UI
// nav still restricts them to their granted pages (see /me, which reports them as
// staff so the frontend keeps the limited menu).
// ACT AS (the user's call, 2026-11-15): Sales → Setter / Health Coach shows a
// setter's or coach's whole console inside the admin page. That console sends
// X-Act-As: <user id>; for an admin (super admin or an elevated manager) every
// request then runs AS that person — same pages, same data, and saves count as
// theirs. Audit Logs still name the admin who did it (req.actedBy).
// 2026-11-15 (the user's call): VIEW ONLY — any request that is not a read is
// refused — and the header may carry several ids (comma-separated, all setters
// or all coaches): the setter pages then show those people's leads together
// (ownerIdsOf). The first id answers the personal bits (/me, targets).
async function applyActAs(req, res) {
  const raw = String(req.headers['x-act-as'] || '').trim()
  if (!raw) return true
  const ids = /^\d+(,\d+)*$/.test(raw) ? [...new Set(raw.split(',').map(Number))].slice(0, 300) : []
  if (req.role !== 'admin' || !ids.length) { res.status(403).json({ error: 'act-as not allowed' }); return false }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.status(403).json({ error: 'read_only', message: 'View only — nothing can be saved from the admin view.' }); return false
  }
  const accs = await Promise.all(ids.map((i) => userAccess(i).catch(() => null)))
  const role0 = accs[0]?.role
  if (!['telecaller', 'health_coach'].includes(role0) || accs.some((a) => a?.role !== role0)) {
    res.status(403).json({ error: 'act-as is only for setters and health coaches' }); return false
  }
  const acc = accs[0]
  const id = ids[0]
  req.actAsIds = ids
  req.actedBy = { userId: req.userId || null, role: req.isManager ? req.orgRole : 'super_admin' }
  req.userId = id
  req.orgRole = acc.role
  req.pages = acc.pages
  req.role = 'staff'
  req.isManager = false
  return true
}

// Ad Farmer access (rebuild phase 0, 2026-11-26). Ad Farmer used to accept ANY valid
// staff token — a setter could write its register or restore a backup. Now it asks
// the admin app: the super admin, or a manager / admin-role user with an Ad Farmer
// page ticked in All Controls ('adfarmer' or any 'adfarmer:<tab>'). Setters,
// coaches and the RB viewer are refused.
export async function adfarmerAccess(token) {
  if (!token) return { ok: false, status: 401 }
  if (token === config.adminToken) return { ok: true, userId: null, role: 'super_admin' }
  const staff = verifyStaffToken(token)
  if (!staff) return { ok: false, status: 401 }
  const acc = await userAccess(staff.id).catch(() => ({ role: '', pages: {} }))
  if (!ELEVATED_ROLES.includes(acc.role)) return { ok: false, status: 403, userId: staff.id }
  const p = acc.pages || {}
  const ticked = Array.isArray(p)
    ? p.some((k) => k === 'adfarmer' || String(k).startsWith('adfarmer:'))
    : Object.entries(p).some(([k, v]) => (k === 'adfarmer' || k.startsWith('adfarmer:')) && v && v.view)
  return ticked ? { ok: true, userId: staff.id, role: acc.role } : { ok: false, status: 403, userId: staff.id }
}

// Whose leads a setter page shows: the signed-in person, or everyone picked in
// the admin's Sales → Setter view (act-as list).
const ownerIdsOf = (req) => (req.actAsIds?.length ? req.actAsIds : [req.userId])

adminRouter.use(async (req, res, next) => {
  const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '')
  if (token === config.adminToken) { req.role = 'admin'; return (await applyActAs(req, res)) && next() }
  const staff = verifyStaffToken(token)
  if (!staff) {
    // /me is what the super-admin sign-in box calls with the typed password
    if (req.path === '/me' && token) auditAdminLoginFailed(req)
    return res.status(401).json({ error: 'unauthorized' })
  }
  req.userId = staff.id
  const acc = await userAccess(staff.id).catch(() => ({ role: '', pages: [] }))
  req.orgRole = acc.role
  req.pages = acc.pages
  // Assistant managers and team leaders sit in the Admin Panel access section too,
  // so they get the same elevation; All Controls decides which pages they see.
  if (ELEVATED_ROLES.includes(acc.role)) { req.role = 'admin'; req.isManager = true }
  else req.role = 'staff'
  return (await applyActAs(req, res)) && next()
})

// Every write (and every export) anyone makes from here on is recorded in Audit Logs.
adminRouter.use(auditRequests)

// Roles elevated to admin-level API access (their pages come from All Controls).
const MANAGER_ROLES = ['manager', 'assistant_manager', 'team_leader']
// …plus staff accounts with org role 'admin' (the user's call, 2026-11-20): they
// sit under the Admin row of All Controls and see exactly the pages ticked there,
// like a manager. They used to fall through to plain staff and could open nothing.
// (The super-admin sign-in is the ADMIN_TOKEN above, not a users row — unaffected.)
const ELEVATED_ROLES = [...MANAGER_ROLES, 'admin']

// Staff are scoped to the Leads + WATI pages only.
const STAFF_ALLOW = [
  /^\/me$/,
  /^\/me\/profile$/,   // …edit their own name + phone
  /^\/me\/photo$/,     // …upload their own profile photo (4:5 + 1:1 crops)
  /^\/me\/password$/,  // …change their own password
  /^\/audit-logs(\/.*)?$/, // …Audit Logs: each handler checks the Audit Logs page grant (super admin or granted users only)
  /^\/checkins(\/.*)?$/, // …their OWN attendance check-in + breaks (Attendance panel)
  /^\/queries(\/.*)?$/, // …Query: their OWN chat (/queries/mine); the developer routes check the Developer page grant
  /^\/push(\/.*)?$/, // …desktop / phone notifications for their OWN browsers
  /^\/wa-retarget\/my-replies$/, // …their OWN WhatsApp Retargeting reply alerts (bell list)
  /^\/pay-support(\/.*)?$/, // …Pay Support: a coach's OWN Send-for-verification chat; team routes check the Sales grant
  /^\/leads$/,
  /^\/leads\/[^/]+\/hc$/,
  /^\/leads\/[^/]+\/converted$/,
  /^\/wa\//,
  /^\/caller\/queue$/,
  /^\/caller\/talk-time$/,          // …Call talk time cards (read only)
  /^\/caller\/batches$/,
  /^\/caller\/note\/[^/]+$/,
  /^\/caller\/note\/[^/]+\/latest$/,
  /^\/caller\/reopen\/[^/]+$/,
  /^\/caller\/change-request\/[^/]+$/, // …ask a manager to change a booked lead (Need to Change)
  /^\/caller\/change-requests$/,       // …and read their own requests (Manager Approval)
  /^\/caller\/hc-send\/[^/]+$/,       // …Move to Health Coach (any booked 1:1)
  /^\/caller\/hc-noshows$/,            // …coaches' "not showed up" marks, for Notifications
  /^\/caller\/rt-ticket$/,
  /^\/caller\/state$/,
  /^\/caller\/dial$/,
  /^\/caller\/hangup$/,
  /^\/caller\/self-pause$/,
  /^\/hc\/appointments$/,   // a signed-in health coach sees their own handovers
  /^\/hc\/appointments\/[^/]+\/status$/, // …and can mark their own 1:1 done
  /^\/hc\/appointments\/[^/]+\/detail$/, // …read the setter's discovery note
  /^\/hc\/appointments\/[^/]+\/complete$/, // …submit the 1:1 consult form
  /^\/meet\/lead\/[^/]+(\/(link|own-link))?$/, // …Google Meet in their 1:1 form (routes/meet.js — own leads only, checked inside)
  /^\/hc\/leave$/, // …file a leave request + read their own requests
  /^\/my-hc-moves$/, // …leads moved to / from them, for Notifications
  /^\/hc\/goals$/, // …read the streak goals (GET only; POST checks admin inside)
  /^\/chat(\/.*)?$/,     // …the team chat (every check is per room membership)
  /^\/holidays$/,        // …read the office holidays (GET only; POST checks role admin)
  /^\/lead-forms$/,      // …read the Settings → Forms set-up (GET only; POST checks role admin)
  /^\/hc\/my-attendance$/, // …read their own attendance for the streak card
  /^\/appointments-page$/, // …the "All appointments" grab board (endpoint re-checks health_coach)
  /^\/hc\/all-appointments$/, // …the shared grab pool (coach-gated inside)
  /^\/hc\/grab$/, // …claim an appointment from the pool (coach-gated inside)
  /^\/hc\/release$/, // …release one they hold back into the pool (coach-gated inside)
  /^\/hc\/revert-conversion$/, // …revert a conversion back to My Appointments (coach-gated inside)
  /^\/hc\/refund$/, // …record a refund on one of their conversions → My Refund (coach-gated inside)
  /^\/hc\/leaderboard$/, // …the coach dashboard's conversion leaderboard (all coaches, read-only)
  /^\/setters\/leaderboard$/, // …the setter dashboard's appointments leaderboard (all setters, read-only)
  /^\/setter\/goals$/, // …a setter reads the appointment goal (GET; POST checks admin)
  /^\/setter\/appt-count$/, // …a setter reads their own appointments-fixed count
  /^\/setter\/response-time$/, // …and their own Response 9–6 / 6–9 cards (registration → first call)
  /^\/team\/efficiency$/, // …and their OWN Efficiency row for the dashboard card (self-scoped inside)
  /^\/caller\/lead$/, // …create/claim a lead for an INCOMING call (assigns to self)
  /^\/caller\/claim\/[^/]+$/, // …Incoming call on someone else's / an unassigned lead → a claim for a manager
  /^\/caller\/claim-mine\/[^/]+$/, // …"It's mine" on a lead in any stage → a request for a manager
  /^\/caller\/lead-claims$/,    // …and read their own claims (Manager Approval)
  /^\/caller\/lead-history\/[^/]+$/, // …the history card beside the lead form (their OWN leads only — checked inside)
  /^\/tactical-meetings$/, // …setters/coaches READ the meetings list (GET; POST checks admin)
  /^\/tactical-meetings\/\d+\/mine$/, // …and their OWN numbers for a meeting (self-scoped)
  /^\/tactical-meetings\/\d+\/explanations?$/, // …read/write their OWN explanation (self-scoped)
  /^\/tactical-meetings\/\d+\/tasks$/, // …read their OWN tasks (GET; adding / marking done is admin-only)
  /^\/goal-targets$/, // …read the monthly targets (GET; PUT is /goal-targets/:month, admin-only)
  /^\/me\/target-alerts$/, // …their own below-target alerts for recent meetings
  /^\/funnels$/, // …read the funnel LABELS (every screen's funnel column/dropdown
                 //    resolves through them). GET only — the POST handler still
                 //    checks admin, and DELETE is /funnels/:value which this
                 //    exact-match pattern does not cover.
]
// Cached role/pages lookup so the allowlist can recognise a manager without a
// DB hit on every request.
const _userAccessCache = new Map() // id -> { at, role, pages }
async function userAccess(id) {
  const c = _userAccessCache.get(id)
  if (c && Date.now() - c.at < 30000) return c
  const { rows } = await query(`SELECT role, pages FROM users WHERE id = $1`, [id])
  let pages = {}
  try { const p = JSON.parse(rows[0]?.pages || 'null'); if (p && typeof p === 'object') pages = p } catch { pages = {} }
  const rec = { at: Date.now(), role: rows[0]?.role || '', pages }
  _userAccessCache.set(id, rec)
  return rec
}
// "Rahul Bhatnagar" role (org role 'rb_viewer', the user's call, 2026-11-19): signs in
// to the RB Module ONLY — its own account, the funnel names and the RB Module data.
// Nothing else (no leads, chat, attendance, notifications), whatever the staff list allows.
const RB_VIEWER_ALLOW = [/^\/me$/, /^\/me\/profile$/, /^\/me\/password$/, /^\/me\/photo$/, /^\/funnels$/, /^\/rb-vsl$/]
adminRouter.use((req, res, next) => {
  if (req.orgRole === 'rb_viewer' && req.role === 'staff') {
    return RB_VIEWER_ALLOW.some((rx) => rx.test(req.path)) && (req.method === 'GET' || /^\/me(\/|$)/.test(req.path))
      ? next() : res.status(403).json({ error: 'forbidden' })
  }
  // Managers were elevated to req.role='admin' above, so only true staff
  // (setters / coaches) hit this allowlist.
  if (req.role !== 'staff') return next()
  if (STAFF_ALLOW.some((rx) => rx.test(req.path))) return next()
  return res.status(403).json({ error: 'forbidden' })
})

adminRouter.use('/audit-logs', auditRouter)
adminRouter.use('/queries', queriesRouter)
adminRouter.use('/chat', chatRouter)   // team chat — every signed-in person (routes/chat.js)
adminRouter.use('/push', pushRouter)   // desktop / phone notifications (routes/push.js, lib/push.js)
adminRouter.use('/pay-support', paySupportRouter)   // Sales → Pay Support ⇄ coach's Send for verification (routes/paysupport.js)
adminRouter.use('/meet', meetRouter)   // Google Meet links + consult recordings → S3 (routes/meet.js)
adminRouter.use('/paid-leads', paidLeadsRouter)   // Sales → Paid Leads: L1 / L2 paid sheets (routes/paid-leads.js, lib/paid-sheets.js)
adminRouter.use('/organic', organicRouter)   // Sales → Organic: the ORGANIC dashboard's Google Sheet data (routes/organic.js)
adminRouter.use('/inactive-leads', inactiveLeadsRouter)   // Marketing → Retargeting: uploaded INACTIVE leads, kept out of every lead count (routes/inactive-leads.js)
adminRouter.use('/wa-retarget', waRetargetRouter)   // Marketing → WhatsApp Retargeting: flow boards + DoubleTick (routes/wa-retarget.js)
adminRouter.use('/call-audit', callAuditRouter)   // Sales → Audit: setter call recordings + coach 1:1 videos (routes/call-audit.js)
adminRouter.use('/checkins', checkinsRouter)
// Developer → Cron Jobs: the background jobs this server runs and how their runs
// went since it started (lib/cron-registry.js). Read-only, nothing from the DB;
// the same grant as the Developer page (super admin, or Audit Logs ticked).
adminRouter.get('/cron-jobs', (req, res) => {
  if (!canViewAudit(req)) return res.status(403).json({ error: 'forbidden' })
  res.json(cronJobsReport())
})
// One job's run log, newest first (no lead lists), and one run with its leads.
adminRouter.get('/cron-jobs/:id/runs', (req, res) => {
  if (!canViewAudit(req)) return res.status(403).json({ error: 'forbidden' })
  const r = cronJobRuns(req.params.id, { limit: Math.min(2000, Number(req.query.limit) || 100), changed: req.query.changed === '1' })
  return r ? res.json(r) : res.status(404).json({ error: 'no such job' })
})
adminRouter.get('/cron-jobs/:id/runs/:n', (req, res) => {
  if (!canViewAudit(req)) return res.status(403).json({ error: 'forbidden' })
  const r = cronJobRun(req.params.id, req.params.n)
  return r ? res.json(r) : res.status(404).json({ error: 'run not kept' })
})

// Who am I — drives the shell's nav + auth check.
adminRouter.get(
  '/me',
  ah(async (req, res) => {
    if (req.role === 'admin' && !req.isManager) return res.json({ role: 'admin' })
    const { rows } = await query(`SELECT id, name, phone, role, seniority, email, department, pages, photo, photo_square FROM users WHERE id = $1`, [req.userId])
    let pages = {}
    try { const p = JSON.parse(rows[0]?.pages || 'null'); if (p && typeof p === 'object') pages = p } catch { pages = {} }
    res.json({
      role: 'staff',
      id: rows[0]?.id || req.userId,
      name: rows[0]?.name || '',
      phone: rows[0]?.phone || '',
      email: rows[0]?.email || '',
      orgRole: rows[0]?.role || '',
      seniority: rows[0]?.seniority || '',
      department: rows[0]?.department || '',
      photo: rows[0]?.photo || null,
      photoSquare: rows[0]?.photo_square || null,
      pages,
    })
  }),
)

// A signed-in user updates THEIR OWN name + phone (self-service profile page).
// A signed-in user replaces their OWN profile photo. Sent as two requests (each
// stays under the 100 KB body limit): kind 'portrait' = the 4:5 crop shown on the
// leaderboard / carousel; kind 'square' = the 1:1 crop for round icons. Each
// overwrites the stored one, so the old pictures are gone automatically.
adminRouter.post('/me/photo', ah(async (req, res) => {
  if (!req.userId) return res.status(403).json({ error: 'not allowed' })
  const kind = req.body?.kind === 'square' ? 'square' : 'portrait'
  let photo
  try { photo = photoOf(req.body) } catch (e) { return res.status(e.status || 400).json({ error: e.message }) }
  if (photo === undefined) return res.status(400).json({ error: 'photo is required' })
  await saveUserPhoto(req.userId, kind, photo)
  res.json({ ok: true, kind })
}))

adminRouter.post('/me/profile', ah(async (req, res) => {
  if (!req.userId) return res.status(403).json({ error: 'not allowed' })
  let name = String(req.body?.name || '').trim().slice(0, 120)
  const phone = String(req.body?.phone || '').trim().slice(0, 40)
  // The Rahul Bhatnagar login (rb_viewer) may change email / phone but never the
  // name (the user's call, 2026-11-19) — whatever is sent, the stored name stays.
  if (req.orgRole === 'rb_viewer') {
    const { rows: [cur] } = await query(`SELECT name FROM users WHERE id = $1`, [req.userId])
    name = cur?.name || name
  }
  if (!name) return res.status(400).json({ error: 'name is required' })
  // Email is optional on the form, but it is also the sign-in id — so a value
  // sent must be a real address no one else uses, and a blank one is ignored
  // (never wipes the address someone signs in with).
  let email = req.body?.email === undefined ? undefined : String(req.body.email || '').trim().toLowerCase().slice(0, 160)
  if (email === '') email = undefined
  if (email !== undefined) {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: 'enter a valid email address' })
    const { rows: taken } = await query(`SELECT 1 FROM users WHERE lower(email) = $1 AND id <> $2 LIMIT 1`, [email, req.userId])
    if (taken.length) return res.status(409).json({ error: 'that email is already used by another account' })
  }
  const { rows: [u] } = await query(
    `UPDATE users SET name = $2, phone = $3, email = COALESCE($4, email) WHERE id = $1 RETURNING email`,
    [req.userId, name, phone || null, email ?? null])
  _userAccessCache.delete(req.userId)
  res.json({ ok: true, name, phone, email: u?.email || null })
}))

// A signed-in user changes THEIR OWN password (verify current → set new).
adminRouter.post('/me/password', ah(async (req, res) => {
  if (!req.userId) return res.status(403).json({ error: 'not allowed' })
  const current = String(req.body?.current || '')
  const next = String(req.body?.next || '')
  if (next.length < 4) return res.status(400).json({ error: 'new password must be at least 4 characters' })
  const { rows } = await query(`SELECT pass_salt, pass_hash FROM users WHERE id = $1`, [req.userId])
  const u = rows[0]
  if (!u) return res.status(404).json({ error: 'not found' })
  const curHash = crypto.scryptSync(current, u.pass_salt, 64).toString('hex')
  if (curHash !== u.pass_hash) return res.status(400).json({ error: 'current password is incorrect' })
  const { salt, hash } = hashPassword(next)
  await query(`UPDATE users SET pass_salt = $2, pass_hash = $3 WHERE id = $1`, [req.userId, salt, hash])
  res.json({ ok: true })
}))

// ---- Sales → Setter (the admin's own page) → demographic cards ----
// (The user's call, 2026-11-15.) The setters picked on that page (ids=1,2,…):
// their assigned leads, each with its LATEST saved answer per call-form field —
// the same "latest non-empty value" rule as Customer Metrics. The server sends
// raw values + counts only; the page buckets them into bands. Admin-only (not in
// STAFF_ALLOW), read-only.
const SD_FIELDS = { age: 'age', gender: 'gender', sugar: 'sugar_level', profession: 'professional', location: 'location', hba1c: 'hba1c' }
const sdIds = (q) => [...new Set(String(q || '').split(',').map(Number).filter((n) => Number.isInteger(n) && n > 0))].slice(0, 300)
const sdLatestSql = Object.entries(SD_FIELDS).map(([k, col]) =>
  `(array_agg(NULLIF(TRIM(cn.${col}::text), '') ORDER BY cn.created_at DESC)
      FILTER (WHERE NULLIF(TRIM(cn.${col}::text), '') IS NOT NULL))[1] AS ${k}`).join(',\n           ')
// Audience insights toggle (2026-11-15): only the leads in one card's bucket —
// the SAME rules as the Not Booked / Booked / Show Up / Not Show Up cards.
const SD_STATUS = { notbooked: 'not_eligible', booked: 'eligible', showed: 'showed', no_show: 'no_show' }
// Sales → Health Coach uses the same cards (kind=hc): the coaches' handovers
// (hc_user_id, with an appointment now or before), split by the coach tabs'
// own rules, dated by the appointment day.
const SD_HC_STATUS = { converted: 'completed', not_converted: 'not_converted', follow_up: 'follow_up' }
const sdHcSql = (s) => s.replace(/\bl\./g, 'leads.')
// Sales Board Audience insights (board=1, the user's call 2026-11-20): each toggle
// counts the SAME people as the Board for those dates — booked by booking day,
// show-up under its booking, converted by payment date (funnelStageSql), not
// converted by consultation date — and every such lead counts, setter or not (the
// Board's 76 converted include leads with no setter now). All / Not Booked stay
// by registration, like the Board's lead counts.
async function sdBoardRows(status = '', from = '', to = '', basis = 'activity', q = {}) {
  const ymd = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? String(v) : '')
  const f = ymd(from); const t = ymd(to)
  const params = []
  const b = (v) => { params.push(v); return `$${params.length}` }
  const fB = f ? b(f) : null; const tB = t ? b(t) : null
  const inRange = (e) => [fB ? `${e} >= ${fB}::date` : '', tB ? `${e} <= ${tB}::date` : ''].filter(Boolean).join(' AND ') || `${e} IS NOT NULL`
  const st = funnelStageSql({ p: 'leads.', basis: basis === 'appt' ? 'appt' : 'activity', inRange })
  const reg = inRange(`(leads.registered_at AT TIME ZONE 'Asia/Kolkata')::date`)
  const WHERE = {
    '': reg,
    notbooked: `(${CALLER_PAGE_WHERE.not_eligible}) AND ${reg}`,
    booked: st.appt,
    showed: st.consult,
    // Not Show Up = a coach's no-show mark (apptLabelSql), under the booking that led to it.
    no_show: `${bookedSql('leads.')} AND ${apptLabelSql('leads.')} = 'no_show' AND ${inRange(latestBookDaySql('leads.'))}`,
    converted: st.conv,
    not_converted: `${sdHcSql(HC_TABS.not_converted)} AND ${inRange(consultDaySql('leads.'))}`,
  }
  const conds = [WHERE[status] ?? WHERE['']]
  // The Board's own funnel / Level / Paid-Free picks, so the cards describe the same people.
  // Sent as bfunnel / blevel / bpay — `funnel` is always 'all' on this route's requests.
  const tier = tierSql(q.bfunnel || 'all')
  if (tier) conds.push(tier)
  applyMegaLevel({ query: { level: q.blevel } }, 'leads', conds)
  const PAY = { paidLeads: LEAD_PAID_LEADS, freeLeads: LEAD_FREE_LEADS, paySuccess: LEAD_PAY_SUCCESS, payFailed: LEAD_PAY_FAILED, orderCreated: LEAD_ORDER_CREATED }
  if (PAY[String(q.bpay || '')]) conds.push(PAY[String(q.bpay)])
  const where = conds.map((c) => `(${c})`).join(' AND ')
  const { rows } = await query(`
    WITH scope AS (
      SELECT leads.phone, leads.name, leads.registered_at,
             COALESCE(leads.assigned_user_id, ${latestBookerSql('leads.')}) AS owner_id
        FROM leads
       WHERE COALESCE(leads.batch_code,'') <> 'TEST' AND COALESCE(leads.source,'') <> 'test' AND ${where}
    ), latest AS (
      SELECT cn.lead_phone AS phone,
           ${sdLatestSql}
        FROM call_notes cn
        JOIN scope s ON s.phone = cn.lead_phone
       GROUP BY cn.lead_phone
    )
    SELECT s.phone, s.name, s.registered_at, u.name AS setter_name,
           ${Object.keys(SD_FIELDS).map((k) => `la.${k}`).join(', ')}
      FROM scope s
      LEFT JOIN latest la ON la.phone = s.phone
      LEFT JOIN users u ON u.id = s.owner_id`, params)
  return rows
}
async function sdLeadRows(ids, status = '', from = '', to = '', kind = 'setter', board = false, basis = 'activity', boardQuery = {}) {
  if (board) return sdBoardRows(status, from, to, basis, boardQuery)
  const hc = kind === 'hc'
  // Converted / Not Converted use the coach tabs' rules for setters too (Sales Board).
  const bucket = (hc || status === 'converted' || status === 'not_converted')
    ? (SD_HC_STATUS[status] ? sdHcSql(HC_TABS[SD_HC_STATUS[status]]) : '')
    : (SD_STATUS[status] ? CALLER_PAGE_WHERE[SD_STATUS[status]] : '')
  // The dashboard's date filter (IST, both ends inclusive): registered date for
  // setters, appointment day for coaches.
  const ymd = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? String(v) : '')
  const params = [ids]
  const dateConds = []
  const DAY = hc
    ? `COALESCE((leads.appt_at AT TIME ZONE 'Asia/Kolkata')::date, leads.slot_date)`
    : `(leads.registered_at AT TIME ZONE 'Asia/Kolkata')::date`
  if (ymd(from)) { params.push(ymd(from)); dateConds.push(`${DAY} >= $` + params.length + '::date') }
  if (ymd(to)) { params.push(ymd(to)); dateConds.push(`${DAY} <= $` + params.length + '::date') }
  // Booked / Show Up / Not Show Up: a lead a repeat moved away stays with the
  // setter who booked it (bookScopeSql), like the setter's own cards.
  const ownSetter = !hc && ['booked', 'showed', 'no_show'].includes(status)
    ? bookScopeSql(await repeatSql(query), 'leads.', '= ANY($1::int[])')
    : 'leads.assigned_user_id = ANY($1::int[])'
  const { rows } = await query(`
    WITH scope AS (
      SELECT leads.phone, leads.name, leads.registered_at, ${hc ? 'leads.hc_user_id' : 'leads.assigned_user_id'} AS owner_id
        FROM leads
       WHERE ${hc ? `leads.hc_user_id = ANY($1::int[]) AND ${sdHcSql(HC_HAS_OR_HAD_APPT)}` : ownSetter} ${bucket ? `AND (${bucket})` : ''} ${dateConds.map((c) => `AND ${c}`).join(' ')}
    ), latest AS (
      SELECT cn.lead_phone AS phone,
           ${sdLatestSql}
        FROM call_notes cn
        JOIN scope s ON s.phone = cn.lead_phone
       GROUP BY cn.lead_phone
    )
    SELECT s.phone, s.name, s.registered_at, u.name AS setter_name,
           ${Object.keys(SD_FIELDS).map((k) => `la.${k}`).join(', ')}
      FROM scope s
      LEFT JOIN latest la ON la.phone = s.phone
      LEFT JOIN users u ON u.id = s.owner_id`, params)
  return rows
}
adminRouter.get('/sales/setter-demographics', ah(async (req, res) => {
  if (req.role !== 'admin') return res.status(403).json({ error: 'forbidden' })
  const ids = sdIds(req.query.ids)
  const board = req.query.board === '1'
  if (!ids.length && !board) return res.json({ total: 0, fields: {} })
  const rows = await sdLeadRows(ids, String(req.query.status || ''), req.query.from, req.query.to, String(req.query.kind || ''), board, String(req.query.basis || ''), req.query)
  const fields = {}
  for (const k of Object.keys(SD_FIELDS)) {
    const m = new Map()
    for (const r of rows) if (r[k] != null) m.set(r[k], (m.get(r[k]) || 0) + 1)
    fields[k] = [...m.entries()].sort((a, b) => b[1] - a[1])   // [[raw, n], …]
  }
  res.json({ total: rows.length, fields })
}))
// The leads behind one band: field + the raw values that make it up (JSON
// array), or missing=1 for "Not answered". Newest registrations first.
adminRouter.get('/sales/setter-demographics/leads', ah(async (req, res) => {
  if (req.role !== 'admin') return res.status(403).json({ error: 'forbidden' })
  const ids = sdIds(req.query.ids)
  const field = String(req.query.field || '')
  if (!SD_FIELDS[field]) return res.status(400).json({ error: 'invalid field' })
  let values = []
  try { values = JSON.parse(String(req.query.values || '[]')) } catch { values = [] }
  const want = new Set((Array.isArray(values) ? values : []).map(String))
  const missing = req.query.missing === '1'
  const limit = Math.min(500, Math.max(1, Number(req.query.limit) || 200))
  const offset = Math.max(0, Number(req.query.offset) || 0)
  const board = req.query.board === '1'
  const all = (ids.length || board) ? await sdLeadRows(ids, String(req.query.status || ''), req.query.from, req.query.to, String(req.query.kind || ''), board, String(req.query.basis || ''), req.query) : []
  const hit = all
    .filter((r) => (missing ? r[field] == null : r[field] != null && want.has(r[field])))
    .sort((a, b) => (b.registered_at ? new Date(b.registered_at).getTime() : 0) - (a.registered_at ? new Date(a.registered_at).getTime() : 0))
  res.json({
    total: hit.length,
    rows: hit.slice(offset, offset + limit).map((r) => ({
      phone: r.phone, name: r.name, registered_at: r.registered_at, setter_name: r.setter_name, value: r[field],
    })),
  })
}))

// ---- Customer Metrics (real demographic breakdown) ----
// Real data: the setter captures demographics on call_notes (age / gender /
// sugar_level / professional / location); the health coach fills hc_data
// (showup / status). We take the LATEST non-null demographic per lead, join to
// the lead's outcome, bucket + normalise the messy free-text into clean bands,
// and compute the chosen metric per bucket. Admin-only (not in STAFF_ALLOW).
const CM_COL = { age: 'age', gender: 'gender', sugar_level: 'sugar_level', profession: 'professional', location: 'location' }
const CM_ORDER = {
  age: ['<18', '15-25', '25-35', '35-45', '45-55', '55+'],
  gender: ['MALE', 'FEMALE', 'OTHERS'],
  sugar_level: ['<160', '160-200', '200-250', '250-300', '300 ABOVE', 'NO SUGAR'],
  profession: ['PRIVATE', 'GOVT', 'DAILY WAGES', 'RETIRED', 'HOUSEWIFE', 'BUSINESS', 'OTHERS'],
  // location has no fixed order — top cities are ranked by size, rest → OTHERS.
}
function cmNormalize(x, raw) {
  const s = String(raw || '').trim()
  if (!s) return null
  const low = s.toLowerCase()
  if (x === 'gender') {
    if (low.startsWith('m')) return 'MALE'
    if (low.startsWith('f')) return 'FEMALE'
    return 'OTHERS'
  }
  if (x === 'age') {
    const n = Number(s.replace(/[^\d]/g, ''))
    // A bare number → drop into a band; a pre-bucketed string passes through.
    if (/^\d+$/.test(s)) {
      if (n < 18) return '<18'
      if (n < 25) return '15-25'
      if (n < 35) return '25-35'
      if (n < 45) return '35-45'
      if (n < 55) return '45-55'
      return '55+'
    }
    const known = CM_ORDER.age.find((b) => b.toLowerCase() === low)
    return known || null
  }
  if (x === 'sugar_level') {
    if (low.includes('no sugar')) return 'NO SUGAR'
    if (low.startsWith('<') || low.includes('160') && low.startsWith('<')) return '<160'
    if (low.includes('300')) return '300 ABOVE'
    if (low.includes('250-300')) return '250-300'
    if (low.includes('200-250')) return '200-250'
    if (low.includes('160-200')) return '160-200'
    if (low.includes('<160')) return '<160'
    return null // junk like "For Parents" / "Just for knowledge"
  }
  if (x === 'profession') {
    if (low.includes('private')) return 'PRIVATE'
    if (low.includes('govern') || low.includes('govt') || low.includes('civil')) return 'GOVT'
    if (low.includes('daily') || low.includes('wage') || low.includes('waiger')) return 'DAILY WAGES'
    if (low.includes('retire')) return 'RETIRED'
    if (low.includes('housewife') || low.includes('home maker') || low.includes('homemaker')) return 'HOUSEWIFE'
    if (low.includes('business')) return 'BUSINESS'
    return 'OTHERS'
  }
  // location — keep the city name (Title Case), OTHERS handled after ranking.
  return s.replace(/\b\w/g, (c) => c.toUpperCase())
}
adminRouter.get(
  '/customer-metrics',
  ah(async (req, res) => {
    const x = String(req.query.x || 'age')
    const y = String(req.query.y || 'leads_count')
    const col = CM_COL[x]
    if (!col) return res.status(400).json({ error: 'invalid x axis' })

    // Timeline from the dashboard filter bar — scope to leads registered in the
    // selected Kolkata (IST) day range; no range = all-time (unchanged).
    const from = _ymd(req.query.from)
    const to = _ymd(req.query.to)
    const params = []
    let dateCond = ''
    if (from && to) {
      params.push(from, to)
      dateCond = `WHERE (l.registered_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN $1::date AND $2::date`
    }
    const { rows } = await query(`
      WITH demo AS (
        SELECT DISTINCT ON (cn.lead_phone)
               cn.lead_phone AS phone,
               NULLIF(TRIM(cn.${col}::text), '') AS raw
          FROM call_notes cn
         WHERE NULLIF(TRIM(cn.${col}::text), '') IS NOT NULL
         ORDER BY cn.lead_phone, cn.created_at DESC
      )
      SELECT d.raw,
             COUNT(*)::int                                                          AS leads,
             COUNT(*) FILTER (WHERE ${bookedSql('l.')})::int                         AS appts,
             COUNT(*) FILTER (WHERE ${showedFromBookingSql('l.')})::int              AS showups,
             COUNT(*) FILTER (WHERE l.converted OR ((l.hc_data->>'status') = 'paid' AND COALESCE(l.hc_data->>'conv_pending', '') <> 'true'))::int AS conv
        FROM demo d
        JOIN leads l ON l.phone = d.phone
       ${dateCond}
       GROUP BY d.raw
    `, params)

    // Fold raw values into clean buckets.
    const agg = new Map()
    let total = 0
    for (const r of rows) {
      const b = cmNormalize(x, r.raw)
      if (!b) continue
      const a = agg.get(b) || { leads: 0, appts: 0, showups: 0, conv: 0 }
      a.leads += r.leads; a.appts += r.appts; a.showups += r.showups; a.conv += r.conv
      agg.set(b, a)
      total += r.leads
    }

    let entries = [...agg.entries()]
    const order = CM_ORDER[x]
    if (order) {
      entries.sort((a, b) => order.indexOf(a[0]) - order.indexOf(b[0]))
    } else {
      // location: rank by lead count, keep top 7, fold the rest into OTHERS.
      entries.sort((a, b) => b[1].leads - a[1].leads)
      if (entries.length > 8) {
        const keep = entries.slice(0, 7)
        const rest = entries.slice(7).reduce((acc, [, v]) => {
          acc.leads += v.leads; acc.appts += v.appts; acc.showups += v.showups; acc.conv += v.conv; return acc
        }, { leads: 0, appts: 0, showups: 0, conv: 0 })
        entries = [...keep, ['OTHERS', rest]]
      }
    }

    const isPct = y === 'leads_showup' || y === 'leads_percentage'
    const valOf = (a) => {
      if (y === 'conversion_count') return a.conv
      if (y === 'leads_showup') return a.appts ? Math.round((a.showups / a.appts) * 100) : 0
      if (y === 'leads_percentage') return total ? Math.round((a.leads / total) * 100) : 0
      return a.leads // leads_count / metrics
    }
    const data = entries.map(([cat, a]) => ({ cat, v: valOf(a) }))
    const maxData = Math.max(1, ...data.map((d) => d.v))
    const maxY = isPct ? 100 : Math.max(40, Math.ceil(maxData / 40) * 40)
    const step = isPct ? 20 : Math.max(10, Math.round(maxY / 10 / 10) * 10 || 10)
    res.json({ data, maxY, step, unit: isPct ? '%' : '', total, x, y })
  }),
)

// ---- Telecaller realtime session (SSE) ----
const CALL_ACTIVE = `status NOT IN ('completed','failed','hangup','customer_missed','agent_missed')`

// Mint a single-use ticket so the browser can open the SSE stream without putting
// the staff token in the URL (EventSource can't send an Authorization header).
adminRouter.post(
  '/caller/rt-ticket',
  ah(async (req, res) => {
    if (req.role !== 'staff') return res.status(403).json({ error: 'callers only' })
    res.json(issueTicket(req.userId))
  }),
)

// Authoritative session snapshot — used on mount and on every SSE (re)connect to
// re-assert pause state + resume any in-flight call/form-window.
adminRouter.get(
  '/caller/state',
  ah(async (req, res) => {
    if (req.role !== 'staff') return res.status(403).json({ error: 'callers only' })
    const { rows } = await query(`SELECT is_active, auto_pause_reason FROM users WHERE id = $1`, [req.userId])
    const { rows: active } = await query(
      `SELECT id, lead_phone, status, form_deadline_ms, customer_answered_at
         FROM calls WHERE caller_id = $1 AND ${CALL_ACTIVE}
        ORDER BY created_at DESC LIMIT 1`,
      [req.userId],
    )
    res.json({
      paused: rows[0]?.is_active === false,
      autoPauseReason: rows[0]?.auto_pause_reason || null,
      activeCall: active[0] || null,
      serverNow: Date.now(),
    })
  }),
)

// Caller self-pause (idle / break-overrun watchdog). Fire-once via is_active guard.
adminRouter.post(
  '/caller/self-pause',
  ah(async (req, res) => {
    if (req.role !== 'staff') return res.status(403).json({ error: 'callers only' })
    const reason = String(req.body?.reason || 'idle').slice(0, 60)
    const { rowCount } = await query(
      `UPDATE users SET is_active = false, auto_paused_at = now(), auto_pause_reason = $2
         WHERE id = $1 AND is_active = true`,
      [req.userId, reason],
    )
    if (rowCount === 1) {
      publish(req.userId, 'caller.paused', { reason })
      publishAdmin('caller.paused', { userId: req.userId, reason })
    }
    res.json({ ok: true, paused: true })
  }),
)

// Fetch a Meta ad's creative video source via the Marketing API, so the admin
// can preview the exact ad a lead came from. Requires META_ACCESS_TOKEN (a
// token with ads_read) in the environment.
const _adVideoCache = new Map() // adId -> { at, data }
const _campNameCache = new Map()  // normalised campaign name -> { at, campId }
let _adAcctsCache = null          // { at, ids } — every ad account the token can see
const AD_VIDEO_TTL = 30 * 60 * 1000 // 30 min
const _adNameCache = new Map() // adId -> { at, name }  (name may be '' if unresolved)
const AD_NAME_TTL = 6 * 60 * 60 * 1000 // 6 h — ad names rarely change

adminRouter.get(
  '/meta-ad-video',
  ah(async (req, res) => {
    let adId = String(req.query.adId || '').replace(/\D/g, '')
    // Alternative lookup: a CAMPAIGN NAME (what utm_campaign / source_detail
    // holds for leads that don't carry a numeric ad id). Resolved to the
    // campaign's first ACTIVE ad, then played like any other ad.
    const campaign = String(req.query.campaign || '').trim()
    if (!adId && !campaign) return res.status(400).json({ error: 'adId or campaign required' })

    const cacheKey = adId || `camp:${campaign}`
    const cached = _adVideoCache.get(cacheKey)
    if (cached && Date.now() - cached.at < AD_VIDEO_TTL) return res.json({ ...cached.data, cached: true })
    // CAPI system token first for plain ad reads (higher server rate limits);
    // the USER token for anything needing ads_read (the system user is scoped
    // to Conversions API only and cannot list campaigns/ads).
    const capiTok = process.env.META_SYSTEM_ACCESS_TOKEN || process.env.META_ACCESS_TOKEN
    const adsTok = process.env.META_ACCESS_TOKEN || process.env.META_SYSTEM_ACCESS_TOKEN
    if (!capiTok) return res.status(503).json({ error: 'META_ACCESS_TOKEN is not set on the server.' })

    const V = 'v19.0'
    const graphWith = (token) => async (path, fields, params) => {
      const u = new URL(`https://graph.facebook.com/${V}/${path}`)
      if (fields) u.searchParams.set('fields', fields)
      Object.entries(params || {}).forEach(([k, v]) => u.searchParams.set(k, v))
      u.searchParams.set('access_token', token)
      const r = await fetch(u)
      const j = await r.json()
      if (j.error) {
        const err = new Error(j.error.message || 'Meta API error')
        err.metaCode = j.error.code
        err.transient = Boolean(j.error.is_transient)
        throw err
      }
      return j
    }

    try {
      let graph = graphWith(capiTok)
      let campId = null
      let resolvedAdId = null
      if (!adId) {
        const g = graphWith(adsTok)
        const norm = (x) => String(x || '').trim().toLowerCase()
        // source_detail may be a chain ("campaign › adset › ad") — try each part
        const cands = [...new Set([campaign, ...String(campaign).split('›')]
          .map((x) => x.trim()).filter(Boolean))]
        // 0) resolved before? (24h memo)
        const memo = _campNameCache.get(norm(campaign))
        if (memo && Date.now() - memo.at < 24 * 3600 * 1000) campId = memo.campId
        // 1) the configured accounts' campaign list — exact then partial,
        //    case-insensitive both ways
        if (!campId) {
          let list = _metaCampaignsCache?.campaigns || null
          if (!list) {
            list = []
            const accts = (process.env.META_CAMPAIGN_AD_ACCOUNTS || process.env.META_AD_ACCOUNT_ID || '')
              .split(',').map((x) => x.trim()).filter(Boolean)
              .map((a) => (a.startsWith('act_') ? a : `act_${a}`))
            for (const acct of accts) {
              const j = await g(`${acct}/campaigns`, 'id,name', { limit: '500' }).catch(() => null)
              list.push(...(j?.data || []))
            }
          }
          for (const cand of cands) {
            const n = norm(cand)
            const hit = list.find((c) => norm(c.name) === n)
              || list.find((c) => norm(c.name).includes(n) || n.includes(norm(c.name)))
            if (hit) { campId = hit.id; break }
          }
        }
        // 2) sweep EVERY ad account the token can see (leads may come from any
        //    of them) — one filtered query per account, hard-capped, memoised
        if (!campId) {
          if (!_adAcctsCache || Date.now() - _adAcctsCache.at > 15 * 60 * 1000) {
            const ids = []
            let next = `https://graph.facebook.com/${V}/me/adaccounts?fields=id&limit=100&access_token=${adsTok}`
            let gd = 0
            while (next && gd++ < 5) {
              const r = await fetch(next)
              const j = await r.json()
              if (j.error) break
              ids.push(...(j.data || []).map((a) => a.id))
              next = j.paging?.next || null
            }
            _adAcctsCache = { at: Date.now(), ids }
          }
          let calls = 0
          outer:
          for (const cand of cands) {
            for (const acct of _adAcctsCache.ids) {
              if (calls++ >= 60) break outer // rate-limit guard
              const j = await g(`${acct}/campaigns`, 'id,name', {
                limit: '5',
                filtering: JSON.stringify([{ field: 'name', operator: 'CONTAIN', value: cand }]),
              }).catch(() => null)
              const hit = j?.data?.[0]
              if (hit) { campId = hit.id; break outer }
            }
          }
        }
        // 3) still nothing as a CAMPAIGN name — the label may be an AD name.
        //    199-TFS / 121 leads store an ad-LEVEL label in utm_content
        //    (e.g. "MZR_V3"), not a campaign. Search ads by name across the
        //    configured accounts + every swept account, exact then partial.
        if (!campId) {
          const acctIds = [...new Set([
            ...(process.env.META_CAMPAIGN_AD_ACCOUNTS || process.env.META_AD_ACCOUNT_ID || '')
              .split(',').map((x) => x.trim()).filter(Boolean)
              .map((a) => (a.startsWith('act_') ? a : `act_${a}`)),
            ...((_adAcctsCache && _adAcctsCache.ids) || []),
          ])]
          let calls = 0
          outerAd:
          for (const cand of cands) {
            for (const acct of acctIds) {
              if (calls++ >= 80) break outerAd // rate-limit guard
              const j = await g(`${acct}/ads`, 'id,name', {
                limit: '3',
                filtering: JSON.stringify([{ field: 'name', operator: 'CONTAIN', value: cand }]),
              }).catch(() => null)
              const hit = j?.data?.[0]
              if (hit) { resolvedAdId = hit.id; break outerAd }
            }
          }
        }
        if (!campId && !resolvedAdId) {
          return res.status(404).json({ error: `"${campaign}" was not found as a campaign or ad on any ad account this token can access.` })
        }
        if (campId) _campNameCache.set(norm(campaign), { at: Date.now(), campId })
        graph = g // stay on the ads-capable token for the creative fetches
      }
      // One ad's playable video. The video FILE belongs to the page, so when the
      // ads token can't read `source`, the page token is the reliable fallback.
      const pageTok = process.env.META_PAGE_ACCESS_TOKEN
      const tryVideo = async (id) => {
        // creative reads need ads_read → the USER token (the CAPI system
        // token is Conversions-API-only and 403s on ad objects)
        const ad = await graphWith(adsTok)(id, 'creative{video_id,object_story_spec,effective_object_story_id}').catch(() => null)
        const cr = ad?.creative || {}
        // a creative can carry TWO video ids (top-level is often a reel with
        // no fetchable source; the story-spec one is the raw upload) — try both
        const vids = [...new Set([cr.video_id, cr.object_story_spec?.video_data?.video_id].filter(Boolean))]
        if (!vids.length) return null
        let firstNoSrc = null
        for (const videoId of vids) {
          let vid = await graphWith(adsTok)(videoId, 'source,picture').catch(() => null)
          if (!vid?.source && capiTok !== adsTok) vid = await graphWith(capiTok)(videoId, 'source,picture').catch(() => null)
          if (!vid?.source && pageTok) vid = await graphWith(pageTok)(videoId, 'source,picture').catch(() => null)
          if (vid?.source) return { videoUrl: vid.source, thumb: vid.picture || null, adId: id }
          if (!firstNoSrc) firstNoSrc = { videoId, picture: vid?.picture || null }
        }
        // No raw source for our tokens (video owned by another page) — fall
        // back to Facebook's public embed player, which needs no token at all.
        // No autoplay param: browsers block unmuted autoplay, which left this
        // frozen on the first frame with no visible play button. Without it,
        // FB's own player shows its normal thumbnail + play button, and a click
        // reliably starts playback with sound.
        const pageId = cr.object_story_spec?.page_id
        const href = encodeURIComponent(`https://www.facebook.com/${pageId || 'facebook'}/videos/${firstNoSrc.videoId}/`)
        return { embedUrl: `https://www.facebook.com/plugins/video.php?href=${href}&show_text=false`,
          thumb: firstNoSrc.picture, adId: id }
      }
      let data = null
      const directId = adId || resolvedAdId
      if (directId) {
        data = await tryVideo(directId)
        if (!data) return res.status(404).json({ error: 'No playable video on this ad.' })
      } else {
        // campaign mode: walk its ads (ACTIVE first) until one yields a video
        const ads = await graph(`${campId}/ads`, 'id,effective_status', { limit: '50' })
        const list = (ads.data || [])
        list.sort((a, b) => (a.effective_status === 'ACTIVE' ? 0 : 1) - (b.effective_status === 'ACTIVE' ? 0 : 1))
        if (!list.length) return res.status(404).json({ error: 'This campaign has no ads.' })
        for (const cand of list.slice(0, 10)) {
          data = await tryVideo(cand.id)
          if (data) break
        }
        if (!data) return res.status(404).json({ error: 'No playable video found in this campaign.' })
      }
      _adVideoCache.set(data.adId, { at: Date.now(), data })
      if (cacheKey !== data.adId) _adVideoCache.set(cacheKey, { at: Date.now(), data }) // campaign-name lookups hit too
      res.json(data)
    } catch (e) {
      if (e.metaCode === 4 || e.metaCode === 17 || e.transient) {
        return res.status(429).json({ error: 'Meta API rate limit reached — try again in a minute.', transient: true })
      }
      res.status(502).json({ error: e.message, metaCode: e.metaCode })
    }
  }),
)

// Resolve Meta ad ids -> ad names (batched). The Leads "Source" column stores
// the numeric ad id (utm_content); this turns it into the human ad name.
// Cached long (names rarely change); unresolved ids are cached as '' so we
// don't keep hammering the rate-limited Graph API for the same dead ids.
adminRouter.get(
  '/meta-ad-names',
  ah(async (req, res) => {
    const ids = String(req.query.ids || '')
      .split(',').map((s) => s.replace(/\D/g, '')).filter(Boolean)
    const uniq = [...new Set(ids)]
    if (!uniq.length) return res.json({ names: {} })

    const out = {}
    const need = []
    for (const id of uniq) {
      const c = _adNameCache.get(id)
      if (c && Date.now() - c.at < AD_NAME_TTL) out[id] = c.name
      else need.push(id)
    }

    if (need.length) {
      const token = process.env.META_SYSTEM_ACCESS_TOKEN || process.env.META_ACCESS_TOKEN
      if (!token) return res.status(503).json({ error: 'META_ACCESS_TOKEN is not set on the server.' })
      try {
        // Batch read up to 50 ids per Graph call via ?ids=…&fields=name
        for (let i = 0; i < need.length; i += 50) {
          const chunk = need.slice(i, i + 50)
          const u = new URL('https://graph.facebook.com/v19.0/')
          u.searchParams.set('ids', chunk.join(','))
          u.searchParams.set('fields', 'name')
          u.searchParams.set('access_token', token)
          const r = await fetch(u)
          const j = await r.json()
          if (j.error) {
            const e = new Error(j.error.message); e.metaCode = j.error.code; e.transient = Boolean(j.error.is_transient); throw e
          }
          for (const id of chunk) {
            const name = j[id]?.name || ''
            _adNameCache.set(id, { at: Date.now(), name })
            out[id] = name
          }
        }
      } catch (e) {
        if (e.metaCode === 4 || e.metaCode === 17 || e.transient) {
          // Rate limited — return whatever we already had cached, flag it.
          return res.json({ names: out, rateLimited: true })
        }
        return res.status(502).json({ error: e.message, metaCode: e.metaCode, names: out })
      }
    }
    res.json({ names: out })
  }),
)

// List Meta lead-gen forms (across the configured page ids) so the admin can
// map each price offer to its forms. Cached to spare the app rate limit.
let _metaFormsCache = null // { at, forms }
adminRouter.get(
  '/meta-forms',
  ah(async (req, res) => {
    if (_metaFormsCache && Date.now() - _metaFormsCache.at < 10 * 60 * 1000) {
      return res.json({ forms: _metaFormsCache.forms, cached: true })
    }
    const sysToken = process.env.META_SYSTEM_ACCESS_TOKEN || process.env.META_ACCESS_TOKEN
    if (!sysToken) return res.status(503).json({ error: 'META token is not set on the server.' })
    const pageIds = (process.env.META_PAGE_IDS || process.env.META_PAGE_ID || '')
      .split(',').map((s) => s.trim()).filter(Boolean)
    if (!pageIds.length) return res.status(503).json({ error: 'META_PAGE_ID(S) not set on the server.' })

    const graph = async (path, params) => {
      const u = new URL(`https://graph.facebook.com/v19.0/${path}`)
      Object.entries(params).forEach(([k, v]) => u.searchParams.set(k, v))
      const r = await fetch(u)
      const j = await r.json()
      if (j.error) {
        const e = new Error(j.error.message || 'Meta API error')
        e.rate = j.error.code === 4 || j.error.is_transient
        throw e
      }
      return j
    }

    const forms = []
    try {
      for (const pid of pageIds) {
        // leadgen_forms requires a PAGE access token — resolve a fresh one per
        // page from the system token (the stored META_PAGE_ACCESS_TOKEN expires).
        const t = await graph(pid, { fields: 'access_token', access_token: sysToken })
        const pageToken = t.access_token
        if (!pageToken) throw new Error(`No page access token for page ${pid}`)
        const j = await graph(`${pid}/leadgen_forms`, { fields: 'id,name,status', limit: '200', access_token: pageToken })
        for (const f of (j.data || [])) forms.push({ id: f.id, name: f.name, status: f.status })
      }
      _metaFormsCache = { at: Date.now(), forms }
      res.json({ forms })
    } catch (e) {
      if (e.rate) return res.status(429).json({ error: 'Meta API rate limit reached — try again in a minute.', transient: true })
      res.status(502).json({ error: e.message })
    }
  }),
)

// Campaigns in the configured ad account — used by Settings "Running pages" to
// map each funnel to its campaign(s). Active ones sorted first.
let _metaCampaignsCache = null
adminRouter.get('/meta-campaigns', ah(async (req, res) => {
  // ?refresh=1 (the picker's refresh button) forces a fresh pull from Meta so
  // newly-created / newly-running campaigns show up immediately; otherwise serve
  // the 5-minute cache to keep normal opens fast.
  const force = req.query?.refresh === '1' || req.query?.refresh === 'true'
  if (!force && _metaCampaignsCache && Date.now() - _metaCampaignsCache.at < 5 * 60 * 1000) {
    return res.json({ campaigns: _metaCampaignsCache.campaigns, cached: true })
  }
  // Ads reads need a token WITH ads_read — that's the user token. The system
  // token is the Conversions-API user, which Meta scopes to server events only,
  // so it must be the FALLBACK here (the reverse of the CAPI endpoints).
  const token = process.env.META_ACCESS_TOKEN || process.env.META_SYSTEM_ACCESS_TOKEN
  // One or many ad accounts (comma-separated) — campaigns are merged across all,
  // so e.g. the current account AND the VSL account both feed the dropdown.
  const accts = (process.env.META_CAMPAIGN_AD_ACCOUNTS || process.env.META_AD_ACCOUNT_ID || '')
    .split(',').map((s) => s.trim()).filter(Boolean)
    .map((a) => (a.startsWith('act_') ? a : `act_${a}`))
  if (!token || !accts.length) return res.status(503).json({ error: 'META_ACCESS_TOKEN + META_AD_ACCOUNT_ID required on the server.' })
  try {
    const out = []
    const acctErrors = []
    // Fetch each account INDEPENDENTLY — one account erroring (e.g. a Meta
    // rate-limit or a lost permission) must NOT wipe the whole dropdown. We
    // keep every account that succeeds and only surface a soft warning.
    for (const acct of accts) {
      try {
        let next = (() => {
          const u = new URL(`https://graph.facebook.com/v19.0/${acct}/campaigns`)
          u.searchParams.set('fields', 'id,name,status,effective_status,objective')
          u.searchParams.set('limit', '500')
          u.searchParams.set('access_token', token)
          return u.toString()
        })()
        let guard = 0
        while (next && guard++ < 12) {
          const r = await fetch(next)
          const j = await r.json()
          if (j.error) throw new Error(j.error.message)
          out.push(...(j.data || []))
          next = j.paging?.next || null
        }
      } catch (e) {
        acctErrors.push(`${acct}: ${String(e.message || e)}`)
      }
    }
    // Only a hard error if EVERY account failed (nothing to show).
    if (!out.length && acctErrors.length) {
      return res.status(502).json({ error: acctErrors.join(' | ') })
    }
    const isActive = (c) => (c.effective_status || c.status) === 'ACTIVE'
    out.sort((a, b) => (isActive(a) ? 0 : 1) - (isActive(b) ? 0 : 1) || String(a.name).localeCompare(String(b.name)))
    const campaigns = out.map((c) => ({ id: c.id, name: c.name, status: c.effective_status || c.status, objective: c.objective }))
    _metaCampaignsCache = { at: Date.now(), campaigns }
    res.json({ campaigns, ...(acctErrors.length ? { warning: acctErrors.join(' | ') } : {}) })
  } catch (e) {
    res.status(502).json({ error: String(e.message || e) })
  }
}))

// Adsets under one campaign, and ads under one adset — feed the cascading
// Campaign → Adset → Ad dropdowns on the "New ad" form. Same ads_read token
// as /meta-campaigns; cached per parent id since the admin re-opens the same
// campaign/adset repeatedly while filling the form.
const _metaAdsetsCache = new Map() // campaignId -> { at, adsets }
const _metaAdsListCache = new Map() // adsetId -> { at, ads }
const META_LIST_TTL = 5 * 60 * 1000

adminRouter.get('/meta-adsets', ah(async (req, res) => {
  const campaignId = String(req.query.campaignId || '').trim()
  if (!campaignId) return res.status(400).json({ error: 'campaignId required' })
  const cached = _metaAdsetsCache.get(campaignId)
  if (cached && Date.now() - cached.at < META_LIST_TTL) return res.json({ adsets: cached.adsets, cached: true })
  const token = process.env.META_ACCESS_TOKEN || process.env.META_SYSTEM_ACCESS_TOKEN
  if (!token) return res.status(503).json({ error: 'META_ACCESS_TOKEN required on the server.' })
  try {
    const out = []
    let next = (() => {
      const u = new URL(`https://graph.facebook.com/v19.0/${campaignId}/adsets`)
      u.searchParams.set('fields', 'id,name,status,effective_status')
      u.searchParams.set('limit', '500')
      u.searchParams.set('access_token', token)
      return u.toString()
    })()
    let guard = 0
    while (next && guard++ < 12) {
      const r = await fetch(next)
      const j = await r.json()
      if (j.error) throw new Error(j.error.message)
      out.push(...(j.data || []))
      next = j.paging?.next || null
    }
    const adsets = out.map((a) => ({ id: a.id, name: a.name, status: a.effective_status || a.status }))
    _metaAdsetsCache.set(campaignId, { at: Date.now(), adsets })
    res.json({ adsets })
  } catch (e) {
    res.status(502).json({ error: String(e.message || e) })
  }
}))

adminRouter.get('/meta-ads-list', ah(async (req, res) => {
  const adsetId = String(req.query.adsetId || '').trim()
  if (!adsetId) return res.status(400).json({ error: 'adsetId required' })
  const cached = _metaAdsListCache.get(adsetId)
  if (cached && Date.now() - cached.at < META_LIST_TTL) return res.json({ ads: cached.ads, cached: true })
  const token = process.env.META_ACCESS_TOKEN || process.env.META_SYSTEM_ACCESS_TOKEN
  if (!token) return res.status(503).json({ error: 'META_ACCESS_TOKEN required on the server.' })
  try {
    const out = []
    let next = (() => {
      const u = new URL(`https://graph.facebook.com/v19.0/${adsetId}/ads`)
      u.searchParams.set('fields', 'id,name,status,effective_status')
      u.searchParams.set('limit', '500')
      u.searchParams.set('access_token', token)
      return u.toString()
    })()
    let guard = 0
    while (next && guard++ < 12) {
      const r = await fetch(next)
      const j = await r.json()
      if (j.error) throw new Error(j.error.message)
      out.push(...(j.data || []))
      next = j.paging?.next || null
    }
    const ads = out.map((a) => ({ id: a.id, name: a.name, status: a.effective_status || a.status }))
    _metaAdsListCache.set(adsetId, { at: Date.now(), ads })
    res.json({ ads })
  } catch (e) {
    res.status(502).json({ error: String(e.message || e) })
  }
}))

// Facebook Pages available to attach to a new ad — the pages already
// configured for this account (same env var /meta-forms uses), not a live
// /me/accounts sweep, since that needs pages_show_list the ads token may lack.
let _metaPagesCache = null
adminRouter.get('/meta-pages', ah(async (req, res) => {
  if (_metaPagesCache && Date.now() - _metaPagesCache.at < META_LIST_TTL) {
    return res.json({ pages: _metaPagesCache.pages, cached: true })
  }
  const pageIds = (process.env.META_PAGE_IDS || process.env.META_PAGE_ID || '')
    .split(',').map((s) => s.trim()).filter(Boolean)
  if (!pageIds.length) return res.status(503).json({ error: 'META_PAGE_ID(S) not set on the server.' })
  const token = process.env.META_SYSTEM_ACCESS_TOKEN || process.env.META_ACCESS_TOKEN
  if (!token) return res.status(503).json({ error: 'META_ACCESS_TOKEN required on the server.' })
  try {
    const u = new URL('https://graph.facebook.com/v19.0/')
    u.searchParams.set('ids', pageIds.join(','))
    u.searchParams.set('fields', 'name')
    u.searchParams.set('access_token', token)
    const r = await fetch(u)
    const j = await r.json()
    if (j.error) throw new Error(j.error.message)
    const pages = pageIds.map((id) => ({ id, name: j[id]?.name || id }))
    _metaPagesCache = { at: Date.now(), pages }
    res.json({ pages })
  } catch (e) {
    res.status(502).json({ error: String(e.message || e) })
  }
}))

// Meta access token (system or user) — used by the ad-performance endpoints.
const metaToken = () => process.env.META_ACCESS_TOKEN || process.env.META_SYSTEM_ACCESS_TOKEN || ''

// Dashboard: counts, funnel, watch-time breakdown.
adminRouter.get(
  '/stats',
  ah(async (req, res) => {
    const { rows } = await query(`
      SELECT
        COUNT(*)                                AS registered,
        COUNT(*) FILTER (WHERE hit_25)          AS w25,
        COUNT(*) FILTER (WHERE hit_8min)        AS w8,
        COUNT(*) FILTER (WHERE hit_15min)       AS w15,
        COUNT(*) FILTER (WHERE finished)        AS wfin,
        COUNT(*) FILTER (WHERE form2_submitted) AS form2,
        COUNT(*) FILTER (WHERE paid)            AS paid
      FROM leads
      ${(() => { const w = leadTierWhere(req); return w ? `WHERE ${w}` : '' })()}
    `)
    const r = rows[0]
    res.json({
      registered: Number(r.registered),
      watch: { p25: Number(r.w25), m8: Number(r.w8), m15: Number(r.w15), finished: Number(r.wfin) },
      form2: Number(r.form2),
      paid: Number(r.paid),
    })
  }),
)

// Marketing dashboard — real Meta ad insights (account-level) blended with our
// own DB numbers (leads / online orders / offline orders), scoped by funnel +
// date range. `from`/`to` are YYYY-MM-DD; omit both for all-time.
const _ymd = (s) => (/^\d{4}-\d{2}-\d{2}$/.test(String(s || '')) ? String(s) : null)

// Registered-at range — 'all' | 'today' | 'yesterday' | 'custom' — shared by the
// Leads table and the caller-pages viewer so the two can't drift apart.
// IST throughout: registered_at is timestamptz, and comparing it raw would bucket
// a late-evening lead into the next day. 'today'/'yesterday' resolve server-side,
// so a viewer's own clock or timezone can't shift the result.
// A custom bound may carry a HH:MM; a bare date widens to the whole day
// (00:00 → 23:59:59) so the same day at both ends returns that day, not nothing.
// `col` is an internal literal (never user input); the bounds are parameterised.
// `keys` lets a second, independent instance of this same filter run in the
// same request (the Setter workspace's Assigned-date filter, alongside this
// one reading Registered date) without the two colliding on req.query.range/
// from/to — every existing caller omits it and keeps reading those same
// fixed names, so this is unchanged for them.
function registeredRangeConds(req, col, params, keys = {}) {
  const { rangeKey = 'range', fromKey = 'from', toKey = 'to' } = keys
  const DAY = `(${col} AT TIME ZONE 'Asia/Kolkata')::date`
  const TS = `(${col} AT TIME ZONE 'Asia/Kolkata')`
  const NOW = `(now() AT TIME ZONE 'Asia/Kolkata')::date`
  const range = String(req.query?.[rangeKey] || 'all')
  if (range === 'today') return [`${DAY} = ${NOW}`]
  if (range === 'yesterday') return [`${DAY} = ${NOW} - 1`]
  if (range !== 'custom') return []
  const asTs = (v, endOfDay) => {
    const s = String(v || '').trim()
    if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}$/.test(s)) return `${s.replace('T', ' ')}:00`
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return `${s} ${endOfDay ? '23:59:59' : '00:00:00'}`
    return null
  }
  const conds = []
  const f = asTs(req.query?.[fromKey], false)
  const t = asTs(req.query?.[toKey], true)
  if (f) { params.push(f); conds.push(`${TS} >= $${params.length}::timestamp`) }
  if (t) { params.push(t); conds.push(`${TS} <= $${params.length}::timestamp`) }
  return conds
}
// A list's registered-date filter where a lead that CAME BACK (Repeat Lead Agent)
// in the window counts too — Assigned and Unassigned show a repeat lead on the day
// it returned. One set lookup per query (not a subquery per lead), so the filter
// stays cheap on the whole table. `rp` = repeatSql(…); p = leads prefix.
function regOrCameBackConds(req, rp, params, col = 'registered_at', p = 'leads.') {
  const reg = registeredRangeConds(req, col, params)
  if (!reg.length || !rp.ready) return reg
  const back = registeredRangeConds(req, 'cb.arrived_at', params)
  return [`((${reg.join(' AND ')}) OR ${p}phone IN (SELECT cb.phone FROM lead_repeats cb WHERE NOT cb.dry_run AND ${back.join(' AND ')}))`]
}
// ---- Shared lead-state predicates -------------------------------------------
// ONE definition each, used by BOTH the Leads page tiles and the Marketing
// dashboard cards, so the two pages can't drift apart as either is edited.
//
// NULL-SAFE and mutually exclusive, so the three buckets partition the table:
// success + failed + order === total, on every surface that uses them.
//
// `payment_status` is NULL for a lead that never started a checkout, and in SQL
// `false OR (NULL = 'success')` evaluates to NULL — not false. The old remainder
// predicate therefore dropped every such lead instead of counting it: 1795 of
// 2820 leads were invisible in "Order created", which showed 1.
//
// A lead that failed and THEN paid counts as SUCCESS, never failed — the same
// precedence the Status pill uses, so a card can't disagree with the row beneath
// it. Without that guard those leads answered to both buckets and the cards
// summed to more than the total.
const LEAD_PAY_SUCCESS = `(COALESCE(paid, false) OR COALESCE(payment_status, '') = 'success')`
const LEAD_PAY_FAILED = `(NOT COALESCE(paid, false) AND COALESCE(payment_status, '') = 'failed')`
const LEAD_ORDER_CREATED = `(NOT ${LEAD_PAY_SUCCESS} AND NOT ${LEAD_PAY_FAILED})`
// 2026-11-19: the app shows two groups. Paid leads = paid ₹199 online or
// offline (manual); Free leads = everyone else (payment failed + order created).
const LEAD_PAID_LEADS = `(${LEAD_PAY_SUCCESS} OR COALESCE(payment_status, '') = 'manual')`
const LEAD_FREE_LEADS = `(NOT ${LEAD_PAID_LEADS})`
const LEAD_APPT_FIXED = `(appt_at IS NOT NULL OR slot_date IS NOT NULL)`
const LEAD_SHOWED_UP = `((hc_data->>'showup')::boolean IS TRUE)`
const LEAD_CONSULT_DONE = `(hc_status = 'done')`
// Converted = the coach marked the 1:1 paid, OR an admin flipped the manual
// flag — the same union the Health Coach page's isConverted() uses.
// LEAD_CONVERTED → lib/funnel-rules.js
// WHEN a lead converted = its PAYMENT DATE (the coach-recorded hc_data.payment_date
// IS the conversion date), else the actual online payment (paid_at), else
// registration. Single source of truth for the date a conversion HAPPENED, used
// by every date-scoped conversion count/filter. `p` = optional column prefix.
const convAtExpr = (p = '') => `COALESCE(
  CASE WHEN ${p}hc_data->>'payment_date' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}' THEN (${p}hc_data->>'payment_date')::timestamptz
       -- The "DD Mon YYYY, HH:MI AM" payment_date is IST wall-clock (no zone). The
       -- DB session is UTC, so to_timestamp() would read it as UTC and a later
       -- "AT TIME ZONE 'Asia/Kolkata'" would push evening times to the next day.
       -- Reinterpret the parsed wall-clock AS IST so its calendar date is correct.
       WHEN ${p}hc_data->>'payment_date' ~ '^[0-9]{1,2} [A-Za-z]{3} [0-9]{4}' THEN (to_timestamp(${p}hc_data->>'payment_date','DD Mon YYYY, HH12:MI AM')::timestamp AT TIME ZONE 'Asia/Kolkata')
       ELSE NULL END,
  ${p}paid_at, ${p}registered_at)`
const CONV_AT = convAtExpr()
const CONV_AT_IST = `(${CONV_AT} AT TIME ZONE 'Asia/Kolkata')::date`
// PAYMENT DATE ONLY, no paid_at/registration fallback — the exact date column
// the Sales Board's own "Converted" tile dates by (its local PD_DATE), kept
// here as the shared definition so any OTHER "how many converted in this
// window" count can match that tile exactly instead of drifting to CONV_AT's
// broader fallback chain. `p` = optional column prefix (e.g. 'l.').
// The coach form's payment date ('16 Nov 2026, 08:11 PM' or ISO) → 'YYYY-MM-DD'
// (its own calendar day — IST wall clock), or '' when unreadable.
function hcPayDay(v) {
  const t = String(v || '').trim()
  let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(t)
  if (m) return `${m[1]}-${m[2]}-${m[3]}`
  m = /^(\d{1,2}) ([A-Za-z]{3}) (\d{4})/.exec(t)
  if (!m) return ''
  const mi = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'].indexOf(m[2].toLowerCase())
  return mi < 0 ? '' : `${m[3]}-${String(mi + 1).padStart(2, '0')}-${m[1].padStart(2, '0')}`
}
// PD_DATE_SQL → lib/funnel-rules.js
// PROGRAMME-ENROLMENT date ONLY — the coach-recorded hc_data.payment_date, with NO
// fallback to paid_at/registration (those aren't a programme enrolment). NULL unless
// the lead actually enrolled. Used to flag a re-registration by an already-enrolled
// customer ("Already converted"), which must never be re-assigned to a setter.
const MIRROR_PROG_CONV = `CASE
  WHEN l.hc_data->>'payment_date' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}' THEN (l.hc_data->>'payment_date')::timestamptz
  WHEN l.hc_data->>'payment_date' ~ '^[0-9]{1,2} [A-Za-z]{3} [0-9]{4}' THEN (to_timestamp(l.hc_data->>'payment_date','DD Mon YYYY, HH12:MI AM')::timestamp AT TIME ZONE 'Asia/Kolkata')
  ELSE NULL END`
// IST calendar date on which the APPOINTMENT/consultation actually happened —
// the 1:1 slot (appt_at) or the webinar slot (slot_date). Lets the Sales funnel
// date "Appointment Fixed" / "Showed Up" / "Consultation Done" by WHEN they
// occurred (not by registration), so those steps line up with the payment-dated
// "Converted" step instead of counting a different population. Consultation falls
// back to the conversion date for a done lead with no recorded slot.
const APPT_EVT_IST = `COALESCE((appt_at AT TIME ZONE 'Asia/Kolkata')::date, slot_date)`
const CONSULT_EVT_IST = `COALESCE((appt_at AT TIME ZONE 'Asia/Kolkata')::date, slot_date, ${CONV_AT_IST})`

// ── Unified funnel rules (user-set 2026-10-14) ────────────────────────────────
// The Sales Board is the reference; Analytics, Comparing, Goals/Tactical and the
// coach/setter dashboards all count the three funnel stages with these helpers, so
// a number can't differ between pages for the same window. `p` = leads column
// prefix ('' or 'l.'). `inRange(expr)` returns the window test for an IST date
// expression (e.g. `expr BETWEEN $1::date AND $2::date`, or `expr IS NOT NULL`
// for all-time).
//
// APPOINTMENT FIXED — the setter booked a 1:1 AND saved that call COMPLETED (the
// call form only completes once every mandatory field is filled): a call_notes
// row with appt_dt + outcome 'completed'. A webinar slot_date is NOT a booking.
// Its BOOKING DAY is the IST day that call was saved, capped at the appointment
// it booked — ~370 notes back-filled on 19 Aug 2026 were saved after their own
// appointment and would otherwise all land on the import day.
const BOOK_DAY_SQL = (n) => `LEAST((${n}.created_at AT TIME ZONE 'Asia/Kolkata')::date, (${n}.appt_dt AT TIME ZONE 'Asia/Kolkata')::date)`
// A booking call-note that COUNTS as a booking. call_notes.appt_status marks:
//   'rescheduled' — the note only MOVED an existing 1:1 to a new slot; the original
//                   booking note still counts and keeps its booking day, so a move
//                   is never a second booking. Not counted.
//   'cancelled'   — the setter/admin later CANCELLED that 1:1 (the booked-lead
//                   form's Cancelled button, or DNP / Call back). STILL COUNTED (the
//                   user's rule, 2026-11-14 / 11-17: once booked, one count for good;
//                   Cancelled is its own slice of Booked, never Not Booked). The
//                   lead's show-up state reads 'cancelled' (see showStateSql).
//   'removed'     — a manager-APPROVED correction changed that 1:1 to Not Booked:
//                   it was never really booked (the user's rule, 2026-11-17). Not
//                   counted anywhere; the note stays for the timeline.
const BOOKING_NOTE = (n) => `${n}.appt_dt IS NOT NULL AND ${n}.outcome = 'completed'
    AND COALESCE(${n}.appt_status, '') NOT IN ('rescheduled', 'removed')`
const bookedSql = (p = '', inRange = null) => `EXISTS (SELECT 1 FROM call_notes bk
    WHERE bk.lead_phone = ${p}phone AND ${BOOKING_NOTE('bk')}${inRange ? ` AND ${inRange(BOOK_DAY_SQL('bk'))}` : ''})`
// ---- A setter's counts never drop (the user's rule, 2026-11-19) ---------------
// A lead that CHANGED SETTER — a repeat cleared it, or a manager / claim moved it
// from CREDIT_SINCE on (rp.moved) — counts for every setter by RECORD: what THAT
// setter did on it (call_notes.caller_id). The old setter keeps their booking,
// cancel, DNP, Not Booked …; the new one counts only their own work. A setter's
// WORK lists (Assigned, Untouched, Call Back) stay their bucket. Leads that never
// moved keep the owner rule, so no other number changes. `rp` = repeatSql(…);
// `own` = the setter comparison ("= ANY($1::int[])", "= u.id"); `inRange` = a
// booking-day window, if any.
const bookedBySql = (p, own, inRange = null) => `EXISTS (SELECT 1 FROM call_notes cr
    WHERE cr.lead_phone = ${p}phone AND ${BOOKING_NOTE('cr')} AND cr.caller_id ${own}${inRange ? ` AND ${inRange(BOOK_DAY_SQL('cr'))}` : ''})`
const notedBySql = (p, own, extra = '') => `EXISTS (SELECT 1 FROM call_notes rc
    WHERE rc.lead_phone = ${p}phone AND rc.caller_id ${own}${extra ? ` AND ${extra}` : ''})`
// That setter's own last saved outcome on the lead.
const lastOutcomeBySql = (p, own) => `(SELECT rc.outcome FROM call_notes rc WHERE rc.lead_phone = ${p}phone
    AND rc.caller_id ${own} ORDER BY rc.created_at DESC, rc.id DESC LIMIT 1)`
// Who made the lead's latest booking — its show-up / no-show / conversion is theirs.
const latestBookerSql = (p) => `(SELECT rc.caller_id FROM call_notes rc WHERE rc.lead_phone = ${p}phone
    AND ${BOOKING_NOTE('rc')} ORDER BY rc.created_at DESC, rc.id DESC LIMIT 1)`
// The setter HAD this lead: it was assigned to them, they saved a call on it, or a
// repeat cleared it from them.
const hadLeadSql = (rp, p, own) => `(EXISTS (SELECT 1 FROM lead_assignments ha WHERE ha.lead_phone = ${p}phone AND ha.caller_id ${own})
    OR ${notedBySql(p, own)}${rp.ready ? ` OR EXISTS (SELECT 1 FROM lead_repeats hr WHERE hr.phone = ${p}phone AND NOT hr.dry_run AND hr.prev_setter_id ${own})` : ''})`
// A setter's record of each result card on a MOVED lead.
// OFF since 2026-11-24 (user: counts go to the latest setter only). See /caller/queue.
const CREDIT_BY_RECORD = false
// …except Booked (the appointment count): every setter who booked keeps that
// booking, so moving a lead on never lowers an earlier setter's appointment
// count (user, 2026-11-24) — the same credit as the leaderboard / monthly bar.
const RECORD_CREDIT_PAGES = new Set(['eligible'])
const RECORD_SQL = {
  eligible: (p, own, inR) => bookedBySql(p, own, inR),
  // their booking was later cancelled
  cancelled: (p, own, inR) => notedBySql(p, own, `rc.outcome = 'completed' AND rc.appt_dt IS NOT NULL AND rc.appt_status = 'cancelled'${inR ? ` AND ${inR(BOOK_DAY_SQL('rc'))}` : ''}`),
  // they moved their own booking to a new slot, and did not cancel it
  rescheduled: (p, own, inR) => `(${notedBySql(p, own, "rc.appt_status = 'rescheduled'")} AND ${bookedBySql(p, own, inR)}
      AND NOT ${notedBySql(p, own, "rc.appt_status = 'cancelled'")})`,
  // the 1:1 that showed up / didn't came from THEIR booking (the latest one)
  no_show: (p, own, inR) => `(${bookedBySql(p, own, inR)} AND ${latestBookerSql(p)} ${own} AND ${apptLabelSql(p)} = 'no_show')`,
  showed: (p, own, inR) => `(${bookedBySql(p, own, inR)} AND ${latestBookerSql(p)} ${own} AND ${apptLabelSql(p)} = 'showed')`,
  not_picked: (p, own) => `(${lastOutcomeBySql(p, own)} IN ('not_picked', 'auto_paused') AND NOT ${bookedBySql(p, own)})`,
  not_eligible: (p, own) => `(${lastOutcomeBySql(p, own)} IN ('not_interested', 'incomplete') AND NOT ${bookedBySql(p, own)})`,
}
// "Whose booking" scope for a query already narrowed to some setters.
const bookScopeSql = (rp, p, own, inRange = null) =>
  `((${p}assigned_user_id ${own} AND NOT ${rp.moved(p)}) OR (${rp.moved(p)} AND ${bookedBySql(p, own, inRange)}))`
// For a per-setter table joined on the lead's owner: the owner's own count leaves
// moved leads out (`notMovedSql`), and movedCountSql / movedBookingsSql add back
// that setter's record on the moved leads. cond(alias) = conditions for alias 'm.'.
const notMovedSql = (rp, p) => `NOT ${rp.moved(p)}`
const movedCountSql = (rp, cond) => `(SELECT count(*)::int FROM leads m WHERE ${rp.moved('m.')} AND ${cond('m.')})`
const movedBookingsSql = (rp, userExpr, extraWhere = () => 'TRUE', inRange = null) =>
  movedCountSql(rp, (a) => `${extraWhere(a)} AND ${bookedBySql(a, `= ${userExpr}`, inRange)}`)
// The ONE setter a booked lead counts for in a one-row-per-lead breakdown (Sales
// Board setters panel, Goals trend, a tile's drill-down): its owner — or, for a
// moved lead, whoever made its first booking in the window (else its first booking
// at all), so the old setter keeps it and the rows still add up to the tile.
const creditSetterSql = (rp, p, inRange = null) => {
  const first = (w) => `(SELECT cr.caller_id FROM call_notes cr WHERE cr.lead_phone = ${p}phone AND ${BOOKING_NOTE('cr')}${w ? ` AND ${w(BOOK_DAY_SQL('cr'))}` : ''}
      ORDER BY cr.created_at, cr.id LIMIT 1)`
  return `(CASE WHEN ${rp.moved(p)} THEN COALESCE(${inRange ? `${first(inRange)}, ` : ''}${first(null)}, ${p}assigned_user_id)
               ELSE ${p}assigned_user_id END)`
}
// The appointment's own IST date — the lead's current 1:1, else (after a no-show
// cleared it) the latest completed booking's appt_dt.
const apptDaySql = (p = '') => `COALESCE((${p}appt_at AT TIME ZONE 'Asia/Kolkata')::date,
    (SELECT max((bk.appt_dt AT TIME ZONE 'Asia/Kolkata')::date) FROM call_notes bk
      WHERE bk.lead_phone = ${p}phone AND ${BOOKING_NOTE('bk')}))`
// CONSULTATION DONE — the coach's 1:1 form "Consultation date" (hc_data.consult_date,
// "DD Mon YYYY, HH:MI AM" like payment_date). Consults filed before that field
// existed have none: the lead counts if they SHOWED UP, dated by the appointment.
const consultDateSql = (p = '') => `(CASE
  WHEN ${p}hc_data->>'consult_date' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}' THEN (substring(${p}hc_data->>'consult_date' for 10))::date
  WHEN ${p}hc_data->>'consult_date' ~ '^[0-9]{1,2} [A-Za-z]{3} [0-9]{4}' THEN to_date(substring(${p}hc_data->>'consult_date' from '^[0-9]{1,2} [A-Za-z]{3} [0-9]{4}'), 'DD Mon YYYY')
  ELSE NULL END)`
// Null-safe (COALESCE) so NOT consultedSql() is a real TRUE/FALSE.
const consultedSql = (p = '') => `(${consultDateSql(p)} IS NOT NULL OR COALESCE(${p}hc_data->>'showup', '') = 'true')`
const consultDaySql = (p = '') => `COALESCE(${consultDateSql(p)}, (${p}appt_at AT TIME ZONE 'Asia/Kolkata')::date)`
// convertedSql → lib/funnel-rules.js
// ---- BOOKED → SHOW-UP (the user's rule, 2026-11-14) ----------------------------
// BOOKED   = a setter's completed booking call (bookedSql): counted once, on its
//            booking day, and never taken away.
// SHOW-UP  = OUT OF those booked leads, the ones that showed up (consultedSql),
//            counted under the BOOKING that led to the visit — the lead's latest
//            booking — not under the day of the visit. So a window's show-ups are
//            always a subset of that window's bookings and can never exceed them.
// The coach side (Health Coach board, coach leaderboard, team efficiency) keeps
// counting consultations by the day they happened — that is coach workload.
const latestBookDaySql = (p = '') => `(SELECT max(${BOOK_DAY_SQL('bk')}) FROM call_notes bk
    WHERE bk.lead_phone = ${p}phone AND ${BOOKING_NOTE('bk')})`
// Booked AND showed up, at any time — for registration-cohort counts (ads, demographics).
const showedFromBookingSql = (p = '') => `(${bookedSql(p)} AND ${consultedSql(p)})`
// Showed up WITHOUT any booking call (a coach marked a lead nobody booked) — shown
// apart, never counted in the setter funnel.
const showedNoBookingSql = (p = '') => `(${consultedSql(p)} AND NOT ${bookedSql(p)})`
// The latest no-show recorded in appt_history (no-show handling clears the lead's
// own appointment and coach form, so this is where the mark lives).
const lastNoShowAtSql = (p = '') => `(SELECT max((h->>'appt_at')::timestamptz)
    FROM jsonb_array_elements(CASE WHEN jsonb_typeof(${p}appt_history) = 'array' THEN ${p}appt_history ELSE '[]'::jsonb END) h
   WHERE h->>'outcome' = 'no_show')`
// Where ONE booked lead stands — exactly one state, so the states always add up to
// Booked. NULL = not booked.
//   showed     coach marked showed up (or filed a consultation date)
//   upcoming   appointment still ahead
//   waiting    appointment passed, the coach hasn't marked it yet
//   no_update  appointment passed 24h+ and no coach ever picked it up
//   no_show    a no-show was recorded (its mark is read back from appt_history)
//   cancelled  the booked 1:1 was cancelled before any consult
const showStateSql = (p = '') => `(CASE
    WHEN NOT ${bookedSql(p)} THEN NULL
    WHEN ${consultedSql(p)} THEN 'showed'
    WHEN COALESCE(${p}hc_data->>'showup', '') = 'false' THEN 'no_show'
    WHEN ${p}appt_at IS NOT NULL AND ${p}appt_at >= now() THEN 'upcoming'
    WHEN ${p}appt_at IS NOT NULL AND ${p}hc_user_id IS NULL AND ${p}appt_at < now() - interval '24 hours' THEN 'no_update'
    WHEN ${p}appt_at IS NOT NULL THEN 'waiting'
    WHEN ${lastNoShowAtSql(p)} IS NOT NULL AND NOT EXISTS (SELECT 1 FROM call_notes cx
           WHERE cx.lead_phone = ${p}phone AND cx.appt_status = 'cancelled'
             AND cx.created_at > ${lastNoShowAtSql(p)}) THEN 'no_show'
    ELSE 'cancelled' END)`
// Was the latest recorded no-show the 24h AUTO no-show (autoBounceStaleAppointments
// writes auto=true) rather than a coach's mark in the lead form?
const lastNoShowAutoSql = (p = '') => `COALESCE((SELECT COALESCE(h->>'auto', '') = 'true'
    FROM jsonb_array_elements(CASE WHEN jsonb_typeof(${p}appt_history) = 'array' THEN ${p}appt_history ELSE '[]'::jsonb END) h
   WHERE h->>'outcome' = 'no_show' ORDER BY (h->>'appt_at')::timestamptz DESC NULLS LAST LIMIT 1), false)`
// The ONE label the setter screens show for a booked lead (the user's rule,
// 2026-11-14 — Overall Leads and Follow up for appointment alike):
//   showed       Showed up
//   no_show      Not showed up — ONLY a coach's mark in the lead form (hc_data
//                showup = false, or a no-show in appt_history that isn't the auto one)
//   rescheduled  the 1:1 isn't the lead's first: the setter moved it (a
//                'rescheduled' note — a cancel rewrites those) or rebooked it after
//                a no-show
//   fixed        Appointment fixed — every other booked 1:1 nobody has closed:
//                ahead, passed, no coach, or cleared by the 24h auto no-show
//   cancelled    the setter changed the 1:1 to Not Booked / DNP / Call back
// NULL = not booked. showStateSql stays the finer state the counts use.
const apptLabelSql = (p = '') => `(SELECT CASE
    WHEN s.st IS NULL OR s.st IN ('showed', 'cancelled') THEN s.st
    -- the setter Cancelled it after a no-show (no new slot) — the no-show form's
    -- Cancelled button saves not_interested (2026-11-17). DNP / call-back attempts
    -- after a no-show keep it 'no_show' (still to rebook).
    WHEN ${p}appt_at IS NULL AND ${p}last_note_outcome = 'not_interested'
      AND ${p}last_note_at > COALESCE(${lastNoShowAtSql(p)}, '-infinity'::timestamptz) THEN 'cancelled'
    WHEN COALESCE(${p}hc_data->>'showup', '') = 'false' THEN 'no_show'
    WHEN s.st = 'no_show' AND NOT ${lastNoShowAutoSql(p)} THEN 'no_show'
    WHEN ${p}appt_at IS NOT NULL AND ${lastNoShowAtSql(p)} IS NOT NULL THEN 'rescheduled'
    WHEN EXISTS (SELECT 1 FROM call_notes rs
                  WHERE rs.lead_phone = ${p}phone AND rs.appt_status = 'rescheduled') THEN 'rescheduled'
    ELSE 'fixed' END
  FROM (SELECT ${showStateSql(p)} AS st) s)`
// The three stages for a window. basis 'activity' (default) = when it happened:
// booking day (show-ups under the booking that led to them, see above); 'appt' =
// the appointment's own date. CONVERTED is ALWAYS by the coach-form PAYMENT DATE.
function funnelStageSql({ p = '', basis = 'activity', inRange }) {
  const byAppt = basis === 'appt'
  return {
    appt: byAppt ? `(${bookedSql(p)} AND ${inRange(apptDaySql(p))})` : bookedSql(p, inRange),
    consult: byAppt
      ? `(${showedFromBookingSql(p)} AND ${inRange(apptDaySql(p))})`
      : `(${consultedSql(p)} AND ${inRange(latestBookDaySql(p))})`,
    conv: `(${convertedSql(p)} AND ${inRange(`(${PD_DATE_SQL(p)})`)})`,
  }
}
const basisOf = (req) => (String(req?.query?.basis || 'activity') === 'appt' ? 'appt' : 'activity')
// Revenue = the amounts the coaches entered (hc_data.paid_amount) for the given rows.
const revenueSql = (p = '') => `NULLIF(regexp_replace(COALESCE(${p}hc_data->>'paid_amount', ''), '[^0-9.]', '', 'g'), '')::numeric`
// MARKETING scope — leads added by the Leads upload or as incoming calls aren't
// ad-acquired, so Analytics / Comparing leave them out (Pennovate stays in).
// Non-ad funnels: no ad spend behind them (inbound calls, the MDC Camp).
const NON_AD_FUNNELS = ['incoming', 'mdc-camp']
const NON_AD_IN = NON_AD_FUNNELS.map((f) => `'${f}'`).join(',')
const mktScopeSql = (p = '') => `(NOT (COALESCE(${p}funnel,'') IN (${NON_AD_IN})
    OR COALESCE(${p}source,'') IN ('incoming','sheet-import') OR COALESCE(${p}source_detail,'') = 'sheet-import')
    AND ${notTestLp(`${p}landing_page_url`)})`
// Same scope, but when the Incoming funnel is one of the funnels picked the inbound-call leads stay in (they ARE that
// funnel's population; there is no ad spend behind them). `funnel` is the raw funnel query value.
// Retargeting has ad spend (its own Meta campaigns) but its leads come in by upload,
// which the marketing scope leaves out — so, picked, it keeps its own leads too.
const KEEP_WHEN_PICKED = [...NON_AD_FUNNELS, 'retargeting']
const mktScopeFor = (funnel, p = '') => {
  const picked = String(funnel || '').toLowerCase().split(',').map((x) => x.trim()).filter((x) => KEEP_WHEN_PICKED.includes(x))
  return picked.length ? `(COALESCE(${p}funnel,'') IN (${picked.map((f) => `'${f}'`).join(',')}) OR ${mktScopeSql(p)})` : mktScopeSql(p)
}
// NO CALL ACTIVITY AT ALL. `last_note_at` alone is not enough: leads whose notes were back-filled, or that were only dialled, have
// a call_notes / calls row but no last_note_at, and used to be listed as "Untouched" beside their own tag and sugar level. A lead is
// untouched only when it has no note, no call and is not parked for the next batch. `p` is the leads alias ('' = the plain table).
const noCallActivity = (p = '') => {
  const t = p || 'leads.'
  return `${p}last_note_at IS NULL AND NOT EXISTS (SELECT 1 FROM call_notes _cn WHERE _cn.lead_phone = ${t}phone)`
    + ` AND NOT EXISTS (SELECT 1 FROM calls _cl WHERE _cl.lead_phone = ${t}phone)`
}
const LEAD_UNTOUCHED = `(${noCallActivity()} AND next_batch_parked IS NOT TRUE)`
const LEAD_INTERESTED = `(lower(COALESCE(last_note_interested,'')) = 'yes')`
const LEAD_CALL_BACK = `(last_note_outcome = 'follow_up')`

// ---- "Payment success" as the LEADS REGISTRY counts it (single source of truth) ----
// The registry counts each PAID ORDER (checkout) separately, dated by the CHECKOUT
// time — submissions grouped into "visits" (a gap > 1h starts a new order), plus
// paid leads that have no checkout (dated by registration). Every page's Payment
// Success / Online Order / Online Paid number is derived from this so they all
// match the registry. `paid_orders` exposes one row per paid order with the lead's
// funnel/landing/utm columns so it can be scoped and grouped like the leads table.
const PAID_ORDERS_CTE = `
  po_marked AS (
    SELECT s.phone, s.created_at, s.paid,
      CASE WHEN LAG(s.created_at) OVER (PARTITION BY s.phone ORDER BY s.created_at) IS NULL
            OR s.created_at - LAG(s.created_at) OVER (PARTITION BY s.phone ORDER BY s.created_at) > interval '1 hour'
           THEN 1 ELSE 0 END AS is_new FROM submissions s ),
  po_numbered AS (SELECT *, SUM(is_new) OVER (PARTITION BY phone ORDER BY created_at ROWS UNBOUNDED PRECEDING) AS vno FROM po_marked),
  po_visits AS (SELECT phone, vno, MIN(created_at) AS visit_at, BOOL_OR(paid) AS visit_paid FROM po_numbered GROUP BY phone, vno),
  paid_orders AS (
    SELECT l.phone, l.name, l.landing_page_url, l.funnel, l.utm_content, l.utm_term,
           l.batch_code, l.source, l.source_detail, l.converted, l.hc_status, l.hc_data,
           (l.payment_status = 'manual') AS offline_paid,
           COALESCE(pv.visit_at, l.registered_at) AS order_at
      FROM leads l LEFT JOIN po_visits pv ON pv.phone = l.phone
     WHERE CASE WHEN pv.phone IS NOT NULL THEN pv.visit_paid
                ELSE (COALESCE(l.paid, false) OR COALESCE(l.payment_status,'') = 'success') END )`
// IST-day range on a paid order's checkout date.
const poRange = (fromIdx = 1) =>
  `(order_at AT TIME ZONE 'Asia/Kolkata')::date >= $${fromIdx}::date AND (order_at AT TIME ZONE 'Asia/Kolkata')::date <= $${fromIdx + 1}::date`
const PO_NOTTEST = "COALESCE(batch_code,'') <> 'TEST' AND COALESCE(source,'') <> 'test'"
// Paid-order COUNT (registry definition) for a funnel + range. cmp=true uses the
// Comparing page's funnel split. tier resolves against paid_orders' own columns.
async function paidOrderCount({ funnelKey, from, to, cmp = false }) {
  const tier = (cmp ? cmpTierSql : tierSql)(funnelKey)
  const conds = [PO_NOTTEST]
  const params = []
  if (from && to) { params.push(from, to); conds.push(poRange(1)) }
  if (tier) conds.push(tier)
  const r = await query(`WITH ${PAID_ORDERS_CTE} SELECT COUNT(*)::int n FROM paid_orders WHERE ${conds.join(' AND ')}`, params)
  return r.rows[0].n
}
// Paid-order LEADS (distinct, newest first) for the click-through modal.
async function paidOrderLeads({ funnelKey, from, to, cmp = false, codes = null }) {
  const tier = (cmp ? cmpTierSql : tierSql)(funnelKey)
  const conds = [PO_NOTTEST]
  const params = []
  if (from && to) { params.push(from, to); conds.push(poRange(1)) }
  if (tier) conds.push(tier)
  if (codes && codes.length) {
    params.push(codes)
    conds.push(`COALESCE(NULLIF(substring(COALESCE(utm_content,'') from '(?i)AD[_ ]*0*([0-9]+)'),''),
                         substring(COALESCE(utm_term,'') from '(?i)AD[_ ]*0*([0-9]+)')) = ANY($${params.length})`)
  }
  const r = await query(
    `WITH ${PAID_ORDERS_CTE}
     SELECT DISTINCT ON (phone) phone, name, true AS paid, offline_paid,
        to_char(order_at AT TIME ZONE 'Asia/Kolkata', 'DD Mon, HH12:MI AM') AS registered,
        (converted IS TRUE OR (hc_status = 'done' AND (hc_data->>'status' = 'paid' AND COALESCE(hc_data->>'conv_pending', '') <> 'true'))) AS converted
       FROM paid_orders WHERE ${conds.join(' AND ')}
       ORDER BY phone, order_at DESC`, params)
  return r.rows
}

// ---- Lead registry visit rows (shared) ---------------------------------------
// A phone's checkouts (submissions) collapse into VISITS: a gap > 1 hour starts a
// new visit. Visit 1 = the original lead, visit 2+ = a duplicate. A lead with no
// checkout stays one row (visit 0). Each row carries its OWN visit's payment state
// and the funnel / utm of the arrival that drove it. The Lead registry lists these
// rows; the Sales Board and Analytics count them for their Total leads / Payment
// success / Payment failed / Order created cards so all three pages agree.

// The registry's four tiles counted on the visit rows (alias r), dated by the
// visit's first checkout (no checkout = registration), TEST rows left out, funnel
// matched on the visit's own landing page. Optional: the payment pill (`pay`), the
// page's Mega Filter (lead-level: alias `leads` + latest call note `cn`) and an
// ad-code list (Analytics campaign / ad picks).
const RV_PAID = `(COALESCE(r.paid, false) OR COALESCE(r.payment_status, '') = 'success')`
const RV_FAILED = `(NOT COALESCE(r.paid, false) AND COALESCE(r.payment_status, '') = 'failed')`
const RV_PAID_LEADS = `(${RV_PAID} OR COALESCE(r.payment_status, '') = 'manual')`
const RV_PAY = { paySuccess: RV_PAID, payFailed: RV_FAILED, orderCreated: `(NOT ${RV_PAID} AND NOT ${RV_FAILED})`,
  paidLeads: RV_PAID_LEADS, freeLeads: `(NOT ${RV_PAID_LEADS})` }
async function registryVisitCounts(req, { from, to, mega = false, codes = null } = {}) {
  const p = []
  const b = (v) => { p.push(v); return `$${p.length}` }
  const conds = ["COALESCE(r.batch_code,'') <> 'TEST'", "COALESCE(r.source,'') <> 'test'", notTestLp('r.landing_page_url')]
  const tier = tierSql(req.query?.funnel, { col: 'r.funnel', lp: 'r.landing_page_url' })
  if (tier) conds.push(tier)
  if (from) conds.push(`(r.registered_at AT TIME ZONE 'Asia/Kolkata')::date >= ${b(from)}::date`)
  if (to) conds.push(`(r.registered_at AT TIME ZONE 'Asia/Kolkata')::date <= ${b(to)}::date`)
  const batch = String(req.query?.batch || '').trim()
  if (batch && batch.toLowerCase() !== 'all') conds.push(`r.batch_code = ${b(batch)}`)
  const pay = RV_PAY[String(req.query?.pay || 'all')]
  if (pay) conds.push(pay)
  applyMegaLevel(req, 'leads', conds) // the Level filter (no-op unless ?level= is sent)
  if (codes && codes.length) {
    conds.push(`COALESCE(NULLIF(substring(COALESCE(r.utm_content,'') from '(?i)AD[_ ]*0*([0-9]+)'),''),
                         substring(COALESCE(r.utm_term,'') from '(?i)AD[_ ]*0*([0-9]+)')) = ANY(${b(codes)})`)
  }
  if (mega) {
    applyMegaListConds(req, b, conds)
    applyMegaOwnerConds(req, 'leads', b, conds)
    applyMegaHcStatus(req, 'leads', conds)
    applyMegaApptRange(req, 'leads', b, conds)
  }
  await Promise.all([ensureLeadArrivals(), ensurePennovateOrders()]).catch(() => {})
  const { rows: [x] } = await query(
    `${REG_VISIT_CTE}
     SELECT COUNT(*)::int AS total,
            COUNT(*) FILTER (WHERE ${RV_PAID})::int AS paid,
            COUNT(*) FILTER (WHERE ${RV_PAID} AND COALESCE(r.funnel,'') <> 'pennovate')::int AS paid_tripwire,
            COUNT(*) FILTER (WHERE ${RV_FAILED})::int AS failed,
            COUNT(*) FILTER (WHERE NOT ${RV_PAID} AND NOT ${RV_FAILED})::int AS order_created
       FROM lead_rows r JOIN leads ON leads.phone = r.phone ${CN_LATERAL_SQL('leads')}
      WHERE ${conds.join(' AND ')}`, p)
  // paySuccess = every paid visit; tripwireOrders = the ones that paid the ₹199 tripwire (Pennovate is its own product, no tripwire).
  return { totalLeads: x.total, paySuccess: x.paid, tripwireOrders: x.paid_tripwire, payFailed: x.failed, orderCreated: x.order_created }
}

// Reusable dashboard computation — used by the route (live) AND the 10-minute
// snapshot cron below. Takes any {query:{funnel,from,to}}-shaped object and
// returns the full card + Meta payload (no res). The Meta round-trip here is the
// slow part, which is exactly why the cron precomputes it.
async function computeMarketingDashboard(req) {
  const from = _ymd(req.query?.from)
  const to = _ymd(req.query?.to)
  const hasRange = from && to
  const tier = leadTierWhere(req) // leads table (funnel scope, fixed literals)
  const tierL = tierSql(req.query?.funnel, { col: 'l.funnel', lp: 'l.landing_page_url' })
  const and = (...xs) => xs.filter(Boolean).join(' AND ')
  const whereOrNothing = (w) => (w ? `WHERE ${w}` : '')
  const p = hasRange ? [from, to] : []
  // Optional payment-state filter (all | paySuccess | payFailed | orderCreated)
  // for the Analytics funnel card — scopes the LEAD cohort (leads, conversions,
  // the cards). Meta spend/clicks/LP-views stay account-level (not per-lead).
  const PAY_PRED = { paySuccess: LEAD_PAY_SUCCESS, payFailed: LEAD_PAY_FAILED, orderCreated: LEAD_ORDER_CREATED, paidLeads: LEAD_PAID_LEADS, freeLeads: LEAD_FREE_LEADS }
  const payKey = String(req.query?.pay || 'all')
  const payPred = PAY_PRED[payKey] || null

  // Optional campaign / ad-name scope (whole page): filter the lead cohort to the
  // ADnnn codes of the picked campaign (all its ads) or the single picked ad, and
  // scope Meta to that campaign. Codes come from the fact table so they line up
  // with the leads' utm_content/utm_term ADnnn tags.
  const campaignFilter = String(req.query?.campaign || '').trim()
  const adCodeFilter = String(req.query?.adCode || '').trim()
  const adIdFilter = String(req.query?.adId || '').trim() // Meta ad id → ad-level spend
  let codeList = null
  if (adCodeFilter) {
    // One OR MANY ad codes (comma-separated from the analytics multi-select).
    codeList = adCodeFilter.split(',').map((s) => s.trim()).filter(Boolean)
  } else if (campaignFilter) {
    const campArr = campaignFilter.split(',').map((s) => s.trim()).filter(Boolean)
    const cr = await query(
      `SELECT DISTINCT COALESCE(substring(ad_name from '(?i)AD[_ ]*0*([0-9]+)'), ad_id) AS code
         FROM meta_ad_daily WHERE campaign_id = ANY($1::text[])`, [campArr])
    codeList = cr.rows.map((r) => r.code).filter(Boolean)
    if (!codeList.length) codeList = ['__none__'] // picked campaign(s) with no ads → empty scope
  }
  const CODE_EXPR = (pre = '') => `COALESCE(NULLIF(substring(COALESCE(${pre}utm_content,'') from '(?i)AD[_ ]*0*([0-9]+)'),''), substring(COALESCE(${pre}utm_term,'') from '(?i)AD[_ ]*0*([0-9]+)'))`
  let codePred = null; let codePredL = null
  if (codeList) {
    p.push(codeList)
    codePred = `${CODE_EXPR()} = ANY($${p.length})`
    codePredL = `${CODE_EXPR('l.')} = ANY($${p.length})`
  }

  // ---- DB: leads (registered in range), online orders (paid in range),
  //      offline orders (setter-marked offline bookings in range) ----
  // Test leads (the dial-testing records on one repeated number) must never
  // reach these counts — they inflate the lead total and so deflate the CPL.
  // + marketing scope: uploaded / incoming leads aren't ad-acquired (mktScopeSql).
  // When the Incoming funnel is picked, the inbound-call leads ARE the population (there is no ad spend behind them),
  // so they stay in - otherwise every card on that funnel would read 0 while the Sales Board shows them.
  const mktScopeHere = (c = '') => mktScopeFor(req.query?.funnel, c)   // + MDC Camp, same rule
  const leadsQ_ = (c = '') => `COALESCE(${c}batch_code,'') <> 'TEST' AND COALESCE(${c}source,'') <> 'test' AND ${mktScopeHere(c)}`
  const notTest = leadsQ_()
  const notTestL = leadsQ_('l.')
  // The funnel STAGES (appointment / consultation / conversion) count every lead the Sales Board counts - uploaded and
  // inbound-call leads included - so the two pages agree; they are dated by the stage event, not by registration.
  const notTestAny = `COALESCE(batch_code,'') <> 'TEST' AND COALESCE(source,'') <> 'test' AND ${notTestLp('landing_page_url')}`
  // Count leads/orders by the IST calendar day (registered_at/paid_at/created_at
  // are UTC). A bare `>= $1::date` used UTC midnight, shifting the window 5.5h and
  // disagreeing with the Comparing page (which is IST); this keeps them aligned.
  const istRange = (col) => `(${col} AT TIME ZONE 'Asia/Kolkata')::date >= $1::date AND (${col} AT TIME ZONE 'Asia/Kolkata')::date <= $2::date`
  // Optional Level filter (the Sales Board's: Level 1 / Level 2; a lead with no level counts as Level 2). Spend is not per lead, so it stays.
  const levelC = []; applyMegaLevel(req, 'leads', levelC)
  const levelW = levelC.join(' AND ')
  const levelCL = []; applyMegaLevel(req, 'l', levelCL)
  const leadsW = and(tier, notTest, payPred, codePred, levelW, hasRange && istRange('registered_at'))
  // Online orders / payment success counted by REGISTRATION date (same cohort as
  // Leads and the Comparing page's "Online Paid"), so the payment number is the
  // SAME on the Dashboard and Comparing. (Was paid_at, which diverged by ~27.)
  const onlineW = and(tier, notTest, LEAD_PAY_SUCCESS, codePred, levelW, hasRange && istRange('registered_at'))
  const offlineW = and(tierL, notTestL, "n.offline_booking = 'Yes'", codePredL,
    hasRange && istRange('n.created_at'))
  // SPEED FIX (2026-11-15): every DB query of this view is STARTED here, before any
  // is awaited — none needs another's result — so a live view (custom dates, Today,
  // a pay / campaign / ad pick) costs about its slowest query instead of ~12 round
  // trips one after another (~2 s). `early` marks each promise handled so one that
  // fails before its turn can't surface as an unhandled rejection; awaiting it
  // below still throws (or falls back) exactly as before.
  const early = (pr) => { if (pr) pr.catch(() => {}); return pr }
  const funnelKey = String(req.query?.funnel || 'all').toLowerCase()
  const baseP = early(Promise.all([
    query(`SELECT COUNT(*) n FROM leads ${whereOrNothing(leadsW)}`, p),
    query(`SELECT COUNT(*) n FROM leads WHERE ${onlineW}`, p),
    query(`SELECT COUNT(DISTINCT n.lead_phone) n FROM call_notes n JOIN leads l ON l.phone = n.lead_phone WHERE ${offlineW}`, p),
  ]))

  // ---- Funnel / payment-state breakdown behind the dashboard cards ----
  // All predicates come from the shared LEAD_* constants above, so these cards
  // reconcile with the Leads tiles and the Comparing table instead of quietly
  // disagreeing. Scope is leads REGISTERED in the range (same as `leads` above),
  // so a card and the CPL beside it count the same population.
  const cnt = (expr) => `COUNT(*) FILTER (WHERE ${expr})::int`
  const cardsP = early(query(
    `SELECT
       ${cnt(LEAD_CONSULT_DONE)} AS "consultDone",
       ${cnt(`${LEAD_CONSULT_DONE} AND ${LEAD_CONVERTED}`)} AS "consultConv",
       ${cnt(LEAD_CONVERTED)} AS "conversions",
       ${cnt(LEAD_INTERESTED)} AS "interested",
       ${cnt(LEAD_CALL_BACK)} AS "callBack",
       ${cnt(LEAD_UNTOUCHED)} AS "untouched",
       ${cnt(LEAD_PAY_SUCCESS)} AS "paySuccess",
       ${cnt(LEAD_PAY_FAILED)} AS "payFailed",
       ${cnt("payment_status = 'manual'")} AS "manualPaid",
       ${cnt(LEAD_ORDER_CREATED)} AS "orderCreated",
       ${cnt(`${LEAD_PAY_SUCCESS} AND ${bookedSql()}`)} AS "okAppt",
       ${cnt(`${LEAD_PAY_FAILED} AND ${bookedSql()}`)} AS "failAppt",
       ${cnt(`${LEAD_ORDER_CREATED} AND ${bookedSql()}`)} AS "orderAppt",
       ${cnt(`${LEAD_PAY_SUCCESS} AND ${showedFromBookingSql()}`)} AS "okShow",
       ${cnt(`${LEAD_PAY_FAILED} AND ${showedFromBookingSql()}`)} AS "failShow",
       ${cnt(`${LEAD_ORDER_CREATED} AND ${showedFromBookingSql()}`)} AS "orderShow",
       ${cnt(`${LEAD_PAY_SUCCESS} AND ${LEAD_CONVERTED}`)} AS "okConv",
       ${cnt(`${LEAD_PAY_FAILED} AND ${LEAD_CONVERTED}`)} AS "failConv",
       ${cnt(`${LEAD_ORDER_CREATED} AND ${LEAD_CONVERTED}`)} AS "orderConv"
     FROM leads ${whereOrNothing(leadsW)}`,
    p,
  ))
  // Payment Success = PAID ORDERS exactly as the Leads registry counts them: every
  // paid checkout, on the day it was paid — a returning lead who pays again counts
  // again that day (18 Oct: registry 30 vs 22 paid leads registered that day).
  // Same funnel / test / marketing / ad-code scope as the leads above. The
  // failed / order-created views have no paid orders. CPL divides by this.
  const poP = (!payPred || payKey === 'paySuccess' || payKey === 'paidLeads')
    ? early(query(`WITH ${PAID_ORDERS_CTE} SELECT COUNT(*)::int n FROM paid_orders ${whereOrNothing(and(tier, notTest, codePred, hasRange && poRange(1)))}`, p))
    : null

  // CONVERSION COUNT reflects conversions that HAPPENED in the range — dated by
  // the coach-recorded PAYMENT DATE ONLY (PD_DATE_SQL, no paid_at/registration
  // fallback), same as the Sales Board's own "Converted" tile — not by when the
  // lead REGISTERED. So "this month" means leads that turned converted this
  // month, even if acquired earlier. Only for a bounded range; all-time keeps the
  // full converted count above.

  // CONSULTATION DONE + CONSULTATION→CONVERSION dated by WHEN THE CONSULT
  // HAPPENED (CONSULT_EVT_IST — the appointment/slot date, same column the
  // Sales Board's own "Consultation Done" tile uses), not by when the coach
  // got around to filing the form afterward (hc_data.saved_at) — the two can
  // land on different days and used to make this page disagree with the Sales
  // Board for the same window. Range only; all-time keeps the
  // registration-scoped totals above.
  // FUNNEL STAGES — the Sales Board's unified rules (funnelStageSql) on the same
  // toggle basis: Appointment Fixed (completed booking call), Consultation Done
  // (consult date / showed up), Converted + Revenue (coach-form payment date).
  // All-time (no range) counts every lead that reached the stage.
  const basis = basisOf(req)
  const inRangeEv = (e) => (hasRange ? `${e} >= $1::date AND ${e} <= $2::date` : `${e} IS NOT NULL`)
  const st = funnelStageSql({ p: '', basis, inRange: inRangeEv })
  // Counts include uploaded / inbound-call leads (like the Sales Board). Revenue too (the user's call, 2026-12-02): every ROAS
  // card except the RB Module = the ACTUAL revenue the coaches recorded for the converted leads (the funnel card's Revenue) ÷
  // (spend − tripwire) — no longer ad-acquired leads only.
  const evP = early(query(
      `SELECT COUNT(*) FILTER (WHERE ${st.appt})::int AS "apptFixed",
              COUNT(*) FILTER (WHERE ${st.consult})::int AS "consultDone",
              COUNT(*) FILTER (WHERE ${st.consult} AND ${LEAD_CONVERTED})::int AS "consultConv",
              COUNT(*) FILTER (WHERE ${st.conv})::int AS "conversions",
              COALESCE(SUM(${revenueSql()}) FILTER (WHERE ${st.conv}), 0)::bigint AS "revenue"
         FROM leads WHERE ${and(tier, notTestAny, payPred, codePred, levelW) || 'TRUE'}`, p)
  )

  // NOT CONTACTED — untouched leads counted by REGISTRATION (arrival) date, with
  // each DUPLICATE re-registration counted as a new arrival (via lead_arrivals),
  // so a phone that re-registers in the window shows up again. Range only; all-time
  // counts every untouched arrival. Falls back to the distinct-lead untouched count
  // if a campaign/ad filter is active or lead_arrivals can't be read.
  const naP = codeList ? null : early((async () => {
      const naConds = [`(${noCallActivity('l.')} AND l.next_batch_parked IS NOT TRUE)`,
        "COALESCE(l.batch_code,'')<>'TEST' AND COALESCE(l.source,'')<>'test'", mktScopeHere('l.')]
      const naParams = []
      const tierL = tierSql(funnelKey, { col: 'l.funnel', lp: 'l.landing_page_url' })
      if (tierL) naConds.push(tierL)
      naConds.push(...levelCL)
      if (hasRange) {
        naParams.push(from, to)
        naConds.push("(la.arrived_at AT TIME ZONE 'Asia/Kolkata')::date >= $1::date AND (la.arrived_at AT TIME ZONE 'Asia/Kolkata')::date <= $2::date")
      }
      return query(
        `SELECT COUNT(*)::int n FROM lead_arrivals la JOIN leads l ON l.phone = la.phone WHERE ${naConds.join(' AND ')}`,
        naParams)
  })())

  // UNTOUCHED (24H) — same population as Not Contacted (arrival-based, so a
  // duplicate re-registration counts again), narrowed to arrivals that are
  // ALREADY at least 24 hours old — a lead that registered an hour ago hasn't
  // breached the 24h SLA yet, so it shouldn't count as overdue just because
  // the window includes today. 2026-09-23 companion to the auto no-show job:
  // same "elapsed time + zero action" shape, applied to setter contact
  // (last_note_at) instead of coach appointments.
  const u24P = codeList ? null : early((async () => {
      const u24Conds = [`(${noCallActivity('l.')} AND l.next_batch_parked IS NOT TRUE)`,
        "COALESCE(l.batch_code,'')<>'TEST' AND COALESCE(l.source,'')<>'test'", mktScopeHere('l.'),
        "la.arrived_at < now() - interval '24 hours'"]
      const u24Params = []
      const tierL24 = tierSql(funnelKey, { col: 'l.funnel', lp: 'l.landing_page_url' })
      if (tierL24) u24Conds.push(tierL24)
      u24Conds.push(...levelCL)
      // All / Paid / Free switch (2026-11-24): only the picked leads' untouched.
      if (payPred) u24Conds.push(`l.phone IN (SELECT phone FROM leads WHERE ${payPred})`)
      if (hasRange) {
        u24Params.push(from, to)
        u24Conds.push("(la.arrived_at AT TIME ZONE 'Asia/Kolkata')::date >= $1::date AND (la.arrived_at AT TIME ZONE 'Asia/Kolkata')::date <= $2::date")
      }
      return query(
        // PEOPLE, not arrivals (2026-11-24): the card now opens its list, one row a person.
        `SELECT COUNT(DISTINCT l.phone)::int n FROM lead_arrivals la JOIN leads l ON l.phone = la.phone WHERE ${u24Conds.join(' AND ')}`,
        u24Params)
  })())

  const metaP = early((async () => {
  // ---- Meta insights. When the dashboard is scoped to ONE funnel and Settings
  // has campaigns mapped to it (meta_running_campaigns), Spent/CPL/etc. come
  // from THOSE campaigns only — summed per campaign, since they can live on
  // different ad accounts. Otherwise: account-level, as before.
  let meta = null
  let metaError = null
  // ads_read lives on the USER token; the system token is CAPI-only.
  const token = process.env.META_ACCESS_TOKEN || process.env.META_SYSTEM_ACCESS_TOKEN
  let acct = process.env.META_AD_ACCOUNT_ID || ''
  if (acct && !acct.startsWith('act_')) acct = `act_${acct}`
  // campaigns selected in Settings for the requested funnel. "All funnels"
  // does NOT mean "unscoped" — it means every campaign the admin has picked
  // in Settings, across every funnel (union, deduped), so the dashboard never
  // silently pulls in unrelated campaigns that just happen to live on the
  // same connected ad account. Falls back to account-level only if nothing
  // has been configured in Settings at all.
  let campIds = []
  try {
    const map = JSON.parse((await getSettingRaw('meta_running_campaigns')) || '{}')
    if (funnelKey !== 'paid') campIds = campaignIdsForFunnels(map, funnelKey)
  } catch { campIds = [] }
  // Scope Meta spend to the exact selection: a single ad (ad-level insights) when
  // an ad is picked, else the whole campaign.
  if (adIdFilter) campIds = adIdFilter.split(',').map((s) => s.trim()).filter(Boolean)
  else if (campaignFilter) campIds = campaignFilter.split(',').map((s) => s.trim()).filter(Boolean)
  // Funnels with no ad campaigns behind them (Incoming, Free, 50-organic...) have no ad spend. Without this they fell back to the
  // WHOLE ad account's spend (Incoming alone showed more spend than All funnels).
  const noAdFunnel = !campIds.length && !adIdFilter && !campaignFilter && funnelKey !== 'all' && funnelKey !== 'paid'
  if (noAdFunnel) {
    meta = { spend: 0, impressions: 0, clicks: 0, linkClicks: 0, landingPageViews: 0, cpc: 0, cpm: 0, ctr: 0, reach: 0, daily: [], scoped: 0 }
  } else if (!token || (!acct && !campIds.length)) {
    metaError = 'Meta ads not configured (need META_ACCESS_TOKEN + META_AD_ACCOUNT_ID).'
  } else {
    try {
      const V = 'v19.0'
      const insightsUrl = (base, fields, extra = {}) => {
        const u = new URL(`https://graph.facebook.com/${V}/${base}/insights`)
        u.searchParams.set('fields', fields)
        if (hasRange) u.searchParams.set('time_range', JSON.stringify({ since: from, until: to }))
        for (const [k, v] of Object.entries(extra)) u.searchParams.set(k, v)
        if (!hasRange && !extra.date_preset) u.searchParams.set('date_preset', 'maximum')
        u.searchParams.set('access_token', token)
        return u
      }
      const bases = campIds.length ? campIds : [acct]
      const sum = { spend: 0, impressions: 0, clicks: 0, reach: 0, linkClicks: 0, landingPageViews: 0 }
      const dailyMap = new Map()
      // Prefer the cached fact table (instant, ANY range incl. custom dates). Only
      // fall back to a live Meta call when nothing has been synced for this scope.
      const fact = await metaFactRows({ campIds, from, to, hasRange })
      if (fact.rows > 0) {
        sum.spend = fact.spend; sum.impressions = fact.impressions
        sum.clicks = fact.clicks; sum.reach = fact.reach
        sum.linkClicks = fact.linkClicks; sum.landingPageViews = fact.landingPageViews
        for (const [d, a] of fact.dailyMap) dailyMap.set(d, a)
      } else {
        // One campaign Meta refuses (no permission / deleted) must not blank the whole pick: skip it, and only fail when none worked.
        let liveOk = 0
        let liveErr = null
        for (const base of bases) {
          try {
          const totalR = await fetch(insightsUrl(base, 'spend,impressions,clicks,reach,inline_link_clicks,actions'))
          const totalJ = await totalR.json()
          if (totalJ.error) throw new Error(totalJ.error.message)
          const t = (totalJ.data || [])[0] || {}
          sum.spend += Number(t.spend) || 0
          sum.impressions += Number(t.impressions) || 0
          sum.clicks += Number(t.clicks) || 0
          sum.reach += Number(t.reach) || 0 // approx: reach can't truly sum across campaigns
          sum.linkClicks += Number(t.inline_link_clicks) || 0
          sum.landingPageViews += Number((t.actions || []).find((a) => a.action_type === 'landing_page_view')?.value) || 0
          // Daily spend for the chart — bounded to the range (or last 30d for
          // all-time so the X-axis stays readable).
          const dayR = await fetch(insightsUrl(base, 'spend', { time_increment: '1', ...(hasRange ? {} : { date_preset: 'last_30d' }) }))
          const dayJ = await dayR.json()
          for (const d of (dayJ.data || [])) {
            dailyMap.set(d.date_start, (dailyMap.get(d.date_start) || 0) + (Number(d.spend) || 0))
          }
          liveOk += 1
          } catch (e) { liveErr = liveErr || e }
        }
        if (!liveOk && liveErr) throw liveErr
      }
      let daily = [...dailyMap.entries()].sort((a, b) => a[0].localeCompare(b[0]))
        .map(([d, a]) => ({ d, a }))   // keep full precision — the CPL chart needs it
      // Meta omits zero-spend days — pad the requested range with ₹0 points so a
      // "last 7 days" chart always shows all 7 days (capped to sane ranges).
      if (hasRange) {
        const start = new Date(`${from}T00:00:00`)
        const end = new Date(`${to}T00:00:00`)
        const span = Math.round((end - start) / 86400000) + 1
        if (span > 0 && span <= 120) {
          const have = new Map(daily.map((p) => [p.d, p.a]))
          const out = []
          for (let i = 0; i < span; i++) {
            const d = new Date(start); d.setDate(start.getDate() + i)
            const k = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
            out.push({ d: k, a: have.get(k) || 0 })
          }
          daily = out
        }
      }
      // Per-day ONLINE ORDERS for the same range/scope, so each point carries its
      // own CPL. CPL here is spend ÷ online orders (the paid ₹50/₹199 registration
      // IS the acquisition) — not spend ÷ registered leads. Same tier + no-test
      // rules as the totals, so the daily numbers reconcile with the headline.
      if (hasRange && daily.length) {
        try {
          const dayOrders = await query(
            `WITH ${PAID_ORDERS_CTE}
             SELECT to_char((order_at AT TIME ZONE 'Asia/Kolkata')::date,'YYYY-MM-DD') d, COUNT(*) n
               FROM paid_orders WHERE ${and(tier, notTest, codePred, istRange('order_at'))}
              GROUP BY 1`, p)
          const lm = new Map(dayOrders.rows.map((r) => [r.d, Number(r.n)]))
          // Per-day REGISTERED leads (by IST registration date) so the Business
          // Metrics "Leads" line is real, not synthetic.
          const dayLeads = await query(
            `SELECT to_char((registered_at AT TIME ZONE 'Asia/Kolkata')::date,'YYYY-MM-DD') d, COUNT(*) n
               FROM leads WHERE ${and(tier, notTest, istRange('registered_at'))}
              GROUP BY 1`, p)
          const rlm = new Map(dayLeads.rows.map((r) => [r.d, Number(r.n)]))
          daily = daily.map((pt) => {
            const l = lm.get(pt.d) || 0
            return { ...pt, l, regLeads: rlm.get(pt.d) || 0, cpl: l ? pt.a / l : 0 }
          })
        } catch { /* leave spend-only points */ }
      }
      meta = {
        spend: sum.spend,
        impressions: sum.impressions,
        clicks: sum.clicks,
        linkClicks: sum.linkClicks,
        landingPageViews: sum.landingPageViews,
        cpc: sum.clicks ? sum.spend / sum.clicks : 0,
        cpm: sum.impressions ? (sum.spend / sum.impressions) * 1000 : 0,
        ctr: sum.impressions ? (sum.clicks / sum.impressions) * 100 : 0,
        reach: sum.reach,
        daily,
        scoped: campIds.length ? campIds.length : 0, // how many campaigns fed this
      }
    } catch (e) {
      metaError = String(e.message || e)
    }
  }
  return { meta, metaError }
  })())

  // Total leads / Payment success / Payment failed / Order created exactly as the
  // Lead registry counts them (every checkout visit, duplicates and uploaded /
  // incoming leads included), so Analytics, the Sales Board and the registry match.
  const visitsP = early(registryVisitCounts(req, { from: hasRange ? from : null, to: hasRange ? to : null, codes: codeList }))

  // ---- Results, assembled in the same order as before ----
  const [leadsQ, onlineQ, offlineQ] = await baseP // eslint-disable-line no-unused-vars
  const leads = Number(leadsQ.rows[0].n)
  const offlineOrders = Number(offlineQ.rows[0].n)
  const cards = (await cardsP).rows[0]
  let paidOrders = 0
  if (poP) paidOrders = (await poP).rows[0].n
  cards.paidOrders = paidOrders
  const onlineOrders = paidOrders
  const ev = await evP
  Object.assign(cards, {
    apptFixed: ev.rows[0].apptFixed, consultDone: ev.rows[0].consultDone, consultConv: ev.rows[0].consultConv,
    conversions: ev.rows[0].conversions, revenue: Number(ev.rows[0].revenue) || 0, basis,
  })
  cards.notContacted = cards.untouched
  if (naP) { try { cards.notContacted = (await naP).rows[0].n } catch { /* keep the distinct-lead untouched fallback */ } }
  cards.untouched24h = cards.untouched
  if (u24P) { try { cards.untouched24h = (await u24P).rows[0].n } catch { /* keep the distinct-lead untouched fallback */ } }
  const { meta, metaError } = await metaP
  // CPL = spend ÷ ONLINE ORDERS. In this funnel the paid ₹50/₹199 registration is
  // the acquisition, so an order — not a bare registration — is the "lead" being
  // bought. (Offline orders are booked by setters after the fact, not by the ad.)
  // CPL = spend ÷ PAYMENT SUCCESS (paid orders, registry rule) — same on every page.
  const cpl = meta && onlineOrders ? meta.spend / onlineOrders : null
  const visits = await visitsP
  return { leads, onlineOrders, offlineOrders, cpl, meta, metaError, cards, visits }
}

// ---- Meta ad-daily fact table + sync ---------------------------------------
// One row per AD per DAY (spend/impressions/clicks/reach + campaign/adset ids &
// names), pulled from Meta scoped to ONLY the campaigns mapped in Settings. A
// 10-minute cron refreshes today (past days are already frozen), so every view —
// including CUSTOM date ranges — aggregates instantly from the DB with no live
// Meta round-trip. Add/remove a campaign in Settings and the next sync follows it.
//
// Runs ONCE per server process (2026-11-15 speed fix): it used to run on every
// Analytics / Best Ads request and 48× per snapshot cycle — ~17 statements each,
// the ALTER TABLEs taking a brief exclusive lock on meta_ad_daily that queued
// every reader behind it. A failure clears the memo so the next call retries.
let _metaAdDailyReady = null
function ensureMetaAdDaily() {
  if (!_metaAdDailyReady) {
    _metaAdDailyReady = ensureMetaAdDailyOnce().catch((e) => { _metaAdDailyReady = null; throw e })
  }
  return _metaAdDailyReady
}
async function ensureMetaAdDailyOnce() {
  await query(`CREATE TABLE IF NOT EXISTS meta_ad_daily (
    ad_id TEXT NOT NULL,
    day DATE NOT NULL,
    ad_name TEXT,
    adset_id TEXT,
    adset_name TEXT,
    campaign_id TEXT,
    campaign_name TEXT,
    spend NUMERIC DEFAULT 0,
    impressions BIGINT DEFAULT 0,
    clicks BIGINT DEFAULT 0,
    reach BIGINT DEFAULT 0,
    link_clicks BIGINT DEFAULT 0,
    landing_page_views BIGINT DEFAULT 0,
    video_3s BIGINT DEFAULT 0,
    video_thruplay BIGINT DEFAULT 0,
    updated_at TIMESTAMPTZ DEFAULT now(),
    PRIMARY KEY (ad_id, day)
  )`)
  // Migrate existing tables — inline_link_clicks + landing_page_view (from Meta
  // actions) were added after the table already existed on prod.
  await query(`ALTER TABLE meta_ad_daily ADD COLUMN IF NOT EXISTS link_clicks BIGINT DEFAULT 0`)
  await query(`ALTER TABLE meta_ad_daily ADD COLUMN IF NOT EXISTS landing_page_views BIGINT DEFAULT 0`)
  // Video engagement — 3-second video plays and ThruPlays, for Hook/Hold rates.
  await query(`ALTER TABLE meta_ad_daily ADD COLUMN IF NOT EXISTS video_3s BIGINT DEFAULT 0`)
  await query(`ALTER TABLE meta_ad_daily ADD COLUMN IF NOT EXISTS video_thruplay BIGINT DEFAULT 0`)
  await query(`CREATE INDEX IF NOT EXISTS meta_ad_daily_camp_day ON meta_ad_daily (campaign_id, day)`)
  // Ad Farmer reads its Meta numbers from here too (one sync for the whole app),
  // so the fields it uses are kept as well. NULL = "Meta didn't say" (rows from
  // before these existed, or a call that fell back to the base fields) — never 0.
  for (const col of ['video_views_3s', 'video_p25', 'video_p50', 'video_p75', 'video_p100', 'conversations', 'purchases']) {
    await query(`ALTER TABLE meta_ad_daily ADD COLUMN IF NOT EXISTS ${col} BIGINT`)
  }
  await query(`ALTER TABLE meta_ad_daily ADD COLUMN IF NOT EXISTS purchase_value NUMERIC`)
  // Latest raw Meta objects per ad / ad set (status, creative, budget), stored
  // as Meta sent them so Ad Farmer shapes them with its own code.
  await query(`CREATE TABLE IF NOT EXISTS meta_ads (
    ad_id TEXT PRIMARY KEY, campaign_id TEXT, adset_id TEXT,
    data JSONB NOT NULL, updated_at TIMESTAMPTZ DEFAULT now())`)
  await query(`CREATE TABLE IF NOT EXISTS meta_adsets (
    adset_id TEXT PRIMARY KEY, campaign_id TEXT,
    data JSONB NOT NULL, updated_at TIMESTAMPTZ DEFAULT now())`)
}

// Meta field lists for the shared sync. RICH adds what Ad Farmer reads; if Meta
// refuses it (one bad field fails the whole call) the sync repeats with BASE, so
// the spend pipeline never goes down for the sake of extras.
const META_INSIGHT_BASE = 'ad_id,ad_name,adset_id,adset_name,campaign_id,campaign_name,spend,impressions,clicks,reach,inline_link_clicks,actions,video_play_actions,video_thruplay_watched_actions'
const META_INSIGHT_RICH = `${META_INSIGHT_BASE},action_values,video_p25_watched_actions,video_p50_watched_actions,video_p75_watched_actions,video_p100_watched_actions`
const META_AD_FIELDS = 'id,name,effective_status,created_time,adset_id,campaign_id,creative{id,body,title,video_id,thumbnail_url,image_url,object_story_spec}'
const META_AD_FIELDS_PLAIN = 'id,name,effective_status,created_time,adset_id,campaign_id'
const META_ADSET_FIELDS = 'id,name,daily_budget,lifetime_budget,effective_status,optimization_goal,destination_type,campaign_id'

// Follow a Graph listing's paging to the end (capped). Throws Meta's own message.
async function metaPages(url, cap = 50) {
  const out = []
  for (let guard = 0; guard < cap && url; guard++) {
    const j = await (await fetch(url)).json()
    if (j.error) throw new Error(j.error.message)
    out.push(...(j.data || []))
    url = j.paging?.next ? new URL(j.paging.next) : null
  }
  return out
}

// Every campaign id mapped to ANY funnel in Settings (deduped). This is the
// single source of truth for "which campaigns count" — the sync, the dashboard
// and the report all read it, so changing the Meta Campaigns cards changes
// everything at once.
async function allConfiguredCampaignIds() {
  try {
    const map = JSON.parse((await getSettingRaw('meta_running_campaigns')) || '{}')
    return [...new Set(Object.values(map).flat().filter(Boolean).map(String))]
  } catch { return [] }
}
// Campaign ids for a funnel view from the Settings map: 'all' = union of every funnel's; a comma list (the Analytics multi-select,
// e.g. "199,incoming") = the union of the picked funnels' campaigns (a funnel with no campaigns, like incoming, adds none).
function campaignIdsForFunnels(map, funnelKey) {
  const parts = String(funnelKey || 'all').toLowerCase().split(',').map((x) => x.trim()).filter(Boolean)
  if (!parts.length || parts.includes('all')) return [...new Set(Object.values(map).flat().filter(Boolean).map(String))]
  const out = new Set()
  for (const k of parts) if (k !== 'paid') for (const id of (Array.isArray(map[k]) ? map[k] : [])) if (id) out.add(String(id))
  return [...out]
}
async function funnelCampaignIds(funnelKey) {
  try {
    return campaignIdsForFunnels(JSON.parse((await getSettingRaw('meta_running_campaigns')) || '{}'), funnelKey)
  } catch { return [] }
}

// Pull per-ad-per-day insights for the configured campaigns and upsert them.
// sinceDays: how many days back to fetch (1 = today only for the 10-min cron;
// a bigger number on boot to backfill history). Runs per campaign so scoping is
// exact and a single campaign's failure doesn't sink the whole sync.
export async function refreshMetaAdDaily({ sinceDays = 1 } = {}) {
  const token = process.env.META_ACCESS_TOKEN || process.env.META_SYSTEM_ACCESS_TOKEN
  if (!token) return { skipped: 'no token' }
  await ensureMetaAdDaily()
  const campIds = await allConfiguredCampaignIds()
  if (!campIds.length) return { skipped: 'no campaigns configured' }

  const V = 'v19.0'
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date())
  const since = (() => {
    const [y, m, d] = today.split('-').map(Number)
    const s = new Date(Date.UTC(y, m - 1, d)); s.setUTCDate(s.getUTCDate() - Math.max(0, sinceDays - 1))
    const p = (n) => String(n).padStart(2, '0')
    return `${s.getUTCFullYear()}-${p(s.getUTCMonth() + 1)}-${p(s.getUTCDate())}`
  })()

  let ads = 0, rows = 0, failed = 0, facts = 0
  const metaUrl = (ver, id, edge, fields, limit, tok) => {
    const u = new URL(`https://graph.facebook.com/${ver}/${id}/${edge}`)
    u.searchParams.set('fields', fields); u.searchParams.set('limit', String(limit)); u.searchParams.set('access_token', tok)
    return u
  }
  for (const cid of campIds) {
    try {
      let url = new URL(`https://graph.facebook.com/${V}/${cid}/insights`)
      url.searchParams.set('level', 'ad')
      url.searchParams.set('time_increment', '1')
      url.searchParams.set('fields', META_INSIGHT_RICH)
      url.searchParams.set('time_range', JSON.stringify({ since, until: today }))
      url.searchParams.set('limit', '500')
      url.searchParams.set('access_token', token)
      let insightRows
      try {
        insightRows = await metaPages(url)
      } catch (e) {
        // The extras were refused — the base fields are the spend pipeline.
        console.warn(`[meta-sync] rich fields refused for ${cid} (${e.message}); retrying base fields`)
        url.searchParams.set('fields', META_INSIGHT_BASE)
        insightRows = await metaPages(url)
      }
      {
        const actOf = (arr, type) => { const v = (arr || []).find((a) => a.action_type === type)?.value; return v == null ? 0 : Number(v) || 0 }
        const firstOf = (arr) => (arr ? Number(arr[0]?.value) || 0 : null)
        for (const r of insightRows) {
          if (!r.ad_id || !r.date_start) continue
          // Landing page views live inside the `actions` array as a named action.
          const lpv = Number((r.actions || []).find((a) => a.action_type === 'landing_page_view')?.value) || 0
          const linkClicks = Number(r.inline_link_clicks) || 0
          // Video engagement for Hook/Hold: 3-second plays and ThruPlays. Meta
          // returns each as an array of {action_type,value}; the total lives on the
          // 'video_view' row.
          const v3s = Number((r.video_play_actions || []).find((a) => a.action_type === 'video_view')?.value) || 0
          const vtp = Number((r.video_thruplay_watched_actions || []).find((a) => a.action_type === 'video_view')?.value) || 0
          // Ad Farmer's extras (null when Meta didn't send the field at all).
          const acts = r.actions
          const extra = [
            acts ? actOf(acts, 'video_view') : null,
            firstOf(r.video_p25_watched_actions), firstOf(r.video_p50_watched_actions),
            firstOf(r.video_p75_watched_actions), firstOf(r.video_p100_watched_actions),
            acts ? Math.max(actOf(acts, 'onsite_conversion.messaging_conversation_started_7d'),
              actOf(acts, 'onsite_conversion.total_messaging_connection'),
              actOf(acts, 'onsite_conversion.messaging_first_reply')) : null,
            acts ? actOf(acts, 'omni_purchase') : null,
            r.action_values ? actOf(r.action_values, 'omni_purchase') : null,
          ]
          await query(
            `INSERT INTO meta_ad_daily (ad_id, day, ad_name, adset_id, adset_name, campaign_id, campaign_name, spend, impressions, clicks, reach, link_clicks, landing_page_views, video_3s, video_thruplay,
                video_views_3s, video_p25, video_p50, video_p75, video_p100, conversations, purchases, purchase_value, updated_at)
             VALUES ($1,$2::date,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23, now())
             ON CONFLICT (ad_id, day) DO UPDATE SET
               ad_name=EXCLUDED.ad_name, adset_id=EXCLUDED.adset_id, adset_name=EXCLUDED.adset_name,
               campaign_id=EXCLUDED.campaign_id, campaign_name=EXCLUDED.campaign_name,
               spend=EXCLUDED.spend, impressions=EXCLUDED.impressions, clicks=EXCLUDED.clicks,
               reach=EXCLUDED.reach, link_clicks=EXCLUDED.link_clicks,
               landing_page_views=EXCLUDED.landing_page_views,
               video_3s=EXCLUDED.video_3s, video_thruplay=EXCLUDED.video_thruplay,
               video_views_3s=COALESCE(EXCLUDED.video_views_3s, meta_ad_daily.video_views_3s),
               video_p25=COALESCE(EXCLUDED.video_p25, meta_ad_daily.video_p25),
               video_p50=COALESCE(EXCLUDED.video_p50, meta_ad_daily.video_p50),
               video_p75=COALESCE(EXCLUDED.video_p75, meta_ad_daily.video_p75),
               video_p100=COALESCE(EXCLUDED.video_p100, meta_ad_daily.video_p100),
               conversations=COALESCE(EXCLUDED.conversations, meta_ad_daily.conversations),
               purchases=COALESCE(EXCLUDED.purchases, meta_ad_daily.purchases),
               purchase_value=COALESCE(EXCLUDED.purchase_value, meta_ad_daily.purchase_value),
               updated_at=now()`,
            [String(r.ad_id), r.date_start, r.ad_name || null, r.adset_id || null, r.adset_name || null,
              String(r.campaign_id || cid), r.campaign_name || null,
              Number(r.spend) || 0, Number(r.impressions) || 0, Number(r.clicks) || 0, Number(r.reach) || 0,
              linkClicks, lpv, v3s, vtp, ...extra])
          rows++
        }
      }
      // Ad status + creative and ad-set budgets, for Ad Farmer (Live only,
      // Playbook decisions, Ads library stills, Budget). Best-effort: a refusal
      // here never costs the spend rows above. jsonb || keeps the last creative
      // when Meta answers with names and statuses only (rate-limited).
      try {
        let list
        try {
          list = await metaPages(metaUrl(V, cid, 'ads', META_AD_FIELDS, 100, token))
        } catch {
          list = await metaPages(metaUrl(V, cid, 'ads', META_AD_FIELDS_PLAIN, 500, token))
        }
        for (const a of list) {
          await query(
            `INSERT INTO meta_ads (ad_id, campaign_id, adset_id, data, updated_at) VALUES ($1,$2,$3,$4::jsonb, now())
             ON CONFLICT (ad_id) DO UPDATE SET campaign_id=EXCLUDED.campaign_id, adset_id=EXCLUDED.adset_id,
               data = meta_ads.data || EXCLUDED.data, updated_at=now()`,
            [String(a.id), String(a.campaign_id || cid), a.adset_id ? String(a.adset_id) : null, JSON.stringify(a)])
        }
        const sets = await metaPages(metaUrl(V, cid, 'adsets', META_ADSET_FIELDS, 500, token))
        for (const st of sets) {
          await query(
            `INSERT INTO meta_adsets (adset_id, campaign_id, data, updated_at) VALUES ($1,$2,$3::jsonb, now())
             ON CONFLICT (adset_id) DO UPDATE SET campaign_id=EXCLUDED.campaign_id, data=EXCLUDED.data, updated_at=now()`,
            [String(st.id), String(st.campaign_id || cid), JSON.stringify(st)])
        }
        facts += list.length
      } catch (e) {
        console.warn(`[meta-sync] ad statuses/budgets for ${cid} not read: ${e.message}`)
      }
      ads++
    } catch (e) {
      failed++
      // eslint-disable-next-line no-console
      console.error(`[meta-sync] campaign ${cid} failed:`, e.message)
    }
  }
  return { campaigns: campIds.length, ok: ads, failed, rows, adFacts: facts }
}

// Read spend/impressions/clicks/reach + daily spend for a set of campaigns and a
// date range straight from the fact table. Returns { rows:0 } when nothing is
// cached yet, so the dashboard can fall back to a live Meta call.
async function metaFactRows({ campIds, from, to, hasRange }) {
  if (!campIds || !campIds.length) return { rows: 0 }
  const conds = ['campaign_id = ANY($1)']
  const params = [campIds]
  if (hasRange) { params.push(from, to); conds.push('day >= $2::date AND day <= $3::date') }
  const t = (await query(
    `SELECT COUNT(*)::int rows, COALESCE(SUM(spend),0) spend, COALESCE(SUM(impressions),0) impressions,
            COALESCE(SUM(clicks),0) clicks, COALESCE(SUM(reach),0) reach,
            COALESCE(SUM(link_clicks),0) link_clicks, COALESCE(SUM(landing_page_views),0) landing_page_views
       FROM meta_ad_daily WHERE ${conds.join(' AND ')}`, params)).rows[0]
  if (!t || !t.rows) return { rows: 0 }
  // Daily spend — the requested range, or the last 30 days for an all-time view
  // (keeps the chart X-axis readable), mirroring the old live behaviour.
  const dConds = ['campaign_id = ANY($1)']
  const dp = [campIds]
  if (hasRange) { dp.push(from, to); dConds.push('day >= $2::date AND day <= $3::date') }
  else dConds.push("day >= (CURRENT_DATE - INTERVAL '30 days')")
  const daily = await query(
    `SELECT to_char(day,'YYYY-MM-DD') d, COALESCE(SUM(spend),0) a
       FROM meta_ad_daily WHERE ${dConds.join(' AND ')} GROUP BY 1 ORDER BY 1`, dp)
  return {
    rows: t.rows,
    spend: Number(t.spend), impressions: Number(t.impressions), clicks: Number(t.clicks), reach: Number(t.reach),
    linkClicks: Number(t.link_clicks), landingPageViews: Number(t.landing_page_views),
    dailyMap: new Map(daily.rows.map((r) => [r.d, Number(r.a)])),
  }
}

// ---- View snapshots (make preset views load with ZERO wait) ----------------
// The prod DB is remote, so even the fast fact-table queries cost several network
// round-trips per request (~0.7-1s). To make the pages appear INSTANTLY, the
// 10-minute cron precomputes the full dashboard + comparison payloads for every
// preset range × funnel and keeps them in memory (mirrored to `settings` for a
// warm restart). A preset request then returns a single in-memory object — no DB
// round-trips at all. Custom date ranges (which can't be enumerated) still
// compute live.
const _viewSnap = new Map() // key -> payload
function getViewSnapshot(key) { return _viewSnap.get(key) || null }
// A sale approved / a refund settled changes the numbers inside every snapshot (2026-11-30: the
// Sales Board read 243 while Fixed Appointments read 247 — four sales approved three minutes
// after the 9:21 build). So an approval DROPS the snapshots: preset views compute live until the
// next 10-minute build stores fresh ones. `_snapGen` stops a build that was already running from
// swapping its older numbers back in. The tiny 'view_snapshots_dropped_at' setting tells a dev
// Mac (which reads production's copy) to drop its copy too, within a minute.
let _snapGen = 0
let _dropSeen = ''
export async function dropViewSnapshots() {
  _snapGen += 1
  _viewSnap.clear()
  _dropSeen = new Date().toISOString()
  try { await setSettingRaw('view_snapshots_dropped_at', _dropSeen) } catch { /* memory copy is already gone */ }
}
// Dev Mac: every minute, drop the copy read from production when an approval happened since.
export async function checkViewSnapshotsDropped() {
  try {
    const at = String((await getSettingRaw('view_snapshots_dropped_at')) || '')
    if (at && at !== _dropSeen) { _dropSeen = at; _viewSnap.clear() }
  } catch { /* keep serving what we have */ }
}
// True when a query param carries a real value ('level1', ['level2'], 'a,b') —
// '' / [] / ' , ' count as "not filtered".
function hasQueryValue(v) {
  return [].concat(v ?? []).some((x) => String(x).split(',').some((s) => s.trim()))
}

function _istToday() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date())
}
// True when the requested range is exactly "today" (IST) — those views compute
// live instead of serving the ≤10-min-old snapshot, so they track the live Leads.
function _isTodayRange(from, to) {
  const t = _istToday()
  return _ymd(from) === t && _ymd(to) === t
}
function _presetRange(range) {
  const pad = (n) => String(n).padStart(2, '0')
  const today = _istToday()
  const [y, m, d] = today.split('-').map(Number)
  if (range === 'today') return { from: today, to: today }
  if (range === 'month') return { from: `${y}-${pad(m)}-01`, to: today }
  if (range === 'week') {
    const s = new Date(Date.UTC(y, m - 1, d)); s.setUTCDate(s.getUTCDate() - 6)
    return { from: `${s.getUTCFullYear()}-${pad(s.getUTCMonth() + 1)}-${pad(s.getUTCDate())}`, to: today }
  }
  return { from: '', to: '' } // 'all'
}
const SNAP_FUNNELS = ['all', '199', '199-mnj', '50', '50-organic', 'free']
const SNAP_RANGES = ['today', 'week', 'month', 'all']

// Load the last persisted snapshot into memory at boot, so a freshly-restarted
// server serves instantly from the previous cycle's data instead of computing
// live until the first cron run finishes.
export async function loadViewSnapshotsFromDb() {
  try {
    const blob = JSON.parse((await getSettingRaw('view_snapshots')) || '{}')
    // Built before the last approval → its numbers are old; leave the views live.
    const dropped = String((await getSettingRaw('view_snapshots_dropped_at')) || '')
    if (dropped) _dropSeen = dropped
    if (dropped && !(String(blob.at || '') > dropped)) { _viewSnap.clear(); return { loaded: 0, stale: true } }
    for (const [k, v] of Object.entries(blob.entries || {})) _viewSnap.set(k, v)
    return { loaded: Object.keys(blob.entries || {}).length }
  } catch { return { loaded: 0 } }
}

// Cron worker: recompute every preset dashboard + comparison and swap them in
// atomically. Runs after the Meta sync so it uses fresh fact-table spend.
export async function computeViewSnapshots() {
  const gen = _snapGen
  const next = new Map()
  for (const range of SNAP_RANGES) {
    const { from, to } = _presetRange(range)
    for (const funnel of SNAP_FUNNELS) {
      try {
        const d = await computeMarketingDashboard({ query: { funnel, from, to } })
        next.set(`md|${funnel}|${from}|${to}`, d)
      } catch (e) { /* keep prior */ if (_viewSnap.has(`md|${funnel}|${from}|${to}`)) next.set(`md|${funnel}|${from}|${to}`, _viewSnap.get(`md|${funnel}|${from}|${to}`)) }
      try {
        const r = await computeAdsReport({ funnel, from, to })
        next.set(`ads|${funnel}|${from}|${to}`, r)
      } catch (e) { if (_viewSnap.has(`ads|${funnel}|${from}|${to}`)) next.set(`ads|${funnel}|${from}|${to}`, _viewSnap.get(`ads|${funnel}|${from}|${to}`)) }
      try {
        const b = await computeBestAds({ funnel, from, to })
        next.set(`best|${funnel}|${from}|${to}`, b)
      } catch (e) { if (_viewSnap.has(`best|${funnel}|${from}|${to}`)) next.set(`best|${funnel}|${from}|${to}`, _viewSnap.get(`best|${funnel}|${from}|${to}`)) }
      // The Sales Board / Analytics sales numbers (unfiltered view only — see
      // salesSnapshotFor). Not for "today", which is always served live.
      const sdKey = `sd|${funnel}|${from}|${to}`
      if (range !== 'today') {
        try {
          next.set(sdKey, await salesDashboardData({ query: { funnel, from, to, batch: 'all' } }))
        } catch (e) { if (_viewSnap.has(sdKey)) next.set(sdKey, _viewSnap.get(sdKey)) }
      }
    }
    try {
      const c = await computeFunnelComparison({ from, to })
      next.set(`cmp|${from}|${to}`, c)
    } catch (e) { if (_viewSnap.has(`cmp|${from}|${to}`)) next.set(`cmp|${from}|${to}`, _viewSnap.get(`cmp|${from}|${to}`)) }
  }
  // A sale was approved while this ran — part of `next` is older than that. Keep serving live;
  // the next 10-minute build stores fresh snapshots.
  if (gen !== _snapGen) return { keys: 0, skipped: 'a sale was approved during the build' }
  _viewSnap.clear()
  for (const [k, v] of next) _viewSnap.set(k, v)
  try { await setSettingRaw('view_snapshots', JSON.stringify({ at: new Date().toISOString(), entries: Object.fromEntries(next) })) } catch { /* memory copy still serves */ }
  return { keys: next.size }
}

adminRouter.get('/marketing-dashboard', ah(async (req, res) => {
  // Instant path: a preset range hits the in-memory snapshot (no DB round-trip).
  // Custom dates fall through to a live compute (Meta still from the fact table).
  const funnel = String(req.query?.funnel || 'all').toLowerCase()
  const key = `md|${funnel}|${_ymd(req.query?.from) || ''}|${_ymd(req.query?.to) || ''}`
  // A payment-state filter (pay=paySuccess|payFailed|orderCreated) isn't captured
  // by the snapshot key, so it must always compute live.
  const payFiltered = ['paySuccess', 'payFailed', 'orderCreated', 'paidLeads', 'freeLeads'].includes(String(req.query?.pay || ''))
    || Boolean(req.query?.campaign) || Boolean(req.query?.adCode) || Boolean(req.query?.adId)
    || basisOf(req) === 'appt' // snapshots are computed on the default 'activity' basis
    // The Level toggle (All · L1 · L2) isn't in the snapshot either — without this a
    // preset range answered L1/L2 with the all-levels numbers (found 2026-11-15).
    || hasQueryValue(req.query?.level)
  const snap = getViewSnapshot(key)
  // "Today" is served LIVE (never the ≤10-min-old snapshot) so it matches the
  // live Leads registry to the second.
  if (snap && !payFiltered && !_isTodayRange(req.query?.from, req.query?.to)) return res.json(snap)
  res.json(await computeMarketingDashboard(req))
}))

// ---- Marketing → Analytics: "Where the leads are now" + "Audience" (2026-11-16) ----
// The opt-ins of the picked funnel(s) + dates (registered in the IST range, the
// same marketing scope as Analytics, tests out), one compact row each. The page
// groups them into the cards (age … funnel) with the Sales Board's own band
// rules, so the server only hands over facts:
//   [phone, name, registered_at, paid, converted, funnelKey, status,
//    age, gender, sugar, profession, location, adNo, booked, consulted, amount, offline]
// paid = Payment success (the "Leads" of CPL); everyone else is a free lead.
// converted = converted IN THE DATES, by the coach's payment date (2026-11-24) —
// the funnel's Conversions rule; such leads are on the card even when they
// registered earlier. A lead that converted after the dates shows its other state.
// status = where the lead is now, first match wins: converted · booked (a
// completed booking call) · call back · not interested · not picking · talked
// (any call activity) · not called.
// Where a lead is NOW — one key per lead, first match wins (the user's list,
// 2026-11-24). `conv` = the SQL that says "converted" for the caller (Analytics
// passes converted-IN-THE-DATES so the Converted count matches the funnel; a lead
// converted after the dates then reads as Coach follow-up, where it stood).
//   refunded · converted · approval (coach Paid, admin not yet) · coachfu (1:1
//   done, coach Follow up / no result yet) · notconv (coach Not paid) · noshow ·
//   cancelled · booked (waiting for the 1:1) · callback · notbooked · notpick ·
//   incomplete (Incomplete, or called with no form saved) · notcalled.
// Booking states read the setter's CURRENT booking (CALLER_BOOKED_NOW): a booked
// lead the setter since moved to Not Booked / Call back / DNP shows that instead.
const LEAD_NOW_KEYS = ['refunded', 'converted', 'approval', 'coachfu', 'notconv', 'noshow', 'cancelled', 'booked',
  'callback', 'notbooked', 'notpick', 'incomplete', 'notcalled']
const leadNowStatusSql = (conv = LEAD_CONVERTED) => {
  const done = "leads.hc_status = 'done'"
  const hst = "lower(COALESCE(leads.hc_data->>'status', ''))"
  return `(CASE
    WHEN ${done} AND ${hst} = 'refunded' THEN 'refunded'
    WHEN ${conv} THEN 'converted'
    WHEN ${done} AND ${hst} = 'paid' AND COALESCE(leads.hc_data->>'conv_pending', '') = 'true' THEN 'approval'
    WHEN ${done} AND ${hst} IN ('follow up', 'paid') THEN 'coachfu'
    WHEN ${done} AND COALESCE(leads.hc_data->>'showup', '') <> 'false' THEN 'notconv'
    WHEN ${CALLER_BOOKED_NOW} THEN (CASE ${CALLER_APPT_LABEL}
      WHEN 'no_show' THEN 'noshow' WHEN 'cancelled' THEN 'cancelled' WHEN 'showed' THEN 'coachfu' ELSE 'booked' END)
    WHEN leads.last_note_outcome = 'follow_up' THEN 'callback'
    WHEN leads.last_note_outcome = 'not_interested' OR lower(COALESCE(leads.last_note_interested, '')) = 'no'
      OR (leads.completed_at IS NOT NULL AND leads.last_note_outcome = 'completed') THEN 'notbooked'
    WHEN leads.last_note_outcome = 'not_picked' THEN 'notpick'
    WHEN NOT (${noCallActivity('leads.')}) THEN 'incomplete'
    ELSE 'notcalled' END)`
}

// Marketing → Meta Retargeting (the user's call, 2026-11-30): the leads stuck in
// Cancelled (1:1 called off) or Not converted (coach Not paid) whose status has
// not changed for `days` (15) days — the audience to win back with Meta ads.
// "Where the lead is now" is leadNowStatusSql (the Analytics rule), so both pages agree.
// Since when it has stood there:
//   cancelled → the last call note (the Cancel itself is a note; any later note moves the lead out)
//   notconv   → the coach's last 1:1 save (hc_data.saved_at), else the last note / the 1:1
// GET /meta-retargeting?kind=all|cancelled|notconv&days=15&q=&page=1&size=50
//   → { rows, total, counts: { cancelled, notconv }, days }
// GET /meta-retargeting/export?kind=&days=&q=  → the same, every matching row (≤ 20,000), for the
//   page's Export CSV — an /export path, so Audit Logs records it as a download.
const MRT_TS = (col) => `(CASE WHEN COALESCE(${col}, '') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}' THEN (${col})::timestamptz END)`
// Who is on the page: one WITH … f (Cancelled / Not converted, unchanged for $1 days) — the page AND the
// Meta audience sync (lib/meta-audience-sync.js, via metaRetargetLists) read this same rule.
const mrtCte = (search = '') => `
    WITH s AS (
      SELECT leads.phone, leads.name, leads.funnel, leads.landing_page_url, leads.registered_at, leads.paid,
             leads.assigned_user_id, leads.hc_user_id, leads.last_note_outcome,
             leads.hc_data->>'hc_remarks' AS hc_remarks,
             ${leadNowStatusSql()} AS st,
             leads.last_note_at, ${MRT_TS("leads.hc_data->>'saved_at'")} AS hc_saved_at, leads.appt_at
        FROM leads
       WHERE COALESCE(leads.batch_code, '') <> 'TEST' AND COALESCE(leads.source, '') <> 'test'
    ), t AS (
      SELECT s.*, (CASE WHEN s.st = 'cancelled' THEN COALESCE(s.last_note_at, s.registered_at)
                        ELSE COALESCE(s.hc_saved_at, s.last_note_at, s.appt_at, s.registered_at) END) AS since
        FROM s WHERE s.st IN ('cancelled', 'notconv') ${search}
    ), f AS (SELECT * FROM t WHERE t.since <= now() - make_interval(days => $1))`
// Every phone on the page right now, per list → { cancelled: [...], notconv: [...] } (Meta audience sync).
export async function metaRetargetLists(days = 15) {
  const { rows } = await query(`${mrtCte()} SELECT f.st, array_agg(f.phone ORDER BY f.phone) AS phones FROM f GROUP BY f.st`, [days])
  const out = { cancelled: [], notconv: [] }
  for (const r of rows) if (out[r.st]) out[r.st] = r.phones || []
  return out
}
const metaRetargeting = (all) => ah(async (req, res) => {
  if (req.role !== 'admin') return res.status(403).json({ error: 'forbidden' })
  if (req.userId) {
    const p = req.pages
    const ok = (k) => (Array.isArray(p) ? p.includes(k) : Boolean(p && p[k] && p[k].view))
    if (!ok('adfarmer') && !ok('adfarmer:metaretarget')) return res.status(403).json({ error: 'not allowed' })
  }
  const days = Math.min(365, Math.max(1, parseInt(req.query?.days, 10) || 15))
  const kind = ['cancelled', 'notconv'].includes(String(req.query?.kind)) ? String(req.query.kind) : 'all'
  const q = String(req.query?.q || '').trim().slice(0, 80)
  const size = all ? 20000 : Math.min(200, Math.max(10, parseInt(req.query?.size, 10) || 50))
  const page = all ? 1 : Math.max(1, parseInt(req.query?.page, 10) || 1)
  const params = [days]
  const search = q ? `AND (s.phone ILIKE $${params.push(`%${q.replace(/[%_\\]/g, '\\$&')}%`)} OR s.name ILIKE $${params.length})` : ''
  const sql = `${mrtCte(search)}
    SELECT (SELECT json_build_object('cancelled', COUNT(*) FILTER (WHERE st = 'cancelled'),
                                     'notconv', COUNT(*) FILTER (WHERE st = 'notconv')) FROM f) AS counts,
           (SELECT COALESCE(json_agg(r), '[]'::json) FROM (
              SELECT f.phone, f.name, f.funnel, f.landing_page_url, f.registered_at, f.paid, f.st, f.since,
                     floor(EXTRACT(EPOCH FROM now() - f.since) / 86400)::int AS days,
                     su.name AS setter, cu.name AS coach, f.hc_remarks
                FROM f
                LEFT JOIN users su ON su.id = f.assigned_user_id
                LEFT JOIN users cu ON cu.id = f.hc_user_id
               ${kind === 'all' ? '' : `WHERE f.st = '${kind}'`}
               ORDER BY f.since DESC, f.phone
               LIMIT ${size} OFFSET ${(page - 1) * size}) r) AS rows`
  const { rows: [out] } = await query(sql, params)
  const counts = { cancelled: Number(out.counts.cancelled) || 0, notconv: Number(out.counts.notconv) || 0 }
  res.set('Cache-Control', 'no-store')
  // the page's status line: when each list last reached its Meta audience (lib/meta-audience-sync.js)
  const sync = all ? undefined : await metaAudienceSyncStatus().catch(() => null)
  res.json({ rows: out.rows, counts, total: kind === 'all' ? counts.cancelled + counts.notconv : counts[kind], days, page, size, sync })
})
adminRouter.get('/meta-retargeting', metaRetargeting(false))
adminRouter.get('/meta-retargeting/export', metaRetargeting(true))

const MAU_FUNNELS =['free', 'pennovate', 'incoming', 'mdc-camp', 'retargeting', 'spl-webinar', '199-mnj', '199', '50-organic', '50']
const MAU_MAX_ROWS = 20000
const mauMedian = (arr) => {
  const a = arr.filter((x) => Number.isFinite(x)).sort((x, y) => x - y)
  if (!a.length) return null
  const m = Math.floor(a.length / 2)
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2
}
const mauCache = new Map() // `${funnel}|${from}|${to}` → { at, body }
const MAU_CACHE_MS = 5 * 60 * 1000
adminRouter.get('/marketing-audience', ah(async (req, res) => {
  if (req.role !== 'admin') return res.status(403).json({ error: 'forbidden' })
  const funnel = String(req.query?.funnel || 'all').toLowerCase()
  const from = _ymd(req.query?.from)
  const to = _ymd(req.query?.to)
  // Analytics' All / Paid / Free switch (2026-11-24): paidLeads | freeLeads, else everyone.
  const pay = ['paidLeads', 'freeLeads'].includes(String(req.query?.pay || '')) ? String(req.query.pay) : ''
  // The same funnel + dates asked again within 5 minutes gets the kept answer
  // (2026-11-22 speed audit) — Analytics and every reload ask for it.
  const cacheKey = `v2|${funnel}|${from}|${to}|${pay}`
  const kept = mauCache.get(cacheKey)
  if (kept && Date.now() - kept.at < MAU_CACHE_MS) return res.json(kept.body)
  const conds = ["COALESCE(batch_code,'') <> 'TEST'", "COALESCE(source,'') <> 'test'"]
  const tier = tierSql(funnel)
  if (tier) conds.push(`(${tier})`)
  if (pay) conds.push(pay === 'paidLeads' ? LEAD_PAID_LEADS : LEAD_FREE_LEADS)
  const params = []
  const fromRef = from ? `$${params.push(from)}::date` : null
  const toRef = to ? `$${params.push(to)}::date` : null
  const range = (col) => {
    const parts = []
    if (fromRef) parts.push(`${col} >= ${fromRef}`)
    if (toRef) parts.push(`${col} <= ${toRef}`)
    return parts.length ? parts.join(' AND ') : `${col} IS NOT NULL`
  }
  // WHO is on the card (the user's rule, 2026-11-24 — "conversion date only"):
  //   · the opt-ins REGISTERED in the dates (ad-acquired scope), PLUS
  //   · everyone who CONVERTED in the dates — dated by the coach's payment date,
  //     whenever they registered — the exact rule of the funnel's Conversions
  //     (funnelStageSql conv: convertedSql + PD_DATE_SQL), so the two match.
  const regIn = `(${mktScopeFor(funnel)} AND ${range(`(registered_at AT TIME ZONE 'Asia/Kolkata')::date`)})`
  const convIn = `(${convertedSql()} AND ${range(`(${PD_DATE_SQL()})`)})`
  conds.push(`(${regIn} OR ${convIn})`)
  params.push(MAU_MAX_ROWS + 1)
  const fk = `CASE ${[...MAU_FUNNELS, ...customFunnelList().map((f) => f.value)].map((f) => `WHEN ${tierSql(f)} THEN '${f}'`).join(' ')} ELSE 'other' END`
  const { rows } = await query(`
    SELECT leads.phone, leads.name, leads.registered_at,
           ${LEAD_PAY_SUCCESS} AS paid, ${convIn} AS conv, ${fk} AS fk,
           ${bookedSql()} AS booked,
           ${leadNowStatusSql(convIn)} AS now_status,
           NOT (${noCallActivity()}) AS touched,
           last_note_outcome AS outcome, lower(COALESCE(last_note_interested, '')) AS interested,
           LEAST(cf.first_at,
                 (SELECT MIN(n.created_at) FROM call_notes n WHERE n.lead_phone = leads.phone)) AS first_call,
           ${CONV_AT} AS conv_at, ${revenueSql()} AS amount,
           ${consultedSql()} AS consulted, (payment_status = 'manual') AS offline_paid,
           (SELECT p.amount FROM payments p WHERE p.payment_id = leads.rzp_payment_id AND p.amount::numeric < 1000 LIMIT 1) AS reg_fee,
           COALESCE(NULLIF(substring(COALESCE(utm_content,'') from ${AD_CODE_RX}),''),
                    substring(COALESCE(utm_term,'') from ${AD_CODE_RX})) AS ad_code,
           COALESCE(sv.visits, 0)::int AS visits,
           la.age, la.gender, la.sugar, la.profession, la.location
      FROM leads
      LEFT JOIN LATERAL (SELECT ${sdLatestSql} FROM call_notes cn WHERE cn.lead_phone = leads.phone) la ON true
      -- First call + visits worked out ONCE per table and joined (2026-11-22 speed audit):
      -- calls.lead_phone and submissions.phone have no index, so the per-lead
      -- sub-queries scanned both tables once for every lead (~7 s for 2,300 leads).
      LEFT JOIN (SELECT lead_phone, MIN(created_at) AS first_at FROM calls GROUP BY lead_phone) cf
        ON cf.lead_phone = leads.phone
      -- (sv_phone, not phone: bookedSql() reads a bare phone column, which must stay leads.phone.)
      LEFT JOIN (SELECT phone AS sv_phone, COUNT(*) FILTER (WHERE gap IS NULL OR gap > interval '1 hour') AS visits
                   FROM (SELECT phone, created_at - LAG(created_at) OVER (PARTITION BY phone ORDER BY created_at) AS gap
                           FROM submissions) g
                  GROUP BY phone) sv
        ON sv.sv_phone = leads.phone
     WHERE ${conds.join(' AND ')}
     ORDER BY leads.registered_at DESC
     LIMIT $${params.length}`, params)
  const truncated = rows.length > MAU_MAX_ROWS
  const list = truncated ? rows.slice(0, MAU_MAX_ROWS) : rows
  const statusOf = (r) => r.now_status || 'notcalled' // leadNowStatusSql — the 13 states
  const secs = (a, b) => (a && b ? (new Date(a).getTime() - new Date(b).getTime()) / 1000 : NaN)
  // Speed + money, over the paid leads (the ones the setters call) — or, when the
  // Paid / Free switch is on, over exactly the leads picked (so Free shows free leads' speed).
  const paidRows = pay ? list : list.filter((r) => r.paid)
  const firstSecs = paidRows.map((r) => secs(r.first_call, r.registered_at)).filter((s) => s >= 0)
  const convRows = list.filter((r) => r.conv)
  const amounts = convRows.map((r) => Number(r.amount)).filter((n) => Number.isFinite(n) && n > 0)
  const body = {
    total: list.length,
    truncated,
    speed: {
      paid: paidRows.length,
      calledIn1h: firstSecs.filter((s) => s <= 3600).length,
      firstCallSecs: mauMedian(firstSecs),
      daysToConvert: mauMedian(convRows.map((r) => secs(r.conv_at, r.registered_at) / 86400).filter((d) => d >= 0)),
      avgSale: amounts.length ? Math.round(amounts.reduce((a, b) => a + b, 0) / amounts.length) : null,
      repeat: list.filter((r) => r.visits > 1).length,
    },
    // 12-16 (2026-11-16, for the old copy's Audience hover card): ad number,
    // booked (setter's booking call), consultation done, amount, paid offline.
    rows: list.map((r) => [r.phone, r.name || '', r.registered_at, r.paid ? 1 : 0, r.conv ? 1 : 0, r.fk, statusOf(r),
      r.age, r.gender, r.sugar, r.profession, r.location,
      r.ad_code ? Number(r.ad_code) : null, r.booked ? 1 : 0, r.consulted ? 1 : 0,
      Number.isFinite(Number(r.amount)) && Number(r.amount) > 0 ? Number(r.amount) : 0, r.offline_paid ? 1 : 0,
      Number(r.reg_fee) > 0 ? Number(r.reg_fee) : 0]),   // [17] the registration fee actually paid (2026-11-25); a lead whose payment id
      // now points at a programme payment (≥ ₹1,000) gets 0 → the badge just says "Paid"
  }
  if (mauCache.size > 50) mauCache.clear()
  mauCache.set(cacheKey, { at: Date.now(), body })
  res.json(body)
}))

// Resolve missing "Pay phone" values from Razorpay (the contact the customer
// typed during payment). Runs lazily after each Leads load, a few at a time,
// so older payments backfill without blocking the response. Live keys only.
async function backfillPayPhones(rows) {
  try {
    const missing = rows
      .filter((r) => r.paid && !r.payment_phone && (r.rzp_payment_id || r.rzp_order_id))
      .slice(0, 5)
    for (const r of missing) {
      let contact = r.rzp_payment_id ? await paymentContact(r.rzp_payment_id) : null
      if (!contact && r.rzp_order_id) contact = await orderPaymentContact(r.rzp_order_id)
      if (contact) {
        await query(`UPDATE leads SET payment_phone = $2, updated_at = now() WHERE phone = $1`, [
          r.phone,
          String(contact).replace(/\D/g, ''),
        ])
      }
    }
  } catch (e) {
    // eslint-disable-next-line no-console
    console.error('[leads] pay-phone backfill:', e.message)
  }
}

// Per-arrival attribution store (append-only). Every funnel arrival appends a
// row here with ITS OWN utm/landing, so a returning lead's later funnel isn't
// lost to the first-touch COALESCE on `leads`. The Leads registry reads it to
// show each duplicate visit's real funnel. Created lazily, once per process.
let _leadArrivalsReady = null
function ensureLeadArrivals() {
  if (!_leadArrivalsReady) {
    _leadArrivalsReady = (async () => {
      await query(`CREATE TABLE IF NOT EXISTS lead_arrivals (
        id BIGSERIAL PRIMARY KEY,
        phone TEXT NOT NULL,
        arrived_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        funnel TEXT,
        utm_source TEXT, utm_medium TEXT, utm_campaign TEXT, utm_content TEXT, utm_term TEXT,
        fbclid TEXT, gclid TEXT, landing_page_url TEXT )`)
      await query(`CREATE INDEX IF NOT EXISTS lead_arrivals_phone_at ON lead_arrivals (phone, arrived_at)`)
    })().catch((e) => { _leadArrivalsReady = null; throw e })
  }
  return _leadArrivalsReady
}

// CRM table — all leads, newest first.
adminRouter.get(
  '/leads',
  ah(async (req, res) => {
    // funnel = all | paid | free | 50 | 199 — ₹50/₹199 inferred from landing page.
    const tierWhere = leadTierWhere(req)
    // TEST batches (dev "Hari Test" rows etc.) must never appear in the registry
    // or its tiles — same exclusion the dashboard / best-ads / comparison use.
    const NOT_TEST = "COALESCE(batch_code,'') <> 'TEST' AND COALESCE(source,'') <> 'test'"
    // ---- Server-side search / filter / paging -------------------------------
    // OPT-IN: only when ?limit= is supplied. Without it the endpoint still returns
    // the full array, so callers that genuinely need every row (the appointments
    // calendar, journey lookups) keep working untouched.
    const paged = req.query?.limit != null
    const parts = []           // extra WHERE fragments
    const args = []            // their bind values
    const bind = (v) => { args.push(v); return `$${args.length}` }
    const q = String(req.query?.q || '').trim()
    if (q) {
      const byName = `lower(COALESCE(name,'')) LIKE ${bind(`%${q.toLowerCase()}%`)}`
      const digits = q.replace(/\D/g, '')
      // only search the phone when the term actually contains digits
      parts.push(digits
        ? `(${byName} OR regexp_replace(phone,'[^0-9]','','g') LIKE ${bind(`%${digits}%`)})`
        : byName)
    }
    // status buckets — mirror the Leads page tiles exactly. Shared with the
    // Marketing dashboard cards via the LEAD_* constants.
    const ORDER_SQL = LEAD_ORDER_CREATED
    const st = String(req.query?.status || 'all')
    if (st === 'paid') parts.push(LEAD_PAY_SUCCESS)
    else if (st === 'unpaid') parts.push(`NOT ${LEAD_PAY_SUCCESS}`)
    else if (st === 'failed') parts.push(LEAD_PAY_FAILED)
    else if (st === 'order') parts.push(ORDER_SQL)
    else if (st === 'needs-wa') parts.push(`needs_wa IS NOT NULL AND needs_wa <> ''`)
    else if (st === 'hold') parts.push(`slot_status = 'pending'`)
    // Match the Conversion tile's definition exactly (coach-recorded paid too).
    else if (st === 'converted') {
      parts.push(LEAD_CONVERTED)
      // A conversion is LEAD-level, but the paged registry expands duplicates into
      // one row PER VISIT — and a coach conversion dates every visit to the same
      // payment_date — so a converted duplicate lead would appear more than once
      // (its paid visit + an earlier order-created visit). Keep ONE row per phone:
      // the paid visit when there is one, else the latest visit, so each converted
      // lead shows once and reads as its real (paid) state — matching the tile's count.
      if (paged) parts.push(
        `visit_no = (SELECT vv.visit_no FROM lead_rows vv WHERE vv.phone = leads.phone
                      ORDER BY vv.paid DESC NULLS LAST, vv.visit_no DESC LIMIT 1)`,
      )
    }
    // Duplicate = a repeat visit (visit_no > 1). Only the paged registry query has
    // the per-visit `is_duplicate` column, which is where this filter is used.
    else if (st === 'duplicate' && paged) parts.push('is_duplicate')
    // Registration-date filter (IST day boundaries). `day` = one day (legacy);
    // `from`/`to` = an inclusive range, which is what the Leads filter bar sends.
    // Held as templates so it can be rendered TWICE with independent placeholder
    // numbering — the tiles reuse it (they must reflect the chosen period) but
    // not the status/heat/search filters, and they bind their own params.
    const IST = `(registered_at AT TIME ZONE 'Asia/Kolkata')::date`
    // The TILES always date by registration (they show the period's buckets), so
    // dateTpl stays on registered_at. The MAIN list dates the "converted" filter by
    // the CONVERSION date instead, so clicking Conversion shows every lead that
    // CONVERTED in the window (matching the tile's 9), not just those registered in it.
    const mainDateCol = st === 'converted' ? PD_DATE_SQL() : IST
    const dateTpl = []      // [sqlWith%s, value] — for the tiles (registration date)
    const mainDateTpl = []  // for the main list (conversion date when st=converted)
    const day = _ymd(req.query?.day)
    const dFrom = _ymd(req.query?.from)
    const dTo = _ymd(req.query?.to)
    if (day) { dateTpl.push([`${IST} = %s::date`, day]); mainDateTpl.push([`${mainDateCol} = %s::date`, day]) }
    if (dFrom) { dateTpl.push([`${IST} >= %s::date`, dFrom]); mainDateTpl.push([`${mainDateCol} >= %s::date`, dFrom]) }
    if (dTo) { dateTpl.push([`${IST} <= %s::date`, dTo]); mainDateTpl.push([`${mainDateCol} <= %s::date`, dTo]) }
    const dateSqlFrom = (startIdx) => mainDateTpl.map((d, i) => d[0].replace('%s', `$${startIdx + i}`))
    const dateVals = mainDateTpl.map((d) => d[1])
    // render into the main query, continuing its placeholder sequence
    parts.push(...dateSqlFrom(args.length + 1))
    args.push(...dateVals)
    // watch-time heat bucket
    const heat = String(req.query?.heat || 'all')
    const HEAT = {
      superhot: 'COALESCE(watch_percent,0) = 100',
      hot: 'COALESCE(watch_percent,0) >= 75 AND COALESCE(watch_percent,0) < 100',
      warm: 'COALESCE(watch_percent,0) BETWEEN 50 AND 74',
      cold: 'COALESCE(watch_percent,0) BETWEEN 25 AND 49',
      registered: 'COALESCE(watch_percent,0) BETWEEN 0 AND 24',
    }
    if (HEAT[heat]) parts.push(HEAT[heat])
    // Batch filter (exact batch_code) — used by the End to End page's filter bar.
    const batch = String(req.query?.batch || '').trim()
    if (batch) parts.push(`batch_code = ${bind(batch)}`)
    const whereAll = [tierWhere, NOT_TEST, ...parts].filter(Boolean).join(' AND ')
    const whereSql = whereAll ? `WHERE ${whereAll}` : ''
    // Snapshot the WHERE's params BEFORE the paging binds are appended — the
    // COUNT query reuses the filter args and must not receive LIMIT/OFFSET too.
    const filterArgs = [...args]
    let pageTail = ''
    if (paged) {
      const lim = Math.min(500, Math.max(1, Number(req.query.limit) || 50))
      const off = Math.max(0, Number(req.query?.offset) || 0)
      pageTail = `LIMIT ${bind(lim)} OFFSET ${bind(off)}`
    }
    // ---- Option B: one row per ORDER "visit" (paged registry only) -----------
    // A phone's checkouts (submissions) collapse into visits; a gap > 1 HOUR
    // starts a new visit. Visit 1 = the original lead; visit 2+ = a DUPLICATE row.
    // A lead with no checkout stays one row (visit 0). Each row carries ITS visit's
    // payment state, so the status pill, filters, sort and tiles all read per-order.
    // lead_rows is aliased AS leads below, so every bare column + correlated
    // subquery keeps working. Non-paged legacy callers still get one row per lead.
    const VISIT_CTE = REG_VISIT_CTE
    const expand = paged
    // The VISIT_CTE reads lead_arrivals + pennovate_orders; make sure they exist.
    if (expand) await Promise.all([ensureLeadArrivals(), ensurePennovateOrders()]).catch(() => {})
    const leadSrc = expand ? 'lead_rows AS leads' : 'leads'
    const visitCols = expand ? ', visit_no, is_duplicate, visit_count' : ''
    const { rows } = await query(
      `${expand ? VISIT_CTE : ''}
       SELECT phone, name, registered_at, watch_percent, form2_submitted,
              slot_date, slot_time, slot_status, paid, paid_at, needs_wa,
              payment_phone, payment_status, wa_payment, wa_1h_sent, hc_status, hc_data,
              converted, batch_code,
              -- call outcome + coach ownership drive the Fixed Appointments board.
              -- appt_at is the setter-booked 1:1 slot (slot_date/slot_time are the
              -- lead's WEBINAR slot from the funnel — a different thing entirely).
              appt_at, appt_round,
              last_note_outcome, last_note_interested, assigned_user_id, hc_user_id,
              (SELECT name FROM users u WHERE u.id = leads.assigned_user_id) AS setter_name,
              (SELECT name FROM users u WHERE u.id = leads.hc_user_id)       AS coach_name,
              -- when the setter FIRST dialled this lead (falls back to the first
              -- saved call note for pre-telephony leads) — the appointment cards
              -- show how long after arrival that first call happened.
              COALESCE(
                (SELECT MIN(c.created_at) FROM calls c      WHERE c.lead_phone = leads.phone),
                (SELECT MIN(n.created_at) FROM call_notes n WHERE n.lead_phone = leads.phone)
              ) AS first_call_at,
              -- Latest setter note's offline-booking flag ('Yes'/'No'). Drives the
              -- "offline_booked" status pill; "offline_paid" comes from the lead's
              -- payment_status = 'manual' (set when the setter's Offline Paid toggle is on).
              (SELECT n.offline_booking FROM call_notes n
                WHERE n.lead_phone = leads.phone AND n.offline_booking IS NOT NULL
                ORDER BY n.created_at DESC LIMIT 1) AS offline_booking,
              -- RAW lead payment_status (NOT the per-visit override) so an offline
              -- payment (='manual') is detected even when the lead also has an
              -- online order that Option B would otherwise mask.
              (SELECT x.payment_status FROM leads x WHERE x.phone = leads.phone) AS lead_pay_status,
              -- landing_page_url identifies WHICH price funnel the lead came
              -- through (consult.doctorfarmer.org = 199, else 50). The funnel
              -- column only holds paid/free, so it cannot tell the prices apart.
              rzp_payment_id, rzp_order_id, source, source_detail, funnel, landing_page_url,
              -- Latest arrival's landing page → the funnel the lead MOST RECENTLY
              -- came through. leads.landing_page_url is frozen at first touch, so the
              -- Leads list uses this to show the current funnel (and the frozen one
              -- as history). NULL for leads with no captured arrival → UI falls back.
              (SELECT la.landing_page_url FROM lead_arrivals la
                WHERE la.phone = leads.phone ORDER BY la.arrived_at DESC LIMIT 1) AS latest_landing_page_url,
              -- full ad attribution, mirrors the Google Sheet's columns
              utm_source, utm_medium, utm_campaign, utm_content, utm_term, fbclid, gclid${visitCols}
         FROM ${leadSrc}
        ${whereSql}
        -- payment priority first (success → failed → order), newest within each.
        -- ?sort=newest (Marketing Board's Leads view, 2026-11-23): newest first like the Results page.
        ORDER BY ${req.query?.sort === 'newest' ? '' : `(CASE WHEN paid OR payment_status = 'success' THEN 0
                       WHEN payment_status = 'failed' THEN 1 ELSE 2 END) ASC,`}
                 ${req.query?.sort === 'newest' ? 'registered_at DESC' : 'GREATEST(registered_at, COALESCE(paid_at, registered_at)) DESC'},
                 phone ASC
        ${pageTail}`,
      args,
    )
    const shaped = rows.map((r) => ({ ...r, slot_date: r.slot_date ? isoDate(r.slot_date) : null }))
    backfillPayPhones(rows) // fire-and-forget — next refresh shows the numbers
    if (!paged) return res.json(shaped)   // legacy shape for full-list callers
    // Totals + tiles are computed over the WHOLE filtered set, never the page,
    // so the cards stay correct while you page through.
    // Tiles = funnel + DATE only. They're the status buckets themselves, so they
    // must not be narrowed by the status/heat/search filters — but they DO follow
    // the selected period. Placeholders restart at $1 with their own params.
    // Tiles follow the POPULATION being viewed — funnel + date + SEARCH + batch —
    // but NOT the status/heat buckets they themselves represent, so the cards stay
    // switchable when you click one. (Previously they ignored the search too, so a
    // name search filtered the table to 1 row while the cards still counted every
    // lead in the funnel+period.) Own $1.. sequence so placeholders don't collide.
    const tParts = tierWhere ? [tierWhere, NOT_TEST] : [NOT_TEST]
    const tVals = []
    const tBind = (v) => { tVals.push(v); return `$${tVals.length}` }
    if (q) {
      const dg = q.replace(/\D/g, '')
      tParts.push(dg
        ? `(lower(COALESCE(name,'')) LIKE ${tBind(`%${q.toLowerCase()}%`)} OR regexp_replace(phone,'[^0-9]','','g') LIKE ${tBind(`%${dg}%`)})`
        : `lower(COALESCE(name,'')) LIKE ${tBind(`%${q.toLowerCase()}%`)}`)
    }
    if (batch) tParts.push(`batch_code = ${tBind(batch)}`)
    for (const [sqlTpl, val] of dateTpl) tParts.push(sqlTpl.replace('%s', tBind(val)))
    const tileW = tParts.join(' AND ')
    // Conversion tile counts leads CONVERTED by the health coach, dated by the
    // PAYMENT-SUCCESS date (CONV_AT = hc payment_date → paid_at → registration),
    // NOT by registration — so it answers "how many converted on this day". Same
    // funnel + search + batch scope as the other tiles, its own date basis.
    const cParts = [tierWhere, NOT_TEST].filter(Boolean)
    const cVals = []
    const cBind = (v) => { cVals.push(v); return `$${cVals.length}` }
    if (q) {
      const dg = q.replace(/\D/g, '')
      cParts.push(dg
        ? `(lower(COALESCE(name,'')) LIKE ${cBind(`%${q.toLowerCase()}%`)} OR regexp_replace(phone,'[^0-9]','','g') LIKE ${cBind(`%${dg}%`)})`
        : `lower(COALESCE(name,'')) LIKE ${cBind(`%${q.toLowerCase()}%`)}`)
    }
    if (batch) cParts.push(`batch_code = ${cBind(batch)}`)
    if (day) cParts.push(`(${PD_DATE_SQL()}) = ${cBind(day)}::date`)
    if (dFrom) cParts.push(`(${PD_DATE_SQL()}) >= ${cBind(dFrom)}::date`)
    if (dTo) cParts.push(`(${PD_DATE_SQL()}) <= ${cBind(dTo)}::date`)
    cParts.push(LEAD_CONVERTED)
    const convWhere = cParts.join(' AND ')
    const [cnt, stats, convc] = await Promise.all([
      query(`${VISIT_CTE} SELECT COUNT(*) n FROM lead_rows AS leads ${whereSql}`, filterArgs),
      query(
        `${VISIT_CTE} SELECT COUNT(*) total,
                COUNT(*) FILTER (WHERE ${LEAD_PAY_SUCCESS}) paid,
                COUNT(*) FILTER (WHERE ${LEAD_PAY_FAILED}) failed,
                COUNT(*) FILTER (WHERE paid AND (paid_at AT TIME ZONE 'Asia/Kolkata')::date
                                 = (now() AT TIME ZONE 'Asia/Kolkata')::date) paid_today,
                COUNT(*) FILTER (WHERE ${ORDER_SQL}) order_created,
                COUNT(*) FILTER (WHERE is_duplicate) duplicates
           FROM lead_rows AS leads ${tileW ? `WHERE ${tileW}` : ''}`, tVals),
      query(`SELECT COUNT(*) n FROM leads WHERE ${convWhere}`, cVals),
    ])
    res.json({
      rows: shaped,
      total: Number(cnt.rows[0].n),
      stats: {
        total: Number(stats.rows[0].total),
        paid: Number(stats.rows[0].paid),
        failed: Number(stats.rows[0].failed),
        paidToday: Number(stats.rows[0].paid_today),
        orderCreated: Number(stats.rows[0].order_created),
        duplicates: Number(stats.rows[0].duplicates),
        conversions: Number(convc.rows[0].n),
      },
    })
  }),
)

// Bulk-delete leads by phone. Frees any seats they hold/own (back to available)
// so capacity isn't lost, then removes the lead rows.
adminRouter.post(
  '/leads/delete',
  ah(async (req, res) => {
    const phones = Array.isArray(req.body?.phones)
      ? [...new Set(req.body.phones.map((p) => String(p).replace(/\D/g, '')).filter(Boolean))]
      : []
    if (!phones.length) return res.status(400).json({ error: 'phones[] required' })
    await query(
      `UPDATE slots
          SET status = 'available', lead_phone = NULL, held_by_phone = NULL,
              hold_expires_at = NULL, manual = false
        WHERE lead_phone = ANY($1) OR held_by_phone = ANY($1)`,
      [phones],
    )
    const { rowCount } = await query(`DELETE FROM leads WHERE phone = ANY($1)`, [phones])
    res.json({ ok: true, deleted: rowCount })
  }),
)

// Unmatched payments — captured money we couldn't tie to a lead. Ops reviews
// these; > 0 rows means someone paid but isn't booked.
adminRouter.get(
  '/unmatched-payments',
  ah(async (_req, res) => {
    const { rows } = await query(
      `SELECT id, payment_id, order_id, amount, currency, payer_email, payer_phone,
              received_at, resolved
         FROM unmatched_payments
        WHERE resolved = false
        ORDER BY received_at DESC`,
    )
    res.json(rows)
  }),
)

// Double payments — a phone charged more than once. Webhooks retry, writing the
// SAME payment_id repeatedly, so we first collapse to one row per payment_id;
// only 2+ DISTINCT ids means the customer was actually charged twice. Sorted
// tightest-gap first (a few minutes apart = accidental double-tap, the ones that
// usually need a refund; days/weeks apart = a genuine repeat purchase).
adminRouter.get(
  '/double-payments',
  ah(async (req, res) => {
    if (req.role !== 'admin') return res.status(403).json({ error: 'admins only' })
    const { rows } = await query(
      `WITH pay AS (
         SELECT DISTINCT ON (payment_id) payment_id, phone, name, amount, created_at
           FROM payments
          WHERE payment_id IS NOT NULL AND phone IS NOT NULL AND phone <> ''
          ORDER BY payment_id, created_at
       ),
       grp AS (
         SELECT phone,
                count(*)                                       AS times_paid,
                sum(amount)                                    AS total_amount,
                min(created_at)                                AS first_paid,
                max(created_at)                                AS last_paid,
                EXTRACT(EPOCH FROM (max(created_at) - min(created_at)))::bigint AS span_secs,
                max(name)                                      AS pay_name,
                json_agg(json_build_object('payment_id', payment_id, 'amount', amount, 'at', created_at)
                         ORDER BY created_at)                  AS payments
           FROM pay
          GROUP BY phone
         HAVING count(*) > 1
       )
       SELECT g.phone, g.times_paid, g.total_amount, g.first_paid, g.last_paid,
              g.span_secs, g.payments,
              COALESCE(l.name, g.pay_name) AS name,
              CASE WHEN ${SPLWEB_LP('l.landing_page_url')} THEN 'spl-webinar'
                   WHEN l.landing_page_url ILIKE '%consult%' AND l.landing_page_url ILIKE '%myhealthschool%' THEN '199-mnj'
                   WHEN l.landing_page_url ILIKE '%consult%' THEN '199'
                   WHEN ${SQUEEZE199_LP('l.landing_page_url')} THEN '199'
                   WHEN l.funnel = 'free' THEN 'free'
                   WHEN (substring(l.landing_page_url from '^https?://([^/?#]+)') ILIKE '%organic%'
                         OR l.landing_page_url ILIKE '%:6004%') THEN '50-organic'
                   ELSE '50' END AS tier
         FROM grp g
         LEFT JOIN leads l ON l.phone = g.phone
        ORDER BY g.span_secs ASC`,
    )
    res.json({ rows })
  }),
)

// ---- Staff accounts (admin Users page) ----
const hashPassword = (pw) => {
  const salt = crypto.randomBytes(16).toString('hex')
  const hash = crypto.scryptSync(pw, salt, 64).toString('hex')
  return { salt, hash }
}

// shared column list — aliases match the camelCase keys the admin UI uses
const USER_SELECT = `id, name, phone, created_at, role, email, department, manager,
  assistant_manager AS "assistantManager", pages,
  sf_account AS "sfAccount", sf_ext AS "sfExt", sf_agent AS "sfAgent", sf_caller AS "sfCaller",
  is_active AS "isActive", auto_paused_at AS "autoPausedAt", auto_pause_reason AS "autoPauseReason", photo,
  photo_square AS "photoSquare", enabled IS NOT FALSE AS "enabled", seniority`

// A manager can be granted a set of admin PAGES (nav ids). Stored as JSON text.
query('ALTER TABLE users ADD COLUMN IF NOT EXISTS pages text').catch(() => {})
// Profile photo — a portrait 4:5 JPEG data URL (the browser crops/shrinks it to
// 360×450, ≤ ~85 KB, before sending), shown wherever the user's avatar appears.
query('ALTER TABLE users ADD COLUMN IF NOT EXISTS photo text').catch(() => {})
// The 1:1 crop of the same photo, for round profile icons (photo = the 4:5 one).
query('ALTER TABLE users ADD COLUMN IF NOT EXISTS photo_square text').catch(() => {})
// All Users → on/off toggle. OFF = the person is retired from every FUTURE pick
// list and board: lead distribution (auto + manual + move), coach assignment,
// leaderboards, attendance, tactical-meeting slides, Goals person views. Their
// name stays on historical lead rows. Separate from is_active (= setter paused).
query('ALTER TABLE users ADD COLUMN IF NOT EXISTS enabled boolean NOT NULL DEFAULT true').catch(() => {})
// Junior / senior level of a Setter ('telecaller') or Health Coach. The role itself stays 'telecaller' /
// 'health_coach' — lead assignment, coach pickers and permissions all key off it — and this is a
// separate field, so adding the level changes none of them. NULL (everybody who existed before it) reads as junior.
query('ALTER TABLE users ADD COLUMN IF NOT EXISTS seniority text').catch(() => {})
const LEVELED_ROLES = ['telecaller', 'health_coach']
const seniorityOf = (v) => { const s = String(v ?? '').trim().toLowerCase(); return s === 'senior' || s === 'junior' ? s : null }
const PHOTO_MAX = 90000 // chars — stays under express.json's 100 KB body limit
// The request's photo: undefined = not sent (keep), null = remove, else a
// validated data:image URL. Throws a 400-style message when it's not an image.
function photoOf(body = {}) {
  if (body.photo === undefined) return undefined
  if (body.photo === null || body.photo === '') return null
  const v = String(body.photo)
  if (!/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(v)) throw Object.assign(new Error('photo must be a JPEG, PNG or WebP image'), { status: 400 })
  if (v.length > PHOTO_MAX) throw Object.assign(new Error('photo is too large — pick a smaller image'), { status: 400 })
  return v
}

// Write a user's photo. kind 'portrait' (4:5) / 'square' (1:1) sets that crop;
// 'replace' sets the portrait AND clears the square (a new photo from the edit
// form). The image goes to S3 when the server has a bucket; the replaced objects
// are deleted, so old pictures never pile up. Returns false if no such user.
async function saveUserPhoto(id, kind, photo) {
  const { rows: [old] } = await query(`SELECT photo, photo_square FROM users WHERE id = $1`, [id])
  if (!old) return false
  const stored = await photoToStored(id, kind === 'square' ? 'square' : 'portrait', photo)
  if (kind === 'square') await query(`UPDATE users SET photo_square = $2 WHERE id = $1`, [id, stored])
  else if (kind === 'portrait') await query(`UPDATE users SET photo = $2 WHERE id = $1`, [id, stored])
  else await query(`UPDATE users SET photo = $2, photo_square = NULL WHERE id = $1`, [id, stored])
  const { rows: [now] } = await query(`SELECT photo, photo_square FROM users WHERE id = $1`, [id])
  await dropReplacedPhotos([old.photo, old.photo_square], [now?.photo, now?.photo_square])
  return true
}

// pull the optional profile fields off the request body (all nullable)
function userFields(body = {}) {
  const s = (v) => { const t = String(v ?? '').trim(); return t || null }
  return {
    role: s(body.role), email: s(body.email), department: s(body.department),
    manager: s(body.manager), assistant_manager: s(body.assistantManager),
    pages: body.pages == null ? null : JSON.stringify(body.pages),
    sf_account: s(body.sfAccount), sf_ext: s(body.sfExt),
    sf_agent: s(body.sfAgent), sf_caller: s(body.sfCaller),
    seniority: seniorityOf(body.seniority),
  }
}

adminRouter.get(
  '/users',
  ah(async (_req, res) => {
    const { rows } = await query(
      `SELECT ${USER_SELECT} FROM users ORDER BY created_at DESC`,
    )
    res.json(rows)
  }),
)

// One Manager and one Assistant Manager per department (Sales, Marketing…).
// Returns an error message when another user (not `selfId`) already holds that
// role in that department — department compared case-insensitively ("sales").
const ONE_PER_DEPT = { manager: 'Manager', assistant_manager: 'Assistant Manager' }
async function deptRoleTaken(role, department, selfId = 0) {
  if (!ONE_PER_DEPT[role]) return null
  const dept = String(department || '').trim()
  if (!dept) return null
  const { rows: [u] } = await query(
    `SELECT name FROM users WHERE role = $1 AND lower(trim(department)) = lower($2) AND id <> $3 LIMIT 1`,
    [role, dept, Number(selfId) || 0])
  return u ? `${dept} already has a ${ONE_PER_DEPT[role]} (${u.name}). Only one ${ONE_PER_DEPT[role]} is allowed per department — change their role first.` : null
}

adminRouter.post(
  '/users',
  ah(async (req, res) => {
    const name = String(req.body?.name || '').trim()
    const phone = String(req.body?.phone || '').replace(/\D/g, '')
    const password = String(req.body?.password || '')
    if (!name) return res.status(400).json({ error: 'name is required' })
    // Email is the login credential now; phone is optional.
    const f = userFields(req.body)
    if (!/^\S+@\S+\.\S+$/.test(String(f.email || ''))) return res.status(400).json({ error: 'a valid email is required (it is the login id)' })
    if (phone && phone.length < 8) return res.status(400).json({ error: 'phone number looks too short' })
    if (password.length < 4) return res.status(400).json({ error: 'password must be at least 4 characters' })
    let photo
    try { photo = photoOf(req.body) } catch (e) { return res.status(e.status || 400).json({ error: e.message }) }
    const taken = await deptRoleTaken(f.role, f.department)
    if (taken) return res.status(409).json({ error: taken })

    const { salt, hash } = hashPassword(password)
    try {
      const { rows } = await query(
        `INSERT INTO users
           (name, phone, pass_salt, pass_hash, role, email, department, manager,
            assistant_manager, pages, sf_account, sf_ext, sf_agent, sf_caller, seniority)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
         RETURNING ${USER_SELECT}`,
        [name, phone || null, salt, hash, f.role, f.email, f.department, f.manager,
          f.assistant_manager, f.pages, f.sf_account, f.sf_ext, f.sf_agent, f.sf_caller,
          // Only a Setter or Health Coach has a level; a new one starts as junior unless the form says senior.
          LEVELED_ROLES.includes(f.role) ? (f.seniority || 'junior') : null],
      )
      if (!photo) return res.json(rows[0])
      await saveUserPhoto(rows[0].id, 'portrait', photo)
      const { rows: fresh } = await query(`SELECT ${USER_SELECT} FROM users WHERE id = $1`, [rows[0].id])
      res.json(fresh[0] || rows[0])
    } catch (e) {
      if (e.code === '23505') return res.status(409).json({ error: 'an account with that email or phone already exists' })
      throw e
    }
  }),
)

adminRouter.put(
  '/users/:id',
  ah(async (req, res) => {
    const id = Number(req.params.id)
    const name = String(req.body?.name || '').trim()
    const phone = String(req.body?.phone || '').replace(/\D/g, '')
    const password = String(req.body?.password || '')
    if (!name) return res.status(400).json({ error: 'name is required' })
    if (phone && phone.length < 8) return res.status(400).json({ error: 'phone number looks too short' })
    if (password && password.length < 4) {
      return res.status(400).json({ error: 'password must be at least 4 characters' })
    }
    const f = userFields(req.body)
    // Email is the login credential now; phone is optional.
    if (!/^\S+@\S+\.\S+$/.test(String(f.email || ''))) return res.status(400).json({ error: 'a valid email is required (it is the login id)' })
    let photo
    try { photo = photoOf(req.body) } catch (e) { return res.status(e.status || 400).json({ error: e.message }) }
    const taken = await deptRoleTaken(f.role, f.department, id)
    if (taken) return res.status(409).json({ error: taken })
    // No `pages` in the body (the edit form only sends it for a Sales manager) =
    // keep the stored access grants instead of wiping them.
    const keepPages = req.body?.pages === undefined
    // The level follows the role: cleared when the person is no longer a Setter / Health Coach, kept when the body
    // does not mention it (the access matrix re-saves a whole row without it), otherwise the value sent.
    const leveled = LEVELED_ROLES.includes(f.role)
    const seniority = !leveled ? null : req.body?.seniority === undefined ? undefined : (f.seniority || 'junior')
    const profile = `role=$4, email=$5, department=$6, manager=$7, assistant_manager=$8,
      sf_account=$9, sf_ext=$10, sf_agent=$11, sf_caller=$12, pages=${keepPages ? 'COALESCE($13::text, pages)' : '$13'},
      seniority=${seniority === undefined ? 'seniority' : '$14'}`
    const pArgs = [f.role, f.email, f.department, f.manager, f.assistant_manager,
      f.sf_account, f.sf_ext, f.sf_agent, f.sf_caller, f.pages, ...(seniority === undefined ? [] : [seniority])]
    // Later placeholders (the password pair) follow whatever the profile used.
    const nextArg = 14 + (seniority === undefined ? 0 : 1)
    try {
      if (password) {
        const { salt, hash } = hashPassword(password)
        await query(
          `UPDATE users SET name=$2, phone=$3, ${profile}, pass_salt=$${nextArg}, pass_hash=$${nextArg + 1} WHERE id=$1`,
          [id, name, phone || null, ...pArgs, salt, hash],
        )
      } else {
        await query(
          `UPDATE users SET name=$2, phone=$3, ${profile} WHERE id=$1`,
          [id, name, phone || null, ...pArgs],
        )
      }
      // Photo only when the form sent one (or null to remove it).
      // A new (or removed) photo replaces the old one AND drops the old 1:1 crop,
      // so round icons fall back to the new photo instead of showing the old one.
      if (photo !== undefined) await saveUserPhoto(id, 'replace', photo)
      const { rows } = await query(`SELECT ${USER_SELECT} FROM users WHERE id = $1`, [id])
      res.json(rows[0] || { ok: true })
    } catch (e) {
      if (e.code === '23505') return res.status(409).json({ error: 'an account with that email or phone already exists' })
      throw e
    }
  }),
)

// Admin turns a user ON / OFF (All Users toggle). Reversible — turning them back
// ON restores them everywhere, since nothing else is changed or deleted.
adminRouter.post(
  '/users/:id/enabled',
  ah(async (req, res) => {
    const id = Number(req.params.id)
    if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'bad user id' })
    const on = req.body?.enabled !== false && String(req.body?.enabled) !== 'false'
    const r = await query(`UPDATE users SET enabled = $2 WHERE id = $1 RETURNING ${USER_SELECT}`, [id, on])
    if (!r.rowCount) return res.status(404).json({ error: 'user not found' })
    res.json(r.rows[0])
  }),
)

// Admin sets one of ANOTHER user's photo crops — the same two-step crop the
// sidebar profile flow uses (/me/photo): kind 'portrait' = 4:5, 'square' = 1:1.
// Separate request per crop so each stays under the 100 KB body limit.
adminRouter.post(
  '/users/:id/photo',
  ah(async (req, res) => {
    const id = Number(req.params.id)
    if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'bad user id' })
    const kind = req.body?.kind === 'square' ? 'square' : 'portrait'
    let photo
    try { photo = photoOf(req.body) } catch (e) { return res.status(e.status || 400).json({ error: e.message }) }
    if (photo === undefined) return res.status(400).json({ error: 'photo is required' })
    if (!(await saveUserPhoto(id, kind, photo))) return res.status(404).json({ error: 'user not found' })
    res.json({ ok: true, kind })
  }),
)

adminRouter.delete(
  '/users/:id',
  ah(async (req, res) => {
    const { rows: gone } = await query(`DELETE FROM users WHERE id = $1 RETURNING photo, photo_square`, [Number(req.params.id)])
    if (gone[0]) await dropReplacedPhotos([gone[0].photo, gone[0].photo_square])
    res.json({ ok: true })
  }),
)

// Save a lead's health-check form (HC). Updates name + the JSON detail.
adminRouter.post(
  '/leads/:phone/hc',
  ah(async (req, res) => {
    const phone = String(req.params.phone).replace(/\D/g, '')
    const b = req.body || {}
    const name = String(b.name || '').trim()
    const hc = {
      sugar_level: String(b.sugar_level || ''),
      age: String(b.age || ''),
      gender: String(b.gender || ''),
      l1_detox: String(b.l1_detox || ''),
      professional: String(b.professional || ''),
      location: String(b.location || ''),
      app_datetime: String(b.app_datetime || ''),
      other_issues: String(b.other_issues || ''),
    }
    await query(
      `UPDATE leads
          SET name = COALESCE(NULLIF($2, ''), name),
              hc_data = $3::jsonb || CASE WHEN hc_data ? 'form_extra' THEN jsonb_build_object('form_extra', hc_data->'form_extra') ELSE '{}'::jsonb END,
              hc_status = 'done', updated_at = now()
        WHERE phone = $1`,
      [phone, name, JSON.stringify(hc)],
    )
    res.json({ ok: true })
  }),
)

// Clear a lead's WhatsApp flag (after the team sends it manually).
adminRouter.post(
  '/leads/:phone/wa-sent',
  ah(async (req, res) => {
    const phone = String(req.params.phone).replace(/\D/g, '')
    await query(
      `UPDATE leads SET needs_wa = NULL, wa_sent_at = now(), updated_at = now() WHERE phone = $1`,
      [phone],
    )
    res.json({ ok: true })
  }),
)

// Toggle a lead's "converted" flag (enrolled/closed) from the CRM table.
adminRouter.post(
  '/leads/:phone/converted',
  ah(async (req, res) => {
    const phone = String(req.params.phone).replace(/\D/g, '')
    const converted = Boolean(req.body?.converted)
    // A conversion must belong to a health coach. Never let a lead be marked
    // converted while it has no coach (hc_user_id) — that produces an
    // "Unassigned — Conversion" that skews the coach leaderboard and the
    // dashboard's Conversions-by-Coach. The coach console already enforces this
    // for its own paid-consult save; this closes the CRM manual-toggle hole.
    // Un-marking (converted = false) is always allowed.
    if (converted) {
      const chk = await query(`SELECT hc_user_id FROM leads WHERE phone = $1`, [phone])
      if (!chk.rows.length) return res.status(404).json({ error: 'lead not found' })
      if (chk.rows[0].hc_user_id == null) {
        return res.status(400).json({ error: 'Assign a health coach to this lead before marking it converted.' })
      }
    }
    const { rows } = await query(
      `UPDATE leads SET converted = $2, updated_at = now() WHERE phone = $1
       RETURNING fbc, fbp, application_event_id`,
      [phone, converted],
    )
    res.json({ ok: true, converted })
    syncLeadsToSheetSafe() // reflect the converted flag in the sheet

    // tb_purchase (₹29,000) — the high-ticket sale closed by the team. Server-only
    // CAPI; deterministic event_id so re-toggling doesn't double-count in Meta.
    // Scoped to ₹199-pixel leads (they carry application_event_id) so a ₹50 lead
    // marked converted never fires to the ₹199 pixel.
    if (converted && rows[0]?.application_event_id) {
      sendCapiEvent({
        event_name: 'Purchase',
        event_id: `conv_${phone}`,
        phone,
        fbc: rows[0].fbc, fbp: rows[0].fbp,
        value: 29000, currency: 'INR',
      }).catch(() => {})
    }
  }),
)

// Custom-Audience export (Part 4) — CSV of SHA-256 hashed phone + segment, for
// manual upload to Ads Manager → Audiences → Customer List. Admin only.
const AUDIENCE_SEGMENTS = {
  FormFilled_Unpaid: `paid IS NOT TRUE`,
  Converted_29000: `converted = true`,
  NotInterested: `(last_note_outcome = 'not_interested' OR lead_tag = 'JUNK')`,
  FollowUpNeeded: `last_note_outcome = 'follow_up'`,
  NoAnswer: `last_note_outcome = 'not_picked'`,
}
adminRouter.get(
  '/audience-export',
  ah(async (req, res) => {
    if (req.role !== 'admin') return res.status(403).json({ error: 'admins only' })
    const segment = String(req.query?.segment || '')
    const cond = AUDIENCE_SEGMENTS[segment]
    if (!cond) return res.status(400).json({ error: 'unknown segment' })
    // Scoped to ₹199-pixel leads (application_event_id set) so ₹50 leads aren't
    // exported into the ₹199 pixel's custom audiences.
    const { rows } = await query(
      `SELECT phone, updated_at FROM leads
        WHERE ${cond} AND phone IS NOT NULL AND application_event_id IS NOT NULL`,
    )
    const lines = ['phone_sha256,event_date,segment']
    for (const r of rows) {
      const h = hashPhone(r.phone)
      if (!h) continue
      const d = r.updated_at ? new Date(r.updated_at).toISOString().slice(0, 10) : ''
      lines.push(`${h},${d},${segment}`)
    }
    res.setHeader('Content-Type', 'text/csv; charset=utf-8')
    res.setHeader('Content-Disposition', `attachment; filename="audience_${segment}.csv"`)
    res.send(lines.join('\n'))
  }),
)

// ---- Caller (setter) workspace ----
// A telecaller works a queue of leads assigned to them; after each call they
// save a call-note whose outcome re-buckets the lead across pages. Real data,
// wired to production. Telephony/SSE are Phase 2 (not here).

// Whitelisted page → fixed WHERE clause. Never interpolate raw input. Every
// bucket is scoped to the calling setter (assigned_user_id = $1).
// "Booked" = the unified Appointment Fixed rule (bookedSql): the setter booked a
// 1:1 and saved that call COMPLETED. A booked lead was obviously called, so it
// never sits in the never-called queues (~1,086 leads booked via the 19 Aug 2026
// back-filled notes have no last_note_at and used to show as Untouched).
const CALLER_BOOKED = bookedSql()
// A booked lead the setter has since moved OUT of booking (the user's rule,
// 2026-11-14): its 1:1 is no longer live (cancelled, or cleared by a no-show) and
// the setter's latest call on it is Not Booked, DNP or Call back. The setter's
// cards follow the lead's CURRENT status, so it leaves Booked / Rescheduled /
// Not Show Up: Not Booked counts under Not Booked (completed_at set), while DNP
// and Call back are their own categories — Not Picked / Call Back pick them up
// (completed_at cleared), and they sit in no booking card. A lead that showed up
// never moves — the visit happened. A DNP that KEEPS a live slot (appt_at still
// set) is just a call attempt and stays booked.
// (Analytics / Board booked counts are untouched: they count bookings.)
// COALESCE (audit 2026-11-16): the 24h auto no-show blanks last_note_outcome,
// and `NULL IN (…)` is NULL, so NOT (…) was NULL too and ~76 booked leads fell
// out of Booked AND every other card. A blank outcome is not a drop — still booked.
const CALLER_DROPPED = `(leads.appt_at IS NULL
  AND COALESCE(leads.last_note_outcome IN ('not_interested', 'not_picked', 'auto_paused', 'follow_up'), false)
  AND NOT ${consultedSql('leads.')})`
const CALLER_BOOKED_NOW = `(${CALLER_BOOKED} AND NOT ${CALLER_DROPPED})`
// One appointment label per lead (apptLabelSql) — what the three dashboard cards
// Rescheduled / Not Show Up / Show Up count.
const CALLER_APPT_LABEL = apptLabelSql('leads.')
// For the "→ Not Booked" cards: on Not Booked now, but booked at some point.
const CALLER_NB_WAS_BOOKED = `(completed_at IS NOT NULL AND ${CALLER_BOOKED} AND NOT ${CALLER_BOOKED_NOW}
  AND next_batch_parked IS NOT TRUE)`
// …it had been marked Not showed up by a coach (the lead form, or a no-show in
// appt_history that wasn't the 24h auto one — same as the no_show label)…
const CALLER_WAS_NOSHOW = `(COALESCE(leads.hc_data->>'showup', '') = 'false'
  OR (${lastNoShowAtSql('leads.')} IS NOT NULL AND NOT ${lastNoShowAutoSql('leads.')}))`
// …or its 1:1 had been moved / rebooked (a 'rescheduled' note, or more than one booking call).
const CALLER_WAS_RESCHED = `(EXISTS (SELECT 1 FROM call_notes rs WHERE rs.lead_phone = leads.phone AND rs.appt_status = 'rescheduled')
  OR (SELECT count(*) FROM call_notes bk WHERE bk.lead_phone = leads.phone AND ${BOOKING_NOTE('bk')}) > 1)`
// Whether leads.phone's most recent lead_assignments row (if it has one at all)
// was a deliberate hand-move rather than Leads Logic's own round-robin —
// `idx_lead_assign_lead (lead_phone, created_at DESC)` makes this an index
// lookup, not a scan. A phone with no row at all predates this table (the vast
// majority of today's assigned leads do — it only started being written
// alongside Leads Logic) and must read as "not manual", or the Assigned queue
// would empty out for every setter the moment this shipped.
const LATEST_ASSIGN_IS_MANUAL = `COALESCE(
  (SELECT la.kind FROM lead_assignments la WHERE la.lead_phone = leads.phone
    ORDER BY la.created_at DESC, la.id DESC LIMIT 1),
  'fresh'
) = 'manual'`
// CALLED BUT NO STATUS ON THE LEAD (audit 2026-11-16, the user's call: "by their
// last call"). ~2,000 leads have saved calls — mostly the Aug 2026 back-fill — but
// leads.last_note_at / outcome were never written, so they read as Untouched.
// Read-time only (no data changed): such a lead counts under its LATEST saved
// call_notes outcome; dialled with no note at all = Not Picked.
const CALLER_LAST_NOTE_OUT = `(SELECT c.outcome FROM call_notes c WHERE c.lead_phone = leads.phone
    ORDER BY c.created_at DESC, c.id DESC LIMIT 1)`
const CALLER_UNRECORDED = `(leads.last_note_at IS NULL AND leads.completed_at IS NULL AND leads.follow_up_at IS NULL
    AND leads.next_batch_parked IS NOT TRUE AND NOT ${CALLER_BOOKED})`
const CALLER_NEVER_CALLED = `(leads.last_note_at IS NULL
    AND NOT EXISTS (SELECT 1 FROM call_notes c WHERE c.lead_phone = leads.phone)
    AND leads.phone NOT IN (SELECT k.lead_phone FROM calls k WHERE k.lead_phone IS NOT NULL))`
const CALLER_UNREC_NOTPICKED = `(${CALLER_UNRECORDED} AND (${CALLER_LAST_NOTE_OUT} IN ('not_picked', 'auto_paused')
    OR (${CALLER_LAST_NOTE_OUT} IS NULL AND leads.phone IN (SELECT k.lead_phone FROM calls k WHERE k.lead_phone IS NOT NULL))))`
const CALLER_UNREC_CALLBACK = `(${CALLER_UNRECORDED} AND ${CALLER_LAST_NOTE_OUT} = 'follow_up')`
const CALLER_UNREC_NOTBOOKED = `(${CALLER_UNRECORDED}
    AND ${CALLER_LAST_NOTE_OUT} NOT IN ('not_picked', 'auto_paused', 'follow_up'))`
// calls has no lead_phone index — `phone [NOT] IN (SELECT … FROM calls)` reads it
// ONCE into a hash; a per-lead EXISTS scanned all of it for every lead (25 s cards).
// The same predicates on a query that aliases leads as `l`.
const asL = (sql) => sql.replace(/\bleads\./g, 'l.').replace(/lead_phone = phone\b/g, 'lead_phone = l.phone')
const CALLER_PAGE_WHERE = {
  // The setter's WORK-NOW queue: leads never called, plus call-backs whose time
  // has arrived. Deliberately NOT every unfinished lead — a call-back booked for
  // next week and a not-picked lead both have their own page, and listing them
  // here too made a lead the setter had already dealt with look outstanding.
  // Nothing is stranded by this: not_picked/auto_paused live on Not Picked,
  // future call-backs on Call back, and completed/not_interested/incomplete on
  // Eligible / Not eligible — every outcome still has a page.
  //
  // A lead a super admin or PR manager hand-moved to this setter still belongs
  // to them — it stays visible on Overall Leads (the `all` bucket below, which
  // has no such condition) — but it does not queue up here as fresh work the
  // way a Leads Logic round-robin lead does. The two arrive the same way
  // (assigned_user_id set) and are indistinguishable without lead_assignments.
  // That rule covers the never-called lead only (2026-11-16): a call-back that
  // has fallen due is a time the setter set themself, so it comes back here
  // however the lead reached them. (A hand-move clears follow_up_at — see
  // /caller/transfer — so this never revives the previous owner's call-back.)
  // Until 2026-11-16 the page added these itself, as an extra list capped at 50
  // that ignored Sort by, the date filters and paging; now the server owns the
  // whole list.
  assigned: `completed_at IS NULL AND next_batch_parked IS NOT TRUE
             AND ((follow_up_at IS NOT NULL AND follow_up_at <= now())
                  OR (${CALLER_NEVER_CALLED} AND NOT ${CALLER_BOOKED}
                      AND NOT (${LATEST_ASSIGN_IS_MANUAL})))`,
  untouched: `${CALLER_NEVER_CALLED} AND next_batch_parked IS NOT TRUE AND NOT ${CALLER_BOOKED}`,
  follow_up: `((follow_up_at IS NOT NULL AND completed_at IS NULL AND next_batch_parked IS NOT TRUE) OR ${CALLER_UNREC_CALLBACK})`,
  not_picked: `((last_note_outcome IN ('not_picked','auto_paused') AND completed_at IS NULL AND next_batch_parked IS NOT TRUE) OR ${CALLER_UNREC_NOTPICKED})`,
  completed: `completed_at IS NOT NULL AND next_batch_parked IS NOT TRUE`,
  // Completed splits by whether the setter booked a 1:1 appointment:
  //   eligible     — completed AND an appointment/1:1 was fixed (appt_at set)
  //   not_eligible — completed but no booking (junk / not-interested / not-booked)
  //   eligible     — Booked: a completed booking call (unified rule, CALLER_BOOKED)
  //   not_eligible — Not Booked: call completed without a booking
  // ONE COUNT PER PERSON (the user's rule, 2026-11-17): Booked = every lead this
  // setter ever booked (a later Cancelled / no-show / reschedule never takes it
  // out — those are its history and its slices); Not Booked = called and NEVER
  // booked; Cancelled = booked, then cancelled (a slice of Booked). A manager-
  // approved correction to Not Booked unbooks it ('removed', see BOOKING_NOTE).
  eligible: `${CALLER_BOOKED} AND next_batch_parked IS NOT TRUE`,
  not_eligible: `((completed_at IS NOT NULL AND NOT ${CALLER_BOOKED} AND next_batch_parked IS NOT TRUE) OR ${CALLER_UNREC_NOTBOOKED})`,
  // Booked's slices all come from the ONE label, so they always add up to Booked.
  cancelled: `${CALLER_BOOKED} AND next_batch_parked IS NOT TRUE AND ${CALLER_APPT_LABEL} = 'cancelled'`,
  // The dashboard's third row — each one a slice of Booked, so a lead the setter
  // changes to Not Booked drops out of these and into Not Booked above.
  rescheduled: `${CALLER_BOOKED} AND next_batch_parked IS NOT TRUE AND ${CALLER_APPT_LABEL} = 'rescheduled'`,
  no_show: `${CALLER_BOOKED} AND next_batch_parked IS NOT TRUE AND ${CALLER_APPT_LABEL} = 'no_show'`,
  showed: `${CALLER_BOOKED} AND next_batch_parked IS NOT TRUE AND ${CALLER_APPT_LABEL} = 'showed'`,
  // Converted (the user's call, 2026-11-20): every lead of this setter that is
  // converted — the app-wide rule (LEAD_CONVERTED), so a coach's "paid" still
  // waiting for admin approval doesn't count yet.
  converted: `${LEAD_CONVERTED}`,
  // The admin's Sales → Setter dashboard only (the user's call, 2026-11-15): Not
  // Booked leads that WERE booked, split by where the 1:1 stood before the setter
  // changed it to Not Booked — same order as the label (no-show, then rescheduled,
  // then plain Appointment fixed), so each lead lands in exactly one.
  nb_from_noshow: `${CALLER_NB_WAS_BOOKED} AND ${CALLER_WAS_NOSHOW}`,
  nb_from_resched: `${CALLER_NB_WAS_BOOKED} AND NOT ${CALLER_WAS_NOSHOW} AND ${CALLER_WAS_RESCHED}`,
  nb_from_fixed: `${CALLER_NB_WAS_BOOKED} AND NOT ${CALLER_WAS_NOSHOW} AND NOT ${CALLER_WAS_RESCHED}`,
  next_batch: `next_batch_parked = TRUE`,
  // Overall — EVERY lead assigned to this setter, across all buckets (the setter
  // workspace's "Overall Leads" tab). Still scoped to assigned_user_id below.
  all: `TRUE`,
}
// Status filter for the Overall Leads page (multi-select → OR of these). Mirrors
// the dashboard buckets; "unassigned" = still-open / to-call (not yet worked).
const OVERALL_STATUS = {
  untouched: CALLER_PAGE_WHERE.untouched,
  callback: CALLER_PAGE_WHERE.follow_up,
  notpicked: CALLER_PAGE_WHERE.not_picked,
  notbooked: CALLER_PAGE_WHERE.not_eligible,
  booked: CALLER_PAGE_WHERE.eligible,
  cancelled: CALLER_PAGE_WHERE.cancelled,
}

// Lead fields returned to the setter workspace (queue rows).
const CALLER_LEAD_COLS = `phone, name, funnel, source, source_detail, registered_at,
  assigned_at, last_note_outcome, last_note_at, completed_at, follow_up_at,
  last_note_interested, lead_tag, last_note_outcome_subtag, batch_code, pinned_at, next_batch_parked,
  hc_status, hc_data, paid, payment_status, rzp_order_id, slot_date, slot_time, slot_status, converted,
  landing_page_url, appt_at, payment_phone,
  assigned_user_id, -- whose lead: the admin's Sales → Setter page shows the setter's name
  -- the health coach holding the lead (Show Up / Not Show Up / Converted panels, 2026-12-02)
  hc_user_id, (SELECT hu.name FROM users hu WHERE hu.id = leads.hc_user_id) AS coach_name,
  ${showStateSql('leads.')} AS show_state,
  ${apptLabelSql('leads.')} AS appt_label,
  -- the appointment that was missed (Not Show Up panel's date column, 2026-12-02)
  COALESCE(${lastNoShowAtSql('leads.')}, CASE WHEN COALESCE(leads.hc_data->>'showup', '') = 'false' THEN leads.appt_at END) AS noshow_appt_at`

// Setter "Sort by" (Assigned + Overall Leads pages): the chosen date, NEWEST
// first — registered_at = when the lead came in, assigned_at = when this setter
// received it. phone breaks ties so LIMIT/OFFSET paging never repeats or skips
// a row. Unset → each page keeps its own default order (Assigned's call queue).
const CALLER_SORT_SQL = {
  registered: 'registered_at DESC NULLS LAST, phone ASC',
  assigned: 'assigned_at DESC NULLS LAST, phone ASC',
}
const callerSortSql = (req) => CALLER_SORT_SQL[String(req.query?.sort || '')] || ''


// Server-side pagination for the setter queue. 50 rows a page by default so a
// setter with thousands of leads doesn't ship the whole table to the browser.
// COUNT(*) OVER() rides along on the same scan, so the sidebar badges can show
// the TRUE total without a second query.
const CALLER_PAGE_SIZE = 50
const CALLER_MAX_PAGE_SIZE = 200
const pageArgs = (req) => ({
  limit: Math.min(CALLER_MAX_PAGE_SIZE, Math.max(1, Number(req.query?.limit) || CALLER_PAGE_SIZE)),
  offset: Math.max(0, Number(req.query?.offset) || 0),
})
// Splits the window-function count off the rows and shapes the paginated reply.
// Sales → Paid Leads (2026-12-02): the "Already paid · level" + "Paid date" columns of
// the setter's Assigned and Overall Leads pages — the same lookup as Sales → Leads
// (this number or a sheet's alternate number on the L1 / L2 paid sheets), done for
// just the page's rows so the bucket queries stay as they are.
async function addPaidSheet(rows) {
  const phones = [...new Set(rows.map((r) => r.phone).filter(Boolean))]
  if (!phones.length) return rows
  const { rows: hits } = await query(
    `SELECT x.phone, COUNT(p.*) AS n, MAX(p.paid_on) AS paid_on,
            BOOL_OR(p.level = 'L1') AS l1, BOOL_OR(p.level = 'L2') AS l2
       FROM unnest($1::text[]) AS x(phone)
       JOIN paid_leads p ON p.phone = x.phone OR p.alt_phone = x.phone
      GROUP BY x.phone`, [phones]).catch(() => ({ rows: [] }))
  const by = new Map(hits.map((h) => [h.phone, h]))
  for (const r of rows) {
    const h = by.get(r.phone)
    r.paid_sheet = Boolean(h && Number(h.n) > 0)
    r.paid_sheet_on = h?.paid_on || null
    r.paid_sheet_level = !h ? null : h.l1 && h.l2 ? 'L1 & L2' : h.l2 ? 'L2' : h.l1 ? 'L1' : null
  }
  return rows
}

const pageReply = (rows, limit, offset) => ({
  rows: rows.map(({ total_count, ...r }) => ({ ...r, slot_date: r.slot_date ? isoDate(r.slot_date) : null })),
  total: rows.length ? Number(rows[0].total_count) : 0,
  limit,
  offset,
})

// One number's "Already paid" status for the top of the setter's call form (2026-12-02) —
// the form also opens from the dialler / Incoming, whose rows don't carry it.
adminRouter.get('/caller/paid-sheet/:phone', ah(async (req, res) => {
  const phone = String(req.params.phone || '').trim()
  if (!phone) return res.status(400).json({ error: 'phone required' })
  const [r] = await addPaidSheet([{ phone }])
  res.json({ paid_sheet: r.paid_sheet, paid_sheet_on: r.paid_sheet_on, paid_sheet_level: r.paid_sheet_level })
}))

// ---- Caller insights: LIVE / RECORD (the user's call, 2026-12-03) ---------------------------
// Every lead in EXACTLY ONE status, so a setter's columns always add up to their Total:
//   Total = Untouched + Not Picked + Call Back + Not Booked + Booked (+ Moved, Record only)
//   Booked = Upcoming + Rescheduled + Show Up + Not Show Up + Cancelled  (the one booking label)
// Picked in this order: Booked (ever booked - the app's one rule) -> Not Booked -> Call Back ->
// Not Picked -> Untouched. Leads whose calls were back-filled without a status (Aug 2026) count
// by their latest saved call, the same "last call" rules the setter pages use.
//   LIVE   - no dates: the leads each setter HAS now, in their status now.
//   RECORD - the leads given to each setter in the dates (by the day it was ASSIGNED to THEM:
//            lead_assignments, plus leads.assigned_at for leads assigned before that log began),
//            in their status now. Each lead counts ONCE (the user's call, 2026-12-03): for the setter
//            who has it NOW; if that is none of the picked setters (unassigned, someone else), for
//            the picked setter it was given to last in the dates — never twice, never dropped.
// TEST leads never count. Read only.
const BREAKDOWN_STATUS = `CASE
    WHEN leads.next_batch_parked IS TRUE THEN 'parked'
    WHEN ${CALLER_BOOKED} THEN 'booked'
    WHEN leads.completed_at IS NOT NULL OR ${CALLER_UNREC_NOTBOOKED} THEN 'not_booked'
    WHEN leads.follow_up_at IS NOT NULL OR ${CALLER_UNREC_CALLBACK} THEN 'call_back'
    WHEN leads.last_note_outcome IN ('not_picked', 'auto_paused') OR ${CALLER_UNREC_NOTPICKED} THEN 'not_picked'
    WHEN leads.last_note_outcome IN ('not_interested', 'incomplete', 'completed') THEN 'not_booked'
    WHEN ${CALLER_NEVER_CALLED} THEN 'untouched'
    ELSE 'not_picked' END`
// (sid, ph) pairs: which setter the lead counts for. Column names chosen so the shared rules'
// bare column names (phone, completed_at ...) still resolve to leads.
function breakdownPairs(req, args) {
  const ids = String(req.query?.ids || '').split(',').map((x) => Number(x)).filter((n) => Number.isInteger(n) && n > 0).slice(0, 200)
  args.push(ids)
  const idp = `$${args.length}::int[]`
  if (req.query?.mode !== 'record') {
    return { record: false, sql: `SELECT l.assigned_user_id AS sid, l.phone AS ph FROM leads l WHERE l.assigned_user_id = ANY(${idp})` }
  }
  const from = _ymd(req.query?.from), to = _ymd(req.query?.to)
  const day = (col) => `(${col} AT TIME ZONE 'Asia/Kolkata')::date`
  const range = (col) => {
    const c = []
    if (from) { args.push(from); c.push(`${day(col)} >= $${args.length}::date`) }
    if (to) { args.push(to); c.push(`${day(col)} <= $${args.length}::date`) }
    return c.length ? ` AND ${c.join(' AND ')}` : ''
  }
  return {
    record: true,
    sql: `SELECT DISTINCT ON (g.ph)
                 CASE WHEN cur.assigned_user_id = ANY(${idp}) THEN cur.assigned_user_id ELSE g.sid END AS sid, g.ph
            FROM (SELECT la.caller_id AS sid, la.lead_phone AS ph, la.created_at AS at FROM lead_assignments la
                   WHERE la.caller_id = ANY(${idp})${range('la.created_at')}
                  UNION ALL
                  SELECT l.assigned_user_id, l.phone, l.assigned_at FROM leads l
                   WHERE l.assigned_user_id = ANY(${idp}) AND l.assigned_at IS NOT NULL${range('l.assigned_at')}) g
            JOIN leads cur ON cur.phone = g.ph
           ORDER BY g.ph, g.at DESC`,
  }
}
const breakdownFrom = (pairs, record) => `FROM (${pairs}) pr
    JOIN leads ON leads.phone = pr.ph
   -- No separate Moved box (the user's call, 2026-12-03): a lead given to this setter in the dates
   -- counts by its status, whoever has it now — so Untouched + Touched = Total in Record too.
   CROSS JOIN LATERAL (SELECT ${BREAKDOWN_STATUS} AS st) s
   CROSS JOIN LATERAL (SELECT CASE WHEN s.st = 'booked' THEN COALESCE(${CALLER_APPT_LABEL}, 'fixed') END AS lbl) b
   -- a Cancelled 1:1 split by where it stood before (the old cards' Not Show Up / Rescheduled / Appt Fixed → Cancelled):
   CROSS JOIN LATERAL (SELECT CASE WHEN b.lbl = 'cancelled' THEN CASE WHEN ${CALLER_WAS_NOSHOW} THEN 'noshow'
        WHEN ${CALLER_WAS_RESCHED} THEN 'resched' ELSE 'fixed' END END AS cx) c
  WHERE COALESCE(leads.batch_code, '') <> 'TEST' AND COALESCE(leads.source, '') <> 'test'`
adminRouter.get('/caller/breakdown', ah(async (req, res) => {
  if (req.role !== 'admin') return res.status(403).json({ error: 'admins only' })
  const args = []
  const { sql, record } = breakdownPairs(req, args)
  const { rows } = await query(
    `SELECT pr.sid AS id, count(*)::int AS total,
            ${['untouched', 'not_picked', 'call_back', 'not_booked', 'booked', 'moved', 'parked'].map((k) => `count(*) FILTER (WHERE s.st = '${k}')::int AS ${k}`).join(', ')},
            ${['fixed', 'rescheduled', 'showed', 'no_show', 'cancelled'].map((k) => `count(*) FILTER (WHERE b.lbl = '${k}')::int AS b_${k}`).join(', ')},
            ${['noshow', 'resched', 'fixed'].map((k) => `count(*) FILTER (WHERE c.cx = '${k}')::int AS c_${k}`).join(', ')},
            count(*) FILTER (WHERE s.st <> 'moved' AND ${LEAD_CONVERTED})::int AS converted
       ${breakdownFrom(sql, record)}
      GROUP BY pr.sid`, args)
  res.json({ mode: record ? 'record' : 'live', setters: rows })
}))
// The leads behind one number: ?status = untouched | not_picked | call_back | not_booked | booked |
// moved | parked | touched | all, or label:<fixed|rescheduled|showed|no_show|cancelled>, or converted.
adminRouter.get('/caller/breakdown/leads', ah(async (req, res) => {
  if (req.role !== 'admin') return res.status(403).json({ error: 'admins only' })
  const args = []
  const { sql, record } = breakdownPairs(req, args)
  const { limit, offset } = pageArgs(req)
  const st = String(req.query?.status || 'all')
  const ST = ['untouched', 'not_picked', 'call_back', 'not_booked', 'booked', 'moved', 'parked']
  let cond = 'TRUE'
  if (ST.includes(st)) { args.push(st); cond = `s.st = $${args.length}` }
  else if (st === 'touched') cond = `s.st NOT IN ('untouched', 'moved')`
  else if (st === 'converted') cond = `s.st <> 'moved' AND ${LEAD_CONVERTED}`
  else if (st.startsWith('label:')) { args.push(st.slice(6)); cond = `b.lbl = $${args.length}` }
  else if (st.startsWith('cx:')) { args.push(st.slice(3)); cond = `c.cx = $${args.length}` }
  args.push(limit, offset)
  const { rows } = await query(
    `SELECT leads.*, pr.sid AS counted_for, s.st AS breakdown_status,
            (SELECT u.name FROM users u WHERE u.id = leads.assigned_user_id) AS setter_name,
            (SELECT hu.name FROM users hu WHERE hu.id = leads.hc_user_id) AS coach_name,
            COUNT(*) OVER() AS total_count
       ${breakdownFrom(sql, record)} AND ${cond}
      ORDER BY leads.registered_at DESC NULLS LAST, leads.phone
      LIMIT $${args.length - 1} OFFSET $${args.length}`, args)
  res.json(pageReply(rows, limit, offset))
}))

adminRouter.get(
  '/caller/queue',
  ah(async (req, res) => {
    // Staff see their OWN queue; an admin may inspect any caller's pages by
    // passing ?callerId (drives the ⋮ viewer on the Leads Logic caller list).
    // A manager is ELEVATED to req.role='admin' (see the auth middleware) so
    // they can use every admin endpoint, but their OWN Setter Workspace still
    // polls this route the same way plain staff do — no callerId, because
    // they're checking their own queue, not inspecting someone else's. Treat
    // that case as "own queue" instead of erroring.
    //
    // 2026-09-24: the Setter Workspace ALSO auto-fetches every tab's queue in
    // the background for badge counts (SET_PAGES, including 'profile') — not
    // just the tab actually open. If that ever runs under a session that
    // resolves to req.role='admin' without req.isManager (the shared static
    // admin token, or any other role-resolution edge case we haven't hunted
    // down yet) with no callerId, it used to 400 on every single poll. Once a
    // client is stuck in that state the polling itself repeats indefinitely,
    // which is exactly what silently exhausted that session's own rate-limit
    // budget on 2026-09-22 AND again on 2026-09-24 — a 400 storm nobody ever
    // saw as an error banner, just a mysterious later lockout. An admin
    // session genuinely has no personal setter queue, so "empty" is the
    // correct answer here, not an error: fail OPEN (200, empty) instead of
    // erring, so a confused client can never turn into a repeating failure
    // that burns through a rate-limit bucket. A genuine admin action (the ⋮
    // caller-list viewer) always supplies a real callerId, so it's
    // unaffected.
    let ownerId = ownerIdsOf(req)
    const { limit, offset } = pageArgs(req)
    if (req.role === 'admin') {
      const callerId = Number(req.query?.callerId) || 0
      if (callerId) ownerId = [callerId]
      else if (!req.isManager) return res.json(pageReply([], limit, offset))
    } else if (req.role !== 'staff') {
      return res.status(403).json({ error: 'setters only' })
    }
    const page = String(req.query?.page || 'assigned')
    // Repeat Lead Agent (lib/repeat-leads.js): red-row fields, the Assigned rule and
    // the booking-credit rule. Neutral SQL until the agent has first run.
    const rp = await repeatSql(query)
    // batch archive: all of this setter's leads in one specific batch_code
    // (parameterised — batch is user input, never interpolated).
    if (page === 'batch') {
      const batch = String(req.query?.batch || '')
      if (!batch) return res.status(400).json({ error: 'batch required' })
      const { rows } = await query(
        `SELECT ${CALLER_LEAD_COLS}, COUNT(*) OVER() AS total_count
           FROM leads
          WHERE assigned_user_id = ANY($1::int[]) AND batch_code = $2
          ORDER BY completed_at DESC NULLS LAST, assigned_at ASC
          LIMIT $3 OFFSET $4`,
        [ownerId, batch, limit, offset],
      )
      return res.json(pageReply(rows, limit, offset))
    }
    // Incoming-call lookup: search across ALL of this setter's leads, ignoring
    // the bucket filters. An inbound caller may be in any state — already
    // completed, not-picked, whatever — so gating on a bucket would hide the
    // very lead the setter is on the phone with.
    if (page === 'search') {
      const q = String(req.query?.q || '').trim()
      if (!q) return res.json(pageReply([], limit, offset))
      const like = `%${q.toLowerCase()}%`
      const digits = q.replace(/\D/g, '')
      const args = [ownerId, like]
      let match = `lower(COALESCE(name,'')) LIKE $2`
      if (digits) { args.push(`%${digits}%`); match += ` OR regexp_replace(phone,'[^0-9]','','g') LIKE $${args.length}` }
      // scope=all (the Incoming call, 2026-11-18): EVERY lead — this setter's,
      // other setters' and unassigned ones — with whose it is, and whether this
      // setter already has a claim waiting on it. Saving on a lead that isn't
      // theirs files a claim (/caller/claim) instead of saving.
      if (String(req.query?.scope || '') === 'all') {
        const claims = await leadClaimsExists()
        args.push(limit, offset)
        const { rows } = await query(
          `SELECT x.*,
                  (SELECT u.name FROM users u WHERE u.id = x.assigned_user_id) AS owner_name,
                  COALESCE(x.assigned_user_id = ANY($1::int[]), false) AS mine,
                  ${claims ? `(SELECT c.status FROM lead_claim_requests c
                     WHERE c.lead_phone = x.phone AND c.setter_id = ANY($1::int[])
                     ORDER BY c.created_at DESC LIMIT 1)` : 'NULL'} AS claim_status,
                  -- "It's mine" (2026-11-25): where the lead stands and whether its
                  -- 1:1 booking is credited to another setter.
                  (SELECT COALESCE(bu.name, '') FROM call_notes bk LEFT JOIN users bu ON bu.id = bk.caller_id
                    WHERE bk.lead_phone = x.phone AND ${BOOKING_NOTE('bk')}
                    ORDER BY bk.created_at DESC, bk.id DESC LIMIT 1) AS booker_name,
                  EXISTS (SELECT 1 FROM call_notes bk WHERE bk.lead_phone = x.phone
                    AND bk.appt_dt IS NOT NULL AND bk.outcome = 'completed'
                    AND NOT COALESCE(bk.caller_id = ANY($1::int[]), false)) AS credit_other,
                  (SELECT CASE WHEN lx.converted IS TRUE OR lx.hc_data->>'status' = 'paid' THEN 'Converted'
                               WHEN lx.hc_data->>'status' = 'not_paid' THEN 'Not converted'
                               WHEN lx.hc_data->>'status' = 'follow' THEN 'Follow up'
                               WHEN lx.hc_status = 'done' THEN 'Consulted'
                               WHEN lx.hc_user_id IS NOT NULL THEN 'With ' || COALESCE((SELECT name FROM users WHERE id = lx.hc_user_id), 'coach')
                               WHEN lx.appt_at IS NOT NULL THEN '1:1 fixed'
                               ELSE '' END
                     FROM leads lx WHERE lx.phone = x.phone) AS stage
             FROM (SELECT ${CALLER_LEAD_COLS}, COUNT(*) OVER() AS total_count
                     FROM leads
                    WHERE (${match})
                      AND COALESCE(batch_code,'') <> 'TEST' AND COALESCE(source,'') <> 'test'
                    ORDER BY COALESCE(assigned_user_id = ANY($1::int[]), false) DESC, registered_at DESC NULLS LAST, phone ASC
                    LIMIT $${args.length - 1} OFFSET $${args.length}) x`,
          args,
        )
        return res.json(pageReply(rows, limit, offset))
      }
      args.push(limit, offset)
      const { rows } = await query(
        `SELECT ${CALLER_LEAD_COLS}, COUNT(*) OVER() AS total_count
           FROM leads
          WHERE assigned_user_id = ANY($1::int[]) AND (${match})
          ORDER BY completed_at DESC NULLS LAST, assigned_at DESC NULLS LAST, phone ASC
          LIMIT $${args.length - 1} OFFSET $${args.length}`,
        args,
      )
      return res.json(pageReply(rows, limit, offset))
    }

    // Overall Leads — the setter's whole book, with optional search + status
    // multiselect + registered-date range from the page's filter bar.
    if (page === 'all') {
      const args = [ownerId]
      const conds = []
      const q = String(req.query?.q || '').trim()
      if (q) {
        const like = `%${q.toLowerCase()}%`; args.push(like)
        let m = `lower(COALESCE(name,'')) LIKE $${args.length}`
        const digits = q.replace(/\D/g, '')
        if (digits) { args.push(`%${digits}%`); m += ` OR regexp_replace(phone,'[^0-9]','','g') LIKE $${args.length}` }
        conds.push(`(${m})`)
      }
      const statuses = String(req.query?.statuses || '').split(',').map((s) => s.trim()).filter((s) => OVERALL_STATUS[s])
      // Booked's own dropdown (shown only while Booked is ticked; OR of its ticks).
      // It narrows ONLY the Booked part, so other ticked statuses still list in full.
      const LABEL = apptLabelSql('leads.')
      const BOOKED_SUB = {
        rescheduled: `${LABEL} = 'rescheduled'`,
        cancelled: `${LABEL} = 'cancelled'`,
        showed: `${LABEL} = 'showed'`,
        no_show: `${LABEL} = 'no_show'`,
      }
      const subs = String(req.query?.bookedSub || '').split(',').map((s) => s.trim()).filter((s) => BOOKED_SUB[s])
      const statusSql = (s) => (s === 'booked' && subs.length
        ? `${OVERALL_STATUS.booked} AND (${subs.map((k) => BOOKED_SUB[k]).join(' OR ')})`
        : OVERALL_STATUS[s])
      if (statuses.length) conds.push(`(${statuses.map((s) => `(${statusSql(s)})`).join(' OR ')})`)
      // Payment-status filter (Overall Leads' second dropdown): success | failed |
      // order_created. order_created here = an order exists but isn't paid/failed,
      // matching the row's Status pill (which needs rzp_order_id to show it).
      const PAY_SQL = {
        success: LEAD_PAY_SUCCESS,
        failed: LEAD_PAY_FAILED,
        order_created: `(NOT ${LEAD_PAY_SUCCESS} AND NOT ${LEAD_PAY_FAILED} AND rzp_order_id IS NOT NULL)`,
        // 2026-11-19 two groups (the dropdown now shows only these)
        paid: LEAD_PAID_LEADS,
        free: LEAD_FREE_LEADS,
      }
      const pays = String(req.query?.pay || '').split(',').map((s) => s.trim()).filter((s) => PAY_SQL[s])
      if (pays.length) conds.push(`(${pays.map((s) => PAY_SQL[s]).join(' OR ')})`)
      // Show-up filter (Overall Leads' third dropdown) — mirrors the Show Up column
      // pill (showStateSql). "booked" = EVERY lead this setter booked; the other
      // options split it into states that always add up to it.
      const STATE = showStateSql('leads.')
      const SHOWUP_SQL = {
        booked: bookedSql('leads.'),
        showed_up: `${STATE} = 'showed'`,
        not_showed_up: `${STATE} IN ('no_show', 'no_update')`,
        upcoming: `${STATE} = 'upcoming'`,
        waiting: `${STATE} = 'waiting'`,
        cancelled: `${STATE} = 'cancelled'`,
        // Follow up for appointment: every booked 1:1 still open — Appointment
        // fixed / Rescheduled / Not showed up (apptLabelSql). A no-show the setter
        // has since closed with Not Booked leaves the list. COALESCE: the auto
        // no-show blanks last_note_outcome, and NOT (NULL) would drop the lead.
        apptfollow: `(${apptLabelSql('leads.')} IN ('fixed', 'rescheduled', 'no_show')
            AND NOT COALESCE(${STATE} = 'no_show' AND leads.last_note_outcome = 'not_interested'
                     AND leads.last_note_at > COALESCE(${lastNoShowAtSql('leads.')}, '-infinity'::timestamptz), false))`,
      }
      const showups = String(req.query?.showup || '').split(',').map((s) => s.trim()).filter((s) => SHOWUP_SQL[s])
      if (showups.length) conds.push(`(${showups.map((s) => SHOWUP_SQL[s]).join(' OR ')})`)
      // Date range filters on when the lead REGISTERED — every lead has this,
      // unlike Completed, so a bounded range never silently excludes a lead
      // just because nobody has called it yet (Maximum still shows all).
      const IST = `(registered_at AT TIME ZONE 'Asia/Kolkata')::date`
      const dFrom = _ymd(req.query?.from); const dTo = _ymd(req.query?.to)
      if (dFrom) { args.push(dFrom); conds.push(`${IST} >= $${args.length}::date`) }
      if (dTo) { args.push(dTo); conds.push(`${IST} <= $${args.length}::date`) }
      // Assigned-date range — a second, independent filter on when THIS
      // setter received the lead (assigned_at), own query keys so it can be
      // set alongside the registered-date one above without colliding.
      const IST_ASG = `(assigned_at AT TIME ZONE 'Asia/Kolkata')::date`
      const aFrom = _ymd(req.query?.assignedFrom); const aTo = _ymd(req.query?.assignedTo)
      if (aFrom) { args.push(aFrom); conds.push(`${IST_ASG} >= $${args.length}::date`) }
      if (aTo) { args.push(aTo); conds.push(`${IST_ASG} <= $${args.length}::date`) }
      // Appointment-date range (Follow up for appointment): the 1:1's own IST
      // date — the current slot, else (after a no-show / cancel cleared it) the
      // latest booking's slot (apptDaySql).
      const APPT_DAY = apptDaySql('leads.')
      const pFrom = _ymd(req.query?.apptFrom); const pTo = _ymd(req.query?.apptTo)
      if (pFrom) { args.push(pFrom); conds.push(`${APPT_DAY} >= $${args.length}::date`) }
      if (pTo) { args.push(pTo); conds.push(`${APPT_DAY} <= $${args.length}::date`) }
      const whereAll = ['assigned_user_id = ANY($1::int[])', ...conds].join(' AND ')
      args.push(limit, offset)
      const { rows } = await query(
        `SELECT ${CALLER_LEAD_COLS}, ${rp.cols('leads.')},
                cn.lead_type, cn.online_booking, cn.offline_booking, cn.pay_status,
                (${apptDaySql('leads.')})::text AS appt_day,
                COUNT(*) OVER() AS total_count
           FROM leads
           LEFT JOIN LATERAL (
             SELECT lead_type, online_booking, offline_booking, pay_status
               FROM call_notes WHERE lead_phone = leads.phone
               ORDER BY created_at DESC LIMIT 1
           ) cn ON TRUE
          WHERE ${whereAll}
          ORDER BY ${callerSortSql(req) || 'pinned_at DESC NULLS LAST, registered_at DESC NULLS LAST, phone ASC'}
          LIMIT $${args.length - 1} OFFSET $${args.length}`,
        args,
      )
      await addPaidSheet(rows)
      return res.json(pageReply(rows, limit, offset))
    }

    // Unknown page (e.g. a client polling 'profile', which is a screen not a lead
    // bucket) → fail OPEN with an empty page, never a 400. A 400 here counts toward
    // the brute-force limiter (skipSuccessfulRequests), and a client that polls a
    // bad page value in a loop turns that into a self-sustaining 429 lockout for the
    // whole office — exactly the 2026-10-01 incident. An empty result is always a
    // safe answer for a page that has no leads, and it can never feed the limiter.
    const where0 = CALLER_PAGE_WHERE[page]
    if (!where0) return res.json(pageReply([], limit, offset))
    // Repeat Lead Agent: an OPEN repeat lead (kept with "Contact now", or handed
    // over fresh by a manager, no call saved since) is on Assigned whatever its
    // other state, and sits at the very top until the first call after it.
    const repeatOpen = rp.open('leads.')
    const where = page === 'assigned' && rp.ready ? `(${where0}) OR ${repeatOpen}` : where0
    // A call-back that has fallen DUE (follow_up_at <= now) jumps up the queue, so
    // the setter's next call is that follow-up lead — the very top on Assigned (see
    // below), right after the pinned leads on the other queue pages. Everything
    // else keeps the usual pinned-first / oldest-first order.
    // NOTE: ORDER BY must be deterministic or LIMIT/OFFSET can repeat or skip rows
    // across pages — phone (the PK) is the tiebreaker.
    // Assigned queue is prioritised by payment state so the setter calls in this
    // order: Payment success → Payment failed → Order created (pending).
    const payPriority = "(CASE WHEN paid THEN 0 WHEN payment_status = 'failed' THEN 1 ELSE 2 END) ASC"
    // A "Sort by" picked on the Assigned page replaces the call-queue order with a
    // plain newest-first list by that date (other buckets ignore it).
    // Assigned with no Sort by: due call-backs come FIRST, the longest-overdue one
    // on top, and only then the pinned / payment-ordered queue. This keeps page 1
    // the same as what setters saw when the page put the call-backs on top
    // itself, but now they run on across the pages instead of repeating on each one.
    const dueSql = '(follow_up_at IS NOT NULL AND follow_up_at <= now())'
    const order0 = (page === 'assigned' && callerSortSql(req)) ||
      (['completed', 'eligible', 'not_eligible', 'rescheduled', 'cancelled', 'no_show', 'showed', 'converted'].includes(page)
        ? 'completed_at DESC NULLS LAST, phone ASC'
        : page === 'assigned'
          ? `${dueSql} DESC, (CASE WHEN ${dueSql} THEN follow_up_at END) ASC NULLS LAST,
             pinned_at DESC NULLS LAST, ${payPriority},
             COALESCE(follow_up_at, assigned_at) ASC, phone ASC`
        : page === 'all'
          ? 'pinned_at DESC NULLS LAST, registered_at DESC NULLS LAST, phone ASC'
        : `pinned_at DESC NULLS LAST,
           ${dueSql} DESC,
           COALESCE(follow_up_at, assigned_at) ASC, phone ASC`)
    const order = page === 'assigned' && rp.ready ? `${repeatOpen} DESC, ${order0}` : order0
    // Optional registered-at range (the caller-pages viewer's top-right filter).
    // Absent → no clause, so every existing caller of this endpoint is unchanged.
    const args = [ownerId]
    // The booking cards (Booked · Rescheduled · Not Show Up · Show Up) are dated by
    // the BOOKING, like the Sales Board funnel's Appointment Fixed / Consultation
    // Done (funnelStageSql, activity basis) — the user's call, 2026-11-16: same
    // window, same numbers. Booked = a booking call on a day in the window; Show Up
    // = showed up, counted under its latest booking. Every other bucket keeps the
    // registered-date window.
    const BOOKING_PAGES = { eligible: 'any', rescheduled: 'any', cancelled: 'any', no_show: 'any', showed: 'latest' }
    let bookInRange = null // the booking-day window, for the booker-credit rule below
    const bookRangeConds = () => {
      const r = String(req.query?.range || 'all')
      const NOW = `(now() AT TIME ZONE 'Asia/Kolkata')::date`
      let lo = null; let hi = null
      if (r === 'today') { lo = NOW; hi = NOW }
      else if (r === 'yesterday') { lo = `${NOW} - 1`; hi = `${NOW} - 1` }
      else if (r === 'custom') {
        const f = _ymd(String(req.query?.from || '').slice(0, 10)); const t = _ymd(String(req.query?.to || '').slice(0, 10))
        if (f) { args.push(f); lo = `$${args.length}::date` }
        if (t) { args.push(t); hi = `$${args.length}::date` }
      }
      if (!lo && !hi) return []
      const inR = (e) => [lo && `${e} >= ${lo}`, hi && `${e} <= ${hi}`].filter(Boolean).join(' AND ')
      if (BOOKING_PAGES[page] !== 'latest') bookInRange = inR
      return [BOOKING_PAGES[page] === 'latest' ? `(${inR(latestBookDaySql())})` : bookedSql('', inR)]
    }
    // Assigned's registered-date filter also takes a repeat lead on the day it CAME
    // BACK, so it is in "Today" on the day it returned (regOrCameBackConds).
    // Converted is dated by the coach's PAYMENT date (the user's call, 2026-11-24),
    // like the Sales Board / Analytics Conversions and the Fixed Appointments
    // Converted filter — a lead registered 31 Oct who paid 12 Nov is November's.
    const payDayConds = () => {
      const r = String(req.query?.range || 'all')
      const PD = `(${PD_DATE_SQL('leads.')})`
      const NOW = `(now() AT TIME ZONE 'Asia/Kolkata')::date`
      if (r === 'today') return [`${PD} = ${NOW}`]
      if (r === 'yesterday') return [`${PD} = ${NOW} - 1`]
      if (r !== 'custom') return []
      const out = []
      const f = _ymd(String(req.query?.from || '').slice(0, 10)); const t = _ymd(String(req.query?.to || '').slice(0, 10))
      if (f) { args.push(f); out.push(`${PD} >= $${args.length}::date`) }
      if (t) { args.push(t); out.push(`${PD} <= $${args.length}::date`) }
      return out
    }
    const rangeConds = BOOKING_PAGES[page] ? bookRangeConds()
      : page === 'converted' ? payDayConds()
        : page === 'assigned' ? regOrCameBackConds(req, rp, args) : registeredRangeConds(req, 'registered_at', args)
    // Assigned date — a second, independent range on assigned_at, own query
    // keys so it can be set at the same time as the one above. Only the
    // Assigned tab's filter bar ever sends assignedRange/assignedFrom/
    // assignedTo, so every other bucket page reads 'all' here and this is a
    // no-op for them, same as the registered-date one already is in practice.
    const assignedConds = registeredRangeConds(req, 'assigned_at', args, {
      rangeKey: 'assignedRange', fromKey: 'assignedFrom', toKey: 'assignedTo',
    })
    // Whose lead a row is. RESULT cards (Booked · Cancelled · Rescheduled · Not Show
    // Up · Show Up · Not Picked · Not Booked) go by RECORD for a lead that changed
    // setter (RECORD_SQL): the old setter keeps what they did — inside the date
    // window, THEIR booking day — and the new one counts only their own work, so no
    // setter's count ever drops (the user's rule, 2026-11-19). Such a row is view
    // only for a setter who no longer has the lead (owner_name says whose it is).
    // Work lists (Assigned, Untouched, Call Back, Overall) stay the setter's bucket.
    // Leads that never moved keep the owner rule, so no other number changes.
    // 2026-11-24 the user changed this: EVERY card counts only for the setter who
    // has the lead NOW (latest setter) — earlier / in-between setters get nothing,
    // the same as Fixed Appointments' Setter column. RECORD_SQL stays for a switch
    // back (CREDIT_BY_RECORD = true restores the 2026-11-19 rule).
    // Booked alone keeps the record rule (RECORD_CREDIT_PAGES): each booking setter's count.
    const recordPage = (CREDIT_BY_RECORD || RECORD_CREDIT_PAGES.has(page)) && Boolean(RECORD_SQL[page])
    const bucketSql = (own) => (recordPage
      ? `((leads.assigned_user_id ${own} AND NOT ${rp.moved('leads.')} AND (${where}))
          OR (${rp.moved('leads.')} AND ${RECORD_SQL[page]('leads.', own, bookInRange)}))`
      : `leads.assigned_user_id ${own} AND (${where})`)
    const whereBucket = [bucketSql('= ANY($1::int[])'), ...rangeConds, ...assignedConds].join(' AND ')
    // ?perOwner=1 (admin's Sales → Setter "Caller insights" list): just this
    // bucket's count for each setter asked about, in one query.
    if (req.query?.perOwner) {
      const { rows: per } = recordPage
        ? await query(
          `SELECT o.id, COUNT(*)::int AS n FROM unnest($1::int[]) AS o(id) JOIN leads ON ${bucketSql('= o.id')}
            ${[...rangeConds, ...assignedConds].length ? `WHERE ${[...rangeConds, ...assignedConds].join(' AND ')}` : ''} GROUP BY o.id`, args)
        : await query(
          `SELECT assigned_user_id AS id, COUNT(*)::int AS n FROM leads WHERE ${whereBucket} GROUP BY assigned_user_id`, args)
      return res.json({ byOwner: Object.fromEntries(per.map((r) => [String(r.id), r.n])) })
    }
    // Assigned also says when this setter's NEXT call-back falls due, so the page
    // can re-fetch at that moment and the lead joins the list in its right place
    // (the list itself only holds call-backs that are already due).
    const nextDue = page === 'assigned'
      ? query(`SELECT min(follow_up_at) AS at FROM leads
                WHERE assigned_user_id = ANY($1::int[]) AND follow_up_at > now()
                  AND completed_at IS NULL AND next_batch_parked IS NOT TRUE`, [ownerId])
      : null
    args.push(limit, offset)
    const [{ rows }, due] = await Promise.all([query(
      `SELECT ${CALLER_LEAD_COLS}, ${rp.cols('leads.')},
              (SELECT ou.name FROM users ou WHERE ou.id = leads.assigned_user_id) AS owner_name,
              cn.lead_type, cn.online_booking, cn.offline_booking, cn.pay_status,
              COUNT(*) OVER() AS total_count
         FROM leads
         LEFT JOIN LATERAL (
           SELECT lead_type, online_booking, offline_booking, pay_status
             FROM call_notes WHERE lead_phone = leads.phone
             ORDER BY created_at DESC LIMIT 1
         ) cn ON TRUE
        WHERE ${whereBucket}
        ORDER BY ${order}
        LIMIT $${args.length - 1} OFFSET $${args.length}`,
      args,
    ), nextDue])
    if (page === 'assigned') await addPaidSheet(rows)
    const reply = pageReply(rows, limit, offset)
    if (due) reply.nextDueAt = due.rows[0]?.at || null
    res.json(reply)
  }),
)

// Incoming call → create a lead on the fly and hand it to THIS setter.
// The note endpoint's ownership guard is `assigned_user_id = req.userId`, so the
// assignment has to happen here at creation or the first save would 409.
adminRouter.post('/caller/lead', ah(async (req, res) => {
  if (req.role !== 'staff') return res.status(403).json({ error: 'setters only' })
  // Same normalisation the sheet importer uses, so an inbound "+91…" number
  // lands on the SAME row as the funnel's 10-digit one instead of duplicating.
  let phone = String(req.body?.phone || '').replace(/\D/g, '')
  if (phone.length === 12 && phone.startsWith('91')) phone = phone.slice(2)
  if (phone.length === 11 && phone.startsWith('0')) phone = phone.slice(1)
  if (phone.length < 10) return res.status(400).json({ error: 'a valid phone number is required' })
  phone = phone.slice(-10)
  const name = String(req.body?.name || '').trim().slice(0, 200)
  // Inbound-call leads are their own funnel ('incoming'), shown as "Incoming".
  const funnel = 'incoming'

  // An existing lead is REASSIGNED to the caller taking the call (per product
  // decision) — never silently refused. Existing name/funnel are kept unless the
  // row had none. `source` marks it inbound so it stays separable from ad leads.
  const { rows } = await query(
    `INSERT INTO leads (phone, name, funnel, source, source_detail, assigned_user_id, assigned_at, registered_at)
          VALUES ($1, NULLIF($2,''), $3, 'incoming', 'setter-inbound', $4, now(), now())
     ON CONFLICT (phone) DO UPDATE
        SET name             = COALESCE(NULLIF(EXCLUDED.name,''), leads.name),
            assigned_user_id = EXCLUDED.assigned_user_id,
            assigned_at      = now(),
            updated_at       = now()
      RETURNING phone, name, funnel, landing_page_url, paid, payment_status,
                batch_code, last_note_outcome, assigned_user_id`,
    [phone, name, funnel, req.userId],
  )
  res.json({ lead: rows[0] })
}))

// Move leads to another caller KEEPING their state (the user's call, 2026-11-15 —
// Caller insights → card → side panel → Move). Only the owner changes: the tag,
// last outcome, call-back time and every saved call stay as they are, so the new
// setter picks the lead up exactly where it was (a Call Back lead lands in their
// Call Back list with the same time). The previous setter keeps their call time and
// call count — those are their own call_notes / calls rows (caller_id), untouched.
// A lead with a booked 1:1 is never moved (it would orphan the appointment).
// Logged as kind 'moved' — not 'manual' — so a due call-back still reaches the new
// owner's Assigned queue (CALLER_PAGE_WHERE.assigned hides only 'manual').
// Several callers = split, one lead at a time in pick order, like /caller/transfer.
adminRouter.post('/caller/move-keep', ah(async (req, res) => {
  if (req.role !== 'admin') return res.status(403).json({ error: 'admins only' })
  const raw = Array.isArray(req.body?.toIds) ? req.body.toIds : [req.body?.toId]
  const toIds = [...new Set(raw.map(Number).filter((n) => Number.isInteger(n) && n > 0))]
  const phones = Array.isArray(req.body?.phones)
    ? [...new Set(req.body.phones.map((p) => String(p).trim()).filter(Boolean))].slice(0, 1000)
    : []
  if (!toIds.length || !phones.length) return res.status(400).json({ error: 'toIds and phones required' })
  const u = await query(`SELECT id, name FROM users WHERE id = ANY($1::int[]) AND enabled IS NOT FALSE`, [toIds])
  if (u.rows.length !== toIds.length) return res.status(404).json({ error: 'target caller not found or switched off' })
  const nameOf = new Map(u.rows.map((r) => [r.id, r.name]))
  const buckets = toIds.map(() => [])
  phones.forEach((p, i) => buckets[i % toIds.length].push(p))
  // From the Unassigned card (onlyUnassigned): a lead another manager handed out a
  // moment ago is left where it is — two managers can't both give it out.
  const onlyUnassigned = req.body?.onlyUnassigned === true
  // A manager may move a re-registered lead back to the setter it was taken from
  // (the user's call, 2026-11-19 — it used to be refused).
  const rpM = await repeatSql(query)
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const split = []
    let moved = 0
    let fresh = 0
    const sameSetter = 0 // kept in the reply for pages not yet reloaded
    for (let i = 0; i < toIds.length; i += 1) {
      if (!buckets[i].length) continue
      const r = await client.query(
        `UPDATE leads SET assigned_user_id = $1, assigned_at = now(), updated_at = now()
          WHERE phone = ANY($2::text[])
            AND assigned_user_id IS DISTINCT FROM $1
            AND (NOT ${LEAD_APPT_FIXED} OR ${rpM.held('leads.')})
            ${onlyUnassigned ? `AND ${NO_LIVE_OWNER}` : ''}
          RETURNING phone`,
        [toIds[i], buckets[i]],
      )
      moved += r.rowCount
      split.push({ id: toIds[i], name: nameOf.get(toIds[i]), moved: r.rowCount })
      if (r.rowCount) {
        const values = r.rows.map((_, j) => `($${j * 2 + 1}, $${j * 2 + 2}, 'moved')`).join(',')
        const flat = r.rows.flatMap((row) => [row.phone, toIds[i]])
        await client.query(`INSERT INTO lead_assignments (lead_phone, caller_id, kind) VALUES ${values}`, flat)
        // A repeat lead waiting for a manager becomes a Fresh "Repeat Lead".
        fresh += (await noteRepeatAssigned(client, r.rows.map((x) => x.phone), toIds[i], req.userId)).length
      }
    }
    await client.query('COMMIT')
    res.json({ transferred: moved, to: split.filter((x) => x.moved).map((x) => x.name).join(', '), split,
      repeatFresh: fresh, sameSetter, skipped: phones.length - moved - sameSetter })
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {})
    throw e
  } finally {
    client.release()
  }
}))

// Transfer leads to another caller (admin) — re-assigns the selected phones.
adminRouter.post('/caller/transfer', ah(async (req, res) => {
  if (req.role !== 'admin') return res.status(403).json({ error: 'admins only' })
  // `toIds` (many) supersedes `toId` (one). The single form is still accepted so
  // a client that hasn't been reloaded keeps working.
  const raw = Array.isArray(req.body?.toIds) ? req.body.toIds : [req.body?.toId]
  const toIds = [...new Set(raw.map(Number).filter((n) => Number.isInteger(n) && n > 0))]
  const phones = Array.isArray(req.body?.phones)
    ? [...new Set(req.body.phones.map((p) => String(p).trim()).filter(Boolean))].slice(0, 1000)
    : []
  if (!toIds.length || !phones.length) return res.status(400).json({ error: 'toIds and phones required' })
  const u = await query(`SELECT id, name FROM users WHERE id = ANY($1::int[]) AND enabled IS NOT FALSE`, [toIds])
  if (u.rows.length !== toIds.length) return res.status(404).json({ error: 'target caller not found or switched off' })
  const nameOf = new Map(u.rows.map((r) => [r.id, r.name]))

  // A lead has exactly ONE owner, so "transfer to several callers" means SPLIT
  // across them. Deal one lead at a time in the order the callers were picked,
  // so an uneven split differs by at most one lead per caller.
  const buckets = toIds.map(() => [])
  phones.forEach((p, i) => buckets[i % toIds.length].push(p))

  // One transaction — a half-applied split would leave the admin with no way to
  // tell which leads had already moved.
  const rpT = await repeatSql(query)
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const split = []
    let transferred = 0
    for (let i = 0; i < toIds.length; i += 1) {
      if (!buckets[i].length) continue
      // Reset the SAME queue-state fields /caller/reopen clears when handing a
      // lead back to a setter. Without this, a lead that already has call
      // history from its PREVIOUS owner (completed / parked / a stale note with
      // no follow-up date) keeps that state after the transfer, so it silently
      // fails the "Assigned" tab's WHERE clause for its new owner — it still
      // shows under Overall Leads (ownership is correct), just never on the tab
      // setters actually work from. Confirmed live: leads transferred this way
      // stayed invisible on the new setter's Assigned tab indefinitely.
      //
      // last_note_at ALSO has to be cleared, not just follow_up_at — the
      // Assigned bucket's WHERE is `last_note_at IS NULL OR (follow_up_at IS
      // NOT NULL AND follow_up_at <= now())`. Clearing follow_up_at alone while
      // leaving last_note_at set from the previous owner's call makes that
      // clause PERMANENTLY false (found this the hard way verifying live: the
      // first version of this fix cleared follow_up_at but left last_note_at,
      // which made row 9003091180 fail EVEN HARDER than before — no due
      // follow-up to ever satisfy the OR). last_note_at is a denormalized
      // "has this lead been called" cache (set to now() wherever a call note
      // is saved, e.g. line ~3268), not the call_notes audit trail itself, so
      // resetting it here doesn't erase any history — it just marks the lead
      // untouched for its NEW owner, matching LEAD_UNTOUCHED's own definition.
      const r = await client.query(
        `UPDATE leads SET
            assigned_user_id  = $1,
            assigned_at       = now(),
            pinned_at         = now(),
            last_note_outcome = NULL,
            last_note_at      = NULL,
            completed_at      = NULL,
            follow_up_at      = NULL,
            next_batch_parked = false,
            updated_at        = now()
          WHERE phone = ANY($2::text[])
            -- A lead with a booked appointment is NEVER moved to another setter
            -- (moving it would orphan the 1:1). Safety net: enforced here even if
            -- a stale client sends one, on top of the pre-filter in
            -- /caller/transfer-filter. See the Move Leads modal.
            AND (NOT ${LEAD_APPT_FIXED} OR ${rpT.held('leads.')})
            -- A manager may give a re-registered lead back to the setter it was
            -- taken from (the user's call, 2026-11-19).
          RETURNING phone`,
        [toIds[i], buckets[i]],
      )
      transferred += r.rowCount
      split.push({ id: toIds[i], name: nameOf.get(toIds[i]), moved: r.rowCount })
      // Tagged 'manual', same as /caller/manual-assign — this is an admin's
      // deliberate move, not Leads Logic's round-robin, and the Assigned
      // bucket (CALLER_PAGE_WHERE.assigned) reads this to keep a hand-moved
      // lead off the new owner's fresh-work queue while still showing it on
      // Overall Leads. The state reset just above still stands: the lead is
      // genuinely untouched BY ITS NEW OWNER and belongs wherever that reset
      // lands it once it's no longer excluded from Assigned specifically.
      if (r.rowCount) {
        const values = r.rows.map((_, j) => `($${j * 2 + 1}, $${j * 2 + 2}, 'manual')`).join(',')
        const flat = r.rows.flatMap((row) => [row.phone, toIds[i]])
        await client.query(`INSERT INTO lead_assignments (lead_phone, caller_id, kind) VALUES ${values}`, flat)
        // A repeat lead waiting for a manager → Fresh "Repeat Lead" (its newer
        // 'repeat_assign' row keeps it on the new setter's Assigned list).
        await noteRepeatAssigned(client, r.rows.map((x) => x.phone), toIds[i], req.userId)
      }
    }
    await client.query('COMMIT')
    res.json({ transferred, to: split.map((s) => s.name).join(', '), split })
  } catch (e) {
    await client.query('ROLLBACK')
    throw e
  } finally {
    client.release()
  }
}))

// Move Leads modal — classify a selected phone set against the 3 type filters
// (DNP / Junk / Unassigned) + the appointment-fixed rule, and return the
// ELIGIBLE subset (what may actually be moved) plus a skipped breakdown so the
// modal can show it and distribute only eligible leads to setters.
//   • Appointment-fixed leads are NEVER eligible — a booked 1:1 must not be
//     handed to another setter. (Also enforced in /caller/transfer as a net.)
//   • DNP / Junk / Unassigned are dropped only when their checkbox is UNticked
//     (inc* === false); an unticked type "need not to share" (per request).
// DNP/JUNK are the setter's latest call-note tag (same basis as the Sales Board
// status tiles via STATUS_CASE_SQL); Unassigned = no owner yet.
adminRouter.post('/caller/transfer-filter', ah(async (req, res) => {
  if (req.role !== 'admin') return res.status(403).json({ error: 'admins only' })
  const phones = Array.isArray(req.body?.phones)
    ? [...new Set(req.body.phones.map((p) => String(p).trim()).filter(Boolean))]
    : []
  const empty = { apptFixed: 0, dnp: 0, junk: 0, unassigned: 0, repeat: 0 }
  if (!phones.length) return res.json({ eligible: [], skipped: empty })
  // Default ON — an absent/true flag includes that type; only an explicit false excludes.
  const incDnp = req.body?.incDnp !== false
  const incJunk = req.body?.incJunk !== false
  const incUnassigned = req.body?.incUnassigned !== false
  // Re-registered leads the Repeat Lead Agent is holding for a manager: OUT of a
  // bulk hand-out unless asked for (the user's call, 2026-11-27 — a bulk morning
  // hand-out was giving DNP re-registrations straight back to the setter they were
  // cleared from). Default OFF, so an older client leaves them out too.
  const incRepeat = req.body?.incRepeat === true
  const rp = await repeatSql(query)
  const { rows } = await query(
    `SELECT l.phone,
            -- A repeat lead waiting for a manager is movable even though it still
            -- carries the date of a 1:1 that is over (coach marked Not converted).
            (${LEAD_APPT_FIXED} AND NOT ${rp.held('l.')}) AS appt_fixed,
            ${rp.held('l.')} AS is_repeat,
            (l.assigned_user_id IS NULL) AS unassigned,
            (cn.lead_tag = 'DNP') AS is_dnp,
            (cn.lead_tag = 'JUNK') AS is_junk
       FROM leads l
       ${CN_LATERAL_SQL('l')}
      WHERE l.phone = ANY($1::text[])`,
    [phones])
  const eligible = []
  const skipped = { ...empty }
  for (const r of rows) {
    if (r.appt_fixed) { skipped.apptFixed += 1; continue }        // never movable
    if (r.is_repeat && !incRepeat) { skipped.repeat += 1; continue }
    if (r.unassigned && !incUnassigned) { skipped.unassigned += 1; continue }
    if (r.is_dnp && !incDnp) { skipped.dnp += 1; continue }
    if (r.is_junk && !incJunk) { skipped.junk += 1; continue }
    eligible.push(r.phone)
  }
  res.json({ eligible, skipped })
}))

// Batch archive summary — every batch this setter has leads in, newest first,
// with total / completed counts. Feeds the "Previous Batches" page.
adminRouter.get(
  '/caller/batches',
  ah(async (req, res) => {
    if (req.role !== 'staff') return res.status(403).json({ error: 'setters only' })
    const { rows } = await query(
      `SELECT batch_code,
              COUNT(*)::int                                   AS total,
              COUNT(completed_at)::int                        AS completed,
              MIN(assigned_at)                                AS first_assigned,
              MAX(COALESCE(completed_at, last_note_at))       AS last_activity
         FROM leads
        WHERE assigned_user_id = ANY($1::int[]) AND batch_code IS NOT NULL AND batch_code <> ''
        GROUP BY batch_code
        ORDER BY batch_code DESC`,
      [ownerIdsOf(req)],
    )
    res.json(rows)
  }),
)

// Keep in LOCKSTEP with scripts/migrate-caller-engine.mjs (the DB CHECK).
const OUTCOMES = ['completed', 'follow_up', 'not_interested', 'not_picked', 'incomplete', 'auto_paused']
const DISCOVERY_REQUIRED = ['completed'] // only a booked 1:1 must carry the full discovery set

// Compute a lead tag from the note. JUNK is the ONLY automatic tag: it's set when
// the setter picks "Not Booked", and the decline reason is stored as the subtag.
// No HOT / WARM / COLD is ever derived — every other outcome returns null, which
// leaves whatever tag the lead already has untouched. An explicit leadTag (the
// admin's manual note modal) still wins.
function computeLeadTagV2(f) {
  if (f.leadTag) return String(f.leadTag).toUpperCase()
  const is = (v, s) => String(v || '').toLowerCase() === s
  if (f.outcome === 'not_interested' || is(f.interested, 'no')) return 'JUNK'
  return null
}

// The call-form save. A named function so an approved lead claim can replay the
// setter's saved form through exactly the same rules.
async function saveCallNoteRoute(req, res) {
    // Setters save their own leads; an admin (editing from Appoint Fix → Leads)
    // may save ANY lead, acting as its assigned setter (or on an unassigned one).
    if (req.role !== 'staff' && req.role !== 'admin') return res.status(403).json({ error: 'not allowed' })
    const phone = String(req.params.phone).trim()   // exact lead PK (test leads carry a letter suffix)
    const b = req.body || {}
    const outcome = String(b.outcome || '')
    if (!OUTCOMES.includes(outcome)) return res.status(400).json({ error: 'invalid outcome' })

    // Only a booked 1:1 needs the full discovery set. "Not Booked" and "Call back"
    // often come from calls where the customer was never really reached (switch
    // off / no ring / out of service), so demanding sugar level, age, gender etc.
    // there would block the setter from saving a legitimate outcome.
    if (DISCOVERY_REQUIRED.includes(outcome)) {
      const need = {
        name: b.name, sugarLevel: b.sugarLevel, age: b.age, gender: b.gender,
        professional: b.professional, location: b.location,
      }
      const missing = Object.entries(need).filter(([, v]) => !String(v ?? '').trim()).map(([k]) => k)
      if (missing.length) return res.status(400).json({ error: `missing required fields: ${missing.join(', ')}` })
    }
    // These stay required regardless — they're the point of the outcome.
    if (outcome === 'not_interested' && !String(b.declineReason || '').trim())
      return res.status(400).json({ error: 'decline reason required' })
    if (outcome === 'follow_up' && !String(b.remarks || '').trim())
      return res.status(400).json({ error: 'a note is required for a call back' })

    // Follow-up must carry a future datetime.
    let followUpAt = null
    if (outcome === 'follow_up') {
      const ts = new Date(b.followUpAt || '')
      if (!b.followUpAt || Number.isNaN(ts.getTime()) || ts.getTime() <= Date.now())
        return res.status(400).json({ error: 'follow-up needs a future date & time' })
      followUpAt = ts.toISOString()
    }

    const nextBatch = String(b.nextBatchJoining || '').toLowerCase() === 'yes' || Boolean(b.nextBatch)
    // Subtag = the reason behind the outcome. Call backs carry it too, so a DNP
    // that's queued for a retry keeps "switch off" / "no ring" alongside its tag.
    const subtag = outcome === 'not_interested' ? (b.declineReason || 'declined')
      : (outcome === 'not_picked' || outcome === 'follow_up') ? (b.unreachableReason || null) : null
    const leadTag = computeLeadTagV2({ ...b, outcome })
    const callId = Number(b.callId) || null

    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      // Ownership guard — the lead must still be assigned to this caller.
      const isAdmin = req.role === 'admin'
      const OWN_SQL = `SELECT assigned_user_id, appt_at, hc_user_id, hc_status, hc_data, converted FROM leads WHERE phone = $1 AND assigned_user_id = $2 FOR UPDATE`
      let own = await client.query(
        isAdmin
          ? `SELECT assigned_user_id, appt_at, hc_user_id, hc_status, hc_data, converted FROM leads WHERE phone = $1 FOR UPDATE`
          : OWN_SQL,
        isAdmin ? [phone] : [phone, req.userId],
      )
      // Repeat Lead Agent race (the user's rule, 2026-11-19): the agent cleared this
      // setter's lead because the person registered again — while the setter was
      // BOOKING them on the phone. If nobody else has it yet the booking stands and
      // the lead goes back to them: a booking is never lost, and there is never a
      // second owner. Same lock order as the agent (lead row first).
      let repeatMoved = false
      if (own.rowCount === 0 && !isAdmin && await repeatReady((s, a) => client.query(s, a))) {
        const { rows: [held] } = await client.query(
          `SELECT r.id, r.prev_setter_id FROM leads l
             JOIN lead_repeats r ON r.phone = l.phone
            WHERE l.phone = $1 AND l.assigned_user_id IS NULL AND r.action = 'cleared' AND r.assigned_to IS NULL
              AND r.id = (SELECT max(r2.id) FROM lead_repeats r2 WHERE r2.phone = l.phone AND NOT r2.dry_run
                           AND r2.action IN ('kept', 'cleared', 'unassigned'))
            FOR UPDATE OF l, r`, [phone])
        repeatMoved = Boolean(held)
        // A booking OR a call back the customer just asked for — both mean the
        // setter reached them on that call (a follow up stays with its setter).
        if (held && Number(held.prev_setter_id) === Number(req.userId)
          && ((outcome === 'completed' && b.apptDt) || outcome === 'follow_up')) {
          // assigned_at a hair before this transaction's now(), so the booking note
          // saved below already counts as "called since" — no red row is left behind.
          await client.query(
            `UPDATE lead_repeats SET assigned_to = $2, assigned_by = $2, assigned_at = now() - interval '1 millisecond',
                    updated_at = now(), reason = reason || ' The setter reached them on that call (booked / call back) — given back to them.'
              WHERE id = $1`, [held.id, req.userId])
          await client.query(`UPDATE leads SET assigned_user_id = $2, assigned_at = now(), updated_at = now() WHERE phone = $1`, [phone, req.userId])
          await client.query(`INSERT INTO lead_assignments (lead_phone, caller_id, kind) VALUES ($1, $2, 'repeat_reclaim')`, [phone, req.userId])
          own = await client.query(OWN_SQL, [phone, req.userId])
        }
      }
      if (own.rowCount === 0) {
        await client.query('ROLLBACK')
        if (isAdmin) return res.status(404).json({ error: 'lead not found' })
        return res.status(409).json({
          error: 'lead is no longer assigned to you',
          message: repeatMoved
            ? 'This person registered again, so the lead went to Unassigned for a manager to give out. Your form is kept as a draft.'
            : 'This lead has moved to another setter. Your form is kept as a draft.',
        })
      }
      // The setter this note is attributed to: for staff it's themselves; for an
      // admin edit it's the lead's current assigned setter (null if unassigned).
      const ownerId = isAdmin ? (own.rows[0].assigned_user_id || null) : req.userId

      // ---- A fixed appointment can be MOVED or CANCELLED (setter AND admin) ----
      // until the coach has acted on it: consult taken / showed up / converted.
      // From then on the 1:1 is part of the coach's record and stays locked.
      //   · 1:1 Booked with a different slot  → RESCHEDULE (appt_at moves).
      //   · Not Booked / DNP / Call back sent with cancelAppt → CANCEL (appt_at
      //     cleared, coach released, that booking stops counting as booked).
      //   · any other save on a booked lead (e.g. an 'incomplete' bail-out when
      //     the form times out) keeps the slot exactly — only an explicit cancel
      //     ever drops an appointment.
      const cur = own.rows[0]
      const curAppt = cur.appt_at ? new Date(cur.appt_at).toISOString() : null
      if (b.apptDt && Number.isNaN(new Date(b.apptDt).getTime())) {
        await client.query('ROLLBACK')
        return res.status(400).json({ error: 'invalid appointment date & time' })
      }
      const newAppt = b.apptDt ? new Date(b.apptDt).toISOString() : null
      const consultLocked = apptConsultLocked(cur)
      const cancelAppt = Boolean(curAppt) && b.cancelAppt === true
        && ['not_interested', 'not_picked', 'follow_up'].includes(outcome)
      const reschedule = Boolean(curAppt) && outcome === 'completed' && Boolean(newAppt) && newAppt !== curAppt
      if (consultLocked && (cancelAppt || reschedule)) {
        await client.query('ROLLBACK')
        return res.status(409).json({ error: 'appointment_locked' })
      }
      // A SETTER on a booked lead (coach not involved yet) may only Reschedule or
      // mark Not Booked. Any other change to the booking — re-saving 1:1 Booked to
      // edit its details, DNP, Call back — needs a manager-approved change request
      // (Sales → Requests), and that one save uses it up. An approval also covers a
      // Reschedule / Not Booked made from the opened full form. Plain call attempts
      // that keep the slot (DNP card, auto-pause, an 'incomplete' bail-out) are not
      // changes. Managers and admins (req.role 'admin') are never gated.
      const touchesBooking = outcome === 'completed' || outcome === 'not_interested' || cancelAppt
      // Once a coach holds the 1:1 it is theirs (the user's rule, 2026-11-17): a
      // setter can't move, cancel or change it — only the coach's "Not showed up"
      // hands it back. Managers / admins are not gated.
      if (req.role === 'staff' && cur.hc_user_id && curAppt && (touchesBooking || reschedule)) {
        await client.query('ROLLBACK')
        return res.status(409).json({ error: 'with_coach', message: 'A health coach has this 1:1 now — only the coach can change it.' })
      }
      let changeReqId = null
      if (req.role === 'staff' && curAppt && !consultLocked && touchesBooking) {
        if (await apptChangeExists(client)) {
          const { rows: [ok] } = await client.query(
            `SELECT id FROM appt_change_requests
              WHERE lead_phone = $1 AND setter_id = $2 AND status = 'approved'
              ORDER BY decided_at DESC LIMIT 1 FOR UPDATE`,
            [phone, req.userId],
          )
          changeReqId = ok?.id || null
        }
        const allowedWithout = reschedule || (cancelAppt && outcome === 'not_interested')
        if (!changeReqId && !allowedWithout) {
          await client.query('ROLLBACK')
          return res.status(409).json({ error: 'change_needs_approval' })
        }
      }
      // What this save really did, for Audit Logs + the Attendance activity list.
      res.locals.audit = noteAudit({ phone, outcome, hadAppt: Boolean(curAppt), reschedule, cancelAppt, approved: Boolean(changeReqId), b })
      if (cancelAppt) b.apptDt = null
      else if (curAppt && !reschedule) b.apptDt = curAppt
      // A move is filed on its note as 'rescheduled' so it never counts as a second
      // booking (see BOOKING_NOTE). Editing a saved note leaves the marker alone.
      const noteApptStatus = reschedule ? 'rescheduled' : null

      // Hourly appointment cap. Checked before anything is written, so a refused
      // booking leaves no ledger row behind.
      //
      // The FOR UPDATE above only locks THIS lead — two setters booking two
      // different leads into the same hour would both read the same count and
      // both pass. An advisory lock keyed on the hour serialises exactly those
      // bookings (and only those); it releases with the transaction.
      if (b.apptDt && (!curAppt || reschedule)) { // an unchanged fixed slot isn't a new booking
        const cap = await getApptHourLimit()
        if (cap > 0) {
          const hourKey = `appt_hour:${new Date(b.apptDt).toISOString().slice(0, 13)}`
          await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [hourKey])
          const { rows: [hit] } = await client.query(
            `SELECT count(*)::int AS n FROM leads
              WHERE appt_at >= date_trunc('hour', $1::timestamptz)
                AND appt_at <  date_trunc('hour', $1::timestamptz) + interval '1 hour'
                AND phone <> $2`,
            [b.apptDt, phone],
          )
          if (hit.n >= cap) {
            await client.query('ROLLBACK')
            return res.status(409).json({ error: 'appointment_hour_full', cap, booked: hit.n })
          }
        }
      }

      // Immutable ledger row for a NEW call — but EDITING an already-saved note
      // (client sends noteId) must correct that same row instead, or every
      // correction pads the timeline with a stale near-duplicate carrying the
      // old appointment/remarks alongside the fixed one. caller_id/call_id are
      // left untouched on an edit — it's a content correction, not a
      // reattribution of who actually took the call.
      // Columns match the post-call form's question set; the retired discovery
      // columns (confirm_range, hba1c, …) stay on the table for historical rows
      // but are no longer written.
      const editNoteId = Number(b.noteId) || null
      let noteId
      if (editNoteId) {
        const { rows: updRows } = await client.query(
          `UPDATE call_notes SET
              batch_code = COALESCE($3, batch_code), remarks = $4, outcome = $5, follow_up_at = $6,
              interested = $7, lead_tag = $8, outcome_subtag = $9, lead_type = $10,
              online_booking = $11, offline_booking = $12, sugar_level = $13, age = $14, gender = $15,
              l1_detox = $16, professional = $17, location = $18, appt_dt = $19, appt_status = COALESCE($20, appt_status),
              pay_status = $21, decline_reason = $22, unreachable_reason = $23, call_status = $24
            WHERE id = $1 AND lead_phone = $2
            RETURNING id`,
          [
            editNoteId, phone, b.batchCode || null, b.remarks || null, outcome, followUpAt,
            b.interested || null, leadTag, subtag, b.leadType || null, b.onlineBooking || null,
            b.offlineBooking || null, b.sugarLevel || null, b.age || null, b.gender || null,
            b.l1Detox || null, b.professional || null, b.location || null,
            b.apptDt || null, null, b.payStatus || null, // an edit keeps the note's appt_status marker
            b.declineReason || null, b.unreachableReason || null, b.callStatus || null,
          ],
        )
        if (!updRows.length) {
          await client.query('ROLLBACK')
          return res.status(404).json({ error: 'note not found' })
        }
        noteId = updRows[0].id
      } else {
        const { rows: noteRows } = await client.query(
          `INSERT INTO call_notes
             (lead_phone, caller_id, call_id, batch_code, remarks, outcome, follow_up_at, interested,
              lead_tag, outcome_subtag, lead_type, online_booking, offline_booking,
              sugar_level, age, gender, l1_detox, professional, location,
              appt_dt, appt_status, pay_status, decline_reason, unreachable_reason, call_status)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25)
           RETURNING id`,
          [
            phone, ownerId, callId, b.batchCode || null, b.remarks || null, outcome, followUpAt,
            b.interested || null, leadTag, subtag, b.leadType || null, b.onlineBooking || null,
            b.offlineBooking || null, b.sugarLevel || null, b.age || null, b.gender || null,
            b.l1Detox || null, b.professional || null, b.location || null,
            b.apptDt || null, noteApptStatus, b.payStatus || null,
            b.declineReason || null, b.unreachableReason || null, b.callStatus || null,
          ],
        )
        noteId = noteRows[0].id
      }

      // Settings → Forms: answers to the fields an admin added to the setter
      // form live on the lead (hc_data.form_extra.setter — call_notes has no
      // spare column), merged so a coach's own data is untouched.
      const setterExtra = cleanFormExtra(b.extra, (await readLeadForms()).setter.fields)
      if (setterExtra) {
        await client.query(
          `UPDATE leads SET hc_data = COALESCE(hc_data, '{}'::jsonb) || jsonb_build_object('form_extra',
                  COALESCE(hc_data->'form_extra', '{}'::jsonb) || jsonb_build_object('setter',
                    COALESCE(hc_data->'form_extra'->'setter', '{}'::jsonb) || $2::jsonb))
            WHERE phone = $1`,
          [phone, JSON.stringify(setterExtra)],
        )
      }

      // Single-save guard: bind the note to its call; if another tab already saved
      // this call, roll back (don't double-list / double-note).
      if (callId) {
        const bind = await client.query(
          `UPDATE calls SET note_id = $2, status = 'completed', updated_at = now()
             WHERE id = $1 AND caller_id = $3 AND note_id IS NULL`,
          [callId, noteId, req.userId],
        )
        if (bind.rowCount === 0) {
          await client.query('ROLLBACK')
          return res.status(409).json({ error: 'this call was already saved' })
        }
      }
      // The approved change is used up by this save — a second edit needs a new request.
      if (changeReqId) {
        await client.query(
          `UPDATE appt_change_requests SET status = 'used', used_at = now(), used_note_id = $2 WHERE id = $1`,
          [changeReqId, noteId],
        )
      }

      // Denormalized lead state. nextBatch parking wins over a completed outcome.
      const completedAt =
        !nextBatch && ['completed', 'not_interested', 'incomplete'].includes(outcome) ? 'now()' : 'NULL'
      // A 1:1 Booked ('completed') lands on Completed Calls as a FRESH lead — so any
      // earlier JUNK / DNP / CALL BACK tag is cleared rather than carried over.
      // Every other outcome keeps its existing tag unless a new one is supplied.
      // ($4 alone = use an explicitly-supplied tag, otherwise NULL → cleared.)
      const tagSet = outcome === 'completed' ? '$4' : 'COALESCE($4, lead_tag)'
      await client.query(
        `UPDATE leads SET
            last_note_outcome        = $2,
            last_note_at             = now(),
            last_note_interested     = $3,
            lead_tag                 = ${tagSet},
            last_note_outcome_subtag = $5,
            follow_up_at             = $6,
            batch_code               = COALESCE($7, batch_code),
            name                     = COALESCE(NULLIF($10, ''), name),
            -- Denormalised from call_notes.appt_dt so the Fixed Appointments
            -- calendar (which reads leads) can see setter-booked 1:1s.
            -- COALESCE keeps a previously booked slot when a later note omits it.
            appt_at                  = COALESCE($11::timestamptz, appt_at),
            completed_at             = ${completedAt},
            next_batch_parked        = $8,
            next_batch_parked_at     = CASE WHEN $8 THEN now() ELSE next_batch_parked_at END,
            pinned_at                = NULL,
            updated_at               = now()
          WHERE phone = $1 AND ($9::int IS NULL OR assigned_user_id = $9)`,
        [phone, outcome, b.interested || null, leadTag, subtag, followUpAt, b.batchCode || null, nextBatch, ownerId,
          String(b.name || '').trim(), b.apptDt || null],
      )

      // CANCEL a fixed 1:1 (checked above: not yet consulted / converted).
      // 1) The current appointment's booking notes stop counting as booked —
      //    marked 'cancelled', never deleted, so the timeline still shows the
      //    booking and the change. Only THIS appointment's notes: ones saved after
      //    the last concluded (no-show) attempt in appt_history, so an earlier
      //    round that really was booked keeps counting.
      // 2) The lead loses the slot and its coach hand-over (it never reached a
      //    consult), so it leaves Fixed Appointments and the coach's list.
      //    appt_round / appt_history are left alone — those record no-shows.
      // A SETTER's Not Booked made with a manager-approved correction (not the
      // booked-lead form's Cancelled button, which sends cancelKind 'cancelled')
      // means the 1:1 was never really booked: its notes are filed 'removed' and
      // stop counting everywhere (the user's rule, 2026-11-17).
      const cancelMark = (changeReqId && outcome === 'not_interested' && b.cancelKind !== 'cancelled') ? 'removed' : 'cancelled'
      if (cancelAppt) {
        await client.query(
          `UPDATE call_notes SET appt_status = $3
            WHERE lead_phone = $1 AND id <> $2 AND appt_dt IS NOT NULL AND outcome = 'completed'
              AND COALESCE(appt_status, '') NOT IN ('cancelled', 'removed')
              AND created_at > COALESCE((
                    SELECT max((h->>'appt_at')::timestamptz)
                      FROM leads l, jsonb_array_elements(
                             CASE WHEN jsonb_typeof(l.appt_history) = 'array' THEN l.appt_history ELSE '[]'::jsonb END) h
                     WHERE l.phone = $1 AND COALESCE(h->>'appt_at', '') ~ '^[0-9]{4}-'), '-infinity'::timestamptz)`,
          [phone, noteId, cancelMark],
        )
        await client.query(
          `UPDATE leads SET appt_at = NULL, hc_user_id = NULL, hc_assigned_at = NULL,
                  hc_status = '', hc_data = (CASE WHEN hc_data->'form_extra' ? 'setter' THEN jsonb_build_object('form_extra', jsonb_build_object('setter', hc_data->'form_extra'->'setter')) ELSE '{}'::jsonb END), updated_at = now()
            WHERE phone = $1 AND NOT ${SALE_LOCKED_SQL()}`,   // never wipes an approved sale (2026-11-23)
          [phone],
        )
      }

      // Incoming-call online payment — the setter ticked "Online payment done" on
      // a lead the funnel never marked paid (they paid on the phone / a link).
      // This genuinely marks the lead paid, so it counts in the dashboard's
      // ONLINE orders and therefore in CPL — hence payment_status 'success', the
      // same value a real Razorpay capture writes. Only ever upgrades.
      const onlinePaid = b.onlinePaid === true || String(b.onlinePaid).toLowerCase() === 'true'
      if (onlinePaid) {
        await client.query(
          `UPDATE leads SET
              paid = true,
              paid_at = COALESCE(paid_at, now()),
              payment_status = 'success',
              updated_at = now()
            WHERE phone = $1 AND ($2::int IS NULL OR assigned_user_id = $2) AND paid IS NOT TRUE`,
          [phone, ownerId],
        )
      }

      // Offline appointment payment — the "Offline Paid?" toggle decides whether a
      // setter-booked 1:1 counts as a PAID appointment (customer paid the ₹50/₹199
      // amount offline, regardless of funnel tier) or a FREE one. Leads who already
      // paid ONLINE (payment_status = 'success') are never downgraded.
      if (outcome === 'completed' && !onlinePaid) {
        const offlinePaid = b.offlinePaid === true || String(b.offlinePaid).toLowerCase() === 'true'
        if (offlinePaid) {
          // Toggle ON + appointment fixed → mark paid (offline / manual).
          await client.query(
            `UPDATE leads SET
                paid = true,
                paid_at = COALESCE(paid_at, now()),
                payment_status = CASE WHEN payment_status = 'success' THEN payment_status ELSE 'manual' END,
                updated_at = now()
              WHERE phone = $1 AND ($2::int IS NULL OR assigned_user_id = $2)`,
            [phone, ownerId],
          )
        } else {
          // Toggle OFF + appointment fixed → free appointment (keep online payers paid).
          // COALESCE is load-bearing: payment_status is NULL for most leads (they
          // never started a checkout), and `NULL = 'success'` is NULL — not FALSE.
          // leads.paid is NOT NULL, so the bare comparison threw a constraint
          // violation and the setter's whole "1:1 Booked" save failed.
          await client.query(
            `UPDATE leads SET paid = COALESCE(payment_status = 'success', false), updated_at = now()
              WHERE phone = $1 AND ($2::int IS NULL OR assigned_user_id = $2)`,
            [phone, ownerId],
          )
        }
      }

      // Atomic auto-pause (agent-retry cap hit): fire-once via the is_active guard.
      let paused = false
      const pauseReason = String(b.pauseReason || 'agent_retry_cap').slice(0, 60)
      if (outcome === 'auto_paused') {
        const p = await client.query(
          `UPDATE users SET is_active = false, auto_paused_at = now(), auto_pause_reason = $2
             WHERE id = $1 AND is_active = true`,
          [req.userId, pauseReason],
        )
        paused = p.rowCount === 1
      }

      await client.query('COMMIT')
      res.json({ ok: true, lead_tag: leadTag, paused })

      // WhatsApp Retargeting: the board that starts from this status sends its template now
      // (lib/wa-retarget.js — fire-and-forget; real sends only with WA_RETARGET_SEND=true).
      {
        const waStatus = outcome === 'not_picked' ? 'dnp'
          : outcome === 'follow_up' ? 'callback'
          : outcome === 'not_interested' && cancelAppt ? 'cancelled'   // a booked 1:1 called off ("Cancelled")
          : outcome === 'completed' && reschedule ? 'rescheduled'
          : outcome === 'completed' && !curAppt && b.apptDt ? 'appt_fixed'   // a new booking, not an edit
          : null
        if (waStatus) waRetargetOnStatus({ phone, status: waStatus, by: req.userId || 'admin' })
      }

      // Post-commit side effects — wrapped so a realtime/CAPI hiccup can't 500 a saved note.
      try {
        publish(req.userId, 'lead.note_saved', { phone, outcome, lead_tag: leadTag })
        if (paused) {
          publish(req.userId, 'caller.paused', { reason: pauseReason })
          publishAdmin('caller.paused', { userId: req.userId, reason: pauseReason })
        }
        if (outcome === 'completed') {
          query(`SELECT fbc, fbp, application_event_id FROM leads WHERE phone = $1`, [phone])
            .then((r) => {
              if (!r.rows[0]?.application_event_id) return null
              return sendCapiEvent({
                event_name: 'ShowUp',
                event_id: `showup_${phone}_${new Date().toISOString().slice(0, 10)}`,
                phone, fbc: r.rows[0].fbc, fbp: r.rows[0].fbp,
              })
            })
            .catch(() => {})
        }
      } catch { /* never fail a saved note on a side effect */ }
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {})
      throw e
    } finally {
      client.release()
    }
  }
// Also run for a setter's approved lead claim (/lead-claims/:id/decide), which
// passes the same { role, userId, params, body } shape and a small res stand-in.
adminRouter.post('/caller/note/:phone', ah(saveCallNoteRoute))

// Smartflo hangup for ONE provider call id. Tries the id as returned, then
// without the "DR4-D3-" server prefix (the recording URL + call_flow use the
// bare epoch.seq form, so that's the fallback).
async function providerHangup(tataId) {
  const { apiBase, apiToken } = config.telephony.smartflo
  if (!apiToken) return { ok: false, j: { reason: 'not-configured' } }
  if (!tataId) return { ok: false, j: { reason: 'no-provider-id' } }
  const base = (apiBase || 'https://api-smartflo.tatateleservices.com/v1').replace(/\/$/, '')
  const tryHangup = async (id) => {
    try {
      const r = await fetch(`${base}/call/hangup`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiToken}`, 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ call_id: id }),
      })
      const j = await r.json().catch(() => ({}))
      return { ok: r.ok && j.success !== false, j }
    } catch (e) { return { ok: false, j: { error: String(e.message).slice(0, 120) } } }
  }
  let out = await tryHangup(tataId)
  const stripped = String(tataId).replace(/^[A-Za-z0-9]+-[A-Za-z0-9]+-/, '')
  if (!out.ok && stripped && stripped !== tataId) out = await tryHangup(stripped)
  return out
}

// Statuses meaning the line is still up — the sub-terminal half of RANK in
// lib/telephony/events.js (terminal = hangup / *_missed / completed / failed).
const CALL_LIVE_STATUSES = [
  'initiated', 'dialing', 'agent_ringing', 'agent_answered',
  'customer_ringing', 'customer_answered',
]

// ONE live call per setter, enforced server-side. Pressing DNP re-dials the same
// lead and saving a note advances to the next one; both used to place the new
// call while the old leg was still up, so Smartflo held TWO live calls for the
// same setter. Cut anything still open before dialling again.
async function endLiveCallsFor(callerId) {
  const { rows } = await query(
    `SELECT id, provider_hangup_id FROM calls
      WHERE caller_id = $1 AND status = ANY($2::text[])
        AND created_at > now() - interval '2 hours'`,
    [callerId, CALL_LIVE_STATUSES],
  )
  for (const c of rows) {
    const out = await providerHangup(c.provider_hangup_id).catch(() => ({ ok: false, j: {} }))
    if (!out.ok) {
      // eslint-disable-next-line no-console
      console.warn(`[dial] could not cut call ${c.id} at the provider:`, JSON.stringify(out.j).slice(0, 120))
    }
    // Mark it terminal either way — the guard above must not keep seeing it as
    // live, and 'hangup' is rank 6 so a real later event can't downgrade it.
    await query(
      `UPDATE calls SET status = 'hangup', hangup_at = COALESCE(hangup_at, now()), updated_at = now()
        WHERE id = $1`, [c.id],
    ).catch(() => {})
  }
  return rows.length
}

// Start an auto-call: write the calls row FIRST (survives a provider error), then
// ring via the provider. The form opens only when the SSE customer.answered lands.
adminRouter.post(
  '/caller/dial',
  ah(async (req, res) => {
    if (req.role !== 'staff') return res.status(403).json({ error: 'callers only' })
    const rawPhone = String(req.body?.phone || '').trim()   // exact lead PK (test leads carry a letter suffix)
    const phone = rawPhone.replace(/\D/g, '')                // digits only — the number actually dialled
    if (!phone) return res.status(400).json({ error: 'phone required' })
    const own = await query(
      `SELECT phone, batch_code FROM leads WHERE phone = $1 AND assigned_user_id = $2`, [rawPhone, req.userId])
    if (!own.rowCount) return res.status(409).json({ error: 'lead is not assigned to you' })
    const me = await query(`SELECT sf_ext, sf_agent, is_active FROM users WHERE id = $1`, [req.userId])
    if (me.rows[0]?.is_active === false) return res.status(423).json({ error: 'account paused — contact admin' })

    // Cut any call this setter still has up before ringing the next one, so the
    // provider never holds two live calls for one agent. AWAITED on purpose —
    // the whole bug was the new call being placed before the old one ended.
    const cut = await endLiveCallsFor(req.userId)
    if (cut) {
      // eslint-disable-next-line no-console
      console.log(`[dial] cut ${cut} still-live call(s) for caller ${req.userId} before dialling`)
    }

    // TEST leads only (batch_code = 'TEST') dial the test handset, so a batch of
    // seeded leads can be worked one-by-one against one number. REAL leads always
    // dial their own phone — this never affects live telecalling.
    const testDest = (config.telephony.smartflo.testDestination || '').replace(/\D/g, '')
    const dialPhone = (own.rows[0].batch_code === 'TEST' && testDest) ? testDest : phone

    const { rows } = await query(
      `INSERT INTO calls (lead_phone, caller_id, provider, agent_ext, status)
       VALUES ($1, $2, $3, $4, 'initiated') RETURNING id`,
      [rawPhone, req.userId, config.telephony.provider, me.rows[0]?.sf_ext || null],
    )
    const callId = rows[0].id
    // Reset the caller's idle clock — they just placed a call (page-block feature).
    await query(`UPDATE users SET last_active_at = now() WHERE id = $1`, [req.userId]).catch(() => {})
    try {
      const { providerCallId, raw } = await placeCall({
        agentExt: me.rows[0]?.sf_ext || null,
        agentPhone: me.rows[0]?.sf_agent || null,
        customerPhone: dialPhone,
        callId,
      })
      // Tata's click_to_call response returns call_id (e.g. "DR4-D3-1784…") — the
      // identifier the hangup API needs. Store it so the setter can end the call
      // from the CRM.
      const tataCallId = raw?.call_id || raw?.callId || null
      await query(
        `UPDATE calls SET provider_call_id = COALESCE($2, provider_call_id),
                          provider_hangup_id = COALESCE($3, provider_hangup_id),
                          status = 'dialing', updated_at = now()
          WHERE id = $1`,
        [callId, providerCallId || null, tataCallId])
      res.json({ ok: true, callId, providerCallId: providerCallId || null })
    } catch (e) {
      await query(`UPDATE calls SET status = 'failed', error = $2, updated_at = now() WHERE id = $1`,
        [callId, String(e.message).slice(0, 200)]).catch(() => {})
      res.status(502).json({ error: e.message, callId })
    }
  }),
)

// End the live Tata call from the CRM (the setter "cuts" the call here instead of
// on the softphone). Looks up the stored Tata call_id and calls Smartflo's hangup
// API. Best-effort: a mock/pre-feature call or a failed hangup never errors the UI.
adminRouter.post('/caller/hangup', ah(async (req, res) => {
  if (req.role !== 'staff' && req.role !== 'admin') return res.status(403).json({ error: 'forbidden' })
  const callId = Number(req.body?.callId) || null
  const rawPhone = String(req.body?.phone || '').trim()
  let call = null
  if (callId) {
    const r = await query(`SELECT id, caller_id, provider_hangup_id FROM calls WHERE id = $1`, [callId])
    call = r.rows[0] || null
  } else if (rawPhone) {
    const r = await query(
      `SELECT id, caller_id, provider_hangup_id FROM calls
        WHERE lead_phone = $1 AND created_at > now() - interval '30 minutes'
        ORDER BY created_at DESC LIMIT 1`, [rawPhone])
    call = r.rows[0] || null
  }
  if (!call) return res.status(404).json({ error: 'no call' })
  if (req.role === 'staff' && call.caller_id !== req.userId) return res.status(403).json({ error: 'not your call' })
  const tataId = call.provider_hangup_id
  if (!tataId) return res.json({ ok: false, reason: 'no-provider-id' }) // mock / older call

  const out = await providerHangup(tataId)
  // Mark it terminal locally too, so the one-live-call guard in /caller/dial and
  // the caller's own UI agree the line is down even if the provider event lags.
  await query(
    `UPDATE calls SET status = 'hangup', hangup_at = COALESCE(hangup_at, now()), updated_at = now()
      WHERE id = $1 AND status = ANY($2::text[])`,
    [call.id, CALL_LIVE_STATUSES],
  ).catch(() => {})
  // eslint-disable-next-line no-console
  console.log('[smartflo] hangup call', call.id, 'id=' + tataId, '→', JSON.stringify(out.j).slice(0, 160))
  return res.json({ ok: out.ok, result: out.j })
}))

// Admin resumes a paused caller (a caller can never self-resume). Syncs via SSE.
adminRouter.post(
  '/caller/resume/:id',
  ah(async (req, res) => {
    if (req.role !== 'admin') return res.status(403).json({ error: 'admins only' })
    const id = Number(req.params.id)
    const { rowCount } = await query(
      `UPDATE users SET is_active = true, auto_paused_at = NULL, auto_pause_reason = NULL,
              last_active_at = now() WHERE id = $1`, [id])
    if (rowCount) { publish(id, 'caller.resumed', {}); publishAdmin('caller.resumed', { userId: id }) }
    res.json({ ok: true })
  }),
)

// ---- Page Block: auto-block idle setters (Appoint Fix → Settings) ----
// Config { enabled, minutes } lives in the settings store. A setter who has open
// assigned leads but hasn't dialled / been assigned / resumed within `minutes`
// gets is_active=false (their call console is locked), surfaced on the
// Notifications page where an admin can Resume them.
export async function getPageBlockConfig() {
  let cfg = {}
  try { cfg = JSON.parse((await getSettingRaw('page_block')) || '{}') } catch { cfg = {} }
  return { enabled: !!cfg.enabled, minutes: Math.max(1, Math.floor(Number(cfg.minutes) || 30)) }
}

// Block every telecaller who is active, still has open leads, and whose most
// recent activity (last dial / lead assignment / resume) is older than `minutes`.
export async function autoBlockIdleSetters(minutes) {
  const m = Math.max(1, Math.floor(Number(minutes) || 0))
  const { rows } = await query(
    `UPDATE users u SET is_active = false, auto_paused_at = now(), auto_pause_reason = 'inactivity'
      WHERE u.role = 'telecaller' AND u.is_active = true
        AND EXISTS (SELECT 1 FROM leads l WHERE l.assigned_user_id = u.id
                      AND l.completed_at IS NULL AND l.next_batch_parked IS NOT TRUE)
        AND GREATEST(
              COALESCE(u.last_active_at, 'epoch'::timestamptz),
              COALESCE((SELECT MAX(created_at) FROM calls c WHERE c.caller_id = u.id), 'epoch'::timestamptz),
              COALESCE((SELECT MAX(assigned_at) FROM leads l2 WHERE l2.assigned_user_id = u.id), 'epoch'::timestamptz)
            ) < now() - ($1 || ' minutes')::interval
      RETURNING u.id, u.name`,
    [String(m)],
  )
  for (const r of rows) {
    publish(r.id, 'caller.paused', { reason: 'inactivity' })
    publishAdmin('caller.paused', { userId: r.id, reason: 'inactivity' })
  }
  return rows
}

// ---- Auto no-show: bounce a stale appointment back to its setter -----------
// If a coach never marks an appointment done (or no-show) within 24h of the
// appointment TIME, the lead shouldn't just sit in their queue forever — bounce
// it back to the setter automatically, exactly like the coach clicking "Not
// showed up" would (same appt_history entry shape, same appt_round bump, same
// setter hand-back), so it shows up on Fixed Appointments as a no_show with the
// NEXT attempt number. Scoped to hc_status IS NULL/'' (never touched at all)
// so a coach's own in-progress state (done, or a saved follow-up) is never
// overwritten by this — it only catches appointments nobody engaged with.
//
// Appointments NO COACH ever picked up are covered too (2026-11-14), but only
// those whose time is at or after the day this first ran (the stamp below):
// the ~1,267 older ones are read as "Not showed up · no coach update" on screen
// (showStateSql) and are NOT pushed back into setter queues.
async function noCoachNoShowSince() {
  const raw = await getSettingRaw('auto_no_show_no_coach_since')
  const d = raw ? new Date(raw) : null
  if (d && !Number.isNaN(d.getTime())) return d.toISOString()
  const now = new Date().toISOString()
  await setSettingRaw('auto_no_show_no_coach_since', now)
  return now
}
export async function autoBounceStaleAppointments() {
  const noCoachSince = await noCoachNoShowSince()
  const { rows } = await query(
    `UPDATE leads SET
       appt_history = appt_history || jsonb_build_object(
         'round',      appt_round,
         'appt_at',    appt_at,
         'coach_id',   hc_user_id,
         'coach_name', (SELECT name FROM users WHERE id = leads.hc_user_id),
         'hc_status',  hc_status,
         'showup',     false,
         'outcome',    'no_show',
         'hc_remarks', CASE WHEN hc_user_id IS NULL
                         THEN 'Auto no-show — no coach picked it up within 24h of the appointment'
                         ELSE 'Auto no-show — no update within 24h of the appointment' END,
         'saved_at',   now()::text,
         'auto',       true
       ),
       appt_round        = appt_round + 1,
       appt_at           = NULL,
       hc_user_id        = NULL,
       hc_assigned_at    = NULL,
       hc_status         = '',
       hc_data           = (CASE WHEN hc_data->'form_extra' ? 'setter' THEN jsonb_build_object('form_extra', jsonb_build_object('setter', hc_data->'form_extra'->'setter')) ELSE '{}'::jsonb END),
       last_note_outcome = NULL,
       completed_at      = NULL,
       follow_up_at      = NULL,
       next_batch_parked = false,
       assigned_at       = now(),
       pinned_at         = now(),
       updated_at        = now()
     -- Only bookings NO coach holds (the user's rule, 2026-11-17): once a coach
     -- has the lead it stays theirs — only the coach's own "Not showed up" sends
     -- it back to the setter. A coach who hasn't updated sees it as no update yet.
     WHERE hc_user_id IS NULL AND appt_at >= $1::timestamptz
       AND appt_at IS NOT NULL
       AND appt_at < now() - interval '24 hours'
       AND (hc_status IS NULL OR hc_status = '')
       AND COALESCE(hc_data->>'showup', '') <> 'true'
       AND COALESCE(batch_code,'') <> 'TEST' AND COALESCE(source,'') <> 'test'
     RETURNING phone, assigned_user_id, appt_round`,
    [noCoachSince],
  )
  return rows
}

adminRouter.get('/caller/page-block', ah(async (req, res) => {
  if (req.role !== 'admin') return res.status(403).json({ error: 'admins only' })
  res.json(await getPageBlockConfig())
}))

adminRouter.post('/caller/page-block', ah(async (req, res) => {
  if (req.role !== 'admin') return res.status(403).json({ error: 'admins only' })
  const enabled = !!req.body?.enabled
  const minutes = Math.max(1, Math.floor(Number(req.body?.minutes) || 30))
  await setSettingRaw('page_block', JSON.stringify({ enabled, minutes }))
  res.json({ enabled, minutes })
}))

// Run the idle check once, now (used by the "Run check now" button; the 1-min
// scheduler runs it automatically when enabled).
adminRouter.post('/caller/run-block-check', ah(async (req, res) => {
  if (req.role !== 'admin') return res.status(403).json({ error: 'admins only' })
  const cfg = await getPageBlockConfig()
  const blocked = await autoBlockIdleSetters(cfg.minutes)
  res.json({ ok: true, minutes: cfg.minutes, blocked })
}))

// Blocked/paused setters for the Notifications page (auto-blocked or self-paused).
adminRouter.get('/caller/blocked', ah(async (req, res) => {
  if (req.role !== 'admin') return res.status(403).json({ error: 'admins only' })
  const { rows } = await query(
    `SELECT id, name, phone, auto_paused_at, auto_pause_reason
       FROM users
      WHERE role = 'telecaller' AND is_active = false AND auto_pause_reason IS NOT NULL AND enabled IS NOT FALSE
      ORDER BY auto_paused_at DESC NULLS LAST`,
  )
  res.json({ blocked: rows })
}))

// Latest saved note for a lead — prefills the form when a setter edits a
// completed call. Scoped to the setter who owns the lead.
adminRouter.get(
  '/caller/note/:phone/latest',
  ah(async (req, res) => {
    const phone = String(req.params.phone).trim()
    const params = [phone]
    let ownCond = ''
    if (req.role !== 'admin') { params.push(req.userId); ownCond = `AND l.assigned_user_id = $2` }
    const { rows } = await query(
      `SELECT n.* FROM call_notes n
         JOIN leads l ON l.phone = n.lead_phone
        WHERE n.lead_phone = $1 ${ownCond}
        ORDER BY n.created_at DESC
        LIMIT 1`,
      params,
    )
    if (!rows.length) return res.status(404).json({ error: 'no note yet' })
    res.json(rows[0])
  }),
)

// ---- Booked-lead change requests: setter asks, a manager approves ----
// On a lead whose 1:1 is fixed, a setter's call form offers only Reschedule /
// Not Booked / Need to Change. Need to Change files a row here; an admin, manager
// or team leader approves or rejects it on Sales → Requests. An approval opens the
// full form for ONE save: /caller/note marks the row 'used' inside that save's
// transaction, so the next change needs a new request.
//   status: pending → approved → used, or pending → rejected
// The table is created by the first request, not at startup — a local server
// shares the live database, so nothing is created until the feature is used.
let _apptChangeReady = null
let _apptChangeSeen = false
function ensureApptChange() {
  if (!_apptChangeReady) {
    _apptChangeReady = query(`CREATE TABLE IF NOT EXISTS appt_change_requests (
        id BIGSERIAL PRIMARY KEY,
        lead_phone TEXT NOT NULL,
        setter_id INT NOT NULL,
        reason TEXT NOT NULL DEFAULT '',
        appt_at TIMESTAMPTZ,
        status TEXT NOT NULL DEFAULT 'pending',
        decided_by_id INT,
        decided_by_name TEXT NOT NULL DEFAULT '',
        decided_at TIMESTAMPTZ,
        used_at TIMESTAMPTZ,
        used_note_id BIGINT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now() )`)
      .then(() => query(`CREATE INDEX IF NOT EXISTS appt_change_lead_idx ON appt_change_requests (lead_phone, created_at DESC)`))
      .then(() => query(`CREATE INDEX IF NOT EXISTS appt_change_status_idx ON appt_change_requests (status, created_at DESC)`))
      // At most one open (waiting or approved-not-used) request per lead and setter.
      .then(() => query(`CREATE UNIQUE INDEX IF NOT EXISTS appt_change_open_uq
          ON appt_change_requests (lead_phone, setter_id) WHERE status IN ('pending', 'approved')`))
      .then(() => { _apptChangeSeen = true })
      .catch((e) => { _apptChangeReady = null; throw e })
  }
  return _apptChangeReady
}
// Reads never create the table: before the first request there is nothing to read.
async function apptChangeExists(db = pool) {
  if (_apptChangeSeen) return true
  const { rows } = await db.query(`SELECT to_regclass('public.appt_change_requests') IS NOT NULL AS ok`)
  if (rows[0]?.ok === true) _apptChangeSeen = true
  return _apptChangeSeen
}
// The coach has acted on the 1:1 (consult taken / showed up / converted) — from
// then on nobody may move, cancel or change it.
function apptConsultLocked(l) {
  const hd = l?.hc_data || {}
  return l?.converted === true || l?.hc_status === 'done'
    || String(hd.showup) === 'true' || Boolean(String(hd.consult_date || '').trim())
}
const APPT_CHANGE_SELECT = `SELECT r.id, r.lead_phone, r.setter_id, r.reason, r.appt_at, r.status,
       r.decided_by_name, r.decided_at, r.used_at, r.created_at,
       COALESCE(l.name, '') AS lead_name, l.appt_at AS lead_appt_at, COALESCE(u.name, '') AS setter_name
  FROM appt_change_requests r
  LEFT JOIN leads l ON l.phone = r.lead_phone
  LEFT JOIN users u ON u.id = r.setter_id`

// The latest request on one lead — the call form reads it to pick its buttons.
adminRouter.get('/caller/change-request/:phone', ah(async (req, res) => {
  if (req.role !== 'staff' && req.role !== 'admin') return res.status(403).json({ error: 'not allowed' })
  if (!(await apptChangeExists())) return res.json({ request: null })
  const params = [String(req.params.phone).trim()]
  let who = ''
  if (req.role === 'staff') { params.push(req.userId); who = 'AND r.setter_id = $2' }
  const { rows } = await query(`${APPT_CHANGE_SELECT} WHERE r.lead_phone = $1 ${who} ORDER BY r.created_at DESC LIMIT 1`, params)
  res.json({ request: rows[0] || null })
}))

// A setter files Need to Change on their own booked lead.
adminRouter.post('/caller/change-request/:phone', ah(async (req, res) => {
  if (req.role !== 'staff' || !req.userId) return res.status(403).json({ error: 'setters only' })
  const phone = String(req.params.phone).trim()
  const reason = String(req.body?.reason || '').trim().slice(0, 500)
  if (reason.length < 3) return res.status(400).json({ error: 'reason required' })
  const { rows: [lead] } = await query(
    `SELECT appt_at, hc_user_id, hc_status, hc_data, converted FROM leads WHERE phone = $1 AND assigned_user_id = $2`,
    [phone, req.userId],
  )
  if (!lead) return res.status(409).json({ error: 'lead is no longer assigned to you' })
  if (!lead.appt_at) return res.status(409).json({ error: 'no_fixed_appointment' })
  if (lead.hc_user_id) return res.status(409).json({ error: 'with_coach' })
  if (apptConsultLocked(lead)) return res.status(409).json({ error: 'appointment_locked' })
  await ensureApptChange()
  try {
    const { rows: [r] } = await query(
      `INSERT INTO appt_change_requests (lead_phone, setter_id, reason, appt_at) VALUES ($1, $2, $3, $4) RETURNING id`,
      [phone, req.userId, reason, lead.appt_at],
    )
    res.json({ ok: true, id: r.id })
  } catch (e) {
    if (e.code === '23505') return res.status(409).json({ error: 'request_open' })   // one is already open
    throw e
  }
}))

// A setter's own requests — their Manager Approval page.
adminRouter.get('/caller/change-requests', ah(async (req, res) => {
  if (req.role !== 'staff' || !req.userId) return res.status(403).json({ error: 'setters only' })
  if (!(await apptChangeExists())) return res.json({ requests: [] })
  const { rows } = await query(
    `${APPT_CHANGE_SELECT} WHERE r.setter_id = ANY($1::int[])
      ORDER BY (r.status IN ('pending', 'approved')) DESC, r.created_at DESC LIMIT 300`,
    [ownerIdsOf(req)],
  )
  res.json({ requests: rows })
}))

// Admins, managers, team leaders: every request — Sales → Requests.
// ---- Move to Health Coach (user, 2026-11-14) -------------------------------
// A setter reschedules a lead — moves its slot, or rebooks it after a no-show (the
// lead reads "Rescheduled", apptLabelSql; the user's rule 2026-11-14: every
// rescheduled lead, not only no-shows) — then sends it to the coaches with
// "Move to Health Coach". The coach console's All Appointments shows ONLY leads
// sent this way (for the slot they were sent with), and a coach can only grab
// those. Since 2026-11-16 (user) a FIRST booking can be sent the same way too —
// the HC agent / admin hand-over still work; whichever sets hc_user_id first
// wins (a lead with a coach can't be sent). One row per (lead, appointment slot) — a later reschedule
// needs a new send. The table is created by the first send (a local server
// shares the live database).
let _hcSendsReady = null
let _hcSendsSeen = false
function ensureHcSends() {
  if (!_hcSendsReady) {
    _hcSendsReady = query(`CREATE TABLE IF NOT EXISTS hc_sends (
        lead_phone TEXT NOT NULL,
        appt_at TIMESTAMPTZ NOT NULL,
        sent_by INT,
        sent_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        PRIMARY KEY (lead_phone, appt_at) )`)
      .then(() => { _hcSendsSeen = true })
      .catch((e) => { _hcSendsReady = null; throw e })
  }
  return _hcSendsReady
}
async function hcSendsExists() {
  if (_hcSendsSeen) return true
  const { rows } = await query(`SELECT to_regclass('public.hc_sends') IS NOT NULL AS ok`)
  if (rows[0]?.ok === true) _hcSendsSeen = true
  return _hcSendsSeen
}
// The lead was sent for the slot it holds NOW (alias `l`).
const HC_SENT_NOW = `EXISTS (SELECT 1 FROM hc_sends hs WHERE hs.lead_phone = l.phone AND hs.appt_at = l.appt_at)`
// Why a lead can't be sent yet ('' = it can).
// Any booking can be sent — first bookings too (the user's call, 2026-11-16;
// before that only rescheduled leads).
// The setter picks the coach (the user's call, 2026-11-17) and the lead goes
// straight to them. A slot whose time has passed can still be moved when the
// setter confirms the 1:1 already happened (`happened`) — the coach then files
// the consult for that date; otherwise it must be rescheduled first.
function hcSendBlock(l, { happened = false } = {}) {
  if (!l.appt_at) return 'Book the new 1:1 slot first.'
  if (l.hc_user_id) return 'A health coach already has this lead.'
  if (apptConsultLocked(l)) return 'The coach has already acted on this 1:1.'
  if (new Date(l.appt_at).getTime() <= Date.now() && !happened)
    return 'The appointment time has passed — confirm it already happened, or reschedule it first.'
  return ''
}
// Coaches a setter can hand a lead to: health coaches switched ON.
async function hcSendCoaches() {
  const { rows } = await query(
    `SELECT id, name FROM users
      WHERE role = 'health_coach' AND enabled IS NOT FALSE AND is_active IS NOT FALSE
      ORDER BY lower(name)`)
  return rows
}
async function hcSendLead(phone, req) {
  const params = [phone]
  let own = ''
  if (req.role === 'staff') { params.push(req.userId); own = 'AND l.assigned_user_id = $2' }
  const { rows: [l] } = await query(
    `SELECT l.phone, l.appt_at, l.hc_user_id, l.hc_status, l.hc_data, l.converted,
            (SELECT u.name FROM users u WHERE u.id = l.hc_user_id) AS coach_name
       FROM leads l WHERE l.phone = $1 ${own}`, params)
  return l || null
}
// The setter's Notifications: every "Not showed up" a COACH marked on this
// setter's leads in the last 14 days (auto no-shows are not a coach's click).
// Read straight from appt_history — the bounce already records each one.
adminRouter.get('/caller/hc-noshows', ah(async (req, res) => {
  if (req.role !== 'staff' || !req.userId) return res.json({ items: [] })
  const { rows } = await query(
    `SELECT l.phone, l.name, h->>'coach_name' AS coach_name, h->>'appt_at' AS appt_at, h->>'saved_at' AS saved_at
       FROM leads l
       CROSS JOIN LATERAL jsonb_array_elements(
         CASE WHEN jsonb_typeof(l.appt_history) = 'array' THEN l.appt_history ELSE '[]'::jsonb END) h
      WHERE l.assigned_user_id = ANY($1::int[])
        AND h->>'outcome' = 'no_show' AND COALESCE(h->>'auto', '') <> 'true'
        AND COALESCE(h->>'saved_at', '') ~ '^[0-9]{4}-'
        AND (h->>'saved_at')::timestamptz > now() - interval '14 days'
      ORDER BY (h->>'saved_at')::timestamptz DESC
      LIMIT 200`, [ownerIdsOf(req)])
  res.json({ items: rows })
}))

// The call form asks: can this lead be moved now, and was it already sent?
adminRouter.get('/caller/hc-send/:phone', ah(async (req, res) => {
  if (req.role !== 'staff' && req.role !== 'admin') return res.status(403).json({ error: 'not allowed' })
  const l = await hcSendLead(String(req.params.phone).trim(), req)
  if (!l) return res.json({ eligible: false, sent: null, reason: 'Lead not found.' })
  let sent = null
  if (l.appt_at && (await hcSendsExists())) {
    const { rows } = await query(`SELECT sent_at FROM hc_sends WHERE lead_phone = $1 AND appt_at = $2`, [l.phone, l.appt_at])
    sent = rows[0] || null
  }
  // eligible = can be moved now (a passed slot asks "did it happen?" first).
  const reason = hcSendBlock(l, { happened: true })
  const past = Boolean(l.appt_at) && new Date(l.appt_at).getTime() <= Date.now()
  res.json({
    eligible: !reason, sent, reason, past, apptAt: l.appt_at,
    coach: l.hc_user_id ? { id: l.hc_user_id, name: l.coach_name || 'a health coach' } : null,
    coaches: reason ? [] : await hcSendCoaches(),
  })
}))
adminRouter.post('/caller/hc-send/:phone', ah(async (req, res) => {
  if (req.role !== 'staff' && req.role !== 'admin') return res.status(403).json({ error: 'not allowed' })
  const l = await hcSendLead(String(req.params.phone).trim(), req)
  if (!l) return res.status(409).json({ error: 'lead is no longer assigned to you' })
  const happened = req.body?.happened === true
  const reason = hcSendBlock(l, { happened })
  if (reason) return res.status(409).json({ error: 'cannot_send', message: reason })
  const coachId = Number(req.body?.coachId)
  const coach = (await hcSendCoaches()).find((c) => c.id === coachId)
  if (!coach) return res.status(400).json({ error: 'pick_coach', message: 'Pick a health coach.' })
  // Straight to that coach. `hc_user_id IS NULL` guards a race with another
  // setter / the HC agent assigning it in the same moment.
  const { rowCount } = await query(
    `UPDATE leads SET hc_user_id = $2, hc_assigned_at = now(), updated_at = now()
      WHERE phone = $1 AND hc_user_id IS NULL AND appt_at IS NOT DISTINCT FROM $3::timestamptz`,
    [l.phone, coach.id, l.appt_at])
  if (!rowCount) return res.status(409).json({ error: 'cannot_send', message: 'A health coach already has this lead.' })
  await ensureHcSends()
  await query(
    `INSERT INTO hc_sends (lead_phone, appt_at, sent_by) VALUES ($1, $2, $3)
     ON CONFLICT (lead_phone, appt_at) DO NOTHING`,
    [l.phone, l.appt_at, req.userId || null])
  try { publish(coach.id, 'hc.assigned', { phone: l.phone }) } catch { /* live push is best-effort */ }
  res.json({ ok: true, coach })
}))

// ---- Lead claims (the user's call, 2026-11-18) ------------------------------
// The setter's Incoming call searches EVERY lead. When the caller is someone
// else's lead (or nobody's), the setter still fills the form, but saving files a
// claim here instead of saving. A manager / admin approves it on Sales → Requests
// → Lead Claims: the lead moves to that setter (kind 'moved', so it keeps its
// state) and the saved form is replayed through the normal call-form save, as
// that setter. Rejected = nothing changes.
//   status: pending → approved | rejected        result: '' | 'saved' | why the form failed
// Created by the first claim, not at startup (a local server shares the live DB).
let _leadClaimsReady = null
let _leadClaimsSeen = false
function ensureLeadClaims() {
  if (!_leadClaimsReady) {
    _leadClaimsReady = query(`CREATE TABLE IF NOT EXISTS lead_claim_requests (
        id BIGSERIAL PRIMARY KEY,
        lead_phone TEXT NOT NULL,
        setter_id INT NOT NULL,
        from_user_id INT,
        note JSONB NOT NULL DEFAULT '{}'::jsonb,
        status TEXT NOT NULL DEFAULT 'pending',
        result TEXT NOT NULL DEFAULT '',
        decided_by_id INT,
        decided_by_name TEXT NOT NULL DEFAULT '',
        decided_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now() )`)
      // "It's mine" claims (2026-11-25): kind 'mine' (vs 'form'), the setter's
      // reason, and which booking notes the approval handed over (id + old setter)
      // so the move can be traced or undone.
      .then(() => query(`ALTER TABLE lead_claim_requests
          ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'form',
          ADD COLUMN IF NOT EXISTS reason TEXT NOT NULL DEFAULT '',
          ADD COLUMN IF NOT EXISTS moved_notes JSONB`))
      .then(() => query(`CREATE INDEX IF NOT EXISTS lead_claim_status_idx ON lead_claim_requests (status, created_at DESC)`))
      // One waiting claim per lead and setter — a second save updates it.
      .then(() => query(`CREATE UNIQUE INDEX IF NOT EXISTS lead_claim_open_uq
          ON lead_claim_requests (lead_phone, setter_id) WHERE status = 'pending'`))
      .then(() => { _leadClaimsSeen = true })
      .catch((e) => { _leadClaimsReady = null; throw e })
  }
  return _leadClaimsReady
}
async function leadClaimsExists() {
  if (_leadClaimsSeen) return true
  const { rows } = await query(`SELECT to_regclass('public.lead_claim_requests') IS NOT NULL AS ok`)
  if (rows[0]?.ok === true) _leadClaimsSeen = true
  return _leadClaimsSeen
}
// Which leads a setter may claim. `l` = the lead row (assigned_user_id, appt_at,
// hc_user_id, converted), `setterId` = who asks. '' = allowed, else an error code.
// Same limits as the admin's Move (move-keep): a booked 1:1 of another setter's
// never moves (the booking credit would move with it); coach-held and converted
// leads are past the setter's stage.
function claimBlock(l, setterId) {
  if (Number(l.assigned_user_id) === Number(setterId)) return 'already_yours'
  if (l.converted === true) return 'converted'
  if (l.hc_user_id) return 'with_coach'
  if (l.appt_at && l.assigned_user_id) return 'booked_elsewhere'
  return ''
}
const CLAIM_BLOCK_TEXT = {
  already_yours: 'This lead is already yours — save it normally.',
  booked_elsewhere: 'This lead has a 1:1 booked by another setter, so it can’t be moved.',
  with_coach: 'A health coach already has this lead.',
  converted: 'This lead has already converted.',
}

// A setter sends their filled form on someone else's (or an unassigned) lead.
adminRouter.post('/caller/claim/:phone', ah(async (req, res) => {
  if (req.role !== 'staff' || !req.userId) return res.status(403).json({ error: 'setters only' })
  const phone = String(req.params.phone).trim()
  const { rows: [l] } = await query(
    `SELECT phone, name, assigned_user_id, appt_at, hc_user_id, converted FROM leads WHERE phone = $1`, [phone])
  if (!l) return res.status(404).json({ error: 'lead not found' })
  const block = claimBlock(l, req.userId)
  if (block) return res.status(409).json({ error: block, message: CLAIM_BLOCK_TEXT[block] || block })
  const b = { ...(req.body || {}) }
  delete b.noteId; delete b.callId            // an incoming call: no Tata leg, never an edit in place
  if (!OUTCOMES.includes(String(b.outcome || ''))) return res.status(400).json({ error: 'invalid outcome' })
  await ensureLeadClaims()
  const { rows: [r] } = await query(
    `INSERT INTO lead_claim_requests (lead_phone, setter_id, from_user_id, note) VALUES ($1, $2, $3, $4::jsonb)
     ON CONFLICT (lead_phone, setter_id) WHERE status = 'pending'
     DO UPDATE SET note = EXCLUDED.note, from_user_id = EXCLUDED.from_user_id, created_at = now()
     RETURNING id`,
    [phone, req.userId, l.assigned_user_id || null, JSON.stringify(b)])
  const { rows: [me] } = await query(`SELECT name FROM users WHERE id = $1`, [req.userId])
  sendPush(await usersWithPage(['appointfix', 'appointfix:requests']), {
    title: `Lead claim · ${l.name || phone}`,
    body: `${me?.name || 'A setter'} wants this lead${l.assigned_user_id ? ' from another setter' : ' (unassigned)'}.`,
    open: 'requests', tag: `claim-${r.id}`,
  })
  res.json({ ok: true, id: r.id })
}))

// "It's mine" (the user's rule, 2026-11-25): from the Incoming call search a
// setter can ask for ANY lead — booked by another setter, already with a coach,
// consulted, converted, follow-up — with one button. A manager approves it on
// Sales → Requests → Setter; then the lead is the setter's AND its 1:1 booking
// (every booking call-note) is credited to them, so their appointment count goes
// up and the old setter's goes down. The coach, consult and payment stay as they
// are. Refused only when there is nothing to hand over.
adminRouter.post('/caller/claim-mine/:phone', ah(async (req, res) => {
  if (req.role !== 'staff' || !req.userId) return res.status(403).json({ error: 'setters only' })
  const phone = String(req.params.phone).trim()
  const reason = String(req.body?.reason || '').trim().slice(0, 500)
  const mine = ownerIdsOf(req)
  const { rows: [l] } = await query(
    `SELECT phone, name, assigned_user_id,
            COALESCE(assigned_user_id = ANY($2::int[]), false) AS owned,
            EXISTS (SELECT 1 FROM call_notes bk WHERE bk.lead_phone = leads.phone
                     AND bk.appt_dt IS NOT NULL AND bk.outcome = 'completed'
                     AND NOT COALESCE(bk.caller_id = ANY($2::int[]), false)) AS credit_other
       FROM leads WHERE phone = $1`, [phone, mine])
  if (!l) return res.status(404).json({ error: 'lead not found' })
  if (l.owned && !l.credit_other) {
    return res.status(409).json({ error: 'already_yours', message: 'This lead and its booking are already yours.' })
  }
  await ensureLeadClaims()
  // One waiting request per lead + setter: pressing again (or after a form
  // claim) turns it into an "It's mine" request and keeps any saved form.
  const { rows: [r] } = await query(
    `INSERT INTO lead_claim_requests (lead_phone, setter_id, from_user_id, kind, reason) VALUES ($1, $2, $3, 'mine', $4)
     ON CONFLICT (lead_phone, setter_id) WHERE status = 'pending'
     DO UPDATE SET kind = 'mine', reason = EXCLUDED.reason, from_user_id = EXCLUDED.from_user_id, created_at = now()
     RETURNING id`,
    [phone, req.userId, l.assigned_user_id || null, reason])
  const { rows: [me] } = await query(`SELECT name FROM users WHERE id = $1`, [req.userId])
  sendPush(await usersWithPage(['appointfix', 'appointfix:requests']), {
    title: `It's mine · ${l.name || phone}`,
    body: `${me?.name || 'A setter'} says this lead is theirs${reason ? ` — ${reason}` : ''}.`,
    open: 'requests', tag: `claim-${r.id}`,
  })
  res.json({ ok: true, id: r.id })
}))

// to_jsonb(r): the kind / reason / moved_notes columns arrive with the first
// claim after this release, so reads work before they exist.
const LEAD_CLAIM_SELECT = `SELECT r.id, r.lead_phone, r.setter_id, r.from_user_id, r.note, r.status, r.result,
       r.decided_by_name, r.decided_at, r.created_at,
       COALESCE(to_jsonb(r)->>'kind', 'form') AS kind, COALESCE(to_jsonb(r)->>'reason', '') AS reason,
       COALESCE(jsonb_array_length(CASE WHEN jsonb_typeof(to_jsonb(r)->'moved_notes') = 'array'
                THEN to_jsonb(r)->'moved_notes' END), 0) AS moved_count,
       (SELECT COALESCE(bu.name, '') FROM call_notes bk LEFT JOIN users bu ON bu.id = bk.caller_id
         WHERE bk.lead_phone = r.lead_phone AND ${BOOKING_NOTE('bk')}
         ORDER BY bk.created_at DESC, bk.id DESC LIMIT 1) AS booker_name,
       l.appt_at, l.hc_user_id, COALESCE(hc.name, '') AS coach_name,
       COALESCE(l.converted IS TRUE OR (l.hc_data->>'status') = 'paid', false) AS is_converted,
       COALESCE(l.hc_data->>'status', '') AS hc_status_text,
       COALESCE(l.name, '') AS lead_name, l.assigned_user_id AS owner_id,
       COALESCE(s.name, '') AS setter_name, COALESCE(f.name, '') AS from_name, COALESCE(o.name, '') AS owner_name
  FROM lead_claim_requests r
  LEFT JOIN leads l ON l.phone = r.lead_phone
  LEFT JOIN users s ON s.id = r.setter_id
  LEFT JOIN users f ON f.id = r.from_user_id
  LEFT JOIN users o ON o.id = l.assigned_user_id
  LEFT JOIN users hc ON hc.id = l.hc_user_id`

// A setter's own claims — their Manager Approval page lists them beside their
// Need to Change requests (the user's call, 2026-11-19).
adminRouter.get('/caller/lead-claims', ah(async (req, res) => {
  if (req.role !== 'staff' || !req.userId) return res.status(403).json({ error: 'setters only' })
  if (!(await leadClaimsExists())) return res.json({ requests: [] })
  const { rows } = await query(
    `${LEAD_CLAIM_SELECT} WHERE r.setter_id = ANY($1::int[])
      ORDER BY (r.status = 'pending') DESC, r.created_at DESC LIMIT 300`,
    [ownerIdsOf(req)],
  )
  res.json({ requests: rows })
}))

// Sales → Requests → Setter (merged with the Need to Change requests).
adminRouter.get('/lead-claims', ah(async (req, res) => {
  if (req.role !== 'admin') return res.status(403).json({ error: 'managers only' })
  if (!(await leadClaimsExists())) return res.json({ requests: [] })
  const { rows } = await query(`${LEAD_CLAIM_SELECT} ORDER BY (r.status = 'pending') DESC, r.created_at DESC LIMIT 500`)
  res.json({ requests: rows })
}))

adminRouter.post('/lead-claims/:id/decide', ah(async (req, res) => {
  if (req.role !== 'admin') return res.status(403).json({ error: 'managers only' })
  const d = req.body?.decision
  const decision = d === 'approved' || d === 'rejected' ? d : null
  const id = Number(req.params.id)
  if (!decision || !Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'bad request' })
  if (!(await leadClaimsExists())) return res.status(404).json({ error: 'not found' })
  let name = 'Admin'
  if (req.userId) {
    const { rows: [u] } = await query(`SELECT name FROM users WHERE id = $1`, [req.userId])
    name = u?.name || 'Manager'
  }
  const client = await pool.connect()
  let claim
  let asMine = false
  let movedCount = 0
  try {
    await client.query('BEGIN')
    const { rows: [c] } = await client.query(
      `SELECT * FROM lead_claim_requests WHERE id = $1 AND status = 'pending' FOR UPDATE`, [id])
    if (!c) { await client.query('ROLLBACK'); return res.status(409).json({ error: 'already_decided' }) }
    claim = c
    // An older "Incoming call" (form) claim on a lead that is now past the setter's
    // stage — with a coach, converted, or a 1:1 booked by another setter — is
    // approved like "It's mine" (user's rule 2026-11-25): lead + booking notes
    // move, the form is NOT replayed (it would rewrite a coach-stage lead).
    asMine = c.kind === 'mine'
    if (decision === 'approved' && !asMine) {
      const { rows: [l0] } = await client.query(
        `SELECT assigned_user_id, appt_at, hc_user_id, converted FROM leads WHERE phone = $1`, [c.lead_phone])
      if (l0 && ['with_coach', 'converted', 'booked_elsewhere'].includes(claimBlock(l0, c.setter_id))) asMine = true
    }
    if (decision === 'approved' && asMine) {
      // "It's mine": no stage limit — the manager has decided. The lead moves to
      // the setter, and every booking call-note on it (the 1:1 and its moves /
      // cancel) is credited to them, so the Booked / appointment counts, the
      // show-up credit and the Sales Board's setter all follow. The old setter's
      // DNP / call-back / Not Booked notes stay theirs; the coach, consult and
      // payment are untouched.
      const { rows: [l] } = await client.query(
        `SELECT phone, assigned_user_id FROM leads WHERE phone = $1 FOR UPDATE`, [c.lead_phone])
      if (!l) { await client.query('ROLLBACK'); return res.status(409).json({ error: 'lead_gone', message: 'The lead no longer exists.' }) }
      if (Number(l.assigned_user_id) !== Number(c.setter_id)) {
        await client.query(
          `UPDATE leads SET assigned_user_id = $2, assigned_at = now(), updated_at = now() WHERE phone = $1`,
          [c.lead_phone, c.setter_id])
        await client.query(`INSERT INTO lead_assignments (lead_phone, caller_id, kind) VALUES ($1, $2, 'moved')`,
          [c.lead_phone, c.setter_id])
        await noteRepeatAssigned(client, [c.lead_phone], c.setter_id, req.userId)
      }
      const { rows: moved } = await client.query(
        `WITH old AS (SELECT id, caller_id FROM call_notes
                       WHERE lead_phone = $1 AND appt_dt IS NOT NULL AND outcome = 'completed'
                         AND caller_id IS DISTINCT FROM $2 FOR UPDATE)
         UPDATE call_notes n SET caller_id = $2 FROM old WHERE n.id = old.id
         RETURNING n.id, old.caller_id AS from_id`, [c.lead_phone, c.setter_id])
      movedCount = moved.length
      // moved_notes arrives with the first "It's mine" send; an old form claim may
      // be approved before that, so write it only when the column is there.
      const { rows: [hasCol] } = await client.query(
        `SELECT 1 FROM information_schema.columns WHERE table_name = 'lead_claim_requests' AND column_name = 'moved_notes'`)
      if (hasCol) await client.query(`UPDATE lead_claim_requests SET moved_notes = $2::jsonb WHERE id = $1`,
        [id, JSON.stringify(moved)])
    } else if (decision === 'approved') {
      // Re-check: the lead may have changed hands since the setter asked.
      const { rows: [l] } = await client.query(
        `SELECT phone, assigned_user_id, appt_at, hc_user_id, converted FROM leads WHERE phone = $1 FOR UPDATE`, [c.lead_phone])
      const block = !l ? 'lead_gone' : claimBlock(l, c.setter_id)
      if (block && block !== 'already_yours') {
        await client.query('ROLLBACK')
        return res.status(409).json({ error: block, message: CLAIM_BLOCK_TEXT[block] || 'The lead no longer exists.' })
      }
      // A lead a repeat cleared from THIS setter goes to someone else (the user's rule).
      const rpC = await repeatSql((sq, a) => client.query(sq, a))
      if (rpC.ready) {
        const { rows: [back] } = await client.query(
          `SELECT 1 FROM leads WHERE phone = $1 AND ${rpC.heldFrom('leads.', '= $2')}`, [c.lead_phone, c.setter_id])
        if (back) {
          await client.query('ROLLBACK')
          return res.status(409).json({ error: 'same_setter', message: 'This person registered again and the lead was taken from this setter — give it to a different setter.' })
        }
      }
      if (block !== 'already_yours') {
        await client.query(
          `UPDATE leads SET assigned_user_id = $2, assigned_at = now(), updated_at = now() WHERE phone = $1`,
          [c.lead_phone, c.setter_id])
        await client.query(`INSERT INTO lead_assignments (lead_phone, caller_id, kind) VALUES ($1, $2, 'moved')`,
          [c.lead_phone, c.setter_id])
        // A repeat lead waiting in Unassigned: the approval is the manager's hand-out.
        await noteRepeatAssigned(client, [c.lead_phone], c.setter_id, req.userId)
      }
    }
    await client.query(
      `UPDATE lead_claim_requests SET status = $2, decided_by_id = $3, decided_by_name = $4, decided_at = now() WHERE id = $1`,
      [id, decision, req.userId || null, name])
    await client.query('COMMIT')
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {})
    throw e
  } finally {
    client.release()
  }

  // Approved: the lead is the setter's now — save their form exactly as the call
  // form would have. If it no longer passes (e.g. the call-back time has passed)
  // the move still stands and the setter is told to open the lead and save again.
  let result = ''
  const isMine = asMine
  // An "It's mine" request carries no form unless the setter had also saved one;
  // a form claim approved as "It's mine" never replays its form.
  if (decision === 'approved' && isMine && (claim.kind !== 'mine' || !claim.note?.outcome)) {
    result = 'moved'
    await query(`UPDATE lead_claim_requests SET result = $2 WHERE id = $1`, [id, result])
  } else if (decision === 'approved') {
    const out = { code: 200, body: null }
    const fake = { status(n) { out.code = n; return fake }, json(b) { out.body = b; return fake } }
    try {
      await saveCallNoteRoute({ role: 'staff', userId: claim.setter_id, params: { phone: claim.lead_phone }, body: claim.note || {} }, fake)
      result = out.code < 300 ? 'saved' : String(out.body?.error || `error ${out.code}`).slice(0, 300)
    } catch (e) { result = String(e?.message || e).slice(0, 300) }
    await query(`UPDATE lead_claim_requests SET result = $2 WHERE id = $1`, [id, result])
  }
  const { rows: [l] } = await query(`SELECT name FROM leads WHERE phone = $1`, [claim.lead_phone])
  sendPush([claim.setter_id], {
    title: decision === 'approved' ? 'Lead claim approved' : 'Lead claim rejected',
    body: decision === 'approved'
      ? `${l?.name || claim.lead_phone} is now in your leads${isMine ? ' — its 1:1 counts as your appointment' : ''}.${result && result !== 'saved' && result !== 'moved' ? ' Open it and save the form again.' : ''}`
      : `${l?.name || claim.lead_phone} stays where it was.`,
    open: 'assigned', tag: `claim-${id}`,
  })
  res.json({ ok: true, status: decision, result, asMine, movedCount })
}))

adminRouter.get('/change-requests', ah(async (req, res) => {
  if (req.role !== 'admin') return res.status(403).json({ error: 'managers only' })
  if (!(await apptChangeExists())) return res.json({ requests: [] })
  const { rows } = await query(`${APPT_CHANGE_SELECT} ORDER BY (r.status = 'pending') DESC, r.created_at DESC LIMIT 500`)
  res.json({ requests: rows })
}))

// Approve or reject a WAITING request. A decided one stays decided.
adminRouter.post('/change-requests/:id/decide', ah(async (req, res) => {
  if (req.role !== 'admin') return res.status(403).json({ error: 'managers only' })
  const d = req.body?.decision
  const decision = d === 'approved' || d === 'rejected' ? d : null
  const id = Number(req.params.id)
  if (!decision || !Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'bad request' })
  if (!(await apptChangeExists())) return res.status(404).json({ error: 'not found' })
  let name = 'Admin'
  if (req.userId) {
    const { rows: [u] } = await query(`SELECT name FROM users WHERE id = $1`, [req.userId])
    name = u?.name || 'Manager'
  }
  const { rows } = await query(
    `UPDATE appt_change_requests SET status = $2, decided_by_id = $3, decided_by_name = $4, decided_at = now()
      WHERE id = $1 AND status = 'pending' RETURNING id, status`,
    [id, decision, req.userId || null, name],
  )
  if (!rows.length) return res.status(409).json({ error: 'already_decided' })
  res.json({ ok: true, request: rows[0] })
}))

adminRouter.post(
  '/caller/reopen/:phone',
  ah(async (req, res) => {
    if (req.role !== 'staff') return res.status(403).json({ error: 'setters only' })
    const phone = String(req.params.phone).replace(/\D/g, '')
    const { rowCount } = await query(
      `UPDATE leads SET
          last_note_outcome = NULL,
          completed_at      = NULL,
          follow_up_at      = NULL,
          next_batch_parked = false,
          assigned_at       = now(),
          pinned_at         = now(),
          updated_at        = now()
        WHERE phone = $1 AND assigned_user_id = $2`,
      [phone, req.userId],
    )
    if (rowCount === 0) return res.status(403).json({ error: 'not your lead' })
    res.json({ ok: true })
  }),
)

// ---- Hourly appointment cap ------------------------------------------------
// How many 1:1s may start inside the same clock hour. Set from the Appointment
// limit button on Fixed Appointments. 0 (the default) = unlimited, so nothing
// changes until an admin deliberately sets a number.
async function getApptHourLimit() {
  const n = Number(await getSettingRaw('appt_hour_limit'))
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0
}
adminRouter.get('/appointment-limit', ah(async (req, res) => {
  if (req.role !== 'admin') return res.status(403).json({ error: 'admins only' })
  res.json({ limit: await getApptHourLimit() })
}))
adminRouter.post('/appointment-limit', ah(async (req, res) => {
  if (req.role !== 'admin') return res.status(403).json({ error: 'admins only' })
  const raw = Number(req.body?.limit)
  const limit = Number.isFinite(raw) && raw > 0 ? Math.min(Math.floor(raw), 500) : 0
  await setSettingRaw('appt_hour_limit', String(limit))
  res.json({ ok: true, limit })
}))

// ── Round-robin auto-assign ─────────────────────────────────────────────────
// The active setter pool (chosen via Leads Logic → Edit → Done) is persisted so
// the 5-minute scheduler (index.js) keeps distributing NEW leads to them.
// There is ONE pool. It stays in force until an admin edits it — it is not tied
// to the batch. (`auto_assign_setters_upcoming` is a retired key from when a
// second pool was staged for the next webinar; nothing reads it now.)
const POOL_KEY = { current: 'auto_assign_setters' }
async function getPoolByKey(key) {
  const { rows } = await query(
    `SELECT value FROM settings WHERE key = $1 AND funnel = 'paid'`, [key],
  )
  try { return JSON.parse(rows[0]?.value || '[]') } catch { return [] }
}
// The active pool (current webinar) — used by the scheduler.
export async function getAutoAssignSetters() {
  return getPoolByKey(POOL_KEY.current)
}

// ---- Which leads each caller receives --------------------------------------
// Admins tick payment states PER CALLER in Leads Logic → Edit. A lead in state S
// is distributed round-robin across only the pooled callers that ticked S, so
// two callers can be fed from different buckets. Stored next to the pool so the
// 5-minute scheduler applies the same rules as a manual Assign.
const PAY_STATES = ['paid', 'order_created', 'failed']
// NULL-safe variants of the LEAD_PAY_* predicates. The dashboard's versions lean
// on `NOT (paid OR payment_status = 'success')`, which is NULL — not TRUE — for a
// lead that has neither field set, so those three clauses do NOT cover every
// lead. Here they must: unticking one state has to move leads between buckets,
// never drop them out of every bucket. Mutually exclusive and exhaustive.
// Alias-aware: the scheduler queries `leads` unaliased, the filtered bulk-assign
// aliases it `l`. One definition, both callers pick the prefix — safer than
// string-patching column names into a fixed literal.
const payStateSql = (a = '') => ({
  paid: `(${a}paid IS TRUE OR ${a}payment_status = 'success')`,
  failed: `(${a}payment_status = 'failed')`,
  order_created: `(${a}paid IS NOT TRUE
                   AND ${a}payment_status IS DISTINCT FROM 'success'
                   AND ${a}payment_status IS DISTINCT FROM 'failed')`,
})
const PAY_STATE_SQL = payStateSql()
// The retired global rule. Still read once, to seed the per-caller map on an
// install that predates it (see getAutoAssignCallerStates).
async function getLegacyPayStates() {
  try {
    const v = JSON.parse((await getSettingRaw('auto_assign_pay_states')) || 'null')
    if (!Array.isArray(v)) return [...PAY_STATES]
    return v.filter((s) => PAY_STATES.includes(s))
  } catch { return [...PAY_STATES] }
}
// { "<callerId>": ['paid', 'failed', …] } — the states that caller receives.
// A caller absent from the map receives nothing.
export async function getAutoAssignCallerStates() {
  const raw = await getSettingRaw('auto_assign_caller_states')
  if (raw != null) {
    try {
      const v = JSON.parse(raw)
      if (v && typeof v === 'object' && !Array.isArray(v)) return cleanCallerStates(v)
    } catch { /* corrupt row — fall through and derive it */ }
  }
  // Never saved: derive pool × old global rule so an existing install keeps
  // distributing exactly as it did until an admin saves the new selection.
  const [pool, states] = await Promise.all([getAutoAssignSetters(), getLegacyPayStates()])
  if (!states.length) return {}
  return Object.fromEntries((pool || []).map((id) => [String(id), [...states]]))
}
function cleanCallerStates(map) {
  const out = {}
  for (const [k, arr] of Object.entries(map || {})) {
    if (!/^\d+$/.test(String(k)) || !Array.isArray(arr)) continue
    const clean = PAY_STATES.filter((s) => arr.includes(s)) // fixed order, no dupes
    if (clean.length) out[String(k)] = clean
  }
  return out
}
// { "<callerId>": ['199', '50-organic', …] } — the funnels that caller receives (Leads Logic, 2026-12-02).
// A caller absent from the map, or with an empty list, receives EVERY funnel (as before this existed).
export const ROTATION_FUNNELS = ['199', '199-mnj', 'spl-webinar', '50', '50-organic', 'free', 'mdc-camp', 'retargeting', 'incoming']
async function rotationFunnelKeys() { return [...ROTATION_FUNNELS, ...(await getCustomFunnels()).map((f) => f.value)] }
export async function getAutoAssignCallerFunnels() {
  const raw = await getSettingRaw('auto_assign_caller_funnels')
  try { const v = JSON.parse(raw || '{}'); return v && typeof v === 'object' && !Array.isArray(v) ? v : {} } catch { return {} }
}
async function setAutoAssignCallerFunnels(map) {
  const keys = await rotationFunnelKeys()
  const clean = {}
  for (const [k, arr] of Object.entries(map || {})) {
    if (!/^\d+$/.test(String(k)) || !Array.isArray(arr)) continue
    const f = keys.filter((x) => arr.includes(x)) // known keys, fixed order, no dupes
    if (f.length && f.length < keys.length) clean[String(k)] = f // every funnel ticked = the same as none
  }
  await setSettingRaw('auto_assign_caller_funnels', JSON.stringify(clean))
  return clean
}
// Each lead's funnel key, by the same rules as every funnel filter (tierSql), most
// specific first; a funnel added on Settings → Funnel Forms is its own funnel value.
const leadFunnelKeySql = (col, lp) => `CASE ${ROTATION_FUNNELS.map((k) => `WHEN ${tierSql(k, { col, lp })} THEN '${k}'`).join(' ')}
  ELSE COALESCE(${col}, '') END`
async function setAutoAssignCallerStates(map) {
  const clean = cleanCallerStates(map)
  await setSettingRaw('auto_assign_caller_states', JSON.stringify(clean))
  return clean
}
async function setAutoAssignSetters(ids) {
  const key = POOL_KEY.current
  await query(
    `INSERT INTO settings (key, funnel, value) VALUES ($1, 'paid', $2)
     ON CONFLICT (key, funnel) DO UPDATE SET value = EXCLUDED.value`,
    [key, JSON.stringify((ids || []).map(Number).filter(Boolean))],
  )
  // Anchor auto-assign to "from now on": saving the pool stamps a cutoff so the
  // scheduler (and the immediate pass below) only picks UPCOMING leads and never
  // backfills the pre-existing unassigned backlog onto the chosen callers. The
  // backlog can still be distributed deliberately via /caller/manual-assign.
  await setAutoAssignSince(new Date().toISOString())
}

// The cutoff: auto-assign only considers leads registered at/after this instant.
// Stamped whenever the pool is saved. Null on a fresh install → legacy behaviour
// (no cutoff) until the admin saves the pool once.
async function getAutoAssignSince() {
  const raw = await getSettingRaw('auto_assign_since')
  if (!raw) return null
  const d = new Date(raw)
  return isNaN(d.getTime()) ? null : d.toISOString()
}
async function setAutoAssignSince(iso) {
  await setSettingRaw('auto_assign_since', String(iso))
}
// "Uploaded leads" box on the Setter Lead Logic Agent page (the user's call,
// 2026-11-30): OFF (the default) = leads that came in by Leads Upload / Add lead —
// and leads an upload filed as re-registered — are given out by hand only; ON = the
// agent (and Done) share them like any other lead. Stored { on, at, by }.
async function getAutoAssignUploads() {
  try {
    const v = JSON.parse((await getSettingRaw('auto_assign_uploads')) || 'null')
    return { on: v?.on === true, at: v?.at || null, by: v?.by || null }
  } catch { return { on: false, at: null, by: null } }
}
async function setAutoAssignUploads(on, by) {
  const v = { on: Boolean(on), at: new Date().toISOString(), by: by || null }
  await setSettingRaw('auto_assign_uploads', JSON.stringify(v))
  return v
}

// plain string settings (not JSON arrays) — used to remember which batch the
// current setter pool belongs to.
// ---- Best running ads: OUR leads grouped by the ad that brought them, ----
// enriched with the ad's name + spend from Meta. Ranked by lead count; CPL =
// that ad's spend / its leads. Honours the funnel + date filters.
// High-ticket sale value used for ROAS (revenue = conversions × this ÷ spend),
// matching the team's report sheet (verified against its ROAS column).
// ROAS everywhere in the app = programme revenue / (ad spend - tripwire revenue). HIGHER is better; 1.00 = the programme sales exactly paid back
// the ad cost left after the tripwire. Programme revenue is what the coaches recorded (hc_data.paid_amount - the Sales Board's Revenue); the tripwire
// is the ₹199 front-end price x payment success. Null when there is no spend, or the tripwire covers all of it (no net cost to divide by);
// 0 when there is a net cost and no programme sale yet.
const TRIPWIRE_RUPEES = 199
const roasStd = (spend, tripwire, programme) => {
  const net = (Number(spend) || 0) - (Number(tripwire) || 0)
  return net > 0 ? (Number(programme) || 0) / net : null
}
// Per-ad health label (heuristic — mirrors the sheet's Diagnostic column).
function adDiagnostic({ leads, consultation, conversion, spend, roas, consToConv }) {
  if ((leads || 0) < 5) return 'Watch - Low Volume'
  if (spend != null && spend > 0 && spend < 2000) return 'Too New - Wait'
  if ((conversion || 0) === 0) return 'No Conversions Yet'
  if (consToConv != null && consToConv >= 0.5 && (conversion || 0) >= 2) return 'Strong Creative'
  // ROAS = programme revenue / (spend - tripwire): 1.00 is break-even (the old 4x / 2x money-back bands become about 5 and 2.2).
  if (roas != null && roas >= 5) return 'Healthy'
  if (roas != null && roas >= 2.2) return 'Decent'
  return 'Watch'
}
let _bestAdsCache = new Map() // `${funnel}|${from}|${to}` -> { at, ads }

// ---- "Currently running" ads (live Meta effective_status) -----------------
// The Best-ads "Active" filter needs to know which creatives are switched ON
// right now. We ask Meta for ACTIVE ads per ad account (server-side status
// filter), map each to its ADnnn code, and cache the set for a few minutes so
// the board — and its 10-min snapshot rebuild, which calls computeBestAds many
// times in a burst — never hammers the Graph API. This is point-in-time, so it's
// independent of the board's date range. On failure we keep the last-good set;
// if we never got one, `ok` stays false and the frontend falls back to spend>0.
let _runningCodes = { at: 0, codes: new Set(), ok: false }
const RUNNING_TTL = 5 * 60 * 1000
async function runningAdCodes() {
  if (_runningCodes.ok && Date.now() - _runningCodes.at < RUNNING_TTL) return _runningCodes
  const token = metaToken()
  // Scope to the CONFIGURED VSL campaigns (the meta_running_campaigns mapping) —
  // NOT every ad account. The account has 70+ other products whose ad names
  // ("…OGA 49 ad1.4") would false-match our ADnnn codes, and scanning them all
  // would be 70+ Graph calls. Per configured campaign it's ~8 calls, VSL-only.
  const campIds = await allConfiguredCampaignIds()
  if (!token || !campIds.length) return _runningCodes // leave ok:false → frontend falls back
  const codes = new Set()
  let anyOk = false
  for (const campId of campIds) {
    try {
      let next = (() => {
        const u = new URL(`https://graph.facebook.com/v19.0/${campId}/ads`)
        u.searchParams.set('fields', 'name,effective_status')
        u.searchParams.set('effective_status', '["ACTIVE"]') // server-side filter → only live ads
        u.searchParams.set('limit', '500')
        u.searchParams.set('access_token', token)
        return u.toString()
      })()
      let guard = 0
      while (next && guard++ < 20) {
        const r = await fetch(next)
        const j = await r.json()
        if (j.error) throw new Error(j.error.message)
        for (const ad of (j.data || [])) {
          if ((ad.effective_status || '') !== 'ACTIVE') continue // belt & suspenders
          const m = /AD[_ ]*0*([0-9]+)/i.exec(ad.name || '')
          if (m) codes.add(m[1]) // ADnnn numeric code — matches computeBestAds' `code`
        }
        next = j.paging?.next || null
      }
      anyOk = true
    } catch { /* one campaign failing must not wipe the others */ }
  }
  if (anyOk) _runningCodes = { at: Date.now(), codes, ok: true }
  return _runningCodes
}

// Reusable so the 10-min snapshot cron can precompute it too (instant loads).
async function computeBestAds({ funnel, from: rawFrom, to: rawTo } = {}) {
  await ensureMetaAdDaily()
  const from = _ymd(rawFrom)
  const to = _ymd(rawTo)
  const hasRange = from && to
  const funnelKey = String(funnel || 'all').toLowerCase()
  const campIds = await funnelCampaignIds(funnelKey)

  // Per-ad spend + names + campaign/adset from the fact table (no live Meta),
  // grouped by the ADnnn code so a creative's sibling ad-ids (same name, many
  // adsets) sum into one row. This is the whole reason it's now instant.
  const factConds = ['campaign_id = ANY($1)']
  const fp = [campIds]
  if (hasRange) { fp.push(from, to); factConds.push('day >= $2::date AND day <= $3::date') }
  const factRows = campIds.length ? (await query(
    `SELECT COALESCE(substring(ad_name from '(?i)AD[_ ]*0*([0-9]+)'), ad_id) AS code,
            max(ad_name) AS name, max(ad_id) AS ad_id,
            max(campaign_id) AS campaign_id, max(campaign_name) AS campaign_name,
            max(adset_id) AS adset_id, max(adset_name) AS adset_name,
            SUM(spend)::float AS spend, SUM(impressions)::int AS impressions, SUM(clicks)::int AS clicks
       FROM meta_ad_daily WHERE ${factConds.join(' AND ')} GROUP BY 1`, fp)).rows : []

  // App metrics per ADnnn code — leads / online paid / consult done / converted,
  // in the same funnel + range (IST day so "Today" matches everywhere else).
  const tier = tierSql(funnelKey)
  const lc = [String.raw`COALESCE(batch_code,'')<>'TEST' AND COALESCE(source,'')<>'test'`, mktScopeFor(funnelKey)]
  const lp = []
  if (tier) lc.push(tier)
  if (hasRange) {
    lp.push(from, to)
    lc.push(`(registered_at AT TIME ZONE 'Asia/Kolkata')::date >= $1::date
             AND (registered_at AT TIME ZONE 'Asia/Kolkata')::date <= $2::date`)
  }
  const codeExpr = `COALESCE(NULLIF(substring(COALESCE(utm_content,'') from '(?i)AD[_ ]*0*([0-9]+)'),''),
                             substring(COALESCE(utm_term,'') from '(?i)AD[_ ]*0*([0-9]+)'))`
  const leadRows = (await query(
    `SELECT ${codeExpr} AS code,
        COUNT(*)::int leads,
        COUNT(*) FILTER (WHERE ${LEAD_PAY_SUCCESS})::int paid,
        COUNT(*) FILTER (WHERE ${showedFromBookingSql()})::int consult,
        COUNT(*) FILTER (WHERE converted IS TRUE OR (hc_status='done' AND (hc_data->>'status'='paid' AND COALESCE(hc_data->>'conv_pending', '') <> 'true')))::int converted,
        COALESCE(SUM(${revenueSql()}) FILTER (WHERE ${LEAD_CONVERTED}), 0)::float programme
       FROM leads WHERE ${lc.join(' AND ')} GROUP BY 1`, lp)).rows
  const leadByCode = new Map(leadRows.map((r) => [r.code, r]))

  // Payment Success per ad = paid ORDERS (registry definition), matched by ADnnn
  // code, so this column ties out with the Leads registry / Dashboard.
  const poConds = [PO_NOTTEST]
  const poParams = []
  if (hasRange) { poParams.push(from, to); poConds.push(poRange(1)) }
  if (tier) poConds.push(tier)
  const poRows = (await query(
    `WITH ${PAID_ORDERS_CTE}
     SELECT COALESCE(NULLIF(substring(COALESCE(utm_content,'') from '(?i)AD[_ ]*0*([0-9]+)'),''),
                     substring(COALESCE(utm_term,'') from '(?i)AD[_ ]*0*([0-9]+)')) AS code,
            COUNT(*)::int paid
       FROM paid_orders WHERE ${poConds.join(' AND ')} GROUP BY 1`, poParams)).rows
  const paidOrdersByCode = new Map(poRows.map((r) => [r.code, r.paid]))
  const totalPaidOrders = poRows.reduce((s, r) => s + (r.paid || 0), 0)

  // Live Meta status for the "Active" filter (cached; empty/ok:false when Meta
  // is unreachable → each row's `active` is null and the frontend falls back).
  const running = await runningAdCodes()
  // Merge — EVERY configured ad shows (even with zero leads), ranked by leads
  // then spend. No top-N cap.
  const ads = factRows.map((f) => {
    const m = leadByCode.get(f.code) || { leads: 0, paid: 0, consult: 0, converted: 0, programme: 0 }
    const leads = m.leads || 0
    const consultation = m.consult || 0
    const conversion = m.converted || 0
    const spend = Number(f.spend) || 0
    const paidLeads = m.paid || 0
    // CPL = spend ÷ PAID LEADS — the one CPL formula on every page.
    const cpl = paidLeads ? spend / paidLeads : null
    const roas = roasStd(spend, (paidOrdersByCode.get(f.code) || 0) * TRIPWIRE_RUPEES, m.programme)
    const consToConv = consultation ? conversion / consultation : null
    const leadToConv = leads ? conversion / leads : null
    const leadToCons = leads ? consultation / leads : null
    const diagnostic = adDiagnostic({ leads, consultation, conversion, spend, roas, consToConv })
    return {
      adId: f.ad_id || f.code, code: f.code, name: f.name || f.code, leads, paid: paidLeads, thumb: null,
      campaignId: f.campaign_id, campaignName: f.campaign_name, adsetId: f.adset_id, adsetName: f.adset_name,
      spend, cpl, consultation, conversion, roas, consToConv, leadToConv, leadToCons, diagnostic,
      // What ROAS is worked out from, so a group of ads can add them up: tripwire = ₹199 x paid orders.
      tripwire: (paidOrdersByCode.get(f.code) || 0) * TRIPWIRE_RUPEES, programme: m.programme || 0,
      // true = live on Meta now, false = paused/off, null = status unknown (Meta down).
      active: running.ok ? running.codes.has(String(f.code)) : null,
    }
  }).sort((a, b) => (b.leads - a.leads) || (b.spend - a.spend))

  // Reconciliation so the leaderboard adds up to the dashboard total:
  //   funnel total = (leads attributed to a configured ad) + (Untracked / Organic).
  // Untracked = every lead in the funnel that no configured ad claims (no UTM /
  // organic / a campaign not in the Meta-campaigns mapping).
  const ZL = { leads: 0, paid: 0, consult: 0, converted: 0 }
  const addL = (a, b) => ({
    leads: a.leads + (b.leads || 0), paid: a.paid + (b.paid || 0),
    consult: a.consult + (b.consult || 0), converted: a.converted + (b.converted || 0),
  })
  const totalApp = leadRows.reduce((acc, r) => addL(acc, r), { ...ZL })
  const attributed = factRows.reduce((acc, f) => addL(acc, leadByCode.get(f.code) || ZL), { ...ZL })
  // `paid` uses the registry's paid-ORDER counts, not the per-lead figures above.
  const attributedPaidOrders = factRows.reduce((s, f) => s + (paidOrdersByCode.get(f.code) || 0), 0)
  const untracked = {
    leads: totalApp.leads - attributed.leads,
    paid: totalPaidOrders - attributedPaidOrders,
    consultation: totalApp.consult - attributed.consult,
    conversion: totalApp.converted - attributed.converted,
  }
  const totals = {
    spend: ads.reduce((s, a) => s + a.spend, 0),
    leads: totalApp.leads, paid: totalPaidOrders,
    consultation: totalApp.consult, conversion: totalApp.converted,
  }
  return { ads, untracked, totals, scoped: campIds.length }
}

adminRouter.get('/meta-best-ads', ah(async (req, res) => {
  if (req.role !== 'admin') return res.status(403).json({ error: 'admins only' })
  const funnel = String(req.query?.funnel || 'all').toLowerCase()
  const snap = getViewSnapshot(`best|${funnel}|${_ymd(req.query?.from) || ''}|${_ymd(req.query?.to) || ''}`)
  if (snap && !_isTodayRange(req.query?.from, req.query?.to)) return res.json(snap)
  res.json(await computeBestAds({ funnel, from: req.query?.from, to: req.query?.to }))
}))

// The actual LEADS behind an ad / ad set / campaign — matched by the same ADnnn
// code(s) the leaderboard groups on, in the same funnel + range. Powers the
// "who are these leads" modal on Best running ads; clicking one there opens its
// journey (the lead-timeline card).
adminRouter.get('/ad-leads', ah(async (req, res) => {
  if (req.role !== 'admin') return res.status(403).json({ error: 'admins only' })
  const funnel = String(req.query?.funnel || 'all').toLowerCase()
  const from = _ymd(req.query?.from)
  const to = _ymd(req.query?.to)
  const hasRange = from && to
  const codes = String(req.query?.codes || '').split(',').map((s) => s.trim()).filter(Boolean)
  if (!codes.length) return res.json({ leads: [] })
  const metric = String(req.query?.metric || 'all').toLowerCase()
  // Payment Success → the registry's PAID ORDERS for these ads, so the modal
  // list matches the ad's Payment Success number.
  if (metric === 'paid') {
    return res.json({ leads: await paidOrderLeads({ funnelKey: funnel, from, to, codes }) })
  }
  const codeExpr = `COALESCE(NULLIF(substring(COALESCE(utm_content,'') from '(?i)AD[_ ]*0*([0-9]+)'),''),
                             substring(COALESCE(utm_term,'') from '(?i)AD[_ ]*0*([0-9]+)'))`
  const conds = [String.raw`COALESCE(batch_code,'')<>'TEST' AND COALESCE(source,'')<>'test'`, `${codeExpr} = ANY($1)`]
  const params = [codes]
  const tier = tierSql(funnel)
  if (tier) conds.push(tier)
  // Column filter: which subset of this ad's leads to return.
  if (metric === 'offline') conds.push("payment_status = 'manual'")
  else if (metric === 'consult') conds.push(LEAD_CONSULT_DONE)
  else if (metric === 'converted') conds.push(LEAD_CONVERTED)
  if (hasRange) {
    params.push(from, to)
    conds.push(`(registered_at AT TIME ZONE 'Asia/Kolkata')::date >= $2::date
                AND (registered_at AT TIME ZONE 'Asia/Kolkata')::date <= $3::date`)
  }
  const { rows } = await query(
    `SELECT name, phone, paid,
        to_char(registered_at AT TIME ZONE 'Asia/Kolkata', 'DD Mon, HH12:MI AM') AS registered,
        (payment_status = 'manual') AS offline_paid,
        (converted IS TRUE OR (hc_status = 'done' AND (hc_data->>'status' = 'paid' AND COALESCE(hc_data->>'conv_pending', '') <> 'true'))) AS converted
       FROM leads WHERE ${conds.join(' AND ')}
       ORDER BY registered_at DESC LIMIT 1000`, params)
  res.json({ leads: rows })
}))

// The leads behind a MARKETING DASHBOARD card (status bucket), scoped to the
// funnel + range. `card` is the same key the dashboard cards use (consultDone,
// paySuccess, okAppt, …). Powers click-a-card → its leads → each lead's journey.
adminRouter.get('/dashboard-leads', ah(async (req, res) => {
  if (req.role !== 'admin') return res.status(403).json({ error: 'admins only' })
  const funnel = String(req.query?.funnel || 'all').toLowerCase()
  const from = _ymd(req.query?.from)
  const to = _ymd(req.query?.to)
  const hasRange = from && to
  const card = String(req.query?.card || '')
  const cmp = String(req.query?.cmp || '') === '1'
  // Payment Success / Online Order = PAID LEADS registered in the window (the
  // Sales Board's definition) — handled by MAP below like the other cards.
  // NOT CONTACTED → untouched leads whose registration (arrival) falls in the
  // window, matching the card. Duplicate re-registrations show the lead once (a
  // contact list shouldn't repeat a person), so the list can be slightly fewer
  // than the card's arrival count.
  // UNTOUCHED (24H) → the Analytics card's people (2026-11-24): registered (an
  // arrival) in the dates, that arrival 24h+ old, zero call activity, not parked;
  // follows the All / Paid / Free switch (pay=paidLeads|freeLeads). Each row has
  // its setter, Paid/Free and where it is now (leadNowStatusSql).
  if (card === 'untouched24h') {
    const conds = [`${noCallActivity('leads.')} AND leads.next_batch_parked IS NOT TRUE`,
      "COALESCE(leads.batch_code,'')<>'TEST' AND COALESCE(leads.source,'')<>'test'", mktScopeSql('leads.')]
    const params = []
    const tierU = tierSql(funnel, { col: 'leads.funnel', lp: 'leads.landing_page_url' })
    if (tierU) conds.push(tierU)
    const payU = { paidLeads: LEAD_PAID_LEADS, freeLeads: LEAD_FREE_LEADS }[String(req.query?.pay || '')]
    if (payU) conds.push(`leads.phone IN (SELECT phone FROM leads WHERE ${payU})`)
    const arr = ["la.phone = leads.phone", "la.arrived_at < now() - interval '24 hours'"]
    if (hasRange) {
      params.push(from, to)
      arr.push("(la.arrived_at AT TIME ZONE 'Asia/Kolkata')::date >= $1::date AND (la.arrived_at AT TIME ZONE 'Asia/Kolkata')::date <= $2::date")
    }
    conds.push(`EXISTS (SELECT 1 FROM lead_arrivals la WHERE ${arr.join(' AND ')})`)
    const { rows } = await query(
      `SELECT leads.name, leads.phone, leads.paid, leads.assigned_user_id,
          COALESCE((SELECT u.name FROM users u WHERE u.id = leads.assigned_user_id), '') AS setter_name,
          to_char(leads.registered_at AT TIME ZONE 'Asia/Kolkata', 'DD Mon, HH12:MI AM') AS registered,
          (leads.payment_status = 'manual') AS offline_paid, false AS converted,
          ${LEAD_PAID_LEADS} AS paid_lead,
          (SELECT p.amount FROM payments p WHERE p.payment_id = leads.rzp_payment_id AND p.amount::numeric < 1000 LIMIT 1) AS reg_fee,
          ${leadNowStatusSql()} AS now_status
         FROM leads
        WHERE ${conds.join(' AND ')}  -- no JOIN: bookedSql() reads a bare phone column
        ORDER BY leads.registered_at DESC LIMIT 2000`, params)
    return res.json({ leads: rows })
  }
  if (card === 'notContacted') {
    const conds = [`${noCallActivity('l.')} AND l.next_batch_parked IS NOT TRUE`,
      "COALESCE(l.batch_code,'')<>'TEST' AND COALESCE(l.source,'')<>'test'", mktScopeSql('l.')]
    const params = []
    const tierNC = tierSql(funnel, { col: 'l.funnel', lp: 'l.landing_page_url' })
    if (tierNC) conds.push(tierNC)
    if (hasRange) {
      params.push(from, to)
      conds.push(`EXISTS (SELECT 1 FROM lead_arrivals la WHERE la.phone = l.phone
        AND (la.arrived_at AT TIME ZONE 'Asia/Kolkata')::date >= $1::date
        AND (la.arrived_at AT TIME ZONE 'Asia/Kolkata')::date <= $2::date)`)
    }
    const { rows } = await query(
      `SELECT l.name, l.phone, l.paid,
          to_char(l.registered_at AT TIME ZONE 'Asia/Kolkata', 'DD Mon, HH12:MI AM') AS registered,
          (l.payment_status = 'manual') AS offline_paid, false AS converted
         FROM leads l WHERE ${conds.join(' AND ')}
         ORDER BY l.registered_at DESC LIMIT 2000`, params)
    return res.json({ leads: rows })
  }
  // Booked = a setter's booking call; show-up = only from booked leads (the user's
  // rule, 2026-11-14) — the same as the dashboard cards these lists open from.
  const F = bookedSql(), S = showedFromBookingSql(), C = LEAD_CONVERTED
  // card key → WHERE, mirroring the dashboard's cardsQ definitions exactly.
  const MAP = {
    consultDone: LEAD_CONSULT_DONE,
    consultConv: `${LEAD_CONSULT_DONE} AND ${C}`,
    conversions: C,
    interested: LEAD_INTERESTED,
    callBack: LEAD_CALL_BACK,
    untouched: LEAD_UNTOUCHED,
    paySuccess: LEAD_PAY_SUCCESS,
    payFailed: LEAD_PAY_FAILED,
    orderCreated: LEAD_ORDER_CREATED,
    paidLeads: LEAD_PAID_LEADS,
    freeLeads: LEAD_FREE_LEADS,
    onlineOrder: LEAD_PAY_SUCCESS,
    offlineOrder: "payment_status = 'manual'",
    // Comparing-page rows:
    leads: 'true',
    all: 'true',
    apptFixed: F,
    showedUp: S,
    notShowedUp: `${F} AND NOT ${S}`,
    okAppt: `${LEAD_PAY_SUCCESS} AND ${F}`,
    failAppt: `${LEAD_PAY_FAILED} AND ${F}`,
    orderAppt: `${LEAD_ORDER_CREATED} AND ${F}`,
    okShow: `${LEAD_PAY_SUCCESS} AND ${S}`,
    failShow: `${LEAD_PAY_FAILED} AND ${S}`,
    orderShow: `${LEAD_ORDER_CREATED} AND ${S}`,
    okConv: `${LEAD_PAY_SUCCESS} AND ${C}`,
    failConv: `${LEAD_PAY_FAILED} AND ${C}`,
    orderConv: `${LEAD_ORDER_CREATED} AND ${C}`,
  }
  // Funnel-stage cards use the Sales Board's unified rules on the toggle basis
  // (funnelStageSql), each carrying its own window — the same counts as the cards.
  const STAGE_CARD = { apptFixed: 1, showedUp: 1, consultDone: 1, consultConv: 1, conversions: 1, notShowedUp: 1 }
  let where = MAP[card]
  if (!where) return res.json({ leads: [] })
  const params = []
  const isStage = Boolean(STAGE_CARD[card])
  if (isStage) {
    if (hasRange) params.push(from, to)
    const st = funnelStageSql({ p: '', basis: basisOf(req), inRange: (e) => (hasRange ? `${e} >= $1::date AND ${e} <= $2::date` : `${e} IS NOT NULL`) })
    where = { apptFixed: st.appt, showedUp: st.consult, consultDone: st.consult, consultConv: `${st.consult} AND ${C}`,
      conversions: st.conv, notShowedUp: `${st.appt} AND NOT ${consultedSql()}` }[card]
  }
  const conds = [String.raw`COALESCE(batch_code,'')<>'TEST' AND COALESCE(source,'')<>'test'`, mktScopeSql(), `(${where})`]
  // cmp=1 → use the Comparing page's funnel classification (splits 50/unclassified).
  const tier = String(req.query?.cmp || '') === '1' ? cmpTierSql(funnel) : tierSql(funnel)
  if (tier) conds.push(tier)
  if (hasRange && !isStage) {
    params.push(from, to)
    // Non-stage cards are registration-dated, like their counts.
    const dateCol = `(registered_at AT TIME ZONE 'Asia/Kolkata')::date`
    conds.push(`${dateCol} >= $1::date AND ${dateCol} <= $2::date`)
  }
  const { rows } = await query(
    `SELECT name, phone, paid,
        to_char(registered_at AT TIME ZONE 'Asia/Kolkata', 'DD Mon, HH12:MI AM') AS registered,
        (payment_status = 'manual') AS offline_paid,
        (${C}) AS converted
       FROM leads WHERE ${conds.join(' AND ')}
       ORDER BY registered_at DESC LIMIT 2000`, params)
  res.json({ leads: rows })
}))

// ---- Per-ad / per-campaign report (fact table + app attribution) ------------
// Spend/impressions/clicks come from meta_ad_daily (scoped to the configured
// campaigns, ANY date range, instant). App metrics — leads, online/offline paid,
// converted, 1:1 show-up — come from the leads table, matched to an ad by its
// ADnnn code (the stable join key across name variants). Every funnel+range lead
// that DOESN'T match a configured ad lands in an explicit "Untracked" bucket, so
// per-ad + untracked always reconciles to the funnel total.
async function computeAdsReport({ funnel, from: rawFrom, to: rawTo } = {}) {
  await ensureMetaAdDaily()
  const from = _ymd(rawFrom)
  const to = _ymd(rawTo)
  const hasRange = from && to
  const funnelKey = String(funnel || 'all').toLowerCase()
  const campIds = await funnelCampaignIds(funnelKey)

  // Meta spend per ad — grouped by the ADnnn code so a creative's sibling ad-ids
  // (same name, duplicated across adsets) sum into one row.
  const factConds = ['campaign_id = ANY($1)']
  const fp = [campIds]
  if (hasRange) { fp.push(from, to); factConds.push('day >= $2::date AND day <= $3::date') }
  const factRows = campIds.length ? (await query(
    `SELECT COALESCE(substring(ad_name from '(?i)AD[_ ]*0*([0-9]+)'), ad_id) AS code,
            max(ad_name) AS name, max(ad_id) AS ad_id, max(campaign_id) AS campaign_id, max(campaign_name) AS campaign_name,
            max(adset_id) AS adset_id, max(adset_name) AS adset_name,
            SUM(spend)::float AS spend, SUM(impressions)::int AS impressions, SUM(clicks)::int AS clicks,
            SUM(video_3s)::int AS video_3s, SUM(video_thruplay)::int AS video_thruplay
       FROM meta_ad_daily WHERE ${factConds.join(' AND ')} GROUP BY 1`, fp)).rows : []
  // Hook = 3-sec video plays ÷ impressions (did the scroll stop?). Hold =
  // ThruPlays ÷ 3-sec plays (of those hooked, how many held to the end). Both %.
  const hookRate = (v3s, impr) => (impr > 0 ? (v3s / impr) * 100 : null)
  const holdRate = (tp, v3s) => (v3s > 0 ? (tp / v3s) * 100 : null)

  // App metrics per ADnnn code — independent of Meta, in the same funnel + range.
  const tier = tierSql(funnelKey)
  const lc = [String.raw`COALESCE(batch_code,'')<>'TEST' AND COALESCE(source,'')<>'test'`, mktScopeFor(funnelKey)]
  const lp = []
  if (tier) lc.push(tier)
  if (hasRange) {
    lp.push(from, to)
    lc.push(`(registered_at AT TIME ZONE 'Asia/Kolkata')::date >= $1::date
             AND (registered_at AT TIME ZONE 'Asia/Kolkata')::date <= $2::date`)
  }
  const codeExpr = `COALESCE(NULLIF(substring(COALESCE(utm_content,'') from '(?i)AD[_ ]*0*([0-9]+)'),''),
                             substring(COALESCE(utm_term,'') from '(?i)AD[_ ]*0*([0-9]+)'))`
  const leadAgg = (await query(
    `SELECT ${codeExpr} AS code,
        COUNT(*)::int leads,
        COUNT(*) FILTER (WHERE ${LEAD_PAY_SUCCESS})::int online_paid,
        COUNT(*) FILTER (WHERE payment_status='manual')::int offline_paid,
        COUNT(*) FILTER (WHERE ${showedFromBookingSql()})::int consult,
        COUNT(*) FILTER (WHERE converted IS TRUE OR (hc_status='done' AND (hc_data->>'status'='paid' AND COALESCE(hc_data->>'conv_pending', '') <> 'true')))::int converted,
        COUNT(*) FILTER (WHERE ${bookedSql()} AND (hc_data->>'showup')::boolean IS TRUE)::int showup,
        COALESCE(SUM(${revenueSql()}) FILTER (WHERE ${LEAD_CONVERTED}), 0)::float programme
       FROM leads WHERE ${lc.join(' AND ')} GROUP BY 1`, lp)).rows

  // Payment Success per ad = paid ORDERS (registry definition), matched by ADnnn
  // code, so this column ties out with the Leads registry / Best running ads.
  const poConds = [PO_NOTTEST]
  const poParams = []
  if (hasRange) { poParams.push(from, to); poConds.push(poRange(1)) }
  if (tier) poConds.push(tier)
  const poRows = (await query(
    `WITH ${PAID_ORDERS_CTE}
     SELECT COALESCE(NULLIF(substring(COALESCE(utm_content,'') from '(?i)AD[_ ]*0*([0-9]+)'),''),
                     substring(COALESCE(utm_term,'') from '(?i)AD[_ ]*0*([0-9]+)')) AS code,
            COUNT(*)::int paid
       FROM paid_orders WHERE ${poConds.join(' AND ')} GROUP BY 1`, poParams)).rows
  const paidOrdersByCode = new Map(poRows.map((r) => [r.code, r.paid]))

  const leadByCode = new Map(leadAgg.map((r) => [r.code, r]))
  const Z = { leads: 0, online_paid: 0, offline_paid: 0, consult: 0, converted: 0, showup: 0, programme: 0 }
  const add = (a, b) => ({
    leads: a.leads + (b.leads || 0), online_paid: a.online_paid + (b.online_paid || 0),
    offline_paid: a.offline_paid + (b.offline_paid || 0), consult: a.consult + (b.consult || 0),
    converted: a.converted + (b.converted || 0), showup: a.showup + (b.showup || 0),
    programme: a.programme + (Number(b.programme) || 0),
  })
  // Funnel totals (every lead in scope) — the reconciliation anchor.
  const totalApp = leadAgg.reduce((acc, r) => add(acc, r), { ...Z })

  // Live Meta status for the "Active" filter (cached; ok:false when Meta is
  // unreachable → each row's `active` is null and the frontend falls back).
  const running = await runningAdCodes()
  let attributed = { ...Z }
  const ads = factRows.map((f) => {
    const code = f.code
    const m = leadByCode.get(code) || Z
    attributed = add(attributed, m)
    const spend = Number(f.spend) || 0
    const v3s = f.video_3s || 0
    const vtp = f.video_thruplay || 0
    const leads = m.leads || 0
    const consultation = m.consult || 0
    const conversion = m.converted || 0
    const paid = m.online_paid || 0 // paid LEADS (Sales Board's Payment Success)
    const roas = roasStd(spend, paid * TRIPWIRE_RUPEES, m.programme)
    const consToConv = consultation ? conversion / consultation : null
    const paySuccessToConv = paid ? conversion / paid : null
    const leadToCons = leads ? consultation / leads : null
    return {
      code, adId: f.ad_id || code, name: f.name || code, campaignId: f.campaign_id, campaignName: f.campaign_name,
      adsetId: f.adset_id, adsetName: f.adset_name,
      spend, impressions: f.impressions, clicks: f.clicks, video3s: v3s, thruplay: vtp,
      leads, onlinePaid: m.online_paid || 0, offlinePaid: m.offline_paid || 0,
      paid, consultation, converted: conversion, showup: m.showup || 0, programme: m.programme || 0,
      cpl: paid ? spend / paid : null, roas,
      consToConv, paySuccessToConv, leadToCons,
      diagnostic: adDiagnostic({ leads, consultation, conversion, spend, roas, consToConv }),
      hook: hookRate(v3s, f.impressions), hold: holdRate(vtp, v3s),
      // true = live on Meta now, false = paused/off, null = status unknown (Meta down).
      active: running.ok ? running.codes.has(String(f.code)) : null,
    }
  }).sort((a, b) => b.spend - a.spend)

  // Per-campaign rollup.
  const cmap = new Map()
  for (const a of ads) {
    const k = a.campaignId || '(none)'
    const c = cmap.get(k) || { campaignId: a.campaignId, name: a.campaignName || a.campaignId, spend: 0, ads: 0, impressions: 0, video3s: 0, thruplay: 0, paid: 0, ...Z }
    c.spend += a.spend; c.ads += 1
    c.impressions += a.impressions || 0; c.video3s += a.video3s || 0; c.thruplay += a.thruplay || 0
    c.leads += a.leads; c.online_paid += a.onlinePaid; c.offline_paid += a.offlinePaid
    c.consult += a.consultation; c.paid += a.paid || 0
    c.converted += a.converted; c.showup += a.showup; c.programme += a.programme || 0
    cmap.set(k, c)
  }
  const campaigns = [...cmap.values()].map((c) => {
    const roas = roasStd(c.spend, c.paid * TRIPWIRE_RUPEES, c.programme)
    const consToConv = c.consult ? c.converted / c.consult : null
    return {
      campaignId: c.campaignId, name: c.name, spend: c.spend, adCount: c.ads,
      leads: c.leads, onlinePaid: c.online_paid, offlinePaid: c.offline_paid,
      paid: c.paid, consultation: c.consult, converted: c.converted, showup: c.showup, revenue: c.revenue,
      cpl: c.paid ? c.spend / c.paid : null, roas,
      consToConv, paySuccessToConv: c.paid ? c.converted / c.paid : null,
      leadToCons: c.leads ? c.consult / c.leads : null,
      diagnostic: adDiagnostic({ leads: c.leads, consultation: c.consult, conversion: c.converted, spend: c.spend, roas, consToConv }),
      hook: hookRate(c.video3s, c.impressions), hold: holdRate(c.thruplay, c.video3s),
    }
  }).sort((a, b) => b.spend - a.spend)

  // Per-adset rollup (same shape as campaigns) — a creative shared across adsets
  // lands in whichever adset survived the max() above, mirroring the campaign roll-up.
  const amap = new Map()
  for (const a of ads) {
    const k = a.adsetId || '(none)'
    const c = amap.get(k) || { adsetId: a.adsetId, name: a.adsetName || a.adsetId || '(no adset)', campaignName: a.campaignName || a.campaignId, spend: 0, ads: 0, impressions: 0, video3s: 0, thruplay: 0, paid: 0, ...Z }
    c.spend += a.spend; c.ads += 1
    c.impressions += a.impressions || 0; c.video3s += a.video3s || 0; c.thruplay += a.thruplay || 0
    c.leads += a.leads; c.online_paid += a.onlinePaid; c.offline_paid += a.offlinePaid
    c.consult += a.consultation; c.paid += a.paid || 0
    c.converted += a.converted; c.showup += a.showup; c.programme += a.programme || 0
    amap.set(k, c)
  }
  const adsets = [...amap.values()].map((c) => {
    const roas = roasStd(c.spend, c.paid * TRIPWIRE_RUPEES, c.programme)
    const consToConv = c.consult ? c.converted / c.consult : null
    return {
      adsetId: c.adsetId, name: c.name, campaignName: c.campaignName, spend: c.spend, adCount: c.ads,
      leads: c.leads, onlinePaid: c.online_paid, offlinePaid: c.offline_paid,
      paid: c.paid, consultation: c.consult, converted: c.converted, showup: c.showup, revenue: c.revenue,
      cpl: c.paid ? c.spend / c.paid : null, roas,
      consToConv, paySuccessToConv: c.paid ? c.converted / c.paid : null,
      leadToCons: c.leads ? c.consult / c.leads : null,
      diagnostic: adDiagnostic({ leads: c.leads, consultation: c.consult, conversion: c.converted, spend: c.spend, roas, consToConv }),
      hook: hookRate(c.video3s, c.impressions), hold: holdRate(c.thruplay, c.video3s),
    }
  }).sort((a, b) => b.spend - a.spend)

  // Untracked = funnel total − everything attributed to a configured ad.
  const totalPaidOrders = totalApp.online_paid // paid LEADS in scope
  const attributedPaid = ads.reduce((s, a) => s + (a.paid || 0), 0)
  const uLeads = totalApp.leads - attributed.leads
  const uCons = totalApp.consult - attributed.consult
  const uConv = totalApp.converted - attributed.converted
  const uPaid = totalPaidOrders - attributedPaid
  const untracked = {
    leads: uLeads,
    onlinePaid: totalApp.online_paid - attributed.online_paid,
    offlinePaid: totalApp.offline_paid - attributed.offline_paid,
    paid: uPaid,
    consultation: uCons,
    converted: uConv,
    showup: totalApp.showup - attributed.showup,
    consToConv: uCons ? uConv / uCons : null,
    paySuccessToConv: uPaid ? uConv / uPaid : null,
    leadToCons: uLeads ? uCons / uLeads : null,
  }
  const totalSpend = ads.reduce((s, a) => s + a.spend, 0)
  const totalImpr = ads.reduce((s, a) => s + (a.impressions || 0), 0)
  const totalV3s = ads.reduce((s, a) => s + (a.video3s || 0), 0)
  const totalTp = ads.reduce((s, a) => s + (a.thruplay || 0), 0)
  return {
    ads, campaigns, adsets, untracked,
    totals: {
      spend: totalSpend,
      impressions: totalImpr,
      clicks: ads.reduce((s, a) => s + (a.clicks || 0), 0),
      video3s: totalV3s, thruplay: totalTp,
      hook: hookRate(totalV3s, totalImpr), hold: holdRate(totalTp, totalV3s),
      leads: totalApp.leads, onlinePaid: totalApp.online_paid, offlinePaid: totalApp.offline_paid,
      paid: totalPaidOrders, consultation: totalApp.consult,
      converted: totalApp.converted, showup: totalApp.showup,
    },
    scoped: campIds.length,
  }
}

adminRouter.get('/meta-ads-report', ah(async (req, res) => {
  if (req.role !== 'admin') return res.status(403).json({ error: 'admins only' })
  const funnel = String(req.query?.funnel || 'all').toLowerCase()
  const snap = getViewSnapshot(`ads|${funnel}|${_ymd(req.query?.from) || ''}|${_ymd(req.query?.to) || ''}`)
  if (snap && !_isTodayRange(req.query?.from, req.query?.to)) return res.json(snap)
  res.json(await computeAdsReport({ funnel, from: req.query?.from, to: req.query?.to }))
}))

// RB Module → VSL Funnel live data (routes/rb-vsl.js), read-only, built on the shared stage helpers.
registerRbVsl(adminRouter, { query, ah, ensureMetaAdDaily, funnelCampaignIds, mktScopeFor, tierSql, LEAD_PAY_SUCCESS, LEAD_CONVERTED,
  bookedSql, showedFromBookingSql, revenueSql, TRIPWIRE_RUPEES, CONV_AT, BOOK_DAY_SQL, BOOKING_NOTE, consultedSql, latestBookDaySql })

// Accounts + Operations pages (routes/tagmango-pages.js): converted leads joined to the TagMango copy.
registerTmPages(adminRouter, { query, ah, LEAD_CONVERTED, CONV_AT, revenueSql, hcPayDay, payEntries })

// ============================================================
// Analytics engine — a deterministic (no-LLM) diagnostic that reads the funnel +
// per-ad numbers and writes plain-English problem → solution findings, ranked by
// how much money each leak is costing. Pure rules, so it's instant, free, and the
// same every time. Returns { score, headline, findings[], stats }.
// ============================================================
const INR_ = (v) => `₹${Math.round(Number(v) || 0).toLocaleString('en-IN')}`
const pctOf = (a, b) => (b > 0 ? Math.round((a / b) * 1000) / 10 : null)
function analyzeMarketing(dash, report) {
  const m = (dash && dash.meta) || {}
  const c = (dash && dash.cards) || {}
  const spend = Number(m.spend) || 0
  const leads = Number(dash && dash.leads) || 0
  const paid = Number(dash && dash.onlineOrders) || 0          // payment success (paid LEADS)
  const payFailed = Number(c.payFailed) || 0
  const orderCreated = Number(c.orderCreated) || 0
  const consult = Number(c.consultDone) || 0
  const conv = Number(c.conversions) || 0
  const linkClicks = Number(m.linkClicks) || 0
  const lpViews = Number(m.landingPageViews) || 0
  // Revenue = the Paid amounts the coaches recorded (Sales Board) — no list price.
  const revenue = Number(c.revenue) || 0
  const avgSale = conv ? revenue / conv : null // average collected per sale
  // ROAS = programme revenue / (spend - tripwire); higher is better, 1.00 = paid back (see roasStd). Tripwire = ₹199 x payment success.
  const tripwire = (dash && dash.visits ? Number(dash.visits.tripwireOrders ?? dash.visits.paySuccess) || 0 : paid) * TRIPWIRE_RUPEES
  const roasRaw = roasStd(spend, tripwire, revenue)
  const roas = roasRaw == null ? null : Math.round(roasRaw * 100) / 100
  // One CPL formula everywhere: spend ÷ PAID LEADS (cplLead kept for old readers).
  const cplLead = paid ? spend / paid : null
  const cplPaid = paid ? spend / paid : null
  const F = [] // findings
  const add = (severity, area, title, problem, solution) => F.push({ severity, area, title, problem, solution })

  // ---- Low-data guard ----
  // Not enough happened in this range/selection to say anything meaningful (e.g.
  // a single low-traffic ad "today"). Don't invent a leak or a false all-clear.
  if (spend < 1000 && leads === 0 && paid === 0) {
    return {
      score: null,
      lowData: true,
      headline: 'Not enough data in this selection yet — widen the date range or pick a more active ad/campaign.',
      generatedAt: new Date().toISOString(),
      stats: { spend, leads, paid, consult, conv, revenue, roas, cplLead: null, cplPaid: null },
      findings: [],
    }
  }

  // ---- Revenue / ROAS (the bottom line) ----
  // The "zero revenue" alarm needs MATERIAL spend — a few rupees on a test ad with
  // no sale yet isn't a leak. Below that we still flag low ROAS as high-impact.
  if (spend >= 5000 && conv === 0) {
    add('critical', 'Revenue', 'Zero revenue on your ad spend',
      `You've spent ${INR_(spend)} and closed 0 conversions, so no programme revenue has come in yet — every rupee beyond the tripwire is currently unrecovered.`,
      'Stop scaling budget until at least a few leads convert. The leak is almost always downstream (payment → consult → close), not the ad itself — fix the stage flagged below with the highest drop-off first.')
  } else if (roas != null && roas < 1) {
    add('high', 'Revenue', `Losing money — ROAS ${roas == null ? '—' : roas}`,
      `Programme revenue ${INR_(revenue)} is below the ad cost after the tripwire (${INR_(spend)} − ${INR_(tripwire)} = ${INR_(spend - tripwire)}), so the ads have not paid for themselves yet (ROAS ${roas == null ? '—' : roas}). The programme revenue needs to be at least about double that cost to be healthy${avgSale != null ? ` at the ${INR_(avgSale)} average collected per sale` : ''}.`,
      'Cut the worst-performing ads (listed below), and lift the close rate at your weakest funnel stage. Reallocate that budget to the best ad.')
  } else if (roas != null && roas >= 3.3) {
    add('good', 'Revenue', `Strong ROAS — ${roas == null ? '—' : roas}`,
      `Programme revenue ${INR_(revenue)} against ${INR_(spend)} spend less ${INR_(tripwire)} tripwire: ROAS ${roas == null ? '—' : roas}. This is scalable.`,
      'Increase budget on the best ads (below) by 20–30% every few days while ROAS holds, and duplicate the winning creative into new audiences.')
  }

  // ---- Post-payment pipeline: paid → consultation → conversion ----
  if (paid > 0 && consult === 0) {
    add('critical', 'Consultation', `${paid} customers paid but 0 got a consultation`,
      `${paid} leads completed payment, yet not one 1:1 consultation has been logged — the entire post-payment pipeline is stalled.`,
      'This is your #1 leak. Check setter assignment and calling activity: every paid lead must be assigned and get a 1:1 booked within 24–48h. Money spent to acquire these buyers is wasted until they consult.')
  } else if (paid > 0 && pctOf(consult, paid) != null && pctOf(consult, paid) < 40) {
    add('high', 'Consultation', `Only ${pctOf(consult, paid)}% of paid customers consulted`,
      `${consult} of ${paid} paid leads booked a consultation. Most buyers are going dark before the 1:1.`,
      'Tighten setter follow-up on paid leads (call within the hour, WhatsApp reminders, reschedule no-shows). Every unbooked paid lead is pre-paid pipeline you already own.')
  }
  if (consult > 0 && conv === 0) {
    add('high', 'Closing', `${consult} consultations, 0 conversions`,
      `Consultations are happening but nobody is buying the programme — this is a closing/offer problem, not a lead problem.`,
      'Review the consult script: qualification, objection handling, price framing and the close. Sit in on 3–5 recorded calls and tighten the pitch; a small close-rate lift here compounds directly into revenue.')
  } else if (consult > 0 && conv > 0 && pctOf(conv, consult) != null && pctOf(conv, consult) < 20) {
    add('medium', 'Closing', `Low consult → conversion (${pctOf(conv, consult)}%)`,
      `Only ${conv} of ${consult} consultations converted. The close rate is soft.`,
      'Coach the closers on objection handling and urgency; consider a limited-time incentive to lift the on-call decision.')
  }

  // ---- Payment friction: leads → paid ----
  const payRate = pctOf(paid, leads)
  if (leads > 0 && payRate != null && payRate < 25) {
    add('high', 'Payment', `Only ${payRate}% of leads pay`,
      `${paid} of ${leads} leads completed payment. A weak lead→payment rate means either the traffic is low-intent or the checkout is leaking.`,
      'Add a strong tripwire/urgency at checkout, reduce steps, and make sure the price and value are crystal clear before the payment page.')
  }
  const abandonRate = pctOf(orderCreated, leads)
  if (orderCreated > 0 && abandonRate != null && abandonRate >= 35) {
    add('high', 'Payment', `${abandonRate}% start checkout but don't pay`,
      `${orderCreated} leads created an order yet never completed payment — that's a large pool abandoning at the very last step.`,
      'Reduce checkout friction (fewer fields, UPI + card + retry), auto-follow-up abandoned checkouts by WhatsApp within minutes, and offer manual/offline payment for those who struggle.')
  }
  const failRate = pctOf(payFailed, payFailed + paid)
  if (payFailed > 0 && failRate != null && failRate >= 25) {
    add('medium', 'Payment', `High payment-failure rate (${failRate}%)`,
      `${payFailed} payments failed vs ${paid} that succeeded. Failed attempts are motivated buyers you're losing at the gateway.`,
      'Check gateway/UPI reliability, add an automatic retry + alternate method, and run a same-day manual-recovery follow-up on every failed payment.')
  }

  // ---- Top-of-funnel: clicks → landing page → lead ----
  const lpRate = pctOf(lpViews, linkClicks)
  if (linkClicks > 50 && lpViews > 0 && lpRate != null && lpRate < 70) {
    add('medium', 'Landing page', `${100 - lpRate}% of ad clicks never load the page`,
      `${linkClicks} link clicks but only ${lpViews} landing-page views (${lpRate}% arrive). People are clicking the ad but not reaching the page.`,
      'Fix page load speed (compress hero video/images), verify the link/redirect and the pixel, and test on a slow mobile connection — this is paid traffic you already bought and lost.')
  }
  const lpToLead = pctOf(leads, lpViews)
  if (lpViews > 50 && leads > 0 && lpToLead != null && lpToLead < 12) {
    add('medium', 'Landing page', `Landing page converts only ${lpToLead}% of visitors`,
      `${leads} leads from ${lpViews} page views. The page is getting traffic but not persuading enough people to register.`,
      'Strengthen the headline and above-the-fold offer, shorten the form, add social proof/testimonials near the CTA, and make the primary button impossible to miss.')
  }

  // ---- Cost efficiency ----
  if (cplPaid != null && cplPaid > 0 && conv > 0) {
    const costPerConv = spend / conv
    // Sale value = the average Paid amount coaches recorded per sale (no list price).
    if (avgSale != null && costPerConv > avgSale) {
      add('high', 'Efficiency', `It costs ${INR_(costPerConv)} to get one ${INR_(avgSale)} sale`,
        `Cost per conversion (${INR_(costPerConv)}) is higher than the average collected per sale (${INR_(avgSale)}) — unit economics are underwater.`,
        'Drive cost per conversion below the sale value: kill high-CPL ads, improve the close rate, and add order bumps/upsells to raise revenue per customer.')
    }
  }

  // ---- Per-ad diagnostics ----
  const ads = ((report && report.ads) || []).filter((a) => a && a.name)
  const withLeads = ads.filter((a) => (a.leads || 0) > 0)
  const avgCpl = withLeads.length ? withLeads.reduce((s, a) => s + (a.cpl || 0), 0) / withLeads.length : null
  // Budget burners: real spend, zero leads.
  ads.filter((a) => (a.spend || 0) >= 2000 && (a.leads || 0) === 0)
    .sort((a, b) => (b.spend || 0) - (a.spend || 0)).slice(0, 3)
    .forEach((a) => add('high', 'Ad', `Pause "${a.name}" — ${INR_(a.spend)} spent, 0 leads`,
      `This ad has burned ${INR_(a.spend)} without a single lead. It's pure wasted budget.`,
      'Pause it now. Either the creative/audience mismatch is severe or tracking is broken — reallocate the budget to a proven ad.'))
  // Leads but never convert.
  ads.filter((a) => (a.leads || 0) >= 10 && (a.converted || 0) === 0 && (a.spend || 0) >= 2000)
    .sort((a, b) => (b.spend || 0) - (a.spend || 0)).slice(0, 3)
    .forEach((a) => add('medium', 'Ad', `"${a.name}" brings leads but 0 conversions`,
      `${a.leads} leads and ${INR_(a.spend)} spent, yet 0 conversions — this ad attracts the wrong audience (or price-shoppers).`,
      'Tighten the targeting and make the ad pre-qualify (mention price/commitment), or pause and move budget to a converting ad.'))
  // Expensive vs the account average.
  if (avgCpl && avgCpl > 0) {
    ads.filter((a) => (a.leads || 0) >= 5 && (a.cpl || 0) > avgCpl * 1.8)
      .sort((a, b) => (b.cpl || 0) - (a.cpl || 0)).slice(0, 2)
      .forEach((a) => add('low', 'Ad', `"${a.name}" costs ${INR_(a.cpl)}/lead (${Math.round((a.cpl / avgCpl - 1) * 100)}% above average)`,
        `Its CPL (${INR_(a.cpl)}) is well above the account average (${INR_(avgCpl)}/lead).`,
        'Refresh the creative or narrow the audience; if it stays expensive after a test, shift its budget to a cheaper ad.'))
  }
  // Weak hook (first 3 seconds).
  ads.filter((a) => a.hook != null && a.hook < 20 && (a.impressions || 0) > 1000 && (a.spend || 0) >= 1500)
    .sort((a, b) => (b.spend || 0) - (a.spend || 0)).slice(0, 2)
    .forEach((a) => add('low', 'Creative', `"${a.name}" weak hook (${Math.round(a.hook)}%)`,
      `Only ${Math.round(a.hook)}% of people watched the first 3 seconds — the opening isn't stopping the scroll.`,
      'Re-cut the first 3 seconds with a stronger pattern-interrupt/hook; keep the rest of the ad, just replace the opening.'))
  // Winner to scale. Only worth surfacing when there's a real field to pick from
  // (2+ ads) or the pick is genuinely profitable — otherwise "scale your best ad"
  // contradicts a losing-money verdict when a single unprofitable ad is in scope.
  const winners = withLeads.filter((a) => (a.converted || 0) >= 1)
    .sort((a, b) => (b.converted || 0) - (a.converted || 0) || (a.cpl || 1e9) - (b.cpl || 1e9))
  if (winners[0] && (roas == null || roas >= 1) && (withLeads.length >= 2 || (winners[0].roas != null && winners[0].roas >= 1.5))) {
    const w = winners[0]
    add('good', 'Ad', `Scale "${w.name}" — your best ad`,
      `${w.converted} conversion${w.converted === 1 ? '' : 's'} at ${w.cpl != null ? INR_(w.cpl) + '/lead' : 'a strong CPL'}${w.roas != null ? `, ROAS ${w.roas.toFixed ? w.roas.toFixed(2) : w.roas}` : ''}. This is what's working.`,
      'Raise its budget gradually, duplicate it into fresh look-alike audiences, and model new creatives on it.')
  }

  // ---- Score + headline ----
  const rank = { critical: 0, high: 1, medium: 2, low: 3, good: 4 }
  F.sort((a, b) => rank[a.severity] - rank[b.severity])
  const crit = F.filter((x) => x.severity === 'critical').length
  const high = F.filter((x) => x.severity === 'high').length
  let score = 100
  score -= crit * 35 + high * 15 + F.filter((x) => x.severity === 'medium').length * 7
  // ROAS both caps (broke funnel can't score high) and floors (a profitable funnel
  // stays "healthy" even with fixable downstream leaks) the score.
  if (roas != null) {
    if (!crit) {
      const floor = roas >= 3.3 ? 72 : roas >= 2 ? 58 : roas >= 1 ? 45 : 0
      score = Math.max(score, floor)
    }
    score = Math.min(score, roas >= 3.3 ? 100 : roas >= 2 ? 88 : roas >= 1 ? 70 : 40)
  }
  score = Math.max(0, Math.min(100, Math.round(score)))
  const headline = crit
    ? `${crit} critical leak${crit > 1 ? 's' : ''} draining your spend — fix these first.`
    : high
      ? `Working, but ${high} costly issue${high > 1 ? 's' : ''} are capping your ROAS.`
      : F.some((x) => x.severity === 'medium')
        ? 'Fundamentals are OK — a few optimisations will lift returns.'
        : 'Healthy funnel. Focus on scaling what works.'
  return {
    score,
    headline,
    generatedAt: new Date().toISOString(),
    stats: { spend, leads, paid, consult, conv, revenue, roas, cplLead: cplLead ? Math.round(cplLead) : null, cplPaid: cplPaid ? Math.round(cplPaid) : null },
    findings: F,
  }
}

// GET /marketing-analysis — same filters as the dashboard; runs the rule engine.
adminRouter.get('/marketing-analysis', ah(async (req, res) => {
  if (req.role !== 'admin') return res.status(403).json({ error: 'admins only' })
  const funnel = String(req.query?.funnel || 'all').toLowerCase()
  const [dash, report] = await Promise.all([
    computeMarketingDashboard(req),
    computeAdsReport({ funnel, from: req.query?.from, to: req.query?.to }),
  ])
  // Scope the per-ad findings to the SAME campaign / ad filter the dashboard used,
  // so the analysis talks about the ads you're looking at — not the whole account.
  const adCodes = String(req.query?.adCode || '').split(',').map((s) => s.trim()).filter(Boolean)
  const campIds = String(req.query?.campaign || '').split(',').map((s) => s.trim()).filter(Boolean)
  let scopedReport = report
  if (report && Array.isArray(report.ads) && (adCodes.length || campIds.length)) {
    scopedReport = {
      ...report,
      ads: report.ads.filter((a) =>
        (adCodes.length ? adCodes.includes(String(a.code)) : true) &&
        (campIds.length ? campIds.includes(String(a.campaignId)) : true)),
    }
  }
  const result = analyzeMarketing(dash, scopedReport)
  // Back each finding with a live, sourced industry benchmark from the web.
  // No-op (and instant) when WEB_SEARCH_API_KEY isn't set — the rule-based
  // solutions still stand on their own.
  await enrichFindings(result.findings).catch(() => {})
  result.web = { enabled: webSearchEnabled(), provider: process.env.WEB_SEARCH_PROVIDER || 'serper' }
  res.json(result)
}))

// ---- One lead's full timeline ------------------------------------------------
// Every recorded event for a lead, merged from the three places they live and
// returned oldest-first: the lead row (registered / paid / assigned), each
// setter call in call_notes, and each concluded coach attempt in appt_history
// plus the current consult in hc_data. This is what makes the repeats visible —
// a lead can bounce coach -> setter -> coach any number of times, and every
// no-show and call back is its own row rather than being collapsed into a stage.
const TL_OUTCOME = {
  completed: '1:1 booked',
  follow_up: 'Call back scheduled',
  not_picked: 'Not picked',
  not_interested: 'Not interested',
  incomplete: 'Call incomplete',
  auto_paused: 'Auto-paused',
}
const _ist = (d) => (d
  ? new Date(d).toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short',
    hour: 'numeric', minute: '2-digit', hour12: true,
  })
  : '')

// ── Page Test journey helpers (lead timeline) ────────────────────────────────
// The page letter a Page Test link stamps on utm_content (…_PAGEB → 'B').
const pageMarkerOf = (utm) => (String(utm || '').match(/(?:^|_)PAGE([A-Z])(?:_|$)/i) || [])[1]?.toUpperCase() || null
// Page + ad pills for a registration that came through a Page Test link.
const arrivalTags = (utm) => {
  const page = pageMarkerOf(utm)
  const ad = (String(utm || '').match(/^AD\d+/i) || [])[0]
  return page ? [{ text: `Page ${page}`, tone: 'funnel' }, ...(ad ? [{ text: ad.toUpperCase(), tone: 'violet' }] : [])] : []
}
// steps: [{ at, page, paid }] from guide clicks + registrations, any order.
// → { pages: ['A','B'], paidOn: 'B'|null } — pages in time order with repeats of
// the same page in a row folded into one (a click on B and the form on B are one
// "B"), and the page of the first paid registration.
function journeyPages(steps) {
  const ordered = steps.filter((s) => s.page).sort((a, b) => new Date(a.at) - new Date(b.at))
  const pages = []
  for (const s of ordered) if (pages[pages.length - 1] !== s.page) pages.push(s.page)
  const paid = ordered.find((s) => s.paid)
  return { pages, paidOn: paid ? paid.page : null }
}
// One line for the journey card, e.g. "Saw A, then B · paid on B".
// pages: ['A','B',…] in the order shown (no repeats in a row); paidOn: letter or null.
function journeyLabel(pages, paidOn) {
  if (!pages?.length) return null
  // A long path keeps its first page and its last two, so it fits one line on a phone.
  const shown = pages.length > 4 ? [pages[0], '…', ...pages.slice(-2)] : pages
  const seen = shown.length === 1 ? `Saw only ${shown[0]}`
    : `Saw ${shown.slice(0, -1).join(', ')}, then ${shown[shown.length - 1]}`
  if (!paidOn) return `${seen} · not paid yet`
  // Paid, and the ads still sent them to another page afterwards: ad spend on a
  // customer who had already bought — worth seeing, so it is said.
  const last = pages[pages.length - 1]
  return paidOn === last ? `${seen} · paid on ${paidOn}` : `${seen} · paid on ${paidOn}, later shown ${last}`
}

adminRouter.get('/lead-timeline/:phone', ah(async (req, res) => {
  if (req.role !== 'admin') return res.status(403).json({ error: 'admins only' })
  const phone = String(req.params.phone || '').trim()
  if (!phone) return res.status(400).json({ error: 'phone required' })
  const out = await buildLeadTimeline(phone)
  if (!out) return res.status(404).json({ error: 'lead not found' })
  res.json(out)
}))

// The history card beside the lead form (Repeat Lead Agent, 2026-11-19): the same
// timeline for a SETTER, on their OWN leads only. The coach's payment amount and
// mode are left out for them; earlier setters' remarks stay (that is the context
// they need before calling).
adminRouter.get('/caller/lead-history/:phone', ah(async (req, res) => {
  if (req.role !== 'staff' && req.role !== 'admin') return res.status(403).json({ error: 'not allowed' })
  const phone = String(req.params.phone || '').trim()
  if (!phone) return res.status(400).json({ error: 'phone required' })
  if (req.role === 'staff') {
    const { rows: [o] } = await query(
      `SELECT 1 FROM leads WHERE phone = $1 AND assigned_user_id = ANY($2::int[])`, [phone, ownerIdsOf(req)])
    if (!o) return res.status(403).json({ error: 'not your lead' })
  }
  const out = await buildLeadTimeline(phone, { forSetter: req.role === 'staff' })
  if (!out) return res.status(404).json({ error: 'lead not found' })
  res.json(out)
}))

// One lead's whole history (both routes above). forSetter = the setter's card.
async function buildLeadTimeline(phone, { forSetter = false } = {}) {
  const { rows: [l] } = await query(
    `SELECT l.phone, l.name, l.registered_at, l.paid_at, l.assigned_at, l.appt_at,
            l.completed_at, l.converted, l.hc_status, l.hc_data, l.appt_history,
            l.paid, l.payment_status, l.rzp_order_id, l.funnel, l.landing_page_url,
            l.hc_assigned_at,
            su.name AS setter, hu.name AS coach
       FROM leads l
       LEFT JOIN users su ON su.id = l.assigned_user_id
       LEFT JOIN users hu ON hu.id = l.hc_user_id
      WHERE l.phone = $1`, [phone])
  if (!l) return null

  const { rows: notes } = await query(
    `SELECT n.created_at, n.outcome, n.remarks, n.follow_up_at, n.appt_dt,
            n.outcome_subtag, n.appt_status, u.name AS caller
       FROM call_notes n
       LEFT JOIN users u ON u.id = n.caller_id
      WHERE n.lead_phone = $1
      ORDER BY n.created_at ASC`, [phone])

  const ev = []
  const push = (at, kind, title, detail, extra) => {
    if (!at) return
    ev.push({ at: new Date(at).toISOString(), kind, title, detail: detail || null, ...(extra || {}) })
  }
  const ord = (n) => { const s = ['th', 'st', 'nd', 'rd'], v = n % 100; return `${n}${s[(v - 20) % 10] || s[v] || s[0]}` }

  // Funnel label (mirrors the frontend's funnelInfo) — shown as a tag on register.
  const lp = String(l.landing_page_url || ''); const fv = String(l.funnel || '')
  const funnelLabel = fv === 'pennovate' ? 'Pennovate'
    : fv === 'incoming' ? 'Incoming'
    : fv === 'mdc-camp' ? 'MDC Camp'
    : fv === 'retargeting' ? 'Retargeting'
    : fv === 'free' ? 'Free'
      : SPLWEB_RE.test(lp) ? 'SPL Webinar'
      : (/consult/i.test(lp) && /myhealthschool/i.test(lp)) ? '199 - TFS'
        : (/consult/i.test(lp) || SQUEEZE199_RE.test(lp)) ? '199 - MHS'
          // Organic = the organic SITE (host or /support path), never a campaign name.
          : (/organic|:6004/i.test(hostOfLp(lp)) || /^\/support(\/|$)/i.test(pathOfLp(lp))) ? '50 - Organic'
            : '50 - MHS'

  // 1) Lead registered — ONE point per VISIT (lead_arrivals window). Each visit's
  // payment/order tag is derived from the submissions that landed in THAT visit's
  // own window, so "Payment successful" shows on exactly the visit where the paid
  // checkout happened. It is NOT taken from the lead's overall `paid` flag — that
  // would repeat "Payment successful" on visit 1 whenever the lead ever paid, even
  // though the payment actually happened on a later visit (the bug this fixes).
  // A genuine double-payment (two paid submissions) still shows on both visits,
  // because each paid submission falls in exactly one window.
  const regTags = (paid, orderId, isFirst) => {
    const pay = paid ? { text: 'Payment successful', tone: 'green' }
      // submissions don't carry a "failed" state; it's an overall lead flag, so
      // show it on the first visit when the lead ultimately failed and never paid.
      : (isFirst && l.payment_status === 'failed' && !l.paid) ? { text: 'Payment failed', tone: 'red' }
        : orderId ? { text: 'Order created', tone: 'amber' } : null
    return [{ text: funnelLabel, tone: 'funnel' }, ...(pay ? [pay] : [])]
  }
  // EVERY registration form is a visit (the user's call, 2026-11-19: show all the
  // times they came — 100 times if so). A lead that was created more than an hour
  // before its first recorded form (imported, or older than the form log) also
  // shows that first registration on its own, so nothing is left out of the count.
  const { rows: [fa] } = await query(`SELECT min(arrived_at) AS first FROM lead_arrivals WHERE phone = $1`, [phone])
  const predates = Boolean(fa?.first && l.registered_at
    && new Date(fa.first).getTime() - new Date(l.registered_at).getTime() > 60 * 60 * 1000)
  const { rows: arrivals } = await query(
    `WITH arr AS (
       SELECT arrived_at, utm_content,
              LEAD(arrived_at) OVER (ORDER BY arrived_at, id) AS next_arrived_at,
              ROW_NUMBER() OVER (ORDER BY arrived_at, id) AS rn
         FROM lead_arrivals WHERE phone = $1 )
     SELECT a.rn, a.arrived_at, a.utm_content, BOOL_OR(s.paid) AS paid,
            (ARRAY_AGG(s.rzp_order_id ORDER BY s.created_at DESC) FILTER (WHERE s.rzp_order_id IS NOT NULL))[1] AS order_id
       FROM arr a
       LEFT JOIN submissions s ON s.phone = $1
         -- Visit 1's window reaches back to the start of time so submissions/
         -- payments made BEFORE the earliest recorded arrival (lead_arrivals began
         -- logging later than this lead's first checkout) still land on visit 1
         -- instead of being dropped — unless that earlier registration is shown
         -- as its own point (predates). Later visits stay bounded to their window.
         AND ((a.rn = 1 AND NOT $2::boolean) OR s.created_at >= a.arrived_at)
         AND (a.next_arrived_at IS NULL OR s.created_at < a.next_arrived_at)
      GROUP BY a.rn, a.arrived_at, a.utm_content ORDER BY a.rn`, [phone, predates])
  let regCount = 0
  if (predates) {
    const { rows: [early] } = await query(
      `SELECT BOOL_OR(paid) AS paid,
              (ARRAY_AGG(rzp_order_id ORDER BY created_at DESC) FILTER (WHERE rzp_order_id IS NOT NULL))[1] AS order_id
         FROM submissions WHERE phone = $1 AND created_at < $2`, [phone, fa.first])
    regCount = 1
    push(l.registered_at, 'registered', 'Lead registered', null, { tags: regTags(early?.paid, early?.order_id, true) })
  }
  if (arrivals.length) {
    // Each visit's tag comes STRICTLY from its own submission window — never the
    // lead's overall paid flag — so a payment can only ever show on the one visit
    // it actually landed in.
    for (const a of arrivals) {
      regCount += 1
      const isFirst = regCount === 1
      push(isFirst ? l.registered_at : a.arrived_at, 'registered', 'Lead registered', null,
        { ...(isFirst ? {} : { badge: `visit ${regCount} · re-registered` }),
          tags: [...regTags(a.paid, a.order_id, isFirst), ...arrivalTags(a.utm_content)] })
    }
  } else if (!predates) {
    // No arrivals recorded (lead predates the arrivals store) — a single point
    // from the lead row's overall status.
    push(l.registered_at, 'registered', 'Lead registered', null,
      { tags: regTags(l.paid, l.rzp_order_id, true) })
  }

  // 0) Page Test link clicks — every time this person was sent to a page by
  // guide.myhealthschool.in/go/…, INCLUDING the visits where they filled no form.
  // Joined through the visitor id the page sent back with each registration
  // (lead_arrivals.visitor_id → guide_clicks). Read-only; until the first guide
  // click the column/table don't exist and this is simply empty.
  let guideClicks = []
  try {
    const { rows: vids } = await query(
      `SELECT DISTINCT visitor_id FROM lead_arrivals WHERE phone = $1 AND visitor_id IS NOT NULL`, [phone])
    if (vids.length) {
      const { rows } = await query(
        `SELECT clicked_at, code, page, ad_number FROM guide_clicks
          WHERE visitor_id = ANY($1::text[]) ORDER BY clicked_at LIMIT 200`, [vids.map((v) => v.visitor_id)])
      guideClicks = rows
    }
  } catch { guideClicks = [] }
  for (const c of guideClicks) {
    push(c.clicked_at, 'guide_click', `Ad link opened page ${c.page}`, `Page test ${c.code}`,
      { tags: [{ text: `Page ${c.page}`, tone: 'funnel' }, ...(c.ad_number ? [{ text: c.ad_number, tone: 'violet' }] : [])] })
  }

  // The pages they were shown, in order: guide clicks and registrations together.
  const path = journeyPages([
    ...guideClicks.map((c) => ({ at: c.clicked_at, page: c.page, paid: false })),
    ...arrivals.map((a) => ({ at: a.arrived_at, page: pageMarkerOf(a.utm_content), paid: Boolean(a.paid) })),
  ])

  // No-show times → number setter attempts (1st, 2nd, …): a call is in attempt
  // (1 + how many no-shows happened before it).
  const hist = Array.isArray(l.appt_history) ? l.appt_history : []
  const noShowAts = hist.map((h) => new Date(h.saved_at || h.appt_at || 0).getTime()).filter(Boolean).sort((a, b) => a - b)
  const attemptAt = (t) => ord(1 + noShowAts.filter((x) => x < new Date(t).getTime()).length)

  // 3) Assigned to setter — the bare handoff, shown ONLY when there are no calls
  // yet; otherwise each call below is its own "Assigned to setter" node.
  if (!notes.length) {
    let who = l.setter
    if (!who) {
      const { rows: [la] } = await query(
        `SELECT u.name FROM lead_assignments a JOIN users u ON u.id = a.caller_id
          WHERE a.lead_phone = $1 AND a.caller_id IS NOT NULL ORDER BY a.created_at DESC, a.id DESC LIMIT 1`, [phone]).catch(() => ({ rows: [] }))
      who = la?.name || null
    }
    push(l.assigned_at, 'assigned', 'Assigned to setter', who, { badge: '1st', ...(who && !l.setter ? { tags: [{ text: 'Not touched', tone: 'grey' }] } : {}) })
  }

  // De-duplicate a setter re-saving the SAME action: consecutive notes (ASC by
  // created_at) from the same caller, with the same outcome and appointment target
  // (appt_dt for a booking, follow_up_at for a call-back), saved within 10 minutes,
  // are one booking/call saved — and sometimes re-edited — more than once.
  // Collapse to the LATEST save so the fullest remarks win (a re-save often just
  // adds detail); remarks are deliberately NOT part of the match.
  const DEDUP_MS = 10 * 60 * 1000
  const uniqNotes = []
  for (const n of notes) {
    const p = uniqNotes[uniqNotes.length - 1]
    const dup = p && p.outcome === n.outcome
      && String(p.caller || '') === String(n.caller || '')
      && String(p.appt_dt || '') === String(n.appt_dt || '')
      && String(p.follow_up_at || '') === String(n.follow_up_at || '')
      && Math.abs(new Date(n.created_at).getTime() - new Date(p.created_at).getTime()) <= DEDUP_MS
    if (dup) uniqNotes[uniqNotes.length - 1] = n // keep the latest (fullest) save
    else uniqNotes.push(n)
  }

  // 4) Setter calls — attempt badge, coloured call status (sub-heading) + remarks.
  const CALL_TONE = { completed: 'green', follow_up: 'amber', not_picked: 'red', not_interested: 'grey', incomplete: 'grey', auto_paused: 'grey' }
  for (const n of uniqNotes) {
    const bits = []
    if (n.outcome === 'follow_up' && n.follow_up_at) bits.push(`call back ${_ist(n.follow_up_at)}`)
    if (n.outcome === 'completed' && n.appt_dt) bits.push(`1:1 on ${_ist(n.appt_dt)}`)
    if (n.outcome_subtag) bits.push(String(n.outcome_subtag).replace(/_/g, ' '))
    if (n.remarks) bits.push(String(n.remarks).slice(0, 200))
    // A booking's later fate rides on its note (call_notes.appt_status): moved to
    // a new slot, cancelled, or corrected to Not Booked by a manager.
    const st = String(n.appt_status || '')
    const tag = st === 'rescheduled' ? { text: '1:1 moved', tone: 'amber' }
      : st === 'cancelled' && n.outcome === 'completed' ? { text: '1:1 booked · later cancelled', tone: 'red' }
        : st === 'removed' ? { text: '1:1 booked · corrected to Not Booked', tone: 'grey' }
          : { text: TL_OUTCOME[n.outcome] || n.outcome, tone: CALL_TONE[n.outcome] || 'violet' }
    push(n.created_at, `call_${n.outcome}`,
      `Assigned to setter${n.caller ? ` · ${n.caller}` : ''}`,
      bits.join(' · ') || null,
      { badge: attemptAt(n.created_at), tag })
  }

  // 4b) Reassignments (lead_assignments): hand-moves, Sales Board moves and
  // approved claims. Leads Logic's own share ('fresh') is the "Assigned to setter"
  // node above; the Repeat Lead Agent's own steps come from lead_repeats below.
  const { rows: moves } = await query(
    `SELECT a.created_at, a.kind, u.name AS setter FROM lead_assignments a
       LEFT JOIN users u ON u.id = a.caller_id
      WHERE a.lead_phone = $1 AND a.kind IN ('manual', 'moved') ORDER BY a.created_at, a.id`, [phone]).catch(() => ({ rows: [] }))
  for (const m of moves) {
    push(m.created_at, 'reassigned', `${m.kind === 'manual' ? 'Given by hand' : 'Moved'} to ${m.setter || 'a setter'}`, null,
      { tag: { text: 'Reassigned', tone: 'violet' } })
  }

  // 4c) Repeat Lead Agent — every time they came back, what it did, and who the
  // lead was handed to afterwards (never its dry-run rows).
  let repeats = []
  if (await repeatReady(query)) {
    ;({ rows: repeats } = await query(
      `SELECT r.created_at, r.visit_no, r.action, r.lead_state, r.reason, r.assigned_at,
              (r.assigned_to IS NOT NULL AND r.assigned_to = r.assigned_by) AS reclaimed,
              pu.name AS prev_name, tu.name AS to_name, bu.name AS by_name
         FROM lead_repeats r
         LEFT JOIN users pu ON pu.id = r.prev_setter_id
         LEFT JOIN users tu ON tu.id = r.assigned_to
         LEFT JOIN users bu ON bu.id = r.assigned_by
        WHERE r.phone = $1 AND NOT r.dry_run ORDER BY r.id`, [phone]))
  }
  const REPEAT_TAG = {
    kept: { text: 'Contact now', tone: 'red' }, cleared: { text: 'To Unassigned', tone: 'red' },
    unassigned: { text: 'Unassigned', tone: 'red' }, logged: { text: 'Logged only', tone: 'grey' },
    merged: { text: 'Counted', tone: 'grey' }, waiting: { text: 'Waiting', tone: 'amber' }, error: { text: 'Error', tone: 'grey' },
    coach: { text: 'Coach alerted', tone: 'amber' },
  }
  for (const r of repeats) {
    const visit = r.visit_no ? ` · visit ${r.visit_no}` : ''
    const title = r.action === 'kept' && r.lead_state === 'call_back' ? `Came back on follow up${visit} — kept by ${r.prev_name || 'the setter'}`
      : r.action === 'kept' ? `Came back${visit} — kept by ${r.prev_name || 'the setter'}`
        : r.action === 'coach' ? `Came back${visit} while with the health coach — coach alerted`
          : r.lead_state === 'not_touched' ? `Came back${visit} — ${r.prev_name || 'the setter'} never called it`
            : r.lead_state === 'not_converted' && r.action === 'cleared' ? `Came back${visit} after Not converted — cleared from ${r.prev_name || 'the setter'}`
      : r.action === 'cleared' ? `Came back${visit} — cleared from ${r.prev_name || 'the setter'}`
        : r.action === 'merged' ? `Came back again${visit}`
          : `Came back${visit}`
    // A lead its setter never called says so: "Not touched".
    const rtags = [REPEAT_TAG[r.action] || { text: r.action, tone: 'grey' }, ...(r.lead_state === 'not_touched' ? [{ text: 'Not touched', tone: 'grey' }] : [])]
    push(r.created_at, 'repeat', title, r.reason || null, { tags: rtags })
    if (r.assigned_at && r.to_name) {
      push(r.assigned_at, 'reassigned',
        r.reclaimed ? `Given back to ${r.to_name} — booked during the call` : `Repeat lead given to ${r.to_name}${r.by_name ? ` by ${r.by_name}` : ''}`,
        null, { tag: { text: r.reclaimed ? 'Booked' : 'Fresh lead', tone: r.reclaimed ? 'green' : 'red' } })
    }
  }

  // 5) Coach no-shows → reassigned to setter with the NEXT attempt badge, so the
  // bounce loop (setter → 1:1 → no-show → setter again) stays visible to the end.
  for (const h of hist) {
    const round = Number(h.round) || 1
    const bits = []
    if (h.appt_at) bits.push(`1:1 was ${_ist(h.appt_at)}`)
    if (h.hc_remarks) bits.push(String(h.hc_remarks).slice(0, 200))
    push(h.saved_at || h.appt_at, 'no_show',
      `No-show → reassigned to setter${h.coach_name ? ` · ${h.coach_name}` : ''}`,
      bits.join(' · ') || null,
      { badge: ord(round + 1), tag: { text: 'No show', tone: 'red' } })
  }

  // 5d) Assigned to health coach — the hand-off to a coach for the 1:1 consult.
  // The DB has no "coach assigned at" column, and neither the appointment slot
  // (appt_at) nor the booking note is reliable across leads (backdated slots, or
  // no completed booking note at all). So anchor it to just BEFORE the consult
  // when the lead has consulted — the coach is assigned right before they consult
  // — which always places it after the setter steps and above the consult. Only
  // when there is no consult yet do we fall back to the booking / appt slot.
  const hcData = l.hc_data && typeof l.hc_data === 'object' ? l.hc_data : null
  const hcDone = hcData && String(l.hc_status || '').toLowerCase() === 'done'
  const consultAt = hcDone ? (hcData.saved_at || l.completed_at) : null
  const bookingNote = [...uniqNotes].reverse().find((n) => n.outcome === 'completed' && n.appt_dt)
  // Prefer the REAL assignment time (stamped when hc_user_id is set, both on the
  // admin hand-off and the coach grab). Older leads assigned before that column
  // was populated have no value → fall back to just-before-the-consult, then the
  // booking / appt slot.
  const coachAssignedAt = l.hc_assigned_at
    || (consultAt
      ? new Date(new Date(consultAt).getTime() - 1000) // 1s before the consult
      : (bookingNote ? bookingNote.created_at : (l.appt_at || (hcData && hcData.access_date) || l.completed_at)))
  if (l.coach) {
    push(coachAssignedAt, 'hc_assigned', `Assigned to health coach · ${l.coach}`, null,
      { tag: { text: 'Health coach', tone: 'violet' } })
  }

  // 6) The consult currently on record — same as before, with a coloured status.
  const hc = hcData
  if (hc && String(l.hc_status || '').toLowerCase() === 'done') {
    const st = String(hc.status || '').toLowerCase()
    const bits = []
    if (hc.followup_date) bits.push(`follow-up ${hc.followup_date}`)
    if (hc.partial_followup) bits.push(`partial follow-up ${hc.partial_followup}`)
    // The setter's card leaves out what the customer paid and how (the user's call).
    if (hc.paid_amount && !forSetter) bits.push(`₹${hc.paid_amount}`)
    if (hc.payment_mode && !forSetter) bits.push(String(hc.payment_mode))
    if (hc.hc_remarks) bits.push(String(hc.hc_remarks).slice(0, 200))
    const noShow = hc.showup === false
    const cap = (s) => s.replace(/\b\w/g, (c) => c.toUpperCase())
    const pend = st === 'paid' && String(hc.conv_pending) === 'true'
    const title = noShow ? 'Consult — no-show' : `Consult — ${st ? cap(st) : 'done'}${pend ? ' (waiting for admin approval)' : ''}`
    const tone = noShow ? 'red' : pend ? 'amber' : st === 'paid' ? 'green' : st === 'follow up' ? 'amber' : 'violet'
    push(hc.saved_at || l.completed_at, `hc_${st || 'done'}`,
      `${title}${l.coach ? ` · ${l.coach}` : ''}`, bits.join(' · ') || null,
      { tag: { text: noShow ? 'No show' : pend ? 'Waiting approval' : (st ? cap(st) : 'Done'), tone } })
    // The admin's approval of a coach's conversion (Sales → Requests → Converted Leads).
    if (st === 'paid' && hc.conv_approved_at) {
      push(hc.conv_approved_at, 'conv_approved', `Conversion approved${hc.conv_approved_by ? ` · ${hc.conv_approved_by}` : ''}`, null,
        { tag: { text: 'Converted', tone: 'green' } })
    }
  } else if (l.appt_at) {
    // Booked and still waiting on the coach.
    push(l.appt_at, 'appt_pending', `1:1 scheduled${l.coach ? ` · ${l.coach}` : ''}`, 'Awaiting the consult', { tag: { text: 'Scheduled', tone: 'amber' } })
  }

  // After the sale (the user's call, 2026-12-03): the timeline goes on AFTER "Consult — Paid", in
  // this order, whatever the dates say (a payment can be dated before the coach saved the consult):
  //   1 Accounts — every SMS CRM payment, who verified it, any refund, the Accounts team's check
  //   2 SMS CRM coach — the health coach SMS CRM gave them
  //   3 L1 course progress — % done in each L1 course (Detox), latest SMS CRM upload
  //   4 L2 — moved to L2 or not (L2 payment / onboarding / stage), with the L2 courses' %
  //   5 SMS CRM — now: batch, course, access, stage, coach, freeze / refund
  // Read only, matched by the phone's last 10 digits like the Accounts / Operations pages; nothing
  // shows for a lead SMS CRM doesn't have. Not on a setter's copy (it carries money).
  const post = []
  const postPush = (rank, at, kind, title, detail, extra) => {
    if (!at) return
    post.push({ rank, at: new Date(at).toISOString(), kind, title, detail: detail || null, ...(extra || {}) })
  }
  if (!forSetter) {
    const tail = String(l.phone || '').replace(/\D/g, '').slice(-10)
    const { rows: [has] } = await query(`SELECT to_regclass('public.sms_payments') IS NOT NULL AS pay,
      to_regclass('public.sms_students') IS NOT NULL AS stu, to_regclass('public.tm_account_checks') IS NOT NULL AS chk,
      to_regclass('public.sms_cc_history') IS NOT NULL AS cc`)
    const [pays, stu, chk, cc] = await Promise.all([
      has?.pay ? query(`SELECT kind, instalment_no, amount::float AS amount, mode, status, utr, payment_date, verified_by, verified_at, refund_status
          FROM sms_payments WHERE phone_tail = $1 ORDER BY payment_date NULLS LAST, instalment_no NULLS LAST`, [tail]).then((r) => r.rows).catch(() => []) : [],
      has?.stu ? query(`SELECT batch_name, batch_number, course, access_status, hc_stage, hc_name, hc_tl_name, track, hc_assigned_at,
          frozen, freeze_date, freeze_reason, refund_reason, synced_at, sms_detail FROM sms_students WHERE phone_tail = $1`, [tail]).then((r) => r.rows[0] || null).catch(() => null) : null,
      has?.chk ? query(`SELECT state, note, checked_by, checked_at FROM tm_account_checks WHERE phone_tail = $1`, [tail]).then((r) => r.rows[0] || null).catch(() => null) : null,
      // each course's latest upload
      has?.cc ? query(`SELECT DISTINCT ON (course) course, pct::float AS pct, snap_date FROM sms_cc_history
          WHERE phone_tail = $1 AND course <> 'Course' ORDER BY course, snap_date DESC`, [tail]).then((r) => r.rows).catch(() => []) : [],
    ])
    const inr = (n) => `₹${Math.round(Number(n) || 0).toLocaleString('en-IN')}`
    // 1 · Accounts
    for (const p of pays) {
      const verified = String(p.status || '').toLowerCase() === 'verified'
      const what = `${p.instalment_no ? `Payment #${p.instalment_no}` : 'Payment'} · ${inr(p.amount)}${p.kind ? ` · ${p.kind}` : ''}`
      postPush(1, p.payment_date || p.verified_at, 'acc_payment', `Accounts · ${what}`,
        [p.mode, p.utr ? `UTR ${p.utr}` : null].filter(Boolean).join(' · ') || null,
        { tag: { text: p.status || 'Recorded', tone: verified ? 'green' : 'amber' } })
      if (verified && p.verified_at) {
        postPush(1, p.verified_at, 'acc_verified', `Payment verified${p.verified_by ? ` · ${p.verified_by}` : ''}`, what, { tag: { text: 'Verified', tone: 'green' } })
      }
      if (p.refund_status) {
        postPush(1, p.verified_at || p.payment_date, 'acc_refund', `Refund · ${p.refund_status}`, what, { tag: { text: 'Refund', tone: 'red' } })
      }
    }
    if (chk?.checked_at && chk.state) {
      const ok = chk.state === 'verified'
      postPush(1, chk.checked_at, 'acc_check', `Accounts ${ok ? 'checked — all good' : 'flagged an issue'}${chk.checked_by ? ` · ${chk.checked_by}` : ''}`,
        chk.note || null, { tag: { text: ok ? 'Accounts OK' : 'Issue', tone: ok ? 'green' : 'red' } })
    }
    if (stu) {
      const det = stu.sms_detail && typeof stu.sms_detail === 'object' ? stu.sms_detail : {}
      // 2 · SMS CRM coach
      if (stu.hc_name) {
        postPush(2, stu.hc_assigned_at || stu.synced_at, 'sms_hc', `Health coach in SMS CRM · ${stu.hc_name}`,
          [stu.hc_tl_name && `Team lead ${stu.hc_tl_name}`, stu.hc_stage && `Stage ${stu.hc_stage}`].filter(Boolean).join(' · ') || null,
          { tag: { text: 'SMS CRM', tone: 'violet' } })
      }
      // 3 · L1 course progress (the Detox courses) · 4 · L2 (the Mastery courses)
      const isL1 = (c) => /detox/i.test(c)
      const pctTxt = (r) => `${r.course.replace(/^\d+_/, '').replace(/\s*\(silver\)\s*/i, '')} ${Math.round(r.pct)}%`
      const l1 = cc.filter((r) => isL1(r.course))
      const l2c = cc.filter((r) => !isL1(r.course) && /mastery/i.test(r.course))
      const latest = (rows) => rows.reduce((m, r) => (!m || r.snap_date > m ? r.snap_date : m), null)
      if (l1.length) {
        const avg = Math.round(l1.reduce((t, r) => t + (Number(r.pct) || 0), 0) / l1.length)
        postPush(3, latest(l1), 'sms_l1', `L1 course progress · ${avg}% done`, l1.map(pctTxt).join(' · '),
          { tag: { text: avg >= 100 ? 'L1 complete' : `${avg}%`, tone: avg >= 100 ? 'green' : avg > 0 ? 'amber' : 'red' } })
      }
      const l2Pays = pays.filter((p) => String(p.kind || '').toUpperCase() === 'L2')
      const ob = det.l2_onboarding && typeof det.l2_onboarding === 'object' ? det.l2_onboarding : null
      const movedL2 = l2Pays.length > 0 || Boolean(ob?.status) || Boolean(det.l2_stage)
      const pkgL2 = /l2/i.test(String(stu.course || ''))
      const l2Bits = [
        l2Pays.length ? `L2 paid ${l2Pays.map((p) => inr(p.amount)).join(' + ')}` : null,
        ob?.status && `L2 onboarding ${ob.status}`, ob?.l2_batch && `L2 batch ${ob.l2_batch}`, det.l2_stage && `L2 stage ${det.l2_stage}`,
        l2c.length ? `L2 courses: ${l2c.map(pctTxt).join(' · ')}` : null,
      ].filter(Boolean)
      const l2At = l2Pays.map((p) => p.payment_date).filter(Boolean).sort().pop() || latest(l2c) || stu.synced_at
      postPush(4, l2At, 'sms_l2', movedL2 ? 'Moved to L2' : pkgL2 ? 'L2 is in their package (L1 + L2)' : 'Not moved to L2 yet',
        l2Bits.join(' · ') || null,
        { tag: movedL2 ? { text: 'L2', tone: 'green' } : pkgL2 ? { text: 'L1 + L2', tone: 'violet' } : { text: 'L1 only', tone: 'amber' } })
      // 5 · SMS CRM — now
      const batch = stu.batch_name || (stu.batch_number ? String(stu.batch_number) : '')
      const bits = [batch && `Batch ${batch.replace(/^Batch\s*/i, '')}`, stu.course, stu.track, stu.access_status && `Access ${stu.access_status}`,
        det.onboarding_status && `Onboarding ${det.onboarding_status}`, stu.hc_name && `Coach ${stu.hc_name}`,
        stu.frozen ? `Frozen${stu.freeze_date ? ` ${stu.freeze_date}` : ''}${stu.freeze_reason ? ` — ${stu.freeze_reason}` : ''}` : null,
        stu.refund_reason ? `Refund — ${stu.refund_reason}` : null].filter(Boolean)
      const tag = stu.refund_reason ? { text: 'Refund', tone: 'red' } : stu.frozen ? { text: 'Frozen', tone: 'amber' }
        : { text: stu.access_status || 'In SMS CRM', tone: 'green' }
      postPush(5, stu.synced_at || new Date(), 'sms_state', 'SMS CRM — now', bits.join(' · ') || null, { tag })
    }
  }

  // Order by save time, but when records were saved in the SAME minute — a
  // backfilled lead whose whole history is typed in one burst — fall back to
  // funnel-stage order (registered → setter → no-show → consult) instead of the
  // accidental typing order, so a consult can't sit above the setter step that
  // preceded it. Sub-minute only, so a genuine setter↔coach bounce (minutes or
  // hours apart) keeps its real chronology.
  // Within the SAME minute (backdated bursts), fall back to funnel-stage order so
  // the lead flow reads correctly: registered → setter calls → HEALTH COACH
  // hand-off → consult, with a no-show bounce landing after that round's consult.
  const stageRank = (e) => {
    const k = String(e.kind || '')
    if (k === 'guide_click') return -1        // the ad link comes before the form it led to
    if (k === 'registered') return 0
    if (k === 'repeat') return 0.5            // the agent's decision on that registration
    if (k === 'assigned' || k === 'reassigned') return 1
    if (k.startsWith('call_')) return 2       // setter calls (all attempts)
    if (k === 'hc_assigned') return 3         // coach hand-off — after setter, before consult
    if (k === 'no_show') return 4             // bounce → reassigned to setter (next round)
    return 5 // hc_* consult / appt_pending
  }
  const minuteOf = (e) => Math.floor(new Date(e.at).getTime() / 60000)
  ev.sort((a, b) => (minuteOf(a) - minuteOf(b)) || (stageRank(a) - stageRank(b))
    || (a.at < b.at ? -1 : a.at > b.at ? 1 : 0))
  // The after-sale block goes AFTER everything above, group by group (1 Accounts … 5 SMS CRM now),
  // oldest first inside a group (the user's call, 2026-12-03).
  post.sort((a, b) => (a.rank - b.rank) || (a.at < b.at ? -1 : a.at > b.at ? 1 : 0))
  for (const { rank, ...e } of post) ev.push(e)

  // Counters the card shows as a summary line.
  const summary = {
    noShows: hist.length,
    setterFollowUps: uniqNotes.filter((n) => n.outcome === 'follow_up').length,
    setterCalls: uniqNotes.length,
    coachFollowUp: hc && String(hc.status || '').toLowerCase() === 'follow up',
    converted: (String(hc?.status || '').toLowerCase() === 'paid' && String(hc?.conv_pending) !== 'true') || l.converted === true,
    // How many times they registered — EVERY form (plus a registration made before
    // the first recorded form), never folded together (the user's call,
    // 2026-11-19). At least 1: an old/imported lead with no arrivals tracked still
    // came at least once (the synthetic registration above). Lets the timeline's
    // "Came N times" header work even where the opening row had no visit_count.
    visits: Math.max(1, regCount),
    registrations: Math.max(1, regCount),
    latestRegistration: regCount > 1 && arrivals.length ? arrivals[arrivals.length - 1].arrived_at : l.registered_at,
    // Setters who had it before the current one: callers, hand-moves and the
    // setter a repeat cleared it from, oldest first.
    currentSetter: l.setter || null,
    previousSetters: [...new Set([
      ...notes.map((n) => n.caller), ...moves.map((m) => m.setter), ...repeats.map((r) => r.prev_name),
    ].filter((n) => n && n !== l.setter))],
    repeats: repeats.filter((r) => r.action !== 'merged').length,
    // Page Test journey: the pages shown, in order, and the one the payment came on.
    path: path.pages.length ? { ...path, label: journeyLabel(path.pages, path.paidOn) } : null,
  }
  return { phone: l.phone, name: l.name, summary, events: ev }
}

// ---- Running campaigns: which Meta campaigns belong to each funnel ----
// Saved from Settings; the marketing dashboard scopes Spent/CPL to the selected
// funnel's campaigns. Shape: { "199": [ids], "50": [ids], "50-organic": [ids], free: [ids] }
adminRouter.get('/running-campaigns', ah(async (req, res) => {
  if (req.role !== 'admin') return res.status(403).json({ error: 'admins only' })
  let map = {}
  try { map = JSON.parse((await getSettingRaw('meta_running_campaigns')) || '{}') } catch { map = {} }
  res.json({ campaigns: map })
}))
adminRouter.post('/running-campaigns', ah(async (req, res) => {
  if (req.role !== 'admin') return res.status(403).json({ error: 'admins only' })
  const map = req.body?.campaigns
  if (!map || typeof map !== 'object') return res.status(400).json({ error: 'campaigns object required' })
  const clean = {}
  for (const [k, v] of Object.entries(map)) {
    clean[String(k).slice(0, 24)] = (Array.isArray(v) ? v : []).map((x) => String(x).replace(/\D/g, '')).filter(Boolean).slice(0, 50)
  }
  await setSettingRaw('meta_running_campaigns', JSON.stringify(clean))
  // The Best-running-ads leaderboard is scoped by this mapping and cached 5 min —
  // drop it so a campaign change shows on the leaderboard immediately.
  _bestAdsCache.clear()
  res.json({ ok: true, campaigns: clean })
}))

// ---- Custom funnels: admin-added filter/report labels (Settings page) ----
// These are just extra entries for the "All funnels" dropdown and the
// Comparing table — they don't create a real landing page or payment flow.
// A lead only shows up under one once something elsewhere actually tags it
// with that funnel value.
// Since 2026-11-27 ("Add funnel" on Settings → Funnel Forms) a custom funnel is also
// an UPLOAD-ONLY funnel: Leads Upload / Add lead file leads under it as funnel =
// <value> (no landing page), and tierSql filters it by that value
// (lib/custom-funnels.js keeps the in-memory list tierSql reads).
const BUILTIN_FUNNEL_VALUES = new Set(['all', 'paid', 'free', '199', '199-mnj', 'spl-webinar', '50', '50-organic', 'pennovate', 'incoming', 'mdc-camp', 'retargeting'])
function slugifyFunnelValue(s) {
  return String(s || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24)
}
async function getCustomFunnels() {
  let list = []
  try { list = JSON.parse((await getSettingRaw('custom_funnels')) || '[]') } catch { list = [] }
  if (!Array.isArray(list)) list = []
  setCustomFunnels(list)   // keep tierSql's copy current
  return list
}
// Load once at start-up so filters know the custom funnels before anyone opens Settings.
getCustomFunnels().catch(() => {})
// Readable by ANY signed-in user, not just admins: these are display labels the
// shared FunnelsContext fetches on mount for every shell, so an admins-only gate
// made the setter and coach consoles log a 403 on every load and silently fall
// back to the built-in labels (missing any admin-added funnel). Writes below
// remain admin-only.
adminRouter.get('/funnels', ah(async (req, res) => {
  res.json({ funnels: await getCustomFunnels() })
}))
adminRouter.post('/funnels', ah(async (req, res) => {
  if (req.role !== 'admin') return res.status(403).json({ error: 'admins only' })
  const label = String(req.body?.label || '').trim().slice(0, 40)
  if (!label) return res.status(400).json({ error: 'label required' })
  const value = slugifyFunnelValue(req.body?.value || label)
  if (!value) return res.status(400).json({ error: 'label must contain letters or numbers' })
  if (BUILTIN_FUNNEL_VALUES.has(value)) return res.status(400).json({ error: `"${value}" is a built-in funnel already` })
  const list = await getCustomFunnels()
  if (list.some((f) => f.value === value)) return res.status(400).json({ error: `"${value}" already exists` })
  const taken = [...Object.values(UPLOAD_FUNNELS).map((f) => f.label), ...list.map((f) => f.label)]
  if (taken.some((l) => l.toLowerCase() === label.toLowerCase())) return res.status(400).json({ error: `A funnel named "${label}" already exists` })
  const by = req.userId ? (await query(`SELECT name FROM users WHERE id = $1`, [req.userId])).rows[0]?.name || null : 'Admin'
  list.push({ value, label, at: new Date().toISOString(), by })
  await setSettingRaw('custom_funnels', JSON.stringify(list))
  setCustomFunnels(list)
  auditSystem('Funnel Added', 'Settings', `Settings → Funnel Forms: added "${label}" (${value}) — upload-only`, 'settings')
  res.json({ ok: true, funnels: list })
}))
adminRouter.delete('/funnels/:value', ah(async (req, res) => {
  if (req.role !== 'admin') return res.status(403).json({ error: 'admins only' })
  const value = String(req.params.value)
  const all = await getCustomFunnels()
  const gone = all.find((f) => f.value === value)
  if (!gone) return res.status(404).json({ error: 'No such funnel' })
  // A funnel that holds leads can't be removed — they would lose their funnel.
  // Move them first (by code), then remove it.
  const { rows: [c] } = await query(`SELECT count(*)::int AS n FROM leads WHERE funnel = $1`, [value])
  if (c.n > 0) return res.status(409).json({ error: `"${gone.label}" has ${c.n} lead${c.n === 1 ? '' : 's'} — it can't be removed while it holds leads.` })
  const list = all.filter((f) => f.value !== value)
  await setSettingRaw('custom_funnels', JSON.stringify(list))
  setCustomFunnels(list)
  auditSystem('Funnel Removed', 'Settings', `Settings → Funnel Forms: removed "${gone.label}" (${value})`, 'settings')
  res.json({ ok: true, funnels: list })
}))

// ---- Ads registry — creatives logged against the Meta hierarchy ----
// { id, adId, adName, adsetId, adsetName, campaignId, campaignName, page,
//   scriptHook, scriptBody, scriptFooter }. Shared settings store, like funnels.
async function getAdsRegistry() {
  try {
    const list = JSON.parse((await getSettingRaw('ads_registry')) || '[]')
    return Array.isArray(list) ? list : []
  } catch { return [] }
}
adminRouter.get('/ads', ah(async (req, res) => {
  if (req.role !== 'admin') return res.status(403).json({ error: 'admins only' })
  res.json({ ads: await getAdsRegistry() })
}))
adminRouter.post('/ads', ah(async (req, res) => {
  if (req.role !== 'admin') return res.status(403).json({ error: 'admins only' })
  const b = req.body || {}
  const s = (v, n = 200) => String(v == null ? '' : v).trim().slice(0, n)
  const rec = {
    id: s(b.id) || `ad_${Date.now()}`,
    adId: s(b.adId, 64), adName: s(b.adName),
    adsetId: s(b.adsetId, 64), adsetName: s(b.adsetName),
    campaignId: s(b.campaignId, 64), campaignName: s(b.campaignName),
    page: s(b.page, 64), pageName: s(b.pageName),
    // Creative taxonomy — free-form values picked from the admin-managed lists
    // in `ad_taxonomy`. Stored as plain strings so an option renamed later
    // doesn't rewrite history.
    concept: s(b.concept, 64), angle: s(b.angle, 64),
    format: s(b.format, 64), avatar: s(b.avatar, 64),
    tags: Array.isArray(b.tags)
      ? [...new Set(b.tags.map((t) => s(t, 40)).filter(Boolean))].slice(0, 20)
      : [],
    scriptHook: s(b.scriptHook, 4000),
    scriptBody: s(b.scriptBody, 8000),
    scriptFooter: s(b.scriptFooter, 4000),
    saved_at: new Date().toISOString(),
  }
  if (!rec.adId && !rec.adName && !rec.scriptBody && !rec.scriptHook)
    return res.status(400).json({ error: 'pick an ad or write a script before saving' })
  const list = (await getAdsRegistry()).filter((a) => a.id !== rec.id)
  list.unshift(rec)
  await setSettingRaw('ads_registry', JSON.stringify(list.slice(0, 500)))
  res.json({ ok: true, ads: list })
}))
adminRouter.delete('/ads/:id', ah(async (req, res) => {
  if (req.role !== 'admin') return res.status(403).json({ error: 'admins only' })
  const list = (await getAdsRegistry()).filter((a) => a.id !== String(req.params.id))
  await setSettingRaw('ads_registry', JSON.stringify(list))
  res.json({ ok: true, ads: list })
}))

// ---- Leave requests — a coach files one; admin approves in Notifications ----
// { id, coachId, coachName, from, to, duration('2hrs'|'half'|'full'), part('1st'|'2nd' — which half,
//   for 2 hrs / half day only; older records have none = 1st), fromTime/toTime ("HH:MM",
//   2 hrs permission only, since 2026-11-16), status, createdAt, decidedAt }
// Stored in the shared settings JSON store (low volume), like the ads registry.
const LEAVE_DUR = ['2hrs', 'half', 'full']
// A leave (duration + which half) → the attendance mark it stamps on each day.
// '2hrs' has always meant the 1st half; '2hrs2' is the 2nd half (2026-11-16).
const leaveMark = (r) => (r.duration === 'full' ? 'full'
  : r.duration === 'half' ? (r.part === '2nd' ? '2nd' : '1st')
    : r.duration === '2hrs' ? (r.part === '2nd' ? '2hrs2' : '2hrs') : 'full')
async function getLeaveReqs() {
  try { const l = JSON.parse((await getSettingRaw('leave_requests')) || '[]'); return Array.isArray(l) ? l : [] }
  catch { return [] }
}
const setLeaveReqs = (list) => setSettingRaw('leave_requests', JSON.stringify(list.slice(0, 1000)))

// Coach files a leave request (staff only).
adminRouter.post('/hc/leave', ah(async (req, res) => {
  if (req.role !== 'staff') return res.status(403).json({ error: 'coaches only' })
  const b = req.body || {}
  const from = String(b.from || '').slice(0, 10)
  const to = String(b.to || from).slice(0, 10) || from
  const duration = LEAVE_DUR.includes(b.duration) ? b.duration : 'full'
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from)) return res.status(400).json({ error: 'pick a from date' })
  // Optional free text. Capped so one request can't crowd out the rest of the
  // list — the whole store is a single settings row trimmed to 1000 records.
  const reason = String(b.reason || '').trim().slice(0, 500)
  // A 2 hrs permission carries its From / To times ("HH:MM", 24 h; the user's
  // call, 2026-11-16): To after From, 2 hours at most. Its half (for the
  // calendar colour + sheet mark) follows the From time: before 1 pm = 1st half.
  // A half day says its half; old clients may send only `part`.
  let times = {}
  let part = b.part === '2nd' ? '2nd' : '1st'
  if (duration === '2hrs' && (b.fromTime || b.toTime)) {
    const tm = (t) => { const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(t || '')); return m ? Number(m[1]) * 60 + Number(m[2]) : null }
    const a = tm(b.fromTime), z = tm(b.toTime)
    if (a == null || z == null) return res.status(400).json({ error: 'pick the from and to time' })
    if (z <= a) return res.status(400).json({ error: 'the to time must be after the from time' })
    if (z - a > 120) return res.status(400).json({ error: 'a permission can be 2 hours at most' })
    times = { fromTime: b.fromTime, toTime: b.toTime }
    part = a < 13 * 60 ? '1st' : '2nd'
  }
  const { rows } = await query(`SELECT name, role FROM users WHERE id = $1`, [req.userId])
  // `coachId`/`coachName` predate setters filing leave; they're just the user's
  // id and name, so the field names stay for the records already stored.
  const rec = {
    id: 'lv_' + Date.now(), coachId: req.userId, coachName: rows[0]?.name || 'Coach',
    userRole: rows[0]?.role || '',
    from, to, duration, ...(duration === 'full' ? {} : { part }), ...times,
    reason, status: 'pending', createdAt: new Date().toISOString(),
  }
  const list = await getLeaveReqs(); list.unshift(rec); await setLeaveReqs(list)
  res.json({ ok: true, request: rec })
}))

// Coach reads their OWN requests (so the attendance sheet can mark approved days).
adminRouter.get('/hc/leave', ah(async (req, res) => {
  if (req.role !== 'staff') return res.status(403).json({ error: 'coaches only' })
  const mine = new Set(ownerIdsOf(req).map(Number))
  res.json({ requests: (await getLeaveReqs()).filter((r) => mine.has(Number(r.coachId))) })
}))

// Admin: every leave request (drives the Notifications page + pending badge).
adminRouter.get('/leave-requests', ah(async (req, res) => {
  if (req.role !== 'admin') return res.status(403).json({ error: 'admins only' })
  res.json({ requests: await getLeaveReqs() })
}))

// Admin: approve, reject or REVERT one. Revert (the user's call, 2026-11-17)
// undoes a decision: an approved leave comes off the attendance sheet, and the
// request reads 'reverted' — it no longer counts anywhere, so the person can ask
// for the same date again.
adminRouter.post('/leave-requests/:id/decide', ah(async (req, res) => {
  if (req.role !== 'admin') return res.status(403).json({ error: 'admins only' })
  const d = req.body?.decision
  const decision = d === 'approved' ? 'approved' : d === 'revert' ? 'reverted' : 'rejected'
  const list = await getLeaveReqs()
  const r = list.find((x) => x.id === String(req.params.id))
  if (!r) return res.status(404).json({ error: 'not found' })
  if (decision === 'reverted') {
    const wasApproved = r.status === 'approved'
    r.status = 'reverted'; r.revertedAt = new Date().toISOString()
    await setLeaveReqs(list)
    if (wasApproved) await clearLeaveMarks(r).catch(() => {})
    return res.json({ ok: true, request: r })
  }
  r.status = decision; r.decidedAt = new Date().toISOString()
  await setLeaveReqs(list)
  // Stamp the attendance sheet server-side on approval, so the admin board
  // reflects the leave no matter which UI approved it (the old flow relied on
  // one frontend modal writing the mark, so approvals elsewhere never showed).
  if (decision === 'approved') await writeLeaveMarks(r).catch(() => {})
  res.json({ ok: true, request: r })
}))

// Take a reverted leave back off the sheet: each of its days loses the mark the
// approval wrote — only if it still holds that same mark (a hand edit stays).
async function clearLeaveMarks(rec) {
  const pad = (n) => String(n).padStart(2, '0')
  const val = leaveMark(rec)
  const start = new Date(`${rec.from}T00:00:00`)
  const end = new Date(`${rec.to || rec.from}T00:00:00`)
  if (Number.isNaN(start.getTime())) return
  const byMonth = new Map()
  let guard = 0
  for (const d = new Date(start); d <= end && guard++ < 400; d.setDate(d.getDate() + 1)) {
    const ym = `${d.getFullYear()}-${pad(d.getMonth() + 1)}`
    if (!byMonth.has(ym)) byMonth.set(ym, [])
    byMonth.get(ym).push(d.getDate())
  }
  for (const [ym, days] of byMonth) {
    let marks = {}
    try { const j = JSON.parse((await getSettingRaw(attKey(ym))) || '{}'); if (j && typeof j === 'object' && !Array.isArray(j)) marks = j } catch { continue }
    let changed = false
    for (const day of days) { const k = `${rec.coachId}:${day}`; if (marks[k] === val) { delete marks[k]; changed = true } }
    if (changed) await setSettingRaw(attKey(ym), JSON.stringify(marks))
  }
}

// Merge a leave's days into the per-month attendance store: for each affected
// day set "<coachId>:<day>" → the duration's mark. Reads each month fresh so it
// never clobbers marks it didn't load.
async function writeLeaveMarks(rec) {
  const pad = (n) => String(n).padStart(2, '0')
  const val = leaveMark(rec)
  const start = new Date(`${rec.from}T00:00:00`)
  const end = new Date(`${rec.to || rec.from}T00:00:00`)
  if (Number.isNaN(start.getTime())) return
  const byMonth = new Map()
  let guard = 0
  for (const d = new Date(start); d <= end && guard++ < 400; d.setDate(d.getDate() + 1)) {
    const ym = `${d.getFullYear()}-${pad(d.getMonth() + 1)}`
    if (!byMonth.has(ym)) byMonth.set(ym, [])
    byMonth.get(ym).push(d.getDate())
  }
  for (const [ym, days] of byMonth) {
    let marks = {}
    try { const j = JSON.parse((await getSettingRaw(attKey(ym))) || '{}'); if (j && typeof j === 'object' && !Array.isArray(j)) marks = j } catch { /* start fresh */ }
    for (const day of days) marks[`${rec.coachId}:${day}`] = val
    await setSettingRaw(attKey(ym), JSON.stringify(marks))
  }
}

// ---- Attendance matrix — the admin's coaches × days sheet ----
// One settings row per month ("attendance_2026-08") holding a flat map of
// "<coachId>:<dayOfMonth>" -> hours value. Low volume (a few hundred keys a
// month), so the shared settings store is the right home, same as the leave
// requests above.
const ATT_MARK_VALUES = ['2hrs', '2hrs2', '1st', '2nd', 'full'] // 2hrs = 1st half, 2hrs2 = 2nd half
const attKey = (ym) => `attendance_${ym}`
const isYearMonth = (s) => /^\d{4}-(0[1-9]|1[0-2])$/.test(s)

// Read one month's marks.
adminRouter.get('/attendance', ah(async (req, res) => {
  if (req.role !== 'admin') return res.status(403).json({ error: 'admins only' })
  const ym = String(req.query.month || '')
  if (!isYearMonth(ym)) return res.status(400).json({ error: 'month must be YYYY-MM' })
  let marks = {}
  try {
    const p = JSON.parse((await getSettingRaw(attKey(ym))) || '{}')
    if (p && typeof p === 'object' && !Array.isArray(p)) marks = p
  } catch { /* corrupt row — serve an empty month rather than 500 */ }
  res.json({ month: ym, marks })
}))

// Replace one month's marks. The client always sends the WHOLE month it is
// editing, so a cell cleared back to "None" disappears here by omission.
adminRouter.post('/attendance', ah(async (req, res) => {
  if (req.role !== 'admin') return res.status(403).json({ error: 'admins only' })
  const ym = String(req.body?.month || '')
  if (!isYearMonth(ym)) return res.status(400).json({ error: 'month must be YYYY-MM' })
  const src = req.body?.marks
  if (!src || typeof src !== 'object' || Array.isArray(src)) {
    return res.status(400).json({ error: 'marks must be an object' })
  }
  // Keep only well-formed "<coachId>:<day>" keys carrying a known value. "none"
  // is dropped on the floor — an unmarked day is the absence of a key.
  const marks = {}
  for (const [k, v] of Object.entries(src)) {
    if (!/^\d+:([1-9]|[12]\d|3[01])$/.test(k)) continue
    if (!ATT_MARK_VALUES.includes(v)) continue
    marks[k] = v
  }
  await setSettingRaw(attKey(ym), JSON.stringify(marks))
  res.json({ ok: true, month: ym, marks })
}))

// ---- Holidays — the admin's list of office holidays (the user's call,
// 2026-11-16). One settings row "holidays" = { "YYYY-MM-DD": "name" }; every
// staff calendar paints these days violet. Everyone reads; admins save the WHOLE
// list (a removed date disappears by omission, same as the attendance sheet).
// ---- Settings → Forms (the user's call, 2026-11-23) ----
// The setter lead form and the coach 1:1 form can take EXTRA options on their
// free-text lists and admin-added fields. One settings row (lead_forms) holds:
//   { setter: { options: { sugar_level: [...] … }, fields: [...] }, coach: { … } }
// Built-in options never live here — only the additions. Lists the counts depend
// on (call status, 1:1 status, level, payment mode) can't take additions.
const LEAD_FORMS_KEY = 'lead_forms'
const FORM_OPTION_KEYS = {
  setter: ['sugar_level', 'age', 'gender', 'professional', 'location', 'decline_reason', 'dnp_reason'],
  coach: ['emi_mode'],
}
const FIELD_TYPES = ['text', 'textarea', 'number', 'dropdown', 'pills', 'yesno', 'date']
const cleanStr = (v, n) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, n)
const cleanList = (a, max = 60) => [...new Set((Array.isArray(a) ? a : []).map((x) => cleanStr(x, 60)).filter(Boolean))].slice(0, max)
function cleanLeadForms(src) {
  const out = {}
  for (const form of ['setter', 'coach']) {
    const f = src && typeof src[form] === 'object' && src[form] ? src[form] : {}
    const options = {}
    for (const k of FORM_OPTION_KEYS[form]) {
      const l = cleanList(f.options?.[k]).filter((x) => !(k === 'emi_mode' && NO_PROVIDER.test(x)))  // EMI needs a real provider (2026-11-23)
      if (l.length) options[k] = l
    }
    const seen = new Set()
    const fields = (Array.isArray(f.fields) ? f.fields : []).slice(0, 40).map((x) => {
      const id = cleanStr(x?.id, 40).toLowerCase()
      const type = FIELD_TYPES.includes(x?.type) ? x.type : 'text'
      const label = cleanStr(x?.label, 80)
      if (!/^[a-z][a-z0-9_]{1,39}$/.test(id) || !label || seen.has(id)) return null
      seen.add(id)
      return {
        id, label, type,
        options: ['dropdown', 'pills'].includes(type) ? cleanList(x.options) : [],
        required: Boolean(x.required), active: x.active !== false, hint: cleanStr(x.hint, 120),
      }
    }).filter((x) => x && (!['dropdown', 'pills'].includes(x.type) || x.options.length))
    out[form] = { options, fields }
  }
  // Course price per 1:1 level (2026-11-23): the coach form warns when a paid amount
  // doesn't match. Empty = no check for that level.
  out.prices = {}
  for (const k of ['level 1', 'level 2', 'level 1 & 2']) {
    const n = Number(String(src?.prices?.[k] ?? '').replace(/[^0-9.]/g, ''))
    if (n > 0 && n < 10000000) out.prices[k] = Math.round(n * 100) / 100
  }
  return out
}
async function readLeadForms() {
  try { return cleanLeadForms(JSON.parse((await getSettingRaw(LEAD_FORMS_KEY)) || '{}')) } catch { return cleanLeadForms({}) }
}
// A form's extra answers, kept only for its live fields (dropdown / buttons must
// be one of the options). null = nothing to store.
function cleanFormExtra(src, fields) {
  if (!src || typeof src !== 'object') return null
  const out = {}
  for (const f of fields || []) {
    if (!f.active || !(f.id in src)) continue
    let v = cleanStr(src[f.id], f.type === 'textarea' ? 2000 : 300)
    if (['dropdown', 'pills'].includes(f.type) && v && !f.options.includes(v)) continue
    if (f.type === 'yesno' && v && !['Yes', 'No'].includes(v)) continue
    if (f.type === 'number' && v && !/^-?\d+(\.\d+)?$/.test(v)) continue
    out[f.id] = v
  }
  return Object.keys(out).length ? out : null
}
adminRouter.get('/lead-forms', ah(async (_req, res) => res.json(await readLeadForms())))
adminRouter.post('/lead-forms', ah(async (req, res) => {
  if (req.role !== 'admin') return res.status(403).json({ error: 'admins only' })
  const cfg = cleanLeadForms(req.body || {})
  await setSettingRaw(LEAD_FORMS_KEY, JSON.stringify(cfg))
  auditSystem('Lead Forms Changed', 'Settings', 'Settings → Forms saved', 'settings')
  res.json(cfg)
}))

// ---- Settings → Script (the user's call, 2026-11-23) ----
// The setters' calling script and the health coaches' Google Meet script.
// One settings row (call_scripts) = { setter: {text, at, by}, hc: {text, at, by} }.
// Everyone signed in may read it (setters / coaches can be shown it later);
// only admins save, one script at a time — the other is left as it is.
const SCRIPTS_KEY = 'call_scripts'
const SCRIPT_KINDS = ['setter', 'hc']
async function readScripts() {
  let j = {}
  try { j = JSON.parse((await getSettingRaw(SCRIPTS_KEY)) || '{}') || {} } catch { j = {} }
  return Object.fromEntries(SCRIPT_KINDS.map((k) => {
    const s = j[k] && typeof j[k] === 'object' ? j[k] : {}
    return [k, { text: String(s.text || ''), at: s.at || null, by: s.by || null }]
  }))
}
adminRouter.get('/scripts', ah(async (_req, res) => res.json(await readScripts())))
adminRouter.post('/scripts', ah(async (req, res) => {
  if (req.role !== 'admin') return res.status(403).json({ error: 'admins only' })
  const kind = String(req.body?.kind || '')
  if (!SCRIPT_KINDS.includes(kind)) return res.status(400).json({ error: 'kind must be setter or hc' })
  const text = String(req.body?.text ?? '').replace(/\r\n/g, '\n').slice(0, 50000)
  const by = req.userId ? (await query(`SELECT name FROM users WHERE id = $1`, [req.userId])).rows[0]?.name || null : 'Admin'
  const all = await readScripts()
  all[kind] = { text, at: new Date().toISOString(), by }
  await setSettingRaw(SCRIPTS_KEY, JSON.stringify(all))
  auditSystem('Script Changed', 'Settings', `Settings → Script: ${kind === 'hc' ? 'HC' : 'Setter'} script saved`, 'settings')
  res.json(all)
}))

// ---- Settings → Funnel Forms (the user's call, 2026-11-26) ----
// Each funnel ON / OFF. While OFF, new leads / visits that still arrive in it are
// moved to the ON funnel picked for it — by the "funnel-switch" job (every minute,
// live server only; lib/funnel-switch.js). Admins only.
const funnelSwitchView = async () => {
  const cfg = await readFunnelSwitches(getSettingRaw)
  const moved = await movedCounts(query)
  return {
    funnels: FUNNEL_KEYS.map((k) => ({
      key: k, label: UPLOAD_FUNNELS[k].label, site: UPLOAD_FUNNELS[k].landing || null,
      on: cfg.funnels[k].on, moveTo: cfg.funnels[k].moveTo, offAt: cfg.funnels[k].offAt,
      moved: moved[k]?.n || 0, lastMoved: moved[k]?.last || null,
    })),
    at: cfg.at, by: cfg.by,
    // Upload-only funnels added with "Add funnel" (2026-11-27) — no switch: nothing
    // flows into them by itself.
    custom: await customFunnelView(),
  }
}
async function customFunnelView() {
  const list = await getCustomFunnels()
  if (!list.length) return []
  const { rows } = await query(`SELECT funnel, count(*)::int AS n FROM leads WHERE funnel = ANY($1::text[]) GROUP BY funnel`, [list.map((f) => f.value)])
  const n = new Map(rows.map((r) => [r.funnel, r.n]))
  return list.map((f) => ({ value: f.value, label: f.label, at: f.at || null, by: f.by || null, leads: n.get(f.value) || 0 }))
}
adminRouter.get('/funnel-switches', ah(async (req, res) => {
  if (req.role !== 'admin') return res.status(403).json({ error: 'admins only' })
  res.json(await funnelSwitchView())
}))
adminRouter.post('/funnel-switches', ah(async (req, res) => {
  if (req.role !== 'admin') return res.status(403).json({ error: 'admins only' })
  const incoming = req.body?.funnels && typeof req.body.funnels === 'object' ? req.body.funnels : {}
  const by = req.userId ? (await query(`SELECT name FROM users WHERE id = $1`, [req.userId])).rows[0]?.name || null : 'Admin'
  const prev = await readFunnelSwitches(getSettingRaw)
  let next
  try { next = mergeSwitches(prev, incoming, by) } catch (e) { return res.status(400).json({ error: e.message }) }
  await setSettingRaw(SWITCH_KEY, JSON.stringify(next))
  const label = (k) => UPLOAD_FUNNELS[k]?.label || k
  const changes = FUNNEL_KEYS.filter((k) => prev.funnels[k].on !== next.funnels[k].on || prev.funnels[k].moveTo !== next.funnels[k].moveTo)
    .map((k) => (next.funnels[k].on ? `${label(k)} ON` : `${label(k)} OFF → ${label(next.funnels[k].moveTo)}`))
  if (changes.length) auditSystem('Funnel Switched', 'Settings', `Settings → Funnel Forms: ${changes.join(', ')}`, 'settings')
  res.json(await funnelSwitchView())
}))
// The job body (index.js runs it every minute on the live server).
export const runFunnelSwitchJob = () => runFunnelSwitch({ query, getSettingRaw, tierSql, notTestLp })

const HOLIDAY_KEY = 'holidays'
async function readHolidays() {
  try {
    const j = JSON.parse((await getSettingRaw(HOLIDAY_KEY)) || '{}')
    return j && typeof j === 'object' && !Array.isArray(j) ? j : {}
  } catch { return {} }
}
adminRouter.get('/holidays', ah(async (_req, res) => res.json({ holidays: await readHolidays() })))
adminRouter.post('/holidays', ah(async (req, res) => {
  if (req.role !== 'admin') return res.status(403).json({ error: 'admins only' })
  const src = req.body?.holidays
  if (!src || typeof src !== 'object' || Array.isArray(src)) return res.status(400).json({ error: 'holidays must be an object' })
  const out = {}
  for (const [k, v] of Object.entries(src).slice(0, 1000)) {
    if (!/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(k)) continue
    const d = new Date(`${k}T00:00:00Z`)
    if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== k) continue // 2026-02-30 etc.
    out[k] = String(v ?? '').trim().slice(0, 80)
  }
  await setSettingRaw(HOLIDAY_KEY, JSON.stringify(out))
  res.json({ ok: true, holidays: out })
}))

// ---- Health-coach GOALS — streak targets (days) per attendance type, plus the
// monthly CONVERSION target. Admin sets them in Settings; the coach's streak
// card reads the day targets and the dashboard tube fills against `monthly`.
// All non-negative integers. `monthly` counts conversions over one attendance
// PERIOD (26th → 25th), not a calendar month.
async function getHcGoals() {
  const n = (v) => Math.max(0, Math.floor(Number(v) || 0))
  try {
    const g = JSON.parse((await getSettingRaw('hc_goals')) || '{}')
    return { twohr: n(g.twohr), half: n(g.half), full: n(g.full), monthly: n(g.monthly) }
  } catch { return { twohr: 0, half: 0, full: 0, monthly: 0 } }
}
// Read goals — admin AND coaches (drives the streak card + dashboard tube).
adminRouter.get('/hc/goals', ah(async (_req, res) => res.json({ goals: await getHcGoals() })))
// Save goals — admin only.
adminRouter.post('/hc/goals', ah(async (req, res) => {
  if (req.role !== 'admin') return res.status(403).json({ error: 'admins only' })
  const n = (v) => Math.max(0, Math.floor(Number(v) || 0))
  const goals = {
    twohr: n(req.body?.twohr), half: n(req.body?.half), full: n(req.body?.full),
    monthly: n(req.body?.monthly),
  }
  await setSettingRaw('hc_goals', JSON.stringify(goals))
  res.json({ ok: true, goals })
}))

// ---- Setters (telecallers) — attendance matrix people + appointment goals ----
// Attendance itself reuses the shared /attendance store (keyed by userId:day),
// so this just supplies the setter list + the appointment target.
adminRouter.get('/setters', ah(async (req, res) => {
  if (req.role !== 'admin') return res.status(403).json({ error: 'admins only' })
  const { rows } = await query(
    `SELECT id, name, phone, COALESCE(photo_square, photo) AS photo FROM users
      WHERE role = 'telecaller' AND is_active IS NOT FALSE AND enabled IS NOT FALSE
      ORDER BY name`,
  )
  res.json({ setters: rows })
}))

// Setter goals — the SAME shape as hc_goals: attendance-day streak targets
// (twohr / half / full) that drive the setter's streak celebration, plus a
// `monthly` target that fills their dashboard tube. The one difference from a
// coach is what `monthly` counts: APPOINTMENTS FIXED, not conversions.
// `appointments` is the retired single-field shape — read once to seed
// `monthly` so an already-configured target isn't silently lost.
async function getSetterGoals() {
  const n = (v) => Math.max(0, Math.floor(Number(v) || 0))
  try {
    const g = JSON.parse((await getSettingRaw('setter_goals')) || '{}')
    return {
      twohr: n(g.twohr), half: n(g.half), full: n(g.full),
      monthly: n(g.monthly != null ? g.monthly : g.appointments),
    }
  } catch { return { twohr: 0, half: 0, full: 0, monthly: 0 } }
}
adminRouter.get('/setter/goals', ah(async (_req, res) => res.json({ goals: await getSetterGoals() })))
adminRouter.post('/setter/goals', ah(async (req, res) => {
  if (req.role !== 'admin') return res.status(403).json({ error: 'admins only' })
  const n = (v) => Math.max(0, Math.floor(Number(v) || 0))
  const goals = {
    twohr: n(req.body?.twohr), half: n(req.body?.half), full: n(req.body?.full),
    monthly: n(req.body?.monthly),
  }
  await setSettingRaw('setter_goals', JSON.stringify(goals))
  res.json({ ok: true, goals })
}))

// Caller insights → "Unassigned" card (the user's call, 2026-11-15): leads no
// setter owns yet, by registered date (IST, same ?range=custom&from&to as the
// caller queue). Admin only — an unassigned lead has no owner to act as.
// Unassigned = no LIVE owner (audit 2026-11-16): no setter at all, or the lead
// still points at a user that was deleted or switched off — those leads sat in
// nobody's cards (1,314 on deleted ids 14/51, 16 on a switched-off setter).
// Read-time only; the leads keep their stored owner until someone moves them.
const NO_LIVE_OWNER = `(assigned_user_id IS NULL OR NOT EXISTS (SELECT 1 FROM users ou
    WHERE ou.id = leads.assigned_user_id AND ou.is_active IS NOT FALSE AND ou.enabled IS NOT FALSE))`
// A repeat lead (Repeat Lead Agent) is dated by the day it CAME BACK, so a person
// who registered in October and returned today is in today's Unassigned — once
// (one row per phone, as always).
const unassignedDateCol = (rp) => (rp.ready ? `COALESCE(${rp.at('leads.')}, registered_at)` : 'registered_at')
// …and a repeat lead still WAITING for a manager shows whatever the dates, so it is
// never forgotten outside the card's window.
const unassignedDateConds = (req, rp, args) => {
  const dc = regOrCameBackConds(req, rp, args)
  return dc.length && rp.ready ? [`((${dc.join(' AND ')}) OR ${rp.held('leads.')})`] : dc
}
adminRouter.get('/sales/unassigned-count', ah(async (req, res) => {
  if (req.role !== 'admin') return res.status(403).json({ error: 'forbidden' })
  const rp = await repeatSql(query)
  const args = []
  const conds = [NO_LIVE_OWNER, ...unassignedDateConds(req, rp, args)]
  const { rows } = await query(`SELECT COUNT(*)::int AS n FROM leads WHERE ${conds.join(' AND ')}`, args)
  res.json({ total: rows[0]?.n || 0 })
}))

// The Unassigned card's leads (Caller insights → card → side panel), same rule
// and dates as the count above, newest first, paged like the caller queue.
adminRouter.get('/sales/unassigned-leads', ah(async (req, res) => {
  if (req.role !== 'admin') return res.status(403).json({ error: 'forbidden' })
  const limit = Math.min(CALLER_MAX_PAGE_SIZE, Math.max(1, Number(req.query?.limit) || 200))
  const offset = Math.max(0, Number(req.query?.offset) || 0)
  const rp = await repeatSql(query)
  const dateCol = unassignedDateCol(rp)
  const args = []
  const conds = [NO_LIVE_OWNER, ...unassignedDateConds(req, rp, args)]
  args.push(limit, offset)
  const { rows } = await query(
    `SELECT ${CALLER_LEAD_COLS}, ${rp.cols('leads.')}, COUNT(*) OVER() AS total_count FROM leads
      WHERE ${conds.join(' AND ')}
      ORDER BY ${dateCol} DESC NULLS LAST, phone
      LIMIT $${args.length - 1} OFFSET $${args.length}`, args)
  res.json(pageReply(rows, limit, offset))
}))

// The logged-in setter's appointments fixed inside a 26→25 period (start month
// = ?period=YYYY-MM). "Fixed" = a lead they own with an appt_at in the window.
// Setter dashboard: LEAD RESPONSE TIME — how long after a lead REGISTERED this
// setter first called it, averaged over the setter's own leads that came in
// during today's two windows (IST):
//   day   = today 09:00 → 18:00            ("9 to 6")
//   night = yesterday 18:00 → today 09:00  ("6 to 9")
// First call = the earlier of this setter's first dialled call (calls) and first
// saved call note (call_notes), each by caller_id = this setter. Leads not called
// yet are reported as `waiting` and left out of the average. TEST leads skipped.
// Admin may pass ?callerId= to read a setter's numbers.
// ?from=&to= (YYYY-MM-DD, the page's date filter - the user's call, 2026-12-03): instead of today's
// two windows, every lead REGISTERED in those days, split by the hour it registered (IST):
//   day = 09:00-17:59 ("9 to 6"), night = 18:00-08:59 ("6 to 9"). Same first-call rule.
adminRouter.get('/setter/response-time', ah(async (req, res) => {
  let uid = ownerIdsOf(req)
  if (req.role === 'admin') uid = [Number(req.query?.callerId) || 0].filter(Boolean)
  else if (req.role !== 'staff') return res.status(403).json({ error: 'setters only' })
  if (!uid.length) return res.status(400).json({ error: 'callerId required' })
  const args = [uid]
  const from = _ymd(req.query?.from), to = _ymd(req.query?.to)
  const keep = `le.assigned_user_id = ANY($1::int[])
            AND COALESCE(le.batch_code,'') <> 'TEST' AND COALESCE(le.source,'') <> 'test'`
  let head
  if (from || to) {
    const c = []
    const day = `(le.registered_at AT TIME ZONE 'Asia/Kolkata')::date`
    if (from) { args.push(from); c.push(`${day} >= $${args.length}::date`) }
    if (to) { args.push(to); c.push(`${day} <= $${args.length}::date`) }
    head = `win AS (SELECT 'day' AS k UNION ALL SELECT 'night'),
       base AS MATERIALIZED (
         SELECT CASE WHEN extract(hour FROM le.registered_at AT TIME ZONE 'Asia/Kolkata') BETWEEN 9 AND 17
                     THEN 'day' ELSE 'night' END AS k,
                le.phone, le.registered_at, le.assigned_user_id AS owner
           FROM leads le
          WHERE ${keep} AND ${c.join(' AND ')}
       )`
  } else {
    // Today's two windows. The window's leads FIRST (MATERIALIZED), then each one's first
    // call - otherwise Postgres ran the first-call lookups for every lead before the date filter.
    head = `d AS (SELECT date_trunc('day', now() AT TIME ZONE 'Asia/Kolkata') AS d0),
       win AS (
         SELECT 'day' AS k, (d0 + interval '9 hours')  AT TIME ZONE 'Asia/Kolkata' AS f,
                            (d0 + interval '18 hours') AT TIME ZONE 'Asia/Kolkata' AS t FROM d
         UNION ALL
         SELECT 'night',    (d0 - interval '6 hours')  AT TIME ZONE 'Asia/Kolkata',
                            (d0 + interval '9 hours')  AT TIME ZONE 'Asia/Kolkata' FROM d
       ),
       base AS MATERIALIZED (
         SELECT w.k, le.phone, le.registered_at, le.assigned_user_id AS owner
           FROM win w
           JOIN leads le ON le.registered_at >= w.f AND le.registered_at < w.t
          WHERE ${keep}
       )`
  }
  const sh = (r) => {
    const leads = Number(r?.leads) || 0, called = Number(r?.called) || 0
    return { leads, called, waiting: leads - called, avgSecs: r?.avg_secs == null ? null : Number(r.avg_secs) }
  }
  // ?perOwner=1: the same two windows for each setter (Caller insights list) - first call by THAT setter.
  if (req.query?.perOwner) {
    const { rows: per } = await query(
      `WITH ${head},
       l AS (
         SELECT b.k, b.registered_at, b.owner,
                LEAST(
                  (SELECT MIN(c.created_at) FROM calls c      WHERE c.lead_phone = b.phone AND c.caller_id = b.owner),
                  (SELECT MIN(n.created_at) FROM call_notes n WHERE n.lead_phone = b.phone AND n.caller_id = b.owner)
                ) AS first_call
           FROM base b
       )
       SELECT k, owner, COUNT(*)::int AS leads, COUNT(first_call)::int AS called,
              ROUND(AVG(GREATEST(0, EXTRACT(EPOCH FROM (first_call - registered_at))))
                    FILTER (WHERE first_call IS NOT NULL))::int AS avg_secs
         FROM l GROUP BY k, owner`, args)
    const byOwner = {}
    for (const r of per) (byOwner[String(r.owner)] ||= {})[r.k] = sh(r)
    return res.json({ byOwner })
  }
  const { rows } = await query(
    `WITH ${head},
     l AS (
       SELECT b.k, b.registered_at, b.owner,
              LEAST(
                (SELECT MIN(c.created_at) FROM calls c      WHERE c.lead_phone = b.phone AND c.caller_id = ANY($1::int[])),
                (SELECT MIN(n.created_at) FROM call_notes n WHERE n.lead_phone = b.phone AND n.caller_id = ANY($1::int[]))
              ) AS first_call
         FROM base b
     )
     SELECT w.k,
            COUNT(l.registered_at)::int AS leads,
            COUNT(l.first_call)::int    AS called,
            ROUND(AVG(GREATEST(0, EXTRACT(EPOCH FROM (l.first_call - l.registered_at))))
                  FILTER (WHERE l.first_call IS NOT NULL))::int AS avg_secs
       FROM win w LEFT JOIN l ON l.k = w.k
      GROUP BY w.k`, args)
  const pick = (k) => sh(rows.find((x) => x.k === k))
  res.json({ day: pick('day'), night: pick('night'), ...(from || to ? { from, to } : {}) })
}))

// Call talk time (Sales Board → under Caller insights, the user's call 2026-11-16).
// Every TATA call of the picked setters in the dates — outgoing AND incoming,
// dialled from the app or not — dated by the call (lib/telephony/tata-calls.js:
// saved the moment each call ends by Tata's webhook, topped up by the
// 'tata-calls' job). A call belongs to a setter through their Tata IDs in All Users.
//   connected = the other side picked up · talk = Tata's talk time for the call
// Admin only through the act-as list (Caller insights' setters).
// A call that rang but nobody picked up and Tata named no agent for is not a
// setter's call (the user's call, 2026-11-17): Tata's own per-agent report leaves
// it out, so it was credited only through the number dialled. Left out here too.
const TALK_HAS_AGENT = `(t.connected OR COALESCE(array_length(t.agent_ids, 1), 0) > 0 OR t.agent_name <> '')`
adminRouter.get('/caller/talk-time', ah(async (req, res) => {
  if (req.role !== 'staff') return res.json({ total: 0 })
  const uid = ownerIdsOf(req)
  // Picked setters with no Tata ID in All Users — their calls can't be linked.
  const { rows: noId } = await query(
    `SELECT name FROM users WHERE id = ANY($1::int[])
        AND COALESCE(sf_ext, '') = '' AND COALESCE(sf_agent, '') = '' AND COALESCE(sf_caller, '') = ''
      ORDER BY name`, [uid])
  const noTataId = noId.map((r) => r.name)
  const n = (v) => Number(v) || 0
  // Never create the table from a page view (a local copy points at the live DB).
  if (!(await tataCallsReady())) {
    return res.json({ ready: false, total: 0, outgoing: 0, incoming: 0, leads: 0, connected: 0, missed: 0, missedIn: 0,
      uniqConnected: 0, talkSecs: 0, days: 0, setters: 0, setterDays: 0, medianGapSecs: null, gaps: 0, lastAt: null, unlinked: 0, noTataId })
  }
  const args = [uid]; const range = []
  const from = _ymd(req.query?.from); const to = _ymd(req.query?.to)
  if (from) { args.push(from); range.push(`t.call_at >= ($${args.length}::date)::timestamp AT TIME ZONE 'Asia/Kolkata'`) }
  if (to) { args.push(to); range.push(`t.call_at < ($${args.length}::date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata'`) }
  const inRange = range.length ? range.join(' AND ') : 'TRUE'
  // ?perOwner=1 — the same numbers, one row per setter (the List view).
  if (req.query?.perOwner) {
    const { rows } = await query(
      `WITH c AS MATERIALIZED (
         SELECT t.user_id, t.customer, t.call_at, t.direction, t.connected AS conn,
                (t.call_at AT TIME ZONE 'Asia/Kolkata')::date AS d,
                CASE WHEN t.connected THEN t.talk_secs END AS talk
           FROM tata_calls t
          WHERE t.user_id = ANY($1::int[]) AND ${inRange} AND ${TALK_HAS_AGENT}
       ),
       g AS (
         SELECT user_id, EXTRACT(EPOCH FROM call_at - LAG(call_at) OVER (PARTITION BY user_id, d ORDER BY call_at)) AS gap
           FROM c
       ),
       gm AS (
         SELECT user_id, ROUND(percentile_cont(0.5) WITHIN GROUP (ORDER BY gap))::int AS median_gap, COUNT(*)::int AS gaps
           FROM g WHERE gap IS NOT NULL GROUP BY user_id
       )
       SELECT c.user_id,
              COUNT(*)::int                                                 AS total,
              COUNT(*) FILTER (WHERE direction = 'in')::int                 AS incoming,
              COUNT(*) FILTER (WHERE conn)::int                             AS connected,
              COUNT(*) FILTER (WHERE NOT conn AND direction = 'in')::int    AS missed_in,
              COUNT(DISTINCT NULLIF(customer, '')) FILTER (WHERE conn)::int AS uniq_connected,
              COALESCE(SUM(talk), 0)::bigint                                AS talk_secs,
              COUNT(DISTINCT d)::int                                        AS days,
              MAX(call_at)                                                  AS last_at,
              MAX(gm.median_gap)                                            AS median_gap,
              COALESCE(MAX(gm.gaps), 0)::int                                AS gaps
         FROM c LEFT JOIN gm ON gm.user_id = c.user_id
        GROUP BY c.user_id`, args)
    const byOwner = {}
    for (const x of rows) {
      byOwner[String(x.user_id)] = {
        total: n(x.total), outgoing: n(x.total) - n(x.incoming), incoming: n(x.incoming),
        connected: n(x.connected), missed: n(x.total) - n(x.connected), missedIn: n(x.missed_in),
        uniqConnected: n(x.uniq_connected), talkSecs: n(x.talk_secs), days: n(x.days),
        medianGapSecs: x.median_gap == null ? null : n(x.median_gap), gaps: n(x.gaps),
        lastAt: x.last_at ? new Date(x.last_at).toISOString() : null,
      }
    }
    return res.json({ ready: true, byOwner, noTataId })
  }
  const { rows: [r] } = await query(
    `WITH c AS MATERIALIZED (
       SELECT t.user_id, t.customer, t.call_at, t.direction, t.connected AS conn,
              (t.call_at AT TIME ZONE 'Asia/Kolkata')::date AS d,
              CASE WHEN t.connected THEN t.talk_secs END AS talk
         FROM tata_calls t
        WHERE t.user_id = ANY($1::int[]) AND ${inRange} AND ${TALK_HAS_AGENT}
     ),
     g AS (
       SELECT EXTRACT(EPOCH FROM call_at - LAG(call_at) OVER (PARTITION BY user_id, d ORDER BY call_at)) AS gap
         FROM c
     )
     SELECT COUNT(*)::int                                                 AS total,
            COUNT(*) FILTER (WHERE direction = 'in')::int                 AS incoming,
            COUNT(DISTINCT NULLIF(customer, ''))::int                     AS leads,
            COUNT(*) FILTER (WHERE conn)::int                             AS connected,
            COUNT(*) FILTER (WHERE NOT conn AND direction = 'in')::int    AS missed_in,
            COUNT(DISTINCT NULLIF(customer, '')) FILTER (WHERE conn)::int AS uniq_connected,
            COALESCE(SUM(talk), 0)::bigint                                AS talk_secs,
            COUNT(DISTINCT d)::int                                        AS days,
            COUNT(DISTINCT user_id)::int                                  AS setters,
            COUNT(DISTINCT (user_id, d))::int                             AS setter_days,
            MAX(call_at)                                                  AS last_at,
            (SELECT ROUND(percentile_cont(0.5) WITHIN GROUP (ORDER BY gap))::int FROM g WHERE gap IS NOT NULL) AS median_gap,
            (SELECT COUNT(gap)::int FROM g)                               AS gaps,
            (SELECT COUNT(*)::int FROM tata_calls t WHERE t.user_id IS NULL AND ${inRange}) AS unlinked
       FROM c`, args)
  res.json({
    ready: true, total: n(r.total), outgoing: n(r.total) - n(r.incoming), incoming: n(r.incoming), leads: n(r.leads),
    connected: n(r.connected), missed: n(r.total) - n(r.connected), missedIn: n(r.missed_in),
    uniqConnected: n(r.uniq_connected), talkSecs: n(r.talk_secs), days: n(r.days), setters: n(r.setters),
    setterDays: n(r.setter_days), medianGapSecs: r.median_gap == null ? null : n(r.median_gap), gaps: n(r.gaps),
    lastAt: r.last_at ? new Date(r.last_at).toISOString() : null, unlinked: n(r.unlinked), noTataId,
  })
}))

adminRouter.get('/setter/appt-count', ah(async (req, res) => {
  if (req.role !== 'staff') return res.status(403).json({ error: 'setters only' })
  const ym = String(req.query.month || '')
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(ym)) return res.status(400).json({ error: 'month must be YYYY-MM' })
  // The period is the CALENDAR month (1st → 1st of next month, exclusive), in
  // IST — the same window and rule as /setters/leaderboard, so the setter's
  // monthly bar always equals their leaderboard number.
  const [Y, M] = ym.split('-').map(Number)          // M is 1-based
  const start = `${Y}-${String(M).padStart(2, '0')}-01`
  const endD = new Date(Date.UTC(Y, M, 1))           // 1st of the NEXT month (exclusive)
  const end = `${endD.getUTCFullYear()}-${String(endD.getUTCMonth() + 1).padStart(2, '0')}-01`
  // A booked-then-cancelled lead a repeat moved away still counts for this setter
  // (bookScopeSql — their appointments never drop).
  const rp = await repeatSql(query)
  const win = (e) => `${e} >= $2::date AND ${e} < $3::date`
  const { rows } = await query(
    `SELECT count(*)::int AS n FROM leads
      WHERE ${bookScopeSql(rp, 'leads.', '= ANY($1::int[])', win)}
        AND COALESCE(batch_code,'') <> 'TEST' AND COALESCE(source,'') <> 'test'
        AND ${bookedSql('', win)}`,
    [ownerIdsOf(req), start, end],
  )
  // Streak strip: IST booking days (last ~2 months) of this setter's completed
  // booking calls — the same booking day the appointment counts use. On a lead a
  // repeat moved away, only the calls this setter made themself.
  const days = await query(
    `SELECT DISTINCT to_char(${BOOK_DAY_SQL('bk')}, 'YYYY-MM-DD') AS d
       FROM call_notes bk JOIN leads l ON l.phone = bk.lead_phone
      WHERE ((l.assigned_user_id = ANY($1::int[]) AND NOT ${rp.moved('l.')}) OR (${rp.moved('l.')} AND bk.caller_id = ANY($1::int[])))
        AND ${BOOKING_NOTE('bk')}
        AND ${BOOK_DAY_SQL('bk')} >= (now() AT TIME ZONE 'Asia/Kolkata')::date - 70`,
    [ownerIdsOf(req)],
  )
  res.json({ month: ym, count: rows[0]?.n || 0, days: days.rows.map((r) => r.d) })
}))

// A staff member reads their OWN attendance marks for a month (the admin matrix
// is admin-only). Coaches and setters share one attendance store — the marks are
// keyed by users.id — so this serves both consoles' streak cards.
// Returns just { "<day>": value } for the caller.
adminRouter.get('/hc/my-attendance', ah(async (req, res) => {
  if (req.role !== 'staff') return res.status(403).json({ error: 'coaches only' })
  const ym = String(req.query.month || '')
  if (!isYearMonth(ym)) return res.status(400).json({ error: 'month must be YYYY-MM' })
  let all = {}
  try {
    const p = JSON.parse((await getSettingRaw(attKey(ym))) || '{}')
    if (p && typeof p === 'object' && !Array.isArray(p)) all = p
  } catch { /* empty month */ }
  const mine = {}
  for (const [k, v] of Object.entries(all)) {
    const m = /^(\d+):(\d+)$/.exec(k)
    if (m && Number(m[1]) === req.userId) mine[m[2]] = v
  }
  res.json({ month: ym, marks: mine })
}))

// ---- Ad taxonomy — the option lists behind the Concept/Angle/Format/Avatar
// dropdowns on the Ad Script form. Admin-editable so the team can grow the
// vocabulary without a deploy. Same shared settings store as the registry.
const AD_TAXONOMY_KEYS = ['concept', 'angle', 'format', 'avatar']
const emptyTaxonomy = () => Object.fromEntries(AD_TAXONOMY_KEYS.map((k) => [k, []]))
async function getAdTaxonomy() {
  try {
    const t = JSON.parse((await getSettingRaw('ad_taxonomy')) || '{}')
    const out = emptyTaxonomy()
    for (const k of AD_TAXONOMY_KEYS) if (Array.isArray(t?.[k])) out[k] = t[k]
    return out
  } catch { return emptyTaxonomy() }
}
adminRouter.get('/ad-taxonomy', ah(async (req, res) => {
  if (req.role !== 'admin') return res.status(403).json({ error: 'admins only' })
  res.json({ taxonomy: await getAdTaxonomy() })
}))
adminRouter.post('/ad-taxonomy', ah(async (req, res) => {
  if (req.role !== 'admin') return res.status(403).json({ error: 'admins only' })
  const b = req.body?.taxonomy || req.body || {}
  const out = emptyTaxonomy()
  for (const k of AD_TAXONOMY_KEYS) {
    const list = Array.isArray(b[k]) ? b[k] : []
    // De-duplicate case-insensitively but keep the first spelling the admin used.
    const seen = new Set()
    out[k] = list
      .map((v) => String(v == null ? '' : v).trim().slice(0, 64))
      .filter((v) => {
        if (!v || seen.has(v.toLowerCase())) return false
        seen.add(v.toLowerCase())
        return true
      })
      .slice(0, 200)
  }
  await setSettingRaw('ad_taxonomy', JSON.stringify(out))
  res.json({ ok: true, taxonomy: out })
}))

// Comparing page — Total Leads / Appointment Fixed / Showed Up / Paid per
// funnel, scoped to leads REGISTERED in the given range (all-time if omitted).
// Only the built-in funnels can be matched against real leads (they're tied to
// a landing_page_url pattern via tierSql); a custom funnel added in Settings
// is just a label with nothing to match yet, so it's simply absent here — the
// Comparing table already renders "—" for any funnel with no data.
async function computeFunnelComparison({ from: rawFrom, to: rawTo, basis = 'activity' } = {}) {
  const from = _ymd(rawFrom)
  const to = _ymd(rawTo)
  const hasRange = from && to
  const p = hasRange ? [from, to] : []
  // Kolkata (IST) day boundaries — every other page counts leads by the IST day,
  // so "Today"/ranges here must too (registered_at is UTC; a bare `>= $1::date`
  // shifted the window by 5.5h and dropped/added leads vs the rest of the app).
  const dateW = hasRange
    ? "(registered_at AT TIME ZONE 'Asia/Kolkata')::date >= $1::date AND (registered_at AT TIME ZONE 'Asia/Kolkata')::date <= $2::date"
    : ''
  const and = (...xs) => xs.filter(Boolean).join(' AND ')
  // Same test-lead exclusion every other page uses — TEST batches (e.g. dev
  // "Hari Test" rows) must not inflate the funnel columns, and being landing-
  // page-less they'd otherwise all fall into the 50 catch-all.
  // + marketing scope: uploaded / incoming leads aren't ad-acquired (mktScopeSql).
  const notTest = `COALESCE(batch_code,'') <> 'TEST' AND COALESCE(source,'') <> 'test' AND ${mktScopeSql()}`
  // The global "50" tier is a catch-all that lumps together two very different
  // groups: leads that DID land on the ₹50 site (apex doctorfarmer.org — not the
  // consult host, not organic) and leads with NO landing page at all (sheet-
  // imports etc.) that can't be placed in any funnel. On THIS report we split
  // them: "50" = the real ₹50 site, "unclassified" = the no-URL remainder. Local
  // to the comparison — the global tierSql (leads page, dashboard) is untouched.
  const cmpTier = (f, opts = {}) => {
    const col = opts.col || 'funnel'
    const lp = opts.lp || 'landing_page_url'
    // A "50 - MHS" lead must carry an ad tag (a utm_* param on the ₹50 site).
    // A bare/untagged apex visit (has a landing page but NO utm) is Unclassified,
    // alongside the no-landing-page leads (per user).
    const hasUtm = `${lp} ILIKE '%utm_%'`
    const other = `${lp} NOT ILIKE '%consult%' AND NOT ${ORGANIC_LP(lp)} AND NOT ${SQUEEZE199_LP(lp)}`
    if (f === '50') {
      return `${col} = 'paid' AND ${lp} IS NOT NULL AND ${other} AND ${hasUtm}`
    }
    if (f === 'unclassified') {
      return `${col} = 'paid' AND (${lp} IS NULL OR (${other} AND NOT ${hasUtm}))`
    }
    return tierSql(f, opts)
  }
  // Pennovate is ad-acquired, so it gets its own column on the marketing pages.
  const BUILTIN = ['199', '199-mnj', '50', 'unclassified', '50-organic', 'pennovate']
  // Funnel stages = the Sales Board's unified rules (funnelStageSql) on the same
  // toggle basis; Leads + Online Paid stay registration-dated like the board.
  const inRange = (e) => (hasRange ? `${e} >= $1::date AND ${e} <= $2::date` : `${e} IS NOT NULL`)
  const st = funnelStageSql({ p: '', basis: basis === 'appt' ? 'appt' : 'activity', inRange })
  // Speed (2026-11-26; prod saw this query take 14 s+): each lead's funnel, scope, date and
  // stage tests are worked out ONCE in the inner query, and the 30 counters below just combine
  // those true/false flags — before, every counter re-ran the landing-page regexes and the
  // stage sub-queries for every lead. Same rules, same numbers (checked: identical output for
  // 12 date ranges × bases on a production copy). OFFSET 0 keeps Postgres from pasting the
  // expressions back into each counter. revenueSql() stays inside the aggregate, so it is
  // still only evaluated for converted rows.
  const flagCols = [
    ...BUILTIN.map((f, i) => `(${cmpTier(f)}) AS cmp_t${i}`),
    `(${notTest}) AS cmp_nt`,
    `(${dateW || 'true'}) AS cmp_dw`,
    `(${st.appt}) AS cmp_appt`,
    `(${st.consult}) AS cmp_cons`,
    `(${st.conv}) AS cmp_conv`,
  ].join(',\n      ')
  const cols = BUILTIN.map((f, i) => {
    const sc = `cmp_t${i} AND cmp_nt`
    // 'onlinePaid' is filled in below from paid ORDERS (the Leads registry rule).
    // 'paid' = converted (coach payment date).
    return `'${f}', jsonb_build_object(
      'leads', COUNT(*) FILTER (WHERE ${sc} AND cmp_dw),
      'apptFixed', COUNT(*) FILTER (WHERE ${sc} AND cmp_appt),
      'showedUp', COUNT(*) FILTER (WHERE ${sc} AND cmp_cons),
      'paid', COUNT(*) FILTER (WHERE ${sc} AND cmp_conv),
      'revenue', COALESCE(SUM(${revenueSql()}) FILTER (WHERE ${sc} AND cmp_conv), 0)
    )`
  }).join(',\n')
  const { rows } = await query(`SELECT jsonb_build_object(${cols}) AS data
      FROM (SELECT leads.*, ${flagCols} FROM leads OFFSET 0) x`, p)
  const data = rows[0].data

  // Offline paid per funnel — setter-marked offline bookings (call_notes),
  // scoped to each funnel's landing pages, in the same date range (by booking
  // time). Same rule as the dashboard's "Offline Order" tile.
  const offlineDateW = hasRange
    ? "(n.created_at AT TIME ZONE 'Asia/Kolkata')::date >= $1::date AND (n.created_at AT TIME ZONE 'Asia/Kolkata')::date <= $2::date"
    : ''
  await Promise.all(BUILTIN.map(async (f) => {
    const wl = and(cmpTier(f, { col: 'l.funnel', lp: 'l.landing_page_url' }),
      "COALESCE(l.batch_code,'') <> 'TEST' AND COALESCE(l.source,'') <> 'test'", mktScopeSql('l.'),
      "n.offline_booking = 'Yes'", offlineDateW) || 'true'
    const r = await query(
      `SELECT COUNT(DISTINCT n.lead_phone) n
         FROM call_notes n JOIN leads l ON l.phone = n.lead_phone WHERE ${wl}`, p)
    data[f].offlinePaid = Number(r.rows[0].n)
  }))

  // Online Paid = PAID ORDERS as the Leads registry counts them — every paid
  // checkout, on the day it was paid (a returning lead paying again counts again).
  // Same funnel column + test + marketing scope as the leads above.
  const poDateW = hasRange ? poRange(1) : ''
  await Promise.all(BUILTIN.map(async (f) => {
    const r = await query(
      `WITH ${PAID_ORDERS_CTE} SELECT COUNT(*)::int n FROM paid_orders WHERE ${and(cmpTier(f), notTest, poDateW) || 'true'}`, p)
    data[f].onlinePaid = r.rows[0].n
  }))

  // Meta ad spend per funnel (its mapped campaigns) + CPL = spend ÷ PAYMENT SUCCESS.
  // Funnels with no mapped campaigns (e.g. 50 - Organic) get null → "—", never
  // the whole account's spend (which would double-count across columns).
  const spendByFunnel = await metaSpendPerFunnel(BUILTIN, from, to, hasRange).catch(() => ({}))
  for (const f of BUILTIN) {
    const spend = spendByFunnel[f]
    data[f].spend = spend == null ? null : spend
    data[f].cpl = (spend != null && data[f].onlinePaid) ? spend / data[f].onlinePaid : null
  }
  return data
}

adminRouter.get('/funnel-comparison', ah(async (req, res) => {
  const from = _ymd(req.query?.from)
  const to = _ymd(req.query?.to)
  // Instant path: a preset range hits the precomputed snapshot. Custom dates
  // compute live.
  const basis = basisOf(req)
  const snap = basis === 'activity' ? getViewSnapshot(`cmp|${from || ''}|${to || ''}`) : null
  if (snap && !_isTodayRange(from, to)) return res.json(snap)
  res.json(await computeFunnelComparison({ from, to, basis }))
}))

// Total Meta spend for each funnel's mapped campaigns (meta_running_campaigns),
// over an optional date range. Returns { funnelKey: spendNumber | null }. A funnel
// with no mapped campaigns → null so its column shows "—" rather than borrowing
// account-level spend. Mirrors the marketing-dashboard's Meta scoping.
async function metaSpendPerFunnel(funnels, from, to, hasRange) {
  const token = process.env.META_ACCESS_TOKEN || process.env.META_SYSTEM_ACCESS_TOKEN
  let map = {}
  try { map = JSON.parse((await getSettingRaw('meta_running_campaigns')) || '{}') } catch { map = {} }

  // Fast path: spend per campaign straight from the fact table (no live Meta),
  // so the Comparing table fills instantly like the dashboard. Falls back to a
  // live call only when nothing has been synced yet.
  const allCamps = [...new Set(Object.values(map).flat().filter(Boolean).map(String))]
  if (allCamps.length) {
    try {
      await ensureMetaAdDaily()
      const conds = ['campaign_id = ANY($1)']
      const params = [allCamps]
      if (hasRange) { params.push(from, to); conds.push('day >= $2::date AND day <= $3::date') }
      const r = await query(
        `SELECT campaign_id, SUM(spend)::float s FROM meta_ad_daily
          WHERE ${conds.join(' AND ')} GROUP BY campaign_id`, params)
      if (r.rows.length) {
        const byCamp = new Map(r.rows.map((x) => [String(x.campaign_id), Number(x.s)]))
        const out = {}
        for (const f of funnels) {
          const campIds = (map[String(f).toLowerCase()] || []).filter(Boolean).map(String)
          // No campaigns mapped → null ("—"). Mapped but no spend in range → 0.
          out[f] = campIds.length ? campIds.reduce((a, c) => a + (byCamp.get(c) || 0), 0) : null
        }
        return out
      }
    } catch { /* fall through to live */ }
  }

  // ---- live fallback (fact table not populated yet) ----
  if (!token) return {}
  const V = 'v19.0'
  const insightsUrl = (base) => {
    const u = new URL(`https://graph.facebook.com/${V}/${base}/insights`)
    u.searchParams.set('fields', 'spend')
    if (hasRange) u.searchParams.set('time_range', JSON.stringify({ since: from, until: to }))
    else u.searchParams.set('date_preset', 'maximum')
    u.searchParams.set('access_token', token)
    return u
  }
  const spendForCamps = async (campIds) => {
    let s = 0
    for (const base of campIds) {
      const r = await fetch(insightsUrl(base))
      const j = await r.json()
      if (j.error) throw new Error(j.error.message)
      s += Number((j.data || [])[0]?.spend) || 0
    }
    return s
  }
  const out = {}
  await Promise.all(funnels.map(async (f) => {
    const campIds = (map[String(f).toLowerCase()] || []).filter(Boolean)
    if (!campIds.length) { out[f] = null; return }
    try { out[f] = await spendForCamps(campIds) } catch { out[f] = null }
  }))
  return out
}

async function getSettingRaw(key) {
  const { rows } = await query(`SELECT value FROM settings WHERE key = $1 AND funnel = 'paid'`, [key])
  return rows[0]?.value ?? null
}
async function setSettingRaw(key, value) {
  await query(
    `INSERT INTO settings (key, funnel, value) VALUES ($1, 'paid', $2)
     ON CONFLICT (key, funnel) DO UPDATE SET value = EXCLUDED.value`,
    [key, String(value)],
  )
}

// The batch the Batches page shows as "Current": the active (not-yet-ended)
// batch, or — once it ends — the upcoming one. Mirrors the card's roll logic.
async function currentBatchCode() {
  const a = await query(
    `SELECT code FROM batches WHERE status = 'Active' AND end_date >= CURRENT_DATE ORDER BY start_date LIMIT 1`)
  if (a.rows[0]) return a.rows[0].code
  const u = await query(
    `SELECT code FROM batches WHERE status = 'Upcoming' AND end_date >= CURRENT_DATE ORDER BY start_date LIMIT 1`)
  return u.rows[0]?.code || null
}

// NOTE: the setter pool used to roll with the batch — an "Upcoming" pool was
// promoted into "Current" whenever the batch changed, which quietly reset who
// was receiving leads. That is gone: the pool is now sticky and only an admin
// editing Leads Logic changes it.

// Distribute currently-unassigned leads round-robin across the given setters (or
// all telecallers when callerIds is empty). Reused by the endpoint + scheduler.
//
// ONE rotation for every lead (the user's rule, 2026-11-12 — see
// lib/lead-rotation.js): the callers take turns in id order, one lead per turn,
// oldest lead first. A caller whose turn lands on a payment state they did not
// tick is skipped and waits; the next lead in a state they ticked goes to them
// first. The turn order and the waiting list are saved between runs
// (settings.rr_rotation), so the 5-minute scheduler continues one rotation.
//
// `callerStates` maps a caller id to the payment states they receive; a state
// nobody ticked is left unassigned. Passing null keeps the old ungated
// behaviour (every caller is eligible for every state).
//
// `log` ('agent' = the 5-minute scheduler, 'done' = Leads Logic → Done) writes
// each share, with its reason, to the Setter Lead Logic Agent's record
// (lib/setter-agent.js) in this same transaction. Omitted → nothing recorded.
//
// SETTLE WAIT (2026-11-13, live in production since e51d2d4 — brought back into
// this copy 2026-11-16): a lead is only shared once it is LEAD_SETTLE_MINUTES
// old. A customer pays 15-80 s after registering; a lead caught inside that
// window still read "order created", went to an OC setter, then turned into
// payment success in their hands (13 Nov: shared 12:22:44, paid 12:23:00, went
// to a setter who never ticked PS). Waiting lets the payment state settle
// before the lead's state is read.
// 2026-11-25 (the user's call): 3 → 10 minutes = the payment form's own limit.
// Every funnel's Razorpay checkout closes after 600 s (BookingModal `timeout`).
// Over 26 Oct–24 Nov, 1,070 of 1,072 payments landed within 10 min of the
// person's LATEST form fill (longest 9 m 58 s). The rest of the "paid days later"
// cases were people who filled the form again: a new visit, which the Repeat Lead
// Agent handles. So after 10 min a new lead's payment state is final for that form.
export const LEAD_SETTLE_MINUTES = 10
export async function roundRobinAssign(callerIds = null, { limit = null, funnel = null, batchCode = null, callerStates = null, callerFunnels = undefined, since, restart = false, settleMinutes = LEAD_SETTLE_MINUTES, log = null } = {}) {
  // Only auto-assign leads registered at/after the pool-save cutoff (upcoming
  // leads), never the pre-existing backlog. `since === undefined` → read the
  // stored cutoff; pass `since: null` explicitly to disable the cutoff.
  const cutoff = since === undefined ? await getAutoAssignSince() : since
  const allowIds = Array.isArray(callerIds) ? callerIds.map(Number).filter(Boolean) : null
  // An explicit but empty allow-list means "assign to nobody" — never fall
  // through to distributing across ALL telecallers.
  if (allowIds && allowIds.length === 0) return { assigned: 0, perSetter: {} }
  const setters = await query(
    `SELECT id FROM users WHERE role = 'telecaller' AND enabled IS NOT FALSE
      ${allowIds && allowIds.length ? 'AND id = ANY($1)' : ''}
      ORDER BY id`,
    allowIds && allowIds.length ? [allowIds] : [],
  )
  const ids = setters.rows.map((r) => r.id)
  if (ids.length === 0) return { assigned: 0, perSetter: {}, noSetters: true }

  // A caller with no entry in the map receives nothing — an unticked box must
  // never fall back to "everything".
  const statesFor = (id) => (callerStates ? (callerStates[String(id)] || []) : PAY_STATES)
  const ticked = PAY_STATES.filter((state) => ids.some((id) => statesFor(id).includes(state)))
  // Funnels each caller takes ([] = all). Not passed → the saved Leads Logic picks.
  const funnelMap = callerFunnels === undefined ? await getAutoAssignCallerFunnels() : (callerFunnels || {})
  const funnelsFor = (id) => funnelMap[String(id)] || []
  if (!ticked.length) return { assigned: 0, perSetter: {} }

  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    // One assigner at a time, so two overlapping runs can't read the same rotation
    // position and hand the same setter the next lead twice.
    await client.query('SELECT pg_advisory_xact_lock(884201)')
    // Each lead's state, decided once, in the same order the old per-state
    // passes ran (paid before failed), so a lead matching both reads as paid.
    const stateCase = `CASE WHEN ${PAY_STATE_SQL.paid} THEN 'paid'
                            WHEN ${PAY_STATE_SQL.failed} THEN 'failed'
                            ELSE 'order_created' END`
    // Pennovate is a separate product imported from its own sheet — its buyers
    // must never enter the VSL setter round-robin.
    const params = [ticked]
    const conds = ["COALESCE(funnel,'') <> 'pennovate'", `${stateCase} = ANY($1::text[])`]
    if (funnel) { params.push(funnel); conds.push(`funnel = $${params.length}`) }
    if (batchCode) { params.push(batchCode); conds.push(`batch_code = $${params.length}`) }
    // A NEW lead: no setter, registered after the cutoff, settled.
    const fresh = ['h.h_phone IS NULL', 'assigned_user_id IS NULL']
    const cutAt = cutoff ? params.push(cutoff) : 0
    if (cutAt) fresh.push(`registered_at >= $${cutAt}`)
    // Not settled yet → left for a later run (see LEAD_SETTLE_MINUTES above).
    if (settleMinutes > 0) { params.push(Number(settleMinutes)); fresh.push(`registered_at <= now() - make_interval(mins => $${params.length}::int)`) }
    // A RE-REGISTERED lead the Repeat Lead Agent is holding (cleared, or it came
    // back with no setter / a switched-OFF setter). Until 2026-11-30 these waited
    // for a manager; now the agent shares them too (the user's call), never back
    // to the setter it left (`avoid`). The cutoff goes by the date of the NEW form
    // — the lead's registered_at is its first visit, always before the cutoff. The
    // Repeat Lead Agent decides only after its own settle wait, so none is needed.
    const rpRR = await repeatSql((s, a) => client.query(s, a))
    const repeatJoin = rpRR.ready ? `LEFT JOIN (${HELD_ROWS_SQL}) h ON h.h_phone = leads.phone` : ''
    const heldConds = ['h.h_phone IS NOT NULL',
      `(assigned_user_id IS NULL OR NOT EXISTS (SELECT 1 FROM users ou WHERE ou.id = leads.assigned_user_id AND ou.enabled IS NOT FALSE))`]
    if (cutAt) heldConds.push(`h.h_at >= $${cutAt}`)
    // "Uploaded leads" box OFF (the default): uploaded leads — and leads an upload
    // filed as re-registered — are left for a manager to give out by hand.
    if (!(await getAutoAssignUploads()).on) {
      fresh.push("COALESCE(source_detail, '') <> 'sheet-import'")
      heldConds.push('NOT h.h_upload')
    }
    const which = rpRR.ready
      ? `((${fresh.join(' AND ')}) OR (${heldConds.join(' AND ')}))`
      : fresh.filter((c) => !c.startsWith('h.')).join(' AND ')
    const cap = limit ? Math.min(Number(limit), 5000) : null
    // Oldest first, all states in ONE queue (a re-registered lead by its new form).
    // Locked so a Manual Assign running at the same moment can't take a lead this
    // run is about to hand out.
    const { rows: leads } = await client.query(
      `SELECT leads.phone, ${stateCase} AS state,
              ${leadFunnelKeySql('leads.funnel', 'leads.landing_page_url')} AS funnel,
              ${rpRR.ready ? 'h.h_phone IS NOT NULL' : 'false'} AS repeat,
              ${rpRR.ready ? 'h.h_left' : 'NULL::int'} AS left_id
         FROM leads ${repeatJoin}
        WHERE ${conds.join(' AND ')} AND ${which}
        ORDER BY ${rpRR.ready ? 'COALESCE(h.h_at, registered_at)' : 'registered_at'}, leads.phone
        ${cap ? `LIMIT ${cap}` : ''}
        FOR UPDATE OF leads SKIP LOCKED`,
      params,
    )
    for (const l of leads) if (l.left_id != null) l.avoid = [Number(l.left_id)]
    // Where the rotation stopped last time: whose turn is next, who is waiting.
    // restart (an admin pressing Done): lead #1 goes to the first setter and
    // nobody is waiting.
    const saved = await client.query(`SELECT value FROM settings WHERE key = 'rr_rotation' AND funnel = 'paid'`)
    let rotation = null
    try { rotation = JSON.parse(saved.rows[0]?.value || 'null') } catch { rotation = null }
    const shared = shareInRotation({ leads, callerIds: ids, statesFor, funnelsFor, rotation, restart })

    // Re-registered leads in this run (some may still sit on a switched-OFF setter).
    const repeatPhones = new Set(leads.filter((l) => l.repeat).map((l) => l.phone))
    let all = []
    if (shared.picks.length) {
      const { rows } = await client.query(
        `UPDATE leads l SET assigned_user_id = p.caller_id, assigned_at = now(), updated_at = now()
           FROM unnest($1::text[], $2::int[]) AS p(phone, caller_id)
          WHERE l.phone = p.phone AND (l.assigned_user_id IS NULL OR l.phone = ANY($3::text[]))
          RETURNING l.phone, p.caller_id`,
        [shared.picks.map((p) => p.phone), shared.picks.map((p) => p.callerId), [...repeatPhones]],
      )
      all = rows
    }
    if (shared.picks.length || restart) {
      await client.query(
        `INSERT INTO settings (key, funnel, value) VALUES ('rr_rotation', 'paid', $1)
         ON CONFLICT (key, funnel) DO UPDATE SET value = EXCLUDED.value`,
        [JSON.stringify(shared.rotation)],
      )
    }
    if (all.length) {
      const news = all.filter((r) => !repeatPhones.has(r.phone))
      if (news.length) {
        const values = news.map((_, i) => `($${i * 2 + 1}, $${i * 2 + 2}, 'fresh')`).join(',')
        const flat = news.flatMap((r) => [r.phone, r.caller_id])
        await client.query(
          `INSERT INTO lead_assignments (lead_phone, caller_id, kind) VALUES ${values}`,
          flat,
        )
      }
      // A re-registered lead becomes a Fresh "Repeat Lead" for its new setter,
      // exactly as when a manager hands it out (field reset, top of Assigned, the
      // repeat row marked as given, a 'repeat_assign' row). By: nobody (the agent).
      const repeatsTo = new Map()
      for (const r of all) {
        if (!repeatPhones.has(r.phone)) continue
        if (!repeatsTo.has(r.caller_id)) repeatsTo.set(r.caller_id, [])
        repeatsTo.get(r.caller_id).push(r.phone)
      }
      for (const [callerId, phones] of repeatsTo) await noteRepeatAssigned(client, phones, callerId, null)
      if (log) {
        // Only the leads that really changed hands (RETURNING), each with the
        // rotation's reason and the payment state it was shared under.
        const pickOf = new Map(shared.picks.map((p) => [p.phone, p]))
        const stateOf = new Map(leads.map((l) => [l.phone, l.state]))
        await logSetterShares(client, all.map((r) => {
          const p = pickOf.get(r.phone) || {}
          // A re-registered lead's reason reads 'repeat_turn' / 'repeat_owed' / 'repeat_next'.
          const why = repeatPhones.has(r.phone) && p.why ? `repeat_${p.why}` : p.why
          return { phone: r.phone, callerId: r.caller_id, state: stateOf.get(r.phone), why, passed: p.passed }
        }), log)
      }
    }
    await client.query('COMMIT')
    const perSetter = {}
    for (const r of all) perSetter[r.caller_id] = (perSetter[r.caller_id] || 0) + 1
    // shares → the Cron Jobs run log (each lead, its setter, why).
    const pickOf2 = new Map(shared.picks.map((p) => [p.phone, p]))
    const stateOf2 = new Map(leads.map((l) => [l.phone, l.state]))
    return { assigned: all.length, perSetter,
      shares: all.map((r) => ({ phone: r.phone, callerId: r.caller_id, state: stateOf2.get(r.phone), why: pickOf2.get(r.phone)?.why })) }
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {})
    throw e
  } finally {
    client.release()
  }
}

// Admin-only round-robin: distribute unassigned leads now AND (when a setter
// subset is chosen) save them as the active pool for the 5-minute scheduler.
adminRouter.post(
  '/caller/assign',
  ah(async (req, res) => {
    if (req.role !== 'admin') return res.status(403).json({ error: 'admins only' })
    const b = req.body || {}
    const limit = Number.isInteger(b.limit) && b.limit > 0 ? Math.min(b.limit, 5000) : null
    const funnel = b.funnel && b.funnel !== 'all' ? String(b.funnel) : null
    const batchCode = b.batchCode ? String(b.batchCode) : null
    // Whether an explicit selection (possibly empty) was sent. When true the
    // ticked setters govern EXACTLY: empty → assign to nobody. Only a fully
    // omitted callerIds field keeps the legacy "distribute to all" behaviour.
    const hasSelection = Array.isArray(b.callerIds)
    const allowIds = hasSelection ? b.callerIds.map(Number).filter(Boolean) : null
    // Per-caller payment-state rules. Omitted → leave the saved rules as they
    // are, so a caller that doesn't know about the gate can't silently widen it.
    const isMap = b.callerStates && typeof b.callerStates === 'object' && !Array.isArray(b.callerStates)
    const callerStates = isMap
      ? await setAutoAssignCallerStates(b.callerStates)
      : await getAutoAssignCallerStates()

    // The ticked setters are the pool. Save it (even empty, so unticking everyone
    // stops the scheduler) and only assign to exactly those setters. The pool is
    // sticky: it stays in force until an admin edits it again.
    if (hasSelection) {
      // setAutoAssignSetters stamps auto_assign_since to right now, BEFORE the
      // immediate pass below runs — so if that pass read the cutoff the normal
      // way (omitting `since`), it would only ever match leads registered in
      // the same instant the cutoff was just stamped, i.e. never any backlog.
      // The result the UI promises below ("N waiting leads distributed now")
      // would always be 0. `since: null` disables the cutoff for THIS ONE
      // immediate sweep only, so every currently-unassigned lead in a ticked
      // state is handed out now; the stored cutoff (already stamped) still
      // governs the scheduler's later runs, so it won't re-sweep the same
      // backlog a moment later.
      await setAutoAssignSetters(allowIds)
      if (!allowIds.length) return res.json({ ok: true, assigned: 0, perSetter: {}, callerStates })
      const result = await roundRobinAssign(allowIds, { limit, funnel, batchCode, callerStates, since: null, restart: true, log: 'done' })
      if (result.noSetters) return res.status(400).json({ error: 'no telecallers to assign to' })
      return res.json({ ok: true, assigned: result.assigned, perSetter: result.perSetter, callerStates })
    }

    // Legacy: no selection field → distribute across all telecallers, pool unchanged.
    const result = await roundRobinAssign(null, { limit, funnel, batchCode, callerStates })
    if (result.noSetters) return res.status(400).json({ error: 'no telecallers to assign to' })
    res.json({ ok: true, assigned: result.assigned, perSetter: result.perSetter, callerStates })
  }),
)

// ---- Agent page: HC Lead Assign Agent (lib/hc-agent.js) — admin only ----
// (Production's routes, unchanged — live since c20bb62; brought back 2026-11-16.)
// GET  /agents/hc?from&to  → settings + the agent's decisions (IST days of when it decided)
// PUT  /agents/hc          → { enabled?, historyDays?, factors?, deadlineMinutes? }
// POST /agents/hc/run      → one pass now (only while ON — OFF never touches a lead)
adminRouter.get('/agents/hc', ah(async (req, res) => {
  if (req.role !== 'admin') return res.status(403).json({ error: 'admins only' })
  await ensureAgentTables(query)
  const settings = await getAgentSettings(query)
  const args = []
  const conds = []
  const from = _ymd(req.query?.from), to = _ymd(req.query?.to)
  const DAY = `(g.created_at AT TIME ZONE 'Asia/Kolkata')::date`
  if (from) { args.push(from); conds.push(`${DAY} >= $${args.length}::date`) }
  if (to) { args.push(to); conds.push(`${DAY} <= $${args.length}::date`) }
  const { rows } = await query(
    `SELECT g.id, g.lead_phone, g.appt_at, g.status, g.priority, g.score, g.reason, g.created_at, g.updated_at,
            l.name AS lead_name, s.name AS setter_name, c.name AS coach_name,
            l.hc_user_id AS current_coach_id, cc.name AS current_coach_name, l.appt_at AS lead_appt_at
       FROM agent_hc_log g
       LEFT JOIN leads l ON l.phone = g.lead_phone
       LEFT JOIN users s ON s.id = COALESCE(g.setter_id, l.assigned_user_id)
       LEFT JOIN users c ON c.id = g.coach_id
       LEFT JOIN users cc ON cc.id = l.hc_user_id
      ${conds.length ? `WHERE ${conds.join(' AND ')}` : ''}
      ORDER BY g.created_at DESC
      LIMIT 500`, args)
  // Rows the agent was still waiting on that the world has since overtaken:
  // someone else gave the lead a coach, or the 1:1 was moved / cancelled (the
  // agent then logs the new time as its own row).
  const sameTime = (a, b) => a && b && new Date(a).getTime() === new Date(b).getTime()
  const shaped = rows.map((r) => {
    if (r.status === 'assigned') return r
    if (r.current_coach_id) return { ...r, status: 'taken', reason: `${r.current_coach_name || 'A coach'} took it before the agent could. ${r.reason}` }
    if (!sameTime(r.appt_at, r.lead_appt_at)) return { ...r, status: 'moved', reason: r.lead_appt_at ? 'The appointment was moved to another time — see the newer row.' : 'The appointment was cancelled.' }
    return r
  })
  res.json({ settings, factors: HC_AGENT_FACTORS, rows: shaped })
}))

adminRouter.put('/agents/hc', ah(async (req, res) => {
  if (req.role !== 'admin') return res.status(403).json({ error: 'admins only' })
  const b = req.body || {}
  const patch = {}
  if (typeof b.enabled === 'boolean') patch.enabled = b.enabled
  if (b.historyDays != null) patch.historyDays = Number(b.historyDays)
  if (Array.isArray(b.factors)) patch.factors = b.factors.map(String)
  if (b.deadlineMinutes != null) patch.deadlineMinutes = Number(b.deadlineMinutes)
  const settings = await saveAgentSettings(query, patch)
  auditSystem('HC agent settings', 'Agent', `HC Lead Assign Agent ${settings.enabled ? 'ON' : 'OFF'} · ${settings.historyDays}d · ${settings.factors.join(', ') || 'no details'}`, 'settings')
  res.json({ settings })
}))

adminRouter.post('/agents/hc/run', ah(async (req, res) => {
  if (req.role !== 'admin') return res.status(403).json({ error: 'admins only' })
  const settings = await getAgentSettings(query)
  if (!settings.enabled) return res.status(409).json({ error: 'Switch the agent ON first — while it is OFF the old process runs.' })
  const result = await hcAgentTick({ query })
  res.json(result)
}))

// ---- Repeat Lead Agent (lib/repeat-leads.js) --------------------------------
// The locked read the agent decides from — the app's shared lead rules (booked,
// consulted, converted, no-show, show state), so it reads a lead exactly as the
// setter screens do. owner_last_touch_at = the owner's latest call or saved form
// on this lead (the 20-minute grace before a clear).
export const REPEAT_SNAPSHOT_SQL = `SELECT l.phone, l.name, l.registered_at, l.assigned_user_id, l.appt_at, l.hc_user_id,
       l.completed_at, l.follow_up_at, l.next_batch_parked,
       (COALESCE(l.batch_code, '') = 'TEST' OR COALESCE(l.source, '') = 'test') AS is_test,
       ou.name AS owner_name,
       (ou.id IS NOT NULL AND ou.is_active IS NOT FALSE AND ou.enabled IS NOT FALSE) AS owner_live,
       ${bookedSql('l.')} AS booked,
       ${consultedSql('l.')} AS consulted,
       (COALESCE(${convertedSql('l.')}, false) OR (${MIRROR_PROG_CONV}) IS NOT NULL) AS converted,
       COALESCE(l.hc_data->>'showup', '') = 'false' AS coach_no_show,
       ${lastNoShowAtSql('l.')} AS last_no_show_at,
       COALESCE(l.last_note_outcome, (SELECT c.outcome FROM call_notes c WHERE c.lead_phone = l.phone
                                       ORDER BY c.created_at DESC, c.id DESC LIMIT 1)) AS last_outcome,
       (SELECT max(c.created_at) FROM call_notes c WHERE c.lead_phone = l.phone) AS last_note_saved_at,
       ${showStateSql('l.')} AS show_state,
       -- the health coach's side: their status, payment mode, who and whether still on
       l.hc_status, lower(COALESCE(l.hc_data->>'status', '')) AS hc_result,
       lower(COALESCE(l.hc_data->>'payment_mode', '')) AS pay_mode,
       hu.name AS coach_name, (hu.id IS NOT NULL AND hu.enabled IS NOT FALSE) AS coach_live,
       -- "not touched": no call was ever dialled to it either
       EXISTS (SELECT 1 FROM calls k2 WHERE k2.lead_phone = l.phone) AS any_call,
       GREATEST(
         (SELECT max(k.created_at) FROM calls k WHERE k.caller_id = l.assigned_user_id AND k.lead_phone = l.phone),
         (SELECT max(c.created_at) FROM call_notes c WHERE c.caller_id = l.assigned_user_id AND c.lead_phone = l.phone)) AS owner_last_touch_at
  FROM leads l
  LEFT JOIN users ou ON ou.id = l.assigned_user_id
  LEFT JOIN users hu ON hu.id = l.hc_user_id
 WHERE l.phone = $1
 FOR UPDATE OF l`

// One pass of the agent (index.js runs it every minute where ENABLE_REPEAT_LEADS
// is set — the live server only). After each real decision: the booking setter
// gets "Contact now", the cleared setter's open screens hear the lead moved, and
// the Sales team hears a repeat lead is waiting in Unassigned.
export async function runRepeatLeads() {
  return repeatLeadsTick({
    pool,
    snapshotSql: REPEAT_SNAPSHOT_SQL,
    notify: {
      // With the health coach (follow up / partial payment / form not filed): the
      // COACH is alerted — live on their screen and as a desktop notification.
      coach: async (l) => {
        try { publish(l.hc_user_id, 'lead.repeat', { phone: l.phone, kind: 'coach' }) } catch { /* best-effort */ }
        await sendPush([l.hc_user_id], { title: 'Your lead came back — call them soon', body: `${l.name || l.phone} registered again while on your follow up.`, open: 'appointments', tag: `repeat-${l.phone}` })
      },
      contactNow: async (l) => {
        try { publish(l.assigned_user_id, 'lead.repeat', { phone: l.phone, kind: 'contact_now' }) } catch { /* best-effort */ }
        await sendPush([l.assigned_user_id], { title: 'Repeat lead — contact now', body: `${l.name || l.phone} registered again. It is at the top of Assigned.`, open: 'assigned', tag: `repeat-${l.phone}` })
      },
      moved: async (setterId, l) => {
        try { publish(setterId, 'lead.moved', { phone: l.phone, reason: 'repeat' }) } catch { /* best-effort */ }
      },
      held: async (l) => {
        try { publishAdmin('lead.repeat_held', { phone: l.phone }) } catch { /* best-effort */ }
        await sendPush(await usersWithPage(['appointfix']), { title: 'Repeat lead waiting', body: `${l.name || l.phone} registered again and is waiting in Unassigned.`, open: 'sales', tag: `repeat-${l.phone}` })
      },
    },
  })
}

// Agent page: the switch (Off · Dry run · On) and what the agent decided.
// GET never creates the table (a page read must not change the database).
adminRouter.get('/agents/repeat', ah(async (req, res) => {
  if (req.role !== 'admin') return res.status(403).json({ error: 'admins only' })
  const settings = await getRepeatSettings(query)
  const days = [1, 7, 15, 30].includes(Number(req.query?.days)) ? Number(req.query.days) : 7
  let rows = []
  if (await repeatReady(query)) {
    ;({ rows } = await query(
      `SELECT r.id, r.phone, r.arrived_at, r.visit_no, r.lead_state, r.action, r.dry_run, r.reason,
              r.created_at, r.assigned_at, l.name AS lead_name,
              pu.name AS prev_setter, tu.name AS assigned_to_name, bu.name AS assigned_by_name,
              cu.name AS current_setter
         FROM lead_repeats r
         LEFT JOIN leads l ON l.phone = r.phone
         LEFT JOIN users pu ON pu.id = r.prev_setter_id
         LEFT JOIN users tu ON tu.id = r.assigned_to
         LEFT JOIN users bu ON bu.id = r.assigned_by
         LEFT JOIN users cu ON cu.id = l.assigned_user_id
        WHERE r.created_at >= now() - make_interval(days => $1::int)
        ORDER BY r.id DESC LIMIT 500`, [days]))
  }
  res.json({
    settings, days,
    jobOnThisServer: process.env.ENABLE_REPEAT_LEADS === 'true',
    stateLabels: REPEAT_STATE_LABEL, actionLabels: REPEAT_ACTION_LABEL,
    rows,
  })
}))
adminRouter.put('/agents/repeat', ah(async (req, res) => {
  if (req.role !== 'admin') return res.status(403).json({ error: 'admins only' })
  const mode = String(req.body?.mode || '')
  if (!['off', 'dry_run', 'on'].includes(mode)) return res.status(400).json({ error: 'mode must be off, dry_run or on' })
  let by = 'Admin'
  if (req.userId) {
    const { rows: [u] } = await query(`SELECT name FROM users WHERE id = $1`, [req.userId])
    by = u?.name || 'Manager'
  }
  const settings = await saveRepeatSettings(query, mode, by)
  auditSystem('Repeat lead agent', 'Agent', `Repeat Lead Agent → ${mode === 'dry_run' ? 'DRY RUN' : mode.toUpperCase()}`, 'settings')
  res.json({ settings })
}))

// Setter Lead Logic Agent (Agent page): its switch, the Leads Logic set-up it
// runs with, where the rotation stands, and the leads it shared (?days=1|7|15|30).
// Reads only — the record table is never created by this (lib/setter-agent.js).
adminRouter.get('/agents/setter', ah(async (req, res) => {
  if (req.role !== 'admin') return res.status(403).json({ error: 'admins only' })
  const days = [1, 7, 15, 30].includes(Number(req.query?.days)) ? Number(req.query.days) : 7
  const [agent, poolIds, callerStates, since, rot, users, log, uploads, callerFunnels, customFunnels] = await Promise.all([
    getSetterAgent(),
    getAutoAssignSetters(),
    getAutoAssignCallerStates(),
    getAutoAssignSince(),
    query(`SELECT value FROM settings WHERE key = 'rr_rotation' AND funnel = 'paid'`),
    query(`SELECT id, name, role, enabled FROM users`),
    // ?log=0: the page now reads the shares one page at a time from /agents/setter/log.
    String(req.query?.log) === '0' ? { rows: [], capped: false } : setterAgentLog(days),
    getAutoAssignUploads(),
    getAutoAssignCallerFunnels(),
    getCustomFunnels(),
  ])
  let rotation = null
  try { rotation = JSON.parse(rot.rows[0]?.value || 'null') } catch { rotation = null }
  const names = Object.fromEntries(users.rows.map((u) => [String(u.id), u.name]))
  // The pool as roundRobinAssign sees it: enabled telecallers only, in turn (id) order.
  const live = new Set(users.rows.filter((u) => u.role === 'telecaller' && u.enabled !== false).map((u) => u.id))
  const pool = (poolIds || []).map(Number).filter(Boolean).sort((a, b) => a - b).map((id) => ({
    id, name: names[String(id)] || `#${id}`, states: callerStates?.[String(id)] || [], active: live.has(id),
    funnels: callerFunnels?.[String(id)] || [], // [] = every funnel
  }))
  const inPool = new Set(pool.filter((p) => p.active).map((p) => p.id))
  res.json({
    ...agent,
    runsHere: process.env.ENABLE_AUTO_ASSIGN === 'true',
    // Every setter who can be picked on the agent page (switched-on telecallers, turn order).
    setters: users.rows.filter((u) => u.role === 'telecaller' && u.enabled !== false)
      .sort((a, b) => a.id - b.id).map((u) => ({ id: u.id, name: u.name })),
    everyMinutes: 5,
    since: since || null,
    uploads, // { on, at, by } — the "Uploaded leads" box
    pool,
    // The funnels a setter can be given (the Funnels dropdown in each set-up row).
    funnelOptions: [...ROTATION_FUNNELS.map((value) => ({ value })), ...customFunnels.map((f) => ({ value: f.value, label: f.label }))],
    next: rotation?.next != null && inPool.has(Number(rotation.next)) ? Number(rotation.next) : (pool.find((p) => p.active)?.id ?? null),
    waiting: (rotation?.waiting || []).map(Number).filter((id) => inPool.has(id)),
    names,
    days,
    rows: log.rows,
    capped: log.capped,
  })
}))

// One page of the leads the agent shared (server-side pagination, 2026-12-02):
// ?days=1|7|15|30&offset&limit&q&setter&source → { rows, total, all, tally }.
adminRouter.get('/agents/setter/log', ah(async (req, res) => {
  if (req.role !== 'admin') return res.status(403).json({ error: 'admins only' })
  const days = [1, 7, 15, 30].includes(Number(req.query?.days)) ? Number(req.query.days) : 7
  const { offset, limit, q, setter, source } = req.query || {}
  res.json({ days, ...(await setterAgentLogPage({ days, offset, limit, q, setter, source })) })
}))

// Switch the agent on or off. Saved in settings; the 5-minute scheduler reads it
// on every run, so it takes effect within 5 minutes. (Audit Logs record it.)
// Switching ON marks "from now on" (auto_assign_since): the agent shares the
// leads that come in after that moment, never a backlog that piled up while it
// was off (those are shared by hand, or by Done in Leads Logic).
adminRouter.put('/agents/setter', ah(async (req, res) => {
  if (req.role !== 'admin') return res.status(403).json({ error: 'admins only' })
  if (typeof req.body?.on !== 'boolean') return res.status(400).json({ error: 'on must be true or false' })
  let by = 'Super admin'
  if (req.userId) {
    const { rows } = await query(`SELECT name FROM users WHERE id = $1`, [req.userId])
    by = rows[0]?.name || by
  }
  const before = await getSetterAgent()
  const saved = await setSetterAgent(req.body.on, by)
  if (saved.on && !before.on) await setAutoAssignSince(new Date().toISOString())
  res.json({ ok: true, ...saved })
}))

// The "Uploaded leads" box (top right of the set-up table): ON = the agent also
// shares uploaded leads; OFF = they are given out by hand only. Saved at once,
// read by the agent on its next run. (Audit Logs record the request.)
adminRouter.put('/agents/setter/uploads', ah(async (req, res) => {
  if (req.role !== 'admin') return res.status(403).json({ error: 'admins only' })
  if (typeof req.body?.on !== 'boolean') return res.status(400).json({ error: 'on must be true or false' })
  let by = 'Super admin'
  if (req.userId) {
    const { rows } = await query(`SELECT name FROM users WHERE id = $1`, [req.userId])
    by = rows[0]?.name || by
  }
  res.json({ ok: true, uploads: await setAutoAssignUploads(req.body.on, by) })
}))

// Save the agent's set-up from its own page (the user's call, 2026-11-16): which
// setters take part and which payment states each one takes — the same settings
// Leads Logic edits. Unlike Leads Logic → Done this shares NOTHING by itself:
// the agent, once switched ON, does the sharing. The rotation carries on (a
// setter who left the pool simply drops out of it).
// Only on the server that runs the agent (ENABLE_AUTO_ASSIGN): a local copy
// points at the live database, and a live server without the agent switch
// would start sharing leads to these setters at once, switch or no switch.
adminRouter.put('/agents/setter/setup', ah(async (req, res) => {
  if (req.role !== 'admin') return res.status(403).json({ error: 'admins only' })
  if (process.env.ENABLE_AUTO_ASSIGN !== 'true') {
    return res.status(409).json({ error: 'live_only', message: 'The set-up can only be saved on the live server.' })
  }
  const b = req.body || {}
  if (!Array.isArray(b.callerIds) || !b.callerStates || typeof b.callerStates !== 'object' || Array.isArray(b.callerStates)) {
    return res.status(400).json({ error: 'callerIds (list) and callerStates (map) are required' })
  }
  const asked = [...new Set(b.callerIds.map(Number).filter((n) => Number.isInteger(n) && n > 0))]
  const { rows: ok } = await query(
    `SELECT id FROM users WHERE role = 'telecaller' AND enabled IS NOT FALSE AND id = ANY($1::int[])`, [asked])
  const ids = ok.map((r) => r.id).sort((x, y) => x - y)
  const states = await setAutoAssignCallerStates(Object.fromEntries(ids.map((id) => [String(id), b.callerStates[String(id)] || []])))
  // Funnels per setter (optional; omitted = leave the saved picks as they are).
  const funnels = b.callerFunnels && typeof b.callerFunnels === 'object' && !Array.isArray(b.callerFunnels)
    ? await setAutoAssignCallerFunnels(Object.fromEntries(ids.map((id) => [String(id), b.callerFunnels[String(id)] || []])))
    : await getAutoAssignCallerFunnels()
  // A setter with no payment state ticked would receive nothing — keep them out.
  const pool = ids.filter((id) => (states[String(id)] || []).length)
  await query(
    `INSERT INTO settings (key, funnel, value) VALUES ($1, 'paid', $2)
     ON CONFLICT (key, funnel) DO UPDATE SET value = EXCLUDED.value`,
    [POOL_KEY.current, JSON.stringify(pool)],
  )
  res.json({ ok: true, pool, callerStates: states, callerFunnels: funnels })
}))

// Admin: per-setter assignment tallies for the Appoint Fix → Leads Logic board.
adminRouter.get(
  '/caller/setter-stats',
  ah(async (req, res) => {
    if (req.role !== 'admin') return res.status(403).json({ error: 'admins only' })
    const { rows } = await query(
      `SELECT u.id, u.name, u.phone,
              COUNT(l.phone)                                            AS assigned,
              COUNT(l.phone) FILTER (WHERE l.completed_at IS NOT NULL)  AS completed,
              COUNT(l.phone) FILTER (WHERE l.completed_at IS NULL
                                       AND l.next_batch_parked IS NOT TRUE) AS open,
              -- Exactly what the setter's "Assigned" work-now page lists: open,
              -- not parked, and either never called or a due call-back.
              COUNT(l.phone) FILTER (WHERE l.completed_at IS NULL
                                       AND l.next_batch_parked IS NOT TRUE
                                       AND ((${asL(CALLER_NEVER_CALLED)} AND NOT ${bookedSql('l.')})
                                            OR (l.follow_up_at IS NOT NULL AND l.follow_up_at <= now()))) AS assigned_page,
              COUNT(l.phone) FILTER (WHERE l.paid IS TRUE)              AS pay_success,
              COUNT(l.phone) FILTER (WHERE l.payment_status = 'failed') AS pay_failed,
              COUNT(l.phone) FILTER (WHERE ${LEAD_ORDER_CREATED.replace(/(paid|payment_status)/g, 'l.$1')}) AS order_created,
              COUNT(l.phone) FILTER (WHERE lower(l.last_note_interested) = 'yes') AS interested,
              COUNT(l.phone) FILTER (WHERE ${bookedSql('l.')})     AS appoint_fixed, -- unified rule
              COUNT(l.phone) FILTER (WHERE l.last_note_outcome = 'not_interested') AS not_interested,
              COUNT(l.phone) FILTER (WHERE l.last_note_outcome = 'not_picked')    AS dnp,
              COUNT(l.phone) FILTER (WHERE l.last_note_outcome = 'follow_up')     AS follow_up,
              COUNT(l.phone) FILTER (WHERE ${showedFromBookingSql('l.')})         AS showup
         FROM users u
         LEFT JOIN leads l ON l.assigned_user_id = u.id
        WHERE u.role = 'telecaller' AND u.enabled IS NOT FALSE
        GROUP BY u.id, u.name, u.phone
        ORDER BY u.id`,
    )
    const unassigned = await query(`SELECT COUNT(*) AS n FROM leads WHERE assigned_user_id IS NULL`)
    // The pool no longer rolls with the batch — a setter picked here keeps
    // receiving until an admin edits the selection.
    const pool = await getAutoAssignSetters()
    const callerStates = await getAutoAssignCallerStates()
    res.json({ setters: rows, unassigned: Number(unassigned.rows[0]?.n || 0), pool, callerStates })
  }),
)

// Manual assignment picker — how many UNASSIGNED leads (in a date range, scoped
// by funnel tier + batch) exist, and each telecaller's current open load. Feeds
// the "Manual Lead Assignment" modal.
// Payment-status buckets — reused for the Manual Assign filter (multi-select).
const ASSIGN_PS = {
  success: LEAD_PAY_SUCCESS,
  failed: LEAD_PAY_FAILED,
  order_created: LEAD_ORDER_CREATED,
}
const parsePayStatuses = (v) => {
  const arr = Array.isArray(v) ? v : (typeof v === 'string' && v ? v.split(',') : [])
  return arr.map((s) => String(s).trim()).filter((s) => ASSIGN_PS[s])
}
// `rp` = repeatSql(): a re-registered lead held for a manager is never dealt out by
// count — Manual Assign takes the OLDEST first, and its old registration date put
// it at the front (the user's call, 2026-11-27). A manager gives it out with Move.
function assignConds(q, { from, to, funnel, batch, payStatuses }, rp = null) {
  const conds = ['assigned_user_id IS NULL']
  if (rp?.ready) conds.push(`NOT ${rp.held('leads.')}`)
  const params = []
  const tier = tierSql(funnel)
  if (tier) conds.push(tier)
  if (from) { params.push(from); conds.push(`registered_at >= $${params.length}`) }
  if (to) { params.push(to); conds.push(`registered_at <= $${params.length}`) }
  if (batch) { params.push(batch); conds.push(`batch_code = $${params.length}`) }
  // Any of the ticked payment statuses (OR). None ticked = no filter.
  const ps = parsePayStatuses(payStatuses)
  if (ps.length) conds.push(`(${ps.map((s) => ASSIGN_PS[s]).join(' OR ')})`)
  return { where: conds.join(' AND '), params }
}
const parseTs = (v) => { const d = new Date(String(v || '')); return isNaN(d.getTime()) ? null : d.toISOString() }

adminRouter.get(
  '/caller/assignable',
  ah(async (req, res) => {
    if (req.role !== 'admin') return res.status(403).json({ error: 'admins only' })
    const filt = { from: parseTs(req.query?.from), to: parseTs(req.query?.to),
      funnel: req.query?.funnel, batch: req.query?.batch ? String(req.query.batch) : null,
      payStatuses: req.query?.payStatuses }
    const { where, params } = assignConds(query, filt, await repeatSql(query))
    const cnt = await query(`SELECT COUNT(*) AS n FROM leads WHERE ${where}`, params)
    const callers = await query(
      `SELECT u.id, u.name,
              COUNT(l.phone) FILTER (WHERE l.completed_at IS NULL
                                       AND l.next_batch_parked IS NOT TRUE) AS open
         FROM users u
         LEFT JOIN leads l ON l.assigned_user_id = u.id
        WHERE u.role = 'telecaller' AND u.enabled IS NOT FALSE
        GROUP BY u.id, u.name
        ORDER BY u.name`,
    )
    res.json({
      unassigned: Number(cnt.rows[0]?.n || 0),
      callers: callers.rows.map((r) => ({ id: r.id, name: r.name, open: Number(r.open) })),
    })
  }),
)

// Assign a specific COUNT of unassigned leads (oldest first, in the same date
// range / funnel / batch filters) to each chosen caller. One transaction; each
// UPDATE marks leads assigned so the next allocation can't re-pick them.
adminRouter.post(
  '/caller/manual-assign',
  ah(async (req, res) => {
    if (req.role !== 'admin') return res.status(403).json({ error: 'admins only' })
    const b = req.body || {}
    const filt = { from: parseTs(b.from), to: parseTs(b.to), funnel: b.funnel, batch: b.batch ? String(b.batch) : null, payStatuses: b.payStatuses }
    const allocations = (Array.isArray(b.allocations) ? b.allocations : [])
      .map((a) => ({ callerId: Number(a.callerId), count: Math.max(0, Math.floor(Number(a.count) || 0)) }))
      .filter((a) => a.callerId && a.count > 0)
    if (!allocations.length) return res.status(400).json({ error: 'nothing to assign' })
    { // a switched-OFF user can't be handed new leads
      const off = await query(`SELECT 1 FROM users WHERE id = ANY($1::int[]) AND enabled = false`, [allocations.map((a) => a.callerId)])
      if (off.rowCount) return res.status(400).json({ error: 'one of the chosen callers is switched off' })
    }

    const rpA = await repeatSql(query)
    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      const perSetter = {}
      let assigned = 0
      for (const a of allocations) {
        const { where, params } = assignConds(client, filt, rpA)
        const p = [...params, a.count, a.callerId]
        const { rows } = await client.query(
          `WITH pick AS (
             SELECT phone FROM leads
              WHERE ${where}
              ORDER BY registered_at
              LIMIT $${params.length + 1}
              FOR UPDATE SKIP LOCKED
           ),
           upd AS (
             UPDATE leads l SET assigned_user_id = $${params.length + 2}, assigned_at = now(), updated_at = now()
               FROM pick WHERE l.phone = pick.phone
             RETURNING l.phone
           )
           SELECT phone FROM upd`,
          p,
        )
        if (rows.length) {
          const values = rows.map((_, i) => `($${i * 2 + 1}, $${i * 2 + 2}, 'manual')`).join(',')
          const flat = rows.flatMap((r) => [r.phone, a.callerId])
          await client.query(`INSERT INTO lead_assignments (lead_phone, caller_id, kind) VALUES ${values}`, flat)
          await noteRepeatAssigned(client, rows.map((r) => r.phone), a.callerId, req.userId)
        }
        perSetter[a.callerId] = rows.length
        assigned += rows.length
      }
      await client.query('COMMIT')
      res.json({ ok: true, assigned, perSetter })
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {})
      res.status(500).json({ error: e.message })
    } finally {
      client.release()
    }
  }),
)

// ---- Mega Filter (All Leads + Sales Dashboard) — shared extra conditions ----
// Unlike mirrorLeadFilters (which owns its own {conds,params} pair and a fixed
// `l`/`cn` alias), these take the CALLER's bind()/conds so they can be dropped
// into any of the Sales-Dashboard family of hand-rolled queries, each of which
// has its own per-block param array and lead-row alias ('leads' bare, or 'l').
// tag/subtag/sugar/age/gender/professional/location read the lead's LATEST
// call_notes row — the caller must join it in as `cn` (see CN_LATERAL_SQL).
function CN_LATERAL_SQL(leadAlias) {
  return `LEFT JOIN LATERAL (
    SELECT lead_tag, outcome_subtag, sugar_level, age, gender, professional, location
      FROM call_notes WHERE lead_phone = ${leadAlias}.phone
      ORDER BY created_at DESC LIMIT 1
  ) cn ON TRUE`
}
// A 5-bucket lead status, for the Sales Dashboard's colour-coded status chart
// (DNP / Junk / Callback / Consult / Converted). Priority order top-down: a
// paid lead is CONVERTED even if it also has an old DNP tag; a consulted lead
// (hc_status='done') is CONSULT unless it went on to convert; otherwise the
// setter's latest call tag (DNP/JUNK/CALL BACK) applies. Requires CN_LATERAL_SQL
// already joined as `cn`. Needs LEAD_CONVERTED in scope (module-level const).
function STATUS_CASE_SQL(leadAlias) {
  const a = leadAlias
  return `CASE
    WHEN (${a}.converted IS TRUE OR (${a}.hc_status = 'done' AND (${a}.hc_data->>'status' = 'paid' AND COALESCE(${a}.hc_data->>'conv_pending', '') <> 'true'))) THEN 'CONVERTED'
    WHEN ${a}.hc_status = 'done' THEN 'CONSULT'
    WHEN cn.lead_tag = 'DNP' THEN 'DNP'
    WHEN cn.lead_tag = 'JUNK' THEN 'JUNK'
    WHEN cn.lead_tag = 'CALL BACK' THEN 'CALLBACK'
    ELSE NULL END`
}
// The demographic dashboard columns' status DROPDOWN — a wider set of
// funnel-stage / payment-state-crossed-with-outcome filters than the 5-value
// STATUS_CASE_SQL chart bucket. Each entry is a stand-alone boolean predicate
// (not a mutually-exclusive CASE) since this is a single filter pick, not a
// stacked-bar partition — "Consultation Done" and "Converted" can and do
// overlap here (Consultation Done = every hc_status='done' lead, matching the
// Sales Board tile, not the CASE's converted-excluded 'CONSULT' bucket).
const DEMO_STATUS_PRED = {
  APPT_FIXED: LEAD_APPT_FIXED,
  CONSULT_DONE: LEAD_CONSULT_DONE,
  NOT_CONVERTED: `(${LEAD_CONSULT_DONE} AND NOT ${LEAD_CONVERTED})`,
  PS_CONVERTED: `(${LEAD_PAY_SUCCESS} AND ${LEAD_CONVERTED})`,
  PS_NOT_CONVERTED: `(${LEAD_PAY_SUCCESS} AND NOT ${LEAD_CONVERTED})`,
  PF_CONVERTED: `(${LEAD_PAY_FAILED} AND ${LEAD_CONVERTED})`,
  PF_NOT_CONVERTED: `(${LEAD_PAY_FAILED} AND NOT ${LEAD_CONVERTED})`,
  OC_CONVERTED: `(${LEAD_ORDER_CREATED} AND ${LEAD_CONVERTED})`,
  OC_NOT_CONVERTED: `(${LEAD_ORDER_CREATED} AND NOT ${LEAD_CONVERTED})`,
}
// Keys whose predicate is scoped to CONVERTED leads — dated by conversion/
// payment date (like statusFilter === 'CONVERTED' already was), not
// registration, so the count matches the Sales Board's own conversion tiles.
const DEMO_STATUS_DATE_BY_CONV = new Set(['PS_CONVERTED', 'PF_CONVERTED', 'OC_CONVERTED'])
// Bottom-block statuses that have a matching Sales Board funnel stage are
// dated the SAME way as that funnel tile (its `basis` toggle — see funnelToggle
// in /sales-dashboard) instead of by registration, so the two numbers tie out:
//   'activity' (default) — when the step HAPPENED in the window:
//       appt    → an appointment was BOOKED (call note with appt_dt created in range)
//       consult → the coach FILED the consult (hc_data.saved_at in range)
//       conv    → the payment/conversion date (PD_DATE_SQL) is in range
//   'appt' — the appointment's own date falls in the window, for every step.
// Statuses with no funnel stage (DNP, payment-state → Not Converted) keep
// their registration dating. Only when the caller sends `basis` (the Sales
// Board does) — other users of the same status values (chart cards, Goals)
// are unchanged.
const STATUS_WINDOW = {
  APPT_FIXED: { kind: 'appt', pred: LEAD_APPT_FIXED },
  CONSULT_DONE: { kind: 'consult', pred: LEAD_CONSULT_DONE },
  NOT_CONVERTED: { kind: 'consult', pred: DEMO_STATUS_PRED.NOT_CONVERTED },
  CONVERTED: { kind: 'conv', pred: LEAD_CONVERTED },
  PS_CONVERTED: { kind: 'conv', pred: DEMO_STATUS_PRED.PS_CONVERTED },
  PF_CONVERTED: { kind: 'conv', pred: DEMO_STATUS_PRED.PF_CONVERTED },
  OC_CONVERTED: { kind: 'conv', pred: DEMO_STATUS_PRED.OC_CONVERTED },
}
const statusWindow = (req) => (req.query?.basis && STATUS_WINDOW[String(req.query?.status || '').trim()]) || null
function statusWindowSql(req, leadAlias, bind, from, to) {
  const sw = statusWindow(req)
  const a = leadAlias ? `${leadAlias}.` : ''
  const has = Boolean(from && to)
  // Bind the window ONCE: funnelStageSql builds all three stages, and an unused
  // bound parameter makes Postgres reject the query.
  const fB = has ? bind(from) : null; const tB = has ? bind(to) : null
  const inRange = (expr) => (has ? `${expr} BETWEEN ${fB}::date AND ${tB}::date` : `${expr} IS NOT NULL`)
  // Same unified stage rules as the funnel tiles (funnelStageSql).
  const stage = funnelStageSql({ p: a, basis: basisOf(req), inRange })
  if (sw.kind === 'appt') return `(${sw.pred} AND ${stage.appt})`
  if (sw.kind === 'consult') return `(${sw.pred} AND ${stage.consult})`
  return `(${sw.pred} AND ${stage.conv})`
}

// Same status dropdown, applied to a query that isn't itself scoped to
// totalLeads (Sales Board's row-2 cards: calling activity, appointment
// stages, conversions by coach, setters, appointment types). Deliberately
// does NOT switch date basis the way /sales-dashboard-leads' totalLeads
// branch does (DEMO_STATUS_DATE_BY_CONV) — each of these queries already
// dates itself correctly for its own metric (registration, appointment
// event, or payment date), and forcing one shared basis across five
// differently-dated aggregations would make some of them wrong instead of
// making them agree.
//
// Exception — statuses with a funnel stage (STATUS_WINDOW): a query passes
// `win` ({ from, to }) and drops its own date condition, so the bottom block
// counts them the way the funnel tile does (statusWindowSql). Without `win`
// it stays a plain predicate.
function applyDemoStatus(req, leadAlias, bind, conds, win = null) {
  const demoStatus = String(req.query?.status || '').trim()
  if (!demoStatus) return
  if (win && statusWindow(req)) { conds.push(statusWindowSql(req, leadAlias, bind, win.from, win.to)); return }
  if (DEMO_STATUS_PRED[demoStatus]) conds.push(DEMO_STATUS_PRED[demoStatus])
  else if (demoStatus === 'CONVERTED') conds.push(LEAD_CONVERTED)
  else conds.push(`(${STATUS_CASE_SQL(leadAlias)}) = ${bind(demoStatus)}`)
}

function applyMegaListConds(req, bind, conds) {
  // `ci` = match ignoring case / stray spaces (sub tags are typed by hand: "Busy" and "busy" are one sub tag).
  const inColMega = (col, v, ci = false) => {
    const vals = String(v ?? '').split(',').map((x) => (ci ? subtagKeyJs(x) : x.trim())).filter(Boolean)
    if (!vals.length) return
    conds.push(`${ci ? subtagKeySql(col) : col} = ANY(${bind(vals)}::text[])`)
  }
  inColMega('cn.lead_tag', req.query?.tag)
  inColMega('cn.outcome_subtag', req.query?.subtag, true)
  inColMega('cn.sugar_level', req.query?.sugar)
  inColMega('cn.age', req.query?.age)
  inColMega('cn.gender', req.query?.gender)
  inColMega('cn.professional', req.query?.professional)
  inColMega('cn.location', req.query?.location)
}
function applyMegaOwnerConds(req, leadAlias, bind, conds) {
  const ids = (raw) => String(raw || '').split(',').map((s) => Number(s.trim())).filter((n) => Number.isInteger(n) && n > 0)
  const setterIds = ids(req.query?.setter)
  if (setterIds.length) {
    const own = `= ANY(${bind(setterIds)}::int[])`
    const a = `${leadAlias}.`
    const rp = repeatSqlNow(query)
    // A lead a repeat moved away (Repeat Lead Agent) belongs, in a setter's view, to
    // the setter(s) who BOOKED it — so the old setter's Appointment Fixed never
    // drops and the new one never gets a booking they didn't make — and to its new
    // owner while nobody has booked it. Every other lead: the owner, as always.
    conds.push(`((${a}assigned_user_id ${own} AND NOT ${rp.moved(a)})
          OR (${rp.moved(a)} AND (${bookedBySql(a, own)} OR (${a}assigned_user_id ${own} AND NOT ${bookedSql(a)}))))`)
  }
  const hcIds = ids(req.query?.hc)
  if (hcIds.length) conds.push(`${leadAlias}.hc_user_id = ANY(${bind(hcIds)}::int[])`)
}
// 1:1 consult level (hc_data.level, picked by the coach after "Showed up") —
// Mega Filter `level=level1,level2`. Applied wherever the HC-status filter is,
// so every Sales Board query honours it. Values are whitelisted, so they're
// inlined rather than bound (this helper has no `bind`, like hcStatus).
// L1 · L2 · L1 & L2 are three separate groups (the user's call, 2026-11-19 evening): Level 1 = only
// 'level 1', L1 & L2 = only 'level 1 & 2', Level 2 = 'level 2' plus a lead with no level recorded (not
// consulted yet, or none picked), so the three always add up to All levels. Picking all three shows all.
const MEGA_LEVELS = { level1: 'level 1', level2: 'level 2', level12: 'level 1 & 2' }
function applyMegaLevel(req, leadAlias, conds) {
  const keys = [...new Set(String(req.query?.level || '').split(',').map((v) => v.trim()).filter((v) => MEGA_LEVELS[v]))]
  if (!keys.length || keys.length === Object.keys(MEGA_LEVELS).length) return
  const lv = `COALESCE(${leadAlias}.hc_data->>'level', '')`
  const one = (k) => (k === 'level1' ? `${lv} = 'level 1'`
    : k === 'level12' ? `${lv} = 'level 1 & 2'`
      : `${lv} NOT IN ('level 1', 'level 1 & 2')`)
  conds.push(keys.length === 1 ? one(keys[0]) : `(${keys.map(one).join(' OR ')})`)
}
function applyMegaHcStatus(req, leadAlias, conds) {
  applyMegaLevel(req, leadAlias, conds)
  const hcStatus = String(req.query?.hcStatus || '')
  if (hcStatus === 'done') conds.push(`${leadAlias}.hc_status = 'done'`)
  else if (hcStatus === 'pending') conds.push(`${leadAlias}.hc_user_id IS NOT NULL AND (${leadAlias}.hc_status IS NULL OR ${leadAlias}.hc_status <> 'done')`)
  else if (hcStatus === 'unassigned') conds.push(`${leadAlias}.hc_user_id IS NULL`)
}
// Consultation (1:1 call) date range — same column /appointments-page's own
// apptFrom/apptTo already filter on; this variant is for the routes that don't
// have that built in yet (/sales-dashboard, /sales-dashboard-leads).
function applyMegaApptRange(req, leadAlias, bind, conds) {
  const f = _ymd(req.query?.apptFrom); const t = _ymd(req.query?.apptTo)
  if (f) conds.push(`(${leadAlias}.appt_at AT TIME ZONE 'Asia/Kolkata')::date >= ${bind(f)}::date`)
  if (t) conds.push(`(${leadAlias}.appt_at AT TIME ZONE 'Asia/Kolkata')::date <= ${bind(t)}::date`)
}

// The row source of Sales → Leads and All Leads: ONE ROW PER VISIT, taken from the Lead registry's own visit rows (REG_VISIT_CTE) so that
// the page's rows, its Payment success / failed / Order created filters and its duplicates are the SAME numbers Analytics, the Sales Board
// and the registry show for the same dates and funnel. (It used to be built from lead_arrivals and judged payment on the lead as a whole, so a
// lead who paid later counted as paid on every earlier visit: 77 paid against the dashboards' 68 on one day.) Columns: arr_id (always NULL
// now - the row key is phone + visit_no), phone, reg_at (the visit's first checkout, or the registration), funnel / landing page / payment
// state OF THAT VISIT, visit_no and is_duplicate (visit 2 and later).
// + UPLOAD RE-REGISTRATIONS (the user's call, 2026-11-30): a lead a Leads Upload
// filed as re-registered ("Yes, upload as re-registered" — lib/repeat-leads.js
// fileUploadRepeat) has no new checkout, so the registry has no visit for it. On
// these two lists it gets its OWN row, dated when it was uploaded again, tagged
// Re-registered — like a re-registration through the payment page. Lists only:
// the registry, Analytics and the Sales Board don't read these rows. visit_no
// 100000 + the repeat row's id keeps the row key (phone + visit_no) unique.
const visitRowsSql = () => `(
           ${REG_VISIT_CTE}
           SELECT NULL::bigint AS arr_id, r.phone, r.registered_at AS reg_at, r.funnel, r.landing_page_url,
                  r.paid, r.payment_status, r.rzp_order_id, r.visit_no, r.is_duplicate, FALSE AS from_upload
             FROM lead_rows r
           ${repeatSqlNow(query).ready ? `UNION ALL
           SELECT NULL::bigint, ur.phone, ur.arrived_at, COALESCE(ua.funnel, ul.funnel), COALESCE(ua.landing_page_url, ul.landing_page_url),
                  ul.paid, ul.payment_status, ul.rzp_order_id, 100000 + ur.id, TRUE, TRUE
             FROM lead_repeats ur
             JOIN leads ul ON ul.phone = ur.phone
             LEFT JOIN lead_arrivals ua ON ua.id = ur.arrival_id
            WHERE NOT ur.dry_run AND ur.reason LIKE 'Uploaded again%'` : ''}
         ) reg`
// What the Status pill / filters / export read for a row: the visit's own payment state; an offline payment (marked on the lead) wins.
const VISIT_PAY_COLS = `reg.paid, CASE WHEN l.payment_status = 'manual' THEN 'manual' ELSE reg.payment_status END AS payment_status, reg.rzp_order_id`

// One row per VISIT for the arrivals-based lists (Sales → Leads, All Leads). A
// re-submit within 1 hour of the same phone's previous form submit is the same
// sitting (e.g. a payment retry) and folds into that visit — the same chained
// "gap > 1 hour = new visit" rule the Lead registry's VISIT_CTE uses, so both
// pages agree on what a duplicate is. Each row is the visit's FIRST arrival.
// Display-only grouping: lead_arrivals rows themselves are never touched.
const ARRIVAL_VISITS_SQL = `SELECT arr_id, phone, reg_at FROM (
             SELECT id AS arr_id, phone, arrived_at AS reg_at,
                    LAG(arrived_at) OVER (PARTITION BY phone ORDER BY arrived_at, id) AS prev_at
               FROM lead_arrivals) av
            WHERE av.prev_at IS NULL OR av.reg_at - av.prev_at > interval '1 hour'`

// Appoint Fix → Leads: mirror of every incoming lead (newest first) with the
// telecaller it's assigned to. Read-only live view for the admin.
// Shared WHERE builder for the Appoint Fix -> Leads table AND the bulk-assign
// that runs off the SAME filters. Kept in one place so "assign what I'm looking
// at" can never target a different set than the table is showing.
// Returns { conds, params } — every clause is a fixed literal picked from an
// allow-list, so nothing from the query string is interpolated.
function mirrorLeadFilters(req, regCol = 'l.registered_at') {
  // The funnel is that of the VISIT (reg.funnel / reg.landing_page_url), as on Analytics and the registry.
  const tierWhere = leadTierWhere(req, { col: 'reg.funnel', lp: 'reg.landing_page_url' })
  const conds = []
  const params = []
  // TEST batches (dev "Hari Test" rows etc.) must never appear here — same
  // exclusion every other lead list/dashboard route applies (Marketing Leads,
  // Sales Board, Mega Filter counts). Without it this shared filter function
  // was the one place TEST leads still slipped into totals.
  conds.push("COALESCE(l.batch_code,'') <> 'TEST' AND COALESCE(l.source,'') <> 'test'")
  if (tierWhere) conds.push(tierWhere)
  // Sales → Leads "Paid leads" tick (2026-12-02): only leads whose number (or a sheet's alternate number)
  // is on the Paid Leads list — the same match as the "Already Paid" column. Two EXISTS so each uses its index.
  if (String(req.query?.paidSheet || '') === '1') {
    conds.push('(EXISTS (SELECT 1 FROM paid_leads p WHERE p.phone = l.phone) OR EXISTS (SELECT 1 FROM paid_leads p WHERE p.alt_phone = l.phone))')
  }
  const q = String(req.query?.q || '').trim()
  if (q) {
    params.push(`%${q}%`)
    conds.push(`(l.name ILIKE $${params.length} OR l.phone ILIKE $${params.length}
                 OR u.name ILIKE $${params.length})`)
  }

  // ---- Dropdown filters. Every clause is a fixed literal chosen by an
  // allow-list lookup, so nothing from the query string is interpolated. ----
  const ASSIGN_SQL = {
    assigned: 'l.assigned_user_id IS NOT NULL',
    unassigned: 'l.assigned_user_id IS NULL',
  }
  // Mirrors what the Status pill shows, so filtering can't disagree with the
  // column beside it. order_created = an order exists but isn't paid/failed.
  // The pill checks paid FIRST, so these must too: 16 leads carry
  // paid = true AND payment_status = 'failed' (they failed, then paid). Without
  // the `paid IS NOT TRUE` guard those rows answered to BOTH filters and the
  // Payment-failed list showed leads whose pill read "payment_success".
  // Offline buckets take priority over the online ones, matching the status pill:
  //   offline paid (payment_status='manual', set by the Offline Paid toggle)
  //   > offline booked (latest note offline_booking='Yes') > online success/failed/order.
  // So the online buckets EXCLUDE offline leads — filtering "Payment success" then
  // returns only genuine online payments, and offline gets its own two filters.
  // obLatest is NULL-safe (COALESCE ''), or a normal lead with no offline note would
  // fall out of every online bucket.
  const obLatest = `COALESCE((SELECT n.offline_booking FROM call_notes n
    WHERE n.lead_phone = l.phone AND n.offline_booking IS NOT NULL
    ORDER BY n.created_at DESC LIMIT 1), '')`
  const notOffline = `l.payment_status IS DISTINCT FROM 'manual' AND ${obLatest} <> 'Yes'`
  const PAY_SQL = {
    // Per VISIT (reg.*), counted like the registry / Analytics cards: success = the visit paid, failed = it did not and a payment failed,
    // order created = neither (the Status pill's own rule: "not paid, not failed").
    payment_success: `(${notOffline} AND (reg.paid IS TRUE OR reg.payment_status = 'success'))`,
    payment_failed: `(${notOffline} AND reg.paid IS NOT TRUE AND reg.payment_status = 'failed')`,
    order_created: `(${notOffline} AND reg.paid IS NOT TRUE AND reg.payment_status IS DISTINCT FROM 'success'
                     AND reg.payment_status IS DISTINCT FROM 'failed')`,
    offline_paid: "(l.payment_status = 'manual')",
    offline_booked: `(l.payment_status IS DISTINCT FROM 'manual' AND ${obLatest} = 'Yes')`,
    // 2026-11-19 two groups: Paid leads = paid online or offline; Free leads = the rest
    // (payment failed + order created, offline-booked included as it isn't paid yet).
    paid_leads: "(l.payment_status = 'manual' OR reg.paid IS TRUE OR reg.payment_status = 'success')",
    free_leads: "(NOT (l.payment_status IS NOT DISTINCT FROM 'manual' OR reg.paid IS TRUE OR reg.payment_status IS NOT DISTINCT FROM 'success'))",
  }
  // Call states (the user's call, 2026-11-15): the SAME 8 the setter's Overall
  // Leads page filters by — Untouched · Call Back · Not Picked · Not Booked ·
  // Booked, and Booked's three slices Rescheduled · Showed up · Not showed up —
  // with the setter rules (OVERALL_STATUS / CALLER_BOOKED_NOW / apptLabelSql)
  // re-pointed at this query's `l` alias, minus the per-setter scoping.
  const bkB = bookedSql('l.')
  const bkDropped = `(l.appt_at IS NULL
    AND COALESCE(l.last_note_outcome IN ('not_interested', 'not_picked', 'auto_paused', 'follow_up'), false)
    AND NOT ${consultedSql('l.')})`
  const bkNow = `(${bkB} AND NOT ${bkDropped})`
  const live = 'l.next_batch_parked IS NOT TRUE'
  const bkLabel = apptLabelSql('l.')
  const BUCKET_SQL = {
    // Untouched = never called; called-but-no-status leads by their last call (audit 2026-11-16).
    untouched: `${asL(CALLER_NEVER_CALLED)} AND ${live} AND NOT ${bkB}`,
    callback: `((l.follow_up_at IS NOT NULL AND l.completed_at IS NULL AND ${live}) OR ${asL(CALLER_UNREC_CALLBACK)})`,
    notpicked: `((l.last_note_outcome IN ('not_picked','auto_paused') AND l.completed_at IS NULL AND ${live}) OR ${asL(CALLER_UNREC_NOTPICKED)})`,
    // Same one-count rule as the setter cards (2026-11-17).
    notbooked: `((l.completed_at IS NOT NULL AND NOT ${bkB} AND ${live}) OR ${asL(CALLER_UNREC_NOTBOOKED)})`,
    booked: `${bkB} AND ${live}`,
    cancelled: `${bkB} AND ${live} AND ${bkLabel} = 'cancelled'`,
    rescheduled: `${bkB} AND ${live} AND ${bkLabel} = 'rescheduled'`,
    showed: `${bkB} AND ${live} AND ${bkLabel} = 'showed'`,
    no_show: `${bkB} AND ${live} AND ${bkLabel} = 'no_show'`,
  }
  // Old saved picks (before 2026-11-15) still mean their nearest new state.
  Object.assign(BUCKET_SQL, {
    eligible: BUCKET_SQL.booked, not_eligible: BUCKET_SQL.notbooked,
    not_picked: BUCKET_SQL.notpicked, follow_up: BUCKET_SQL.callback,
  })
  // Assign stays single-pick (Assigned / Unassigned are mutually exclusive).
  const pick = (map, v) => map[String(v || '')] || null
  const assignClause = pick(ASSIGN_SQL, req.query?.assign)
  if (assignClause) conds.push(`(${assignClause})`)
  // Payments and call states are multi-select (OR): a row matches ANY picked
  // value. Every clause is still a fixed literal chosen by allow-list lookup, so
  // nothing from the query string is interpolated.
  const pickMulti = (map, v) => {
    const clauses = String(v ?? '').split(',').map((s) => s.trim())
      .map((s) => map[s]).filter(Boolean)
    return clauses.length ? `(${clauses.join(' OR ')})` : null
  }
  const payClause = pickMulti(PAY_SQL, req.query?.pay)
  if (payClause) conds.push(payClause)
  const bucketClause = pickMulti(BUCKET_SQL, req.query?.bucket)
  if (bucketClause) conds.push(bucketClause)

  // Column filters (Sales -> Leads). These reference the latest-note alias `cn`
  // and l.appt_at from the mirror-leads query below — ONLY that query uses this
  // helper, so the aliases are always in scope. Exact-match on the note field.
  // Multi-value column filters (comma-separated) — a row matches ANY picked value.
  const inCol = (col, v, ci = false) => {
    const vals = String(v ?? '').split(',').map((x) => (ci ? subtagKeyJs(x) : x.trim())).filter(Boolean)
    if (!vals.length) return
    params.push(vals)
    conds.push(`${ci ? subtagKeySql(col) : col} = ANY($${params.length}::text[])`)
  }
  inCol('cn.lead_tag', req.query?.tag)
  inCol('cn.outcome_subtag', req.query?.subtag, true)
  inCol('cn.sugar_level', req.query?.sugar)
  inCol('cn.age', req.query?.age)
  inCol('cn.gender', req.query?.gender)
  inCol('cn.professional', req.query?.professional)
  inCol('cn.location', req.query?.location)
  // Appointment: booked / not booked, each with an OPTIONAL date window.
  // Booked filters by appt_at date; not-booked by registered_at date.
  const appt = String(req.query?.appt || '')
  const apf = _ymd(req.query?.apptFrom)
  const apt = _ymd(req.query?.apptTo)
  if (appt === 'booked') {
    conds.push('l.appt_at IS NOT NULL')
    if (apf) { params.push(apf); conds.push(`(l.appt_at AT TIME ZONE 'Asia/Kolkata')::date >= $${params.length}::date`) }
    if (apt) { params.push(apt); conds.push(`(l.appt_at AT TIME ZONE 'Asia/Kolkata')::date <= $${params.length}::date`) }
  } else if (appt === 'none') {
    conds.push('l.appt_at IS NULL')
    if (apf) { params.push(apf); conds.push(`(${regCol} AT TIME ZONE 'Asia/Kolkata')::date >= $${params.length}::date`) }
    if (apt) { params.push(apt); conds.push(`(${regCol} AT TIME ZONE 'Asia/Kolkata')::date <= $${params.length}::date`) }
  }

  // Registered-at range — same rules as the caller-pages viewer (see the helper).
  // regCol is the per-row registration date: the lead's own registered_at, or (on
  // the arrivals-based Sales Leads list) each arrival's arrived_at.
  conds.push(...registeredRangeConds(req, regCol, params))

  // Duplicate status — same is_duplicate definition the SELECT below computes
  // per row (an earlier arrival exists for this phone, OR this phone's real
  // FIRST registration predates when arrival-tracking started — see the
  // comment on the SELECT's own is_duplicate column). Only meaningful on the
  // arrivals-based lists (mirror-leads / all-leads), which is exactly where
  // regCol is 'reg.reg_at' and reg.arr_id/reg.phone/l are in scope.
  const dupFilter = String(req.query?.dup || '')
  if (dupFilter === 'duplicate' || dupFilter === 'unique') {
    const isDup = 'reg.is_duplicate'
    conds.push(dupFilter === 'duplicate' ? isDup : `NOT ${isDup}`)
  }

  // Setter filter — one or more owners (OR). Only meaningful alongside assigned
  // leads; the UI hides it when Unassigned is chosen.
  const setterIds = String(req.query?.setter || '').split(',')
    .map((s) => Number(s.trim())).filter((n) => Number.isInteger(n) && n > 0)
  if (setterIds.length) {
    params.push(setterIds)
    conds.push(`l.assigned_user_id = ANY($${params.length}::int[])`)
  }
  // HC (health coach) filter — one or more assigned coaches (OR).
  const hcIds = String(req.query?.hc || '').split(',')
    .map((s) => Number(s.trim())).filter((n) => Number.isInteger(n) && n > 0)
  if (hcIds.length) {
    params.push(hcIds)
    conds.push(`l.hc_user_id = ANY($${params.length}::int[])`)
  }
  // HC status — the SAME kind buckets the Fixed Appointments page's "Type"
  // filter uses (AF_KIND/AF_CONVERTED, defined further down — safe to
  // reference here since this function only runs per-request, long after
  // the whole module (incl. those consts) has finished loading). One
  // difference: 'no_show' is left out — it tags a specific PAST attempt in
  // appt_history, not a lead's current state, so it has no per-lead meaning
  // here the way it does on that event-level page.
  const HC_KIND_SQL = `CASE
    WHEN ${AF_CONVERTED} THEN 'converted'
    WHEN ${AF_PENDING} THEN 'pending'
    WHEN l.hc_status = 'done' AND lower(COALESCE(l.hc_data->>'status','')) = 'follow up' THEN 'followup'
    WHEN l.hc_status = 'done' THEN 'not_converted'
    WHEN l.hc_user_id IS NOT NULL THEN 'assigned'
    ELSE 'unassigned' END`
  const hcKinds = String(req.query?.hcKinds || '').split(',').map((s) => s.trim())
    .filter((k) => ['assigned', 'converted', 'unassigned', 'followup', 'not_converted', 'pending'].includes(k))
  if (hcKinds.length) {
    params.push(hcKinds)
    conds.push(`(${HC_KIND_SQL}) = ANY($${params.length}::text[])`)
  }
  // Stage — the Leads page's one-pick journey toggle (the user's call,
  // 2026-11-15): Not booked · Appoint fixed · Show up · Not show up (the call
  // states above) and Converted · Not converted · Follow up for payment (the HC
  // status above). Its own key, so it narrows ON TOP of those two filters.
  const STAGE_SQL = {
    notbooked: BUCKET_SQL.notbooked,
    booked: BUCKET_SQL.booked,
    showed: BUCKET_SQL.showed,
    no_show: BUCKET_SQL.no_show,
    converted: `(${HC_KIND_SQL}) = 'converted'`,
    not_converted: `(${HC_KIND_SQL}) = 'not_converted'`,
    followup: `(${HC_KIND_SQL}) = 'followup'`,
  }
  const stage = String(req.query?.stage || '')
  if (Object.prototype.hasOwnProperty.call(STAGE_SQL, stage)) conds.push(`(${STAGE_SQL[stage]})`)
  // Assigned-to-setter date — when the lead reached its current setter
  // (leads.assigned_at, IST days), same rules as the registered range.
  conds.push(...registeredRangeConds(req, 'l.assigned_at', params, { rangeKey: 'asgRange', fromKey: 'asgFrom', toKey: 'asgTo' }))
  return { conds, params }
}

// Sub tags are typed by hand: one sub tag turns up as "Busy" / "busy" / "switch off" / "Switched Off". The key folds case, spaces,
// underscores and the "switch off" spelling into one value; filters and the option list both go through it.
const subtagKeySql = (col) => `replace(regexp_replace(lower(btrim(${col})), '[[:space:]_]+', ' ', 'g'), 'switch off', 'switched off')`
const subtagKeyJs = (v) => String(v ?? '').trim().toLowerCase().replace(/[\s_]+/g, ' ').replace('switch off', 'switched off')
// Distinct values for the Sales->Leads column filters (tag/subtag/discovery),
// scoped to the funnel. Drives the dropdown option lists so they always match the
// real data (imported values differ from the app's fixed enums).
adminRouter.get(
  '/mirror-filter-options',
  ah(async (req, res) => {
    if (req.role !== 'admin') return res.status(403).json({ error: 'admins only' })
    const tier = leadTierWhere(req, { col: 'l.funnel', lp: 'l.landing_page_url' })
    const scope = tier ? `WHERE ${tier}` : ''
    const fields = ['lead_tag', 'outcome_subtag', 'sugar_level', 'age', 'gender', 'professional', 'location']
    const out = {}
    for (const f of fields) {
      // eslint-disable-next-line no-await-in-loop
      const { rows } = await query(
        `SELECT DISTINCT n.${f} AS v FROM call_notes n JOIN leads l ON l.phone = n.lead_phone
          ${scope ? `${scope} AND` : 'WHERE'} n.${f} IS NOT NULL AND btrim(n.${f}) <> ''
          ORDER BY v LIMIT 500`)
      out[f] = rows.map((r) => r.v)
    }
    // Sub tags are free text, so "Busy" / "busy" / "Switched Off" are separate rows; show each once (the commonest spelling).
    const subs = await query(
      `SELECT DISTINCT ON (k) k, v FROM (
         SELECT ${subtagKeySql('n.outcome_subtag')} AS k, btrim(n.outcome_subtag) AS v, count(*) AS c
           FROM call_notes n JOIN leads l ON l.phone = n.lead_phone
          ${scope ? `${scope} AND` : 'WHERE'} n.outcome_subtag IS NOT NULL AND btrim(n.outcome_subtag) <> ''
          GROUP BY 1, 2) x ORDER BY k, c DESC`)
    for (const r of subs.rows) if (r.k === 'switched off') r.v = 'Switched Off'
    out.outcome_subtag = subs.rows.map((r) => r.v).sort((a, b) => a.localeCompare(b))
    // tag -> its sub tags, so the Sub tag dropdown can narrow to the picked tags.
    const ts = await query(
      `SELECT DISTINCT n.lead_tag AS t, n.outcome_subtag AS st
         FROM call_notes n JOIN leads l ON l.phone = n.lead_phone
        ${scope ? `${scope} AND` : 'WHERE'} n.lead_tag IS NOT NULL AND btrim(n.lead_tag) <> ''
          AND n.outcome_subtag IS NOT NULL AND btrim(n.outcome_subtag) <> ''
        ORDER BY t, st`)
    const tagSubtags = {}
    const canon = new Map(subs.rows.map((r) => [r.k, r.v]))
    for (const r of ts.rows) {
      const st = canon.get(subtagKeyJs(r.st)) || r.st
      const list = tagSubtags[r.t] || (tagSubtags[r.t] = [])
      if (!list.includes(st)) list.push(st)
    }
    out.tag_subtags = tagSubtags
    res.json(out)
  }),
)

// Mega Filter — per-option lead counts for ONE topic, scoped by every OTHER
// currently-active Mega Filter selection (so counts stay contextual/faceted —
// picking Gender narrows the Age counts, etc.) but NOT by the topic's own
// current picks (so switching within a topic never locks out its other
// options). `topic` is one of the MEGA_TOPICS ids on the frontend.
adminRouter.get(
  '/mega-filter-counts',
  ah(async (req, res) => {
    if (req.role !== 'admin') return res.status(403).json({ error: 'admins only' })
    const topic = String(req.query?.topic || '')
    const notTest = "COALESCE(batch_code,'') <> 'TEST' AND COALESCE(source,'') <> 'test'"
    // A shallow copy of the query with the topic's own dimension stripped, so
    // the shared applyMega* helpers build "every OTHER filter" as context.
    const q = { ...req.query }
    delete q[topic]
    const fakeReq = { query: q }
    const params = []
    const bind = (v) => { params.push(v); return `$${params.length}` }
    const conds = [notTest]
    if (topic !== 'funnel') {
      const tier = tierSql(q.funnel, { col: 'l.funnel', lp: 'l.landing_page_url' })
      if (tier) conds.push(tier)
    }
    applyMegaListConds(fakeReq, bind, conds)
    applyMegaOwnerConds(fakeReq, 'l', bind, conds)
    applyMegaHcStatus(fakeReq, 'l', conds)
    applyMegaApptRange(fakeReq, 'l', bind, conds)
    // "status" as a context filter (e.g. a chart card's Y axis narrowing an X
    // topic to just CONVERTED leads) — separate from topic === 'status' below,
    // which computes the status breakdown itself. Read up front (before the
    // date range) because it decides WHICH date column the range applies to.
    const statusFilter = String(req.query?.status || '').trim()
    const metricParam = String(req.query?.metric || '').trim()
    // Optional dashboard-page scoping — date range, batch, payment state — so
    // cards built from these counts (e.g. the Sales Dashboard's Age/Gender/
    // Sugar/Profession/Location columns) match its own date filter. A card
    // asking specifically for CONVERTED leads (status=CONVERTED as context,
    // or metric=converted) means "how many converted IN this window" — date
    // by the payment/conversion date (PD_DATE_SQL), the same column the Sales
    // Board's own "Converted" tile uses, so the two match. Every other chart
    // keeps dating by registration (when each lead ARRIVED, not converted).
    const dateByConversion = statusFilter === 'CONVERTED' || metricParam === 'converted'
      || DEMO_STATUS_DATE_BY_CONV.has(statusFilter)
    const dateCol = dateByConversion ? PD_DATE_SQL('l.') : `(l.registered_at AT TIME ZONE 'Asia/Kolkata')::date`
    const from = _ymd(req.query?.from); const to = _ymd(req.query?.to)
    // Sales Board bottom block on a status with a funnel stage → dated like that
    // funnel tile (statusWindowSql already carries the status predicate).
    const sWin = statusWindow(req)
    if (sWin) conds.push(statusWindowSql(req, 'l', bind, from, to))
    else {
      if (from) conds.push(`${dateCol} >= ${bind(from)}::date`)
      if (to) conds.push(`${dateCol} <= ${bind(to)}::date`)
    }
    const batch = String(req.query?.batch || '').trim()
    if (batch && batch.toLowerCase() !== 'all') conds.push(`l.batch_code = ${bind(batch)}`)
    const PAY_PRED = { paySuccess: LEAD_PAY_SUCCESS, payFailed: LEAD_PAY_FAILED, orderCreated: LEAD_ORDER_CREATED, paidLeads: LEAD_PAID_LEADS, freeLeads: LEAD_FREE_LEADS }
    const payPred = PAY_PRED[String(req.query?.pay || 'all')]
    if (payPred) conds.push(payPred)
    // The demographic dashboard's wider status dropdown (DNP/Appointment Fixed/
    // Consultation Done/Not Converted/payment-state-crossed-with-outcome) takes
    // priority when the key matches; DNP/CONVERTED and any other legacy single-
    // word value still fall through to the original 5-bucket STATUS_CASE_SQL
    // equality (chart cards, the old "Converted only" toggle, etc.).
    if (sWin) { /* status already applied with its window above */ }
    else if (statusFilter && DEMO_STATUS_PRED[statusFilter]) conds.push(DEMO_STATUS_PRED[statusFilter])
    else if (statusFilter) conds.push(`(${STATUS_CASE_SQL('l')}) = ${bind(statusFilter)}`)
    const where = `WHERE ${conds.join(' AND ')}`

    const LIST_COLS = {
      tag: 'lead_tag', subtag: 'outcome_subtag', sugar: 'sugar_level', age: 'age',
      gender: 'gender', professional: 'professional', location: 'location',
    }
    let rows = []
    if (topic === 'total') {
      // Grand total of leads matching every filter above (status dropdown
      // included) — unlike the per-column topics below, this isn't grouped by
      // a demographic field, so it doesn't drop leads with that field unset.
      const r = await query(`SELECT COUNT(*)::int n FROM leads l ${CN_LATERAL_SQL('l')} ${where}`, params)
      return res.json({ total: r.rows[0]?.n || 0 })
    } else if (topic === 'funnel') {
      const TIER_KEYS = ['pennovate', 'incoming', 'mdc-camp', 'retargeting', 'spl-webinar', '199-mnj', '199', 'free', '50-organic', '50',
        ...customFunnelList().map((f) => f.value)]   // + funnels added with Add funnel
      const TIER_CASE = `CASE ${TIER_KEYS.map((k) => `WHEN (${tierSql(k, { col: 'l.funnel', lp: 'l.landing_page_url' })}) THEN '${k}'`).join(' ')} ELSE NULL END`
      const r = await query(
        `SELECT (${TIER_CASE}) AS k, COUNT(*)::int n FROM leads l ${CN_LATERAL_SQL('l')} ${where} GROUP BY 1`, params)
      rows = r.rows
    } else if (topic === 'level') {
      // Each level is its own group: L1 · L2 · L1 & L2.
      const r = await query(
        `SELECT (CASE l.hc_data->>'level' WHEN 'level 1' THEN 'level1' WHEN 'level 2' THEN 'level2' WHEN 'level 1 & 2' THEN 'level12' END) AS k,
                COUNT(*)::int n FROM leads l ${CN_LATERAL_SQL('l')} ${where} GROUP BY 1`, params)
      rows = r.rows
    } else if (topic === 'hcStatus') {
      const r = await query(
        `SELECT (CASE WHEN l.hc_status = 'done' THEN 'done' WHEN l.hc_user_id IS NOT NULL THEN 'pending' ELSE 'unassigned' END) AS k,
                COUNT(*)::int n FROM leads l ${CN_LATERAL_SQL('l')} ${where} GROUP BY 1`, params)
      rows = r.rows
    } else if (topic === 'setter') {
      const r = await query(
        `SELECT l.assigned_user_id::text AS k, COUNT(*)::int n FROM leads l ${CN_LATERAL_SQL('l')}
          ${where} AND l.assigned_user_id IS NOT NULL GROUP BY 1`, params)
      rows = r.rows
    } else if (topic === 'hc') {
      const r = await query(
        `SELECT l.hc_user_id::text AS k, COUNT(*)::int n FROM leads l ${CN_LATERAL_SQL('l')}
          ${where} AND l.hc_user_id IS NOT NULL GROUP BY 1`, params)
      rows = r.rows
    } else if (topic === 'status') {
      const r = await query(
        `SELECT (${STATUS_CASE_SQL('l')}) AS k, COUNT(*)::int n FROM leads l ${CN_LATERAL_SQL('l')} ${where} GROUP BY 1`, params)
      rows = r.rows
    } else if (LIST_COLS[topic]) {
      const col = LIST_COLS[topic]
      // Optional `breakdown=status` — a 2D cross-tab (subtopic × status bucket)
      // instead of a flat count, so the Sales Dashboard's chart cards can draw a
      // TRUE stacked bar per subtopic (DNP/Junk/Callback/Consult/Converted
      // segments) instead of one solid-colour bar.
      if (String(req.query?.breakdown || '') === 'status') {
        const r = await query(
          `SELECT cn.${col} AS k, (${STATUS_CASE_SQL('l')}) AS status, COUNT(*)::int n FROM leads l ${CN_LATERAL_SQL('l')}
            ${where} AND cn.${col} IS NOT NULL GROUP BY 1, 2`, params)
        const nested = {}
        for (const row of r.rows) {
          if (row.k == null) continue
          if (!nested[row.k]) nested[row.k] = {}
          if (row.status != null) nested[row.k][row.status] = row.n
        }
        return res.json({ counts: nested, breakdown: 'status' })
      }
      // Optional `metric` — counts a FUNNEL STAGE per subtopic value instead of
      // plain row count. Same predicates as the rest of the dashboard, so a
      // "Converted" bar here ties out with the "Converted" tile.
      const METRIC_PRED = {
        total: 'TRUE',
        apptFixed: bookedSql('l.'),
        consultDone: LEAD_CONSULT_DONE,
        converted: LEAD_CONVERTED,
        paySuccess: LEAD_PAY_SUCCESS,
      }
      const metricPred = METRIC_PRED[String(req.query?.metric || 'total')] || 'TRUE'
      const r = await query(
        `SELECT cn.${col} AS k, COUNT(*) FILTER (WHERE ${metricPred})::int n FROM leads l ${CN_LATERAL_SQL('l')}
          ${where} AND cn.${col} IS NOT NULL GROUP BY 1`, params)
      rows = r.rows
    }
    res.json({ counts: Object.fromEntries(rows.filter((r) => r.k != null).map((r) => [r.k, r.n])) })
  }),
)

adminRouter.get(
  '/caller/mirror-leads',
  ah(async (req, res) => {
    // Server-side pagination — 100 a page, so a 1000+ lead table isn't shipped
    // to the browser. Search runs here too: filtering client-side would only
    // ever search the page in hand.
    const limit = Math.min(500, Math.max(1, Number(req.query?.limit) || 100))
    const offset = Math.max(0, Number(req.query?.offset) || 0)
    // funnel = all | paid | free | 50 | 199 — tier inferred from the landing page.
    // One row PER REGISTRATION (arrival), so a returning lead shows up as a NEW
    // entry with its own registration date — the range filter therefore runs on
    // reg.reg_at (each arrival), not the lead's first signup.
    const { conds, params } = mirrorLeadFilters(req, 'reg.reg_at')
    params.push(limit, offset)
    // Export-only (admins): contact, payment time, this visit's own UTM/click ids,
    // and the Meta ad / ad set / campaign its ADnnn code belongs to (latest names).
    const detail = req.query?.detail === '1' && req.role === 'admin'
    // No app call on the latest note → Tata's own recording of that call.
    const tataRec = await tataRecordingSql('l.phone', 'cn.created_at', 'l.registered_at')
    // This visit's own Lead ID (a return = a new one, 0017) — Sales → Leads' Lead ID column (2026-12-03).
    const visitLeadId = await visitLeadIdSql('l.phone', 'reg.reg_at', 'l.lead_id')
    const { rows } = await query(
      `SELECT reg.arr_id, reg.visit_no, l.phone, l.name, reg.reg_at AS registered_at, ${VISIT_PAY_COLS},
              ${visitLeadId} AS lead_id,
              l.payment_phone AS pay_phone,
              reg.funnel, l.source, l.batch_code, reg.landing_page_url, l.last_note_outcome,
              l.assigned_user_id, l.completed_at, l.appt_at, l.follow_up_at,
              l.hc_user_id, l.hc_status, l.hc_data, l.converted,
              (SELECT name FROM users hu WHERE hu.id = l.hc_user_id) AS coach_name,
              u.name AS setter_name,
              -- false = the lead still points at a setter who is switched OFF (or
              -- paused): the same "no live owner" rule as the Unassigned list
              -- (NO_LIVE_OWNER), so the table reads "Unassigned (was X)" (2026-11-25).
              (u.is_active IS NOT FALSE AND u.enabled IS NOT FALSE) AS setter_live,
              -- Latest call note supplies the Completed-Calls column set.
              cn.created_at AS note_at, cn.lead_type, cn.online_booking, cn.offline_booking,
              cn.sugar_level, cn.age, cn.gender, cn.professional, cn.location,
              cn.appt_dt, ${APPT_END_SQL} AS appt_end, cn.remarks, cn.outcome, cn.outcome_subtag,
              cn.lead_tag AS note_lead_tag,
              COALESCE(NULLIF(c.recording_url, ''), ${tataRec}) AS recording_url, c.recording_s3_key,
              -- Speed-to-first-call: the FIRST dial of any kind, matching /leads.
              COALESCE(
                (SELECT MIN(x.created_at) FROM calls x WHERE x.lead_phone = l.phone),
                (SELECT MIN(n2.created_at) FROM call_notes n2 WHERE n2.lead_phone = l.phone)
              ) AS first_call_at,
              -- DUPLICATE tag: this arrival is a re-registration — an earlier
              -- arrival exists for the phone, OR (2026-09-22) the lead's own
              -- registered_at predates this arrival by more than a few minutes,
              -- meaning their REAL first registration happened before arrival
              -- tracking existed for them — without this second check, such a
              -- lead's first TRACKED arrival looked like a brand-new lead
              -- instead of a return visit. The buffer is 1 hour — the same
              -- "same sitting" window the rows themselves are grouped by
              -- (ARRIVAL_VISITS_SQL), so a quick re-submit is never a duplicate.
              reg.is_duplicate AS is_duplicate,
              -- Added through Sales → Leads → Upload / Add lead: the row shows grey.
              (COALESCE(l.source_detail, '') = 'sheet-import' OR reg.from_upload) AS is_uploaded, -- an upload re-registration row is grey too
              -- ALREADY-CONVERTED tag: the person re-registered AFTER enrolling in the
              -- programme. Gate is the programme enrolment payment date ONLY
              -- (hc_data.payment_date) — a ₹199-tripwire buyer is NOT flagged.
              (${MIRROR_PROG_CONV} IS NOT NULL AND reg.reg_at > ${MIRROR_PROG_CONV}) AS already_converted,
              -- Sales → Paid Leads (2026-11-30): this number (or a sheet's alternate number) is on the
              -- L1 / L2 paid sheets → the "Already paid" + "Paid date" (latest) columns. No tag on the name.
              (l1p.n > 0) AS paid_sheet, l1p.paid_on AS paid_sheet_on,
              CASE WHEN l1p.l1 AND l1p.l2 THEN 'L1 & L2' WHEN l1p.l2 THEN 'L2' WHEN l1p.l1 THEN 'L1' END AS paid_sheet_level,
              COUNT(*) OVER() AS total_count
         -- reg = one row per arrival; leads with no arrival row (old / sheet-
         -- imported) get ONE synthetic row from their registered_at, so nothing drops.
         FROM ${visitRowsSql()}
         JOIN leads l ON l.phone = reg.phone
         LEFT JOIN users u ON u.id = l.assigned_user_id
         LEFT JOIN LATERAL (
           SELECT created_at, lead_type, online_booking, offline_booking, sugar_level, age,
                  gender, professional, location, appt_dt, remarks, outcome, outcome_subtag,
                  lead_tag, call_id
             FROM call_notes WHERE lead_phone = l.phone
             ORDER BY created_at DESC LIMIT 1
         ) cn ON TRUE
         LEFT JOIN calls c ON c.id = cn.call_id
         LEFT JOIN LATERAL (SELECT COUNT(*) AS n, MAX(p.paid_on) AS paid_on,
                                   BOOL_OR(p.level = 'L1') AS l1, BOOL_OR(p.level = 'L2') AS l2 FROM paid_leads p
                             WHERE p.phone = l.phone OR p.alt_phone = l.phone) l1p ON TRUE
        ${conds.length ? `WHERE ${conds.join(' AND ')}` : ''}
        -- arr_id / phone tiebreaks so LIMIT/OFFSET can't repeat or skip rows on ties
        ORDER BY reg.reg_at DESC, reg.visit_no DESC, l.phone DESC
        LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params,
    )
    if (detail && rows.length) await addLeadExportDetail(rows)
    await signRecordings(rows) // recording_url → signed S3 link once copied
    res.json({
      rows: rows.map(({ total_count, ...r }) => r),
      total: rows.length ? Number(rows[0].total_count) : 0,
      limit,
      offset,
    })
  }),
)

// Export-only extras for one page of Leads rows (looked up for just these rows,
// not the whole filtered set): contact, payment time, this visit's own UTM /
// click ids, and the Meta ad / ad set / campaign its ADnnn code belongs to.
const AD_CODE_RX = `'(?i)AD[_ ]*0*([0-9]+)'`
async function addLeadExportDetail(rows) {
  await ensureMetaAdDaily().catch(() => {})
  const { rows: extra } = await query(
    `WITH k AS (SELECT * FROM unnest($1::int[], $2::text[], $3::timestamptz[]) AS k(visit_no, phone, reg_at)),
          ad_dim AS (
            SELECT substring(ad_name from ${AD_CODE_RX}) AS code,
                   (array_agg(ad_name ORDER BY day DESC))[1] AS ad_name,
                   (array_agg(adset_name ORDER BY day DESC))[1] AS adset_name,
                   (array_agg(campaign_name ORDER BY day DESC))[1] AS campaign_name,
                   (array_agg(ad_id ORDER BY day DESC))[1] AS ad_id
              FROM meta_ad_daily WHERE substring(ad_name from ${AD_CODE_RX}) IS NOT NULL GROUP BY 1)
     SELECT k.visit_no, k.phone, l.email, l.paid_at, l.wa_payment, l.registered_at AS first_registered_at,
            COALESCE(la.utm_source, l.utm_source) AS utm_source, COALESCE(la.utm_medium, l.utm_medium) AS utm_medium,
            COALESCE(la.utm_campaign, l.utm_campaign) AS utm_campaign, COALESCE(la.utm_content, l.utm_content) AS utm_content,
            COALESCE(la.utm_term, l.utm_term) AS utm_term, COALESCE(la.fbclid, l.fbclid) AS fbclid,
            COALESCE(la.gclid, l.gclid) AS gclid, COALESCE(la.landing_page_url, l.landing_page_url) AS visit_landing_page,
            ac.code AS ad_code, ad.ad_id, ad.ad_name, ad.adset_name, ad.campaign_name
       FROM k
       JOIN leads l ON l.phone = k.phone
       LEFT JOIN LATERAL (SELECT * FROM lead_arrivals x WHERE x.phone = k.phone AND x.arrived_at <= k.reg_at + interval '1 hour'
                           ORDER BY x.arrived_at DESC LIMIT 1) la ON TRUE
       LEFT JOIN LATERAL (
         SELECT COALESCE(NULLIF(substring(COALESCE(la.utm_content, l.utm_content, '') from ${AD_CODE_RX}), ''),
                         substring(COALESCE(la.utm_term, l.utm_term, '') from ${AD_CODE_RX})) AS code
       ) ac ON TRUE
       LEFT JOIN ad_dim ad ON ad.code = ac.code`,
    [rows.map((r) => r.visit_no), rows.map((r) => r.phone), rows.map((r) => r.registered_at)],
  )
  const byKey = new Map(extra.map(({ visit_no: v, phone: p, ...x }) => [`${v ?? ''}|${p}`, x]))
  for (const r of rows) Object.assign(r, byKey.get(`${r.visit_no ?? ''}|${r.phone}`) || {})
}

// All Leads — Super Admin combined view. One row per arrival (same base as
// /caller/mirror-leads, so duplicate/already-converted semantics match the
// Sales page) with the Marketing Lead-registry columns (UTM/click-ids/pay
// phone/WA payment) merged in from the `leads` row. Additive/read-only —
// does not touch the existing /leads or /caller/mirror-leads routes.
adminRouter.get(
  '/all-leads',
  ah(async (req, res) => {
    if (req.role !== 'admin') return res.status(403).json({ error: 'admins only' })
    const limit = Math.min(500, Math.max(1, Number(req.query?.limit) || 100))
    const offset = Math.max(0, Number(req.query?.offset) || 0)
    const { conds, params } = mirrorLeadFilters(req, 'reg.reg_at')
    // Health-coach filters — All-Leads only, not shared with /caller/mirror-leads.
    const hcIds = String(req.query?.hc || '').split(',')
      .map((s) => Number(s.trim())).filter((n) => Number.isInteger(n) && n > 0)
    if (hcIds.length) { params.push(hcIds); conds.push(`l.hc_user_id = ANY($${params.length}::int[])`) }
    const hcStatus = String(req.query?.hcStatus || '')
    if (hcStatus === 'done') conds.push("l.hc_status = 'done'")
    else if (hcStatus === 'pending') conds.push("l.hc_user_id IS NOT NULL AND (l.hc_status IS NULL OR l.hc_status <> 'done')")
    else if (hcStatus === 'unassigned') conds.push('l.hc_user_id IS NULL')
    params.push(limit, offset)
    // No app call on the latest note → Tata's own recording of that call.
    const tataRec = await tataRecordingSql('l.phone', 'cn.created_at', 'l.registered_at')
    const { rows } = await query(
      `SELECT reg.arr_id, reg.visit_no, l.phone, l.name, reg.reg_at AS registered_at, ${VISIT_PAY_COLS}, l.paid_at,
              reg.funnel, l.source, l.batch_code, reg.landing_page_url, l.last_note_outcome,
              l.assigned_user_id, l.completed_at, l.appt_at, l.follow_up_at,
              l.payment_phone AS pay_phone, l.wa_payment,
              l.utm_source, l.utm_medium, l.utm_campaign, l.utm_content, l.utm_term, l.fbclid, l.gclid,
              l.hc_user_id, l.hc_status, l.hc_data, l.converted,
              u.name AS setter_name,
              (SELECT name FROM users hu WHERE hu.id = l.hc_user_id) AS coach_name,
              cn.created_at AS note_at, cn.lead_type, cn.online_booking, cn.offline_booking,
              cn.sugar_level, cn.age, cn.gender, cn.professional, cn.location,
              cn.appt_dt, ${APPT_END_SQL} AS appt_end, cn.remarks, cn.outcome, cn.outcome_subtag,
              cn.lead_tag AS note_lead_tag,
              COALESCE(NULLIF(c.recording_url, ''), ${tataRec}) AS recording_url, c.recording_s3_key,
              COALESCE(
                (SELECT MIN(x.created_at) FROM calls x WHERE x.lead_phone = l.phone),
                (SELECT MIN(n2.created_at) FROM call_notes n2 WHERE n2.lead_phone = l.phone)
              ) AS first_call_at,
              -- Same is_duplicate definition as /caller/mirror-leads (see its
              -- comment) — an earlier arrival exists, or the lead's real first
              -- registration predates this visit by more than 1 hour.
              reg.is_duplicate AS is_duplicate,
              (COALESCE(l.source_detail, '') = 'sheet-import' OR reg.from_upload) AS is_uploaded,
              (${MIRROR_PROG_CONV} IS NOT NULL AND reg.reg_at > ${MIRROR_PROG_CONV}) AS already_converted,
              -- Sales → Paid Leads (2026-11-30): this number (or a sheet's alternate number) is on the
              -- L1 / L2 paid sheets → the "Already paid" + "Paid date" (latest) columns. No tag on the name.
              (l1p.n > 0) AS paid_sheet, l1p.paid_on AS paid_sheet_on,
              CASE WHEN l1p.l1 AND l1p.l2 THEN 'L1 & L2' WHEN l1p.l2 THEN 'L2' WHEN l1p.l1 THEN 'L1' END AS paid_sheet_level,
              COUNT(*) OVER() AS total_count
         FROM ${visitRowsSql()}
         JOIN leads l ON l.phone = reg.phone
         LEFT JOIN users u ON u.id = l.assigned_user_id
         LEFT JOIN LATERAL (
           SELECT created_at, lead_type, online_booking, offline_booking, sugar_level, age,
                  gender, professional, location, appt_dt, remarks, outcome, outcome_subtag,
                  lead_tag, call_id
             FROM call_notes WHERE lead_phone = l.phone
             ORDER BY created_at DESC LIMIT 1
         ) cn ON TRUE
         LEFT JOIN calls c ON c.id = cn.call_id
         LEFT JOIN LATERAL (SELECT COUNT(*) AS n, MAX(p.paid_on) AS paid_on,
                                   BOOL_OR(p.level = 'L1') AS l1, BOOL_OR(p.level = 'L2') AS l2 FROM paid_leads p
                             WHERE p.phone = l.phone OR p.alt_phone = l.phone) l1p ON TRUE
        ${conds.length ? `WHERE ${conds.join(' AND ')}` : ''}
        ORDER BY reg.reg_at DESC, reg.visit_no DESC, l.phone DESC
        LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params,
    )
    await signRecordings(rows) // recording_url → signed S3 link once copied
    res.json({
      rows: rows.map(({ total_count, ...r }) => r),
      total: rows.length ? Number(rows[0].total_count) : 0,
      limit,
      offset,
    })
  }),
)

// Slot management — time slots grouped by date, each with seat counts.
adminRouter.get(
  '/slots',
  ah(async (req, res) => {
    // funnel=all → both funnels (date cards tagged); otherwise scope to one.
    const all = String(req.query?.funnel || '').toLowerCase() === 'all'
    const funnel = funnelOf(req)
    await releaseExpiredHolds()
    await applyDripAll()
    const { rows } = await query(`
      SELECT slot_date, slot_time, funnel,
             COUNT(*)                                   AS capacity,
             COUNT(*) FILTER (WHERE status='available') AS available,
             COUNT(*) FILTER (WHERE status='pending')   AS pending,
             COUNT(*) FILTER (WHERE status='confirmed') AS confirmed,
             COUNT(*) FILTER (WHERE status='blocked')   AS blocked,
             COUNT(*) FILTER (WHERE status='permanent') AS permanent,
             COUNT(*) FILTER (WHERE status='blocked' AND COALESCE(release_wave, 1) = 1) AS wave1,
             COUNT(*) FILTER (WHERE status='blocked' AND release_wave = 2)              AS wave2
        FROM slots
       ${all ? '' : 'WHERE funnel = $1'}
       GROUP BY slot_date, slot_time, funnel
       ORDER BY slot_date, MIN(id)
    `, all ? [] : [funnel])
    const nowMs = Date.now()
    // per-date publish state (missing row = active)
    const { rows: dayRows } = await query(
      `SELECT slot_date, active, funnel FROM slot_days ${all ? '' : 'WHERE funnel = $1'}`,
      all ? [] : [funnel],
    )
    const activeMap = new Map(dayRows.map((r) => [`${r.funnel}|${isoDate(r.slot_date)}`, r.active]))
    // Group by (funnel, date) so an "all" view shows one card per funnel per date.
    const byKey = new Map()
    for (const r of rows) {
      const d = isoDate(r.slot_date)
      const key = `${r.funnel}|${d}`
      if (!byKey.has(key)) byKey.set(key, { date: d, funnel: r.funnel, slots: [] })
      byKey.get(key).slots.push({
        time: r.slot_time,
        capacity: Number(r.capacity),
        available: Number(r.available),
        pending: Number(r.pending),
        confirmed: Number(r.confirmed),
        blocked: Number(r.blocked),
        permanent: Number(r.permanent),
        wave1: Number(r.wave1),
        wave2: Number(r.wave2),
        past: isPastSlot(d, r.slot_time, nowMs), // start time passed (IST) → auto-closed
      })
    }
    // Sort each day's slots by their actual start time (chronological), not by
    // creation order — so a slot added later (e.g. 11am) still shows first.
    res.json(
      [...byKey.values()].map((g) => ({
        date: g.date,
        funnel: g.funnel,
        active: activeMap.has(`${g.funnel}|${g.date}`) ? activeMap.get(`${g.funnel}|${g.date}`) : true,
        slots: g.slots.sort(
          (a, b) => (slotStartEpoch(g.date, a.time) ?? 0) - (slotStartEpoch(g.date, b.time) ?? 0),
        ),
      })),
    )
  }),
)

// Publish toggle for a whole date. active=false hides it from the public
// booking calendar; the admin still manages its slots.
adminRouter.post(
  '/slots/date/active',
  ah(async (req, res) => {
    const date = String(req.body?.date || '')
    const active = Boolean(req.body?.active)
    const funnel = funnelOf(req)
    if (!date) return res.status(400).json({ error: 'date required' })
    await query(
      `INSERT INTO slot_days (slot_date, funnel, active) VALUES ($1, $3, $2)
       ON CONFLICT (slot_date, funnel) DO UPDATE SET active = $2`,
      [date, active, funnel],
    )
    res.json({ ok: true, active })
  }),
)

// Set total seats for a (date,time). Adds available seats or trims spare ones
// (never below already pending/confirmed bookings).
adminRouter.post(
  '/slots/seats',
  ah(async (req, res) => {
    const date = String(req.body?.date || '')
    const time = String(req.body?.time || '')
    const funnel = funnelOf(req)
    const seats = Math.max(0, Math.min(50, Math.round(Number(req.body?.seats) || 0)))
    if (!date || !time) return res.status(400).json({ error: 'date and time required' })

    // 0 = permanently booked: every open/blocked seat becomes 'permanent'
    // (shown booked forever, never released by the payment drip).
    if (seats === 0) {
      await query(
        `UPDATE slots SET status = 'permanent', release_wave = NULL
          WHERE slot_date = $1 AND slot_time = $2 AND funnel = $3 AND status IN ('available', 'blocked')`,
        [date, time, funnel],
      )
      return res.json({ ok: true, seats: 0, permanent: true })
    }

    // any positive number first releases permanent seats back to available
    await query(
      `UPDATE slots SET status = 'available'
        WHERE slot_date = $1 AND slot_time = $2 AND funnel = $3 AND status = 'permanent'`,
      [date, time, funnel],
    )

    const { rows } = await query(
      `SELECT
         COUNT(*)                                       AS total,
         COUNT(*) FILTER (WHERE status='available')     AS available,
         COUNT(*) FILTER (WHERE status<>'available')    AS locked
       FROM slots WHERE slot_date=$1 AND slot_time=$2 AND funnel=$3`,
      [date, time, funnel],
    )
    const total = Number(rows[0].total)
    const available = Number(rows[0].available)
    const locked = Number(rows[0].locked)
    const target = Math.max(seats, locked) // can't drop below booked/held seats

    if (target > total) {
      const add = target - total
      for (let i = 0; i < add; i++) {
        await query(`INSERT INTO slots (slot_date, slot_time, funnel) VALUES ($1, $2, $3)`, [date, time, funnel])
      }
    } else if (target < total) {
      const remove = Math.min(total - target, available)
      await query(
        `DELETE FROM slots WHERE id IN (
           SELECT id FROM slots WHERE slot_date=$1 AND slot_time=$2 AND funnel=$3 AND status='available'
           ORDER BY id DESC LIMIT $4)`,
        [date, time, funnel, remove],
      )
    }
    res.json({ ok: true, seats: target })
  }),
)

// List every seat for a (date,time) with its occupant — powers the per-seat
// editor. `locked` marks a real (Razorpay-paid) booking that must not be touched.
adminRouter.get(
  '/slots/seats',
  ah(async (req, res) => {
    const date = String(req.query?.date || '')
    const time = String(req.query?.time || '')
    const funnel = funnelOf(req)
    if (!date || !time) return res.status(400).json({ error: 'date and time required' })
    const { rows } = await query(
      `SELECT s.id, s.status, s.lead_phone, s.manual, l.name AS lead_name
         FROM slots s
         LEFT JOIN leads l ON l.phone = s.lead_phone
        WHERE s.slot_date = $1 AND s.slot_time = $2 AND s.funnel = $3
        ORDER BY s.id`,
      [date, time, funnel],
    )
    res.json(
      rows.map((r) => ({
        id: r.id,
        status: r.status,
        leadPhone: r.lead_phone,
        leadName: r.lead_name,
        manual: r.manual,
        locked: r.status === 'confirmed' && !r.manual, // real paid booking
      })),
    )
  }),
)

// Add one empty seat to a (date,time). Capped at the template's seats-per-slot:
// you can't create more seats than "Seats per slot" allows.
adminRouter.post(
  '/slots/seat/add',
  ah(async (req, res) => {
    const date = String(req.body?.date || '')
    const time = String(req.body?.time || '')
    const funnel = funnelOf(req)
    if (!date || !time) return res.status(400).json({ error: 'date and time required' })
    const tpl = await getSettings(['slot_template_seats'], funnel)
    const maxSeats = Math.max(1, Math.min(20, parseInt(tpl.slot_template_seats, 10) || 1))
    const { rows: cnt } = await query(
      `SELECT COUNT(*) AS n FROM slots WHERE slot_date = $1 AND slot_time = $2 AND funnel = $3`,
      [date, time, funnel],
    )
    if (Number(cnt[0].n) >= maxSeats) {
      return res
        .status(409)
        .json({ error: `max ${maxSeats} seat${maxSeats > 1 ? 's' : ''} per slot — raise "Seats per slot" in Template` })
    }
    const { rows } = await query(
      `INSERT INTO slots (slot_date, slot_time, funnel) VALUES ($1, $2, $3) RETURNING id`,
      [date, time, funnel],
    )
    res.json({ ok: true, id: rows[0].id })
  }),
)

// Manually assign a lead to a specific seat and mark it booked + paid (counts
// as a ₹50 booking). Sends the same confirmation WhatsApp a real payment does.
adminRouter.post(
  '/slots/seat/assign',
  ah(async (req, res) => {
    const date = String(req.body?.date || '')
    const time = String(req.body?.time || '')
    const seatId = Number(req.body?.seatId)
    const phone = String(req.body?.phone || '').replace(/\D/g, '')
    if (!date || !time || !Number.isFinite(seatId) || !phone)
      return res.status(400).json({ error: 'date, time, seatId, phone required' })

    const seatRows = await query(
      `SELECT id, status, manual FROM slots WHERE id = $1 AND slot_date = $2 AND slot_time = $3`,
      [seatId, date, time],
    )
    if (!seatRows.rows.length) return res.status(404).json({ error: 'seat not found' })
    if (seatRows.rows[0].status === 'confirmed' && !seatRows.rows[0].manual)
      return res.status(409).json({ error: 'that seat is a real paid booking' })

    const leadRows = await query(`SELECT phone, name FROM leads WHERE phone = $1`, [phone])
    if (!leadRows.rows.length) return res.status(404).json({ error: 'lead not found' })

    // Release any other manual seat this lead currently occupies (avoid dupes).
    await query(
      `UPDATE slots SET status = 'available', lead_phone = NULL, held_by_phone = NULL,
              hold_expires_at = NULL, manual = false
        WHERE lead_phone = $1 AND id <> $2 AND manual = true`,
      [phone, seatId],
    )
    // Claim this seat for the lead (flagged manual).
    await query(
      `UPDATE slots SET status = 'confirmed', lead_phone = $2, held_by_phone = NULL,
              hold_expires_at = NULL, manual = true
        WHERE id = $1`,
      [seatId, phone],
    )
    // Mark the lead booked + paid, flagged 'manual' in the payment status so the
    // Leads page distinguishes it from a real Razorpay payment.
    await query(
      `UPDATE leads
          SET slot_date = $2, slot_time = $3, slot_status = 'confirmed',
              paid = true, paid_at = COALESCE(paid_at, now()),
              payment_status = 'manual', wa_payment = 'success', updated_at = now()
        WHERE phone = $1`,
      [phone, date, time],
    )
    // Booking-confirmation WhatsApp (same path as a real payment).
    if (watiConfigured()) {
      watiPaymentSuccess(phone, { name: leadRows.rows[0].name }).catch((e) =>
        // eslint-disable-next-line no-console
        console.error('[wati] manual booking confirm failed:', e.message),
      )
    } else {
      sendWhatsApp(phone, confirmationMessage(date, time), 'confirmation').catch(() => {})
    }
    applySlotDrip(date).catch(() => {})
    res.json({ ok: true, name: leadRows.rows[0].name })
  }),
)

// Add a brand-new lead (name + phone only) and book it into a seat — no payment
// recorded. Everything else on the lead stays empty (paid/payment_status/etc.
// remain null). Used by the "+ Add lead" button in the seat picker.
adminRouter.post(
  '/slots/seat/add-lead',
  ah(async (req, res) => {
    const date = String(req.body?.date || '')
    const time = String(req.body?.time || '')
    const seatId = Number(req.body?.seatId)
    const name = String(req.body?.name || '').trim()
    const phone = String(req.body?.phone || '').replace(/\D/g, '')
    const funnel = funnelOf(req)
    if (!date || !time || !Number.isFinite(seatId) || !name || !phone)
      return res.status(400).json({ error: 'name, phone, date, time and seatId required' })

    const seatRows = await query(
      `SELECT id, status, manual FROM slots WHERE id = $1 AND slot_date = $2 AND slot_time = $3 AND funnel = $4`,
      [seatId, date, time, funnel],
    )
    if (!seatRows.rows.length) return res.status(404).json({ error: 'seat not found' })
    if (seatRows.rows[0].status === 'confirmed' && !seatRows.rows[0].manual)
      return res.status(409).json({ error: 'that seat is a real paid booking' })

    // Create (or reuse) the lead — only name + phone; all other fields stay empty.
    await query(
      `INSERT INTO leads (phone, name, funnel) VALUES ($1, $2, $3)
       ON CONFLICT (phone) DO UPDATE SET updated_at = now(),
         -- a name the coach confirmed in onboarding (2026-12-02) stays
         name = CASE WHEN COALESCE(leads.hc_data->'onboard'->>'name', '') <> '' THEN leads.name ELSE EXCLUDED.name END`,
      [phone, name, funnel],
    )
    // Release any other manual seat this lead occupies (avoid dupes).
    await query(
      `UPDATE slots SET status = 'available', lead_phone = NULL, held_by_phone = NULL,
              hold_expires_at = NULL, manual = false
        WHERE lead_phone = $1 AND id <> $2 AND manual = true`,
      [phone, seatId],
    )
    // Book this seat for the lead (flagged manual; NO payment is recorded).
    await query(
      `UPDATE slots SET status = 'confirmed', lead_phone = $2, held_by_phone = NULL,
              hold_expires_at = NULL, manual = true
        WHERE id = $1`,
      [seatId, phone],
    )
    await query(
      `UPDATE leads SET slot_date = $2, slot_time = $3, slot_status = 'confirmed', updated_at = now()
        WHERE phone = $1`,
      [phone, date, time],
    )
    applySlotDrip(date).catch(() => {})
    res.json({ ok: true, name })
  }),
)

// Delete a seat (per-seat "del"). Empty/blocked/manual seats only — a real paid
// booking is protected. A manual booking also clears the lead's booking.
adminRouter.post(
  '/slots/seat/free',
  ah(async (req, res) => {
    const date = String(req.body?.date || '')
    const time = String(req.body?.time || '')
    const seatId = Number(req.body?.seatId)
    if (!date || !time || !Number.isFinite(seatId))
      return res.status(400).json({ error: 'date, time, seatId required' })

    const seatRows = await query(
      `SELECT id, status, manual, lead_phone FROM slots WHERE id = $1 AND slot_date = $2 AND slot_time = $3`,
      [seatId, date, time],
    )
    if (!seatRows.rows.length) return res.status(404).json({ error: 'seat not found' })
    const seat = seatRows.rows[0]
    if (seat.status === 'confirmed' && !seat.manual)
      return res.status(409).json({ error: 'cannot delete a real paid booking' })

    if (seat.status === 'confirmed' && seat.manual && seat.lead_phone) {
      await query(
        `UPDATE leads SET slot_status = NULL, paid = false, paid_at = NULL,
                payment_status = NULL, wa_payment = NULL, updated_at = now()
          WHERE phone = $1`,
        [seat.lead_phone],
      )
    }

    // If this is the LAST seat for the time, don't delete it outright — an empty
    // time would vanish from the grid. Instead lock it (keep a single
    // 'permanent' placeholder), so a time with no usable seats reads as locked.
    // Use the chip's × ("remove") control to delete the time entirely.
    const { rows: rest } = await query(
      `SELECT COUNT(*) AS n FROM slots WHERE slot_date = $1 AND slot_time = $2 AND funnel = $4 AND id <> $3`,
      [date, time, seatId, funnelOf(req)],
    )
    if (Number(rest[0].n) === 0) {
      await query(
        `UPDATE slots SET status = 'permanent', release_wave = NULL, lead_phone = NULL,
                held_by_phone = NULL, hold_expires_at = NULL, manual = false
          WHERE id = $1`,
        [seatId],
      )
      return res.json({ ok: true, locked: true })
    }

    await query(`DELETE FROM slots WHERE id = $1`, [seatId])
    res.json({ ok: true })
  }),
)

// Remove a whole time slot (all non-confirmed seats for that date+time).
adminRouter.post(
  '/slots/remove',
  ah(async (req, res) => {
    const date = String(req.body?.date || '')
    const time = String(req.body?.time || '')
    const funnel = funnelOf(req)
    if (!date || !time) return res.status(400).json({ error: 'date and time required' })
    const { rowCount } = await query(
      `DELETE FROM slots WHERE slot_date=$1 AND slot_time=$2 AND funnel=$3 AND status<>'confirmed'`,
      [date, time, funnel],
    )
    res.json({ ok: true, removed: rowCount })
  }),
)

// Open a date. Each NEW time gets `seatsPerSlot` bookable seats (template
// setting, default 1), all available — the admin controls scarcity manually
// via the per-slot editor / release cards.
adminRouter.post(
  '/slots',
  ah(async (req, res) => {
    const date = String(req.body?.date || '')
    const times = Array.isArray(req.body?.times) ? req.body.times : []
    const funnel = funnelOf(req)
    if (!date || !times.length) return res.status(400).json({ error: 'date and times[] required' })
    if (times.length > 20) return res.status(400).json({ error: 'max 20 slots per day' })

    // Skip times already opened for this date (in this funnel).
    const newTimes = []
    for (const t of times) {
      const time = String(t)
      const { rows } = await query(
        `SELECT 1 FROM slots WHERE slot_date=$1 AND slot_time=$2 AND funnel=$3 LIMIT 1`,
        [date, time, funnel],
      )
      if (!rows.length) newTimes.push(time)
    }
    if (!newTimes.length) return res.json({ ok: true, created: 0, blocked: 0 })

    // Template settings: how many bookable seats each NEW time gets (seats per
    // slot, default 1), and which times to lock by default. Each new time is
    // created with exactly `seatsPerSlot` available seats.
    const tpl = await getSettings(['slot_template_locked', 'slot_template_seats'], funnel)
    const seatsPerSlot = Math.max(1, Math.min(20, parseInt(tpl.slot_template_seats, 10) || 1))

    const N = newTimes.length
    let created = 0
    for (let t = 0; t < N; t++) {
      for (let k = 0; k < seatsPerSlot; k++) {
        await query(
          `INSERT INTO slots (slot_date, slot_time, status, funnel) VALUES ($1, $2, 'available', $3)`,
          [date, newTimes[t], funnel],
        )
        created++
      }
    }
    // Apply the saved template: lock (permanent) any of the day's times the
    // admin marked in the template, so new days start with those slots locked.
    let tplLocked = []
    try { tplLocked = JSON.parse(tpl.slot_template_locked || '[]') } catch { /* ignore */ }
    if (Array.isArray(tplLocked) && tplLocked.length) {
      await query(
        `UPDATE slots SET status = 'permanent', release_wave = NULL
          WHERE slot_date = $1 AND slot_time = ANY($2) AND funnel = $3 AND status IN ('available', 'blocked')`,
        [date, tplLocked, funnel],
      )
    }
    res.json({ ok: true, created, blocked: 0, seatsPerSlot })
  }),
)

// Slot template — which times are locked by default on a newly-opened day, and
// how many bookable seats each time gets (seats per slot).
adminRouter.get(
  '/slots/template',
  ah(async (req, res) => {
    const s = await getSettings(['slot_template_locked', 'slot_template_seats'], funnelOf(req))
    let locked = []
    try { locked = JSON.parse(s.slot_template_locked || '[]') } catch { /* ignore */ }
    const seats = Math.max(1, Math.min(20, parseInt(s.slot_template_seats, 10) || 1))
    res.json({ locked: Array.isArray(locked) ? locked : [], seats })
  }),
)
adminRouter.post(
  '/slots/template',
  ah(async (req, res) => {
    const funnel = funnelOf(req)
    const locked = Array.isArray(req.body?.locked) ? req.body.locked.map(String) : []
    const seats = Math.max(1, Math.min(20, parseInt(req.body?.seats, 10) || 1))
    await setSetting('slot_template_locked', JSON.stringify(locked), funnel)
    await setSetting('slot_template_seats', String(seats), funnel)
    res.json({ ok: true, locked, seats })
  }),
)

// Move one blocked seat at (date,time) to the given release wave (1 or 2).
adminRouter.post(
  '/slots/wave',
  ah(async (req, res) => {
    const date = String(req.body?.date || '')
    const time = String(req.body?.time || '')
    const funnel = funnelOf(req)
    const wave = Number(req.body?.wave) === 2 ? 2 : 1
    if (!date || !time) return res.status(400).json({ error: 'date and time required' })
    const { rowCount } = await query(
      `UPDATE slots SET release_wave = $3
        WHERE id = (SELECT id FROM slots
                     WHERE slot_date = $1 AND slot_time = $2 AND funnel = $4 AND status = 'blocked'
                       AND COALESCE(release_wave, 1) <> $3
                     ORDER BY id LIMIT 1)
        RETURNING id`,
      [date, time, wave, funnel],
    )
    res.json({ ok: true, moved: rowCount })
  }),
)

// Block one available seat at (date,time) into a release wave (fake-book it).
adminRouter.post(
  '/slots/block',
  ah(async (req, res) => {
    const date = String(req.body?.date || '')
    const time = String(req.body?.time || '')
    const funnel = funnelOf(req)
    const wave = Number(req.body?.wave) === 2 ? 2 : 1
    if (!date || !time) return res.status(400).json({ error: 'date and time required' })
    const { rowCount } = await query(
      `UPDATE slots SET status = 'blocked', release_wave = $3
        WHERE id = (SELECT id FROM slots
                     WHERE slot_date = $1 AND slot_time = $2 AND funnel = $4 AND status = 'available'
                     ORDER BY id LIMIT 1)
        RETURNING id`,
      [date, time, wave, funnel],
    )
    if (!rowCount) return res.status(409).json({ error: 'no open seat at that time' })
    res.json({ ok: true })
  }),
)

// Release one blocked seat at (date,time) for booking right now.
adminRouter.post(
  '/slots/unblock',
  ah(async (req, res) => {
    const date = String(req.body?.date || '')
    const time = String(req.body?.time || '')
    const funnel = funnelOf(req)
    if (!date || !time) return res.status(400).json({ error: 'date and time required' })
    const { rowCount } = await query(
      `UPDATE slots SET status = 'available', release_wave = NULL
        WHERE id = (SELECT id FROM slots
                     WHERE slot_date = $1 AND slot_time = $2 AND funnel = $3 AND status = 'blocked'
                     ORDER BY id LIMIT 1)
        RETURNING id`,
      [date, time, funnel],
    )
    if (!rowCount) return res.status(409).json({ error: 'no blocked seat at that time' })
    res.json({ ok: true })
  }),
)

// Close a date: remove slots that aren't confirmed.
adminRouter.post(
  '/slots/close',
  ah(async (req, res) => {
    const date = String(req.body?.date || '')
    const funnel = funnelOf(req)
    if (!date) return res.status(400).json({ error: 'date required' })
    const { rowCount } = await query(
      `DELETE FROM slots WHERE slot_date = $1 AND funnel = $2 AND status <> 'confirmed'`,
      [date, funnel],
    )
    res.json({ ok: true, removed: rowCount })
  }),
)

// Pull the numeric id out of a Vimeo URL (or accept a bare id).
function vimeoIdFrom(input) {
  const s = String(input || '').trim()
  if (!s) return ''
  if (/^\d+$/.test(s)) return s
  const m = s.match(/vimeo\.com\/(?:video\/)?(\d+)/)
  return m ? m[1] : ''
}

// Landing-page config: current video + thumbnail + booking-reveal time.
adminRouter.get(
  '/config',
  ah(async (req, res) => {
    const s = await getSettings(['video_id', 'thumb_id', 'reveal_seconds', 'vimeo_id'], funnelOf(req))
    res.json({
      videoId: s.video_id ? Number(s.video_id) : null,
      thumbId: s.thumb_id ? Number(s.thumb_id) : null,
      revealSeconds: s.reveal_seconds != null ? Number(s.reveal_seconds) : 900,
      vimeoId: s.vimeo_id || '',
    })
  }),
)

// Save config — optional video/thumbnail (stored in DB) + the reveal time.
// Replacing a video/thumbnail auto-deletes the previous one from the media
// table, so old files never pile up in the database.
adminRouter.post(
  '/config',
  upload.fields([{ name: 'video', maxCount: 1 }, { name: 'thumb', maxCount: 1 }]),
  ah(async (req, res) => {
    const funnel = funnelOf(req)
    const prev = await getSettings(['video_id', 'thumb_id'], funnel)
    if (req.files?.video?.[0]) {
      const id = await storeMedia('video', req.files.video[0])
      await setSetting('video_id', id, funnel)
      const old = Number(prev.video_id)
      if (old && old !== id) {
        await deleteMedia(old)
      }
    }
    if (req.files?.thumb?.[0]) {
      const id = await storeMedia('thumb', req.files.thumb[0])
      await setSetting('thumb_id', id, funnel)
      const old = Number(prev.thumb_id)
      if (old && old !== id) {
        await deleteMedia(old)
      }
    }
    if (req.body?.revealSeconds != null && req.body.revealSeconds !== '') {
      const secs = Math.max(0, Math.round(Number(req.body.revealSeconds)) || 0)
      await setSetting('reveal_seconds', secs, funnel)
    }
    // Vimeo link — when set, the landing page plays from Vimeo instead of the
    // DB-stored file. Pass an empty string to clear it (back to the DB video).
    if (req.body?.vimeoUrl != null) {
      await setSetting('vimeo_id', vimeoIdFrom(req.body.vimeoUrl), funnel)
    }
    res.json({ ok: true })
  }),
)

// ---- Testimonials (proof cards) ----
function mapTestimonial(r) {
  return {
    id: r.id,
    name: r.name,
    body: r.body,
    statBefore: r.stat_before,
    statAfter: r.stat_after,
    statText: r.stat_text,
    today: r.today,
    imageUrl: r.image_id ? `/media/${r.image_id}` : r.image_file ? `/uploads/${r.image_file}` : null,
  }
}

adminRouter.get(
  '/testimonials',
  ah(async (req, res) => {
    const { rows } = await query(
      `SELECT * FROM testimonials WHERE funnel = $1 ORDER BY sort_order, id`,
      [funnelOf(req)],
    )
    res.json(rows.map(mapTestimonial))
  }),
)

adminRouter.post(
  '/testimonials',
  upload.single('image'),
  ah(async (req, res) => {
    const b = req.body || {}
    const funnel = funnelOf(req)
    const name = String(b.name || '').trim()
    if (!name) return res.status(400).json({ error: 'name is required' })
    const imageId = req.file ? await storeMedia('report', req.file) : null
    const { rows } = await query(
      `INSERT INTO testimonials (name, body, stat_before, stat_after, stat_text, today, image_id, funnel, sort_order)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8, COALESCE((SELECT MAX(sort_order)+1 FROM testimonials WHERE funnel=$8), 0))
       RETURNING *`,
      [
        name,
        b.body || null,
        b.statBefore || null,
        b.statAfter || null,
        b.statText || null,
        b.today || null,
        imageId,
        funnel,
      ],
    )
    res.json(mapTestimonial(rows[0]))
  }),
)

adminRouter.delete(
  '/testimonials/:id',
  ah(async (req, res) => {
    // Remove the card AND its image (S3 object / media row), so files don't pile up.
    const { rows: gone } = await query(`DELETE FROM testimonials WHERE id = $1 RETURNING image_id`, [Number(req.params.id)])
    const img = gone[0]?.image_id
    if (img && !(await query(`SELECT 1 FROM testimonials WHERE image_id = $1 LIMIT 1`, [img])).rows.length) await deleteMedia(img)
    res.json({ ok: true })
  }),
)

// ---- Batches ----
// start_date/end_date are the ENROLMENT WINDOW: a lead registering inside it is
// stamped with this batch's code at signup (see the funnels' leads.js). Windows
// are meant not to overlap — creating an overlapping one is rejected.
adminRouter.get(
  '/batches',
  ah(async (req, res) => {
    if (req.role !== 'admin') return res.status(403).json({ error: 'admins only' })
    // `filled` = leads actually stamped with this batch.
    const { rows } = await query(
      `SELECT b.code, b.name,
              to_char(b.start_date, 'DD Mon YYYY') AS start,
              to_char(b.end_date,   'DD Mon YYYY') AS "end",
              b.start_date, b.end_date,
              to_char(b.start_time, 'HH24:MI') AS start_time,
              to_char(b.end_time,   'HH24:MI') AS end_time,
              b.seats, b.status,
              (SELECT count(*)::int FROM leads l WHERE l.batch_code = b.code) AS filled
         FROM batches b
        ORDER BY b.start_date DESC`,
    )
    res.json(rows)
  }),
)

// Overwrite-all backfill: stamp EVERY non-test lead whose registration date (IST)
// falls inside the enrolment window with this batch, replacing whatever batch they
// held. Runs on create AND edit, so typing a name + picking a period and saving
// makes that batch the one for all leads in the period. TEST/test leads are left
// alone — they must never be pulled into a real batch's reporting.
async function backfillBatchLeads(code, start, end) {
  const r = await query(
    `UPDATE leads SET batch_code = $1
       WHERE (registered_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN $2::date AND $3::date
         AND COALESCE(batch_code,'') <> 'TEST'
         AND COALESCE(source,'') <> 'test'`,
    [code, start, end],
  )
  return r.rowCount || 0
}

adminRouter.post(
  '/batches',
  ah(async (req, res) => {
    if (req.role !== 'admin') return res.status(403).json({ error: 'admins only' })
    const b = req.body || {}
    const name = String(b.name || '').trim()
    // The name doubles as the code — no separate code concept. Fall back to the
    // name when no explicit code is sent.
    const code = String(b.code || '').trim() || name
    const start = String(b.start || '').trim() // ISO yyyy-mm-dd
    const end = String(b.end || '').trim()
    if (!name) return res.status(400).json({ error: 'batch name is required' })
    if (!start || !end) return res.status(400).json({ error: 'start and end date are required' })
    if (end < start) return res.status(400).json({ error: 'end date must be on or after the start date' })

    const dup = await query(`SELECT 1 FROM batches WHERE code = $1`, [code])
    if (dup.rows.length) return res.status(409).json({ error: `batch ${code} already exists` })

    // Enrolment windows must not overlap, else a registration date could match
    // two batches. Ranges overlap when start <= other.end AND end >= other.start.
    const clash = await query(
      `SELECT code, name, to_char(start_date,'DD Mon YYYY') s, to_char(end_date,'DD Mon YYYY') e
         FROM batches WHERE $1::date <= end_date AND $2::date >= start_date
        ORDER BY start_date LIMIT 1`,
      [start, end],
    )
    if (clash.rows.length) {
      const c = clash.rows[0]
      return res.status(409).json({
        error: `Dates overlap ${c.code} (${c.s} → ${c.e}). Enrolment windows can't overlap — a lead would match two batches.`,
      })
    }

    const startTime = b.startTime ? String(b.startTime).slice(0, 5) : null // 'HH:mm'
    const endTime = b.endTime ? String(b.endTime).slice(0, 5) : null
    const { rows } = await query(
      `INSERT INTO batches (code, name, start_date, end_date, start_time, end_time, seats, status)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
       RETURNING code, name, to_char(start_date,'DD Mon YYYY') AS start,
                 to_char(end_date,'DD Mon YYYY') AS "end",
                 to_char(start_time,'HH24:MI') AS start_time, to_char(end_time,'HH24:MI') AS end_time,
                 seats, status, 0 AS filled`,
      [code, name, start, end, startTime, endTime, Number(b.seats) || 0, String(b.status || 'Upcoming')],
    )
    const filled = await backfillBatchLeads(code, start, end)
    res.status(201).json({ ...rows[0], filled })
  }),
)

// Edit an existing batch (name / dates / seats). Same non-overlap rule as create,
// but excluding this batch itself. status is left as-is — the admin UI derives
// current/upcoming/closed from the dates, so it rolls over automatically.
adminRouter.put(
  '/batches/:code',
  ah(async (req, res) => {
    if (req.role !== 'admin') return res.status(403).json({ error: 'admins only' })
    const code = String(req.params.code || '').trim()
    const b = req.body || {}
    const name = String(b.name || '').trim()
    const start = String(b.start || '').trim() // ISO yyyy-mm-dd
    const end = String(b.end || '').trim()
    const seats = Number(b.seats)
    if (!name) return res.status(400).json({ error: 'name is required' })
    if (!start || !end) return res.status(400).json({ error: 'start and end date are required' })
    if (end < start) return res.status(400).json({ error: 'end date must be on or after the start date' })

    const exists = await query(`SELECT 1 FROM batches WHERE code = $1`, [code])
    if (!exists.rows.length) return res.status(404).json({ error: `batch ${code} not found` })

    // NOTE: no overlap check on EDIT. The existing batches already overlap each
    // other, so enforcing it here would make them un-editable (even a name change
    // would be rejected). The admin manages current/upcoming by date, and a lead
    // is stamped with a single batch at registration, so overlaps are tolerated.

    const startTime = b.startTime ? String(b.startTime).slice(0, 5) : null
    const endTime = b.endTime ? String(b.endTime).slice(0, 5) : null
    const { rows } = await query(
      `UPDATE batches
          SET name = $2, start_date = $3, end_date = $4,
              start_time = $6, end_time = $7,
              seats = COALESCE($5, seats)
        WHERE code = $1
        RETURNING code, name, to_char(start_date,'DD Mon YYYY') AS start,
                  to_char(end_date,'DD Mon YYYY') AS "end", start_date, end_date,
                  to_char(start_time,'HH24:MI') AS start_time, to_char(end_time,'HH24:MI') AS end_time,
                  seats, status,
                  (SELECT count(*)::int FROM leads l WHERE l.batch_code = code) AS filled`,
      [code, name, start, end, Number.isFinite(seats) ? seats : null, startTime, endTime],
    )
    // Re-tag the leads this (possibly moved) window now covers, then report the
    // fresh count so the UI's "filled" reflects the backfill immediately.
    await backfillBatchLeads(code, start, end)
    const { rows: fc } = await query(
      `SELECT count(*)::int AS filled FROM leads WHERE batch_code = $1`, [code])
    res.json({ ...rows[0], filled: fc[0]?.filled ?? rows[0].filled })
  }),
)

// Untag every lead in a batch — set batch_code = NULL, keeping the leads (and
// their notes / appointments) in the CRM. Reversible by re-saving the batch. The
// batch record itself is untouched. Admins only.
// Delete a batch outright. Its leads are KEPT — only their batch tag is cleared,
// in the same transaction, so no lead is ever left pointing at a batch row that
// no longer exists. The reply says how many were untagged, so the caller can
// report it rather than the leads quietly changing under them.
adminRouter.delete(
  '/batches/:code',
  ah(async (req, res) => {
    if (req.role !== 'admin') return res.status(403).json({ error: 'admins only' })
    const code = String(req.params.code || '').trim()
    if (!code) return res.status(400).json({ error: 'batch code required' })
    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      const untag = await client.query(
        `UPDATE leads SET batch_code = NULL, updated_at = now() WHERE batch_code = $1`, [code])
      const del = await client.query(`DELETE FROM batches WHERE code = $1`, [code])
      if (del.rowCount === 0) {
        await client.query('ROLLBACK')
        return res.status(404).json({ error: 'batch not found' })
      }
      await client.query('COMMIT')
      res.json({ code, deleted: true, untagged: untag.rowCount || 0 })
    } catch (e) {
      await client.query('ROLLBACK')
      throw e
    } finally {
      client.release()
    }
  }),
)

adminRouter.delete(
  '/batches/:code/leads',
  ah(async (req, res) => {
    if (req.role !== 'admin') return res.status(403).json({ error: 'admins only' })
    const code = String(req.params.code || '').trim()
    if (!code) return res.status(400).json({ error: 'batch code required' })
    const r = await query(
      `UPDATE leads SET batch_code = NULL WHERE batch_code = $1`, [code])
    res.json({ code, cleared: r.rowCount || 0 })
  }),
)

// Completed calls across every setter — the saved call note joined to its lead,
// the caller who made it, and the recording. Powers Appoint Fix → Completed Calls.
adminRouter.get('/caller/completed-calls', ah(async (req, res) => {
  if (req.role !== 'admin') return res.status(403).json({ error: 'admins only' })
  const limit = Math.min(Math.max(Number(req.query?.limit) || 500, 1), 2000)
  // Server-side search + paging. `paged` (?offset= present) switches the reply to
  // { rows, total }; without it the endpoint keeps returning a bare array.
  const paged = req.query?.offset != null
  const offset = Math.max(0, Number(req.query?.offset) || 0)
  const args = []
  const bind = (v) => { args.push(v); return `$${args.length}` }
  const base = `n.outcome = 'completed' OR n.lead_tag = 'JUNK'`
  let where = `(${base})`
  const q = String(req.query?.q || '').trim()
  if (q) {
    const digits = q.replace(/\D/g, '')
    const byText = `(lower(COALESCE(l.name,'')) LIKE ${bind(`%${q.toLowerCase()}%`)}
                    OR lower(COALESCE(u.name,'')) LIKE ${bind(`%${q.toLowerCase()}%`)})`
    where += digits
      ? ` AND (${byText} OR regexp_replace(n.lead_phone,'[^0-9]','','g') LIKE ${bind(`%${digits}%`)})`
      : ` AND ${byText}`
  }
  const filterArgs = [...args]
  // Dialled straight from the Tata softphone (no app call) → Tata's recording.
  const tataRec = await tataRecordingSql('n.lead_phone', 'n.created_at')
  const { rows } = await query(
    `SELECT n.id, n.created_at, n.lead_phone, n.batch_code, n.lead_type, n.category,
            n.online_booking, n.offline_booking, n.pay_status, n.call_status,
            n.sugar_level, n.age, n.gender, n.l1_detox, n.professional, n.location,
            n.appt_dt, n.appt_status, n.consult_status, n.remarks,
            n.outcome, n.outcome_subtag, n.interested, n.lead_tag,
            l.name, l.paid, l.payment_status, l.funnel, l.landing_page_url,
            l.registered_at,
            -- earliest dial of ANY kind (DNP / follow-up / completed) — the
            -- "first call" clock starts at the very first attempt, with the
            -- first saved note as fallback for pre-telephony leads.
            COALESCE(
              (SELECT MIN(c2.created_at) FROM calls c2      WHERE c2.lead_phone = n.lead_phone),
              (SELECT MIN(n2.created_at) FROM call_notes n2 WHERE n2.lead_phone = n.lead_phone)
            ) AS first_call_at,
            u.name AS agent,
            COALESCE(NULLIF(c.recording_url, ''), ${tataRec}) AS recording_url, c.recording_s3_key, c.duration_secs
       FROM call_notes n
       JOIN leads l  ON l.phone = n.lead_phone
       LEFT JOIN users u ON u.id = n.caller_id
       LEFT JOIN calls c ON c.id = n.call_id
      WHERE ${where}
      ORDER BY n.created_at DESC, n.id DESC
      LIMIT ${bind(limit)} ${paged ? `OFFSET ${bind(offset)}` : ''}`,
    args,
  )
  await signRecordings(rows) // recording_url → signed S3 link once copied
  if (!paged) return res.json(rows)   // legacy shape
  const cnt = await query(
    `SELECT COUNT(*) n FROM call_notes n
       JOIN leads l ON l.phone = n.lead_phone
       LEFT JOIN users u ON u.id = n.caller_id
      WHERE ${where}`, filterArgs)
  res.json({ rows, total: Number(cnt.rows[0].n) })
}))

// Backfill recording URLs from Smartflo's CDR API for calls placed in the last
// `days` (default 30) that don't yet have a real recording. Matches by the ref_id
// we stored at dial time, falling back to phone + nearest call time. Idempotent —
// only fills rows whose recording_url is NULL or a leftover mock/example URL.
adminRouter.post('/caller/sync-recordings', ah(async (req, res) => {
  if (req.role !== 'admin') return res.status(403).json({ error: 'admins only' })
  // At most 90 days back — older recordings are deleted by the media clean-up (2026-11-16).
  const days = Math.min(Math.max(Number(req.body?.days) || 30, 1), 90)
  const to = new Date()
  const from = new Date(to.getTime() - days * 86400 * 1000)

  // Rows needing a real recording, with a usable timestamp for time-matching.
  const { rows: calls } = await query(
    `SELECT id, lead_phone, provider_call_id,
            COALESCE(customer_answered_at, agent_answered_at, created_at) AS at
       FROM calls
      WHERE created_at >= $1
        AND (recording_url IS NULL OR recording_url = '' OR recording_url LIKE '%/mock_%')`,
    [from.toISOString()],
  )
  if (!calls.length) return res.json({ fetched: 0, candidates: 0, matched: 0, updated: 0, note: 'no calls need a recording in this window' })

  let records
  try { records = await fetchSmartfloRecords({ from, to }) }
  catch (e) { return res.status(502).json({ error: String(e.message || e).slice(0, 300) }) }

  const withRec = records.filter((r) => r.recordingUrl)
  // Index by ref/id and by phone for matching.
  const byId = new Map()
  const byPhone = new Map()
  for (const r of withRec) {
    for (const id of r.ids) if (!byId.has(id)) byId.set(id, r)
    if (r.customer) {
      if (!byPhone.has(r.customer)) byPhone.set(r.customer, [])
      byPhone.get(r.customer).push(r)
    }
  }
  const recTime = (r) => { const t = r.when ? new Date(r.when).getTime() : NaN; return Number.isNaN(t) ? null : t }

  let matched = 0, updated = 0
  for (const c of calls) {
    let hit = c.provider_call_id ? byId.get(String(c.provider_call_id)) : null
    if (!hit) {
      const cand = byPhone.get(last10(c.lead_phone)) || []
      if (cand.length === 1) hit = cand[0]
      else if (cand.length > 1) {
        // Closest in time — try both the raw stamp and an IST→UTC shift (5.5h),
        // since the CDR clock may be local; take whichever is nearest.
        const base = new Date(c.at).getTime()
        hit = cand.slice().sort((a, b) => {
          const da = recTime(a), db = recTime(b)
          const da2 = da == null ? Infinity : Math.min(Math.abs(da - base), Math.abs(da - 5.5 * 3600e3 - base))
          const db2 = db == null ? Infinity : Math.min(Math.abs(db - base), Math.abs(db - 5.5 * 3600e3 - base))
          return da2 - db2
        })[0]
      }
    }
    if (!hit || !hit.recordingUrl) continue
    matched++
    const { rowCount } = await query(
      `UPDATE calls SET recording_url = $2, updated_at = now()
        WHERE id = $1 AND (recording_url IS NULL OR recording_url = '' OR recording_url LIKE '%/mock_%')`,
      [c.id, hit.recordingUrl],
    )
    updated += rowCount
  }
  res.json({ fetched: records.length, withRecording: withRec.length, candidates: calls.length, matched, updated, days })
}))

// ---- Health-coach handover (Appoint Fix → Fixed Appointments) ----
// Coaches available to take a booked 1:1.
adminRouter.get('/health-coaches', ah(async (req, res) => {
  if (req.role !== 'admin') return res.status(403).json({ error: 'admins only' })
  const { rows } = await query(
    `SELECT id, name, phone, COALESCE(photo_square, photo) AS photo FROM users
      WHERE role = 'health_coach' AND is_active IS NOT FALSE AND enabled IS NOT FALSE
      ORDER BY name`,
  )
  res.json({ coaches: rows })
}))

// Every coach hand-over, so both the old and the new coach see it under
// Notifications. batch_id groups one Move (e.g. 50 leads) into one notification.
let _hcMovesReady = null
function ensureHcMoves() {
  if (!_hcMovesReady) {
    _hcMovesReady = query(`CREATE TABLE IF NOT EXISTS hc_moves (
        id BIGSERIAL PRIMARY KEY,
        batch_id TEXT NOT NULL,
        lead_phone TEXT NOT NULL,
        lead_name TEXT NOT NULL DEFAULT '',
        from_coach_id INT,
        to_coach_id INT,
        moved_by_id INT,
        moved_by_name TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL DEFAULT now() )`)
      .then(() => query(`ALTER TABLE hc_moves ADD COLUMN IF NOT EXISTS prev_assigned_at TIMESTAMPTZ`))
      .then(() => query(`ALTER TABLE hc_moves ADD COLUMN IF NOT EXISTS undone_at TIMESTAMPTZ`))
      .then(() => query(`CREATE INDEX IF NOT EXISTS hc_moves_from_idx ON hc_moves (from_coach_id, created_at DESC)`))
      .then(() => query(`CREATE INDEX IF NOT EXISTS hc_moves_to_idx ON hc_moves (to_coach_id, created_at DESC)`))
      .then(() => query(`CREATE INDEX IF NOT EXISTS hc_moves_batch_idx ON hc_moves (batch_id)`))
      .catch((e) => { _hcMovesReady = null; throw e })
  }
  return _hcMovesReady
}

// Hand a booked appointment to a coach (or clear it with coachId = null).
// Converted leads are locked: their coach can't be changed from anywhere.
adminRouter.post('/leads/:phone/health-coach', ah(async (req, res) => {
  if (req.role !== 'admin') return res.status(403).json({ error: 'admins only' })
  const phone = String(req.params.phone).trim()
  const coachId = req.body?.coachId == null || req.body.coachId === ''
    ? null : Number(req.body.coachId)
  if (coachId !== null && !Number.isInteger(coachId)) return res.status(400).json({ error: 'bad coachId' })
  if (coachId !== null) {
    const ok = await query(`SELECT 1 FROM users WHERE id = $1 AND role = 'health_coach' AND enabled IS NOT FALSE`, [coachId])
    if (!ok.rowCount) return res.status(400).json({ error: 'not an active health coach' })
  }
  // The UPDATE below touches every row for this phone, so one converted row locks them all.
  const cur = await query(
    `SELECT name, hc_user_id, hc_assigned_at, bool_or(${LEAD_CONVERTED}) OVER () AS any_converted
       FROM leads WHERE phone = $1 ORDER BY registered_at DESC NULLS LAST LIMIT 1`,
    [phone],
  )
  if (!cur.rowCount) return res.status(404).json({ error: 'lead not found' })
  if (cur.rows[0].any_converted) {
    return res.status(409).json({ error: 'Converted leads are locked — the health coach cannot be changed.', code: 'converted_locked' })
  }
  const fromCoach = cur.rows[0].hc_user_id == null ? null : Number(cur.rows[0].hc_user_id)
  const { rows } = await query(
    `UPDATE leads SET hc_user_id = $2,
            hc_assigned_at = CASE WHEN $2::int IS NULL THEN NULL ELSE now() END,
            updated_at = now()
      WHERE phone = $1 AND NOT EXISTS (SELECT 1 FROM leads c WHERE c.phone = $1 AND ${convertedSql('c.')})
      RETURNING phone, hc_user_id,
                (SELECT name FROM users u WHERE u.id = leads.hc_user_id) AS coach_name`,
    [phone, coachId],
  )
  if (!rows.length) return res.status(409).json({ error: 'Converted leads are locked — the health coach cannot be changed.', code: 'converted_locked' })
  if (fromCoach !== coachId) {
    const batchId = String(req.body?.batchId || '').slice(0, 64) || crypto.randomUUID()
    try {
      await ensureHcMoves()
      const by = req.userId ? (await query(`SELECT name FROM users WHERE id = $1`, [req.userId])).rows[0]?.name : null
      await query(
        `INSERT INTO hc_moves (batch_id, lead_phone, lead_name, from_coach_id, to_coach_id, moved_by_id, moved_by_name, prev_assigned_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [batchId, phone, cur.rows[0].name || '', fromCoach, coachId, req.userId || null, by || 'Admin', cur.rows[0].hc_assigned_at || null],
      )
    } catch (e) {
      // The hand-over itself succeeded; a missing notification must not undo it.
      // eslint-disable-next-line no-console
      console.error('[hc-moves] could not record move:', e.message)
    }
  }
  res.json(rows[0])
}))

// Undo one Move: every lead in the batch goes back to its previous coach. A lead
// that changed again since (moved on, or converted) is left alone and counted.
adminRouter.post('/hc-moves/:batchId/undo', ah(async (req, res) => {
  if (req.role !== 'admin') return res.status(403).json({ error: 'admins only' })
  await ensureHcMoves()
  const batchId = String(req.params.batchId || '').slice(0, 64)
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const { rows } = await client.query(
      `SELECT id, lead_phone, from_coach_id, to_coach_id, prev_assigned_at
         FROM hc_moves WHERE batch_id = $1 AND undone_at IS NULL FOR UPDATE`,
      [batchId],
    )
    if (!rows.length) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'Nothing to undo for this move.' }) }
    const reverted = []
    for (const m of rows) {
      // eslint-disable-next-line no-await-in-loop
      const r = await client.query(
        `UPDATE leads SET hc_user_id = $2,
                hc_assigned_at = CASE WHEN $2::int IS NULL THEN NULL ELSE COALESCE($4::timestamptz, hc_assigned_at) END,
                updated_at = now()
          WHERE phone = $1 AND hc_user_id IS NOT DISTINCT FROM $3::int
            AND NOT EXISTS (SELECT 1 FROM leads c WHERE c.phone = $1 AND ${convertedSql('c.')})`,
        [m.lead_phone, m.from_coach_id, m.to_coach_id, m.prev_assigned_at],
      )
      if (r.rowCount) reverted.push(m.id)
    }
    if (reverted.length) await client.query(`UPDATE hc_moves SET undone_at = now() WHERE id = ANY($1::bigint[])`, [reverted])
    await client.query('COMMIT')
    res.json({ reverted: reverted.length, skipped: rows.length - reverted.length })
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {})
    throw e
  } finally {
    client.release()
  }
}))

// The signed-in coach's hand-overs from the last 30 days, one entry per Move batch
// and direction ('in' = leads given to me, 'out' = leads taken from me).
adminRouter.get('/my-hc-moves', ah(async (req, res) => {
  if (!req.userId) return res.json({ moves: [] })
  await ensureHcMoves()
  const me = Number(req.userId)
  const { rows } = await query(
    `SELECT m.batch_id,
            CASE WHEN m.to_coach_id = $1 THEN 'in' ELSE 'out' END AS dir,
            COUNT(*)::int AS n,
            max(m.created_at) AS at,
            max(m.moved_by_name) AS moved_by,
            (array_agg(m.lead_name ORDER BY m.created_at, m.id))[1:3] AS sample,
            array_remove(array_agg(DISTINCT u.name), NULL) AS other_coaches,
            bool_or(CASE WHEN m.to_coach_id = $1 THEN m.from_coach_id IS NULL ELSE m.to_coach_id IS NULL END) AS other_none
       FROM hc_moves m
       LEFT JOIN users u ON u.id = CASE WHEN m.to_coach_id = $1 THEN m.from_coach_id ELSE m.to_coach_id END
      WHERE (m.to_coach_id = $1 OR m.from_coach_id = $1)
        AND m.undone_at IS NULL
        AND m.created_at > now() - interval '30 days'
      GROUP BY m.batch_id, 2
      ORDER BY at DESC
      LIMIT 100`,
    [me],
  )
  res.json({
    moves: rows.map((r) => ({
      id: `${r.batch_id}:${r.dir}`, dir: r.dir, count: r.n, at: r.at, movedBy: r.moved_by,
      sample: (r.sample || []).filter(Boolean), otherCoaches: r.other_coaches || [], otherNone: !!r.other_none,
    })),
  })
}))

// ---- Fixed Appointments (Appoint Fix) — server-paged table -----------------
// The table's rows are NOT one-per-lead. A completed call contributes its
// setter-booked 1:1, and a lead whose consult is filed additionally contributes
// one row per coach-scheduled return date. Paging has to run over that UNION or
// both the page boundaries and the total come out wrong.
//
// Those coach dates are DateTimePicker DISPLAY strings ("12 Jun 2026, 05:30 PM"),
// not timestamps — and free text gets typed in there too (there is a live row
// reading "FREEZE UNTIL AUG 1ST"). The regex guard mirrors the client, which
// drops anything Date can't parse rather than showing a bogus row.
// Leads page "Appointment" column (the user's call, 2026-11-20): the latest call
// note's slot is shown, but once the lead no longer holds it (l.appt_at cleared)
// the page must say why — no_show (a coach's mark), no_update (the automatic 24h
// no-show), cancelled (the setter cancelled that 1:1), or ended (no longer booked,
// e.g. an approved correction). NULL = still the lead's current appointment.
const APPT_END_SQL = `(CASE
    WHEN cn.appt_dt IS NULL OR l.appt_at IS NOT NULL THEN NULL
    WHEN EXISTS (SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(l.appt_history) = 'array' THEN l.appt_history ELSE '[]'::jsonb END) h
                  WHERE h->>'outcome' = 'no_show' AND COALESCE(h->>'auto','') <> 'true'
                    AND (h->>'appt_at')::timestamptz = cn.appt_dt) THEN 'no_show'
    WHEN EXISTS (SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(l.appt_history) = 'array' THEN l.appt_history ELSE '[]'::jsonb END) h
                  WHERE h->>'outcome' = 'no_show' AND (h->>'appt_at')::timestamptz = cn.appt_dt) THEN 'no_update'
    WHEN EXISTS (SELECT 1 FROM call_notes x WHERE x.lead_phone = l.phone AND x.appt_status = 'cancelled'
                    AND x.appt_dt = cn.appt_dt) THEN 'cancelled'
    ELSE 'ended' END)`
const AF_DTP_RX = '^[0-9]{1,2} [A-Za-z]{3} [0-9]{4}, [0-9]{2}:[0-9]{2} (AM|PM)$'
// + Rescheduled / Cancelled (the user's call, 2026-11-18), see AF_KIND and the cancelled rows below.
// + pending (Waiting for approval) and no_update (No coach update — the automatic 24h no-show), 2026-11-20.
const AF_KINDS = ['assigned', 'converted', 'unassigned', 'followup', 'not_converted', 'no_show', 'rescheduled', 'cancelled', 'pending', 'no_update']
// A converted lead (health-coach paid OR the manual converted flag) — the same
// union used everywhere else. Converted leads ALWAYS show on Fixed Appointments
// (with the Converted tag), regardless of the setter note / show-up state.
const AF_CONVERTED = convertedSql('l.')
// Unified rule (funnelStageSql, 2026-10-14): an appointment is FIXED once the
// setter booked the 1:1 and saved that call COMPLETED (bookedSql) — the same
// test as the Sales Board's "Appointment Fixed". Converted leads always show.
// A no-show clears appt_at and lives on as an appt_history row below.
const AF_BASE = `l.appt_at IS NOT NULL AND (${AF_CONVERTED} OR ${bookedSql('l.')})`
// The booking day (IST) of the lead's latest completed booking call — capped at
// the appointment it booked, so the 19 Aug 2026 back-fill doesn't show as the
// day every old appointment was fixed. Same BOOK_DAY_SQL the Sales Board uses.
const AF_BOOK_DAY = `(SELECT max(${BOOK_DAY_SQL('bk')}) FROM call_notes bk
    WHERE bk.lead_phone = l.phone AND ${BOOKING_NOTE('bk')})`
// kindOf() from the client, expressed in SQL. Order matters: a coach-return row
// is always 'followup', whatever the lead's payment state.
// A coach's paid mark still waiting for the admin's approval (conversion approval):
// not a sale yet, not a lost one either — "Waiting for approval" on every page.
const AF_PENDING = `(l.hc_status = 'done' AND lower(COALESCE(l.hc_data->>'status','')) = 'paid'
    AND COALESCE(l.hc_data->>'conv_pending', '') = 'true' AND l.converted IS NOT TRUE)`
// The tag is the lead's REAL result (the user's call, 2026-11-20): a coach's
// return-date row used to read "Coach follow-up" even for a sale — it now carries
// the lead's own outcome, and the page marks it "Return visit" (hcFollowKind).
const AF_KIND = `CASE
    -- 'converted' uses the SAME strict rule as the dashboard / LEAD_CONVERTED
    -- (AF_CONVERTED): converted flag, OR a consult marked DONE with status 'paid'.
    -- A stray 'paid' status without hc_status='done' (legacy data) no longer
    -- counts here, so this page's Converted count ties out with the dashboard.
    WHEN ${AF_CONVERTED} THEN 'converted'
    WHEN ${AF_PENDING} THEN 'pending'
    -- The coach filed the form as did-not-show (hc_data.showup = false) — a coach's
    -- no-show mark, as the Leads page / setter screens read it (apptLabelSql).
    WHEN COALESCE(l.hc_data->>'showup', '') = 'false' AND NOT ${consultedSql('l.')} THEN 'no_show'
    -- The coach finished the consult and marked it a follow-up. Without this the
    -- row fell through to 'assigned' and still read "Coach assigned", so the
    -- outcome never showed on the appointment the coach had just worked. (A
    -- coach-scheduled RETURN date also creates its own 'followup' row on that
    -- future date; this is about the original appointment row.)
    WHEN l.hc_status = 'done' AND lower(COALESCE(l.hc_data->>'status','')) = 'follow up' THEN 'followup'
    -- Consult finished but NOT converted — the coach marked it 'not paid' OR saved
    -- the form without picking a status at all. Catch EVERY remaining done consult
    -- here (not just the explicit 'not paid'), so a completed 1:1 never falls
    -- through to 'assigned' and misreads as "Coach assigned".
    WHEN l.hc_status = 'done' THEN 'not_converted'
    -- Rescheduled (the user's call, 2026-11-18): a current 1:1 the setter moved to a
    -- new slot, or rebooked after a no-show, that the coach hasn't closed yet. This is
    -- apptLabelSql's 'rescheduled' (the setter screens' label) written out for a live,
    -- unconverted, not-done row — the full helper per row made the page take 5–13 s.
    -- A coach outcome above always wins.
    WHEN l.appt_at IS NOT NULL AND NOT ${consultedSql('l.')} AND COALESCE(l.hc_data->>'showup', '') <> 'false'
      AND (EXISTS (SELECT 1 FROM call_notes rs WHERE rs.lead_phone = l.phone AND rs.appt_status = 'rescheduled')
           OR ${lastNoShowAtSql('l.')} IS NOT NULL) THEN 'rescheduled'
    WHEN hu.name IS NOT NULL THEN 'assigned'
    ELSE 'unassigned' END`
// A history (past-attempt) row is always a no-show; otherwise fall back to the
// live-row kind above. Used for both the SELECT and the ?kinds filter.
// A converted / waiting / consulted lead shows that result even when its latest
// dated row is an old attempt (2026-11-20: 7 sales read "No-show").
const AF_KIND_FULL = `CASE WHEN s.hist_kind IS NOT NULL AND NOT (${AF_CONVERTED} OR l.hc_status = 'done')
    THEN s.hist_kind ELSE (${AF_KIND}) END`

// A read-only query that the DATABASE stops after `ms` (2026-11-24). The browser
// and nginx give up after 60 s, but Postgres kept running an abandoned query to
// the end (~2.5 min) — every retry stacked one more on the admin's 10-connection
// pool until the whole admin queued behind them. 55 s ends it before nginx does.
async function queryWithin(ms, text, params) {
  const client = await pool.connect()
  let broken = false
  try {
    await client.query('BEGIN READ ONLY')
    await client.query(`SET LOCAL statement_timeout = ${Number(ms) | 0}`)
    const out = await client.query(text, params)
    await client.query('COMMIT')
    return out
  } catch (e) {
    try { await client.query('ROLLBACK') } catch { broken = true }
    throw e
  } finally {
    client.release(broken)
  }
}
const APPT_PAGE_MS = 55 * 1000
adminRouter.get('/appointments-page', ah(async (req, res) => {
  // Admin, or a health coach (read-only) — the coach console's "All appointments"
  // grab-board reads the very same list as the admin Fixed Appointments page.
  let coachView = false
  if (req.role !== 'admin') {
    const me = await query(`SELECT role FROM users WHERE id = $1`, [req.userId])
    if (me.rows[0]?.role !== 'health_coach') return res.status(403).json({ error: 'not allowed' })
    coachView = true
  }
  // Coach console: ONLY the current 1:1s a setter sent with Move to Health Coach.
  if (coachView && !(await hcSendsExists())) return res.json({ rows: [], total: 0 })
  const params = []
  const bind = (v) => { params.push(v); return `$${params.length}` }

  // appt_at is a timestamptz; the day/time shown are IST wall-clock, matching
  // the rest of the app. The picker strings are ALREADY wall clock, so they are
  // round-tripped through the session TimeZone to strip the tz the parse adds.
  const src = `
    SELECT phone, at, follow_kind, appt_round, hist_kind, hist_coach FROM (
      -- current setter-booked 1:1, always dated by the APPOINTMENT (appt_at) —
      -- a converted lead's payment date shows in its own Converted column.
      SELECT l.phone,
             (l.appt_at AT TIME ZONE 'Asia/Kolkata') AS at,
             NULL::text AS follow_kind,
             l.appt_round AS appt_round, NULL::text AS hist_kind, NULL::text AS hist_coach
        FROM leads l
       WHERE ${AF_BASE}
      UNION ALL
      -- coach-scheduled return dates (follow-up / partial)
      SELECT l.phone,
             CASE WHEN raw.v ~ '${AF_DTP_RX}'
                  THEN to_timestamp(raw.v, 'DD Mon YYYY, HH12:MI AM')
                       AT TIME ZONE current_setting('TimeZone')
             END AS at,
             raw.kind, l.appt_round, NULL::text, NULL::text
        FROM leads l
        CROSS JOIN LATERAL (VALUES
          ('partial', l.hc_data->>'partial_followup'),
          ('follow',  l.hc_data->>'followup_date')
        ) AS raw(kind, v)
       WHERE l.hc_status = 'done' AND COALESCE(raw.v, '') <> ''
      UNION ALL
      -- concluded past attempts (no-shows) recorded in appt_history — one row per
      -- attempt, so the table shows the full 1st/2nd/3rd history for a lead.
      SELECT l.phone,
             ((h->>'appt_at')::timestamptz AT TIME ZONE 'Asia/Kolkata') AS at,
             NULL::text AS follow_kind,
             COALESCE(NULLIF(h->>'round','')::int, l.appt_round) AS appt_round,
             -- No-show = a coach's mark only (the user's rule): the automatic 24h
             -- no-show (auto=true) is "No coach update".
             (CASE WHEN COALESCE(h->>'auto','') = 'true' THEN 'no_update' ELSE 'no_show' END)::text AS hist_kind,
             h->>'coach_name' AS hist_coach
        FROM leads l
        CROSS JOIN LATERAL jsonb_array_elements(l.appt_history) AS h
       WHERE jsonb_typeof(l.appt_history) = 'array'
         AND COALESCE(h->>'appt_at','') <> ''
         -- only for a lead that counts as booked — a booking removed by an approved
         -- correction leaves no missed-appointment row (18 such leads, 2026-11-20).
         AND ${bookedSql('l.')}
      UNION ALL
      -- Converted leads with NO booked 1:1 — date them by WHEN they converted
      -- (CONV_AT: coach mark, else payment / registration) so EVERY converted lead
      -- appears with the Converted tag on its conversion day, even without an appt.
      SELECT l.phone,
             (${convAtExpr('l.')} AT TIME ZONE 'Asia/Kolkata') AS at,
             NULL::text AS follow_kind, l.appt_round, NULL::text AS hist_kind, NULL::text AS hist_coach
        FROM leads l
       WHERE l.appt_at IS NULL AND ${AF_CONVERTED}
      UNION ALL
      -- Cancelled bookings (the user's call, 2026-11-18): the setter changed a fixed 1:1
      -- to Cancelled / Not Booked / DNP / Call back and it wasn't booked again — the
      -- setter screens' 'cancelled' label (apptLabelSql). A cancel clears appt_at, so
      -- these never had a row before. Dated by the cancelled appointment's own slot
      -- (else the latest booking's). Converted leads keep their own row above.
      SELECT l.phone,
             (COALESCE((SELECT max(cx.appt_dt) FROM call_notes cx
                         WHERE cx.lead_phone = l.phone AND cx.appt_status = 'cancelled'),
                       (SELECT max(bk.appt_dt) FROM call_notes bk
                         WHERE bk.lead_phone = l.phone AND ${BOOKING_NOTE('bk')})) AT TIME ZONE 'Asia/Kolkata') AS at,
             NULL::text AS follow_kind, l.appt_round, 'cancelled'::text AS hist_kind, NULL::text AS hist_coach
        -- Only leads with a cancel on record — a 'cancelled' booking note, or Not interested
        -- after a no-show — a handful. The UNION (not an OR) and the @> test let the planner
        -- see how few: written loosely it guessed thousands, the estimate crossed Postgres'
        -- JIT threshold and compiling the query took ~17 s for 0.4 s of work.
        FROM (SELECT c.* FROM leads c
               WHERE c.appt_at IS NULL
                 AND c.phone IN (SELECT cx.lead_phone FROM call_notes cx WHERE cx.appt_status = 'cancelled'
                                 UNION ALL
                                 SELECT n.phone FROM leads n WHERE n.last_note_outcome = 'not_interested'
                                    AND n.appt_history @> '[{"outcome":"no_show"}]')
              OFFSET 0) l
       -- = apptLabelSql(...) = 'cancelled', written out for a lead with no current 1:1
       -- (the full helper is large and slow to compile): booked, not converted, not
       -- consulted, and either no open no-show (none, or a cancel after it) — or Not
       -- interested saved after the last no-show (the no-show form's Cancelled).
       -- (COALESCE: the converted test is NULL, not false, for a lead with no hc_status —
       -- and a cancel clears hc_status — so a bare NOT would drop every cancelled lead.)
       WHERE ${bookedSql('l.')} AND NOT COALESCE((${AF_CONVERTED}), false) AND NOT ${consultedSql('l.')}
         AND ((COALESCE(l.hc_data->>'showup', '') <> 'false'
               AND NOT (${lastNoShowAtSql('l.')} IS NOT NULL AND NOT EXISTS (SELECT 1 FROM call_notes cy
                          WHERE cy.lead_phone = l.phone AND cy.appt_status = 'cancelled'
                            AND cy.created_at > ${lastNoShowAtSql('l.')})))
              OR (l.last_note_outcome = 'not_interested'
                  AND l.last_note_at > COALESCE(${lastNoShowAtSql('l.')}, '-infinity'::timestamptz)))
    ) u
    WHERE at IS NOT NULL`

  const conds = []
  // Drop TEST/test records, the SAME exclusion every dashboard count applies
  // (notTest). Without it a single test conversion inflated this page above the
  // Sales Board / Marketing totals — observed 2026-10-03: a TEST lead made this
  // read 204 vs the dashboards' 203. Joined as `l` in the outer query below.
  conds.push("COALESCE(l.batch_code,'') <> 'TEST' AND COALESCE(l.source,'') <> 'test'")
  const from = String(req.query?.from || '')
  if (coachView) conds.push(`s.hist_kind IS NULL AND s.follow_kind IS NULL AND l.appt_at IS NOT NULL AND ${HC_SENT_NOW}`)
  const to = String(req.query?.to || '')
  if (/^\d{4}-\d{2}-\d{2}$/.test(from)) conds.push(`s.at::date >= ${bind(from)}::date`)
  if (/^\d{4}-\d{2}-\d{2}$/.test(to)) conds.push(`s.at::date <= ${bind(to)}::date`)
  // Card-type filter. Absent → no gate. Present but empty → every type was
  // unticked, so nothing matches (never fall through to "show everything").
  let convOnly = false   // the status filter is Converted alone (see the one date filter below)
  if (req.query?.kinds != null) {
    const kinds = String(req.query.kinds).split(',').filter((k) => AF_KINDS.includes(k))
    if (!kinds.length) return res.json({ rows: [], total: 0 })
    convOnly = kinds.length === 1 && kinds[0] === 'converted'
    if (kinds.length < AF_KINDS.length) conds.push(`(${AF_KIND_FULL}) = ANY(${bind(kinds)}::text[])`)
  }
  // Page-level funnel filter (all | paid | free | 199 | 199-mnj | 50 | 50-organic).
  // tierSql returns injection-safe literals scoped to the joined leads row `l`.
  const tier = tierSql(req.query?.funnel, { col: 'l.funnel', lp: 'l.landing_page_url' })
  if (tier) conds.push(tier)
  // Free-text search over name + phone. Digits-only input matches the phone
  // loosely so "98765" finds +91 98765..., anything else matches the name.
  // The value goes through bind() as a parameter, so % / _ from the user are at
  // worst extra wildcards in their own search — never an injection.
  const q = String(req.query?.q || '').trim()
  if (q) {
    const like = '%' + q + '%'
    conds.push(`(l.name ILIKE ${bind(like)} OR l.phone ILIKE ${bind(like)})`)
  }
  // Health-coach filter — MULTI-select. Comma-separated ids; 'none' = handed
  // over to nobody yet. Several picks are OR'd (these coaches, or unassigned).
  const multiIdFilter = (raw, col) => {
    const parts = String(raw || '').split(',').map((s) => s.trim()).filter(Boolean)
    if (!parts.length) return
    const ids = parts.filter((p) => /^\d+$/.test(p)).map(Number)
    const wantNone = parts.includes('none')
    const ors = []
    if (ids.length) ors.push(`${col} = ANY(${bind(ids)}::int[])`)
    // 'none' (Unassigned) also takes a lead whose owner no longer exists — a deleted
    // user's leads read "Unassigned" in the Setter / Coach column, so the filter must
    // find them there too (2026-11-24: 1,313 leads of deleted setters 14 / 51).
    if (wantNone) ors.push(`(${col} IS NULL OR NOT EXISTS (SELECT 1 FROM users ux WHERE ux.id = ${col}))`)
    if (ors.length) conds.push(`(${ors.join(' OR ')})`)
  }
  multiIdFilter(req.query?.coach, 'l.hc_user_id')
  // Setter filter — MULTI-select. 'none' = not assigned to a setter.
  multiIdFilter(req.query?.setter, 'l.assigned_user_id')
  // Mega Filter — tag/subtag/sugar/age/gender/profession/location (latest
  // call_notes row, joined as `cn` below) + HC status. Owner (coach/setter)
  // is already covered by multiIdFilter above.
  applyMegaListConds(req, bind, conds)
  applyMegaHcStatus(req, 'l', conds)
  // Sales Board's demographic-columns status dropdown — narrows the
  // "Appointment Types" card (row 2) the same way it narrows row 1.
  applyDemoStatus(req, 'l', bind, conds)
  // Extra filters (behind the Filter button): Appt Fixed / Appointment date /
  // Converted date ranges + attempt number.
  const dr = (col, fromKey, toKey) => {
    const f = String(req.query?.[fromKey] || ''); const t = String(req.query?.[toKey] || '')
    if (/^\d{4}-\d{2}-\d{2}$/.test(f)) conds.push(`${col} >= ${bind(f)}::date`)
    if (/^\d{4}-\d{2}-\d{2}$/.test(t)) conds.push(`${col} <= ${bind(t)}::date`)
  }
  dr(AF_BOOK_DAY, 'fixFrom', 'fixTo')
  const fixActive = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query?.fixFrom || '')) || /^\d{4}-\d{2}-\d{2}$/.test(String(req.query?.fixTo || ''))
  // Appointment date = the Sales Board's appointment day (apptDaySql): the current
  // 1:1, else — after a no-show cleared it — the latest completed booking's slot.
  dr(apptDaySql('l.'), 'apptFrom', 'apptTo')
  // Converted range = the coach-form payment date, AND the lead must be converted.
  {
    const cf = String(req.query?.convFrom || ''); const ct = String(req.query?.convTo || '')
    if (/^\d{4}-\d{2}-\d{2}$/.test(cf) || /^\d{4}-\d{2}-\d{2}$/.test(ct)) conds.push(AF_CONVERTED)
  }
  dr(`(${PD_DATE_SQL('l.')})`, 'convFrom', 'convTo')
  // Converted range → pick those few leads FIRST (2026-11-24). Left to itself the
  // planner ran the whole appointment UNION for every lead before applying this
  // small filter (~157 s for Nov 1–24, a few hundred leads). With the phones known
  // up front, `s.phone = ANY(…)` is pushed into each UNION arm (index lookups).
  {
    const cf = String(req.query?.convFrom || ''); const ct = String(req.query?.convTo || '')
    const cOk = /^\d{4}-\d{2}-\d{2}$/.test(cf); const tOk = /^\d{4}-\d{2}-\d{2}$/.test(ct)
    if (cOk || tOk) {
      const pp = []
      const pd = `(${PD_DATE_SQL('l.')})`
      const range = [cOk && `${pd} >= $${pp.push(cf)}::date`, tOk && `${pd} <= $${pp.push(ct)}::date`].filter(Boolean)
      const { rows: cps } = await query(`SELECT l.phone FROM leads l WHERE ${AF_CONVERTED} AND ${range.join(' AND ')}`, pp)
      if (!cps.length) return res.json({ rows: [], total: 0 })
      conds.push(`s.phone = ANY(${bind(cps.map((r) => r.phone))}::text[])`)
    }
  }
  // Consultation date = the coach form's "Consultation date" (consult-date rule:
  // older showed-up consults without that field are dated by the appointment).
  // Leads not consulted yet have no consultation date, so a range leaves them out.
  dr(`(CASE WHEN ${consultedSql('l.')} THEN ${consultDaySql('l.')} END)`, 'consultFrom', 'consultTo')
  // ONE plain date filter (the user's call, 2026-11-30, replacing the per-view Appt Fixed / Consultation /
  // Converted basis): a lead is listed when ANYTHING happened to it in the dates, whenever it registered —
  //   · a completed booking call (Appt fixed, the Sales Board's rule: bookedSql)
  //   · the consultation happened (consultation date)      · it converted (coach-form payment date)
  //   · one of its rows is dated in them (the 1:1, a coach return date, a past no-show, a cancelled slot)
  // The response's `counts` say how many of each happened in the dates, each on its OWN date.
  const anyF = String(req.query?.anyFrom || ''); const anyT = String(req.query?.anyTo || '')
  const anyFOk = /^\d{4}-\d{2}-\d{2}$/.test(anyF); const anyTOk = /^\d{4}-\d{2}-\d{2}$/.test(anyT)
  const anyActive = anyFOk || anyTOk
  let anyIn = null
  if (anyActive) {
    const fRef = anyFOk ? bind(anyF) : null; const tRef = anyTOk ? bind(anyT) : null
    anyIn = (e) => [fRef && `${e} >= ${fRef}::date`, tRef && `${e} <= ${tRef}::date`].filter(Boolean).join(' AND ')
  }
  // Status filter = Converted alone (the user's call, 2026-11-30): the dates mean CONVERTED in them
  // (coach-form payment date) — a lead converted in October with a coach return date in November is
  // not listed for November. The list then equals the Converted count (and the Sales Board's).
  if (anyActive && convOnly) {
    // Those few leads found FIRST (like the Converted range above) — never the whole appointment UNION.
    const pp = []
    const pd = `(${PD_DATE_SQL('l.')})`
    const range = [anyFOk && `${pd} >= $${pp.push(anyF)}::date`, anyTOk && `${pd} <= $${pp.push(anyT)}::date`].filter(Boolean)
    const { rows: cps } = await query(`SELECT l.phone FROM leads l WHERE ${AF_CONVERTED} AND ${range.join(' AND ')}`, pp)
    if (!cps.length) return res.json({ rows: [], total: 0, counts: { fixed: 0, consults: 0, converted: 0, followups: 0 } })
    conds.push(`s.phone = ANY(${bind(cps.map((r) => r.phone))}::text[])`)
  } else if (anyActive) {
    // The leads with a booking / consultation / conversion in the dates, found FIRST (like the Converted
    // range above) so the appointment UNION is never run for every lead.
    const pp = []
    const pin = (e) => [anyFOk && `${e} >= $${pp.push(anyF)}::date`, anyTOk && `${e} <= $${pp.push(anyT)}::date`].filter(Boolean).join(' AND ')
    const { rows: hit } = await query(
      `SELECT l.phone FROM leads l
        WHERE ${bookedSql('l.', pin)}
           OR (${consultedSql('l.')} AND ${pin(consultDaySql('l.'))})
           OR (${AF_CONVERTED} AND ${pin(`(${PD_DATE_SQL('l.')})`)})`, pp)
    conds.push(`(${anyIn('s.at::date')} OR s.phone = ANY(${bind(hit.map((r) => r.phone))}::text[]))`)
  }
  // Attempt = the attempt shown on the row (a past no-show row keeps its own
  // round), so filtering "1st" never returns a row that reads 2nd.
  const attempt = Number(req.query?.attempt)
  if (Number.isFinite(attempt) && attempt > 0) conds.push(`COALESCE(s.appt_round, 1) = ${bind(attempt)}`)
  const where = conds.length ? `WHERE ${conds.join(' AND ')}` : ''
  const joins = `FROM (${src}) s
                 JOIN leads l ON l.phone = s.phone
                 LEFT JOIN users hu ON hu.id = l.hc_user_id
                 LEFT JOIN users su ON su.id = l.assigned_user_id
                 ${CN_LATERAL_SQL('l')}
                 ${where}`
  const filterParams = [...params]          // snapshot before the paging binds

  // Cap raised to 2000 so the coach "All appointments" grab board can load the
  // whole set (the admin table still pages at 25, so it's unaffected).
  const lim = Math.min(2000, Math.max(1, Number(req.query?.limit) || 25))
  const off = Math.max(0, Number(req.query?.offset) || 0)
  // ONE ROW PER LEAD: a lead can match several event sources (original 1:1 +
  // scheduled follow-up/partial + past no-show attempts). DISTINCT ON (phone)
  // keeps only its LATEST event, so the board never shows the same lead twice —
  // the row you see is always their current/next state. (follow_kind tiebreak so
  // a same-minute return outranks the original appointment.)
  let rows
  let cnt
  try {
  ;({ rows } = await queryWithin(APPT_PAGE_MS,
    `WITH picked AS (
       SELECT DISTINCT ON (l.phone)
              l.phone, l.name, l.funnel, l.landing_page_url, l.converted,
              l.hc_status, l.hc_data, l.hc_user_id,
              l.appt_at,  -- the setter-booked 1:1 (older consults' consultation date)
              su.name AS setter_name,
              COALESCE(s.hist_coach, hu.name) AS coach_name,
              s.follow_kind AS "hcFollowKind",
              s.appt_round AS appt_round,
              s.at AS _at,
              to_char(s.at, 'YYYY-MM-DD') AS slot_date,
              (EXTRACT(HOUR FROM s.at) * 60 + EXTRACT(MINUTE FROM s.at))::int AS "apptStartMin",
              -- When the SETTER fixed the appointment: the booking day of the latest
              -- completed booking call (unified rule, see AF_BOOK_DAY).
              to_char(${AF_BOOK_DAY}, 'YYYY-MM-DD') AS "apptFixed",
              -- Converted date = the payment date recorded in the health-coach form
              -- (calendar date, IST wall-clock, no timezone shift).
              CASE
                WHEN l.hc_data->>'payment_date' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}' THEN substring(l.hc_data->>'payment_date' for 10)
                WHEN l.hc_data->>'payment_date' ~ '^[0-9]{1,2} [A-Za-z]{3} [0-9]{4}'
                  THEN to_char(to_date(substring(l.hc_data->>'payment_date' from '^[0-9]{1,2} [A-Za-z]{3} [0-9]{4}'), 'DD Mon YYYY'), 'YYYY-MM-DD')
                ELSE NULL END AS "convertedDate",
              (${AF_CONVERTED}) AS "isConverted",
              (${AF_KIND_FULL}) AS kind
       ${joins}
       -- With the Appt Fixed filter on, a lead's row is the 1:1 that was FIXED —
       -- not a later coach follow-up / partial date, which read as a wrong-month
       -- "appointment" (user, 2026-11-17: Appt Fixed = October listed November).
       ORDER BY l.phone, ${fixActive ? '(s.follow_kind IS NULL AND s.hist_kind IS NULL) DESC, (s.follow_kind IS NULL) DESC,' : ''}
                ${anyActive ? `(${anyIn('s.at::date')}) DESC,` : ''} s.at DESC, (s.follow_kind IS NOT NULL) DESC,
                -- a cancel after a no-show shares that no-show's date: the cancel is the newer state
                COALESCE(s.hist_kind = 'cancelled', false) DESC,
                -- a lead rebooked into the SAME slot it missed: the live 1:1 is the current state,
                -- not the old missed attempt (…7200, 2026-11-20)
                (s.hist_kind IS NULL) DESC
     )
     SELECT * FROM picked
     -- phone breaks ties (picked has one row per phone): many 1:1s share a time,
     -- and without it LIMIT/OFFSET could show a lead on two pages and skip another.
     ORDER BY _at, phone
     LIMIT ${bind(lim)} OFFSET ${bind(off)}`,
    params,
  ))
  cnt = await queryWithin(APPT_PAGE_MS, anyActive
    ? `SELECT COUNT(DISTINCT l.phone) n,
              COUNT(DISTINCT l.phone) FILTER (WHERE ${bookedSql('l.', anyIn)}) fixed,
              COUNT(DISTINCT l.phone) FILTER (WHERE ${consultedSql('l.')} AND ${anyIn(consultDaySql('l.'))}) consults,
              COUNT(DISTINCT l.phone) FILTER (WHERE ${AF_CONVERTED} AND ${anyIn(`(${PD_DATE_SQL('l.')})`)}) converted,
              COUNT(DISTINCT l.phone) FILTER (WHERE s.follow_kind IS NOT NULL AND ${anyIn('s.at::date')}) followups
         ${joins}`
    : `SELECT COUNT(DISTINCT l.phone) n ${joins}`, filterParams)
  } catch (e) {
    // 57014 = statement_timeout: tell the page plainly instead of a bare 500.
    if (e?.code === '57014') return res.status(504).json({ error: 'These filters took too long to load. Try a shorter date range or fewer filters.' })
    throw e
  }
  // G Meet + Recording columns (the user's call, 2026-12-02): for THIS page's leads,
  // the latest Meet link made for their current coach (same rule as /meet/lead) and
  // their newest recording's state. One small read, separate from the heavy query
  // above; skipped when Meet was never used (no tables). The video itself is opened
  // on click through /meet/lead/:phone (signed S3 link), never sent in this list.
  if (rows.length && await meetTablesExist().catch(() => false)) {
    try {
      const { rows: mx } = await query(
        `SELECT p.phone,
                (SELECT k.meeting_uri FROM meet_links k
                  WHERE k.lead_phone = p.phone AND k.coach_id IS NOT DISTINCT FROM p.hc ORDER BY k.id DESC LIMIT 1) AS meet_uri,
                (SELECT r.status FROM meet_recordings r
                  WHERE r.lead_phone = p.phone AND r.status NOT IN ('ignored', 'unmatched')
                  ORDER BY (r.status = 'copied') DESC, r.start_at DESC NULLS LAST LIMIT 1) AS rec_status,
                (SELECT count(*)::int FROM meet_recordings r WHERE r.lead_phone = p.phone AND r.status = 'copied') AS rec_count
           FROM unnest($1::text[], $2::int[]) AS p(phone, hc)`,
        [rows.map((r) => r.phone), rows.map((r) => (r.hc_user_id == null ? null : Number(r.hc_user_id)))])
      const by = new Map(mx.map((m) => [m.phone, m]))
      for (const r of rows) {
        const m = by.get(r.phone)
        r.meetUri = m?.meet_uri || null
        r.recStatus = m?.rec_status || null
        r.recCount = m?.rec_count || 0
      }
    } catch (e) { /* the columns just show "Not created" / "No recording" */ }
  }
  const c0 = cnt.rows[0]
  res.json({ rows, total: Number(c0.n),
    ...(anyActive ? { counts: { fixed: Number(c0.fixed), consults: Number(c0.consults), converted: Number(c0.converted), followups: Number(c0.followups) } } : {}) })
}))

// ---- Sales Dashboard — the VSL Funnel "formula dashboard" computed live. -----
// Lead-funnel + calling + appointment counts are by REGISTRATION date (IST);
// conversions (total + per health coach) are by CONV_AT (the payment date), so
// "Total Conversion" matches the rest of the app. Scoped by funnel + batch.
// ---- Sales Board top cards (the user's call, 2026-11-22) -----------------------
// Live now: a health coach's 1:1 form pings every 20 s while it is open
// (POST /hc-live) and says goodbye on close. Kept in this server's memory only —
// no table — and an entry with no ping for 60 s has gone quiet.
const hcLive = new Map() // coach user id → { phone, since, at }
const HC_LIVE_MS = 60 * 1000
adminRouter.post('/hc-live', ah(async (req, res) => {
  const phone = String(req.body?.phone || '').replace(/\D/g, '').slice(-15)
  const me = Number(req.userId)
  if (!me) return res.json({ ok: false })
  if (!phone || req.body?.open === false) { hcLive.delete(me); return res.json({ ok: true }) }
  const was = hcLive.get(me)
  hcLive.set(me, { phone, since: was && was.phone === phone ? was.since : Date.now(), at: Date.now() })
  res.json({ ok: true })
}))
// Live now + Follow-up overdue + Appointments overdue — always "as of now", the
// board's funnel only (Today appointments / Consultation done / Converted today
// come from /sales-dashboard for today, so they match the board exactly).
const IST_DTP = (v) => `CASE WHEN ${v} ~ '${AF_DTP_RX}' THEN (to_timestamp(${v}, 'DD Mon YYYY, HH12:MI AM')::timestamp AT TIME ZONE 'Asia/Kolkata') END`
adminRouter.get('/sales-today-extras', ah(async (req, res) => {
  if (req.role !== 'admin') return res.status(403).json({ error: 'admins only' })
  const funnel = String(req.query?.funnel || 'all').trim().toLowerCase()
  const p = []
  const conds = ["COALESCE(l.batch_code,'') <> 'TEST'", "COALESCE(l.source,'') <> 'test'"]
  if (funnel && funnel !== 'all') {
    if (SD_KNOWN_TIERS.has(funnel)) conds.push(`(${tierSql(funnel)})`) // its bare columns are leads' own
    else { p.push(funnel); conds.push(`l.funnel = $${p.length}`) }
  }
  const scope = conds.join(' AND ')
  const conv = LEAD_CONVERTED // bare columns: only leads has them in these queries
  // Live now
  const now = Date.now()
  for (const [k, v] of hcLive) if (now - v.at > HC_LIVE_MS) hcLive.delete(k)
  const liveIds = [...hcLive.keys()]
  let live = []
  if (liveIds.length) {
    const { rows } = await query(`
      SELECT u.id AS coach_id, u.name AS coach, l.phone, l.name, su.name AS setter,
             to_char(l.appt_at AT TIME ZONE 'Asia/Kolkata', 'DD Mon, HH12:MI AM') AS appt
        FROM unnest($1::int[], $2::text[]) AS x(uid, ph)
        JOIN users u ON u.id = x.uid
        LEFT JOIN leads l ON l.phone = x.ph
        LEFT JOIN users su ON su.id = l.assigned_user_id`,
    [liveIds, liveIds.map((k) => hcLive.get(k).phone)])
    live = rows.map((r) => ({ ...r, since: hcLive.get(r.coach_id)?.since || now }))
      .sort((a, b) => a.since - b.since)
  }
  // Follow-up overdue — the coach's follow-up / partial-payment follow-up date has passed, not converted.
  const { rows: followups } = await query(`
    SELECT l.phone, l.name, cu.name AS coach, f.kind, f.due,
           to_char(f.due AT TIME ZONE 'Asia/Kolkata', 'DD Mon, HH12:MI AM') AS due_label
      FROM leads l
      CROSS JOIN LATERAL (VALUES ('Follow-up', ${IST_DTP("l.hc_data->>'followup_date'")}),
                                 ('Partial payment', ${IST_DTP("l.hc_data->>'partial_followup'")})) AS f(kind, due)
      LEFT JOIN users cu ON cu.id = l.hc_user_id
      LEFT JOIN (SELECT lead_phone, MAX(created_at) AS at FROM calls GROUP BY 1) lc ON lc.lead_phone = l.phone
      LEFT JOIN (SELECT phone AS s_phone, MAX(created_at) AS at FROM submissions GROUP BY 1) ls ON ls.s_phone = l.phone
     WHERE ${scope} AND l.hc_status = 'done' AND f.due IS NOT NULL AND f.due < now() AND NOT ${conv} -- every follow-up overdue right now, any month (the user's call, 2026-11-22)
       -- a follow-up date counts only while the coach's status is still "follow up"
       AND (f.kind <> 'Follow-up' OR l.hc_data->>'status' = 'follow up')
       -- and only while UNDONE: the coach has not saved the 1:1 form since it fell due
       -- (the user's call, 2026-11-22 — done ones are not shown)
       AND COALESCE((CASE WHEN l.hc_data->>'saved_at' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}' THEN (l.hc_data->>'saved_at')::timestamptz END) < f.due, true)
       -- and nothing has happened on the lead since (the user's call, 2026-11-22: only
       -- what is CURRENTLY past its date and untouched) — no call, call note, new
       -- registration or later appointment after the follow-up time
       AND COALESCE(l.appt_at <= f.due, true)
       AND NOT EXISTS (SELECT 1 FROM call_notes tn WHERE tn.lead_phone = l.phone AND tn.created_at > f.due)
       AND COALESCE(lc.at <= f.due, true) AND COALESCE(ls.at <= f.due, true)
     ORDER BY f.due DESC LIMIT 5000`, p)
  // Appointments overdue — a booked 1:1 whose time has passed with no coach outcome
  // yet (not shown / no-show / consult date), not converted, not cancelled.
  const { rows: appts } = await query(`
    SELECT l.phone, l.name, su.name AS setter, cu.name AS coach, l.appt_at AS due,
           to_char(l.appt_at AT TIME ZONE 'Asia/Kolkata', 'DD Mon, HH12:MI AM') AS due_label
      FROM leads l
      LEFT JOIN users su ON su.id = l.assigned_user_id
      LEFT JOIN users cu ON cu.id = l.hc_user_id
      LEFT JOIN (SELECT lead_phone, MAX(created_at) AS at FROM calls GROUP BY 1) lc ON lc.lead_phone = l.phone
      LEFT JOIN (SELECT phone AS s_phone, MAX(created_at) AS at FROM submissions GROUP BY 1) ls ON ls.s_phone = l.phone
     WHERE ${scope} AND l.appt_at IS NOT NULL AND l.appt_at < now() -- every overdue appointment, any date (the user's call, 2026-11-22)
       AND ${bookedSql('l.')}
       AND NOT ${conv} AND COALESCE(l.hc_status, '') <> 'done'
       AND COALESCE(l.hc_data->>'showup', '') NOT IN ('true', 'false')
       AND COALESCE(l.hc_data->>'consult_date', '') = ''
       -- undone only: no coach save of the 1:1 form since the slot time
       AND COALESCE((CASE WHEN l.hc_data->>'saved_at' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}' THEN (l.hc_data->>'saved_at')::timestamptz END) < l.appt_at, true)
       -- untouched since the slot time: no call, call note or new registration after it
       AND NOT EXISTS (SELECT 1 FROM call_notes tn WHERE tn.lead_phone = l.phone AND tn.created_at > l.appt_at)
       AND COALESCE(lc.at <= l.appt_at, true) AND COALESCE(ls.at <= l.appt_at, true)
       AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(l.appt_history) = 'array' THEN l.appt_history ELSE '[]'::jsonb END) h
                        WHERE h->>'outcome' = 'no_show' AND (h->>'appt_at')::timestamptz = l.appt_at)
     ORDER BY l.appt_at DESC LIMIT 5000`, p)
  res.json({ now, live, followups, appts })
}))

adminRouter.get('/sales-dashboard', ah(async (req, res) => {
  if (req.role !== 'admin') return res.status(403).json({ error: 'admins only' })
  const snap = salesSnapshotFor(req)
  if (snap) return res.json(snap)
  res.json(await salesDashboardData(req))
}))
// Which funnels had anything on which IST day — a lead that registered, an
// appointment (1:1 or webinar slot), or a coach-recorded payment. The Sales
// Board's funnel dropdown lists only funnels with a day inside the picked dates
// (the user's call, 2026-11-20). Sent as ONE day map so the page works out any
// range (1D/7D/Custom…) itself, instantly — no request per date change (the
// first version asked per range and lagged behind the board's own queries).
// ?funnels = the dropdown's own values, so admin-added funnels are checked too
// (those match the funnel column exactly). Cached 5 min per funnel list.
const SD_KNOWN_TIERS = new Set(['free', 'paid', 'pennovate', 'incoming', 'mdc-camp', 'retargeting', 'spl-webinar', '199-mnj', '199', '50-organic', '50'])
const sdFunnelDaysCache = new Map() // funnels csv → { at, data }
adminRouter.get('/sales-dashboard/funnels', ah(async (req, res) => {
  if (req.role !== 'admin') return res.status(403).json({ error: 'admins only' })
  const values = [...new Set(String(req.query?.funnels || '').split(',').map((s) => s.trim().toLowerCase())
    .filter((v) => v && v !== 'all' && v.length <= 60))].slice(0, 40)
  if (!values.length) return res.json({ days: {} })
  // Optional `basis` (Fixed Appointments, 2026-11-30): the days of ONE event only, the same date its
  // single date filter counts — fix = booking day · consult = consultation held · conv = payment date
  // (converted) · appt = the appointment's day. No basis = any activity (the Sales Board, unchanged).
  // any = every one of those days (Fixed Appointments' one plain date filter, 2026-11-30).
  // reg = the registration day only (2026-12-02: the Leads / Lead registry / End to End pages,
  // whose date filter is the registration date — a funnel with only appointments that week has no rows there).
  const basis = ['fix', 'consult', 'conv', 'appt', 'any', 'reg'].includes(String(req.query?.basis || '')) ? String(req.query.basis) : ''
  const key = `${basis}|${values.join(',')}`
  const hit = sdFunnelDaysCache.get(key)
  if (hit && Date.now() - hit.at < 5 * 60 * 1000) return res.json(hit.data)
  const p = []
  const b = (v) => { p.push(v); return `$${p.length}` }
  // '50' here = leads that really LANDED on the ₹50 site (the Comparing page's split):
  // tierSql('50') is also the catch-all for paid leads with no landing page, and one
  // such stray lead used to light up "50 - MHS" for a whole month (2026-11-24).
  const tierFlag = (v) => (v === '50' ? `${tierSql(v)} AND landing_page_url IS NOT NULL` : tierSql(v))
  const flags = values.map((v, i) => `(${SD_KNOWN_TIERS.has(v) ? tierFlag(v) : `funnel = ${b(v)}`}) "f${i}"`)
  // Form tests from a developer copy of a site (localhost, Netlify previews) are not
  // funnel activity — they made funnels nobody ran show up (the user's call, 2026-11-24).
  const { rows } = await query(`WITH l AS (
      SELECT ${flags.join(', ')},
        ${{
          fix: `ARRAY[${AF_BOOK_DAY}]`,
          consult: `ARRAY[CASE WHEN ${consultedSql('l.')} THEN ${consultDaySql('l.')} END]`,
          conv: `ARRAY[CASE WHEN ${convertedSql('l.')} THEN ${PD_DATE_SQL('l.')} END]`,
          appt: `ARRAY[${APPT_EVT_IST}]`,
          reg: `ARRAY[(registered_at AT TIME ZONE 'Asia/Kolkata')::date]`,
          any: `ARRAY[${AF_BOOK_DAY}, CASE WHEN ${consultedSql('l.')} THEN ${consultDaySql('l.')} END,
                      CASE WHEN ${convertedSql('l.')} THEN ${PD_DATE_SQL('l.')} END, ${APPT_EVT_IST}]`,
        }[basis] || `ARRAY[(registered_at AT TIME ZONE 'Asia/Kolkata')::date, ${APPT_EVT_IST}, ${PD_DATE_SQL()}]`} ds
      FROM leads l WHERE COALESCE(batch_code,'') <> 'TEST' AND COALESCE(source,'') <> 'test'
        AND ${notTestLp('landing_page_url')})
    SELECT to_char(d, 'YYYY-MM-DD') d, ${values.map((_, i) => `bool_or("f${i}") "f${i}"`).join(', ')}
    FROM l, unnest(l.ds) d WHERE d IS NOT NULL GROUP BY d`, p)
  const days = Object.fromEntries(values.map((v) => [v, []]))
  for (const r of rows) values.forEach((v, i) => { if (r[`f${i}`]) days[v].push(r.d) })
  for (const v of values) days[v].sort()
  const data = { days }
  sdFunnelDaysCache.set(key, { at: Date.now(), data })
  res.json(data)
}))
// The ≤10-min-old precomputed sales numbers (computeViewSnapshots), served only for
// the plain view they were built for: a preset range × funnel with no other filter
// (batch all, activity basis, no pay / level / setter / status / … pick). The numbers
// read nothing but req.query, so one copy serves every admin. "Today" stays live.
const SD_SNAP_PARAMS = { funnel: null, from: null, to: null, batch: ['', 'all'], basis: ['', 'activity'], pay: ['', 'all'] }
function salesSnapshotFor(req) {
  const q = req.query || {}
  for (const [k, v] of Object.entries(q)) {
    if (!hasQueryValue(v)) continue
    if (!(k in SD_SNAP_PARAMS)) return null
    const ok = SD_SNAP_PARAMS[k]
    if (ok && !ok.includes(String(v).trim().toLowerCase())) return null
  }
  if (_isTodayRange(q.from, q.to)) return null
  const funnel = String(q.funnel || 'all').toLowerCase()
  return getViewSnapshot(`sd|${funnel}|${_ymd(q.from) || ''}|${_ymd(q.to) || ''}`)
}
// The Sales Board numbers for req.query's filters (only req.query is read). Also
// powers a Tactical Meeting's personal view for a setter / coach (see
// /tactical-meetings/:id/mine), there scoped to that one person.
async function salesDashboardData(req) {
  const from = _ymd(req.query?.from); const to = _ymd(req.query?.to)
  const notTest = `COALESCE(batch_code,'') <> 'TEST' AND COALESCE(source,'') <> 'test' AND ${notTestLp('landing_page_url')}`
  const tier = tierSql(req.query?.funnel)
  const batch = String(req.query?.batch || '').trim()
  const batchOn = batch && batch.toLowerCase() !== 'all'
  const ist = (c) => `(${c} AT TIME ZONE 'Asia/Kolkata')::date`
  // Optional payment-state filter for the funnel card (all | paySuccess |
  // payFailed | orderCreated). Scopes every count to that bucket of leads.
  const PAY_PRED = { paySuccess: LEAD_PAY_SUCCESS, payFailed: LEAD_PAY_FAILED, orderCreated: LEAD_ORDER_CREATED, paidLeads: LEAD_PAID_LEADS, freeLeads: LEAD_FREE_LEADS }
  const payPred = PAY_PRED[String(req.query?.pay || 'all')] || null

  // 1) Lead funnel + calling + appointment counts — by registration date.
  const p1 = []
  const b1 = (v) => { p1.push(v); return `$${p1.length}` }
  const c1 = [notTest]
  // Status dropdown on a status with a funnel stage: row 2 is dated like that
  // funnel tile (applyDemoStatus' `win`), not by registration.
  const apptWin = statusWindow(req) ? { from, to } : null
  if (from && to && !apptWin) c1.push(`${ist('registered_at')} BETWEEN ${b1(from)}::date AND ${b1(to)}::date`)
  if (tier) c1.push(tier)
  if (batchOn) c1.push(`batch_code = ${b1(batch)}`)
  if (payPred) c1.push(payPred)
  applyMegaListConds(req, b1, c1)
  applyMegaOwnerConds(req, 'leads', b1, c1)
  applyMegaHcStatus(req, 'leads', c1)
  applyMegaApptRange(req, 'leads', b1, c1)
  applyDemoStatus(req, 'leads', b1, c1, apptWin)
  // Each query below is STARTED here and awaited together further down — they
  // don't depend on each other (2026-11-15 speed fix: one after another they
  // took ~3 s on every Analytics / Sales Board open).
  const fQ = query(`SELECT
      COUNT(*)::int "totalLeads",
      COUNT(*) FILTER (WHERE ${LEAD_PAY_SUCCESS})::int "paySuccess",
      COUNT(*) FILTER (WHERE ${LEAD_PAY_FAILED})::int "payFailed",
      COUNT(*) FILTER (WHERE ${LEAD_ORDER_CREATED})::int "orderCreated",
      COUNT(*) FILTER (WHERE payment_status = 'manual')::int "manualPaid",
      COUNT(*) FILTER (WHERE assigned_user_id IS NOT NULL)::int "assigned",
      COUNT(*) FILTER (WHERE NOT (${noCallActivity()}))::int "called",
      COUNT(*) FILTER (WHERE assigned_user_id IS NOT NULL AND ${noCallActivity()})::int "notCalled",
      COUNT(*) FILTER (WHERE appt_at IS NOT NULL AND ${ist('appt_at')} > ${ist('registered_at')})::int "apptNextDay",
      COUNT(*) FILTER (WHERE ${LEAD_APPT_FIXED})::int "apptFixed",
      COUNT(*) FILTER (WHERE ${LEAD_SHOWED_UP})::int "showedUp",
      COUNT(*) FILTER (WHERE hc_status = 'done')::int "consultDone",
      COUNT(*) FILTER (WHERE last_note_outcome IN ('not_picked','auto_paused'))::int "dnp",
      COUNT(*) FILTER (WHERE leads.lead_tag = 'JUNK')::int "junk",
      COUNT(*) FILTER (WHERE ${LEAD_CONVERTED})::int "convByReg"
    FROM leads ${CN_LATERAL_SQL('leads')} WHERE ${c1.join(' AND ')}`, p1)

  // REGISTRATION COHORT funnel: every stage below counts leads that REGISTERED in
  // the window and asks whether that same lead reached the stage — so the funnel
  // always reads top-to-bottom (Total Leads ≥ Appointment Fixed ≥ … ≥ Converted)
  // for every funnel filter, including back-catalog ones like TFS. paySuccess,
  // apptFixed, showedUp, consultDone and convByReg already come from query 1 on
  // that basis; conversions/setters below are re-dated to match.

  // 2) Conversions total + per coach — PAYMENT cohort (leads that CONVERTED in
  // the window), grouped by coach.
  const p2 = []
  const b2 = (v) => { p2.push(v); return `$${p2.length}` }
  // Payment cohort: leads whose coach-recorded PAYMENT DATE (PD_DATE_SQL) falls
  // in the window — "conversions that HAPPENED this period", regardless of when
  // the lead registered. This is the SAME basis Marketing Analytics' "Conversion
  // Count" uses, so the Sales Board's "Total Conversion" / funnel "Converted"
  // step now ties out with Marketing exactly (per request, 2026-10-02). Note:
  // Total Leads stays registration-dated, so on very short ranges a lead that
  // registered earlier but paid in-window can make Converted momentarily exceed
  // that day's Total Leads in the funnel visual — accepted trade-off for matching
  // Marketing. The separate "Conversion · by registered date" tile (convByReg,
  // query 1) keeps the registration basis its label promises.
  const c2 = [notTest, LEAD_CONVERTED]
  // A Converted status in the dropdown → dated like the funnel's Converted tile
  // (same payment date on 'activity'; the appointment date on 'appt').
  const convWin = statusWindow(req)?.kind === 'conv' ? { from, to } : null
  if (from && to && !convWin) c2.push(`(${PD_DATE_SQL('l.')}) BETWEEN ${b2(from)}::date AND ${b2(to)}::date`)
  if (tier) c2.push(tier)
  if (batchOn) c2.push(`batch_code = ${b2(batch)}`)
  if (payPred) c2.push(payPred)
  applyMegaListConds(req, b2, c2)
  applyMegaOwnerConds(req, 'l', b2, c2)
  applyMegaHcStatus(req, 'l', c2)
  applyMegaApptRange(req, 'l', b2, c2)
  applyDemoStatus(req, 'l', b2, c2, convWin)
  const coachesQ = query(
    `SELECT COALESCE(hu.name, 'Unassigned') AS coach, COUNT(*)::int n
       FROM leads l LEFT JOIN users hu ON hu.id = l.hc_user_id
       ${CN_LATERAL_SQL('l')}
      WHERE ${c2.join(' AND ')}
      GROUP BY COALESCE(hu.name, 'Unassigned') ORDER BY n DESC, coach`, p2)

  // 2b) Appointments fixed per SETTER — registration cohort (matching the funnel's
  // "Appointment Fixed" tile), grouped by the setter who owns the lead.
  const psb = []
  const bsb = (v) => { psb.push(v); return `$${psb.length}` }
  const csb = [notTest]
  if (tier) csb.push(tier)
  if (batchOn) csb.push(`batch_code = ${bsb(batch)}`)
  if (payPred) csb.push(payPred)
  // Unified rule (funnelStageSql): a completed booking call, dated by the toggle
  // basis — the same count as the funnel's "Appointment Fixed" tile.
  let apptWinS
  let bookWinS = null // the booking-day window, for the booker credit below
  if (from && to && !apptWin) {
    const pf = bsb(from), pt = bsb(to)
    bookWinS = (e) => `${e} BETWEEN ${pf}::date AND ${pt}::date`
    apptWinS = funnelStageSql({ p: 'l.', basis: basisOf(req), inRange: bookWinS }).appt
  } else apptWinS = bookedSql('l.')
  applyMegaListConds(req, bsb, csb)
  applyMegaOwnerConds(req, 'l', bsb, csb)
  applyMegaHcStatus(req, 'l', csb)
  applyMegaApptRange(req, 'l', bsb, csb)
  applyDemoStatus(req, 'l', bsb, csb, apptWin)
  // A booked lead a repeat moved away stays in its BOOKING setter's row (creditSetterSql).
  const rpS = await repeatSql(query)
  const settersQ = query(
    `SELECT COALESCE(su.name, 'Unassigned') AS setter, COUNT(*)::int n
       FROM leads l LEFT JOIN users su ON su.id = ${creditSetterSql(rpS, 'l.', bookWinS)}
       ${CN_LATERAL_SQL('l')}
      WHERE ${csb.join(' AND ')} AND ${apptWinS}
      GROUP BY COALESCE(su.name, 'Unassigned') ORDER BY n DESC, setter`, psb)

  // 2c) Health Coach panel — leads grouped by the coach they're assigned to, using
  // the SAME status filter the board's demographic dropdown applies (applyDemoStatus),
  // NOT hardcoded to conversions. "All leads" → every lead assigned to each coach;
  // a status → that status per coach. Registration cohort, like the funnel counts.
  const pcl = []
  const bcl = (v) => { pcl.push(v); return `$${pcl.length}` }
  const ccl = [notTest, 'l.hc_user_id IS NOT NULL']
  if (from && to && !apptWin) ccl.push(`${ist('l.registered_at')} BETWEEN ${bcl(from)}::date AND ${bcl(to)}::date`)
  if (tier) ccl.push(tier)
  if (batchOn) ccl.push(`batch_code = ${bcl(batch)}`)
  if (payPred) ccl.push(payPred)
  applyMegaListConds(req, bcl, ccl)
  applyMegaOwnerConds(req, 'l', bcl, ccl)
  applyMegaHcStatus(req, 'l', ccl)
  applyMegaApptRange(req, 'l', bcl, ccl)
  applyDemoStatus(req, 'l', bcl, ccl, apptWin)
  const coachLeadsQ = query(
    `SELECT hu.name AS coach, COUNT(*)::int n
       FROM leads l JOIN users hu ON hu.id = l.hc_user_id
       ${CN_LATERAL_SQL('l')}
      WHERE ${ccl.join(' AND ')}
      GROUP BY hu.name ORDER BY n DESC, coach`, pcl)

  // 2c) Gender split — the latest non-null call_notes.gender per lead, among
  // leads REGISTERED in the window (same scope as the funnel counts).
  const pg = []
  const bg = (v) => { pg.push(v); return `$${pg.length}` }
  const cg = [notTest]
  if (from && to) cg.push(`${ist('l.registered_at')} BETWEEN ${bg(from)}::date AND ${bg(to)}::date`)
  if (tier) cg.push(tier)
  if (batchOn) cg.push(`l.batch_code = ${bg(batch)}`)
  if (payPred) cg.push(payPred)
  applyMegaListConds(req, bg, cg)
  applyMegaOwnerConds(req, 'l', bg, cg)
  applyMegaHcStatus(req, 'l', cg)
  applyMegaApptRange(req, 'l', bg, cg)
  const gQ = query(`
    WITH demo AS (
      SELECT DISTINCT ON (cn.lead_phone) cn.lead_phone AS phone, NULLIF(TRIM(cn.gender::text), '') AS g
        FROM call_notes cn
       WHERE NULLIF(TRIM(cn.gender::text), '') IS NOT NULL
       ORDER BY cn.lead_phone, cn.created_at DESC
    )
    SELECT
      COUNT(*) FILTER (WHERE lower(d.g) LIKE 'm%')::int AS male,
      COUNT(*) FILTER (WHERE lower(d.g) LIKE 'f%')::int AS female
      FROM leads l JOIN demo d ON d.phone = l.phone
      ${CN_LATERAL_SQL('l')}
     WHERE ${cg.join(' AND ')}`, pg)

  // ── Funnel date-basis toggle (Sales Board funnel's own switch) ─────────────
  // Each funnel stage can be dated two ways; Total Leads stays registration-dated
  // in both. This is ADDITIVE — `funnel`/`conversion`/`rates` above are unchanged;
  // only the `funnelToggle` object below is new, and the funnel visual reads it.
  //  • 'appt'     — by the APPOINTMENT's own date: Appointment Fixed / Consultation
  //                 Done / Converted all keyed to appt_at|slot_date falling in range
  //                 (what's on the calendar for the window).
  //  • 'activity' — by WHEN the action happened in the window (default): appointment
  //                 BOOKED (a call-note with appt_dt, created in range), consult
  //                 FILED (hc_data.saved_at in range), payment made (PD_DATE in range).
  const funnelBasis = basisOf(req)
  const pT = []
  const bT = (v) => { pT.push(v); return `$${pT.length}` }
  const cT = [notTest]
  if (tier) cT.push(tier)
  if (batchOn) cT.push(`batch_code = ${bT(batch)}`)
  if (payPred) cT.push(payPred)
  applyMegaListConds(req, bT, cT)
  applyMegaOwnerConds(req, 'leads', bT, cT)
  applyMegaHcStatus(req, 'leads', cT)
  applyMegaApptRange(req, 'leads', bT, cT)
  applyDemoStatus(req, 'leads', bT, cT)
  const hasR = Boolean(from && to)
  const fB = hasR ? bT(from) : null
  const tB = hasR ? bT(to) : null
  const inReg = hasR ? `${ist('registered_at')} BETWEEN ${fB}::date AND ${tB}::date` : 'TRUE'
  // Unified stage rules (funnelStageSql): appointment = completed booking call,
  // consultation = consult date / showed up, converted = coach payment date.
  const inRange = (e) => (hasR ? `${e} BETWEEN ${fB}::date AND ${tB}::date` : `${e} IS NOT NULL`)
  const stage = funnelStageSql({ p: '', basis: funnelBasis, inRange })
  const mAppt = stage.appt
  const mConsult = stage.consult
  const mConv = stage.conv
  const ftgQ = query(
    `SELECT COUNT(*) FILTER (WHERE ${inReg})::int    "totalLeads",
            COUNT(*) FILTER (WHERE ${mAppt})::int    "apptFixed",
            COUNT(*) FILTER (WHERE ${mConsult})::int "consultDone",
            COUNT(*) FILTER (WHERE ${mConv})::int    "converted",
            -- Revenue = the amounts the health coaches actually entered
            -- (hc_data.paid_amount) for exactly the leads counted as Converted.
            COALESCE(SUM(NULLIF(regexp_replace(COALESCE(hc_data->>'paid_amount', ''), '[^0-9.]', '', 'g'), '')::numeric)
              FILTER (WHERE ${mConv}), 0)::bigint "revenue",
            COUNT(*) FILTER (WHERE ${mConv} AND NULLIF(regexp_replace(COALESCE(hc_data->>'paid_amount', ''), '[^0-9.]', '', 'g'), '') IS NULL)::int "revenueMissing",
            -- Of the bookings above: still to come, or passed and waiting for the
            -- coach's mark — so a recent day's show-up rate isn't read as final.
            COUNT(*) FILTER (WHERE ${mAppt} AND ${showStateSql()} IN ('upcoming', 'waiting'))::int "showPending",
            -- Showed up with NO booking call at all: kept out of the show-up count,
            -- shown apart (dated by the visit, as there is no booking to date it by).
            COUNT(*) FILTER (WHERE ${showedNoBookingSql()} AND ${inRange(funnelBasis === 'appt' ? apptDaySql() : consultDaySql())})::int "showNoBooking"
       FROM leads ${CN_LATERAL_SQL('leads')} WHERE ${cT.join(' AND ')}`, pT)
  // The registry visit counts (skipped under a status pick) run alongside too.
  const visitsQ = String(req.query?.status || '').trim() ? null : registryVisitCounts(req, { from, to, mega: true })
  const [{ rows: [f] }, { rows: coaches }, { rows: setters }, { rows: coachLeads }, { rows: [g] }, { rows: [ftg] }, visitsRaw] =
    await Promise.all([fQ, coachesQ, settersQ, coachLeadsQ, gQ, ftgQ, visitsQ])
  const conversion = coaches.reduce((s, r) => s + r.n, 0)
  // Every page reads the funnel stages off `f` (Goals, Tactical Meeting, the
  // rate cards) — so they take the SAME toggle-dated counts as the funnel tiles.
  // "Showed up" IS "consultation done" under the unified rule.
  f.apptFixed = ftg.apptFixed
  f.consultDone = ftg.consultDone
  f.showedUp = ftg.consultDone
  f.showPending = ftg.showPending
  f.showNoBooking = ftg.showNoBooking
  const pct = (a, b) => (b > 0 ? Math.round((a / b) * 1000) / 10 : null)
  const rates = {
    leadToAppt: pct(f.apptFixed, f.totalLeads),
    apptToShow: pct(f.showedUp, f.apptFixed),
    leadToShow: pct(f.showedUp, f.totalLeads),
    paySuccessRate: pct(f.paySuccess, f.paySuccess + f.payFailed + f.orderCreated),
    manualRecovery: pct(f.manualPaid, f.payFailed + f.orderCreated),
    callConnect: pct(f.called, f.assigned),
    apptToConv: pct(conversion, f.apptFixed),
    showToConv: pct(conversion, f.showedUp),
    paySuccessToConv: pct(conversion, f.paySuccess),
  }
  // Total leads / Payment success / Payment failed / Order created exactly as the
  // Lead registry counts them (every checkout visit, duplicates included). Extra
  // fields — `funnel`/`rates` stay per person because Goals and the Tactical
  // Meeting read them; only the Sales Board cards show `visits`/`visitRates`.
  let visits = null
  let visitRates = null
  if (visitsRaw) {
    visits = visitsRaw
    visitRates = {
      ...rates,
      leadToAppt: pct(f.apptFixed, visits.totalLeads),
      leadToShow: pct(f.showedUp, visits.totalLeads),
      paySuccessRate: pct(visits.paySuccess, visits.totalLeads),
      manualRecovery: pct(f.manualPaid, visits.payFailed + visits.orderCreated),
      paySuccessToConv: pct(conversion, visits.paySuccess),
    }
  }
  return { funnel: f, conversion, coaches, coachLeads, setters, rates, gender: g, funnelToggle: ftg, funnelBasis, visits, visitRates }
}

// Daily conversion counts per health coach, for the Goals dashboard's trend
// chart — same predicates/date-basis as /sales-dashboard's own `coaches`
// query (CONV_AT/payment date), just grouped by day too instead of summed
// over the whole window. Returns one row per (day, coach) pair that has at
// least one conversion; the frontend fills in the zero days/coaches itself.
adminRouter.get('/sales-dashboard-trend', ah(async (req, res) => {
  if (req.role !== 'admin') return res.status(403).json({ error: 'admins only' })
  const from = _ymd(req.query?.from); const to = _ymd(req.query?.to)
  const notTest = "COALESCE(batch_code,'') <> 'TEST' AND COALESCE(source,'') <> 'test'"
  const tier = tierSql(req.query?.funnel)
  const batch = String(req.query?.batch || '').trim()
  const batchOn = batch && batch.toLowerCase() !== 'all'
  const PAY_PRED = { paySuccess: LEAD_PAY_SUCCESS, payFailed: LEAD_PAY_FAILED, orderCreated: LEAD_ORDER_CREATED, paidLeads: LEAD_PAID_LEADS, freeLeads: LEAD_FREE_LEADS }
  const payPred = PAY_PRED[String(req.query?.pay || 'all')] || null
  const PD_DATE = PD_DATE_SQL('l.')
  const params = []
  const bind = (v) => { params.push(v); return `$${params.length}` }
  const conds = [notTest, LEAD_CONVERTED]
  if (from && to) conds.push(`(${PD_DATE}) BETWEEN ${bind(from)}::date AND ${bind(to)}::date`)
  if (tier) conds.push(tier)
  if (batchOn) conds.push(`batch_code = ${bind(batch)}`)
  if (payPred) conds.push(payPred)
  applyMegaListConds(req, bind, conds)
  applyMegaOwnerConds(req, 'l', bind, conds)
  applyMegaHcStatus(req, 'l', conds)
  applyMegaApptRange(req, 'l', bind, conds)
  applyDemoStatus(req, 'l', bind, conds)
  const { rows } = await query(
    `SELECT to_char((${PD_DATE}), 'YYYY-MM-DD') AS day, COALESCE(hu.name, 'Unassigned') AS coach, COUNT(*)::int n
       FROM leads l LEFT JOIN users hu ON hu.id = l.hc_user_id
       ${CN_LATERAL_SQL('l')}
      WHERE ${conds.join(' AND ')}
      GROUP BY (${PD_DATE}), COALESCE(hu.name, 'Unassigned')
      ORDER BY 1`, params)
  res.json({ rows })
}))

// Daily appointments-fixed per SETTER, for the Goals dashboard's appointment
// trend chart — same predicates/date-basis as /sales-dashboard's own
// `setters` query (APPT_EVT_IST/appointment date, LEAD_APPT_FIXED), grouped by
// day too. One row per (day, setter) with >=1 appointment; the frontend
// zero-fills the rest.
adminRouter.get('/sales-dashboard-appt-trend', ah(async (req, res) => {
  if (req.role !== 'admin') return res.status(403).json({ error: 'admins only' })
  const from = _ymd(req.query?.from); const to = _ymd(req.query?.to)
  const notTest = "COALESCE(batch_code,'') <> 'TEST' AND COALESCE(source,'') <> 'test'"
  const tier = tierSql(req.query?.funnel)
  const batch = String(req.query?.batch || '').trim()
  const batchOn = batch && batch.toLowerCase() !== 'all'
  const PAY_PRED = { paySuccess: LEAD_PAY_SUCCESS, payFailed: LEAD_PAY_FAILED, orderCreated: LEAD_ORDER_CREATED, paidLeads: LEAD_PAID_LEADS, freeLeads: LEAD_FREE_LEADS }
  const payPred = PAY_PRED[String(req.query?.pay || 'all')] || null
  const params = []
  const bind = (v) => { params.push(v); return `$${params.length}` }
  // Unified rule: a completed booking call, one point per lead on its booking
  // day ('activity') or its appointment's own date ('appt') — so the bars add up
  // to the funnel's "Appointment Fixed" tile.
  const byAppt = basisOf(req) === 'appt'
  const hasR = Boolean(from && to)
  const fB = hasR ? bind(from) : null; const tB = hasR ? bind(to) : null
  const inR = (e) => (hasR ? `${e} BETWEEN ${fB}::date AND ${tB}::date` : `${e} IS NOT NULL`)
  const dayJoin = byAppt
    ? `CROSS JOIN LATERAL (SELECT ${apptDaySql('l.')} AS day) bd`
    : `CROSS JOIN LATERAL (SELECT min(${BOOK_DAY_SQL('bk')}) AS day FROM call_notes bk
         WHERE bk.lead_phone = l.phone AND ${BOOKING_NOTE('bk')} AND ${inR(BOOK_DAY_SQL('bk'))}) bd`
  const conds = [notTest, bookedSql('l.'), inR('bd.day')]
  if (tier) conds.push(tier)
  if (batchOn) conds.push(`batch_code = ${bind(batch)}`)
  if (payPred) conds.push(payPred)
  applyMegaListConds(req, bind, conds)
  applyMegaOwnerConds(req, 'l', bind, conds)
  applyMegaHcStatus(req, 'l', conds)
  applyMegaApptRange(req, 'l', bind, conds)
  applyDemoStatus(req, 'l', bind, conds)
  // A booked lead a repeat moved away stays with its BOOKING setter (creditSetterSql).
  const rp = await repeatSql(query)
  const { rows } = await query(
    `SELECT to_char(bd.day, 'YYYY-MM-DD') AS day, COALESCE(su.name, 'Unassigned') AS setter, COUNT(*)::int n
       FROM leads l LEFT JOIN users su ON su.id = ${creditSetterSql(rp, 'l.', byAppt ? null : inR)}
       ${CN_LATERAL_SQL('l')}
       ${dayJoin}
      WHERE ${conds.join(' AND ')}
      GROUP BY bd.day, COALESCE(su.name, 'Unassigned')
      ORDER BY 1`, params)
  res.json({ rows })
}))

// The LEADS behind a Sales-Dashboard tile — same predicates + funnel/batch/date
// scoping as /sales-dashboard, so each modal list ties out with its tile's count.
// `card` is the tile key; `coach` (name, or 'Unassigned') narrows the per-coach
// conversion tiles. Clicking a lead then opens its journey (lead-timeline).
adminRouter.get('/sales-dashboard-leads', ah(async (req, res) => {
  if (req.role !== 'admin') return res.status(403).json({ error: 'admins only' })
  const from = _ymd(req.query?.from); const to = _ymd(req.query?.to)
  const hasRange = from && to
  const notTest = "COALESCE(batch_code,'') <> 'TEST' AND COALESCE(source,'') <> 'test'"
  const tier = tierSql(req.query?.funnel)
  const batch = String(req.query?.batch || '').trim()
  const batchOn = batch && batch.toLowerCase() !== 'all'
  const ist = (c) => `(${c} AT TIME ZONE 'Asia/Kolkata')::date`
  const card = String(req.query?.card || '')
  // NAME (not id) — narrows ONE tile's drill-down to the coach that per-coach
  // row belongs to. Deliberately a different param than the Mega Filter's `hc`
  // (id-list, filters the whole dashboard) so the two never collide.
  const coach = String(req.query?.coachName || '').trim()
  // Registration-cohort buckets — every tile (and its drill-down) is counted for
  // leads that registered in the window, so the funnel reads top-to-bottom.
  const G1 = {
    totalLeads: 'true',
    paySuccess: LEAD_PAY_SUCCESS,
    payFailed: LEAD_PAY_FAILED,
    orderCreated: LEAD_ORDER_CREATED,
    paidLeads: LEAD_PAID_LEADS,
    freeLeads: LEAD_FREE_LEADS,
    manualPaid: "payment_status = 'manual'",
    assigned: 'assigned_user_id IS NOT NULL',
    called: `NOT (${noCallActivity()})`,
    notCalled: `assigned_user_id IS NOT NULL AND ${noCallActivity()}`,
    apptNextDay: `appt_at IS NOT NULL AND ${ist('appt_at')} > ${ist('registered_at')}`,
    apptFixed: bookedSql(),
    showedUp: showedFromBookingSql(),
    consultDone: "hc_status = 'done'",
  }
  const params = []
  const bind = (v) => { params.push(v); return `$${params.length}` }
  const conds = [notTest]
  if (tier) conds.push(tier)
  if (batchOn) conds.push(`batch_code = ${bind(batch)}`)
  // The Board's Paid / Free pick — the same predicates its numbers use
  // (salesDashboardData PAY_PRED), so a tile's list is the people behind its number
  // (2026-11-20: Paid leads Converted read 48 but the list showed all 68).
  const SDL_PAY = { paySuccess: LEAD_PAY_SUCCESS, payFailed: LEAD_PAY_FAILED, orderCreated: LEAD_ORDER_CREATED, paidLeads: LEAD_PAID_LEADS, freeLeads: LEAD_FREE_LEADS }
  if (SDL_PAY[String(req.query?.pay || '')]) conds.push(SDL_PAY[String(req.query.pay)])
  let dateCol
  // Funnel-stage tiles use the unified stage rules on the toggle basis, exactly
  // like the tile counts (funnelStageSql) — the stage carries its own window.
  const stageWin = () => {
    const fB = hasRange ? bind(from) : null; const tB = hasRange ? bind(to) : null
    return funnelStageSql({ p: 'leads.', basis: basisOf(req), inRange: (e) => (hasRange ? `${e} BETWEEN ${fB}::date AND ${tB}::date` : `${e} IS NOT NULL`) })
  }
  const STAGE_CARD = { apptFixed: 'appt', showedUp: 'consult', consultDone: 'consult' }
  if (card === 'conversion' || card === 'coach') {
    // Conversion tiles — converted by the coach-form payment date in the window,
    // the same count as the Converted tile.
    conds.push(stageWin().conv)
    dateCol = null
    if (card === 'coach') {
      if (coach && coach.toLowerCase() !== 'unassigned') {
        conds.push(`hc_user_id IN (SELECT id FROM users WHERE name = ${bind(coach)})`)
      } else {
        conds.push('hc_user_id IS NULL') // "Unassigned" conversions
      }
    }
  } else if (card === 'convByReg') {
    // Converted leads, but dated by REGISTRATION — the cohort that arrived in the
    // window and later converted (whenever the payment happened).
    conds.push(LEAD_CONVERTED)
    dateCol = ist('registered_at')
  } else if (card === 'setter') {
    // Appointments fixed, narrowed to one setter (the lead owner) — same rule and
    // window as the setters panel / "Appointment Fixed" tile.
    conds.push(stageWin().appt)
    // NAME (not id) — same reasoning as coachName above, vs. the Mega Filter's
    // id-list `setter`.
    const setter = String(req.query?.setterName || '').trim()
    // Same setter the Sales Board's setters panel counts the lead under — a booked
    // lead a repeat moved away stays with its BOOKING setter (creditSetterSql).
    const rpL = await repeatSql(query)
    const wl = hasRange ? (() => { const f = bind(from), t = bind(to); return (e) => `${e} BETWEEN ${f}::date AND ${t}::date` })() : null
    const who = creditSetterSql(rpL, 'leads.', wl)
    if (setter && setter.toLowerCase() !== 'unassigned') {
      conds.push(`${who} IN (SELECT id FROM users WHERE name = ${bind(setter)})`)
    } else {
      conds.push(`${who} IS NULL`)
    }
    dateCol = null
  } else if (card === 'coachLeads') {
    // Health Coach panel drill-down — this coach's leads (not just conversions);
    // the status dropdown below narrows to the picked status so it ties out.
    conds.push('hc_user_id IS NOT NULL')
    if (coach && coach.toLowerCase() !== 'unassigned') {
      conds.push(`hc_user_id IN (SELECT id FROM users WHERE name = ${bind(coach)})`)
    }
    dateCol = ist('registered_at')
  } else if (STAGE_CARD[card]) {
    conds.push(stageWin()[STAGE_CARD[card]])
    dateCol = null
  } else {
    const w = G1[card]
    if (!w) return res.json({ leads: [] })
    conds.push(`(${w})`)
    // Registration cohort — every other modal ties out with its tile.
    dateCol = ist('registered_at')
  }
  // The demographic columns' status dropdown. For 'totalLeads' this narrows
  // to whichever bucket is picked, matching exactly how /mega-filter-counts
  // computes the same dropdown's counts (DEMO_STATUS_PRED / dateByConversion),
  // so a drilled-into lead list always ties out with the column count that
  // opened it. Every OTHER card (row 2's tiles — assigned/called/setter/
  // coach/...) also gets the predicate AND'd onto its own base condition
  // above, matching how /sales-dashboard's own aggregate counts apply it
  // (see applyDemoStatus) — but keeps ITS OWN date basis rather than
  // switching to the payment date, same reasoning as applyDemoStatus's.
  const demoStatus = String(req.query?.status || '').trim()
  // A status with a funnel stage on the Sales Board: tiles switch to that
  // funnel tile's dating, matching /sales-dashboard's row 2 and
  // /mega-filter-counts. Conversion tiles switch only for the Converted
  // statuses (where their own payment-date basis is the same window);
  // convByReg is registration-dated by definition.
  const sWinL = statusWindow(req)
  const apptWin = Boolean(sWinL) && card !== 'convByReg'
    && (sWinL.kind === 'conv' || !['conversion', 'coach'].includes(card))
  if (apptWin) {
    conds.push(statusWindowSql(req, 'leads', bind, hasRange ? from : '', hasRange ? to : ''))
  } else if (demoStatus) {
    if (DEMO_STATUS_PRED[demoStatus]) conds.push(DEMO_STATUS_PRED[demoStatus])
    else if (demoStatus === 'CONVERTED') conds.push(LEAD_CONVERTED)
    else conds.push(`(${STATUS_CASE_SQL('leads')}) = ${bind(demoStatus)}`)
    if (card === 'totalLeads' && (demoStatus === 'CONVERTED' || DEMO_STATUS_DATE_BY_CONV.has(demoStatus))) dateCol = `(${PD_DATE_SQL()})`
  }
  if (hasRange && !apptWin && dateCol) conds.push(`${dateCol} BETWEEN ${bind(from)}::date AND ${bind(to)}::date`)
  applyMegaListConds(req, bind, conds)
  applyMegaOwnerConds(req, 'leads', bind, conds)
  applyMegaHcStatus(req, 'leads', conds)
  applyMegaApptRange(req, 'leads', bind, conds)
  const { rows } = await query(
    `SELECT leads.name, leads.phone, leads.paid,
        to_char(registered_at AT TIME ZONE 'Asia/Kolkata', 'DD Mon, HH12:MI AM') AS registered,
        (payment_status = 'manual') AS offline_paid,
        (converted IS TRUE OR (hc_status = 'done' AND (hc_data->>'status' = 'paid' AND COALESCE(hc_data->>'conv_pending', '') <> 'true'))) AS converted,
        leads.hc_user_id, leads.hc_status, leads.hc_data,
        hu.name AS hc_name,
        leads.assigned_user_id, su.name AS setter_name
       FROM leads ${CN_LATERAL_SQL('leads')}
       LEFT JOIN users hu ON hu.id = leads.hc_user_id
       LEFT JOIN users su ON su.id = leads.assigned_user_id
       WHERE ${conds.join(' AND ')}
       ORDER BY registered_at DESC LIMIT 2000`, params)
  res.json({ leads: rows })
}))

// ---- Coach outcome buckets, in ONE place -----------------------------------
// Shared by the Health Coach tabs and the coach board so the two can never
// disagree about what "converted" means. Every clause assumes leads aliased `l`.
// done = the coach filed the consult; the outcome then lives in hc_data.
const HC_DONE = `l.hc_status = 'done'`
const HC_TABS = {
  // hc_status is NULL until the consult is filed, and NOT (NULL = 'done') is
  // NULL — which excludes every row. IS DISTINCT FROM is null-safe.
  appointments: `l.hc_status IS DISTINCT FROM 'done'`,
  // Coach "My Appointments" = still-active work: not yet consulted OR a follow-up.
  mine: `(l.hc_status IS DISTINCT FROM 'done' OR lower(COALESCE(l.hc_data->>'status','')) = 'follow up')`,
  follow_up: `lower(COALESCE(l.hc_data->>'status','')) = 'follow up'`,
  // a partial payment whose installments reached the course fee is fully paid (2026-11-23)
  partial: `lower(COALESCE(l.hc_data->>'payment_mode','')) = 'partial payment' AND COALESCE(l.hc_data->>'fully_paid','') <> 'true'`,
  completed: `${HC_DONE} AND lower(COALESCE(l.hc_data->>'status','')) = 'paid'`,
  // Not converted = consult done, not paid, and NOT a follow-up (those stay in My
  // Appointments) — so the three coach outcome tabs don't overlap.
  not_converted: `${HC_DONE} AND lower(COALESCE(l.hc_data->>'status','')) NOT IN ('paid','follow up','refunded')`,
  // Refunded = a conversion the coach later refunded (POST /hc/refund). It is no
  // longer 'paid' and `converted` is false, so it drops out of every conversion
  // count; it lives only on the coach's "My Refund" tab.
  refunded: `${HC_DONE} AND lower(COALESCE(l.hc_data->>'status','')) = 'refunded'`,
}
const HC_SHOWUP = `(l.hc_data->>'showup') = 'true'`
// A handover has an appointment if the setter booked a 1:1 (appt_at) OR the lead
// holds a funnel webinar slot (slot_date).
const HC_HAS_APPT = `(l.appt_at IS NOT NULL OR l.slot_date IS NOT NULL)`
// A coach OWNS leads they've grabbed even when the current 1:1 slot is empty —
// e.g. a lead bounced to history after a no-show and re-grabbed before the setter
// rebooked. The coach-facing lists therefore also keep a lead that HAS or HAD an
// appointment (appt_history present) so an owned-but-slotless lead stays visible in
// "My Appointments" instead of silently vanishing.
const HC_HAS_OR_HAD_APPT = `(l.appt_at IS NOT NULL OR l.slot_date IS NOT NULL OR jsonb_typeof(l.appt_history) = 'array')`

// EVERY converted lead — powers the L2 Join page. Unlike /hc/appointments this
// does NOT require a coach handover or an appointment, so conversions that have
// no app-access date yet (or aren't coach-assigned) still show. The page computes
// L2 eligibility (access date + 1 month) where an access date exists, and flags
// the rest as "no access date yet".
// Parsed conversion date for an HC-assigned lead (payment_date, else access_date),
// tolerant of ISO 'YYYY-MM-DD…' and the DateTimePicker's 'DD Mon YYYY[, …]' display
// string. NULL when neither is set — used for the newest-first sort + date filter.
const L2_CONV_DATE = `COALESCE(
  CASE WHEN l.hc_data->>'payment_date' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}' THEN (substring(l.hc_data->>'payment_date' for 10))::date
       WHEN l.hc_data->>'payment_date' ~ '^[0-9]{1,2} [A-Za-z]{3} [0-9]{4}' THEN to_date(substring(l.hc_data->>'payment_date' from '^[0-9]{1,2} [A-Za-z]{3} [0-9]{4}'), 'DD Mon YYYY')
       ELSE NULL END,
  CASE WHEN l.hc_data->>'access_date' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}' THEN (substring(l.hc_data->>'access_date' for 10))::date
       WHEN l.hc_data->>'access_date' ~ '^[0-9]{1,2} [A-Za-z]{3} [0-9]{4}' THEN to_date(substring(l.hc_data->>'access_date' from '^[0-9]{1,2} [A-Za-z]{3} [0-9]{4}'), 'DD Mon YYYY')
       ELSE NULL END)`

adminRouter.get('/l2-converted', ah(async (req, res) => {
  if (req.role !== 'admin') return res.status(403).json({ error: 'admins only' })
  // EVERY lead handed to a health coach (hc_user_id set) — not just the converted
  // ones — with the full HC consult data. Server-side searched, filtered, sorted
  // (newest conversion first) and OPT-IN paged (?limit=) so the page loads one
  // slice at a time instead of every row.
  const params = []
  const bind = (v) => { params.push(v); return `$${params.length}` }
  const conds = ["COALESCE(l.batch_code,'') <> 'TEST'", "COALESCE(l.source,'') <> 'test'", 'l.hc_user_id IS NOT NULL']
  const setter = String(req.query?.setter || '').trim()
  if (setter) conds.push(`su.name = ${bind(setter)}`)
  const coach = String(req.query?.coach || '').trim()
  if (coach) conds.push(`hu.name = ${bind(coach)}`)
  const q = String(req.query?.q || '').trim()
  if (q) {
    const like = `%${q.toLowerCase()}%`
    const digits = q.replace(/\D/g, '')
    const byText = `(lower(COALESCE(l.name,'')) LIKE ${bind(like)}
                    OR lower(COALESCE(l.batch_code,'')) LIKE ${bind(like)}
                    OR lower(COALESCE(hu.name,'')) LIKE ${bind(like)}
                    OR lower(COALESCE(su.name,'')) LIKE ${bind(like)})`
    conds.push(digits ? `(${byText} OR regexp_replace(l.phone,'[^0-9]','','g') LIKE ${bind(`%${digits}%`)})` : byText)
  }
  const from = _ymd(req.query?.from); const to = _ymd(req.query?.to) // converted-date range
  if (from) conds.push(`${L2_CONV_DATE} >= ${bind(from)}::date`)
  if (to) conds.push(`${L2_CONV_DATE} <= ${bind(to)}::date`)
  const where = conds.join(' AND ')
  const filterParams = [...params]

  const paged = req.query?.limit != null
  let tail = ''
  if (paged) {
    const lim = Math.min(200, Math.max(1, Number(req.query.limit) || 50))
    const off = Math.max(0, Number(req.query?.offset) || 0)
    tail = `LIMIT ${bind(lim)} OFFSET ${bind(off)}`
  }
  const { rows } = await query(
    `SELECT l.phone, l.name, l.batch_code, l.funnel, l.landing_page_url,
            l.hc_status, l.hc_data, l.converted, l.appt_at, l.appt_round,
            -- When the SETTER fixed the appointment: latest call-note that set a slot.
            (SELECT to_char(max(cn.created_at) AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD')
               FROM call_notes cn WHERE cn.lead_phone = l.phone AND cn.appt_dt IS NOT NULL
                AND COALESCE(cn.appt_status, '') NOT IN ('cancelled', 'rescheduled', 'removed')) AS "apptFixed",
            hu.name AS coach_name, su.name AS setter_name
       FROM leads l
       LEFT JOIN users hu ON hu.id = l.hc_user_id
       LEFT JOIN users su ON su.id = l.assigned_user_id
      WHERE ${where}
      ORDER BY ${L2_CONV_DATE} DESC NULLS LAST, l.name
      ${tail}`, params)
  if (!paged) return res.json(rows) // legacy full-list shape (unused now, kept safe)
  const cnt = await query(
    `SELECT COUNT(*) n FROM leads l
       LEFT JOIN users hu ON hu.id = l.hc_user_id
       LEFT JOIN users su ON su.id = l.assigned_user_id
      WHERE ${where}`, filterParams)
  // Distinct setter/coach names across ALL hc-assigned leads (for the dropdowns —
  // must not be limited to the current page).
  const base = "l.hc_user_id IS NOT NULL AND COALESCE(l.batch_code,'')<>'TEST' AND COALESCE(l.source,'')<>'test'"
  const opt = await query(
    `SELECT ARRAY(SELECT DISTINCT su.name FROM leads l JOIN users su ON su.id=l.assigned_user_id
                   WHERE ${base} AND su.name IS NOT NULL ORDER BY su.name) AS setters,
            ARRAY(SELECT DISTINCT hu.name FROM leads l JOIN users hu ON hu.id=l.hc_user_id
                   WHERE ${base} AND hu.name IS NOT NULL ORDER BY hu.name) AS coaches`)
  res.json({ rows, total: Number(cnt.rows[0].n), setters: opt.rows[0].setters || [], coaches: opt.rows[0].coaches || [] })
}))

// Appointments handed to a coach — powers the Health Coach page. Admins see all
// (optionally filtered by ?coachId); a coach sees only their own.
adminRouter.get('/hc/appointments', ah(async (req, res) => {
  // Admin sees every handover (optionally one coach's); a signed-in coach only
  // ever sees their own — their org role comes from the users table.
  let coachFilter = null
  if (req.role !== 'admin') {
    const me = await query(`SELECT role FROM users WHERE id = $1`, [req.userId])
    if (me.rows[0]?.role !== 'health_coach') return res.status(403).json({ error: 'not allowed' })
    coachFilter = ownerIdsOf(req)            // the coach — or the coaches picked in the admin's view
  } else if (req.query?.coachId) {
    coachFilter = [Number(req.query.coachId) || 0].filter(Boolean)
  }
  const params = []
  const bind = (v) => { params.push(v); return `$${params.length}` }
  // Requiring slot_date alone hid every setter-booked handover from the page.
  const conds = [HC_HAS_OR_HAD_APPT, 'l.hc_user_id IS NOT NULL']
  if (coachFilter?.length) conds.push(`l.hc_user_id = ANY(${bind(coachFilter)}::int[])`)

  // ---- Tab scoping, mirroring the coach console exactly (see HC_TABS above) --
  const tab = String(req.query?.tab || '')
  if (HC_TABS[tab]) conds.push(`(${HC_TABS[tab]})`)

  // Multi-coach filter (admin only) — comma-separated ids.
  const coachIds = String(req.query?.coachIds || '').split(',').map((n) => Number(n)).filter(Boolean)
  if (coachIds.length) conds.push(`l.hc_user_id = ANY(${bind(coachIds)}::int[])`)

  // Appointment-date range (My Appointments filter). The day = the setter-booked
  // 1:1 (appt_at, IST) or the webinar slot (slot_date).
  const apptFrom = _ymd(req.query?.apptFrom); const apptTo = _ymd(req.query?.apptTo)
  // Partial Follow Up page (2026-11-23): the date range is the partial follow-up
  // day, and the list runs soonest follow-up first.
  const pfuAt = IST_DTP("l.hc_data->>'partial_followup'")
  // …and it lists ONLY leads really paid in part (the user's call, 2026-11-23): the
  // consult is filed as Paid with an amount above 0 and a partial follow-up date set.
  if (tab === 'partial') {
    conds.push(`l.hc_status = 'done'`, `lower(COALESCE(l.hc_data->>'status','')) = 'paid'`,
      `COALESCE(substring(replace(COALESCE(l.hc_data->>'paid_amount',''), ',', '') from '[0-9]+(?:[.][0-9]+)?'), '0')::numeric > 0`,
      `${pfuAt} IS NOT NULL`,
      // fully paid against the course fee → nothing left to follow up
      `NOT (COALESCE(substring(COALESCE(l.hc_data->>'course_amount','') from '[0-9]+(?:[.][0-9]+)?'), '0')::numeric > 0
            AND COALESCE(substring(replace(COALESCE(l.hc_data->>'paid_amount',''), ',', '') from '[0-9]+(?:[.][0-9]+)?'), '0')::numeric
                >= COALESCE(substring(COALESCE(l.hc_data->>'course_amount','') from '[0-9]+(?:[.][0-9]+)?'), '0')::numeric)`)
  }
  const apptDayExpr = tab === 'partial'
    ? `(${pfuAt} AT TIME ZONE 'Asia/Kolkata')::date`
    : `COALESCE((l.appt_at AT TIME ZONE 'Asia/Kolkata')::date, l.slot_date)`
  if (apptFrom) conds.push(`${apptDayExpr} >= ${bind(apptFrom)}::date`)
  if (apptTo) conds.push(`${apptDayExpr} <= ${bind(apptTo)}::date`)

  // Search across lead name / phone / setter / coach.
  const q = String(req.query?.q || '').trim()
  if (q) {
    const like = `%${q.toLowerCase()}%`
    const digits = q.replace(/\D/g, '')
    const byText = `(lower(COALESCE(l.name,'')) LIKE ${bind(like)}
                    OR lower(COALESCE(su.name,'')) LIKE ${bind(like)}
                    OR lower(COALESCE(hu.name,'')) LIKE ${bind(like)})`
    conds.push(digits
      ? `(${byText} OR regexp_replace(l.phone,'[^0-9]','','g') LIKE ${bind(`%${digits}%`)})`
      : byText)
  }

  // Coach "Overall Leads" status pick (2026-11-23) — the SAME order of rules as the
  // page's hcLeadStatus(): refunded > converted > partial > follow up > not converted > appointment.
  const ovStatus = String(req.query?.ovStatus || '').split(',').filter(Boolean)
  if (ovStatus.length) {
    const done = `l.hc_status = 'done'`
    const st = `lower(COALESCE(l.hc_data->>'status',''))`
    const pm = `lower(COALESCE(l.hc_data->>'payment_mode',''))`
    const OV = {
      refunded: `(${done} AND ${st} = 'refunded')`,
      converted: `(${done} AND (${st} = 'paid' OR l.converted IS TRUE))`,
      partial: `(${pm} = 'partial payment')`,
      followup: `(${st} = 'follow up')`,
      notconverted: `(${done})`,
      appointment: `TRUE`,
    }
    const order = Object.keys(OV)
    // A row's status = the FIRST rule it meets, so each key = its rule AND NOT an earlier one.
    const keyed = order.map((k, i) => `(COALESCE(${OV[k]}, false)${order.slice(0, i).map((e) => ` AND NOT COALESCE(${OV[e]}, false)`).join('')})`)
    const picked = order.map((k, i) => (ovStatus.includes(k) ? keyed[i] : null)).filter(Boolean)
    if (picked.length) conds.push(`(${picked.join(' OR ')})`)
  }

  const where = conds.join(' AND ')
  const filterParams = [...params]        // snapshot before the paging binds
  // OPT-IN paging: only when ?limit= is given, so the coach Dashboard (which
  // needs every row for today's lists and the conversion tube) is unaffected.
  const paged = req.query?.limit != null
  let tail = ''
  if (paged) {
    const lim = Math.min(200, Math.max(1, Number(req.query.limit) || 20))
    const off = Math.max(0, Number(req.query?.offset) || 0)
    tail = `LIMIT ${bind(lim)} OFFSET ${bind(off)}`
  }
  const { rows } = await query(
    `SELECT l.phone, l.name, l.appt_at, l.slot_date, l.slot_time, l.slot_status, l.batch_code,
            l.paid, l.payment_status, l.funnel, l.landing_page_url,
            l.hc_status, l.hc_assigned_at, l.hc_data, l.converted,
            su.name AS setter_name, hu.name AS coach_name
       FROM leads l
       LEFT JOIN users su ON su.id = l.assigned_user_id
       LEFT JOIN users hu ON hu.id = l.hc_user_id
      WHERE ${where}
      ORDER BY ${tab === 'partial' ? `${pfuAt} ASC NULLS LAST,` : ''} COALESCE(l.appt_at, l.slot_date::timestamptz) DESC NULLS LAST, l.slot_time, l.phone
      ${tail}`,
    params,
  )
  const shaped = rows.map((r) => ({ ...r, slot_date: r.slot_date ? isoDate(r.slot_date) : null }))
  if (!paged) return res.json(shaped)     // legacy shape — full list
  const cnt = await query(
    `SELECT COUNT(*) n FROM leads l
       LEFT JOIN users su ON su.id = l.assigned_user_id
       LEFT JOIN users hu ON hu.id = l.hc_user_id
      WHERE ${where}`, filterParams)
  res.json({ rows: shaped, total: Number(cnt.rows[0].n) })
}))

// The shared daily POOL of booked 1:1s a coach can grab (the "All appointments"
// tab). Unlike /hc/appointments this is NOT scoped to the signed-in coach and does
// NOT require a handover — it returns EVERY appointment for the day (default today,
// IST; ?date=YYYY-MM-DD overrides), assigned or not, so the console can show who
// (if anyone) has already grabbed each one. Coach- and admin-accessible.
adminRouter.get('/hc/all-appointments', ah(async (req, res) => {
  if (req.role !== 'admin') {
    const me = await query(`SELECT role FROM users WHERE id = $1`, [req.userId])
    if (me.rows[0]?.role !== 'health_coach') return res.status(403).json({ error: 'not allowed' })
  }
  const day = _ymd(req.query?.date) // 'YYYY-MM-DD' or null → today
  const params = []
  const bind = (v) => { params.push(v); return `$${params.length}` }
  // The appointment's calendar day = appt_at (IST wall-clock) or the webinar slot.
  const dayExpr = `COALESCE((l.appt_at AT TIME ZONE 'Asia/Kolkata')::date, l.slot_date)`
  const conds = [HC_HAS_APPT, "COALESCE(l.batch_code,'') <> 'TEST'", "COALESCE(l.source,'') <> 'test'"]
  conds.push(`${dayExpr} = ${day ? `${bind(day)}::date` : `(now() AT TIME ZONE 'Asia/Kolkata')::date`}`)
  const { rows } = await query(
    `SELECT l.phone, l.name, l.appt_at, l.slot_date, l.slot_time, l.batch_code,
            l.paid, l.payment_status, l.funnel, l.landing_page_url,
            l.hc_status, l.hc_user_id, l.hc_data, l.converted, l.appt_round,
            su.name AS setter_name, hu.name AS coach_name
       FROM leads l
       LEFT JOIN users su ON su.id = l.assigned_user_id
       LEFT JOIN users hu ON hu.id = l.hc_user_id
      WHERE ${conds.join(' AND ')}
      ORDER BY COALESCE(l.appt_at, l.slot_date::timestamptz), l.slot_time, l.phone`,
    params,
  )
  const shaped = rows.map((r) => ({ ...r, slot_date: r.slot_date ? isoDate(r.slot_date) : null }))
  res.json({ rows: shaped, me: req.userId })
}))

// A coach GRABS an appointment from the pool — an EXCLUSIVE claim. The UPDATE only
// touches a still-unclaimed row (hc_user_id IS NULL), so two coaches can never hold
// the same 1:1; if someone beat them to it, the caller gets a 409 with who has it.
adminRouter.post('/hc/grab', ah(async (req, res) => {
  const me = await query(`SELECT role FROM users WHERE id = $1`, [req.userId])
  if (me.rows[0]?.role !== 'health_coach') return res.status(403).json({ error: 'health coaches only' })
  const phone = String(req.body?.phone || '').trim()
  if (!phone) return res.status(400).json({ error: 'phone required' })
  // Only a 1:1 a setter has moved to the coaches ("Move to Health Coach") can be
  // grabbed. Whether hc_sends exists is asked in its OWN query first: a statement
  // that names a missing table fails outright, whatever guard sits beside it in
  // the same statement — so before the first move every grab used to error with
  // a 500 (found + fixed 2026-11-16). No table yet = nothing has been moved yet.
  const sendsTable = await hcSendsExists()
  const { rows } = sendsTable ? await query(
    `UPDATE leads
        SET hc_user_id = $2, hc_assigned_at = now(), updated_at = now()
      WHERE phone = $1 AND hc_user_id IS NULL
        AND (appt_at IS NOT NULL OR slot_date IS NOT NULL)
        AND EXISTS (SELECT 1 FROM hc_sends hs WHERE hs.lead_phone = leads.phone AND hs.appt_at = leads.appt_at)
      RETURNING phone`,
    [phone, req.userId],
  ) : { rows: [] }
  if (rows.length) return res.json({ ok: true, grabbed: true, phone, hc_user_id: req.userId })
  // Nothing updated → not found, already claimed, or no active appointment yet.
  const cur = await query(
    `SELECT l.hc_user_id, l.appt_at, l.slot_date, u.name AS coach_name
       FROM leads l LEFT JOIN users u ON u.id = l.hc_user_id
      WHERE l.phone = $1`, [phone])
  if (!cur.rows.length) return res.status(404).json({ error: 'appointment not found' })
  const c = cur.rows[0]
  if (c.hc_user_id === req.userId) return res.json({ ok: true, grabbed: true, phone, alreadyMine: true })
  if (c.hc_user_id != null) return res.status(409).json({ error: 'already_taken', by: c.coach_name || 'another coach' })
  // Unclaimed, holds a 1:1, but the setter hasn't moved it to the coaches yet.
  if (c.appt_at) {
    const sent = sendsTable && (await query(`SELECT 1 FROM hc_sends WHERE lead_phone = $1 AND appt_at = $2`, [phone, c.appt_at])).rows.length > 0
    if (!sent) return res.status(409).json({ error: 'not_sent', message: 'Not in the pool yet — the setter hasn’t moved this 1:1 to the health coaches.' })
  }
  // Unclaimed yet still unclaimable → no current 1:1 slot. The lead bounced back to
  // the setter after a no-show and only lingers on the board as a past attempt; it
  // isn't grabbable until the setter rebooks a fresh appointment.
  return res.status(409).json({ error: 'no_appointment', message: 'Waiting for the setter to rebook — this lead has no active appointment yet.' })
}))

// A coach RELEASES (reverts) an appointment they hold back into the pool — clears
// hc_user_id so it reads "no coach yet" and any coach can grab it again. Only the
// owning coach may release, and only while it hasn't been consulted (not 'done').
adminRouter.post('/hc/release', ah(async (req, res) => {
  const me = await query(`SELECT role FROM users WHERE id = $1`, [req.userId])
  if (me.rows[0]?.role !== 'health_coach') return res.status(403).json({ error: 'health coaches only' })
  const phone = String(req.body?.phone || '').trim()
  if (!phone) return res.status(400).json({ error: 'phone required' })
  const { rows } = await query(
    `UPDATE leads
        SET hc_user_id = NULL, hc_assigned_at = NULL, updated_at = now()
      WHERE phone = $1 AND hc_user_id = $2 AND (hc_status IS DISTINCT FROM 'done')
      RETURNING phone`,
    [phone, req.userId],
  )
  if (rows.length) return res.json({ ok: true, released: true, phone })
  return res.status(409).json({ error: 'cannot_release' }) // not yours, or already consulted
}))

// A coach REVERTS a conversion → the lead drops out of "My Conversion" and back
// into "My Appointments" (hc_status cleared). The consult data is KEPT (hc remarks,
// paid amount, payment mode, …); ONLY the payment_date is cleared so it can be
// re-entered. Only the owning coach may revert their own converted lead.
// It also drops the conversion-approval flags (conv_pending / conv_reapproval /
// conv_approved_*) — a reverted lead starts clean; saving it Paid again asks for
// approval afresh (2026-11-17: a stale "Waiting for approval" outlived a revert).
adminRouter.post('/hc/revert-conversion', ah(async (req, res) => {
  const me = await query(`SELECT role FROM users WHERE id = $1`, [req.userId])
  if (me.rows[0]?.role !== 'health_coach') return res.status(403).json({ error: 'health coaches only' })
  const phone = String(req.body?.phone || '').trim()
  if (!phone) return res.status(400).json({ error: 'phone required' })
  const { rows } = await query(
    `UPDATE leads
        SET hc_status = NULL, converted = false,
            hc_data = COALESCE(hc_data, '{}'::jsonb) - 'payment_date' - 'conv_pending' - 'conv_reapproval'
                      - 'conv_approved_at' - 'conv_approved_by',
            updated_at = now()
      WHERE phone = $1 AND hc_user_id = $2
        AND NOT ${SALE_LOCKED_SQL()}   -- an approved sale is locked (2026-11-23)
      RETURNING phone`,
    [phone, req.userId],
  )
  if (!rows.length) return res.status(409).json({ error: 'cannot_revert' }) // not yours, or approved
  res.json({ ok: true, reverted: true, phone })
}))

// A coach records a REFUND on one of their converted leads. The lead stops being
// a conversion everywhere: hc_data.status becomes 'refunded' (so every
// `status = 'paid'` rule excludes it) and `converted` is cleared (so the
// `converted IS TRUE` half of LEAD_CONVERTED excludes it too). hc_status stays
// 'done' and the original consult/payment fields are kept, plus a `refund`
// record { amount, date, reason, at, by }. Only the owning coach, and only on a
// lead that is currently converted.
adminRouter.post('/hc/refund', ah(async (req, res) => {
  const me = await query(`SELECT role FROM users WHERE id = $1`, [req.userId])
  if (me.rows[0]?.role !== 'health_coach') return res.status(403).json({ error: 'health coaches only' })
  const phone = String(req.body?.phone || '').trim()
  if (!phone) return res.status(400).json({ error: 'phone required' })
  const amount = Number(req.body?.amount)
  if (!Number.isFinite(amount) || amount <= 0) return res.status(400).json({ error: 'refund amount required' })
  const date = _ymd(req.body?.date)
  if (!date) return res.status(400).json({ error: 'refund date required' })
  const reason = String(req.body?.reason || '').trim().slice(0, 500)
  // A refund is a REQUEST now (2026-11-23): the sale stays converted until a manager
  // approves it on Sales → Requests → Converted Leads; never more than was paid.
  const { rows: [cur] } = await query(`SELECT hc_data FROM leads WHERE phone = $1 AND hc_user_id = $2`, [phone, req.userId])
  const paidSoFar = moneyNum(cur?.hc_data?.paid_amount)
  if (paidSoFar > 0 && amount > paidSoFar) return res.status(400).json({ error: `The refund can’t be more than the ₹${paidSoFar} paid.` })
  const refund = { amount, date, reason, at: new Date().toISOString(), by: req.userId }
  const { rows } = await query(
    `UPDATE leads
        SET hc_data = COALESCE(hc_data, '{}'::jsonb) || jsonb_build_object('refund_pending', $3::jsonb),
            updated_at = now()
      WHERE phone = $1 AND hc_user_id = $2 AND hc_status = 'done'
        AND NOT (COALESCE(hc_data, '{}'::jsonb) ? 'refund_pending')
        AND (converted IS TRUE OR (lower(COALESCE(hc_data->>'status','')) = 'paid' AND COALESCE(hc_data->>'conv_pending', '') <> 'true'))
      RETURNING phone`,
    [phone, req.userId, JSON.stringify(refund)],
  )
  if (!rows.length) return res.status(409).json({ error: 'cannot_refund' }) // not yours / not converted / already asked
  res.json({ ok: true, refundRequested: true, phone })
}))

// Admin: per-coach tallies for the Health Coach → Board page. The mirror image
// of /caller/setter-stats, using the SAME bucket clauses as the coach tabs
// (HC_TABS) so a number here always matches the tab it links to.
//
// The streak is the run of consecutive days ending today (or yesterday — an idle
// today doesn't break it yet) on which the coach filed at least one consult.
// hc_data->>'saved_at' is an ISO string written by the consult save.
// Board → Efficiency (admin). One row per setter / health coach, in the user's
// report-sheet format, over the Board page's date range + funnel:
//   Setters: their leads in the range → how many they TALKED to (a call note
//            other than "not picked") → how many got a 1:1 BOOKED (appointment
//            fixed; bookedSql = the unified rule the Board's "Appoint Fixed"
//            uses). Efficiency = booked ÷ leads.
//            ?basis=assigned (was the default 2026-11-13 → 11-30; user 2026-11-30:
//            Registration is the default now, to match Overall Leads): a lead counts on the day it was ASSIGNED to its current
//            setter (leads.assigned_at, the latest hand-over).
//            ?basis=registered (DEFAULT): on the day the lead REGISTERED. Setter Insights
//            has a Registration / Assigned toggle for this (user, 2026-11-16).
//   Coaches: 1:1 consultations they TOOK (consultedSql) with the consult date in
//            the range → how many of those converted (convertedSql).
//            Efficiency = conversions ÷ consultations.
// Targets come from users.seniority: setters senior 80% / junior 60% lead→booking,
// coaches senior 50% / junior 40% consultation→conversion. TEST leads excluded.
// No from/to = all time. Enabled staff are always listed (even at zero).
adminRouter.get('/team/efficiency', ah(async (req, res) => {
  // A setter (staff) gets only their OWN row — the setter dashboard's Efficiency card shows the
  // same % as Caller insights → Efficiency (the user's call, 2026-12-03). Admin gets everyone.
  const self = req.role !== 'admin'
  if (self && req.role !== 'staff') return res.status(403).json({ error: 'admins only' })
  const args = []
  const regConds = []
  const consConds = []
  const from = _ymd(req.query?.from), to = _ymd(req.query?.to)
  const basis = req.query?.basis === 'assigned' ? 'assigned' : 'registered'
  // The day a setter's lead counts on — see ?basis above. A lead moved to someone
  // else counts only for its current setter.
  const LEAD_DAY = basis === 'registered'
    ? `(l.registered_at AT TIME ZONE 'Asia/Kolkata')::date`
    : `(l.assigned_at AT TIME ZONE 'Asia/Kolkata')::date`
  if (from) { args.push(from); regConds.push(`${LEAD_DAY} >= $${args.length}::date`); consConds.push(`${consultDaySql('l.')} >= $${args.length}::date`) }
  if (to) { args.push(to); regConds.push(`${LEAD_DAY} <= $${args.length}::date`); consConds.push(`${consultDaySql('l.')} <= $${args.length}::date`) }
  const tier = tierSql(String(req.query?.funnel || 'all'), { col: 'l.funnel', lp: 'l.landing_page_url' })
  const base = [`COALESCE(l.batch_code,'') <> 'TEST'`, `COALESCE(l.source,'') <> 'test'`, tier].filter(Boolean)
  const setterWhere = [...base, ...regConds].join(' AND ')
  const coachWhere = [...base, consultedSql('l.'), ...consConds].join(' AND ')
  // Booked never drops for the setter who booked (bookScopeSql): a lead a repeat
  // moved away leaves its new owner's count and is added back to its booker's.
  const rp = await repeatSql(query)
  const [s, c] = await Promise.all([
    query(
      `SELECT u.id, u.name, COALESCE(u.seniority, 'junior') AS seniority,
              -- A lead that changed setter counts for each setter who had it
              -- (never dropping when it leaves them — the user's rule, 2026-11-19).
              (COUNT(l.phone) FILTER (WHERE ${notMovedSql(rp, 'l.')})
                + ${movedCountSql(rp, (a) => `${setterWhere.replace(/\bl\./g, a)} AND ${hadLeadSql(rp, a, '= u.id')}`)})::int AS total_leads,
              -- TALKED: the setter saved a call note on the lead with any outcome
              -- except "not picked" (the customer did not answer).
              (COUNT(l.phone) FILTER (WHERE ${notMovedSql(rp, 'l.')} AND EXISTS (SELECT 1 FROM call_notes tn
                 WHERE tn.lead_phone = l.phone AND tn.caller_id = u.id
                   AND COALESCE(tn.outcome, '') <> 'not_picked'))
                + ${movedCountSql(rp, (a) => `${setterWhere.replace(/\bl\./g, a)} AND ${notedBySql(a, '= u.id', "COALESCE(rc.outcome, '') <> 'not_picked'")}`)})::int AS talked,
              (COUNT(l.phone) FILTER (WHERE ${bookedSql('l.')} AND ${notMovedSql(rp, 'l.')})
                + ${movedBookingsSql(rp, 'u.id', (a) => setterWhere.replace(/\bl\./g, a))})::int AS booked,
              -- SHOW UP (2026-12-02, back on the Efficiency table): of the same leads, the
              -- booked ones whose 1:1 is marked showed — a moved lead counts for the setter
              -- whose booking it was (RECORD_SQL.showed), like booked above.
              (COUNT(l.phone) FILTER (WHERE ${bookedSql('l.')} AND ${apptLabelSql('l.')} = 'showed' AND ${notMovedSql(rp, 'l.')})
                + ${movedCountSql(rp, (a) => `${setterWhere.replace(/\bl\./g, a)} AND ${RECORD_SQL.showed(a, '= u.id')}`)})::int AS showed,
              -- CONVERTED (2026-12-02, Caller insights → Efficiency): of the SAME leads
              -- as total_leads, how many converted (approved sale — convertedSql), a
              -- moved lead counting for each setter who had it, like total_leads.
              (COUNT(l.phone) FILTER (WHERE ${convertedSql('l.')} AND ${notMovedSql(rp, 'l.')})
                + ${movedCountSql(rp, (a) => `${setterWhere.replace(/\bl\./g, a)} AND ${hadLeadSql(rp, a, '= u.id')} AND ${convertedSql(a)}`)})::int AS converted
         FROM users u
         LEFT JOIN leads l ON l.assigned_user_id = u.id AND ${setterWhere}
        WHERE u.role = 'telecaller'
        GROUP BY u.id
       HAVING bool_or(u.enabled IS NOT FALSE) OR COUNT(l.phone) > 0
        ORDER BY u.name`, args),
    query(
      `SELECT u.id, u.name, COALESCE(u.seniority, 'junior') AS seniority,
              COUNT(l.phone)::int                                      AS consultations,
              COUNT(l.phone) FILTER (WHERE ${convertedSql('l.')})::int AS conversions
         FROM users u
         LEFT JOIN leads l ON l.hc_user_id = u.id AND ${coachWhere}
        WHERE u.role = 'health_coach'
        GROUP BY u.id
       HAVING bool_or(u.enabled IS NOT FALSE) OR COUNT(l.phone) > 0
        ORDER BY u.name`, args),
  ])
  if (self) {
    const mine = new Set(ownerIdsOf(req).map(Number))
    return res.json({ from: from || '', to: to || '', basis, setters: s.rows.filter((r) => mine.has(Number(r.id))), coaches: [] })
  }
  res.json({ from: from || '', to: to || '', basis, setters: s.rows, coaches: c.rows })
}))

adminRouter.get('/hc/board', ah(async (req, res) => {
  if (req.role !== 'admin') return res.status(403).json({ error: 'admins only' })
  const { rows } = await query(
    `WITH agg AS (
       -- Total Leads counts every handover; every OUTCOME bucket additionally
       -- requires an appointment, because that is the coach tabs' base condition
       -- — without it a converted lead with no appt_at would show on the board
       -- but be missing from the Converted tab it links to.
       SELECT u.id, u.name,
              COUNT(l.phone)                                       AS total,
              COUNT(l.phone) FILTER (WHERE ${HC_HAS_APPT})          AS appointments,
              COUNT(l.phone) FILTER (WHERE ${HC_HAS_APPT} AND ${HC_SHOWUP})            AS showup,
              COUNT(l.phone) FILTER (WHERE ${HC_HAS_APPT} AND ${HC_TABS.follow_up})    AS follow_up,
              COUNT(l.phone) FILTER (WHERE ${HC_HAS_APPT} AND ${HC_TABS.partial})      AS partial,
              COUNT(l.phone) FILTER (WHERE ${HC_HAS_APPT} AND ${HC_TABS.completed})    AS converted,
              COUNT(l.phone) FILTER (WHERE ${HC_HAS_APPT} AND ${HC_TABS.not_converted}) AS not_converted
         FROM users u
         -- TEST / test leads never count (same exclusion as every dashboard).
         LEFT JOIN leads l ON l.hc_user_id = u.id
               AND COALESCE(l.batch_code,'') <> 'TEST' AND COALESCE(l.source,'') <> 'test'
        WHERE u.role = 'health_coach' AND u.enabled IS NOT FALSE
        GROUP BY u.id, u.name
     ),
     days AS (
       -- one row per (coach, day they saved a consult), in IST
       SELECT DISTINCT l.hc_user_id AS id,
              ((l.hc_data->>'saved_at')::timestamptz AT TIME ZONE 'Asia/Kolkata')::date AS d
         FROM leads l
        WHERE l.hc_user_id IS NOT NULL AND l.hc_data->>'saved_at' IS NOT NULL
     ),
     runs AS (
       -- classic gaps-and-islands: consecutive days share (d - row_number)
       SELECT id, d, d - (row_number() OVER (PARTITION BY id ORDER BY d))::int AS grp
         FROM days
     ),
     streak AS (
       SELECT id, COUNT(*)::int AS streak
         FROM runs
        GROUP BY id, grp
        -- only the island that reaches today or yesterday is a LIVE streak
        HAVING MAX(d) >= (now() AT TIME ZONE 'Asia/Kolkata')::date - 1
     )
     SELECT a.*, COALESCE(MAX(s.streak), 0) AS streak
       FROM agg a
       LEFT JOIN streak s ON s.id = a.id
      GROUP BY a.id, a.name, a.total, a.appointments, a.showup,
               a.follow_up, a.partial, a.converted, a.not_converted
      ORDER BY a.id`,
  )
  res.json({ coaches: rows })
}))

// Coach leaderboard — every health coach ranked by CONVERSIONS in a date window
// (the coach dashboard passes the current attendance month). Visible to the coach
// console too (not just admin), so it's in STAFF_ALLOW. Conversion date = the day
// the consult was filed (hc_data.saved_at, IST) — the same basis as the dashboard
// tube, so a coach's own number here matches their tube.
adminRouter.get('/hc/leaderboard', ah(async (req, res) => {
  if (req.role !== 'admin' && !req.userId) return res.status(403).json({ error: 'forbidden' })
  const from = String(req.query.from || '1970-01-01')
  const to = String(req.query.to || '2999-12-31')
  const { rows } = await query(
    `SELECT u.id, u.name, u.photo,
            COUNT(l.phone) FILTER (
              WHERE ${convertedSql('l.')}
                AND COALESCE(l.batch_code,'') <> 'TEST' AND COALESCE(l.source,'') <> 'test'
                AND (${PD_DATE_SQL('l.')}) BETWEEN $1::date AND $2::date
            )::int AS conversions
       FROM users u
       LEFT JOIN leads l ON l.hc_user_id = u.id
      WHERE u.role = 'health_coach' AND u.enabled IS NOT FALSE
      GROUP BY u.id, u.name, u.photo
      ORDER BY conversions DESC, u.name ASC`,
    [from, to],
  )
  res.json({ coaches: rows })
}))

// Setter leaderboard — every setter ranked by APPOINTMENTS FIXED in a window (the
// setter dashboard passes the current calendar month). Unified rule: a completed
// booking call, on its booking day — the same count as the Sales Board and the
// setter's own monthly bar. Visible to the setter console (allowlisted).
adminRouter.get('/setters/leaderboard', ah(async (req, res) => {
  if (req.role !== 'admin' && !req.userId) return res.status(403).json({ error: 'forbidden' })
  const from = String(req.query.from || '1970-01-01')
  const to = String(req.query.to || '2999-12-31') // exclusive upper bound
  const rp = await repeatSql(query)
  const win = (e) => `${e} >= $1::date AND ${e} < $2::date`
  const realLead = (a) => `COALESCE(${a}batch_code,'') <> 'TEST' AND COALESCE(${a}source,'') <> 'test'`
  const { rows } = await query(
    `SELECT u.id, u.name, u.photo,
            -- Unified rule: a completed booking call, on its booking day. A lead a
            -- repeat moved away counts for the setter who booked it (bookScopeSql).
            (COUNT(l.phone) FILTER (
              WHERE COALESCE(l.batch_code,'') <> 'TEST' AND COALESCE(l.source,'') <> 'test'
                AND ${bookedSql('l.', win)} AND ${notMovedSql(rp, 'l.')}
            ) + ${movedBookingsSql(rp, 'u.id', realLead, win)})::int AS appointments,
            -- Conversions of this setter's leads in the window (unified rule:
            -- converted, dated by the coach-form payment date) — for the carousel.
            (COUNT(l.phone) FILTER (
              WHERE COALESCE(l.batch_code,'') <> 'TEST' AND COALESCE(l.source,'') <> 'test'
                AND ${convertedSql('l.')} AND ${notMovedSql(rp, 'l.')}
                AND (${PD_DATE_SQL('l.')}) >= $1::date AND (${PD_DATE_SQL('l.')}) < $2::date
            ) + ${movedCountSql(rp, (a) => `${realLead(a)} AND ${convertedSql(a)} AND ${latestBookerSql(a)} = u.id
                AND (${PD_DATE_SQL(a)}) >= $1::date AND (${PD_DATE_SQL(a)}) < $2::date`)})::int AS conversions
       FROM users u
       LEFT JOIN leads l ON l.assigned_user_id = u.id
      WHERE u.role = 'telecaller' AND u.enabled IS NOT FALSE
      GROUP BY u.id, u.name, u.photo
      ORDER BY appointments DESC, u.name ASC`,
    [from, to],
  )
  res.json({ setters: rows })
}))

// Leaderboard page (admin sidebar → Leaderboard → Setter / Health Coach). One row
// per person for a date window (from/to are INCLUSIVE IST dates), each count dated
// the Sales Board way so the numbers tie out with it:
//   leads        → registration day (setter) / appointment day (coach)
//   appointments → booking day (unified bookedSql rule)
//   consults     → consultation date (consultDaySql)
//   conversions  → coach-form payment date (PD_DATE_SQL)
// The setter call-status buckets (untouched / call back / not picked / not booked)
// are the CURRENT status of the leads registered in the window. Admin + managers.
adminRouter.get('/leaderboard/stats', ah(async (req, res) => {
  if (req.role !== 'admin') return res.status(403).json({ error: 'admins only' })
  const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''))
  const from = isDate(req.query.from) ? String(req.query.from) : '1970-01-01'
  const to = isDate(req.query.to) ? String(req.query.to) : '2999-12-31'
  const kind = req.query.kind === 'coach' ? 'coach' : 'setter'
  const notTest = "COALESCE(l.batch_code,'') <> 'TEST' AND COALESCE(l.source,'') <> 'test'"
  const inWin = (e) => `(${e}) BETWEEN $1::date AND $2::date`
  const regDay = "(l.registered_at AT TIME ZONE 'Asia/Kolkata')::date"
  const cnt = (cond) => `COUNT(l.phone) FILTER (WHERE ${notTest} AND ${cond})::int`
  // Appointments never drop for the setter who booked (bookScopeSql): a lead a
  // repeat moved away leaves its owner's count and is added back to its booker's.
  const rp = await repeatSql(query)
  const nm = notMovedSql(rp, 'l.')
  const realOf = (a) => notTest.replace(/\bl\./g, a)
  const moved = (cond = () => 'TRUE', inRange = null) => movedBookingsSql(rp, 'u.id', (a) => `${realOf(a)} AND ${cond(a)}`, inRange)
  // Any other record of theirs on a moved lead (RECORD_SQL / hadLeadSql).
  const movedRec = (cond) => movedCountSql(rp, (a) => `${realOf(a)} AND ${cond(a)}`)
  const regOf = (a) => inWin(regDay.replace(/\bl\./g, a))
  const sql = kind === 'setter'
    ? `SELECT u.id, u.name, u.photo,
              (${cnt(`${inWin(regDay)} AND ${nm}`)} + ${movedRec((a) => `${regOf(a)} AND ${hadLeadSql(rp, a, '= u.id')}`)}) AS leads,
              ${cnt(`${inWin(regDay)} AND l.last_note_at IS NULL AND NOT ${bookedSql('l.')}`)} AS untouched,
              ${cnt(`${inWin(regDay)} AND l.last_note_outcome = 'follow_up'`)} AS call_back,
              (${cnt(`${inWin(regDay)} AND l.last_note_outcome = 'not_picked' AND ${nm}`)}
                + ${movedRec((a) => `${regOf(a)} AND ${RECORD_SQL.not_picked(a, '= u.id')}`)}) AS not_picked,
              (${cnt(`${inWin(regDay)} AND l.last_note_outcome = 'not_interested' AND ${nm}`)}
                + ${movedRec((a) => `${regOf(a)} AND ${lastOutcomeBySql(a, '= u.id')} = 'not_interested' AND NOT ${bookedBySql(a, '= u.id')}`)}) AS not_booked,
              (${cnt(`${inWin(regDay)} AND ${bookedSql('l.')} AND ${nm}`)}
                + ${moved((a) => inWin(regDay.replace(/\bl\./g, a)))}) AS booked,
              (${cnt(`${bookedSql('l.', inWin)} AND ${nm}`)} + ${moved(() => 'TRUE', inWin)}) AS appointments,
              -- A setter's show-ups: only from their bookings, under the booking day
              -- (a moved lead's: the setter of its latest booking).
              (${cnt(`${consultedSql('l.')} AND ${inWin(latestBookDaySql('l.'))} AND ${nm}`)}
                + ${movedRec((a) => `${consultedSql(a)} AND ${inWin(latestBookDaySql(a))} AND ${latestBookerSql(a)} = u.id`)}) AS consults,
              (${cnt(`${convertedSql('l.')} AND ${inWin(PD_DATE_SQL('l.'))} AND ${nm}`)}
                + ${movedRec((a) => `${convertedSql(a)} AND ${inWin(PD_DATE_SQL(a))} AND ${latestBookerSql(a)} = u.id`)}) AS conversions,
              -- Rate numerators: the SAME leads as the rate's base, outcome at any
              -- time, so a rate can never pass 100%.
              (${cnt(`${inWin(regDay)} AND ${convertedSql('l.')} AND ${nm}`)}
                + ${movedRec((a) => `${regOf(a)} AND ${convertedSql(a)} AND ${hadLeadSql(rp, a, '= u.id')}`)}) AS leads_converted,
              (${cnt(`${bookedSql('l.', inWin)} AND ${convertedSql('l.')} AND ${nm}`)}
                + ${moved((a) => convertedSql(a), inWin)}) AS appt_converted
         FROM users u
         LEFT JOIN leads l ON l.assigned_user_id = u.id
        WHERE u.role = 'telecaller' AND u.enabled IS NOT FALSE
        GROUP BY u.id, u.name, u.photo`
    : `SELECT u.id, u.name, u.photo,
              ${cnt(`${HC_HAS_APPT} AND ${inWin(apptDaySql('l.'))}`)} AS appointments,
              ${cnt(`${consultedSql('l.')} AND ${inWin(consultDaySql('l.'))}`)} AS consults,
              ${cnt(`${HC_TABS.follow_up} AND ${inWin(consultDaySql('l.'))}`)} AS follow_ups,
              ${cnt(`${HC_TABS.partial} AND ${inWin(`COALESCE(${PD_DATE_SQL('l.')}, ${consultDaySql('l.')})`)}`)} AS partials,
              ${cnt(`${HC_TABS.not_converted} AND ${inWin(consultDaySql('l.'))}`)} AS not_converted,
              ${cnt(`${convertedSql('l.')} AND ${inWin(PD_DATE_SQL('l.'))}`)} AS conversions,
              -- Rate numerators: the SAME leads as the rate's base (see setter).
              ${cnt(`${HC_HAS_APPT} AND ${inWin(apptDaySql('l.'))} AND ${consultedSql('l.')}`)} AS appt_consulted,
              ${cnt(`${HC_HAS_APPT} AND ${inWin(apptDaySql('l.'))} AND ${convertedSql('l.')}`)} AS appt_converted,
              ${cnt(`${consultedSql('l.')} AND ${inWin(consultDaySql('l.'))} AND ${convertedSql('l.')}`)} AS consult_converted
         FROM users u
         LEFT JOIN leads l ON l.hc_user_id = u.id
        WHERE u.role = 'health_coach' AND u.enabled IS NOT FALSE
        GROUP BY u.id, u.name, u.photo`
  const { rows } = await query(sql, [from, to])
  res.json({ kind, from, to, people: rows })
}))

// Leaderboard → one person's page: the demographics of a slice of their leads in a
// window (from/to inclusive IST dates). Slices, dated like /leaderboard/stats:
//   setter: assigned (registered) · appointments (booking day) · converted (payment date)
//   coach:  assigned (appointment day) · not_converted (consult day) · converted (payment date)
// Demographics are each lead's LATEST call-form answer (same as Customer Metrics),
// normalised with cmNormalize; location is returned raw so the page can roll it up
// into districts with the Sales Board's Location rules.
const LB_DEMO_FIELDS = ['age', 'gender', 'sugar_level', 'profession', 'location']
// The call form saves age as these bands ('above' = 55+); cmNormalize expects an
// older band set and drops them, so the leaderboard maps age itself.
const LB_AGE_ORDER = ['<18', '18-24', '25-34', '35-44', '45-54', '55+']
function lbAge(raw) {
  const s = String(raw || '').trim().toLowerCase()
  if (!s) return null
  if (s === 'above' || s.includes('55') || s.includes('above')) return '55+'
  const hit = LB_AGE_ORDER.find((b) => b === s)
  if (hit) return hit
  const n = Number(s.replace(/[^\d]/g, ''))
  if (!/^\d+$/.test(s)) return null
  return n < 18 ? '<18' : n < 25 ? '18-24' : n < 35 ? '25-34' : n < 45 ? '35-44' : n < 55 ? '45-54' : '55+'
}
adminRouter.get('/leaderboard/person', ah(async (req, res) => {
  if (req.role !== 'admin') return res.status(403).json({ error: 'admins only' })
  const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''))
  const from = isDate(req.query.from) ? String(req.query.from) : '1970-01-01'
  const to = isDate(req.query.to) ? String(req.query.to) : '2999-12-31'
  const kind = req.query.kind === 'coach' ? 'coach' : 'setter'
  const id = Number(req.query.id)
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'bad id' })
  const inWin = (e) => `(${e}) BETWEEN $2::date AND $3::date`
  // A setter's Appointments slice also holds the leads a repeat moved away that
  // they booked (bookScopeSql); their other slices stay their own leads.
  const rp = await repeatSql(query)
  const credit = kind === 'setter'
  // A lead that changed setter stays in each setter's slices by RECORD.
  const own = kind === 'setter'
    ? (credit ? `(l.assigned_user_id = $1 OR (${rp.moved('l.')} AND ${hadLeadSql(rp, 'l.', '= $1')}))` : 'l.assigned_user_id = $1')
    : 'l.hc_user_id = $1'
  const mine = (cond, rec) => (credit ? `((l.assigned_user_id = $1 AND NOT ${rp.moved('l.')} AND ${cond}) OR (${rp.moved('l.')} AND ${rec}))` : cond)
  const SCOPES = kind === 'setter' ? {
    assigned: mine(inWin("(l.registered_at AT TIME ZONE 'Asia/Kolkata')::date"), `${inWin("(l.registered_at AT TIME ZONE 'Asia/Kolkata')::date")} AND ${hadLeadSql(rp, 'l.', '= $1')}`),
    appointments: credit ? `${bookScopeSql(rp, 'l.', '= $1', inWin)} AND ${bookedSql('l.', inWin)}` : bookedSql('l.', inWin),
    converted: mine(`${convertedSql('l.')} AND ${inWin(PD_DATE_SQL('l.'))}`, `${convertedSql('l.')} AND ${inWin(PD_DATE_SQL('l.'))} AND ${latestBookerSql('l.')} = $1`),
  } : {
    assigned: `${HC_HAS_APPT} AND ${inWin(apptDaySql('l.'))}`,
    not_converted: `${HC_TABS.not_converted} AND ${inWin(consultDaySql('l.'))}`,
    converted: `${convertedSql('l.')} AND ${inWin(PD_DATE_SQL('l.'))}`,
  }
  const scope = SCOPES[req.query.scope] ? String(req.query.scope) : 'assigned'
  const { rows: who } = await query(`SELECT id, name, photo, role FROM users WHERE id = $1`, [id])
  if (!who.length) return res.status(404).json({ error: 'not found' })
  const notTest = "COALESCE(l.batch_code,'') <> 'TEST' AND COALESCE(l.source,'') <> 'test'"
  // Slice counts for the tab badges (one pass, every slice).
  const { rows: [counts] } = await query(
    `SELECT ${Object.entries(SCOPES).map(([k, c]) => `COUNT(*) FILTER (WHERE ${c})::int AS ${k}`).join(', ')}
       FROM leads l WHERE ${own} AND ${notTest}`, [id, from, to])
  const latest = (col) => `(SELECT NULLIF(TRIM(cn.${col}::text), '') FROM call_notes cn
      WHERE cn.lead_phone = l.phone AND NULLIF(TRIM(cn.${col}::text), '') IS NOT NULL
      ORDER BY cn.created_at DESC LIMIT 1)`
  const { rows } = await query(
    `SELECT l.funnel, ${LB_DEMO_FIELDS.map((f) => `${latest(CM_COL[f])} AS ${f}`).join(', ')}
       FROM leads l WHERE ${own} AND ${notTest} AND ${SCOPES[scope]}`, [id, from, to])
  const demo = Object.fromEntries([...LB_DEMO_FIELDS, 'funnel'].map((f) => [f, {}]))
  const bump = (f, k) => { demo[f][k] = (demo[f][k] || 0) + 1 }
  for (const r of rows) {
    for (const f of LB_DEMO_FIELDS) {
      const v = f === 'location' ? (r.location ? String(r.location).trim() : null)
        : f === 'age' ? lbAge(r.age) : cmNormalize(f, r[f])
      bump(f, v || 'Unknown')
    }
    bump('funnel', r.funnel || 'Unknown')
  }
  res.json({ kind, scope, from, to, person: who[0], counts, total: rows.length, demo, order: { ...CM_ORDER, age: LB_AGE_ORDER } })
}))

// Team performance for the report Google Sheet (routes/report-sheet.js): each
// setter's leads → consultations and each coach's consultations → conversions,
// as range totals and day by day. Same dating as the Sales Board's default basis:
// leads by registration, consultations by consultation date, conversions by
// payment date, so the totals tie out with its funnel tiles.
export async function teamPerformanceData(from, to) {
  const notTest = "COALESCE(l.batch_code,'') <> 'TEST' AND COALESCE(l.source,'') <> 'test'"
  const rp = await repeatSql(query)
  const { rows: events } = await query(
    `SELECT m, uid, d::text AS day, COUNT(*)::int AS n FROM (
       SELECT 'leads' AS m, l.assigned_user_id AS uid, (l.registered_at AT TIME ZONE 'Asia/Kolkata')::date AS d
         FROM leads l WHERE ${notTest} AND NOT ${rp.moved('l.')}
       UNION ALL
       -- A lead that changed setter: one row for every setter who had it, so
       -- nobody's count drops (the user's rule, 2026-11-19).
       SELECT 'leads', h.uid, (l.registered_at AT TIME ZONE 'Asia/Kolkata')::date
         FROM leads l CROSS JOIN LATERAL (
           SELECT ha.caller_id AS uid FROM lead_assignments ha WHERE ha.lead_phone = l.phone AND ha.caller_id IS NOT NULL
           UNION SELECT rc.caller_id FROM call_notes rc WHERE rc.lead_phone = l.phone AND rc.caller_id IS NOT NULL
           UNION SELECT l.assigned_user_id WHERE l.assigned_user_id IS NOT NULL) h
        WHERE ${notTest} AND ${rp.moved('l.')}
       UNION ALL
       -- A setter's show-ups: only from their bookings, dated by the booking (a
       -- moved lead's: the setter of its latest booking).
       SELECT 'setterConsults', CASE WHEN ${rp.moved('l.')} THEN ${latestBookerSql('l.')} ELSE l.assigned_user_id END, ${latestBookDaySql('l.')}
         FROM leads l WHERE ${notTest} AND ${showedFromBookingSql('l.')}
       UNION ALL
       SELECT 'coachConsults', l.hc_user_id, ${consultDaySql('l.')}
         FROM leads l WHERE ${notTest} AND ${consultedSql('l.')}
       UNION ALL
       SELECT 'coachConversions', l.hc_user_id, ${PD_DATE_SQL('l.')}
         FROM leads l WHERE ${notTest} AND ${convertedSql('l.')}
     ) ev
     WHERE d BETWEEN $1::date AND $2::date
     GROUP BY 1, 2, 3`,
    [from, to],
  )
  const { rows: staff } = await query(
    `SELECT id, name, role, enabled IS NOT FALSE AS enabled FROM users WHERE role IN ('telecaller', 'health_coach')`)
  const { rows: owners } = await query(
    `SELECT id, name FROM users WHERE id = ANY($1::int[])`,
    [[...new Set(events.map((e) => e.uid).filter(Boolean))]])
  const nameOf = new Map([...staff, ...owners].map((u) => [u.id, u.name]))
  const label = (uid) => (uid == null ? 'UNASSIGNED' : String(nameOf.get(uid) || `USER ${uid}`).toUpperCase())
  const rate = (n, d) => (d ? n / d : null)

  // One table: every enabled person of the role (even at zero), plus anyone else
  // the numbers belong to (an ex-employee, unassigned), so the rows add up to the board.
  const build = (role, numM, denM, toRow) => {
    const sum = (uid, m) => events.filter((e) => e.uid === uid && e.m === m).reduce((s, e) => s + e.n, 0)
    const ids = new Set(staff.filter((u) => u.role === role && u.enabled).map((u) => u.id))
    for (const e of events) if (e.m === numM || e.m === denM) ids.add(e.uid)
    const rows = [...ids]
      .map((uid) => ({ uid, name: label(uid) }))
      .sort((a, b) => (a.uid == null) - (b.uid == null) || a.name.localeCompare(b.name))
      .map(({ uid, name }) => toRow(name, sum(uid, denM), sum(uid, numM)))
    const daily = []
    const keys = new Set(events.filter((e) => e.m === numM || e.m === denM).map((e) => `${e.day}|${e.uid}`))
    for (const key of [...keys].sort()) {
      const [day, raw] = key.split('|')
      const uid = raw === 'null' ? null : Number(raw)
      const at = (m) => events.find((e) => e.m === m && e.day === day && e.uid === uid)?.n || 0
      daily.push({ date: day, ...toRow(label(uid), at(denM), at(numM)) })
    }
    return { rows, daily }
  }
  const setters = build('telecaller', 'setterConsults', 'leads',
    (name, totalLeads, consultations) => ({ name, totalLeads, consultations, efficiency: rate(consultations, totalLeads) }))
  const coaches = build('health_coach', 'coachConversions', 'coachConsults',
    (name, consultations, conversions) => ({ name, consultations, conversions, efficiency: rate(conversions, consultations) }))
  return { from, to, setters: setters.rows, coaches: coaches.rows, daily: { setters: setters.daily, coaches: coaches.daily } }
}

// Owning-coach guard for a single appointment. Returns the lead row or null.
async function coachOwns(req, phone) {
  const own = await query(`SELECT hc_user_id, name, hc_data, hc_status FROM leads WHERE phone = $1`, [phone])
  if (!own.rowCount) return { notFound: true }
  if (req.role === 'admin') return { lead: own.rows[0] }
  const me = await query(`SELECT role FROM users WHERE id = $1`, [req.userId])
  if (me.rows[0]?.role !== 'health_coach' || own.rows[0].hc_user_id !== req.userId) return { forbidden: true }
  return { lead: own.rows[0] }
}

// Consult detail — the setter's saved discovery note (read-only for the coach)
// plus any HC form already saved. Powers the "Start 1:1" modal.
adminRouter.get('/hc/appointments/:phone/detail', ah(async (req, res) => {
  const phone = String(req.params.phone).trim()
  const g = await coachOwns(req, phone)
  if (g.notFound) return res.status(404).json({ error: 'not found' })
  if (g.forbidden) return res.status(403).json({ error: 'not allowed' })
  const note = await query(
    `SELECT n.*, u.name AS setter_name FROM call_notes n
       LEFT JOIN users u ON u.id = n.caller_id
      WHERE n.lead_phone = $1 ORDER BY n.created_at DESC LIMIT 1`, [phone])
  res.json({ note: note.rows[0] || null, hc_data: g.lead.hc_data || null, hc_status: g.lead.hc_status || null, name: g.lead.name })
}))

// Coach submits the 1:1 form → stores it in hc_data and marks the consult done.
adminRouter.post('/hc/appointments/:phone/complete', ah(async (req, res) => {
  const phone = String(req.params.phone).trim()
  const g = await coachOwns(req, phone)
  if (g.notFound) return res.status(404).json({ error: 'not found' })
  if (g.forbidden) return res.status(403).json({ error: 'not allowed' })
  const b = req.body || {}
  const s = (v, n = 200) => String(v == null ? '' : v).trim().slice(0, n)

  // An APPROVED sale is locked (2026-11-23). Only HC remarks, the onboarding details,
  // the coach's added-field answers and — on a partial payment — NEW installments
  // (each waits for approval) can still be saved. Everything else stays as approved.
  {
    const { rows: [cur] } = await query(`SELECT hc_status, hc_data FROM leads WHERE phone = $1`, [phone])
    const hd0 = cur?.hc_data || {}
    if (saleLocked(cur?.hc_status, hd0)) {
      const noShowAsk = b.showup === false || b.showup === 'no' || b.showup === 'false'
      if (noShowAsk || String(hd0.status).toLowerCase() === 'refunded') {
        return res.status(409).json({ error: 'This sale is approved and locked — it can’t be changed.' })
      }
      const norm = (v) => String(v == null ? '' : v).trim().toLowerCase()
      const hc = { ...hd0, hc_remarks: s(b.hcRemarks, 2000), saved_at: new Date().toISOString() }
      const coachExtra = cleanFormExtra(b.extra, (await readLeadForms()).coach.fields)
      if (coachExtra) hc.form_extra = { ...(hd0.form_extra && typeof hd0.form_extra === 'object' ? hd0.form_extra : {}), coach: coachExtra }
      const ob = cleanOnboard(b.onboard)
      if (ob) hc.onboard = { ...(hd0.onboard && typeof hd0.onboard === 'object' ? hd0.onboard : {}), ...ob, at: new Date().toISOString(), by: await userNameOf(req, 'Coach') }
      if (norm(hd0.payment_mode) === 'partial payment' && Array.isArray(b.payments)) {
        const before = payEntries(hd0)
        const fixedN = before.filter((p) => !p.pending).length     // approved entries come first
        const incoming = cleanPayList(b.payments)
        for (let i = 0; i < fixedN; i++) {
          if (!incoming[i] || moneyNum(incoming[i].amount) !== moneyNum(before[i].amount) || norm(incoming[i].date) !== norm(before[i].date)) {
            return res.status(409).json({ error: 'An approved payment can’t be changed or removed.' })
          }
        }
        const added = incoming.slice(fixedN)
        const bad = payEntryProblem(added, hd0.consult_date)
        if (bad) return res.status(400).json({ error: bad })
        // The course amount is fixed once set; an older partial without one may set it now.
        const course = moneyNum(hd0.course_amount) || moneyNum(b.courseAmount)
        if (!(course > 0)) return res.status(400).json({ error: 'Enter the course amount.' })
        const total = sumPays(incoming)
        if (total > course) return res.status(400).json({ error: 'The payments add up to more than the course amount.' })
        const okSum = sumPays(before.slice(0, fixedN))
        hc.course_amount = String(course)
        hc.payments = [...before.slice(0, fixedN), ...added.map((p) => ({ ...p, pending: true }))]
        hc.paid_amount = String(okSum)                 // only approved money counts
        if (added.length) hc.inst_pending = 'true'; else delete hc.inst_pending
        if (total < course) {
          if (!b.partialFollowup) return res.status(400).json({ error: 'Pick the partial follow-up date for the balance.' })
          hc.partial_followup = b.partialFollowup
        } else hc.partial_followup = null
        if (okSum >= course) hc.fully_paid = 'true'; else delete hc.fully_paid
      }
      const { rows } = await query(
        `UPDATE leads SET hc_data = $2::jsonb, updated_at = now()
          WHERE phone = $1 AND ${SALE_LOCKED_SQL()}
          RETURNING phone, hc_status`, [phone, JSON.stringify(hc)])
      if (!rows.length) return res.status(409).json({ error: 'This lead changed meanwhile — reopen it and try again.' })
      if (ob?.name) await renameFromOnboard(phone, ob.name)
      return res.json({ ...rows[0], locked: true })
    }
  }

  // No-show: the coach picked "Not showed up". Record the concluded attempt in
  // appt_history, bump appt_round, and BOUNCE the lead back to its setter for a
  // fresh booking — clear the coach handover + appointment + completed state and
  // pin it to the top of the setter's active queue (same as /caller/reopen). The
  // loop repeats each time the coach marks a no-show; it ends only when the
  // setter completes a call WITHOUT booking, which drops the lead into the "not
  // eligible" bucket. No cap.
  const isNoShow = b.showup === false || b.showup === 'no' || b.showup === 'false'
  if (isNoShow) {
    const { rows } = await query(
      `UPDATE leads SET
         appt_history = appt_history || jsonb_build_object(
           'round',      appt_round,
           'appt_at',    appt_at,
           'coach_id',   hc_user_id,
           'coach_name', (SELECT name FROM users WHERE id = leads.hc_user_id),
           'hc_status',  hc_status,
           'showup',     false,
           'outcome',    'no_show',
           'hc_remarks', $2::text,
           'saved_at',   $3::text
         ),
         appt_round        = appt_round + 1,
         appt_at           = NULL,
         hc_user_id        = NULL,
         hc_assigned_at    = NULL,
         hc_status         = '',
         hc_data           = (CASE WHEN hc_data->'form_extra' ? 'setter' THEN jsonb_build_object('form_extra', jsonb_build_object('setter', hc_data->'form_extra'->'setter')) ELSE '{}'::jsonb END),
         last_note_outcome = NULL,
         completed_at      = NULL,
         follow_up_at      = NULL,
         next_batch_parked = false,
         assigned_at       = now(),
         pinned_at         = now(),
         updated_at        = now()
       WHERE phone = $1 AND hc_user_id IS NOT NULL
       RETURNING phone, appt_round`,
      [phone, s(b.hcRemarks, 2000), new Date().toISOString()],
    )
    if (!rows.length) return res.status(404).json({ error: 'appointment not found' })
    res.json({ phone: rows[0].phone, no_show: true, appt_round: rows[0].appt_round })
    // WhatsApp Retargeting: only the coach's own "Not showed up" (not the 24 h auto no-show job).
    waRetargetOnStatus({ phone, status: 'no_show', by: req.userId || 'admin' })
    return undefined
  }

  // Partial payment entries (the user's call, 2026-11-23): the course fee + one entry
  // per payment received. The entries' TOTAL becomes paid_amount and the FIRST entry's
  // date becomes payment_date (= the converted date), so every count, board and sheet
  // that reads those two keeps working unchanged.
  let partPays = null, courseAmt = 0
  if (s(b.status) === 'paid' && s(b.paymentMode) === 'partial payment' && Array.isArray(b.payments) && b.payments.length) {
    partPays = cleanPayList(b.payments)
    courseAmt = moneyNum(b.courseAmount)
    if (!(courseAmt > 0)) return res.status(400).json({ error: 'Enter the course amount.' })
    const bad = payEntryProblem(partPays, b.consultDate)
    if (bad) return res.status(400).json({ error: bad })
    const total = sumPays(partPays)
    if (total > courseAmt) return res.status(400).json({ error: 'The payments add up to more than the course amount.' })
    b.paidAmount = String(total)
    b.paymentDate = partPays[0].date
    if (total >= courseAmt) b.partialFollowup = null   // fully paid — nothing left to follow up
  }

  // A PAID consult must carry its payment details (mode, amount > 0, date) —
  // otherwise the lead counts as converted with no amount/date, which breaks the
  // per-day conversion counts. Mirrors the coach form's client-side gate.
  if (s(b.status) === 'paid') {
    const amt = moneyNum(s(b.paidAmount, 40))
    if (!s(b.paymentMode) || !(amt > 0) || !b.paymentDate) {
      return res.status(400).json({ error: 'A paid consult needs payment mode, paid amount and payment date.' })
    }
    if (amt < MIN_PAYMENT) {
      return res.status(400).json({ error: `A payment under ₹${MIN_PAYMENT} isn’t a real payment — enter the amount actually paid.` })
    }
    // The payment date IS the conversion date — it can't be after today (IST)
    // (the user's rule, 2026-11-17: 30 Nov / 16 Dec slipped in as "payment" dates).
    const payDay = hcPayDay(b.paymentDate)
    const todayIst = new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10)
    if (payDay && payDay > todayIst) {
      return res.status(400).json({ error: 'The payment date can’t be in the future — enter the day the money was actually paid.' })
    }
    // …not before the 1:1 itself (2026-11-23)…
    const consultDay = hcPayDay(b.consultDate)
    if (payDay && consultDay && payDay < consultDay) {
      return res.status(400).json({ error: 'The payment date can’t be before the consultation date.' })
    }
    // …and an EMI names its provider — "no provider" isn't one (2026-11-23).
    if (s(b.paymentMode) === 'emi' && (!s(b.emiMode) || NO_PROVIDER.test(s(b.emiMode)))) {
      return res.status(400).json({ error: 'Pick the EMI provider.' })
    }
    // …and how it was paid — Razorpay / UPI / TagMango / POS / Account transfer, EMI by itself (2026-11-25).
    if (s(b.paymentMode) === 'emi') b.payVia = 'emi'
    if (!partPays && !payVia(b.payVia)) {
      return res.status(400).json({ error: 'Pick Paid via — how the money came in.' })
    }
    // …and the onboarding details, every one (the user's call, 2026-11-23 — they
    // moved here from the admin's Approve card).
    // The form sends only the details it changed (2026-11-23), so check them merged
    // over what is already saved — an admin's later correction isn't overwritten.
    const { rows: [o0] } = await query(`SELECT hc_data->'onboard' AS ob FROM leads WHERE phone = $1`, [phone])
    const obBad = onboardBad(cleanOnboard(b.onboard))
    if (obBad) return res.status(400).json({ error: `Onboarding details — ${obBad}` })
    const ob = { ...(cleanOnboard(o0?.ob) || {}), ...(cleanOnboard(b.onboard) || {}) }
    const gap = Object.keys(ONBOARD_KEYS).find((k) => !ONBOARD_OPTIONAL.has(k) && !ob[k])
    if (gap) return res.status(400).json({ error: 'A paid consult needs every onboarding detail (Alternate No. to Conversion Mode).' })
    // …and the coach's HC remarks (2026-11-27: every field of a paid consult is required).
    if (!s(b.hcRemarks)) return res.status(400).json({ error: 'Write the HC remarks for a paid consult.' })
  }

  // Showed up: store the 1:1 outcome and mark the consult done (unchanged).
  const level = s(b.level).toLowerCase()
  const hc = {
    showup: true,
    // L1 / L2 / L1 & L2 — picked right after "Showed up" in the coach form; each its own group (2026-11-19).
    level: ['level 1', 'level 2', 'level 1 & 2'].includes(level) ? level : '',
    // When the 1:1 actually happened (coach-picked, same 'D Mon YYYY, hh:mm AM'
    // format as payment_date) — compared with the appointment-fixed date.
    consult_date: b.consultDate || null,
    hc_remarks: s(b.hcRemarks, 2000),
    status: s(b.status),           // follow up | paid
    followup_date: b.followupDate || null,
    payment_mode: s(b.paymentMode), // full payment | partial payment | emi
    paid_amount: s(b.paidAmount, 40),
    // Only an EMI keeps a provider, and only a partial payment a partial follow-up —
    // switching mode in the form used to leave the old ones behind (2026-11-23).
    emi_mode: s(b.paymentMode) === 'emi' ? s(b.emiMode) : '',  // zavien | zodo | bajaj | razorpay | fibe
    // Payment date IS the conversion date — drives every conversion-count filter
    // (see convAtExpr). No separate Converted date field.
    payment_date: b.paymentDate || null,
    // how the money came in (2026-11-25); a partial payment → its first entry's.
    pay_via: partPays ? (partPays[0]?.via || '') : payVia(b.payVia),
    partial_followup: s(b.paymentMode) === 'partial payment' ? (b.partialFollowup || null) : null,
    // access_date kept for backward compatibility with older records / L2 Join.
    access_date: b.accessDate || null,
    saved_at: new Date().toISOString(),
  }
  if (partPays) {
    hc.course_amount = String(courseAmt); hc.payments = partPays
    if (sumPays(partPays) >= courseAmt) hc.fully_paid = 'true'   // the whole fee is in
  }
  // A coach's "paid" is a conversion only once an admin approves it (the user's
  // rule, 2026-11-17: Sales → Requests → Converted Leads). Until then it is kept
  // as conv_pending and every converted count skips it. A lead already approved
  // (or converted before this rule) stays approved when the form is saved again;
  // an admin's own save is approved straight away.
  // An approved lead whose PAYMENT details a coach then changes (date, amount,
  // mode, EMI provider) goes back to Waiting for approval (2026-11-17), so a
  // wrong edit can't slip into the counts after the admin has approved it.
  const { rows: [prev] } = await query(`SELECT hc_data FROM leads WHERE phone = $1`, [phone])
  const ph = prev?.hc_data || {}
  if (Array.isArray(ph.fix_log)) hc.fix_log = ph.fix_log      // keep the admin data-fix notes
  // Onboarding details: a paid save brings its own (merged over what an admin added
  // before); any other save keeps the ones already there.
  {
    const prevOb = ph.onboard && typeof ph.onboard === 'object' ? ph.onboard : null
    const newOb = hc.status === 'paid' ? cleanOnboard(b.onboard) : null
    if (newOb) {
      let by = 'Coach'
      if (req.userId) { const { rows: [u] } = await query(`SELECT name FROM users WHERE id = $1`, [req.userId]); by = u?.name || by }
      hc.onboard = { ...(prevOb || {}), ...newOb, at: new Date().toISOString(), by }
    } else if (prevOb) hc.onboard = prevOb
  }
  // Settings → Forms: the setter's extra answers stay; the coach's are this save's.
  {
    const coachExtra = cleanFormExtra(b.extra, (await readLeadForms()).coach.fields)
    const fe = { ...(ph.form_extra && typeof ph.form_extra === 'object' ? ph.form_extra : {}) }
    if (coachExtra) fe.coach = coachExtra
    if (Object.keys(fe).length) hc.form_extra = fe
  }
  if (hc.status === 'paid') {
    const wasApproved = String(ph.status || '').toLowerCase() === 'paid' && String(ph.conv_pending) !== 'true'
    const norm = (v) => String(v == null ? '' : v).trim().toLowerCase()
    let payChanged = ['payment_date', 'paid_amount', 'payment_mode', 'emi_mode'].some((k) => norm(ph[k]) !== norm(hc[k]))
    // Partial: a NEW payment added after the earlier ones doesn't need approving again;
    // changing or removing an earlier one (or the mode / provider) still does.
    if (partPays && norm(ph.payment_mode) === 'partial payment') {
      const before = Array.isArray(ph.payments) && ph.payments.length ? ph.payments
        : (ph.paid_amount ? [{ amount: ph.paid_amount, date: ph.payment_date }] : [])
      const kept = before.every((p, i) => partPays[i] && Number(p.amount) === Number(partPays[i].amount) && norm(p.date) === norm(partPays[i].date))
      payChanged = !kept || ['payment_mode', 'emi_mode'].some((k) => norm(ph[k]) !== norm(hc[k]))
    }
    // A manager's own save waits for approval like a coach's (2026-11-23) — every sale
    // gets a second look on Converted Leads before it is counted and locked.
    if (wasApproved && !payChanged) {
      if (ph.conv_approved_at) { hc.conv_approved_at = ph.conv_approved_at; hc.conv_approved_by = ph.conv_approved_by }
    } else {
      hc.conv_pending = 'true'
      if (wasApproved) hc.conv_reapproval = 'true'   // shows "changed after approval" on Converted Leads
    }
  }
  const { rows } = await query(
    `UPDATE leads SET hc_data = $2::jsonb, hc_status = 'done', updated_at = now()
      WHERE phone = $1 AND hc_user_id IS NOT NULL
      RETURNING phone, hc_status`,
    [phone, JSON.stringify(hc)],
  )
  // a paid save's onboarding Name renames the lead (2026-12-02)
  if (rows.length && hc.status === 'paid') { const nm = cleanOnboard(b.onboard)?.name; if (nm) await renameFromOnboard(phone, nm) }
  if (!rows.length) return res.status(404).json({ error: 'appointment not found' })
  res.json(rows[0])
  // WhatsApp Retargeting: the coach's 1:1 outcome starts its board (fire-and-forget, after the reply).
  const waStatus = coachWaStatus(ph, hc)
  if (waStatus) waRetargetOnStatus({ phone, status: waStatus, by: req.userId || 'admin' })
}))

/**
 * Which WhatsApp Retargeting start status a coach's "Showed up" save fires — or null for none.
 * @param {object} prev  the lead's hc_data BEFORE this save ({} for a first save)
 * @param {object} next  the hc_data being saved: next.status is 'follow up' | 'paid' | 'not paid' | ''
 * @returns {'hc_followup'|'hc_paid'|'hc_not_paid'|null}
 */
function coachWaStatus(prev, next) {
  const norm = (v) => String(v || '').trim().toLowerCase().replace(/[\s_-]+/g, ' ')
  const MAP = { 'follow up': 'hc_followup', followup: 'hc_followup', paid: 'hc_paid', 'not paid': 'hc_not_paid' }
  const now = MAP[norm(next?.status)] || null
  // A re-save with the same outcome (fixing remarks, a payment date …) sends nothing again —
  // only a NEW outcome does (first save, or follow up → paid / not paid).
  return now && MAP[norm(prev?.status)] !== now ? now : null
}

// ---- Payment lock (the user's rules, 2026-11-23) --------------------------------
// Once a manager approves a sale it is LOCKED: no one changes its payment (status,
// mode, EMI provider, amounts, dates), reverts it or marks a no-show. A partial
// payment may still ADD its next installment — that one entry waits for approval
// (hc_data.inst_pending) while the lead stays converted. A refund is a request
// (hc_data.refund_pending) until a manager approves it.
// "Approved" = what every count already treats as converted: consult done, Paid
// (or later Refunded) and not waiting for approval.
const SALE_LOCKED_SQL = (p = '') => `(${p}hc_status = 'done' AND lower(COALESCE(${p}hc_data->>'status','')) IN ('paid','refunded') AND COALESCE(${p}hc_data->>'conv_pending','') <> 'true')`
function saleLocked(hcStatus, hd) {
  const st = String(hd?.status || '').toLowerCase()
  return hcStatus === 'done' && (st === 'paid' || st === 'refunded') && String(hd?.conv_pending) !== 'true'
}
// An EMI provider that names no provider (N/A was removed from the form 2026-11-23).
const NO_PROVIDER = /^\s*(n\s*\/?\s*a|none|nil|no\s*provider|not\s*applicable|-+)\s*$/i
const moneyNum = (x) => { const m = String(x ?? '').replace(/,/g, '').match(/\d+(?:\.\d+)?/); return m ? Number(m[0]) : 0 }
const sumPays = (list) => Math.round((list || []).reduce((t, p) => t + moneyNum(p?.amount), 0) * 100) / 100
// A partial lead's payment entries; an older one with a single amount + date → entry 1.
function payEntries(hd) {
  if (Array.isArray(hd?.payments) && hd.payments.length) return hd.payments
  if (String(hd?.payment_mode || '').toLowerCase() === 'partial payment' && (hd?.paid_amount || hd?.payment_date)) {
    return [{ amount: String(moneyNum(hd.paid_amount)), date: hd.payment_date || '' }]
  }
  return []
}
// How the money came in (the user's call, 2026-11-25) — Paid via in the coach form.
// + the onboarding team's sources (2026-11-25); 'emi' = an EMI sale, set by itself.
const PAY_VIA = new Set(['razorpay', 'upi', 'tagmango', 'pos', 'account transfer', 'emi'])
const payVia = (v) => { const t = String(v ?? '').trim().toLowerCase(); return PAY_VIA.has(t) ? t : '' }
const cleanPayList = (list) => (Array.isArray(list) ? list : []).slice(0, 24)
  .map((p) => ({ amount: String(moneyNum(p?.amount)), date: String(p?.date || '').trim().slice(0, 40), via: payVia(p?.via) }))
// Smallest real payment (2026-11-23: 11 EMI sales were saved as ₹1 placeholders).
const MIN_PAYMENT = 100
const istToday = () => new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10)
// The first problem with new payment entries, or ''.
function payEntryProblem(list, consultDate) {
  const cDay = hcPayDay(consultDate)
  for (const p of list) {
    if (!(moneyNum(p.amount) > 0) || !p.date) return 'Fill the amount and date of every payment.'
    if (!p.via) return 'Pick Paid via for every payment.'
    if (moneyNum(p.amount) < MIN_PAYMENT) return `A payment under ₹${MIN_PAYMENT} isn’t a real payment — enter the amount actually paid.`
    const d = hcPayDay(p.date)
    if (d && d > istToday()) return 'A payment date can’t be in the future — enter the day the money was actually paid.'
    if (d && cDay && d < cDay) return 'A payment date can’t be before the consultation date.'
  }
  return ''
}
async function userNameOf(req, fallback) {
  if (!req.userId) return fallback
  const { rows: [u] } = await query(`SELECT name FROM users WHERE id = $1`, [req.userId])
  return u?.name || fallback
}

let _hasPaySupport = null
async function hasPaySupport() {
  if (_hasPaySupport === null) {
    const { rows: [x] } = await query(`SELECT to_regclass('public.pay_support_requests') IS NOT NULL AS ok`)
    _hasPaySupport = Boolean(x?.ok)
  }
  return _hasPaySupport
}

// ---- Converted Leads approval (Sales → Requests → Converted Leads, 2026-11-17) ----
// Every lead a coach marked paid lands here; it counts as converted only once an
// admin approves it. ?filter=pending (default) | approved | all.
adminRouter.get('/conversions', ah(async (req, res) => {
  if (req.role !== 'admin') return res.status(403).json({ error: 'admins only' })
  const f = String(req.query.filter || 'pending')
  const base = `l.hc_status = 'done' AND lower(COALESCE(l.hc_data->>'status','')) = 'paid'
    AND COALESCE(l.batch_code,'') <> 'TEST'`
  const convPend = `COALESCE(l.hc_data->>'conv_pending','') = 'true'`
  // waiting = a new sale, a new partial installment, or a refund request (2026-11-23)
  const pend = `(${convPend} OR COALESCE(l.hc_data->>'inst_pending','') = 'true' OR l.hc_data ? 'refund_pending')`
  const appr = `l.hc_data->>'conv_approved_at' IS NOT NULL AND NOT ${convPend}`
  const where = f === 'approved' ? `${base} AND ${appr}` : f === 'all' ? `${base} AND (${pend} OR ${appr})` : `${base} AND ${pend}`
  // The Payment Helper's latest EMI check for the lead (2026-11-23), when that table exists.
  const emiCheck = (await hasPaySupport())
    ? `(SELECT r.status FROM pay_support_requests r WHERE r.lead_phone = l.phone ORDER BY r.created_at DESC LIMIT 1)`
    : 'NULL::text'
  // SMS Status (the user's call, 2026-12-02): is the lead in the SMS application yet? The
  // sms-sync job copies SMS CRM's students into sms_students (matched by the last 10 digits,
  // phone history included) — same rule as Operations' "in SMS". Read only; skipped when
  // the table doesn't exist yet.
  const { rows: [smsT] } = await query(`SELECT to_regclass('public.sms_students') IS NOT NULL AS ok`)
  const smsCol = smsT?.ok
    ? `(SELECT json_build_object('batch', sm.batch_name, 'frozen', COALESCE(sm.frozen, false), 'refund', sm.refund_reason, 'at', sm.synced_at)
         FROM sms_students sm WHERE sm.phone_tail = ${TAIL_SQL('l.')} LIMIT 1)`
    : 'NULL::json'
  const { rows } = await query(
    // name = the lead's name — the onboarding Name renames the lead itself (2026-12-02).
    `SELECT l.phone, l.name, l.name AS lead_name, l.email, l.registered_at, l.funnel, l.batch_code, l.appt_at, l.hc_data, l.paid, l.payment_status,
            ${emiCheck} AS emi_check, ${smsCol} AS sms,
            su.name AS setter_name, hu.name AS coach_name,
            (SELECT row_to_json(n) FROM (
               SELECT c.sugar_level, c.age, c.gender, c.professional, c.location, c.remarks, c.appt_dt, c.created_at
                 FROM call_notes c WHERE c.lead_phone = l.phone AND c.appt_dt IS NOT NULL AND c.outcome = 'completed'
                ORDER BY c.created_at DESC LIMIT 1) n) AS setter_note
       FROM leads l
       LEFT JOIN users su ON su.id = l.assigned_user_id
       LEFT JOIN users hu ON hu.id = l.hc_user_id
      WHERE ${where}
      ORDER BY COALESCE(l.hc_data->>'saved_at', '') DESC
      LIMIT 3000`)
  const { rows: [cnt] } = await query(
    `SELECT COUNT(*) FILTER (WHERE ${pend})::int AS pending, COUNT(*) FILTER (WHERE ${appr})::int AS approved
       FROM leads l WHERE ${base}`)
  res.json({ rows, counts: cnt })
}))
// Onboarding details asked for at approval (the user's call, 2026-11-22): the
// fields the onboarding sheet needs that setters / coaches never collect. Kept in
// hc_data.onboard (no new column). Only these keys, trimmed and capped.
// (Kit Status removed 2026-11-24 — no longer asked or required; old saved values stay in the row.)
const ONBOARD_KEYS = { name: 120, altPhone: 20, email: 120, age: 3, address: 400, studentType: 20, studentCategory: 20, appAccessNo: 20,
  language: 40, medicalHistory: 800, tag: 40,
  // the onboarding team's format (2026-11-25)
  profession: 120, kitDelivery: 40, sugarLevel: 20, kitStatus: 20, conversionMode: 20 }
// Not required on a paid save (their format marks these optional).
// Every onboarding detail is required on a paid consult (the user's call, 2026-11-27 —
// Sugar Level and Kit Status were optional until then).
// Name (2026-12-02) starts as the lead's name on the form; an older sale saved before it
// existed has none, and the lists fall back to the lead's name — so it isn't forced here.
const ONBOARD_OPTIONAL = new Set(['name'])
// Field rules (the user's call, 2026-12-02) — the same as ConversionOnboardCard.jsx.
// Alternate No. / App Access No. = an Indian mobile, 10 digits starting 6–9 (+91 / 0
// in front dropped and saved as the 10 digits).
const ONBOARD_PHONES = new Set(['altPhone', 'appAccessNo'])
const mobile10 = (v) => {
  const d = String(v ?? '').replace(/\D/g, '')
  return d.length === 12 && d.startsWith('91') ? d.slice(2) : d.length === 11 && d.startsWith('0') ? d.slice(1) : d
}
// Email: ending 2–6 letters; big mail providers spelled exactly; gmail look-alikes
// (gamil.com, g.mail.com, gmail.comi …) refused — same as emailIssue() in the card.
const MAIL_HOSTS = { gmail: ['gmail.com'], yahoo: ['yahoo.com', 'yahoo.co.in', 'yahoo.in'], hotmail: ['hotmail.com'], outlook: ['outlook.com', 'outlook.in'],
  live: ['live.com', 'live.in'], rediffmail: ['rediffmail.com'], icloud: ['icloud.com'], ymail: ['ymail.com'] }
const onboardEmailOk = (v) => {
  const e = String(v ?? '').trim().toLowerCase()
  if (!/^[a-z0-9._%+-]+@[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,6}$/.test(e) || e.includes('..') || /^\.|\.@/.test(e)) return false
  const host = e.split('@')[1]
  const first = host.split('.')[0]
  if (MAIL_HOSTS[first] && !MAIL_HOSTS[first].includes(host)) return false
  return host === 'gmail.com' || !(/^(gamil|gmial|gimal|gmal|gmai|gmil|gnail|gmaill|gmali|gmsil|gmail)$/.test(first) || /gmail/.test(host.replace(/\./g, '')))
}
function cleanOnboard(d) {
  if (!d || typeof d !== 'object') return null
  const out = {}
  for (const [k, max] of Object.entries(ONBOARD_KEYS)) {
    if (d[k] == null) continue
    let v = String(d[k]).trim()
    if (ONBOARD_PHONES.has(k) && /^[6-9]\d{9}$/.test(mobile10(v))) v = mobile10(v)
    out[k] = v.slice(0, max)
  }
  return Object.keys(out).length ? out : null
}
// The first bad value among the details SENT (an empty one is "not given" here — the
// paid save checks the required ones itself); null = fine. Older saved values aren't
// re-checked, so a save that doesn't touch them still goes through.
function onboardBad(d) {
  if (!d) return null
  for (const [k, v] of Object.entries(d)) {
    if (!v) continue
    if (ONBOARD_PHONES.has(k) && !/^[6-9]\d{9}$/.test(v)) return `${k === 'altPhone' ? 'Alternate No.' : 'App Access No.'}: enter a 10-digit mobile number.`
    if (k === 'email' && !onboardEmailOk(v)) return 'Email ID: enter a valid email, like name@gmail.com.'
    if (k === 'age' && !(/^\d{1,3}$/.test(v) && Number(v) >= 1 && Number(v) <= 119)) return 'Age: enter an age in years (1–119).'
  }
  return null
}
async function saveOnboard(phone, details, by) {
  const ob = cleanOnboard(details)
  if (!ob) return 0
  // Students Type IS the level (2026-11-24 — it replaced the coach form's Level
  // buttons), so a change here moves hc_data.level with it.
  const level = { L1: 'level 1', L2: 'level 2', 'L1&L2': 'level 1 & 2' }[ob.studentType] || null
  const { rowCount } = await query(
    `UPDATE leads SET hc_data = hc_data || jsonb_build_object('onboard',
            COALESCE(hc_data->'onboard', '{}'::jsonb) || $2::jsonb || jsonb_build_object('at', now()::text, 'by', $3::text))
            || CASE WHEN $4::text IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('level', $4::text) END,
            updated_at = now()
      WHERE phone = $1 AND hc_status = 'done' AND lower(COALESCE(hc_data->>'status','')) = 'paid'`,
    [phone, JSON.stringify(ob), by, level])
  if (rowCount && ob.name) await renameFromOnboard(phone, ob.name)
  return rowCount
}
// The onboarding Name renames the lead EVERYWHERE (the user's call, 2026-12-02): leads.name
// follows it, so every page, sheet and API shows the coach's corrected name. The name it
// had before is kept once in hc_data.onboard.name_before. Only a save that SENT a Name
// calls this (the coach form sends just the fields it changed), so a later rename in the
// lead editor isn't undone by an unrelated re-save. The registration forms' upserts keep
// a name set this way (see their ON CONFLICT … name).
async function renameFromOnboard(phone, name) {
  const n = String(name || '').trim().slice(0, 120)
  if (!n) return
  await query(
    `UPDATE leads SET name = $2,
            hc_data = CASE WHEN jsonb_typeof(hc_data->'onboard') = 'object' AND NOT (hc_data->'onboard' ? 'name_before')
                           THEN jsonb_set(hc_data, '{onboard,name_before}', to_jsonb(COALESCE(name, '')))
                           ELSE hc_data END,
            updated_at = now()
      WHERE phone = $1 AND name IS DISTINCT FROM $2`, [phone, n])
}
// Approve one or many (select-all). Each approval stamps who and when.
// body.details = { [phone]: { altPhone, email, … } } — the onboarding card's answers.
adminRouter.post('/conversions/approve', ah(async (req, res) => {
  if (req.role !== 'admin') return res.status(403).json({ error: 'admins only' })
  const phones = (Array.isArray(req.body?.phones) ? req.body.phones : []).map((p) => String(p).trim()).filter(Boolean).slice(0, 1000)
  if (!phones.length) return res.status(400).json({ error: 'nothing picked' })
  const by = await userNameOf(req, 'Manager')
  // Each waiting lead may carry a new sale, a new partial installment or a refund
  // request (2026-11-23) — approving settles whichever it has.
  const { rows: list } = await query(
    `SELECT phone, hc_data FROM leads
      WHERE phone = ANY($1::text[])
        AND (COALESCE(hc_data->>'conv_pending','') = 'true' OR COALESCE(hc_data->>'inst_pending','') = 'true' OR hc_data ? 'refund_pending')`, [phones])
  const details = req.body?.details && typeof req.body.details === 'object' ? req.body.details : {}
  for (const ph of Object.keys(details)) {
    const bad = onboardBad(cleanOnboard(details[ph]))
    if (bad) return res.status(400).json({ error: bad })
  }
  let approved = 0
  const blocked = []
  const denied = new Set()
  if (await hasPaySupport()) {
    const { rows: d } = await query(
      `SELECT DISTINCT ON (lead_phone) lead_phone, status FROM pay_support_requests
        WHERE lead_phone = ANY($1::text[]) ORDER BY lead_phone, created_at DESC`, [phones])
    for (const x of d) if (x.status === 'denied') denied.add(x.lead_phone)
  }
  for (const r of list) {
    // A new EMI sale whose EMI the Payment Helper DENIED isn't approved (2026-11-23).
    if (String(r.hc_data?.conv_pending) === 'true' && String(r.hc_data?.payment_mode || '').toLowerCase() === 'emi' && denied.has(r.phone)) {
      blocked.push(r.phone); continue
    }
    const hd = { ...(r.hc_data || {}) }
    const at = new Date().toISOString()
    let unconvert = false
    if (String(hd.conv_pending) === 'true') {
      delete hd.conv_pending; delete hd.conv_reapproval
      hd.conv_approved_at = at; hd.conv_approved_by = by
    }
    if (String(hd.inst_pending) === 'true') {
      const pays = payEntries(hd)
      const newOnes = pays.filter((p) => p.pending)
      hd.payments = pays.map(({ pending, ...p }) => p)
      const total = sumPays(hd.payments)
      hd.paid_amount = String(total)
      const course = moneyNum(hd.course_amount)
      if (course > 0 && total >= course) { hd.fully_paid = 'true'; hd.partial_followup = null }
      hd.inst_log = [...(Array.isArray(hd.inst_log) ? hd.inst_log : []), { at, by, amount: sumPays(newOnes), entries: newOnes.length, ok: true }]
      delete hd.inst_pending
    }
    if (hd.refund_pending && typeof hd.refund_pending === 'object') {
      hd.status = 'refunded'
      hd.refund = { ...hd.refund_pending, approved_at: at, approved_by: by }
      delete hd.refund_pending
      unconvert = true
    }
    const { rowCount } = await query(
      `UPDATE leads SET hc_data = $2::jsonb, converted = CASE WHEN $3::boolean THEN false ELSE converted END, updated_at = now()
        WHERE phone = $1`, [r.phone, JSON.stringify(hd), unconvert])
    approved += rowCount
    if (details[r.phone]) await saveOnboard(r.phone, details[r.phone], by)
  }
  // The Sales Board / Marketing snapshots now hold old conversion numbers — drop them (2026-11-30).
  if (approved) await dropViewSnapshots()
  res.json({ ok: true, approved, blocked })
}))
// Add / correct the onboarding details of a converted lead later (approved ones too).
adminRouter.post('/conversions/details', ah(async (req, res) => {
  if (req.role !== 'admin') return res.status(403).json({ error: 'admins only' })
  const phone = String(req.body?.phone || '').trim()
  if (!phone) return res.status(400).json({ error: 'no lead' })
  let by = 'Admin'
  const bad = onboardBad(cleanOnboard(req.body?.details))
  if (bad) return res.status(400).json({ error: bad })
  if (req.userId) { const { rows: [u] } = await query(`SELECT name FROM users WHERE id = $1`, [req.userId]); by = u?.name || 'Manager' }
  const n = await saveOnboard(phone, req.body?.details, by)
  if (!n) return res.status(404).json({ error: 'not a converted lead, or nothing to save' })
  res.json({ ok: true })
}))
// Reject one or many waiting conversions (2026-11-17): nothing was really
// collected (e.g. EMI rejected) — the lead goes back to the coach as Follow up,
// never counted as converted. The reason is kept on the lead.
adminRouter.post('/conversions/reject', ah(async (req, res) => {
  if (req.role !== 'admin') return res.status(403).json({ error: 'admins only' })
  const phones = (Array.isArray(req.body?.phones) ? req.body.phones : []).map((p) => String(p).trim()).filter(Boolean).slice(0, 1000)
  const reason = String(req.body?.reason || '').trim().slice(0, 300)
  if (!phones.length) return res.status(400).json({ error: 'nothing picked' })
  const by = await userNameOf(req, 'Manager')
  const { rows } = await query(
    `UPDATE leads SET hc_data = (hc_data - 'conv_pending' - 'conv_reapproval')
            || jsonb_build_object('status', 'follow up', 'conv_rejected_at', now()::text, 'conv_rejected_by', $2::text, 'conv_reject_reason', $3::text),
            updated_at = now()
      WHERE phone = ANY($1::text[]) AND COALESCE(hc_data->>'conv_pending','') = 'true'
      RETURNING phone`, [phones, by, reason])
  // An approved sale stays converted: rejecting its new installment drops that
  // entry, rejecting a refund request drops the request (2026-11-23).
  const { rows: more } = await query(
    `SELECT phone, hc_data FROM leads
      WHERE phone = ANY($1::text[]) AND (COALESCE(hc_data->>'inst_pending','') = 'true' OR hc_data ? 'refund_pending')`, [phones])
  let n = rows.length
  for (const r of more) {
    const hd = { ...(r.hc_data || {}) }
    const at = new Date().toISOString()
    if (String(hd.inst_pending) === 'true') {
      const pays = payEntries(hd)
      const dropped = pays.filter((p) => p.pending)
      hd.payments = pays.filter((p) => !p.pending)
      hd.inst_log = [...(Array.isArray(hd.inst_log) ? hd.inst_log : []), { at, by, amount: sumPays(dropped), entries: dropped.length, ok: false, reason }]
      delete hd.inst_pending
    }
    if (hd.refund_pending) {
      hd.refund_rejected = { ...hd.refund_pending, rejected_at: at, rejected_by: by, reason }
      delete hd.refund_pending
    }
    await query(`UPDATE leads SET hc_data = $2::jsonb, updated_at = now() WHERE phone = $1`, [r.phone, JSON.stringify(hd)])
    n += 1
  }
  res.json({ ok: true, rejected: n })
}))

// Coach marks a 1:1 as done → moves it from Appointments to Completed. Scoped:
// admin, or the coach who owns the handover. Exact phone (test leads carry a
// letter suffix, so no digit-stripping here).
adminRouter.post('/hc/appointments/:phone/status', ah(async (req, res) => {
  const phone = String(req.params.phone).trim()
  // undefined → the button's default ('done'); an explicit '' clears it back to
  // upcoming. Don't use `|| 'done'` — that would swallow the empty-string clear.
  const raw = req.body?.status
  const status = raw === undefined ? 'done' : String(raw)
  if (!['started', 'done', ''].includes(status)) return res.status(400).json({ error: 'bad status' })
  const conds = ['phone = $1', 'hc_user_id IS NOT NULL']
  const params = [phone, status || null]
  if (req.role !== 'admin') {
    const me = await query(`SELECT role FROM users WHERE id = $1`, [req.userId])
    if (me.rows[0]?.role !== 'health_coach') return res.status(403).json({ error: 'not allowed' })
    params.push(req.userId)
    conds.push(`hc_user_id = $${params.length}`) // a coach can only touch their own
  }
  conds.push(`NOT ${SALE_LOCKED_SQL()}`)   // an approved sale is locked (2026-11-23)
  const { rows } = await query(
    `UPDATE leads SET hc_status = $2, updated_at = now()
      WHERE ${conds.join(' AND ')}
      RETURNING phone, hc_status`,
    params,
  )
  if (!rows.length) return res.status(404).json({ error: 'appointment not found' })
  res.json(rows[0])
}))

// ---- Telegram alert recipients (Appoint Fix → Settings) ----
// Recipient config is stored now; the bot token + per-role send logic land later.
// A recipient = { telegramId, role: manager|setter|healthcoach, label }.
const TG_ROLES = ['manager', 'setter', 'healthcoach']
function sanitizeRecipients(input) {
  return (Array.isArray(input) ? input : [])
    .map((r) => ({
      telegramId: String(r?.telegramId || '').replace(/[^\d]/g, '').slice(0, 20),
      role: TG_ROLES.includes(r?.role) ? r.role : 'manager',
      label: String(r?.label || '').trim().slice(0, 60),
    }))
    .filter((r) => r.telegramId)
    .slice(0, 50)
}

adminRouter.get('/telegram/recipients', ah(async (req, res) => {
  if (req.role !== 'admin') return res.status(403).json({ error: 'admins only' })
  let list = []
  try { list = JSON.parse((await getSettingRaw('telegram_recipients')) || '[]') } catch { list = [] }
  res.json({ recipients: Array.isArray(list) ? list : [] })
}))

adminRouter.post('/telegram/recipients', ah(async (req, res) => {
  if (req.role !== 'admin') return res.status(403).json({ error: 'admins only' })
  const recipients = sanitizeRecipients(req.body?.recipients)
  await setSettingRaw('telegram_recipients', JSON.stringify(recipients))
  res.json({ ok: true, recipients })
}))

// Send a test message. Uses TELEGRAM_BOT_TOKEN (set later) — until then this
// returns a clear "not configured" so the Test button is honest.
adminRouter.post('/telegram/test', ah(async (req, res) => {
  if (req.role !== 'admin') return res.status(403).json({ error: 'admins only' })
  const chatId = String(req.body?.telegramId || '').replace(/[^\d]/g, '')
  if (!chatId) return res.status(400).json({ error: 'telegram user id required' })
  const token = process.env.TELEGRAM_BOT_TOKEN || ''
  if (!token) return res.status(400).json({ error: 'Telegram bot token not configured yet' })
  try {
    const r = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text: '✅ Test message from My Health School admin.' }),
    })
    const j = await r.json().catch(() => ({}))
    if (!j.ok) return res.status(502).json({ error: j.description || 'Telegram rejected the message' })
    res.json({ ok: true })
  } catch (e) {
    res.status(502).json({ error: e.message || 'could not reach Telegram' })
  }
}))

// ---- Tactical meetings (Management → Tactical Meeting) ----------------------
// A named meeting with the date window its numbers are calculated over
// (calc_from → calc_to) and the day it's held. Shared across admins, so it lives
// in its own table, created on first use like lead_arrivals.
let _tacticalReady = null
function ensureTacticalMeetings() {
  if (!_tacticalReady) {
    _tacticalReady = query(`CREATE TABLE IF NOT EXISTS tactical_meetings (
        id BIGSERIAL PRIMARY KEY,
        name TEXT NOT NULL,
        calc_from DATE NOT NULL,
        calc_to DATE NOT NULL,
        meeting_date DATE NOT NULL,
        created_by INT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now() )`)
      .catch((e) => { _tacticalReady = null; throw e })
  }
  return _tacticalReady
}
const tacticalRow = (r) => ({
  id: Number(r.id), name: r.name, calcFrom: isoDate(r.calc_from), calcTo: isoDate(r.calc_to),
  meetingDate: isoDate(r.meeting_date), createdAt: r.created_at,
})
// Read: everyone signed in (setters/coaches see it view-only). Create: admins only.
adminRouter.get('/tactical-meetings', ah(async (req, res) => {
  await ensureTacticalMeetings()
  const { rows } = await query(
    `SELECT id, name, calc_from, calc_to, meeting_date, created_at FROM tactical_meetings
      ORDER BY meeting_date DESC, id DESC`)
  res.json({ meetings: rows.map(tacticalRow) })
}))
adminRouter.post('/tactical-meetings', ah(async (req, res) => {
  if (req.role !== 'admin') return res.status(403).json({ error: 'admins only' })
  const name = String(req.body?.name || '').trim().slice(0, 120)
  const calcFrom = _ymd(req.body?.calcFrom); const calcTo = _ymd(req.body?.calcTo)
  const meetingDate = _ymd(req.body?.meetingDate)
  if (!name || !calcFrom || !calcTo || !meetingDate) return res.status(400).json({ error: 'all fields are required' })
  if (calcFrom > calcTo) return res.status(400).json({ error: 'from date must be on or before to date' })
  await ensureTacticalMeetings()
  const { rows: [r] } = await query(
    `INSERT INTO tactical_meetings (name, calc_from, calc_to, meeting_date, created_by)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING id, name, calc_from, calc_to, meeting_date, created_at`,
    [name, calcFrom, calcTo, meetingDate, req.userId || null])
  res.json({ meeting: tacticalRow(r) })
}))

// Edit a meeting (admins only) — same fields and checks as create.
adminRouter.put('/tactical-meetings/:id', ah(async (req, res) => {
  if (req.role !== 'admin') return res.status(403).json({ error: 'admins only' })
  const id = Number(req.params.id)
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'bad id' })
  const name = String(req.body?.name || '').trim().slice(0, 120)
  const calcFrom = _ymd(req.body?.calcFrom); const calcTo = _ymd(req.body?.calcTo)
  const meetingDate = _ymd(req.body?.meetingDate)
  if (!name || !calcFrom || !calcTo || !meetingDate) return res.status(400).json({ error: 'all fields are required' })
  if (calcFrom > calcTo) return res.status(400).json({ error: 'from date must be on or before to date' })
  await ensureTacticalMeetings()
  const { rows: [r] } = await query(
    `UPDATE tactical_meetings SET name = $2, calc_from = $3, calc_to = $4, meeting_date = $5
      WHERE id = $1
      RETURNING id, name, calc_from, calc_to, meeting_date, created_at`,
    [id, name, calcFrom, calcTo, meetingDate])
  if (!r) return res.status(404).json({ error: 'meeting not found' })
  res.json({ meeting: tacticalRow(r) })
}))

// A setter's / health coach's OWN numbers for one meeting's window — the same
// Sales Board figures as the admin View, but always scoped to the signed-in
// person (their id is forced; nothing from the query string is used), and only
// the totals their console shows are returned.
adminRouter.get('/tactical-meetings/:id/mine', ah(async (req, res) => {
  const id = Number(req.params.id)
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'bad meeting id' })
  if (!req.userId) return res.status(403).json({ error: 'only setters and health coaches have personal numbers' })
  const team = req.orgRole === 'health_coach' ? 'healthcoach'
    : (req.orgRole === 'telecaller' || req.orgRole === 'payment_setter') ? 'setter' : null
  if (!team) return res.status(403).json({ error: 'only setters and health coaches have personal numbers' })
  await ensureTacticalMeetings()
  const { rows: [m] } = await query('SELECT calc_from, calc_to FROM tactical_meetings WHERE id = $1', [id])
  if (!m) return res.status(404).json({ error: 'meeting not found' })
  const d = await salesDashboardData({ query: {
    funnel: 'all', from: isoDate(m.calc_from), to: isoDate(m.calc_to), batch: 'all',
    [team === 'setter' ? 'setter' : 'hc']: String(req.userId),
  } })
  const fn = d.funnel || {}
  res.json({
    team,
    funnel: { totalLeads: fn.totalLeads, dnp: fn.dnp, junk: fn.junk, apptFixed: fn.apptFixed, showedUp: fn.showedUp },
    conversion: d.conversion,
  })
}))

// ---- Goal targets (Management → Goals → Set Targets) -----------------------
// One row per month ('YYYY-MM'): every metric's EPI / LPI / MPI tier, keyed
// `${group}_${metric}_${tier}` exactly as the Set Targets page stores them.
// Shared (was per-browser) so meetings and setter/coach alerts can use them.
let _goalTargetsReady = null
function ensureGoalTargets() {
  if (!_goalTargetsReady) {
    _goalTargetsReady = query(`CREATE TABLE IF NOT EXISTS goal_targets (
        month TEXT PRIMARY KEY,
        data JSONB NOT NULL DEFAULT '{}'::jsonb,
        updated_by INT,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now() )`)
      .catch((e) => { _goalTargetsReady = null; throw e })
  }
  return _goalTargetsReady
}
async function loadGoalTargets() {
  await ensureGoalTargets()
  const { rows } = await query('SELECT month, data FROM goal_targets')
  return Object.fromEntries(rows.map((r) => [r.month, r.data || {}]))
}
adminRouter.get('/goal-targets', ah(async (_req, res) => {
  res.json({ targets: await loadGoalTargets() })
}))
adminRouter.put('/goal-targets/:month', ah(async (req, res) => {
  if (req.role !== 'admin') return res.status(403).json({ error: 'admins only' })
  const month = String(req.params.month)
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return res.status(400).json({ error: 'month must be YYYY-MM' })
  const raw = req.body?.data && typeof req.body.data === 'object' ? req.body.data : {}
  // Only short tier keys with a number-or-blank value are kept — and a senior / junior metric's Key / Critical choice
  // (`${group}_${metric}_tag`), which is 'key', 'critical' or blank.
  const data = {}
  for (const [k, v] of Object.entries(raw)) {
    if (/^[a-z]+_[A-Za-z]+_tag$/.test(k)) {
      const tag = String(v ?? '').trim().toLowerCase()
      if (tag === '' || tag === 'key' || tag === 'critical') data[k] = tag
      continue
    }
    if (!/^[a-z]+_[A-Za-z]+_(epi|lpi|mpi)$/.test(k)) continue
    const t = String(v ?? '').trim()
    if (t === '' || Number.isFinite(Number(t))) data[k] = t
  }
  await ensureGoalTargets()
  await query(`INSERT INTO goal_targets (month, data, updated_by, updated_at) VALUES ($1, $2, $3, now())
    ON CONFLICT (month) DO UPDATE SET data = EXCLUDED.data, updated_by = EXCLUDED.updated_by, updated_at = now()`,
  [month, JSON.stringify(data), req.userId || null])
  _alertCache.clear()
  res.json({ month, data })
}))

// A target for a date window, from the monthly targets: % metrics take the month
// holding most of the window; count metrics are pro-rated by the days covered.
// (Same rule as tgtForWindow in the admin frontend.)
function targetForWindow(byMonth, field, from, to, prorate) {
  const d0 = new Date(`${from}T00:00:00Z`); const d1 = new Date(`${to}T00:00:00Z`)
  if (Number.isNaN(d0.getTime()) || Number.isNaN(d1.getTime()) || d1 < d0) return null
  let sum = 0; let any = false; let best = null; let bestDays = -1
  for (let y = d0.getUTCFullYear(), m = d0.getUTCMonth(); y < d1.getUTCFullYear() || (y === d1.getUTCFullYear() && m <= d1.getUTCMonth()); m === 11 ? (y++, m = 0) : m++) {
    const mStart = Date.UTC(y, m, 1); const mEnd = Date.UTC(y, m + 1, 0)
    const days = Math.round((Math.min(mEnd, d1.getTime()) - Math.max(mStart, d0.getTime())) / 86400000) + 1
    const dim = new Date(mEnd).getUTCDate()
    const raw = byMonth[`${y}-${String(m + 1).padStart(2, '0')}`]?.[field]
    if (raw === undefined || raw === null || String(raw).trim() === '' || !Number.isFinite(Number(raw))) continue
    const v = Number(raw); any = true
    sum += (v * days) / dim
    if (days >= bestDays) { best = v; bestDays = days }
  }
  if (!any) return null
  return prorate ? sum : best
}
// A senior / junior target is read lowest to highest, LPI < MPI < EPI: below the LPI is red, below the MPI is yellow,
// from the MPI up nothing is raised. (targetState below is the original rule that the other cards still use.)
function levelTargetState(actual, lpi, mpi) {
  if (actual == null || !Number.isFinite(actual)) return null
  if (lpi != null && actual < lpi) return { state: 'red', tier: 'LPI', target: lpi }
  if (mpi != null && actual < mpi) return { state: 'yellow', tier: 'MPI', target: mpi }
  return null
}
// Below the LPI tier = 'yellow'; below the EPI tier = 'red'.
// lowerBetter (CPL): "worse" means ABOVE the target instead of below it.
function targetState(actual, epi, lpi, lowerBetter = false) {
  if (actual == null || !Number.isFinite(actual)) return null
  const worse = (a, b) => (lowerBetter ? a > b : a < b)
  if (epi != null && worse(actual, epi)) return { state: 'red', tier: 'EPI', target: epi }
  if (lpi != null && worse(actual, lpi)) return { state: 'yellow', tier: 'LPI', target: lpi }
  return null
}
// A department manager's team-level metrics (Set Targets' cards): Sales gets the
// Setter, Health Coach and Sales metrics; Marketing gets the Marketing ones.
// calc gets { f: salesDashboard funnel, c: conversions, mk: marketing dashboard }.
const DEPT_TARGET_METRICS = {
  sales: [
    { card: 'Setter', group: 'setter', key: 'leadToAppt', label: 'Total Leads → Appointment Fixed', kind: 'pct', calc: ({ f }) => (f.totalLeads ? (f.apptFixed / f.totalLeads) * 100 : null) },
    { card: 'Setter', group: 'setter', key: 'apptToVisit', label: 'Appointment Fixed → Visited', kind: 'pct', calc: ({ f }) => (f.apptFixed ? (f.showedUp / f.apptFixed) * 100 : null) },
    { card: 'Setter', group: 'setter', key: 'visitToConv', label: 'Visited → Converted', kind: 'pct', calc: ({ f, c }) => (f.showedUp ? (c / f.showedUp) * 100 : null) },
    { card: 'Health Coach', group: 'hc', key: 'leadToConv', label: 'Total Leads → Conversion', kind: 'pct', calc: ({ f, c }) => (f.totalLeads ? (c / f.totalLeads) * 100 : null) },
    { card: 'Sales', group: 'sales', key: 'manualPaid', label: 'Manual Paid', kind: 'count', prorate: true, calc: ({ f }) => f.manualPaid || 0 },
    { card: 'Sales', group: 'sales', key: 'consultToSales', label: 'Consultation → Sales', kind: 'pct', calc: ({ f, c }) => (f.consultDone ? (c / f.consultDone) * 100 : null) },
    { card: 'Sales', group: 'sales', key: 'convCount', label: 'Conversion Count', kind: 'count', prorate: true, calc: ({ c }) => c || 0 },
    { card: 'Sales', group: 'sales', key: 'leadsToConv', label: 'Leads → Conversion', kind: 'pct', calc: ({ f, c }) => (f.totalLeads ? (c / f.totalLeads) * 100 : null) },
  ],
  marketing: [
    { card: 'Marketing', group: 'mkt', key: 'spent', label: 'Spent', kind: 'money', prorate: true, calc: ({ mk }) => mk.meta?.spend || 0 },
    { card: 'Marketing', group: 'mkt', key: 'onlinePaid', label: 'Online Paid', kind: 'count', prorate: true, calc: ({ mk }) => mk.onlineOrders || 0 },
    { card: 'Marketing', group: 'mkt', key: 'onlinePaidLeads', label: 'Online Paid Leads', kind: 'count', prorate: true, calc: ({ mk }) => mk.onlineOrders || 0 },
    { card: 'Marketing', group: 'mkt', key: 'manualPaid', label: 'Manual Paid', kind: 'count', prorate: true, calc: ({ mk }) => mk.offlineOrders || 0 },
    { card: 'Marketing', group: 'mkt', key: 'cpl', label: 'CPL', kind: 'money', lowerBetter: true, calc: ({ mk }) => (mk.cpl == null ? null : mk.cpl) },
    { card: 'Marketing', group: 'mkt', key: 'roas', label: 'ROAS', kind: 'x', calc: ({ mk }) => roasStd(mk.meta?.spend, (mk.visits ? Number(mk.visits.tripwireOrders ?? mk.visits.paySuccess) || 0 : mk.onlineOrders || 0) * TRIPWIRE_RUPEES, mk.cards?.revenue) },
  ],
}
// The rate metrics a setter / coach is measured on (Set Targets' Setter + HC cards).
const PERSON_TARGET_METRICS = {
  // The metrics Set Targets lists for a senior / junior setter and health coach. showedUp is the consultation count on
  // this funnel (showedUp = consultDone), so "Appointment → Consultation" is Appointment Fixed → Visited.
  setter: [
    { key: 'apptToVisit', label: 'Appointment → Consultation', calc: (f, c) => (f.apptFixed ? (f.showedUp / f.apptFixed) * 100 : null) },
    { key: 'leadToAppt', label: 'Lead → Appointment', calc: (f, c) => (f.totalLeads ? (f.apptFixed / f.totalLeads) * 100 : null) },
  ],
  hc: [
    { key: 'consultToConv', label: 'Consultation → Conversion', calc: (f, c) => (f.showedUp ? (c / f.showedUp) * 100 : null) },
  ],
}
const _alertCache = new Map() // `${userId}` → { at, alerts }
// A setter's / coach's own below-target metrics for the recent meetings (calc
// window ended in the last 60 days, newest 8) — their "notification" list.
adminRouter.get('/me/target-alerts', ah(async (req, res) => {
  const team = req.orgRole === 'health_coach' ? 'hc'
    : (req.orgRole === 'telecaller' || req.orgRole === 'payment_setter') ? 'setter' : null
  // Managers / assistant managers / team leaders: their department's team numbers.
  let deptDefs = null
  if (!team && MANAGER_ROLES.includes(req.orgRole) && req.userId) {
    const { rows: [u] } = await query('SELECT department FROM users WHERE id = $1', [req.userId])
    deptDefs = DEPT_TARGET_METRICS[String(u?.department || '').trim().toLowerCase()] || null
  }
  if ((!team && !deptDefs) || !req.userId) return res.json({ alerts: [] })
  // A meeting's alerts stop showing once this person has written their
  // explanation for it. Checked on every call (not cached) so the alert clears
  // the moment they save.
  await ensureTacticalExplanations()
  const { rows: expl } = await query(
    `SELECT meeting_id FROM tactical_explanations WHERE user_id = $1 AND btrim(body) <> ''`, [req.userId])
  const explained = new Set(expl.map((r) => Number(r.meeting_id)))
  const send = (alerts) => res.json({ alerts: alerts.filter((a) => !explained.has(a.meetingId)) })
  const hit = _alertCache.get(req.userId)
  if (hit && Date.now() - hit.at < 10 * 60 * 1000) return send(hit.alerts)
  await ensureTacticalMeetings()
  const { rows: meetings } = await query(`SELECT id, name, calc_from, calc_to, meeting_date FROM tactical_meetings
    WHERE calc_to >= (now() AT TIME ZONE 'Asia/Kolkata')::date - 60 ORDER BY meeting_date DESC, id DESC LIMIT 8`)
  const byMonth = await loadGoalTargets()
  const alerts = []
  /* Targets are set per LEVEL (Set Targets has a Senior and a Junior card for setters and for coaches), stored under
     seniorsetter_… / juniorsetter_… / seniorhc_… / juniorhc_…. A metric with no target saved for the month raises
     no alert. */
  let levelGroup = null
  if (team) {
    const { rows: [me] } = await query('SELECT seniority FROM users WHERE id = $1', [req.userId])
    levelGroup = `${me?.seniority === 'senior' ? 'senior' : 'junior'}${team}`
  }
  for (const m of meetings) {
    const from = isoDate(m.calc_from); const to = isoDate(m.calc_to)
    if (deptDefs) {
      // Team level (everyone, all funnels) — the same figures the meeting View shows.
      const d = await salesDashboardData({ query: { funnel: 'all', from, to, batch: 'all' } })
      const mk = deptDefs[0].group === 'mkt' ? await computeMarketingDashboard({ query: { funnel: 'all', from, to } }) : {}
      for (const mt of deptDefs) {
        const actual = mt.calc({ f: d.funnel || {}, c: d.conversion || 0, mk: mk || {} })
        if (actual == null) continue
        const fld = (t) => `${mt.group}_${mt.key}_${t}`
        const st = targetState(actual, targetForWindow(byMonth, fld('epi'), from, to, !!mt.prorate),
          targetForWindow(byMonth, fld('lpi'), from, to, !!mt.prorate), !!mt.lowerBetter)
        if (st) alerts.push({ meetingId: Number(m.id), meetingName: m.name, from, to, meetingDate: isoDate(m.meeting_date),
          card: mt.card, kind: mt.kind, metric: mt.label, actual, ...st })
      }
      continue
    }
    const d = await salesDashboardData({ query: {
      funnel: 'all', from, to, batch: 'all', [team === 'setter' ? 'setter' : 'hc']: String(req.userId) } })
    for (const mt of PERSON_TARGET_METRICS[team]) {
      const tier = (t) => targetForWindow(byMonth, `${levelGroup}_${mt.key}_${t}`, from, to, false)
      const actual = mt.calc(d.funnel || {}, d.conversion || 0)
      const st = levelTargetState(actual, tier('lpi'), tier('mpi'))
      if (st) alerts.push({ meetingId: Number(m.id), meetingName: m.name, from, to, meetingDate: isoDate(m.meeting_date),
        metric: mt.label, actual, ...st })
    }
  }
  _alertCache.set(req.userId, { at: Date.now(), alerts })
  send(alerts)
}))

// ---- Tactical meeting explanations -------------------------------------------
// A setter / coach writes one explanation per meeting (why their numbers are
// where they are); admins read them from the meeting's View.
let _tacExplReady = null
function ensureTacticalExplanations() {
  if (!_tacExplReady) {
    _tacExplReady = query(`CREATE TABLE IF NOT EXISTS tactical_explanations (
        meeting_id BIGINT NOT NULL,
        user_id INT NOT NULL,
        body TEXT NOT NULL DEFAULT '',
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        PRIMARY KEY (meeting_id, user_id) )`)
      .catch((e) => { _tacExplReady = null; throw e })
  }
  return _tacExplReady
}
// Admins: every explanation for the meeting (with name + role). Staff: only their own.
adminRouter.get('/tactical-meetings/:id/explanations', ah(async (req, res) => {
  const id = Number(req.params.id)
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'bad meeting id' })
  await ensureTacticalExplanations()
  const mineOnly = req.role !== 'admin'
  if (mineOnly && !req.userId) return res.json({ explanations: [] })
  const { rows } = await query(`SELECT e.user_id, e.body, e.updated_at, u.name, u.role, u.department
      FROM tactical_explanations e LEFT JOIN users u ON u.id = e.user_id
     WHERE e.meeting_id = $1 ${mineOnly ? 'AND e.user_id = $2' : ''} ORDER BY u.name`, mineOnly ? [id, req.userId] : [id])
  res.json({ explanations: rows.map((r) => ({ userId: r.user_id, name: r.name || '', role: r.role || '',
    department: r.department || '', body: r.body, updatedAt: r.updated_at })) })
}))
// ---- Tactical meeting tasks (Solution → Task) --------------------------------
// An admin assigns a setter / coach a task for a meeting and marks it done; the
// setter / coach only sees their own tasks and their status (no Done button).
let _tacTaskReady = null
function ensureTacticalTasks() {
  if (!_tacTaskReady) {
    _tacTaskReady = query(`CREATE TABLE IF NOT EXISTS tactical_tasks (
        id BIGSERIAL PRIMARY KEY,
        meeting_id BIGINT NOT NULL,
        user_id INT NOT NULL,
        body TEXT NOT NULL,
        done_at TIMESTAMPTZ,
        created_by INT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now() )`)
      // "complete by" date (added after the table first shipped)
      .then(() => query('ALTER TABLE tactical_tasks ADD COLUMN IF NOT EXISTS due_date DATE'))
      .catch((e) => { _tacTaskReady = null; throw e })
  }
  return _tacTaskReady
}
const taskRow = (r) => ({ id: Number(r.id), userId: r.user_id, name: r.name || '', role: r.role || '', department: r.department || '',
  body: r.body, dueDate: r.due_date ? isoDate(r.due_date) : null, doneAt: r.done_at, createdAt: r.created_at,
  byAdmin: r.created_by == null || r.created_by !== r.user_id })
// Admins: every task for the meeting. Staff: only their own.
adminRouter.get('/tactical-meetings/:id/tasks', ah(async (req, res) => {
  const id = Number(req.params.id)
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'bad meeting id' })
  await ensureTacticalTasks()
  const mineOnly = req.role !== 'admin'
  if (mineOnly && !req.userId) return res.json({ tasks: [] })
  const { rows } = await query(`SELECT t.*, u.name, u.role, u.department FROM tactical_tasks t LEFT JOIN users u ON u.id = t.user_id
     WHERE t.meeting_id = $1 ${mineOnly ? 'AND t.user_id = $2' : ''} ORDER BY t.created_at`, mineOnly ? [id, req.userId] : [id])
  res.json({ tasks: rows.map(taskRow) })
}))
// Add a task with its "complete by" date. Admins add it for any setter / coach;
// a setter / coach can add one for THEMSELVES only (their id is forced).
adminRouter.post('/tactical-meetings/:id/tasks', ah(async (req, res) => {
  const isAdmin = req.role === 'admin'
  if (!isAdmin && !['telecaller', 'payment_setter', 'health_coach'].includes(req.orgRole)) {
    return res.status(403).json({ error: 'only admins, setters and health coaches add tasks' })
  }
  const id = Number(req.params.id)
  const userId = isAdmin ? Number(req.body?.userId) : Number(req.userId)
  const body = String(req.body?.body || '').trim().slice(0, 2000)
  const dueDate = _ymd(req.body?.dueDate)
  if (!dueDate) return res.status(400).json({ error: 'pick the complete-by date' })
  if (!Number.isInteger(id) || id <= 0 || !Number.isInteger(userId) || userId <= 0) return res.status(400).json({ error: 'meeting and person are required' })
  if (!body) return res.status(400).json({ error: 'write the task first' })
  await ensureTacticalMeetings(); await ensureTacticalTasks()
  const { rows: [m] } = await query('SELECT id FROM tactical_meetings WHERE id = $1', [id])
  if (!m) return res.status(404).json({ error: 'meeting not found' })
  const { rows: [u] } = await query('SELECT id FROM users WHERE id = $1', [userId])
  if (!u) return res.status(404).json({ error: 'person not found' })
  const { rows: [t] } = await query(`INSERT INTO tactical_tasks (meeting_id, user_id, body, due_date, created_by) VALUES ($1, $2, $3, $4, $5)
     RETURNING *, (SELECT name FROM users WHERE id = $2) AS name, (SELECT role FROM users WHERE id = $2) AS role`,
  [id, userId, body, dueDate, req.userId || null])
  res.json({ task: taskRow(t) })
}))
// Mark a task done / not done (admins only).
adminRouter.put('/tactical-meetings/:id/tasks/:taskId', ah(async (req, res) => {
  if (req.role !== 'admin') return res.status(403).json({ error: 'admins only' })
  const id = Number(req.params.id); const taskId = Number(req.params.taskId)
  await ensureTacticalTasks()
  const { rows: [t] } = await query(`UPDATE tactical_tasks SET done_at = CASE WHEN $3 THEN now() ELSE NULL END
     WHERE id = $2 AND meeting_id = $1
     RETURNING *, (SELECT name FROM users u WHERE u.id = tactical_tasks.user_id) AS name,
               (SELECT role FROM users u WHERE u.id = tactical_tasks.user_id) AS role`, [id, taskId, req.body?.done !== false])
  if (!t) return res.status(404).json({ error: 'task not found' })
  res.json({ task: taskRow(t) })
}))
// Deleting a task is super-admin only (not managers / assistant managers / team leaders).
adminRouter.delete('/tactical-meetings/:id/tasks/:taskId', ah(async (req, res) => {
  if (req.role !== 'admin' || req.isManager) return res.status(403).json({ error: 'super admin only' })
  await ensureTacticalTasks()
  const { rowCount } = await query('DELETE FROM tactical_tasks WHERE id = $2 AND meeting_id = $1', [Number(req.params.id), Number(req.params.taskId)])
  res.json({ ok: rowCount > 0 })
}))

// A setter / coach saves THEIR explanation for the meeting (always their own id).
adminRouter.put('/tactical-meetings/:id/explanation', ah(async (req, res) => {
  const id = Number(req.params.id)
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'bad meeting id' })
  if (!['telecaller', 'payment_setter', 'health_coach', ...MANAGER_ROLES].includes(req.orgRole) || !req.userId) {
    return res.status(403).json({ error: 'only setters, health coaches and managers write explanations' })
  }
  const body = String(req.body?.body || '').trim().slice(0, 4000)
  await ensureTacticalMeetings(); await ensureTacticalExplanations()
  const { rows: [m] } = await query('SELECT id FROM tactical_meetings WHERE id = $1', [id])
  if (!m) return res.status(404).json({ error: 'meeting not found' })
  await query(`INSERT INTO tactical_explanations (meeting_id, user_id, body, updated_at) VALUES ($1, $2, $3, now())
    ON CONFLICT (meeting_id, user_id) DO UPDATE SET body = EXCLUDED.body, updated_at = now()`, [id, req.userId, body])
  res.json({ ok: true, body })
}))

// ---- Lead uploads (Sales → Leads → Upload) ---------------------------------
// Admins/managers upload spreadsheets of leads with their full histories. The
// import TEMPLATE isn't defined yet, so for now each file is stored (in the DB,
// like `media`, so it's the same everywhere) and logged as 'received'; the
// row-by-row import is added once the template is fixed. The card on the Leads
// page lists this history. Table created on first use, like tactical_meetings.
const LEAD_UPLOAD_MAX_BYTES = 10 * 1024 * 1024
const LEAD_UPLOAD_EXT = /\.(xlsx|xls|csv)$/i
const leadFileUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: LEAD_UPLOAD_MAX_BYTES } })
let _leadUploadsReady = null
function ensureLeadUploads() {
  if (!_leadUploadsReady) {
    _leadUploadsReady = query(`CREATE TABLE IF NOT EXISTS lead_uploads (
        id BIGSERIAL PRIMARY KEY,
        file_name TEXT NOT NULL,
        mime TEXT,
        size_bytes INT NOT NULL,
        content BYTEA NOT NULL,
        status TEXT NOT NULL DEFAULT 'received',
        total_rows INT,
        imported_rows INT,
        note TEXT,
        uploaded_by INT,
        uploaded_by_name TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now() )`)
      // The funnel the uploader filed the file's leads under (2026-11-22).
      .then(() => query(`ALTER TABLE lead_uploads ADD COLUMN IF NOT EXISTS funnel TEXT`))
      .catch((e) => { _leadUploadsReady = null; throw e })
  }
  return _leadUploadsReady
}
const leadUploadRow = (r) => ({
  id: Number(r.id), fileName: r.file_name, sizeBytes: Number(r.size_bytes), status: r.status,
  totalRows: r.total_rows == null ? null : Number(r.total_rows),
  importedRows: r.imported_rows == null ? null : Number(r.imported_rows),
  note: r.note || '', uploadedBy: r.uploaded_by_name || 'Admin', createdAt: r.created_at,
  funnel: r.funnel || null, funnelLabel: UPLOAD_FUNNELS[r.funnel]?.label || customFunnelLabel(r.funnel) || null,
})
// The uploader must pick the funnel — no silent default (the user's call, 2026-11-22).
// A custom funnel (Settings → Funnel Forms → Add funnel) is a valid pick too.
const pickedUploadFunnel = (v) => (Object.hasOwn(UPLOAD_FUNNELS, String(v || '')) || isCustomFunnel(String(v || '')) ? String(v) : null)
adminRouter.get('/lead-uploads', ah(async (req, res) => {
  if (req.role !== 'admin') return res.status(403).json({ error: 'admins only' })
  await ensureLeadUploads()
  const { rows } = await query(
    `SELECT id, file_name, size_bytes, status, total_rows, imported_rows, note, uploaded_by_name, created_at, funnel
       FROM lead_uploads ORDER BY created_at DESC, id DESC LIMIT 500`)
  res.json({ uploads: rows.map(leadUploadRow) })
}))
adminRouter.post('/lead-uploads', (req, res, next) => {
  leadFileUpload.single('file')(req, res, (err) => {
    if (err) return res.status(400).json({ error: err.code === 'LIMIT_FILE_SIZE' ? 'File is larger than 10 MB.' : 'Upload failed.' })
    next()
  })
}, ah(async (req, res) => {
  if (req.role !== 'admin') return res.status(403).json({ error: 'admins only' })
  const f = req.file
  if (!f || !f.size) return res.status(400).json({ error: 'Choose a file to upload.' })
  const name = String(f.originalname || '').slice(0, 200)
  if (!LEAD_UPLOAD_EXT.test(name)) return res.status(400).json({ error: 'Upload an Excel (.xlsx / .xls) or CSV file.' })
  let who = 'Admin'
  if (req.userId) {
    const u = await query(`SELECT name FROM users WHERE id = $1`, [req.userId]).catch(() => ({ rows: [] }))
    who = u.rows[0]?.name || who
  }
  await ensureLeadUploads()
  const { rows: [r] } = await query(
    `INSERT INTO lead_uploads (file_name, mime, size_bytes, content, note, uploaded_by, uploaded_by_name)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     RETURNING id, file_name, size_bytes, status, total_rows, imported_rows, note, uploaded_by_name, created_at`,
    [name, f.mimetype || null, f.size, f.buffer, 'Awaiting import — template not set yet', req.userId || null, who])
  res.json({ upload: leadUploadRow(r) })
}))
adminRouter.get('/lead-uploads/:id/file', ah(async (req, res) => {
  if (req.role !== 'admin') return res.status(403).json({ error: 'admins only' })
  const id = Number(req.params.id)
  if (!Number.isInteger(id) || id < 1) return res.status(400).json({ error: 'bad id' })
  await ensureLeadUploads()
  const { rows: [r] } = await query(`SELECT file_name, mime, content FROM lead_uploads WHERE id = $1`, [id])
  if (!r) return res.status(404).json({ error: 'not found' })
  res.setHeader('Content-Type', r.mime || 'application/octet-stream')
  res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(r.file_name)}`)
  res.send(r.content)
}))

// Before importing (the user's call, 2026-11-30): which numbers in the file are
// ALREADY in the CRM, and what "upload them as re-registered" would do to each —
// so the upload can ask first. Read-only: the lead snapshot is read without its
// lock, and nothing is written.
adminRouter.post('/lead-uploads/:id/check', ah(async (req, res) => {
  if (req.role !== 'admin') return res.status(403).json({ error: 'admins only' })
  const id = Number(req.params.id)
  if (!Number.isInteger(id) || id < 1) return res.status(400).json({ error: 'bad id' })
  await ensureLeadUploads()
  const { rows: [r] } = await query(`SELECT file_name, content FROM lead_uploads WHERE id = $1`, [id])
  if (!r) return res.status(404).json({ error: 'not found' })
  if (!/\.xlsx$/i.test(r.file_name)) return res.json({ total: 0, existing: [], existingCount: 0 })
  let parsedRows
  try { parsedRows = await parseLeadSheet(r.content) } catch (e) {
    return res.status(400).json({ error: `Couldn't read that sheet: ${e.message || e}` })
  }
  const phones = [...new Set(parsedRows.map((x) => normalizeSheetPhone(x.whatsapp)).filter(Boolean))]
  if (!phones.length) return res.json({ total: parsedRows.length, existing: [], existingCount: 0 })
  const { rows: inCrm } = await query(`SELECT phone FROM leads WHERE phone = ANY($1::text[])`, [phones])
  const PREVIEW = 300
  const snap = REPEAT_SNAPSHOT_SQL.replace(/\s+FOR UPDATE OF l\s*$/, '')
  const existing = []
  for (const { phone } of inCrm.slice(0, PREVIEW)) {
    const { rows: [s] } = await query(snap, [phone])
    if (!s) continue
    const d = uploadRepeatDecision(s, { fileName: r.file_name })
    existing.push({ phone, name: s.name || '', setter: s.owner_name || null, coach: s.coach_name || null,
      registeredAt: s.registered_at, action: d.action, state: d.state, stateLabel: REPEAT_STATE_LABEL[d.state] || d.state })
  }
  res.json({ total: parsedRows.length, numbers: phones.length, existingCount: inCrm.length, existing, capped: inCrm.length > PREVIEW })
}))

// Actually import a stored upload: reads the sheet, upserts each row into
// leads/call_notes (see lib/lead-sheet-import.js — this is the sheet for
// INCOMING CALLS specifically, so every imported lead's funnel is fixed to
// 'incoming' regardless of what the sheet itself says). Re-running on an
// already-imported file re-applies it (safe: every write is an upsert), so a
// corrected re-upload after fixing bad rows doesn't need a new file row.
adminRouter.post('/lead-uploads/:id/import', ah(async (req, res) => {
  if (req.role !== 'admin') return res.status(403).json({ error: 'admins only' })
  const id = Number(req.params.id)
  if (!Number.isInteger(id) || id < 1) return res.status(400).json({ error: 'bad id' })
  await ensureLeadUploads()
  const { rows: [r] } = await query(`SELECT file_name, mime, content FROM lead_uploads WHERE id = $1`, [id])
  if (!r) return res.status(404).json({ error: 'not found' })
  // body.uploadFunnel, NOT ?funnel= — every admin request already carries the
  // page's funnel FILTER as ?funnel=all.
  const uploadFunnel = pickedUploadFunnel(req.body?.uploadFunnel)
  if (!uploadFunnel) return res.status(400).json({ error: 'Pick the funnel these leads go into.' })
  if (!/\.xlsx$/i.test(r.file_name)) {
    return res.status(400).json({ error: 'Only .xlsx is readable for import right now — re-save and re-upload the file as .xlsx.' })
  }

  let parsedRows
  try {
    parsedRows = await parseLeadSheet(r.content)
  } catch (e) {
    return res.status(400).json({ error: `Couldn't read that sheet: ${e.message || e}` })
  }
  if (!parsedRows.length) {
    await query(
      `UPDATE lead_uploads SET status = 'failed', total_rows = 0, imported_rows = 0, note = $2 WHERE id = $1`,
      [id, 'No data rows found below the header.']
    )
    return res.json({ imported: 0, failed: 0, errors: ['No data rows found below the header.'] })
  }

  let who = 'Admin'
  if (req.userId) {
    const u = await query(`SELECT name FROM users WHERE id = $1`, [req.userId]).catch(() => ({ rows: [] }))
    who = u.rows[0]?.name || who
  }
  // Numbers already in the CRM (the upload asked first — see /check):
  // 'reregister' = filed as re-registered and unassigned · 'skip' = left out ·
  // 'update' (or nothing, an older client) = the row updates the lead, as before.
  const existingMode = ['reregister', 'skip', 'update'].includes(req.body?.existing) ? req.body.existing : 'update'
  const canRepeat = existingMode === 'reregister' && await repeatReady(query)
  const result = await importLeadRows(pool, parsedRows, {
    actingUserName: who, funnel: uploadFunnel,
    existing: existingMode === 'reregister' && !canRepeat ? 'update' : existingMode,
    reRegister: canRepeat
      ? (client, phone, fn) => fileUploadRepeat(client, { phone, funnel: fn.funnel, landing: fn.landing, fileName: r.file_name, snapshotSql: REPEAT_SNAPSHOT_SQL })
      : null,
  })
  // After the commits: the old setter's open screens drop the lead; a coach whose
  // follow-up came back is alerted (the same alerts a re-registration form gives).
  for (const x of result.repeats || []) {
    try {
      if (x.action === 'cleared' && x.snapshot?.assigned_user_id) publish(x.snapshot.assigned_user_id, 'lead.moved', { phone: x.phone, reason: 'repeat' })
      if (x.action === 'coach' && x.snapshot?.hc_user_id) {
        publish(x.snapshot.hc_user_id, 'lead.repeat', { phone: x.phone, kind: 'coach' })
        await sendPush([x.snapshot.hc_user_id], { title: 'Your lead came back — call them soon', body: `${x.name || x.phone} was uploaded again while on your follow up.`, open: 'appointments', tag: `repeat-${x.phone}` })
      }
    } catch { /* a notification never undoes the import */ }
  }
  const byAction = (a) => (result.repeats || []).filter((x) => x.action === a).length
  const cleared = byAction('cleared') + byAction('unassigned')
  const leftAlone = result.reregistered - cleared
  const handled = result.imported + result.reregistered
  const status = handled === 0 ? 'failed' : 'imported'
  const warns = result.warnings || []
  const note = (result.failed > 0
    ? `${result.imported} imported into ${result.funnel}, ${result.failed} failed. ${result.errors.slice(0, 20).join(' · ')}`
    : `${result.imported} imported into ${result.funnel}.`)
    + (result.existing ? ` ${result.existing} were already in the system and kept their own funnel.` : '')
    + (result.reregistered ? ` ${result.reregistered} already in the CRM were uploaded as re-registered: ${cleared} unassigned${leftAlone ? `, ${leftAlone} left as they were (converted, with the coach, or already a repeat)` : ''}.` : '')
    + (result.skipped ? ` ${result.skipped} already in the CRM were skipped.` : '')
    + (result.futureDates ? ` ${result.futureDates} had a future date, so they were registered today.` : '')
    + (warns.length ? ` ⚠ ${warns.length} appointment${warns.length === 1 ? '' : 's'} without a time: ${warns.slice(0, 20).join(' · ')}` : '')
  await query(
    `UPDATE lead_uploads SET status = $2, total_rows = $3, imported_rows = $4, note = $5, funnel = $6 WHERE id = $1`,
    [id, status, parsedRows.length, handled, note.slice(0, 4000), uploadFunnel]
  )
  // The snapshot (a whole lead row) stays on the server.
  res.json({ ...result, repeats: (result.repeats || []).map(({ snapshot, ...x }) => x), cleared, leftAlone })
}))

// One lead, typed in instead of uploaded — the same Name + WhatsApp a sheet
// row needs, through the exact same importLeadRows path (same funnel fixed
// to 'incoming', same phone normalisation, same upsert-not-duplicate
// handling of an existing phone), so a manually added lead is indistinguishable
// from one that arrived in a one-row sheet.
// A string date-input value ("YYYY-MM-DD" or "YYYY-MM-DDTHH:mm") to the Date
// importLeadRows expects, or null for blank/unparsable — same "nothing is a
// real answer, not a guess" rule the sheet parser's own parseDate follows.
const manualDate = (v) => {
  if (!v) return null
  const d = new Date(v)
  return Number.isNaN(d.getTime()) ? null : d
}
const manualText = (v) => String(v ?? '').trim()

adminRouter.post('/lead-uploads/manual', ah(async (req, res) => {
  if (req.role !== 'admin') return res.status(403).json({ error: 'admins only' })
  const b = req.body || {}
  const name = manualText(b.name).slice(0, 200)
  const phone = manualText(b.phone)
  if (!name) return res.status(400).json({ error: 'Name is required.' })
  if (!phone) return res.status(400).json({ error: 'A phone number is required.' })
  const uploadFunnel = pickedUploadFunnel(b.uploadFunnel)
  if (!uploadFunnel) return res.status(400).json({ error: 'Pick the funnel this lead goes into.' })

  let who = 'Admin'
  if (req.userId) {
    const u = await query(`SELECT name FROM users WHERE id = $1`, [req.userId]).catch(() => ({ rows: [] }))
    who = u.rows[0]?.name || who
  }
  // Same shape parseLeadSheet hands importLeadRows for one sheet row — every
  // field this form doesn't ask is left blank/null exactly as a blank cell
  // would be, so a manual add and a one-row sheet import are the same thing.
  const row = {
    rowNumber: 1,
    date: manualDate(b.date),
    name,
    whatsapp: phone,
    payPhone: manualText(b.payPhone),
    status: manualText(b.status).toLowerCase(),
    batch: manualText(b.batch),
    assignedSetter: manualText(b.assignedSetter),
    paymentMode: manualText(b.paymentMode),
    firstCall: manualDate(b.firstCall),
    tag: manualText(b.tag).toLowerCase(),
    subTag: manualText(b.subTag),
    sugarLevel: manualText(b.sugarLevel),
    age: manualText(b.age),
    gender: manualText(b.gender),
    professional: manualText(b.professional),
    location: manualText(b.location),
    apptAt: manualDate(b.apptAt),
    assignedHc: manualText(b.assignedHc),
    hcStatus: manualText(b.hcStatus).toLowerCase(),
    setterRemarks: manualText(b.setterRemarks),
    hcRemarks: manualText(b.hcRemarks),
    paymentAmount: manualText(b.paymentAmount),
    paymentPlatform: manualText(b.paymentPlatform),
    convertedDate: manualDate(b.convertedDate),
    recording: manualText(b.recording),
  }
  const result = await importLeadRows(pool, [row], { actingUserName: who, funnel: uploadFunnel })
  res.json(result)
}))

// Read-only settings surfaced to the admin UI.
adminRouter.get('/settings', (_req, res) => {
  res.json({
    holdWindowMinutes: config.holdWindowMinutes,
    razorpayMode: config.razorpay.mode,
    whapiConnected: Boolean(config.whapi.token),
  })
})

// ---- WATI inbox (WhatsApp-web-style chat) ----
// Conversation list: latest message per customer number, newest first.
adminRouter.get(
  '/wa/conversations',
  ah(async (req, res) => {
    // Only conversations with numbers we generated as leads in this app —
    // matched on the last 10 digits (lead phones are stored without the 91).
    // ?mine=1 (the health-coach WATI page) narrows to the signed-in coach's OWN
    // leads; admin + setters see every lead conversation (unchanged).
    const params = []
    let mineCond = ''
    if (req.query?.mine && req.userId) { params.push(ownerIdsOf(req)); mineCond = `AND l.hc_user_id = ANY($${params.length}::int[])` }
    const { rows } = await query(
      `SELECT t.wa_id, COALESCE(l.name, t.name) AS name, t.text, t.direction, t.created_at,
              (SELECT COUNT(*) FROM wa_messages m
                WHERE m.wa_id = t.wa_id AND m.direction = 'in'
                  AND m.created_at > COALESCE(rd.read_at, 'epoch'::timestamptz)) AS unread
         FROM (
           SELECT DISTINCT ON (wa_id) wa_id, name, text, direction, created_at
             FROM wa_messages ORDER BY wa_id, created_at DESC
         ) t
         JOIN leads l
           ON right(regexp_replace(l.phone, '\\D', '', 'g'), 10) = right(t.wa_id, 10)
         LEFT JOIN wa_reads rd ON rd.wa_id = t.wa_id
        WHERE true ${mineCond}
        ORDER BY t.created_at DESC`,
      params,
    )
    res.json({
      watiConfigured: watiConfigured(),
      conversations: rows.map((r) => ({ ...r, unread: Number(r.unread) })),
    })
  }),
)

// Mark a conversation read (clears its unread badge).
adminRouter.post(
  '/wa/read/:waId',
  ah(async (req, res) => {
    const waId = String(req.params.waId).replace(/\D/g, '')
    if (!waId) return res.status(400).json({ error: 'waId required' })
    await query(
      `INSERT INTO wa_reads (wa_id, read_at) VALUES ($1, now())
       ON CONFLICT (wa_id) DO UPDATE SET read_at = now()`,
      [waId],
    )
    res.json({ ok: true })
  }),
)

// Full thread for one number.
adminRouter.get(
  '/wa/messages/:waId',
  ah(async (req, res) => {
    const waId = String(req.params.waId).replace(/\D/g, '')
    const { rows } = await query(
      `SELECT id, name, direction, text, type, created_at
         FROM wa_messages WHERE wa_id = $1 ORDER BY created_at`,
      [waId],
    )
    res.json(rows)
  }),
)

// Send a reply (session message) and store it as outgoing.
adminRouter.post(
  '/wa/send',
  ah(async (req, res) => {
    const waId = String(req.body?.waId || '').replace(/\D/g, '')
    const text = String(req.body?.text || '').trim()
    if (!waId || !text) return res.status(400).json({ error: 'waId and text required' })
    try {
      await sendSessionMessage(waId, text)
      const { rows } = await query(
        `INSERT INTO wa_messages (wa_id, direction, text, type) VALUES ($1, 'out', $2, 'text')
         RETURNING id, direction, text, created_at`,
        [waId, text],
      )
      res.json({ ok: true, message: rows[0] })
    } catch (e) {
      res.status(502).json({ error: e.message })
    }
  }),
)

// ---- Google Sheets export ----
adminRouter.get(
  '/sheets',
  ah(async (_req, res) => {
    const s = await getSettings(['sheets_url', 'sheets_last_sync'])
    res.json({
      googleConfigured: googleConfigured(),
      url: s.sheets_url || '',
      linked: Boolean(spreadsheetIdFromUrl(s.sheets_url)),
      lastSync: s.sheets_last_sync || null,
    })
  }),
)

// Save the sheet link, then immediately push the current leads into it.
adminRouter.post(
  '/sheets',
  ah(async (req, res) => {
    const url = String(req.body?.url || '').trim()
    if (url && !spreadsheetIdFromUrl(url)) {
      return res.status(400).json({ error: "That doesn't look like a Google Sheet link" })
    }
    await setSetting('sheets_url', url)
    if (!url) return res.json({ ok: true, synced: 0 })
    try {
      const count = await syncLeadsToSheet()
      res.json({ ok: true, synced: count })
    } catch (e) {
      res.status(502).json({ error: e.message })
    }
  }),
)

// Push leads into the linked sheet now.
adminRouter.post(
  '/sheets/sync',
  ah(async (_req, res) => {
    try {
      const count = await syncLeadsToSheet()
      res.json({ ok: true, synced: count })
    } catch (e) {
      res.status(502).json({ error: e.message })
    }
  }),
)

// ---- External API keys (read-only /api/v1, see routes/external.js) ----
// Super-admin only (not managers): a key reads the whole CRM. The full key is
// returned ONCE on create; only a hint is stored/listed afterwards.
const superAdminOnly = (req, res) => {
  if (req.role !== 'admin' || req.isManager) { res.status(403).json({ error: 'super admin only' }); return false }
  return true
}
adminRouter.get('/api-keys', ah(async (req, res) => {
  if (!superAdminOnly(req, res)) return
  res.json({ keys: await listApiKeys() })
}))
adminRouter.post('/api-keys', ah(async (req, res) => {
  if (!superAdminOnly(req, res)) return
  const name = String(req.body?.name || '').trim()
  if (!name) return res.status(400).json({ error: 'name required (e.g. which app uses the key)' })
  res.json(await createApiKey(name, req.userId ? `user:${req.userId}` : 'admin-token'))
}))
adminRouter.delete('/api-keys/:id', ah(async (req, res) => {
  if (!superAdminOnly(req, res)) return
  const ok = await revokeApiKey(Number(req.params.id))
  res.status(ok ? 200 : 404).json(ok ? { revoked: true } : { error: 'key not found or already revoked' })
}))
