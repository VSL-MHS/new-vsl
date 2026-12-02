import { Router } from 'express'
import crypto from 'node:crypto'
import { query } from '../db.js'
import { ah } from '../lib/ah.js'
import { config } from '../config.js'
import { getSettings, setSetting } from '../lib/settings.js'
import { SPLWEB_SQL } from '../lib/spl-webinar.js'

// ============================================================================
// SPL Webinar /admin (1to1consult.myhealthschool.in/admin) — 2026-11-21.
//
// Controls the "appointments remaining" box on the SPL page. The admin types
// the remaining number (out of 100) by hand and presses Update — payments do
// not change it. Also: live-visitor count and paid / not-paid stats.
//
// Password: only a scrypt hash lives in .env (SPL_ADMIN_PASSWORD_HASH =
// "scrypt$<salt hex>$<hash hex>"); the plain password is never in code.
// A good login returns a signed token (12 h). Changing the password
// invalidates every token, because the hash is part of the signing key.
// ============================================================================

const TOKEN_TTL_MS = 12 * 60 * 60 * 1000

function passwordHash() {
  return process.env.SPL_ADMIN_PASSWORD_HASH || ''
}

// "scrypt$salt$hash" → constant-time compare. False when unset or malformed.
export function checkPassword(password, stored = passwordHash()) {
  const [kind, saltHex, hashHex] = String(stored).split('$')
  if (kind !== 'scrypt' || !saltHex || !hashHex) return false
  const want = Buffer.from(hashHex, 'hex')
  const got = crypto.scryptSync(String(password ?? ''), Buffer.from(saltHex, 'hex'), want.length)
  return got.length === want.length && crypto.timingSafeEqual(got, want)
}

function signingKey() {
  return crypto.createHash('sha256').update(`spl-admin|${config.adminToken}|${passwordHash()}`).digest()
}

export function makeToken(now = Date.now()) {
  const body = Buffer.from(JSON.stringify({ exp: now + TOKEN_TTL_MS })).toString('base64url')
  const sig = crypto.createHmac('sha256', signingKey()).update(body).digest('base64url')
  return `${body}.${sig}`
}

export function verifyToken(token, now = Date.now()) {
  const [body, sig] = String(token || '').split('.')
  if (!body || !sig) return false
  const want = crypto.createHmac('sha256', signingKey()).update(body).digest('base64url')
  if (sig.length !== want.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(want))) return false
  try {
    return JSON.parse(Buffer.from(body, 'base64url').toString()).exp > now
  } catch {
    return false
  }
}

// Brute-force guard: 10 wrong passwords per IP per 15 minutes.
const fails = new Map()
function tooManyFails(ip) {
  const f = fails.get(ip)
  if (!f || f.until < Date.now()) return false
  return f.count >= 10
}
function noteFail(ip) {
  const f = fails.get(ip)
  if (!f || f.until < Date.now()) fails.set(ip, { count: 1, until: Date.now() + 15 * 60 * 1000 })
  else f.count += 1
}

function requireAuth(req, res, next) {
  const token = (req.get('authorization') || '').replace(/^Bearer\s+/i, '')
  if (!verifyToken(token)) return res.status(401).json({ error: 'login required' })
  next()
}

// ============================================================================
// Appointments box — MANUAL ONLY (2026-11-21, user's decision). The admin types
// how many appointments remain (out of 100) and presses Update; the website
// shows exactly that. Payments do NOT change it (people also pay on other
// sites, so the admin keeps it in step by hand). One settings row (JSON).
//   box = { remaining, closesAt, updatedAt }
// ============================================================================
const BOX_KEY = 'spl_box'
const BOX_TOTAL = 100

async function loadBox() {
  const s = await getSettings([BOX_KEY], 'paid')
  try {
    const b = JSON.parse(s[BOX_KEY] || 'null')
    return b && typeof b === 'object' ? b : null
  } catch { return null }
}

// What the website card shows. Hidden until the first Update.
async function readAvailability() {
  const b = await loadBox()
  if (!b) return { enabled: false }
  const remaining = Math.min(BOX_TOTAL, Math.max(0, Number(b.remaining) || 0))
  return {
    enabled: true,
    limit: BOX_TOTAL,
    remaining,
    booked: BOX_TOTAL - remaining,
    closesAt: b.closesAt || null,
    updatedAt: b.updatedAt || null,
    full: remaining === 0,
    closed: Boolean(b.closesAt && Date.parse(b.closesAt) <= Date.now()),
  }
}

// Public reads are polled by every open page (every few seconds), so cache the
// answer briefly; an Update clears it so the change shows at once.
let publicCache = { at: 0, data: null }
const PUBLIC_TTL_MS = 3000
function clearPublicCache() { publicCache = { at: 0, data: null } }

