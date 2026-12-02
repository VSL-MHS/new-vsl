// Query — every signed-in user (admin, manager, setter, health coach) can raise a
// query from their own Query page, a WhatsApp-style chat. Each query is a ticket
// the developer answers on Developer → Query, then marks Resolved and Closed.
//
//   status: open → resolved → closed      (a developer can reopen either)
//
// Who is "the developer": anyone who may open the Developer page — the super
// admin, or a user granted the Audit Logs page (same gate as Audit Logs).
//
// The two tables are created by the FIRST query sent, not at startup: a local
// server shares the live database, so nothing is created until the feature is
// used. Reads never create them (before the first query there is nothing to read).
import { Router } from 'express'
import multer from 'multer'
import { query, pool } from '../db.js'
import { ah } from '../lib/ah.js'
import { canViewAudit } from '../lib/audit.js'
import { sendPush, usersWithPage } from '../lib/push.js'
import { storeMedia, deleteMedia, serveMedia } from '../lib/storage.js'

export const queriesRouter = Router()

const MAX_BODY = 2000
const STATUSES = ['open', 'resolved', 'closed']

// ATTACHMENTS — files, pasted screenshots and voice notes ride on a message as
// [{ id, name, mime, size, kind }] in query_messages.attachments. The bytes live
// in the shared media store (S3 on the servers, the media table locally) under
// kind 'query'; the public /media/:id route refuses that kind, so a query file is
// only ever served by GET /queries/files/:id below, to its asker or a developer.
const MAX_FILES = 10
const MAX_FILE_BYTES = 20 * 1024 * 1024
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_FILE_BYTES, files: MAX_FILES } })
// multer's own errors (too big, too many) as a plain 400 the chat can show.
const takeFiles = (req, res, next) => upload.array('files', MAX_FILES)(req, res, (err) => {
  if (!err) return next()
  const msg = err.code === 'LIMIT_FILE_SIZE' ? `A file is bigger than ${MAX_FILE_BYTES / 1024 / 1024} MB`
    : err.code === 'LIMIT_FILE_COUNT' || err.code === 'LIMIT_UNEXPECTED_FILE' ? `Up to ${MAX_FILES} files at a time` : 'Could not read the upload'
  res.status(400).json({ error: msg })
})
const kindOf = (mime) => (/^image\//.test(mime) ? 'image' : /^audio\//.test(mime) ? 'audio' : /^video\//.test(mime) ? 'video' : 'file')
const cleanName = (v) => String(v || 'file').replace(/[\u0000-\u001f\\/]+/g, '_').slice(0, 160) || 'file'
// Save the request's files; returns the attachment list (and the media ids, to undo on failure).
async function saveFiles(files = []) {
  const out = []
  try {
    for (const f of files) {
      const mime = f.mimetype || 'application/octet-stream'
      const id = await storeMedia('query', f)
      out.push({ id: Number(id), name: cleanName(f.originalname), mime, size: f.size || f.buffer?.length || 0, kind: kindOf(mime) })
    }
  } catch (e) {
    await dropFiles(out)
    throw e
  }
  return out
}
const dropFiles = (atts) => Promise.all((atts || []).map((a) => deleteMedia(a.id).catch(() => {})))
// What a message with no words says in lists and as a new query's subject.
const attSummary = (atts) => (!atts.length ? '' : atts.length > 1 ? `📎 ${atts.length} files`
  : atts[0].kind === 'audio' ? '🎤 Voice message' : atts[0].kind === 'image' ? '📷 Photo' : `📎 ${atts[0].name}`)
const MSG_COLS = 'id, query_id, sender, sender_name, body, attachments, created_at'

let _ready = null
let _seen = false
function ensureQueries() {
  if (!_ready) {
    _ready = query(`CREATE TABLE IF NOT EXISTS queries (
        id BIGSERIAL PRIMARY KEY,
        author_id INT,
        author_name TEXT NOT NULL DEFAULT '',
        author_role TEXT NOT NULL DEFAULT '',
        subject TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'open',
        resolved_at TIMESTAMPTZ,
        resolved_by TEXT NOT NULL DEFAULT '',
        closed_at TIMESTAMPTZ,
        closed_by TEXT NOT NULL DEFAULT '',
        last_msg_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        dev_unread INT NOT NULL DEFAULT 0,
        user_unread INT NOT NULL DEFAULT 0,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now() )`)
      .then(() => query(`CREATE TABLE IF NOT EXISTS query_messages (
        id BIGSERIAL PRIMARY KEY,
        query_id BIGINT NOT NULL REFERENCES queries(id) ON DELETE CASCADE,
        sender TEXT NOT NULL,              -- 'user' | 'developer' | 'system'
        sender_name TEXT NOT NULL DEFAULT '',
        body TEXT NOT NULL,
        attachments JSONB NOT NULL DEFAULT '[]'::jsonb,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now() )`))
      .then(() => ensureAttachCol())
      .then(() => query(`CREATE INDEX IF NOT EXISTS queries_author_idx ON queries (author_id, created_at DESC)`))
      .then(() => query(`CREATE INDEX IF NOT EXISTS queries_status_idx ON queries (status, last_msg_at DESC)`))
      .then(() => query(`CREATE INDEX IF NOT EXISTS query_messages_q_idx ON query_messages (query_id, id)`))
      .then(() => { _seen = true })
      .catch((e) => { _ready = null; throw e })
  }
  return _ready
}
// Tables made before attachments existed get the column the first time they are seen.
let _attach = null
function ensureAttachCol() {
  if (!_attach) {
    _attach = query(`ALTER TABLE query_messages ADD COLUMN IF NOT EXISTS attachments JSONB NOT NULL DEFAULT '[]'::jsonb`)
      .catch((e) => { _attach = null; throw e })
  }
  return _attach
}
async function queriesExist() {
  if (_seen) return true
  const { rows } = await query(`SELECT to_regclass('public.query_messages') IS NOT NULL AS ok`)
  if (rows[0]?.ok === true) { await ensureAttachCol(); _seen = true }
  return _seen
}

// The signed-in person. The super admin has no user id; their queries are the
// ones with author_id NULL.
async function whoAmI(req) {
  if (!req.userId) return { id: null, name: 'Super Admin', role: 'super_admin' }
  const { rows: [u] } = await query(`SELECT name, role FROM users WHERE id = $1`, [req.userId])
  return { id: req.userId, name: u?.name || 'User', role: u?.role || '' }
}
const mineSql = (alias = '') => `${alias}author_id IS NOT DISTINCT FROM $1`
const isDev = (req) => canViewAudit(req)
const mustDev = (req, res, next) => (isDev(req) ? next() : res.status(403).json({ error: 'developer only' }))
const cleanBody = (v) => String(v ?? '').replace(/\r\n/g, '\n').trim().slice(0, MAX_BODY)

/**
 * Where a user's new chat message goes.
 * `latest` = that user's newest query ({ id, status }) or null when they have none.
 * Return { action: 'append', reopen } to add the message to `latest`
 * (reopen = set it back to 'open'), or { action: 'new' } to start a new query.
 */
export function routeUserMessage(latest) {
  // Review note: this is the default rule — review it and change it if the team
  // wants something else (e.g. a resolved query should start a NEW ticket).
  if (!latest || latest.status === 'closed') return { action: 'new' }
  return { action: 'append', reopen: latest.status === 'resolved' }
}

// ---------------- the user's own chat ----------------

// Every message of every query this user raised, oldest first, plus the queries.
queriesRouter.get('/mine', ah(async (req, res) => {
  if (!(await queriesExist())) return res.json({ queries: [], messages: [] })
  const me = await whoAmI(req)
  const { rows: queries } = await query(
    `SELECT id, subject, status, created_at, resolved_at, resolved_by, closed_at, closed_by, last_msg_at, user_unread
       FROM queries WHERE ${mineSql()} ORDER BY created_at DESC LIMIT 200`, [me.id])
  const ids = queries.map((q) => q.id)
  const { rows: messages } = ids.length ? await query(
    `SELECT ${MSG_COLS} FROM query_messages
      WHERE query_id = ANY($1::bigint[]) ORDER BY id`, [ids]) : { rows: [] }
  // Opening the chat reads every developer reply.
  if (queries.some((q) => q.user_unread > 0)) {
    await query(`UPDATE queries SET user_unread = 0 WHERE ${mineSql()} AND user_unread > 0`, [me.id])
  }
  res.json({ queries, messages })
}))

// How many developer replies this user has not read (for a menu badge).
queriesRouter.get('/mine/unread', ah(async (req, res) => {
  if (!(await queriesExist())) return res.json({ unread: 0 })
  const me = await whoAmI(req)
  const { rows: [r] } = await query(`SELECT COALESCE(SUM(user_unread), 0)::int AS n FROM queries WHERE ${mineSql()}`, [me.id])
  res.json({ unread: r.n })
}))

// The user sends a message (words and/or files). It goes to the query they have
// open (queryId — a resolved one reopens, a closed one can't take more), to a new
// query (newQuery=1), or — when neither is given — by routeUserMessage below.
// JSON or multipart (files[] + body, queryId, newQuery as fields).
queriesRouter.post('/mine', takeFiles, ah(async (req, res) => {
  const body = cleanBody(req.body?.body)
  const files = req.files || []
  if (!body && !files.length) return res.status(400).json({ error: 'type a message or add a file' })
  const wantId = /^\d{1,15}$/.test(String(req.body?.queryId || '')) ? String(req.body.queryId) : null
  const wantNew = ['1', 'true', true].includes(req.body?.newQuery)
  const me = await whoAmI(req)
  await ensureQueries()
  const atts = await saveFiles(files)
  const text = body || ''
  const subject = (body.split('\n')[0] || attSummary(atts)).slice(0, 140)
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    // One sender at a time per user, so two quick sends can't both open a ticket.
    // (A row lock can't do this: before the first query there is no row to lock.)
    await client.query(`SELECT pg_advisory_xact_lock(hashtext('vsl-query:' || COALESCE($1::text, 'super')))`, [me.id])
    let latest
    let route
    if (wantId) {
      ;({ rows: [latest] } = await client.query(`SELECT id, status FROM queries WHERE id = $2 AND ${mineSql()}`, [me.id, wantId]))
      if (!latest) { const e = new Error('not found'); e.http = 404; throw e }
      if (latest.status === 'closed') { const e = new Error('This query is closed — start a new query'); e.http = 409; throw e }
      route = { action: 'append', reopen: latest.status === 'resolved' }
    } else if (wantNew) {
      latest = null
      route = { action: 'new' }
    } else {
      ;({ rows: [latest] } = await client.query(
        `SELECT id, status FROM queries WHERE ${mineSql()} ORDER BY created_at DESC, id DESC LIMIT 1`, [me.id]))
      route = routeUserMessage(latest || null)
    }
    let id
    let created = false
    if (route.action === 'append' && latest) {
      id = latest.id
      if (route.reopen && latest.status !== 'open') {
        await client.query(`UPDATE queries SET status = 'open', resolved_at = NULL, resolved_by = '', closed_at = NULL, closed_by = '' WHERE id = $1`, [id])
        await client.query(`INSERT INTO query_messages (query_id, sender, sender_name, body) VALUES ($1, 'system', $2, $3)`,
          [id, me.name, `Reopened by ${me.name}`])
      }
    } else {
      const { rows: [q] } = await client.query(
        `INSERT INTO queries (author_id, author_name, author_role, subject) VALUES ($1, $2, $3, $4) RETURNING id`,
        [me.id, me.name, me.role, subject])
      id = q.id
      created = true
    }
    const { rows: [m] } = await client.query(
      `INSERT INTO query_messages (query_id, sender, sender_name, body, attachments) VALUES ($1, 'user', $2, $3, $4::jsonb)
        RETURNING ${MSG_COLS}`, [id, me.name, text, JSON.stringify(atts)])
    await client.query(`UPDATE queries SET last_msg_at = now(), dev_unread = dev_unread + 1 WHERE id = $1`, [id])
    await client.query('COMMIT')
    res.json({ ok: true, created, queryId: id, message: m })
    // Desktop / phone notification to the developers (lib/push.js, 2026-11-18).
    usersWithPage(['auditlogs']).then((devs) => sendPush(devs.filter((d) => d !== (me.id ?? 0)),
      { title: `Query · ${me.name}`, body: text || '📎 File', open: 'query-desk', tag: `query-${id}` })).catch(() => {})
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {})
    await dropFiles(atts)
    if (e.http) return res.status(e.http).json({ error: e.message })
    throw e
  } finally {
    client.release()
  }
}))

