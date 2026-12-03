import crypto from 'node:crypto'
import { Router } from 'express'
import { config } from '../config.js'
import { query } from '../db.js'
import { ah } from './ah.js'

// ============================================================
// AUDIT LOGS — who did what, and when.
//
// Every signed-in person's actions land in `audit_logs`: sign-ins (and failed ones),
// every create / update / delete / assign / call / upload the admin API handles, page
// opens, exports and sign-outs. Writes are captured by ONE middleware on the admin
// router (so a new route is covered the day it is added); the labels below only make the
// entries readable — an unlabelled route still gets a row ("Updated · /some/path").
//
// Only the super admin sees the page, plus anyone granted the "Audit Logs" page in
// the access controls (pages.auditlogs.view).
// ============================================================

export const AUDIT_PAGE = 'auditlogs'
const ADMIN_TZ = 'Asia/Kolkata'

let _ready = null
export function ensureAuditSchema() {
  if (!_ready) {
    _ready = (async () => {
      await query(`CREATE TABLE IF NOT EXISTS audit_logs (
        id          BIGSERIAL PRIMARY KEY,
        created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
        user_id     INTEGER,
        user_name   TEXT NOT NULL DEFAULT '',
        user_role   TEXT NOT NULL DEFAULT '',
        action      TEXT NOT NULL,
        category    TEXT NOT NULL DEFAULT 'other',
        module      TEXT NOT NULL DEFAULT '',
        description TEXT NOT NULL DEFAULT '',
        target      TEXT NOT NULL DEFAULT '',
        ok          BOOLEAN NOT NULL DEFAULT TRUE,
        method      TEXT,
        path        TEXT,
        status      INTEGER,
        ip          TEXT,
        user_agent  TEXT,
        details     JSONB
      )`)
      await query(`CREATE INDEX IF NOT EXISTS audit_logs_created_idx ON audit_logs (created_at DESC, id DESC)`)
      await query(`CREATE INDEX IF NOT EXISTS audit_logs_user_idx ON audit_logs (user_id, created_at DESC)`)
      await query(`CREATE INDEX IF NOT EXISTS audit_logs_action_idx ON audit_logs (action)`)
      await query(`CREATE INDEX IF NOT EXISTS audit_logs_module_idx ON audit_logs (module)`)
    })().catch((e) => { _ready = null; throw e })
  }
  return _ready
}

// ---------- writing ----------

const clip = (v, n) => String(v ?? '').slice(0, n)

// Modules are named after the app's own pages, so a filter on "Fixed Appointments" finds what was done there
// whether it was an edit, a call or the page being opened.
const MODULE_ALIAS = {
  Leads: 'Lead registry', 'Lead Uploads': 'Lead registry', Batches: 'Lead registry',
  Slots: 'Fixed Appointments', Appointments: 'Fixed Appointments',
  Ads: 'Ad Script', Funnels: 'Settings', Sheets: 'Settings', 'API Keys': 'Settings',
  Leaves: 'Attendance', WhatsApp: 'WATI',
}

/** Record one entry. Never throws and never blocks the caller. */
export function audit(entry) {
  entry = { ...entry, module: MODULE_ALIAS[entry.module] || entry.module }
  ensureAuditSchema()
    .then(() => query(
      `INSERT INTO audit_logs
         (user_id, user_name, user_role, action, category, module, description, target, ok, method, path, status, ip, user_agent, details)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
      [
        entry.userId ?? null, clip(entry.userName, 120), clip(entry.userRole, 40),
        clip(entry.action, 80), clip(entry.category || 'other', 20), clip(entry.module, 60),
        clip(entry.description, 600), clip(entry.target, 160), entry.ok !== false,
        entry.method || null, entry.path ? clip(entry.path, 300) : null, entry.status ?? null,
        entry.ip ? clip(entry.ip, 64) : null, entry.userAgent ? clip(entry.userAgent, 240) : null,
        entry.details ? JSON.stringify(entry.details) : null,
      ],
    ))
    .catch((e) => {
      // eslint-disable-next-line no-console
      console.error('[audit] could not write an entry:', e.message)
    })
}

const ipOf = (req) => String(req.ip || req.headers['x-forwarded-for'] || '').replace(/^::ffff:/, '')

// who is acting — filled in by the admin router's auth step (req.userId set for staff, none for the super admin)
const _nameCache = new Map() // id -> { at, name, role }
// Acting as a setter / coach from the admin page: the entry names that person
// AND the admin who did it.
async function whoIs(req) {
  const w = await whoIsBase(req)
  if (!req.actedBy) return w
  let by = 'Super Admin'
  if (req.actedBy.userId) {
    try {
      const { rows } = await query(`SELECT name FROM users WHERE id = $1`, [req.actedBy.userId])
      by = rows[0]?.name || `User #${req.actedBy.userId}`
    } catch { by = `User #${req.actedBy.userId}` }
  }
  return { ...w, userName: `${w.userName} (by ${by})` }
}
async function whoIsBase(req) {
  if (!req.userId) return { userId: null, userName: 'Super Admin', userRole: 'super_admin' }
  const c = _nameCache.get(req.userId)
  if (c && Date.now() - c.at < 5 * 60 * 1000) return { userId: req.userId, userName: c.name, userRole: c.role }
  let name = ''
  let role = req.orgRole || ''
  try {
    const { rows } = await query(`SELECT name, role FROM users WHERE id = $1`, [req.userId])
    name = rows[0]?.name || ''
    role = rows[0]?.role || role
  } catch { /* fall back to the id */ }
  _nameCache.set(req.userId, { at: Date.now(), name, role })
  return { userId: req.userId, userName: name || `User #${req.userId}`, userRole: role }
}