const validIso = (v) => v == null || v === '' || !Number.isNaN(Date.parse(v))
const wholeIn = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi

export const splAdminRouter = Router()

splAdminRouter.post('/login', ah(async (req, res) => {
  const ip = req.ip || 'unknown'
  if (!passwordHash()) return res.status(503).json({ error: 'admin password not configured' })
  if (tooManyFails(ip)) return res.status(429).json({ error: 'Too many attempts. Try again in 15 minutes.' })
  if (!checkPassword(req.body?.password)) {
    noteFail(ip)
    return res.status(401).json({ error: 'Wrong password.' })
  }
  fails.delete(ip)
  res.json({ token: makeToken() })
}))

splAdminRouter.get('/box', requireAuth, ah(async (_req, res) => {
  res.set('Cache-Control', 'no-store')
  res.json(await readAvailability())
}))

// Update → the website shows exactly this within a few seconds.
splAdminRouter.put('/box', requireAuth, ah(async (req, res) => {
  const { remaining, closesAt } = req.body || {}
  const rem = Number(remaining)
  if (!wholeIn(rem, 0, BOX_TOTAL)) return res.status(400).json({ error: `Remaining must be a whole number from 0 to ${BOX_TOTAL}.` })
  if (!validIso(closesAt)) return res.status(400).json({ error: 'End date & time is not valid.' })
  await setSetting(BOX_KEY, JSON.stringify({
    remaining: rem,
    closesAt: closesAt ? new Date(closesAt).toISOString() : null,
    updatedAt: new Date().toISOString(),
  }))
  clearPublicCache()
  res.json(await readAvailability())
}))

// ---------------------------------------------------------------------------
// Live visitors. The SPL page already asks for /api/spl/availability every 5 s;
// while the tab is VISIBLE it adds ?v=<random visitor id>. A visitor counts as
// "live" if seen in the last LIVE_WINDOW_MS. Kept in memory only (no IP, no
// personal data; resets on restart; one Node process = one count).
// ---------------------------------------------------------------------------
const LIVE_WINDOW_MS = 20_000
const seen = new Map() // visitor id → last seen (ms)
const VID_RE = /^[a-z0-9]{8,40}$/i
function noteVisitor(v) {
  if (!VID_RE.test(String(v || ''))) return
  if (seen.size > 50_000) pruneVisitors()
  seen.set(v, Date.now())
}
function pruneVisitors() {
  const cut = Date.now() - LIVE_WINDOW_MS
  for (const [k, t] of seen) if (t < cut) seen.delete(k)
}
export function liveCount() { pruneVisitors(); return seen.size }

// Paid / not paid SPL Webinar leads: all time + today (IST).
async function leadStats() {
  const { rows } = await query(
    `SELECT COUNT(*) FILTER (WHERE paid = true)::int AS paid,
            COUNT(*) FILTER (WHERE paid IS NOT TRUE)::int AS not_paid,
            COUNT(*) FILTER (WHERE paid = true
              AND (paid_at AT TIME ZONE 'Asia/Kolkata')::date = (now() AT TIME ZONE 'Asia/Kolkata')::date)::int AS paid_today,
            COUNT(*) FILTER (WHERE paid IS NOT TRUE
              AND (registered_at AT TIME ZONE 'Asia/Kolkata')::date = (now() AT TIME ZONE 'Asia/Kolkata')::date)::int AS not_paid_today
       FROM leads WHERE ${SPLWEB_SQL('landing_page_url')}`,
  )
  const r = rows[0] || {}
  return { paid: r.paid || 0, notPaid: r.not_paid || 0, paidToday: r.paid_today || 0, notPaidToday: r.not_paid_today || 0 }
}

splAdminRouter.get('/stats', requireAuth, ah(async (_req, res) => {
  res.set('Cache-Control', 'no-store')
  res.json({ live: liveCount(), ...(await leadStats()) })
}))

// Public, no login: what the SPL page shows. Numbers only — never names.
export const splPublicRouter = Router()
splPublicRouter.get('/availability', ah(async (req, res) => {
  noteVisitor(req.query.v)
  if (!publicCache.data || Date.now() - publicCache.at > PUBLIC_TTL_MS) {
    publicCache = { at: Date.now(), data: await readAvailability() }
  }
  const a = publicCache.data
  res.set('Cache-Control', 'no-store')
  if (!a.enabled) return res.json({ enabled: false })
  res.json({
    enabled: true,
    limit: a.limit,
    booked: a.booked,
    remaining: a.remaining,
    closesAt: a.closesAt,
    full: a.full,
    closed: a.closed,
  })
}))