// ---------------- Developer → Query ----------------

// Every query, newest activity first, with per-status counts for the tabs.
queriesRouter.get('/', mustDev, ah(async (req, res) => {
  if (!(await queriesExist())) return res.json({ queries: [], counts: { open: 0, resolved: 0, closed: 0, all: 0 }, unread: 0 })
  const status = STATUSES.includes(req.query.status) ? req.query.status : ''
  const q = String(req.query.q || '').trim()
  const args = []
  const where = []
  if (status) { args.push(status); where.push(`q.status = $${args.length}`) }
  if (q) {
    args.push(`%${q.replace(/[%_\\]/g, (c) => `\\${c}`)}%`)
    const n = `$${args.length}`
    const idMatch = /^#?\d{1,12}$/.test(q) ? `OR q.id = ${Number(q.replace('#', ''))}` : ''   // "#12" finds query 12
    where.push(`(q.author_name ILIKE ${n} OR q.subject ILIKE ${n} ${idMatch}
      OR EXISTS (SELECT 1 FROM query_messages m WHERE m.query_id = q.id AND m.body ILIKE ${n}))`)
  }
  const [{ rows }, { rows: [c] }] = await Promise.all([
    query(`SELECT q.id, q.author_id, q.author_name, q.author_role, q.subject, q.status, q.created_at, q.resolved_at,
                  q.resolved_by, q.closed_at, q.closed_by, q.last_msg_at, q.dev_unread,
                  (SELECT COUNT(*)::int FROM query_messages m WHERE m.query_id = q.id AND m.sender <> 'system') AS msg_count,
                  (SELECT COALESCE(NULLIF(m.body, ''), CASE WHEN jsonb_array_length(m.attachments) > 1 THEN '📎 ' || jsonb_array_length(m.attachments) || ' files'
                     WHEN m.attachments->0->>'kind' = 'audio' THEN '🎤 Voice message' WHEN m.attachments->0->>'kind' = 'image' THEN '📷 Photo'
                     ELSE '📎 ' || COALESCE(m.attachments->0->>'name', 'File') END)
                     FROM query_messages m WHERE m.query_id = q.id AND m.sender <> 'system' ORDER BY m.id DESC LIMIT 1) AS last_body
             FROM queries q ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
            ORDER BY (q.status = 'open') DESC, q.last_msg_at DESC LIMIT 500`, args),
    query(`SELECT COUNT(*) FILTER (WHERE status = 'open')::int AS open,
                  COUNT(*) FILTER (WHERE status = 'resolved')::int AS resolved,
                  COUNT(*) FILTER (WHERE status = 'closed')::int AS closed,
                  COUNT(*)::int AS all, COALESCE(SUM(dev_unread), 0)::int AS unread FROM queries`),
  ])
  const { unread, ...counts } = c
  res.json({ queries: rows, counts, unread })
}))