// ---------- making entries readable ----------

const SECRET_KEY = /pass|pwd|token|secret|authorization|otp|api_?key|cookie/i
function cleanValue(v, depth = 0) {
  if (v == null) return v
  if (typeof v === 'string') {
    if (/^data:/.test(v)) return '[file]'
    return v.length > 160 ? `${v.slice(0, 160)}…` : v
  }
  if (typeof v === 'number' || typeof v === 'boolean') return v
  if (Array.isArray(v)) {
    const head = v.slice(0, 10).map((x) => cleanValue(x, depth + 1))
    return v.length > 10 ? [...head, `… ${v.length} in all`] : head
  }
  if (typeof v === 'object') {
    if (depth >= 2) return '[…]'
    const out = {}
    for (const [k, x] of Object.entries(v).slice(0, 30)) out[k] = SECRET_KEY.test(k) ? '[hidden]' : cleanValue(x, depth + 1)
    return out
  }
  return String(v)
}
function cleanBody(body) {
  if (!body || typeof body !== 'object' || !Object.keys(body).length) return undefined
  const out = cleanValue(body)
  return JSON.stringify(out).length > 3000 ? { note: 'body too large to keep', keys: Object.keys(body).slice(0, 40) } : out
}

// "name: Priya · role: manager · 12 phones" — the few plain fields of a request, for the description
function brief(body) {
  if (!body || typeof body !== 'object') return ''
  const parts = []
  for (const [k, v] of Object.entries(body)) {
    if (parts.length >= 5) break
    if (SECRET_KEY.test(k)) continue
    if (Array.isArray(v)) { parts.push(`${k}: ${v.length} item${v.length === 1 ? '' : 's'}`); continue }
    if (v == null || typeof v === 'object') continue
    if (typeof v === 'string' && (!v.trim() || /^data:/.test(v) || v.length > 60)) continue
    parts.push(`${k}: ${v}`)
  }
  return parts.join(' · ')
}

