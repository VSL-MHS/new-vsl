import express from 'express'
import crypto from 'node:crypto'
import rateLimit from 'express-rate-limit'
import { BadRequest, computeDashboard, resolveRange } from '../nadi/dashboard.js'

// ============================================================
// NADI Dashboard Module API v1 — /api/nadi/v1
//   GET /health     → {"ok":true,"version":1}   (no key, no database)
//   GET /dashboard?date_from=YYYY-MM-DD&date_to=YYYY-MM-DD   (X-API-Key)
// Server-to-server only: NADI calls it with its own key and gets aggregates
// (see ../nadi/dashboard.js). Separate from /api/v1 on purpose — a vsl_ro_ key,
// the admin token or a staff token never opens it, and this key opens nothing
// else. Read-only; GET only.
//
// Env (admin-backend/.env):
//   NADI_API_KEY        the key NADI sends (min 32 chars; unset → 401 for all)
//   NADI_API_KEY_NEXT   optional second key for rotation
//   NADI_INCLUDE_STAFF  "true" adds the per-caller table (off by default)
// ============================================================

const sha256 = (s) => crypto.createHash('sha256').update(String(s)).digest()
const MIN_KEY_LEN = 32
const CACHE_MS = 60 * 1000
const MAX_CONCURRENT = 2

function presentedKey(req) {
  const h = req.headers['x-api-key']
  if (typeof h === 'string' && h.trim()) return h.trim()
  const m = /^Bearer\s+(.+)$/i.exec(String(req.headers.authorization || ''))
  return m ? m[1].trim() : ''
}

// Every compute waits here: at most MAX_CONCURRENT run at once, so this route
// can never hold more than that many of the shared pool's connections.
function makeGate(max) {
  let active = 0
  const queue = []
  const next = () => {
    if (active >= max || !queue.length) return
    active += 1
    const { fn, resolve, reject } = queue.shift()
    fn().then(resolve, reject).finally(() => { active -= 1; next() })
  }
  return (fn) => new Promise((resolve, reject) => { queue.push({ fn, resolve, reject }); next() })
}

const isDbDown = (e) => /ECONNREFUSED|ECONNRESET|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|timeout exceeded when trying to connect|too many clients already|remaining connection slots are reserved|Connection terminated/i.test(e?.message || '')
  || ['57P01', '57P02', '57P03', '53300', '08000', '08003', '08006'].includes(e?.code)

export function createNadiRouter({ pool, getPool, env = process.env, now = () => new Date(), cacheMs = CACHE_MS } = {}) {
  const router = express.Router()
  const resolvePool = async () => pool || (getPool ? await getPool() : (await import('../db.js')).pool)

  // Configured keys, hashed once. Short keys are ignored (treated as unset).
  const keyHashes = [env.NADI_API_KEY, env.NADI_API_KEY_NEXT]
    .map((k) => String(k || '').trim())
    .filter((k) => {
      if (k && k.length < MIN_KEY_LEN) {
        // eslint-disable-next-line no-console
        console.error(`[nadi] a configured NADI key is shorter than ${MIN_KEY_LEN} characters — ignored`)
        return false
      }
      return Boolean(k)
    })
    .map(sha256)
  const includeStaff = String(env.NADI_INCLUDE_STAFF || '').toLowerCase() === 'true'

  router.get('/health', (_req, res) => res.json({ ok: true, version: 1 }))

  // Only GET exists under /api/nadi; anything else is refused before auth.
  router.use((req, res, next) => (req.method === 'GET' || req.method === 'HEAD' ? next() : res.status(405).set('Allow', 'GET').json({ error: 'method_not_allowed' })))

  // 60 requests/minute per key. The limiter key is a hash of the presented
  // key (or the IP when none is sent), so wrong-key guessing is limited too.
  router.use(rateLimit({
    windowMs: 60 * 1000,
    limit: 60,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    keyGenerator: (req) => {
      const k = presentedKey(req)
      return k ? `k:${sha256(k).toString('hex')}` : `ip:${req.ip}`
    },
    validate: { keyGeneratorIpFallback: false },
    handler: (req, res, _next, options) => {
      res.set('Retry-After', String(Math.ceil(options.windowMs / 1000)))
      res.status(429).json({ error: 'rate_limited' })
    },
  }))

  router.use((req, res, next) => {
    const k = presentedKey(req)
    if (!k || !keyHashes.length) return res.status(401).json({ error: 'unauthorized' })
    const h = sha256(k)
    // Compare against every configured key (no early exit) in constant time.
    let ok = false
    for (const kh of keyHashes) ok = crypto.timingSafeEqual(h, kh) || ok
    return ok ? next() : res.status(401).json({ error: 'unauthorized' })
  })

  const gate = makeGate(MAX_CONCURRENT)
  const cache = new Map() // `${from}|${to}` → { at, promise }

  router.get('/dashboard', async (req, res) => {
    let range
    try {
      range = resolveRange(req.query, now())
    } catch (e) {
      if (e instanceof BadRequest) return res.status(400).json({ error: 'bad_request', message: e.message })
      throw e
    }
    const key = `${range.from}|${range.to}`
    const hit = cache.get(key)
    let entry = hit && now().getTime() - hit.at < cacheMs ? hit : null
    if (!entry) {
      // Simultaneous callers share this one computation.
      entry = {
        at: now().getTime(),
        promise: gate(async () => computeDashboard(await resolvePool(), range, { now: now(), includeStaff })),
      }
      cache.set(key, entry)
      entry.promise.catch(() => { if (cache.get(key) === entry) cache.delete(key) })
      for (const [k, v] of cache) if (now().getTime() - v.at >= cacheMs) cache.delete(k)
    }
    try {
      const body = await entry.promise
      res.set('Cache-Control', 'no-store').json(body)
    } catch (e) {
      // eslint-disable-next-line no-console
      console.error('[nadi] dashboard failed:', e.code || '', e.message)
      if (isDbDown(e)) return res.status(503).json({ error: 'unavailable' })
      return res.status(500).json({ error: 'internal' })
    }
  })

  router.use((_req, res) => res.status(404).json({ error: 'not_found' }))
  // eslint-disable-next-line no-unused-vars
  router.use((err, _req, res, _next) => {
    // eslint-disable-next-line no-console
    console.error('[nadi] error:', err?.message)
    res.status(500).json({ error: 'internal' })
  })
  return router
}