// One query with its whole conversation. Opening it reads the user's messages.
queriesRouter.get('/:id(\\d+)', mustDev, ah(async (req, res) => {
  if (!(await queriesExist())) return res.status(404).json({ error: 'not found' })
  const id = Number(req.params.id)
  const { rows: [q] } = await query(`SELECT * FROM queries WHERE id = $1`, [id])
  if (!q) return res.status(404).json({ error: 'not found' })
  const { rows: messages } = await query(
    `SELECT ${MSG_COLS} FROM query_messages WHERE query_id = $1 ORDER BY id`, [id])
  if (q.dev_unread > 0) await query(`UPDATE queries SET dev_unread = 0 WHERE id = $1`, [id])
  res.json({ query: { ...q, dev_unread: 0 }, messages })
}))

// The developer answers. A closed query can't be answered — reopen it first.
queriesRouter.post('/:id(\\d+)/reply', mustDev, takeFiles, ah(async (req, res) => {
  if (!(await queriesExist())) return res.status(404).json({ error: 'not found' })
  const body = cleanBody(req.body?.body)
  const files = req.files || []
  if (!body && !files.length) return res.status(400).json({ error: 'type a reply or add a file' })
  const id = Number(req.params.id)
  const me = await whoAmI(req)
  const { rows: [open] } = await query(`SELECT id FROM queries WHERE id = $1 AND status <> 'closed'`, [id])
  if (!open) return res.status(409).json({ error: 'query is closed — reopen it to reply' })
  const atts = await saveFiles(files)
  try {
    await query(`UPDATE queries SET last_msg_at = now(), user_unread = user_unread + 1 WHERE id = $1`, [id])
    const { rows: [m] } = await query(
      `INSERT INTO query_messages (query_id, sender, sender_name, body, attachments) VALUES ($1, 'developer', $2, $3, $4::jsonb)
        RETURNING ${MSG_COLS}`, [id, me.name, body || '', JSON.stringify(atts)])
    res.json({ ok: true, message: m })
    // …and the developer's reply to the person who asked (author NULL = super admin = 0).
    query(`SELECT author_id FROM queries WHERE id = $1`, [id]).then(({ rows: [q] }) => {
      if (q) sendPush([q.author_id ?? 0], { title: `Query reply · ${me.name}`, body: body || '📎 File', open: 'query', tag: `query-${id}` })
    }).catch(() => {})
  } catch (e) {
    await dropFiles(atts)
    throw e
  }
}))