// [method, path regex, module, action, category, description]. The description may be a function of the match + body.
const RULES = [
  ['POST', /^\/me\/photo$/, 'Profile', 'Photo Updated', 'update', 'Changed their profile photo'],
  ['POST', /^\/me\/profile$/, 'Profile', 'Profile Updated', 'update', 'Edited their name / phone'],
  ['POST', /^\/me\/password$/, 'Profile', 'Password Changed', 'auth', 'Changed their own password'],
  ['POST', /^\/caller\/self-pause$/, 'Calling', 'Self Pause', 'update', 'Paused / resumed their own calling'],
  ['POST', /^\/leads\/delete$/, 'Leads', 'Leads Deleted', 'delete', (m, b) => `Deleted ${Array.isArray(b?.phones) ? b.phones.length : Array.isArray(b?.ids) ? b.ids.length : 'some'} lead(s)`],
  ['POST', /^\/users$/, 'Users', 'User Created', 'create', (m, b) => `Created user ${b?.name || ''}${b?.role ? ` (${b.role})` : ''}`],
  ['PUT', /^\/users\/(\d+)$/, 'Users', 'User Updated', 'update', (m, b) => `Updated user #${m[1]}${b?.name ? ` (${b.name})` : ''}`],
  ['POST', /^\/users\/(\d+)\/enabled$/, 'Users', (m, b) => (b?.enabled === false ? 'User Disabled' : 'User Enabled'), 'update', (m, b) => `${b?.enabled === false ? 'Disabled' : 'Enabled'} user #${m[1]}`],
  ['POST', /^\/users\/(\d+)\/photo$/, 'Users', 'User Photo Updated', 'update', (m) => `Changed the photo of user #${m[1]}`],
  ['DELETE', /^\/users\/(\d+)$/, 'Users', 'User Deleted', 'delete', (m) => `Deleted user #${m[1]}`],
  ['POST', /^\/leads\/([^/]+)\/hc$/, 'Leads', 'Health Coach Assigned', 'assign', (m) => `Set the health coach of lead ${m[1]}`],
  ['POST', /^\/leads\/([^/]+)\/health-coach$/, 'Leads', 'Health Coach Assigned', 'assign', (m) => `Set the health coach of lead ${m[1]}`],
  ['POST', /^\/leads\/([^/]+)\/wa-sent$/, 'Leads', 'WhatsApp Marked Sent', 'update', (m) => `Marked WhatsApp as sent for lead ${m[1]}`],
  ['POST', /^\/leads\/([^/]+)\/converted$/, 'Leads', 'Conversion Updated', 'update', (m) => `Changed the conversion of lead ${m[1]}`],
  ['POST', /^\/caller\/lead$/, 'Calling', 'Incoming Lead Created', 'create', 'Created / claimed a lead for an incoming call'],
  ['POST', /^\/caller\/transfer$/, 'Calling', 'Leads Transferred', 'assign', 'Transferred leads to another setter'],
  ['POST', /^\/caller\/transfer-filter$/, 'Calling', 'Leads Transferred (Filter)', 'assign', 'Transferred filtered leads to another setter'],
  // A setter's call outcome is the heart of their day, so it is spelled out: what they marked and why.
  ['POST', /^\/caller\/note\/([^/]+)$/, 'Calling',
    (m, b) => ({ completed: 'Appointment Fixed', follow_up: 'Call Back Set', not_interested: 'Marked Not Interested', not_picked: 'Marked Not Picked' }[b?.outcome] || 'Call Note Saved'),
    'update',
    (m, b) => `Saved the call outcome for lead ${m[1]} — ${({ completed: '1:1 booked', follow_up: 'call back', not_interested: 'not interested', not_picked: 'not picked / switched off', incomplete: 'incomplete call', auto_paused: 'auto-paused' }[b?.outcome]) || b?.outcome || 'note'}`
      + `${b?.declineReason ? ` · reason: ${b.declineReason}` : ''}${b?.unreachableReason ? ` · ${b.unreachableReason}` : ''}${b?.followUpAt ? ` · call back at ${b.followUpAt}` : ''}${b?.apptDt ? ` · appointment ${b.apptDt}` : ''}`,
    { noBrief: true }],
  ['POST', /^\/caller\/change-request\/([^/]+)$/, 'Calling', 'Edit Access Requested', 'create',
    (m, b) => `Asked the manager for edit access on booked lead ${safeDecode(m[1])}${b?.reason ? ` — reason: ${String(b.reason).slice(0, 160)}` : ''} → Manager Approval`, { noBrief: true }],
  ['POST', /^\/caller\/hc-send\/([^/]+)$/, 'Calling', 'Sent To Health Coach', 'assign', (m) => `Sent booked lead ${safeDecode(m[1])} to the health coach`, { noBrief: true }],
  ['POST', /^\/caller\/dial$/, 'Calling', 'Call Started', 'call', (m, b) => `Dialled lead ${b?.phone || ''}`.trim(), { noBrief: true }],
  ['POST', /^\/caller\/hangup$/, 'Calling', 'Call Ended', 'call', 'Ended the call'],
  ['POST', /^\/caller\/resume\/([^/]+)$/, 'Calling', 'Call Resumed', 'call', (m) => `Resumed call ${m[1]}`],
  ['POST', /^\/caller\/page-block$/, 'Calling', 'Page Block Changed', 'update', 'Changed the page-block setting'],
  ['POST', /^\/caller\/run-block-check$/, 'Calling', 'Block Check Run', 'system', 'Ran the idle-setter block check'],
  ['POST', /^\/caller\/reopen\/([^/]+)$/, 'Calling', 'Lead Reopened', 'update', (m) => `Reopened lead ${m[1]}`],
  ['POST', /^\/caller\/assign$/, 'Calling', 'Leads Assigned', 'assign', 'Assigned leads to setters'],
  ['POST', /^\/caller\/manual-assign$/, 'Calling', 'Lead Assigned Manually', 'assign', 'Assigned a lead by hand'],
  ['POST', /^\/caller\/sync-recordings$/, 'Calling', 'Recordings Synced', 'system', 'Synced call recordings'],
  ['POST', /^\/appointment-limit$/, 'Appointments', 'Appointment Limit Changed', 'update', 'Changed the appointment limit'],
  ['POST', /^\/running-campaigns$/, 'Meta Campaigns', 'Running Campaigns Updated', 'update', 'Updated the running-campaigns list'],
  ['POST', /^\/funnels$/, 'Funnels', 'Funnel Saved', 'update', 'Saved a funnel'],
  ['DELETE', /^\/funnels\/([^/]+)$/, 'Funnels', 'Funnel Deleted', 'delete', (m) => `Deleted funnel ${decodeURIComponent(m[1])}`],
  ['POST', /^\/ads$/, 'Ads', 'Ad Saved', 'update', 'Saved an ad'],
  ['DELETE', /^\/ads\/([^/]+)$/, 'Ads', 'Ad Deleted', 'delete', (m) => `Deleted ad ${m[1]}`],
  ['POST', /^\/ad-taxonomy$/, 'Ads', 'Ad Taxonomy Updated', 'update', 'Updated the ad taxonomy'],
  ['POST', /^\/hc\/leave$/, 'Leaves', 'Leave Requested', 'create', 'Filed a leave request'],
  ['POST', /^\/leave-requests\/([^/]+)\/decide$/, 'Leaves', 'Leave Decided', 'update', (m, b) => `${b?.decision || b?.status || 'Decided'} leave request #${m[1]}`],
  ['POST', /^\/attendance$/, 'Attendance', 'Attendance Marked', 'update', 'Marked attendance'],
  ['POST', /^\/holidays$/, 'Attendance', 'Holidays Updated', 'update', (m, b) => `Saved the holiday list (${Object.keys(b?.holidays || {}).length} day(s))`, { noBrief: true }],
  ['POST', /^\/hc\/goals$/, 'Goals', 'Health Coach Goals Updated', 'update', 'Updated the health-coach goals'],
  ['POST', /^\/setter\/goals$/, 'Goals', 'Setter Goals Updated', 'update', 'Updated the setter goals'],
  ['PUT', /^\/goal-targets\/([^/]+)$/, 'Goals', 'Targets Updated', 'update', (m) => `Updated the targets for ${m[1]}`],
  // Team chat: who started what — never the words (message sends aren't logged at all).
  ['POST', /^\/chat\/direct$/, 'Chat', 'Chat Opened', 'create', 'Started / opened a one-to-one chat', { noBrief: true }],
  ['POST', /^\/chat\/groups$/, 'Chat', 'Group Created', 'create', (m, b) => `Created the chat group “${String(b?.name || '').slice(0, 60)}”`, { noBrief: true }],
  ['PUT', /^\/chat\/rooms\/(\d+)$/, 'Chat', 'Group Renamed', 'update', (m) => `Renamed chat group #${m[1]}`, { noBrief: true }],
  ['POST', /^\/chat\/rooms\/(\d+)\/members$/, 'Chat', 'Group Members Added', 'update', (m) => `Added people to chat group #${m[1]}`, { noBrief: true }],
  ['DELETE', /^\/chat\/rooms\/(\d+)\/members\/(\d+)$/, 'Chat', 'Group Member Removed', 'update', (m) => `Removed #${m[2]} from chat group #${m[1]} (or left it)`, { noBrief: true }],
  ['POST', /^\/chat\/rooms\/(\d+)\/admins\/(\d+)$/, 'Chat', 'Group Admin Changed', 'update', (m) => `Changed admin rights of #${m[2]} in chat group #${m[1]}`, { noBrief: true }],
  ['POST', /^\/queries\/mine$/, 'Query', 'Query Sent', 'create', 'Sent a message on the Query chat'],
  ['POST', /^\/queries\/(\d+)\/reply$/, 'Query', 'Query Replied', 'update', (m) => `Replied to query #${m[1]}`],
  ['POST', /^\/queries\/(\d+)\/status$/, 'Query', 'Query Status Changed', 'update', (m, b) => `Marked query #${m[1]} ${b?.status || ''}`.trim()],
  ['POST', /^\/slots\/date\/active$/, 'Slots', 'Slot Day Toggled', 'update', 'Opened / closed a slot day'],
  ['POST', /^\/slots\/seats$/, 'Slots', 'Seats Changed', 'update', 'Changed the seats of a slot'],
  ['POST', /^\/slots\/seat\/add$/, 'Slots', 'Seat Added', 'create', 'Added a seat'],
  ['POST', /^\/slots\/seat\/assign$/, 'Slots', 'Seat Assigned', 'assign', 'Assigned a seat to a lead'],
  ['POST', /^\/slots\/seat\/add-lead$/, 'Slots', 'Lead Added To Seat', 'assign', 'Added a lead to a seat'],
  ['POST', /^\/slots\/seat\/free$/, 'Slots', 'Seat Freed', 'update', 'Freed a seat'],
  ['POST', /^\/slots\/remove$/, 'Slots', 'Slot Removed', 'delete', 'Removed a slot'],
  ['POST', /^\/slots$/, 'Slots', 'Slot Created', 'create', 'Created a slot'],
  ['POST', /^\/slots\/template$/, 'Slots', 'Slot Template Saved', 'update', 'Saved the slot template'],
  ['POST', /^\/slots\/wave$/, 'Slots', 'Slot Wave Created', 'create', 'Created a wave of slots'],
  ['POST', /^\/slots\/block$/, 'Slots', 'Slot Blocked', 'update', 'Blocked a slot'],
  ['POST', /^\/slots\/unblock$/, 'Slots', 'Slot Unblocked', 'update', 'Unblocked a slot'],
  ['POST', /^\/slots\/close$/, 'Slots', 'Slot Closed', 'update', 'Closed a slot'],
  ['POST', /^\/config$/, 'Settings', 'Settings Updated', 'update', 'Changed the app settings'],
  ['POST', /^\/testimonials$/, 'Settings', 'Testimonial Saved', 'update', 'Saved a testimonial'],
  ['DELETE', /^\/testimonials\/([^/]+)$/, 'Settings', 'Testimonial Deleted', 'delete', (m) => `Deleted testimonial ${m[1]}`],
  ['POST', /^\/batches$/, 'Batches', 'Batch Created', 'create', 'Created a batch'],
  ['PUT', /^\/batches\/([^/]+)$/, 'Batches', 'Batch Updated', 'update', (m) => `Updated batch ${m[1]}`],
  ['DELETE', /^\/batches\/([^/]+)\/leads$/, 'Batches', 'Batch Leads Deleted', 'delete', (m) => `Deleted all leads of batch ${m[1]}`],
  ['DELETE', /^\/batches\/([^/]+)$/, 'Batches', 'Batch Deleted', 'delete', (m) => `Deleted batch ${m[1]}`],
  ['POST', /^\/hc\/grab$/, 'Health Coach', 'Appointment Grabbed', 'assign', 'Took an appointment from the pool'],
  ['POST', /^\/hc\/release$/, 'Health Coach', 'Appointment Released', 'update', 'Released an appointment back to the pool'],
  ['POST', /^\/hc\/revert-conversion$/, 'Health Coach', 'Conversion Reverted', 'update', 'Reverted a conversion'],
  ['POST', /^\/hc\/refund$/, 'Health Coach', 'Refund Recorded', 'update', 'Recorded a refund'],
  ['POST', /^\/hc\/appointments\/([^/]+)\/complete$/, 'Health Coach', '1:1 Consult Submitted', 'update',
    (m, b) => `Submitted the 1:1 consult for lead ${m[1]}${b?.status ? ` — result: ${b.status}` : ''}${b?.paidAmount ? ` · paid ₹${b.paidAmount}` : ''}${b?.showup !== undefined && b?.showup !== '' ? ` · showed up: ${b.showup}` : ''}`, { noBrief: true }],
  ['POST', /^\/hc\/appointments\/([^/]+)\/status$/, 'Health Coach',
    (m, b) => (b?.status === 'started' ? '1:1 Started' : b?.status === '' ? '1:1 Status Cleared' : '1:1 Marked Done'), 'update',
    (m, b) => `${b?.status === 'started' ? 'Started' : b?.status === '' ? 'Cleared the status of' : 'Marked done'} the 1:1 of lead ${m[1]}`, { noBrief: true }],
  ['POST', /^\/telegram\/recipients$/, 'Settings', 'Telegram Recipients Updated', 'update', 'Updated the Telegram recipients'],
  ['POST', /^\/telegram\/test$/, 'Settings', 'Telegram Test Sent', 'system', 'Sent a Telegram test message'],
  ['POST', /^\/tactical-meetings$/, 'Tactical Meeting', 'Meeting Created', 'create', 'Created a tactical meeting'],
  ['PUT', /^\/tactical-meetings\/(\d+)$/, 'Tactical Meeting', 'Meeting Updated', 'update', (m) => `Updated tactical meeting #${m[1]}`],
  ['POST', /^\/tactical-meetings\/(\d+)\/tasks$/, 'Tactical Meeting', 'Task Added', 'create', (m) => `Added a task to meeting #${m[1]}`],
  ['PUT', /^\/tactical-meetings\/(\d+)\/tasks\/(\d+)$/, 'Tactical Meeting', 'Task Updated', 'update', (m) => `Updated task #${m[2]} of meeting #${m[1]}`],
  ['DELETE', /^\/tactical-meetings\/(\d+)\/tasks\/(\d+)$/, 'Tactical Meeting', 'Task Deleted', 'delete', (m) => `Deleted task #${m[2]} of meeting #${m[1]}`],
  ['PUT', /^\/tactical-meetings\/(\d+)\/explanations?$/, 'Tactical Meeting', 'Explanation Saved', 'update', (m) => `Saved an explanation for meeting #${m[1]}`],
  ['POST', /^\/lead-uploads$/, 'Lead Uploads', 'Lead File Uploaded', 'create', 'Uploaded a lead file'],
  ['POST', /^\/lead-uploads\/([^/]+)\/import$/, 'Lead Uploads', 'Lead File Imported', 'create', (m) => `Imported lead upload ${m[1]}`],
  ['POST', /^\/lead-uploads\/manual$/, 'Lead Uploads', 'Leads Added Manually', 'create', 'Added leads by hand'],
  ['POST', /^\/caller\/move-keep$/, 'Leads', 'Leads Moved', 'update', (m, b) => `Moved ${(b.phones || []).length} lead(s) to setter #${[].concat(b.toIds || b.toId || []).join(', #')} (state kept)`, { noBrief: true }],
  ['POST', /^\/checkins\/in$/, 'Attendance', 'Attendance Marked', 'create', 'Marked attendance (photo + location)', { noBrief: true }],
  ['POST', /^\/checkins\/out$/, 'Attendance', 'Checked Out', 'update', 'Checked out for the day', { noBrief: true }],
  ['POST', /^\/checkins\/break$/, 'Attendance', (m, b) => (b.action === 'end' ? 'Break Ended' : 'Break Started'), 'update', (m, b) => (b.action === 'end' ? 'Back from a break' : 'Started a break'), { noBrief: true }],
  ['POST', /^\/wa\/read\/([^/]+)$/, 'WhatsApp', 'Chat Opened', 'view', (m) => `Opened WhatsApp chat ${m[1]}`],
  ['POST', /^\/wa\/send$/, 'WhatsApp', 'WhatsApp Sent', 'create', 'Sent a WhatsApp message'],
  ['POST', /^\/sheets$/, 'Sheets', 'Sheet Linked', 'update', 'Linked / changed a Google Sheet'],
  ['POST', /^\/sheets\/sync$/, 'Sheets', 'Sheet Synced', 'system', 'Synced a Google Sheet'],
  ['POST', /^\/api-keys$/, 'API Keys', 'API Key Created', 'create', 'Created an API key'],
  ['DELETE', /^\/api-keys\/([^/]+)$/, 'API Keys', 'API Key Revoked', 'delete', (m) => `Revoked API key ${m[1]}`],
]

