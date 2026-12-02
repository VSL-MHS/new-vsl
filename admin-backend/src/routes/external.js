import express from 'express'
import crypto from 'node:crypto'
import { query } from '../db.js'
import { ah } from '../lib/ah.js'

// ============================================================
// External read-only API — /api/v1
// Lets another internal app pull this CRM's data with an API key:
//   Authorization: Bearer vsl_ro_…   (or  X-API-Key: vsl_ro_…)
// Only SELECTs, only the tables in TABLES below, never the hidden columns.
// Keys live in `api_keys` as SHA-256 hashes (the key itself is shown once,
// when it is created) and are managed from /api/admin/api-keys.
// ============================================================

const KEY_PREFIX = 'vsl_ro_'
export const hashKey = (k) => crypto.createHash('sha256').update(k).digest('hex')

let _ready = null
export function ensureApiKeys() {
  if (!_ready) {
    _ready = query(`CREATE TABLE IF NOT EXISTS api_keys (
        id SERIAL PRIMARY KEY,
        name TEXT NOT NULL,
        key_hash TEXT NOT NULL UNIQUE,
        key_hint TEXT NOT NULL,
        created_by TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        last_used_at TIMESTAMPTZ,
        revoked_at TIMESTAMPTZ
      )`).catch((e) => { _ready = null; throw e })
  }
  return _ready
}

const keyRow = (r) => ({
  id: r.id, name: r.name, hint: r.key_hint, createdBy: r.created_by,
  createdAt: r.created_at, lastUsedAt: r.last_used_at, revokedAt: r.revoked_at,
})

// Creates a key and returns it in full — the only time it is ever readable.
// `prefix` decides what the key can open: vsl_ro_ = /api/v1 + MCP, vsl_rpt_ = only
// the report sheet's endpoint (routes/report-sheet.js).
export async function createApiKey(name, createdBy = '', prefix = KEY_PREFIX) {
  await ensureApiKeys()
  const key = prefix + crypto.randomBytes(24).toString('base64url')
  const { rows: [r] } = await query(
    `INSERT INTO api_keys (name, key_hash, key_hint, created_by) VALUES ($1, $2, $3, $4) RETURNING *`,
    [String(name).slice(0, 120), hashKey(key), `${key.slice(0, 11)}…${key.slice(-4)}`, createdBy || null])
  return { key, ...keyRow(r) }
}
export async function listApiKeys() {
  await ensureApiKeys()
  const { rows } = await query('SELECT * FROM api_keys ORDER BY created_at DESC')
  return rows.map(keyRow)
}
export async function revokeApiKey(id) {
  await ensureApiKeys()
  const { rowCount } = await query('UPDATE api_keys SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL', [id])
  return rowCount > 0
}

// Readable tables → the column used for `updated_since` (incremental sync) and
// the columns that are never returned. Anything not listed is not reachable.
const TABLES = {
  leads: { since: 'updated_at', order: 'registered_at', hide: [] },
  call_notes: { since: 'created_at', hide: [] },
  calls: { since: 'updated_at', hide: [] },
  lead_arrivals: { since: 'arrived_at', hide: [] },
  lead_assignments: { since: 'created_at', hide: [] },
  payments: { since: 'created_at', hide: [] },
  submissions: { since: 'created_at', hide: [] },
  unmatched_payments: { since: 'received_at', hide: ['raw_payload'] },
  users: { since: 'created_at', hide: ['pass_salt', 'pass_hash'] },
  batches: { since: 'created_at', hide: [] },
  slots: { since: 'created_at', hide: [] },
  slot_days: { since: null, order: 'slot_date', hide: [] },
  wa_messages: { since: 'created_at', hide: [] },
  meta_ad_daily: { since: 'updated_at', order: 'day', hide: [] },
  tactical_meetings: { since: 'created_at', hide: [] },
  lead_uploads: { since: 'created_at', hide: ['content'] },
  // Ad Farmer's mirror (rebuild phase 0, 2026-11-26): only the ad register tables
  // are still current. af_ad_leads (frozen 3 Oct), af_spend_rows (28 Sep) and
  // af_conversion_rows stopped updating when Ad Farmer began reading leads, spend
  // and conversions live from the CRM — read `leads`, `lead_arrivals`,
  // `meta_ad_daily` instead. They are no longer served, so nobody gets old numbers.
  af_ads: { since: 'created_at', hide: [] },
  af_adsets: { since: 'created_at', hide: [] },
  af_campaigns: { since: 'created_at', hide: [] },
}

