// Pay Support — "Send for verification" from a coach's 1:1 form (the user's call,
// 2026-11-17). The coach asks the Pay Support team to verify an EMI; the request
// lands on Sales → Pay Support, where the team chats with the coach, then taps
// EMI Approved / Denied (each sends a preset message). Both sides can type their
// own messages and files at any time. While the coach keeps the 1:1 form open the
// request shows LIVE (a heartbeat every few seconds; closing the form ends it).
//
// Who answers: the super admin, or anyone who may see Sales (or its Pay Support
// page). Who asks: the coach who raised the request (only their own).
//
// The two tables are created by the FIRST request, not at startup — a local server
// shares the live database, so nothing is created until the feature is used.
import { Router } from 'express'
import multer from 'multer'
import { query } from '../db.js'
import { ah } from '../lib/ah.js'
import { sendPush, usersWithPage } from '../lib/push.js'
import { storeMedia, deleteMedia, serveMedia } from '../lib/storage.js'

export const paySupportRouter = Router()

const MAX_BODY = 2000
const LIVE_SECS = 30                 // a request is live while its coach pinged within this
const MAX_FILES = 10
const MAX_FILE_BYTES = 20 * 1024 * 1024
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_FILE_BYTES, files: MAX_FILES } })
const takeFiles = (req, res, next) => upload.array('files', MAX_FILES)(req, res, (err) => {
  if (!err) return next()
  const msg = err.code === 'LIMIT_FILE_SIZE' ? `A file is bigger than ${MAX_FILE_BYTES / 1024 / 1024} MB`
    : err.code === 'LIMIT_FILE_COUNT' || err.code === 'LIMIT_UNEXPECTED_FILE' ? `Up to ${MAX_FILES} files at a time` : 'Could not read the upload'
  res.status(400).json({ error: msg })
})
const kindOf = (mime) => (/^image\//.test(mime) ? 'image' : /^audio\//.test(mime) ? 'audio' : /^video\//.test(mime) ? 'video' : 'file')
const cleanName = (v) => String(v || 'file').replace(/[\u0000-\u001f\\/]+/g, '_').slice(0, 160) || 'file'
async function saveFiles(files = []) {
  const out = []
  try {
    for (const f of files) {
      const mime = f.mimetype || 'application/octet-stream'
      // 'query' is a private media kind: never served by the public /media route.
      const id = await storeMedia('query', f)
      out.push({ id: Number(id), name: cleanName(f.originalname), mime, size: f.size || f.buffer?.length || 0, kind: kindOf(mime) })
    }
  } catch (e) { await dropFiles(out); throw e }
  return out
}
const dropFiles = (atts) => Promise.all((atts || []).map((a) => deleteMedia(a.id).catch(() => {})))
const cleanBody = (v) => String(v ?? '').replace(/\r\n/g, '\n').trim().slice(0, MAX_BODY)
const MSG_COLS = 'id, request_id, sender, sender_id, sender_name, body, attachments, created_at, kind, v_status, v_decided_by, v_decided_at'

let _ready = null
let _seen = false
function ensureTables() {
  if (!_ready) {
    _ready = query(`CREATE TABLE IF NOT EXISTS pay_support_requests (
        id BIGSERIAL PRIMARY KEY,
        lead_phone TEXT NOT NULL,
        lead_name TEXT NOT NULL DEFAULT '',
        coach_id INT,
        coach_name TEXT NOT NULL DEFAULT '',
        emi_provider TEXT NOT NULL DEFAULT '',
        paid_amount TEXT NOT NULL DEFAULT '',
        payment_date TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'pending',      -- pending | approved | denied
        decided_by TEXT NOT NULL DEFAULT '',
        decided_at TIMESTAMPTZ,
        handler_id INT,                              -- the team member who answered first
        handler_name TEXT NOT NULL DEFAULT '',
        live_at TIMESTAMPTZ,                         -- coach's last heartbeat (form open)
        closed_at TIMESTAMPTZ,                       -- coach closed the form
        team_unread INT NOT NULL DEFAULT 0,
        coach_unread INT NOT NULL DEFAULT 0,
        last_msg_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        created_at TIMESTAMPTZ NOT NULL DEFAULT now() )`)
      .then(() => query(`CREATE TABLE IF NOT EXISTS pay_support_messages (
        id BIGSERIAL PRIMARY KEY,
        request_id BIGINT NOT NULL REFERENCES pay_support_requests(id) ON DELETE CASCADE,
        sender TEXT NOT NULL,                        -- 'coach' | 'team' | 'system'
        sender_id INT,
        sender_name TEXT NOT NULL DEFAULT '',
        body TEXT NOT NULL DEFAULT '',
        attachments JSONB NOT NULL DEFAULT '[]'::jsonb,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now() )`))
      .then(() => query(`CREATE INDEX IF NOT EXISTS pay_support_req_idx ON pay_support_requests (last_msg_at DESC)`))
      .then(() => query(`CREATE INDEX IF NOT EXISTS pay_support_msg_idx ON pay_support_messages (request_id, id)`))
      .then(() => ensureVerifyCols())
      .then(() => { _seen = true })
      .catch((e) => { _ready = null; throw e })
  }
  return _ready
}
// Each "Verification needed" message is a CARD with its own status (the user's call,
// 2026-11-18): kind = 'verify', v_status = pending | approved | denied, decided under
// the card itself. Tables made before this get the columns the first time they're
// seen; their old "Verification needed" messages become cards (the latest one per
// request takes the request's status, earlier ones stay pending).
let _verifyCols = null
function ensureVerifyCols() {
  if (!_verifyCols) {
    _verifyCols = query(`ALTER TABLE pay_support_messages
        ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'msg',
        ADD COLUMN IF NOT EXISTS v_status TEXT,
        ADD COLUMN IF NOT EXISTS v_decided_by TEXT NOT NULL DEFAULT '',
        ADD COLUMN IF NOT EXISTS v_decided_at TIMESTAMPTZ`)
      .then(() => query(`UPDATE pay_support_messages m SET kind = 'verify',
            v_status = CASE WHEN m.id = (SELECT max(x.id) FROM pay_support_messages x
                                          WHERE x.request_id = m.request_id AND x.sender = 'coach' AND x.body LIKE 'Verification needed —%')
                            THEN (SELECT r.status FROM pay_support_requests r WHERE r.id = m.request_id) ELSE 'pending' END
          WHERE m.kind = 'msg' AND m.sender = 'coach' AND m.body LIKE 'Verification needed —%'`))
      .catch((e) => { _verifyCols = null; throw e })
  }
  return _verifyCols
}
async function tablesExist() {
  if (_seen) return true
  const { rows } = await query(`SELECT to_regclass('public.pay_support_messages') IS NOT NULL AS ok`)
  if (rows[0]?.ok === true) { await ensureVerifyCols(); _seen = true }
  return _seen
}

async function whoAmI(req) {
  if (!req.userId) return { id: null, name: 'Super Admin' }
  const { rows: [u] } = await query(`SELECT name FROM users WHERE id = $1`, [req.userId])
  return { id: req.userId, name: u?.name || 'User' }
}
// The Pay Support team: super admin, or anyone with Sales / Sales → Pay Support.
function isTeam(req) {
  if (!req.userId) return req.role === 'admin'
  const p = req.pages
  if (Array.isArray(p)) return p.includes('appointfix') || p.includes('appointfix:paysupport')
  return Boolean(p && ((p.appointfix && p.appointfix.view) || (p['appointfix:paysupport'] && p['appointfix:paysupport'].view)))
}
const mustTeam = (req, res, next) => (isTeam(req) ? next() : res.status(403).json({ error: 'pay support only' }))
const LIVE_SQL = `(r.closed_at IS NULL AND r.live_at IS NOT NULL AND r.live_at > now() - interval '${LIVE_SECS} seconds')`
const REQ_COLS = `r.*, ${LIVE_SQL} AS live`

async function loadReq(id) {
  const { rows: [r] } = await query(`SELECT ${REQ_COLS} FROM pay_support_requests r WHERE r.id = $1`, [id])
  return r || null
}
// May this person read / write this request? Team always; the coach only their own.
const mayUse = (req, r) => isTeam(req) || (req.userId != null && Number(r.coach_id) === Number(req.userId))
const sideOf = (req, r) => (req.userId != null && Number(r.coach_id) === Number(req.userId) ? 'coach' : 'team')

async function addMessage(reqId, { sender, senderId, senderName, body, atts = [], kind = 'msg', vStatus = null }) {
  const { rows: [m] } = await query(
    `INSERT INTO pay_support_messages (request_id, sender, sender_id, sender_name, body, attachments, kind, v_status)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8) RETURNING ${MSG_COLS}`,
    [reqId, sender, senderId, senderName, body, JSON.stringify(atts), kind, vStatus])
  await query(
    `UPDATE pay_support_requests SET last_msg_at = now(),
       team_unread = team_unread + CASE WHEN $2 = 'coach' THEN 1 ELSE 0 END,
       coach_unread = coach_unread + CASE WHEN $2 = 'team' THEN 1 ELSE 0 END
     WHERE id = $1`, [reqId, sender])
  // Desktop / phone notification (lib/push.js, 2026-11-18): a coach's message → the
  // Pay Support team; the team's → that coach. Not awaited — never slows the save.
  notifyPay(reqId, sender, senderName, body, atts).catch(() => {})
  return m
}
async function notifyPay(reqId, sender, senderName, body, atts) {
  const { rows: [r] } = await query(`SELECT coach_id, coach_name, lead_name, lead_phone FROM pay_support_requests WHERE id = $1`, [reqId])
  if (!r) return
  const what = body || (atts.length ? '📷 Photo' : '')
  if (sender === 'coach') {
    sendPush(await usersWithPage(['appointfix', 'appointfix:paysupport']),
      { title: `Pay Support · ${r.coach_name || senderName}`, body: what, open: 'paysupport', tag: `pay-${reqId}` })
  } else if (sender === 'team' && r.coach_id != null) {
    sendPush([r.coach_id], { title: `Payment Helper · ${r.lead_name || r.lead_phone}`, body: what, open: 'appointments', tag: `pay-${reqId}` })
  }
}
const providerLabel = (v) => (String(v || '').trim() ? String(v).trim().replace(/\b\w/g, (c) => c.toUpperCase()) : '—')
const verifyText = (b) => `Verification needed — ${b.name || 'this lead'} (${b.phone}) · EMI via ${providerLabel(b.provider)}`
  + `${b.amount ? ` · ₹${b.amount}` : ''}${b.paymentDate ? ` · paid ${b.paymentDate}` : ''}`

// Coach: send for verification. ONE request per lead per coach (the user's call,
// 2026-11-17 — a second tap must never raise another ticket): sending again reuses
// that request. Same details → nothing new; changed details → a fresh "Verification
// needed" message and the request goes back to pending for a new check.
paySupportRouter.post('/', ah(async (req, res) => {
  const b = req.body || {}
  const phone = String(b.phone || '').trim()
  if (!phone) return res.status(400).json({ error: 'phone required' })
  if (req.userId == null) return res.status(400).json({ error: 'only a coach can send for verification' })
  await ensureTables()
  const me = await whoAmI(req)
  const d = { phone, name: String(b.name || '').trim().slice(0, 120), provider: String(b.provider || '').trim().slice(0, 40),
    amount: String(b.amount || '').trim().slice(0, 20), paymentDate: String(b.paymentDate || '').trim().slice(0, 40) }
  const { rows: [open] } = await query(
    `SELECT * FROM pay_support_requests WHERE lead_phone = $1 AND coach_id = $2 ORDER BY id DESC LIMIT 1`, [phone, req.userId])
  let id
  if (open) {
    id = open.id
    const changed = open.emi_provider !== d.provider || open.paid_amount !== d.amount || open.payment_date !== d.paymentDate
    await query(`UPDATE pay_support_requests SET emi_provider = $2, paid_amount = $3, payment_date = $4, lead_name = $5,
                   status = CASE WHEN $6 THEN 'pending' ELSE status END, live_at = now(), closed_at = NULL WHERE id = $1`,
      [id, d.provider, d.amount, d.paymentDate, d.name || open.lead_name, changed])
    if (changed) await addMessage(id, { sender: 'coach', senderId: me.id, senderName: me.name, body: verifyText(d), kind: 'verify', vStatus: 'pending' })
  } else {
    const { rows: [r] } = await query(
      `INSERT INTO pay_support_requests (lead_phone, lead_name, coach_id, coach_name, emi_provider, paid_amount, payment_date, live_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, now()) RETURNING id`,
      [phone, d.name, req.userId, me.name, d.provider, d.amount, d.paymentDate])
    id = r.id
    await addMessage(id, { sender: 'coach', senderId: me.id, senderName: me.name, body: verifyText(d), kind: 'verify', vStatus: 'pending' })
  }
  const { rows: messages } = await query(`SELECT ${MSG_COLS} FROM pay_support_messages WHERE request_id = $1 ORDER BY id`, [id])
  res.json({ request: await loadReq(id), messages })
}))

// Coach: the latest request for a lead (to reopen its chat with the form).
paySupportRouter.get('/mine', ah(async (req, res) => {
  const phone = String(req.query?.phone || '').trim()
  if (!phone || req.userId == null || !(await tablesExist())) return res.json({ request: null })
  const { rows: [r] } = await query(
    `SELECT ${REQ_COLS} FROM pay_support_requests r WHERE r.lead_phone = $1 AND r.coach_id = $2 ORDER BY r.id DESC LIMIT 1`, [phone, req.userId])
  res.json({ request: r || null })
}))

// Team: every request, newest activity first; live ones on top.
paySupportRouter.get('/', mustTeam, ah(async (req, res) => {
  if (!(await tablesExist())) return res.json({ requests: [], counts: { pending: 0, approved: 0, denied: 0, all: 0, live: 0 } })
  const status = String(req.query?.status || 'all')
  const where = ['pending', 'approved', 'denied'].includes(status) ? `WHERE r.status = $1` : ''
  const { rows } = await query(
    `SELECT ${REQ_COLS},
            (SELECT body FROM pay_support_messages m WHERE m.request_id = r.id ORDER BY m.id DESC LIMIT 1) AS last_body
       FROM pay_support_requests r ${where}
      ORDER BY ${LIVE_SQL} DESC, r.last_msg_at DESC LIMIT 300`, where ? [status] : [])
  const { rows: [c] } = await query(
    `SELECT count(*) FILTER (WHERE status = 'pending')::int AS pending, count(*) FILTER (WHERE status = 'approved')::int AS approved,
            count(*) FILTER (WHERE status = 'denied')::int AS denied, count(*)::int AS "all",
            count(*) FILTER (WHERE ${LIVE_SQL.replace(/r\./g, '')})::int AS live
       FROM pay_support_requests`)
  res.json({ requests: rows, counts: c })
}))

// One request + its messages (team or its coach). Opening it clears that side's unread.
paySupportRouter.get('/:id(\\d+)', ah(async (req, res) => {
  if (!(await tablesExist())) return res.status(404).json({ error: 'not found' })
  const r = await loadReq(Number(req.params.id))
  if (!r || !mayUse(req, r)) return res.status(404).json({ error: 'not found' })
  const side = sideOf(req, r)
  await query(`UPDATE pay_support_requests SET ${side === 'coach' ? 'coach_unread' : 'team_unread'} = 0 WHERE id = $1`, [r.id])
  const { rows: messages } = await query(`SELECT ${MSG_COLS} FROM pay_support_messages WHERE request_id = $1 ORDER BY id`, [r.id])
  res.json({ request: r, messages, side })
}))

// A message (words and/or files) from either side. A team member's first reply makes
// them the request's handler (the coach's mic then calls them).
paySupportRouter.post('/:id(\\d+)/messages', takeFiles, ah(async (req, res) => {
  if (!(await tablesExist())) return res.status(404).json({ error: 'not found' })
  const r = await loadReq(Number(req.params.id))
  if (!r || !mayUse(req, r)) return res.status(404).json({ error: 'not found' })
  const body = cleanBody(req.body?.body)
  const files = req.files || []
  if (!body && !files.length) return res.status(400).json({ error: 'empty message' })
  // Images only in this chat (the user's call, 2026-11-17) — no other files, no voice notes.
  if (files.some((f) => !/^image\//.test(f.mimetype || ''))) return res.status(400).json({ error: 'Only images can be sent here.' })
  const me = await whoAmI(req)
  const side = sideOf(req, r)
  const atts = await saveFiles(files)
  try {
    const m = await addMessage(r.id, { sender: side, senderId: me.id, senderName: me.name, body, atts })
    if (side === 'team' && r.handler_id == null && !r.handler_name) {
      await query(`UPDATE pay_support_requests SET handler_id = $2, handler_name = $3 WHERE id = $1`, [r.id, me.id, me.name])
    }
    res.json({ ok: true, message: m })
  } catch (e) { await dropFiles(atts); throw e }
}))

// Team: EMI Approved / Denied UNDER one verification card (2026-11-18). The card keeps
// its own status (an earlier card stays as a record when a new payment is sent); the
// request's status follows its LATEST card. One short message goes only when the
// card's status changes; tapping its current status again does nothing.
const PRESET = { approved: 'EMI approved', denied: 'EMI denied' }
paySupportRouter.post('/messages/:mid(\\d+)/decision', mustTeam, ah(async (req, res) => {
  const decision = req.body?.decision
  if (!PRESET[decision]) return res.status(400).json({ error: 'bad decision' })
  if (!(await tablesExist())) return res.status(404).json({ error: 'not found' })
  const { rows: [card] } = await query(`SELECT ${MSG_COLS} FROM pay_support_messages WHERE id = $1 AND kind = 'verify'`, [Number(req.params.mid)])
  if (!card) return res.status(404).json({ error: 'not a verification' })
  if (card.v_status === decision) return res.json({ ok: true, unchanged: true, message: null, card, request: await loadReq(card.request_id) })
  const me = await whoAmI(req)
  const { rows: [upd] } = await query(
    `UPDATE pay_support_messages SET v_status = $2, v_decided_by = $3, v_decided_at = now() WHERE id = $1 RETURNING ${MSG_COLS}`,
    [card.id, decision, me.name])
  await query(`UPDATE pay_support_requests r SET
                 status = COALESCE((SELECT v_status FROM pay_support_messages x WHERE x.request_id = r.id AND x.kind = 'verify' ORDER BY x.id DESC LIMIT 1), r.status),
                 decided_by = $2, decided_at = now(),
                 handler_id = COALESCE(handler_id, $3), handler_name = CASE WHEN handler_name = '' THEN $2 ELSE handler_name END
               WHERE r.id = $1`, [card.request_id, me.name, me.id])
  const m = await addMessage(card.request_id, { sender: 'team', senderId: me.id, senderName: me.name, body: PRESET[decision] })
  res.json({ ok: true, message: m, card: upd, request: await loadReq(card.request_id) })
}))

// Coach: heartbeat while the 1:1 form is open (keeps the request LIVE); close ends it.
paySupportRouter.post('/:id(\\d+)/live', ah(async (req, res) => {
  if (!(await tablesExist())) return res.status(404).json({ error: 'not found' })
  const { rowCount } = await query(`UPDATE pay_support_requests SET live_at = now(), closed_at = NULL WHERE id = $1 AND coach_id = $2`,
    [Number(req.params.id), req.userId])
  res.json({ ok: rowCount > 0 })
}))
paySupportRouter.post('/:id(\\d+)/close', ah(async (req, res) => {
  if (!(await tablesExist())) return res.status(404).json({ error: 'not found' })
  await query(`UPDATE pay_support_requests SET closed_at = now() WHERE id = $1 AND coach_id = $2`, [Number(req.params.id), req.userId])
  res.json({ ok: true })
}))

// One attachment's bytes — for the request's coach or the team.
paySupportRouter.get('/files/:fid(\\d+)', ah(async (req, res) => {
  if (!(await tablesExist())) return res.status(404).end()
  const fid = Number(req.params.fid)
  const { rows: [r] } = await query(
    `SELECT q.coach_id, a->>'name' AS name FROM pay_support_messages m JOIN pay_support_requests q ON q.id = m.request_id,
            jsonb_array_elements(m.attachments) a
      WHERE m.attachments @> $1::jsonb AND (a->>'id')::bigint = $2 LIMIT 1`, [JSON.stringify([{ id: fid }]), fid])
  if (!r || !mayUse(req, r)) return res.status(404).end()
  res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(r.name || 'file')}`)
  res.setHeader('Cache-Control', 'private, max-age=3600')
  req.params.id = String(fid)
  return serveMedia(req, res, { allowPrivate: true })
}))