const MODULE_OF_SEGMENT = {
  leads: 'Leads', caller: 'Calling', users: 'Users', slots: 'Slots', hc: 'Health Coach', wa: 'WhatsApp',
  funnels: 'Funnels', ads: 'Ads', batches: 'Batches', config: 'Settings', goals: 'Goals', attendance: 'Attendance',
  'tactical-meetings': 'Tactical Meeting', queries: 'Query', sheets: 'Sheets', telegram: 'Settings',
  'api-keys': 'API Keys', 'lead-uploads': 'Lead Uploads', me: 'Profile',
}
const VERB = { POST: ['Saved', 'update'], PUT: ['Updated', 'update'], PATCH: ['Updated', 'update'], DELETE: ['Deleted', 'delete'] }
const safeDecode = (v) => { try { return decodeURIComponent(v) } catch { return v } }
const titleCase = (s) => String(s).replace(/[-_]/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())

// Requests that are plumbing, not an action somebody took.
const SKIP = [/^\/chat\/(voice\/\d+|rt-ticket)$/, /^\/chat\/rooms\/\d+\/messages$/, /^\/chat\/rooms\/\d+\/read$/, /^\/caller\/rt-ticket$/, /^\/me(\/|$)(?!photo|profile|password)/]
// Reads worth a row (a file leaves the system, or a recording is played)
const READ_WORTH_LOGGING = /(\/export\b|\/download\b|\.csv\b|\.xlsx\b|\/recording)/i