// One attachment's bytes — only for the user who asked the query, or a developer.
queriesRouter.get('/files/:fid(\\d+)', ah(async (req, res) => {
  if (!(await queriesExist())) return res.status(404).end()
  const fid = Number(req.params.fid)
  const { rows: [r] } = await query(
    `SELECT q.author_id, a->>'name' AS name FROM query_messages m JOIN queries q ON q.id = m.query_id,
            jsonb_array_elements(m.attachments) a
      WHERE m.attachments @> $1::jsonb AND (a->>'id')::bigint = $2 LIMIT 1`, [JSON.stringify([{ id: fid }]), fid])
  if (!r) return res.status(404).end()
  const me = await whoAmI(req)
  const mine = String(r.author_id ?? '') === String(me.id ?? '')   // the super admin's own are author NULL
  if (!mine && !isDev(req)) return res.status(403).end()
  res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(r.name || 'file')}`)
  res.setHeader('Cache-Control', 'private, max-age=3600')
  req.params.id = String(fid)
  return serveMedia(req, res, { allowPrivate: true })
}))

// Resolve, close or reopen. Each change leaves a line in the chat for the user.
queriesRouter.post('/:id(\\d+)/status', mustDev, ah(async (req, res) => {
  if (!(await queriesExist())) return res.status(404).json({ error: 'not found' })
  const status = req.body?.status
  if (!STATUSES.includes(status)) return res.status(400).json({ error: 'bad status' })
  const id = Number(req.params.id)
  const me = await whoAmI(req)
  const set = status === 'resolved'
    ? `status = 'resolved', resolved_at = now(), resolved_by = $3, closed_at = NULL, closed_by = ''`
    : status === 'closed'
      ? `status = 'closed', closed_at = now(), closed_by = $3, resolved_at = COALESCE(resolved_at, now()), resolved_by = COALESCE(NULLIF(resolved_by, ''), $3)`
      : `status = 'open', resolved_at = NULL, resolved_by = '', closed_at = NULL, closed_by = ''`
  const { rows: [q] } = await query(
    `UPDATE queries SET ${set}, last_msg_at = now(), user_unread = user_unread + 1
      WHERE id = $1 AND status <> $2 RETURNING id, status, resolved_at, resolved_by, closed_at, closed_by`,
    // Reopen doesn't use the name ($3) — Postgres rejects a parameter it can't type.
    status === 'open' ? [id, status] : [id, status, me.name])
  if (!q) return res.status(409).json({ error: `already ${status}` })
  const line = status === 'resolved' ? `Marked resolved by ${me.name}`
    : status === 'closed' ? `Closed by ${me.name}` : `Reopened by ${me.name}`
  await query(`INSERT INTO query_messages (query_id, sender, sender_name, body) VALUES ($1, 'system', $2, $3)`, [id, me.name, line])
  res.json({ ok: true, query: q })
}))