// The DB restructure's new link columns (phases B/C, 2026-11-26) stay OUT of this API,
// so what outside dashboards receive is exactly what they got before (the user's call:
// don't disturb existing data shapes). Remove a name here to publish it on purpose.
const DB_PHASE_COLS = new Set(['lead_id', 'person_id', 'manager_id', 'assistant_manager_id'])

// Column lists come from the live schema (cached briefly) so new columns show
// up automatically and hidden ones never do.
let _cols = null
let _colsAt = 0
async function tableColumns() {
  if (_cols && Date.now() - _colsAt < 5 * 60 * 1000) return _cols
  const { rows } = await query(
    `SELECT table_name, column_name FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = ANY($1::text[])
      ORDER BY table_name, ordinal_position`, [Object.keys(TABLES)])
  const m = {}
  for (const r of rows) {
    if (TABLES[r.table_name].hide.includes(r.column_name)) continue
    if (DB_PHASE_COLS.has(r.column_name)) continue
    ;(m[r.table_name] ||= []).push(r.column_name)
  }
  _cols = m
  _colsAt = Date.now()
  return m
}
const q = (c) => `"${c.replace(/"/g, '""')}"`

export const externalRouter = express.Router()

// Auth — every /api/v1 request needs a live (not revoked) key.
const lastTouch = new Map()
externalRouter.use(ah(async (req, res, next) => {
  const raw = String(req.headers['x-api-key'] || (req.headers.authorization || '').replace(/^Bearer\s+/i, '')).trim()
  if (!raw.startsWith(KEY_PREFIX)) return res.status(401).json({ error: 'missing or invalid API key' })
  await ensureApiKeys()
  const { rows: [k] } = await query('SELECT id, name FROM api_keys WHERE key_hash = $1 AND revoked_at IS NULL', [hashKey(raw)])
  if (!k) return res.status(401).json({ error: 'missing or invalid API key' })
  req.apiKey = k
  // Record usage at most once a minute per key.
  if ((lastTouch.get(k.id) || 0) < Date.now() - 60000) {
    lastTouch.set(k.id, Date.now())
    query('UPDATE api_keys SET last_used_at = now() WHERE id = $1', [k.id]).catch(() => {})
  }
  next()
}))
// GET only — this API never writes.
externalRouter.use((req, res, next) => (req.method === 'GET' ? next() : res.status(405).json({ error: 'read-only API — GET only' })))

// Index: every readable table, its columns, approximate size and sync column.
externalRouter.get('/', ah(async (_req, res) => {
  const cols = await tableColumns()
  const { rows } = await query(
    `SELECT relname, GREATEST(reltuples, 0)::bigint AS n FROM pg_class
      WHERE relkind = 'r' AND relnamespace = 'public'::regnamespace AND relname = ANY($1::text[])`, [Object.keys(TABLES)])
  const approx = Object.fromEntries(rows.map((r) => [r.relname, Number(r.n)]))
  res.json({
    api: 'VSL CRM read-only API v1',
    endpoints: {
      tables: 'GET /api/v1/tables/:table?limit=500&offset=0&updated_since=2026-10-01T00:00:00Z',
      lead: 'GET /api/v1/leads/:phone',
    },
    tables: Object.keys(TABLES).filter((t) => cols[t]).map((t) => ({
      name: t, columns: cols[t], approxRows: approx[t] ?? null, updatedSinceColumn: TABLES[t].since,
    })),
  })
}))