/** What a request was, in words: { action, category, module, description } */
export function describe(req, path) {
  const body = req.body && typeof req.body === 'object' ? req.body : {}
  for (const [method, rx, mod, act, cat, desc, opts] of RULES) {
    if (method !== req.method) continue
    const m = rx.exec(path)
    if (!m) continue
    const action = typeof act === 'function' ? act(m, body) : act
    const text = typeof desc === 'function' ? desc(m, body) : desc
    const extra = opts?.noBrief ? '' : brief(body)
    return { action, category: cat, module: mod, target: m[1] ? safeDecode(m[1]) : '', description: extra ? `${text} — ${extra}` : text }
  }
  const seg = path.split('/').filter(Boolean)
  const module = MODULE_ALIAS[MODULE_OF_SEGMENT[seg[0]]] || MODULE_OF_SEGMENT[seg[0]] || titleCase(seg[0] || 'Other')
  if (req.method === 'GET') return { action: 'Export / Download', category: 'export', module, description: `Downloaded ${path}` }
  const [verb, category] = VERB[req.method] || ['Changed', 'update']
  const extra = brief(body)
  return { action: `${verb} · ${titleCase(seg[seg.length > 1 && /^\d+$/.test(seg[seg.length - 1]) ? seg.length - 2 : seg.length - 1] || module)}`, category, module,
    description: `${req.method} ${path}${extra ? ` — ${extra}` : ''}` }
}