// Rows of one table, paged. `updated_since` (ISO time) returns only rows
// changed/created after it — use the last `nextUpdatedSince` to sync.
externalRouter.get('/tables/:table', ah(async (req, res) => {
  const t = String(req.params.table)
  const def = TABLES[t]
  const cols = (await tableColumns())[t]
  if (!def || !cols) return res.status(404).json({ error: `unknown table "${t}"`, tables: Object.keys(TABLES) })
  const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 500, 1), 5000)
  const offset = Math.max(parseInt(req.query.offset, 10) || 0, 0)
  const params = []
  const where = []
  const since = String(req.query.updated_since || '').trim()
  if (since) {
    if (!def.since) return res.status(400).json({ error: `"${t}" has no timestamp column; page with limit/offset instead` })
    if (Number.isNaN(Date.parse(since))) return res.status(400).json({ error: 'updated_since must be an ISO date/time' })
    params.push(since)
    where.push(`${q(def.since)} > $${params.length}::timestamptz`)
  }
  const orderCol = def.since || def.order
  params.push(limit + 1, offset)
  const { rows } = await query(
    `SELECT ${cols.map(q).join(', ')} FROM ${q(t)}
      ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY ${q(orderCol)} ASC NULLS FIRST
      LIMIT $${params.length - 1} OFFSET $${params.length}`, params)
  const hasMore = rows.length > limit
  const data = hasMore ? rows.slice(0, limit) : rows
  const last = data[data.length - 1]
  res.json({
    table: t, count: data.length, offset, limit, hasMore,
    nextOffset: hasMore ? offset + limit : null,
    nextUpdatedSince: def.since && last ? last[def.since] : null,
    rows: data,
  })
}))

// Everything about one lead: the lead row (with setter/coach names) plus its
// call notes, calls, visits, assignments, payments and form submissions.
externalRouter.get('/leads/:phone', ah(async (req, res) => {
  const phone = String(req.params.phone).replace(/\D/g, '').slice(-10)
  if (phone.length !== 10) return res.status(400).json({ error: 'phone must be a 10-digit number' })
  const cols = await tableColumns()
  const sel = (t, alias) => cols[t].map((c) => `${alias}.${q(c)}`).join(', ')
  const { rows: [lead] } = await query(
    `SELECT ${sel('leads', 'l')}, su.name AS setter_name, hu.name AS coach_name
       FROM leads l
       LEFT JOIN users su ON su.id = l.assigned_user_id
       LEFT JOIN users hu ON hu.id = l.hc_user_id
      WHERE right(l.phone, 10) = $1
      ORDER BY l.registered_at DESC LIMIT 1`, [phone])
  if (!lead) return res.status(404).json({ error: 'lead not found' })
  const p = [lead.phone]
  const [notes, calls, arrivals, assignments, payments, submissions] = await Promise.all([
    query(`SELECT ${sel('call_notes', 'n')}, u.name AS caller_name FROM call_notes n LEFT JOIN users u ON u.id = n.caller_id
            WHERE n.lead_phone = $1 ORDER BY n.created_at`, p),
    query(`SELECT ${sel('calls', 'c')}, u.name AS caller_name FROM calls c LEFT JOIN users u ON u.id = c.caller_id
            WHERE c.lead_phone = $1 ORDER BY c.created_at`, p),
    query(`SELECT ${sel('lead_arrivals', 'a')} FROM lead_arrivals a WHERE a.phone = $1 ORDER BY a.arrived_at`, p),
    query(`SELECT ${sel('lead_assignments', 'x')}, u.name AS caller_name FROM lead_assignments x LEFT JOIN users u ON u.id = x.caller_id
            WHERE x.lead_phone = $1 ORDER BY x.created_at`, p),
    query(`SELECT ${sel('payments', 'pm')} FROM payments pm WHERE right(pm.phone, 10) = $1 ORDER BY pm.created_at`, [phone]),
    query(`SELECT ${sel('submissions', 's')} FROM submissions s WHERE right(s.phone, 10) = $1 ORDER BY s.created_at`, [phone]),
  ])
  res.json({
    lead,
    callNotes: notes.rows, calls: calls.rows, arrivals: arrivals.rows,
    assignments: assignments.rows, payments: payments.rows, submissions: submissions.rows,
  })
}))