/** Express middleware for the admin router, mounted AFTER authentication. */
export function auditRequests(req, res, next) {
  const mutating = req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'OPTIONS'
  const path = req.path
  if (SKIP.some((rx) => rx.test(path))) return next()
  if (!req.userId) return next()   // the super admin's own activity is not logged
  if (!mutating && !READ_WORTH_LOGGING.test(req.originalUrl || path)) return next()
  const t0 = Date.now()
  res.on('finish', () => {
    ;(async () => {
      const who = await whoIs(req)
      // A handler that knows more than the request body (e.g. the call-note save:
      // booked vs rescheduled vs cancelled) sets res.locals.audit to say so.
      const d = { ...describe(req, path), ...(res.locals?.audit || {}) }
      const ok = res.statusCode < 400
      const q = { ...req.query }
      delete q.funnel
      audit({
        ...who,
        action: d.action, category: ok ? d.category : 'failed', module: d.module,
        description: ok ? d.description : `${d.description} (not completed — ${res.statusCode === 403 ? 'not allowed' : `error ${res.statusCode}`})`,
        target: d.target || '',
        ok, method: req.method, path: (req.originalUrl || path).split('?')[0].replace(/^\/api\/admin/, ''), status: res.statusCode,
        ip: ipOf(req), userAgent: req.headers['user-agent'],
        details: {
          body: cleanBody(req.body),
          ...(Object.keys(q).length ? { query: cleanValue(q) } : {}),
          ...(req.file ? { file: req.file.originalname } : {}),
          ...(Array.isArray(req.files) && req.files.length ? { files: req.files.map((f) => f.originalname) } : {}),
          ms: Date.now() - t0,
        },
      })
    })().catch(() => {})
  })
  return next()
}

/** Staff sign-in result (called from the public login handler). */
export function auditStaffLogin(req, { user, ident, ok, reason }) {
  audit({
    userId: user?.id ?? null, userName: user?.name || (ok ? '' : clip(ident, 120)), userRole: user?.role || '',
    action: ok ? 'Login' : 'Login Failed', category: ok ? 'auth' : 'failed', module: 'Authentication',
    description: ok ? 'Signed in' : `Failed login attempt for ${clip(ident, 120)}${reason ? ` (${reason})` : ''}.`,
    ok, method: 'POST', path: '/login', status: ok ? 200 : 401, ip: ipOf(req), userAgent: req.headers['user-agent'],
  })
}

/** A wrong token / password at the super-admin sign-in. */
export function auditAdminLoginFailed(req) {
  audit({
    userName: 'Unknown', userRole: 'unknown', action: 'Login Failed', category: 'failed', module: 'Authentication',
    description: 'Failed sign-in attempt with a wrong admin password.', ok: false, method: req.method,
    path: '/me', status: 401, ip: ipOf(req), userAgent: req.headers['user-agent'],
  })
}

// ---------- reading ----------

/** Who may open the page: the super admin (no user id), or anyone granted pages.auditlogs.view. */
export function canViewAudit(req) {
  if (!req.userId) return req.role === 'admin'
  const p = req.pages
  if (Array.isArray(p)) return p.includes(AUDIT_PAGE)
  return Boolean(p && p[AUDIT_PAGE] && p[AUDIT_PAGE].view)
}

const must = (req, res, next) => (canViewAudit(req) ? next() : res.status(403).json({ error: 'forbidden' }))

function filters(req) {
  const where = [`user_role <> 'super_admin'`]
  const args = []
  const add = (sql, val) => { args.push(val); where.push(sql.replace('?', `$${args.length}`)) }
  const q = String(req.query.q || '').trim()
  if (q) {
    args.push(`%${q.replace(/[%_\\]/g, (c) => `\\${c}`)}%`)
    const n = `$${args.length}`
    where.push(`(user_name ILIKE ${n} OR action ILIKE ${n} OR module ILIKE ${n} OR description ILIKE ${n} OR target ILIKE ${n} OR ip ILIKE ${n})`)
  }
  const user = String(req.query.user || '')
  if (user === 'system') where.push(`user_role = 'system'`)
  else if (/^\d+$/.test(user)) add('user_id = ?', Number(user))
  else if (user.startsWith('name:')) add('user_name = ?', user.slice(5))
  const action = String(req.query.action || '')
  if (action) add('action = ?', action)
  const module = String(req.query.module || '')
  if (module) add('module = ?', module)
  const day = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? String(v) : '')
  const from = day(req.query.from)
  const to = day(req.query.to)
  if (from) add(`(created_at AT TIME ZONE '${ADMIN_TZ}')::date >= ?::date`, from)
  if (to) add(`(created_at AT TIME ZONE '${ADMIN_TZ}')::date <= ?::date`, to)
  // routine = successful sign-ins / sign-outs and page opens; a failed sign-in always shows
  if (String(req.query.hideRoutine || '') === '1') where.push(`NOT (action IN ('Login','Logout') OR category = 'view')`)
  return { sql: where.length ? `WHERE ${where.join(' AND ')}` : '', args }
}

const COLS = `id, created_at, user_id, user_name, user_role, action, category, module, description, target, ok, method, path, status, ip, user_agent, details`

export const auditRouter = Router()

auditRouter.get('/', must, ah(async (req, res) => {
  await ensureAuditSchema()
  const page = Math.max(1, Number(req.query.page) || 1)
  const pageSize = Math.min(200, Math.max(10, Number(req.query.pageSize) || 50))
  const f = filters(req)
  const [{ rows: [c] }, { rows }] = await Promise.all([
    query(`SELECT COUNT(*)::int AS n FROM audit_logs ${f.sql}`, f.args),
    query(`SELECT ${COLS} FROM audit_logs ${f.sql} ORDER BY created_at DESC, id DESC LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`, f.args),
  ])
  res.json({ rows, total: c.n, page, pageSize })
}))

auditRouter.get('/facets', must, ah(async (req, res) => {
  await ensureAuditSchema()
  const [u, a, m] = await Promise.all([
    query(`SELECT * FROM (
      SELECT user_id, MAX(user_name) AS name, MAX(user_role) AS role FROM audit_logs WHERE user_id IS NOT NULL GROUP BY user_id
      UNION ALL
      SELECT NULL, MAX(user_name), user_role FROM audit_logs WHERE user_id IS NULL AND user_role = 'system' GROUP BY user_role
      UNION ALL
      SELECT NULL, user_name, MAX(user_role) FROM audit_logs WHERE user_id IS NULL AND user_role NOT IN ('super_admin','system','unknown','') GROUP BY user_name
    ) t ORDER BY name`),
    query(`SELECT DISTINCT action FROM audit_logs ORDER BY action`),
    query(`SELECT DISTINCT module FROM audit_logs WHERE module <> '' ORDER BY module`),
  ])
  res.json({
    users: u.rows.map((r) => ({
      value: r.user_id ? String(r.user_id) : (r.role === 'system' ? 'system' : (r.name ? `name:${r.name}` : '')),
      label: r.name || 'System', role: r.role,
    })).filter((r) => r.value),
    actions: a.rows.map((r) => r.action),
    modules: m.rows.map((r) => r.module),
  })
}))

// A spreadsheet opens a cell starting with = + - @ as a formula, so those get a leading apostrophe.
const csvCell = (v) => {
  let s = String(v ?? '').replace(/\r?\n/g, ' ')
  if (/^[=+\-@\t]/.test(s)) s = `'${s}`
  return /[",]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}
auditRouter.get('/export', must, ah(async (req, res) => {
  await ensureAuditSchema()
  const f = filters(req)
  const { rows } = await query(`SELECT ${COLS} FROM audit_logs ${f.sql} ORDER BY created_at DESC, id DESC LIMIT 50000`, f.args)
  const head = ['Date/Time (IST)', 'User', 'Role', 'Action', 'Module', 'Description', 'Status', 'IP']
  const lines = [head.join(',')]
  for (const r of rows) {
    const when = new Date(r.created_at).toLocaleString('en-GB', { timeZone: ADMIN_TZ, day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })
    lines.push([when, r.user_name, r.user_role, r.action, r.module, r.description, r.ok ? 'OK' : `Failed (${r.status ?? ''})`, r.ip].map(csvCell).join(','))
  }
  res.setHeader('Content-Type', 'text/csv; charset=utf-8')
  res.setHeader('Content-Disposition', `attachment; filename="audit-logs-${new Date().toISOString().slice(0, 10)}.csv"`)
  res.send(`﻿${lines.join('\r\n')}`)
}))

// Events only the browser knows about: opening a page, signing out, and the super admin's sign-in.
const EVENTS = {
  login: { action: 'Login', category: 'auth', module: 'Authentication' },
  logout: { action: 'Logout', category: 'auth', module: 'Authentication' },
  page: { action: 'Page Opened', category: 'view', module: '' },
}
const _lastPage = new Map() // who -> `${page}|${time}` so a double-fire is one row
auditRouter.post('/event', ah(async (req, res) => {
  if (!req.userId) return res.json({ ok: true })   // the super admin's own activity is not logged
  const ev = EVENTS[String(req.body?.type || '')]
  if (!ev) return res.status(400).json({ error: 'unknown event' })
  const who = await whoIs(req)
  const page = clip(req.body?.page, 80)
  const modName = clip(req.body?.module, 60)
  if (req.body.type === 'page') {
    const key = `${who.userId ?? 'super'}`
    const last = _lastPage.get(key)
    if (last && last.page === page && Date.now() - last.at < 4000) return res.json({ ok: true })
    _lastPage.set(key, { page, at: Date.now() })
  }
  audit({
    ...who, action: ev.action, category: ev.category, module: ev.module || modName || page || 'Navigation',
    description: ev.action === 'Page Opened' ? `Opened ${page || 'a page'}` : ev.action === 'Login' ? 'Signed in' : 'Signed out',
    method: 'POST', path: '/audit-logs/event', status: 200, ip: ipOf(req), userAgent: req.headers['user-agent'],
  })
  res.json({ ok: true })
}))

// ---------- Ad Farmer (mounted at /af with its own router and bearer check) ----------

const AF_RULES = [
  ['PUT', /^\/api\/funnels$/, 'Funnels Saved', 'update', 'Saved the Ad Farmer funnels'],
  ['PUT', /^\/api\/data$/, 'Ads Data Saved', 'update', 'Saved the Ad Farmer ads register'],
  ['PUT', /^\/api\/leads$/, 'Leads Data Saved', 'update', 'Saved the Ad Farmer lead data'],
  ['PUT', /^\/api\/spend$/, 'Spend Saved', 'update', 'Saved the Ad Farmer spend figures'],
  ['PUT', /^\/api\/conversions$/, 'Conversions Saved', 'update', 'Saved the Ad Farmer conversions'],
  ['POST', /^\/api\/chats\/([^/]+)$/, 'Chat Saved', 'update', 'Saved an Ad Farmer chat'],
  ['POST', /^\/api\/restore$/, 'Backup Restored', 'update', 'Restored an Ad Farmer backup'],
]

/** Who is behind an Ad Farmer request: the same bearer token the admin app signs in with. */
async function afActor(req) {
  const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '')
  if (token && token === config.adminToken) return null   // the super admin's own activity is not logged
  const m = /^staff\.(\d+)\.([a-f0-9]{32})$/.exec(token)
  if (m && crypto.createHmac('sha256', config.staffTokenSecret).update(`staff.${m[1]}`).digest('hex').slice(0, 32) === m[2]) {
    return whoIs({ userId: Number(m[1]) })
  }
  return null
}

export function auditAdfarmer(req, res, next) {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return next()
  const hit = AF_RULES.find(([method, rx]) => method === req.method && rx.test(req.path))
  if (!hit) return next()
  res.on('finish', () => {
    ;(async () => {
      const ok = res.statusCode < 400
      let who = await afActor(req)
      // The super admin's own activity is not logged — except a save that FAILED. Those
      // left no trace anywhere (the Creative page's editor names, 2026-11-19), and a
      // refused or broken save is exactly what somebody later needs to be able to find.
      const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '')
      if (!who && !ok && token && token === config.adminToken) {
        who = { userId: null, userName: 'Super Admin', userRole: 'super_admin' }
      }
      if (!who) return // not signed in - nothing to attribute
      audit({
        ...who, action: hit[2], category: ok ? hit[3] : 'failed', module: 'Ad Farmer',
        description: ok ? hit[4] : `${hit[4]} (not completed — error ${res.statusCode})`, ok, method: req.method,
        path: `/af${req.path}`, status: res.statusCode, ip: ipOf(req), userAgent: req.headers['user-agent'],
        details: { bytes: Number(req.headers['content-length']) || undefined },
      })
    })().catch(() => {})
  })
  return next()
}

// ---------- keeping only recent history ----------

// The user's call (2026-12-02): keep 7 days of audit history; older rows are deleted
// automatically by the 'audit-retention' job (index.js — live server only). Deleted in
// chunks of 5,000 (oldest first) so the first run over a big backlog never holds a long
// lock on the table the whole admin writes to.
export const AUDIT_KEEP_DAYS = 7
export async function pruneAuditLogs(days = AUDIT_KEEP_DAYS) {
  await ensureAuditSchema()
  let deleted = 0
  for (;;) {
    const { rowCount } = await query(
      `DELETE FROM audit_logs WHERE id IN (
         SELECT id FROM audit_logs WHERE created_at < now() - make_interval(days => $1)
          ORDER BY created_at LIMIT 5000)`, [days])
    deleted += rowCount
    if (rowCount < 5000) break
  }
  return { note: deleted ? `Deleted ${deleted.toLocaleString('en-IN')} entries older than ${days} days` : `Nothing older than ${days} days`, counts: { deleted } }
}

/** An automatic job did something (the scheduler, an importer) — recorded as "System". */
export function auditSystem(action, module, description, category = 'system') {
  audit({ userName: 'System', userRole: 'system', action, category, module, description })
}

// The setter's call outcome, in words, for the audit row — what they marked and
// which list the lead moved to. Called by POST /caller/note/:phone once it knows
// whether the save booked, rescheduled or cancelled a 1:1 (the body alone can't
// tell). 'incomplete' / 'auto_paused' are not finished calls: category 'call'
// keeps them out of the Attendance activity list.
const IST = (v) => {
  const d = v ? new Date(v) : null
  return d && !Number.isNaN(d.getTime())
    ? d.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })
    : ''
}
export function noteAudit({ phone, outcome, hadAppt, reschedule, cancelAppt, approved, b = {} }) {
  const who = `${b.name ? `${String(b.name).slice(0, 60)} (${phone})` : `lead ${phone}`}`
  const why = b.declineReason || b.unreachableReason || ''
  const cancelled = cancelAppt ? ' · 1:1 cancelled' : ''
  const pick = () => {
    if (outcome === 'completed') {
      if (reschedule) return ['Appointment Rescheduled', `Moved the 1:1 of ${who} to ${IST(b.apptDt)} → stays in Booked`]
      if (hadAppt) return ['Booked Lead Edited', `Edited the booked 1:1 of ${who}${approved ? ' (manager-approved)' : ''} → stays in Booked`]
      return ['Appointment Booked', `Booked a 1:1 for ${who}${b.apptDt ? ` on ${IST(b.apptDt)}` : ''} → moved to Booked`]
    }
    if (outcome === 'not_picked') return ['Marked DNP', `${who} did not pick up${why ? ` · ${why}` : ''}${cancelled} → moved to Not Picked`]
    if (outcome === 'follow_up') return ['Call Back Set', `Call back for ${who}${b.followUpAt ? ` at ${IST(b.followUpAt)}` : ''}${why ? ` · ${why}` : ''}${cancelled} → moved to Call Back`]
    if (outcome === 'not_interested') return ['Marked Not Booked', `${who} not booked${why ? ` · reason: ${why}` : ''}${cancelled} → moved to Not Booked`]
    return null
  }
  const hit = pick()
  if (!hit) return { action: outcome === 'auto_paused' ? 'Calling Auto-paused' : 'Call Left Incomplete', category: 'call', description: `${who} — ${outcome === 'auto_paused' ? 'auto-paused' : 'incomplete call'}` }
  return { action: hit[0], category: 'update', description: hit[1].charAt(0).toUpperCase() + hit[1].slice(1) }
}
