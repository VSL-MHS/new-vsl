// Team chat (the user's call, 2026-11-16): the app's own WhatsApp-style chat for
// everyone who signs in — one-to-one chats and groups, with files, read ticks and
// unread counts. Opened from the message icon in the top bar.
//
//   chat_rooms     one row per chat: kind 'direct' (two people, direct_key
//                  "<low id>:<high id>" keeps it unique) or 'group' (named).
//   chat_members   who is in a room, group admins, and how far each has read.
//   chat_messages  the messages; kind 'system' = "Priya added Ravi" lines.
//
// The super admin has no users row; inside chat they are person 0 ("Super Admin").
// Tables are created on the first write; reads check they exist first, so just
// opening the chat never changes the database.
import { Router } from 'express'
import { sendPush } from '../lib/push.js'
import multer from 'multer'
import { query, pool } from '../db.js'
import { ah } from '../lib/ah.js'
import { storeMedia, deleteMedia, serveMedia } from '../lib/storage.js'
import { publish, issueTicket } from '../lib/realtime.js'

export const chatRouter = Router()

const MAX_BODY = 4000
const MAX_GROUP_NAME = 60
const MAX_FILES = 10
const MAX_FILE_BYTES = 25 * 1024 * 1024
const SUPER = { id: 0, name: 'Super Admin', role: 'super_admin', photo: null }

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_FILE_BYTES, files: MAX_FILES } })
const takeFiles = (req, res, next) => upload.array('files', MAX_FILES)(req, res, (err) => {
  if (!err) return next()
  const msg = err.code === 'LIMIT_FILE_SIZE' ? `A file is bigger than ${MAX_FILE_BYTES / 1024 / 1024} MB`
    : err.code === 'LIMIT_FILE_COUNT' || err.code === 'LIMIT_UNEXPECTED_FILE' ? `Up to ${MAX_FILES} files at a time` : 'Could not read the upload'
  res.status(400).json({ error: msg })
})
const kindOf = (mime) => (/^image\//.test(mime) ? 'image' : /^audio\//.test(mime) ? 'audio' : /^video\//.test(mime) ? 'video' : 'file')
const cleanName = (v) => String(v || 'file').replace(/[\u0000-\u001f\\/]+/g, '_').slice(0, 160) || 'file'
const cleanBody = (v) => String(v ?? '').replace(/\r\n/g, '\n').trim().slice(0, MAX_BODY)
async function saveFiles(files = []) {
  const out = []
  try {
    for (const f of files) {
      const mime = f.mimetype || 'application/octet-stream'
      const id = await storeMedia('chat', f)
      out.push({ id: Number(id), name: cleanName(f.originalname), mime, size: f.size || f.buffer?.length || 0, kind: kindOf(mime) })
    }
  } catch (e) { await dropFiles(out); throw e }
  return out
}
const dropFiles = (atts) => Promise.all((atts || []).map((a) => deleteMedia(a.id).catch(() => {})))

// ---- tables -------------------------------------------------------------
let _ready = null
function ensureChat() {
  if (!_ready) {
    _ready = query(`CREATE TABLE IF NOT EXISTS chat_rooms (
        id          BIGSERIAL PRIMARY KEY,
        kind        TEXT NOT NULL CHECK (kind IN ('direct', 'group')),
        name        TEXT,
        direct_key  TEXT UNIQUE,
        created_by  INTEGER,
        created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
        last_msg_at TIMESTAMPTZ NOT NULL DEFAULT now())`)
      .then(() => query(`CREATE TABLE IF NOT EXISTS chat_members (
        room_id      BIGINT NOT NULL REFERENCES chat_rooms(id) ON DELETE CASCADE,
        user_id      INTEGER NOT NULL,
        is_admin     BOOLEAN NOT NULL DEFAULT false,
        joined_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
        last_read_id BIGINT NOT NULL DEFAULT 0,
        PRIMARY KEY (room_id, user_id))`))
      .then(() => query(`CREATE INDEX IF NOT EXISTS chat_members_user_idx ON chat_members (user_id)`))
      .then(() => query(`CREATE TABLE IF NOT EXISTS chat_messages (
        id          BIGSERIAL PRIMARY KEY,
        room_id     BIGINT NOT NULL REFERENCES chat_rooms(id) ON DELETE CASCADE,
        sender_id   INTEGER,
        kind        TEXT NOT NULL DEFAULT 'text',
        body        TEXT NOT NULL DEFAULT '',
        attachments JSONB NOT NULL DEFAULT '[]'::jsonb,
        created_at  TIMESTAMPTZ NOT NULL DEFAULT now())`))
      .then(() => query(`CREATE INDEX IF NOT EXISTS chat_messages_room_idx ON chat_messages (room_id, id)`))
      .catch((e) => { _ready = null; throw e })
  }
  return _ready
}
let _seen = false
async function chatExists() {
  if (_seen) return true
  const { rows } = await query(`SELECT to_regclass('public.chat_messages') IS NOT NULL AS ok`)
  _seen = rows[0]?.ok === true
  return _seen
}

// ---- who ------------------------------------------------------------------
const meId = (req) => (req.userId ? Number(req.userId) : 0)
// Names / roles / photos for a set of chat person ids (0 = the super admin).
async function peopleById(ids) {
  const want = [...new Set(ids.map(Number))]
  const out = new Map()
  if (want.includes(0)) out.set(0, SUPER)
  const real = want.filter((x) => x > 0)
  if (real.length) {
    const { rows } = await query(`SELECT id, name, role, COALESCE(photo_square, photo) AS photo, enabled IS NOT FALSE AS enabled FROM users WHERE id = ANY($1::int[])`, [real])
    for (const r of rows) out.set(r.id, { id: r.id, name: r.name || 'User', role: r.role || '', photo: r.photo || null, enabled: r.enabled })
  }
  return out
}
const nameOf = (people, id) => people.get(Number(id))?.name || 'Someone'
// Ids that really exist (switched-on users, or 0).
async function validPeople(ids) {
  const want = [...new Set((Array.isArray(ids) ? ids : []).map(Number).filter((x) => Number.isInteger(x) && x >= 0))]
  const real = want.filter((x) => x > 0)
  const ok = new Set(want.includes(0) ? [0] : [])
  if (real.length) {
    const { rows } = await query(`SELECT id FROM users WHERE id = ANY($1::int[]) AND enabled IS NOT FALSE`, [real])
    for (const r of rows) ok.add(r.id)
  }
  return [...ok]
}
// The caller's membership of a room (null when not a member).
async function membership(roomId, me) {
  const { rows: [m] } = await query(
    `SELECT r.id, r.kind, r.name, r.created_by, m.is_admin, m.last_read_id
       FROM chat_rooms r JOIN chat_members m ON m.room_id = r.id AND m.user_id = $2 WHERE r.id = $1`, [roomId, me])
  return m || null
}
const roomIdOf = (req) => Number(req.params.id)
async function sysMsg(client, roomId, body) {
  await client.query(`INSERT INTO chat_messages (room_id, sender_id, kind, body) VALUES ($1, NULL, 'system', $2)`, [roomId, body])
  await client.query(`UPDATE chat_rooms SET last_msg_at = now() WHERE id = $1`, [roomId])
}
// What a message shows in the chat list.
const preview = (m) => (m.body ? m.body.slice(0, 120) : !m.attachments?.length ? ''
  : m.attachments.length > 1 ? `📎 ${m.attachments.length} files` : m.attachments[0].kind === 'audio' ? '🎤 Voice message'
    : m.attachments[0].kind === 'image' ? '📷 Photo' : m.attachments[0].kind === 'video' ? '🎬 Video' : `📎 ${m.attachments[0].name}`)

// ---- people you can chat with ---------------------------------------------
chatRouter.get('/people', ah(async (req, res) => {
  const me = meId(req)
  const { rows } = await query(
    `SELECT id, name, role, COALESCE(photo_square, photo) AS photo FROM users
      WHERE enabled IS NOT FALSE AND id <> $1 ORDER BY lower(name)`, [me])
  const people = rows.map((r) => ({ id: r.id, name: r.name || 'User', role: r.role || '', photo: r.photo || null }))
  if (me !== 0) people.unshift(SUPER)
  res.json({ me, people })
}))

// ---- my chats ---------------------------------------------------------------
chatRouter.get('/rooms', ah(async (req, res) => {
  const me = meId(req)
  if (!(await chatExists())) return res.json({ me, rooms: [] })
  const { rows } = await query(
    `SELECT r.id, r.kind, r.name, r.last_msg_at, m.last_read_id,
            (SELECT array_agg(o.user_id) FROM chat_members o WHERE o.room_id = r.id) AS member_ids,
            (SELECT row_to_json(x) FROM (SELECT lm.id, lm.sender_id, lm.kind, lm.body, lm.attachments, lm.created_at
               FROM chat_messages lm WHERE lm.room_id = r.id ORDER BY lm.id DESC LIMIT 1) x) AS last,
            (SELECT count(*)::int FROM chat_messages u WHERE u.room_id = r.id AND u.id > m.last_read_id
               AND u.sender_id IS DISTINCT FROM $1 AND u.kind <> 'system') AS unread
       FROM chat_rooms r JOIN chat_members m ON m.room_id = r.id AND m.user_id = $1
      ORDER BY r.last_msg_at DESC LIMIT 300`, [me])
  const people = await peopleById(rows.flatMap((r) => [...(r.member_ids || []), r.last?.sender_id ?? 0]))
  res.json({
    me,
    rooms: rows.map((r) => {
      const other = r.kind === 'direct' ? (r.member_ids || []).find((x) => Number(x) !== me) ?? me : null
      const op = other != null ? people.get(Number(other)) : null
      return {
        id: r.id, kind: r.kind,
        name: r.kind === 'group' ? (r.name || 'Group') : (op?.name || 'Someone'),
        photo: op?.photo || null, role: op?.role || '', otherId: other,
        members: (r.member_ids || []).length,
        unread: r.unread || 0,
        lastAt: r.last?.created_at || r.last_msg_at,
        last: r.last ? {
          text: preview(r.last), system: r.last.kind === 'system', mine: r.last.sender_id === me,
          sender: r.last.sender_id == null ? '' : nameOf(people, r.last.sender_id),
        } : null,
      }
    }),
  })
}))

// Total unread, for the top-bar badge.
chatRouter.get('/unread', ah(async (req, res) => {
  const me = meId(req)
  if (!(await chatExists())) return res.json({ unread: 0 })
  const { rows: [r] } = await query(
    `SELECT count(*)::int AS n FROM chat_messages c JOIN chat_members m ON m.room_id = c.room_id AND m.user_id = $1
      WHERE c.id > m.last_read_id AND c.sender_id IS DISTINCT FROM $1 AND c.kind <> 'system'`, [me])
  res.json({ unread: r?.n || 0 })
}))

// ---- start a one-to-one chat (or open the existing one) ---------------------
chatRouter.post('/direct', ah(async (req, res) => {
  const me = meId(req)
  const other = Number(req.body?.userId)
  if (!Number.isInteger(other) || other < 0 || other === me) return res.status(400).json({ error: 'pick someone to chat with' })
  if (!(await validPeople([other])).length) return res.status(404).json({ error: 'that person is not available' })
  await ensureChat()
  const key = `${Math.min(me, other)}:${Math.max(me, other)}`
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    await client.query(`SELECT pg_advisory_xact_lock(hashtext('vsl-chat-direct:' || $1))`, [key])
    let { rows: [r] } = await client.query(`SELECT id FROM chat_rooms WHERE direct_key = $1`, [key])
    if (!r) {
      ;({ rows: [r] } = await client.query(`INSERT INTO chat_rooms (kind, direct_key, created_by) VALUES ('direct', $1, $2) RETURNING id`, [key, me]))
      await client.query(`INSERT INTO chat_members (room_id, user_id) VALUES ($1, $2), ($1, $3)`, [r.id, me, other])
    }
    await client.query('COMMIT')
    res.json({ ok: true, roomId: r.id })
  } catch (e) { await client.query('ROLLBACK').catch(() => {}); throw e } finally { client.release() }
}))

// ---- create a group -----------------------------------------------------------
chatRouter.post('/groups', ah(async (req, res) => {
  const me = meId(req)
  const name = String(req.body?.name || '').trim().slice(0, MAX_GROUP_NAME)
  if (!name) return res.status(400).json({ error: 'give the group a name' })
  const members = (await validPeople(req.body?.memberIds)).filter((x) => x !== me)
  if (!members.length) return res.status(400).json({ error: 'add at least one person' })
  await ensureChat()
  const people = await peopleById([me, ...members])
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const { rows: [r] } = await client.query(`INSERT INTO chat_rooms (kind, name, created_by) VALUES ('group', $1, $2) RETURNING id`, [name, me])
    await client.query(`INSERT INTO chat_members (room_id, user_id, is_admin) VALUES ($1, $2, true)`, [r.id, me])
    await client.query(`INSERT INTO chat_members (room_id, user_id) SELECT $1, x FROM unnest($2::int[]) x`, [r.id, members])
    await sysMsg(client, r.id, `${nameOf(people, me)} created the group “${name}”`)
    await client.query('COMMIT')
    res.json({ ok: true, roomId: r.id })
  } catch (e) { await client.query('ROLLBACK').catch(() => {}); throw e } finally { client.release() }
}))

// ---- one chat: who is in it -------------------------------------------------------
chatRouter.get('/rooms/:id(\\d+)', ah(async (req, res) => {
  const me = meId(req)
  if (!(await chatExists())) return res.status(404).json({ error: 'not found' })
  const room = await membership(roomIdOf(req), me)
  if (!room) return res.status(404).json({ error: 'not found' })
  const { rows } = await query(`SELECT user_id, is_admin, joined_at FROM chat_members WHERE room_id = $1 ORDER BY is_admin DESC, joined_at`, [room.id])
  const people = await peopleById(rows.map((r) => r.user_id))
  res.json({
    me,
    room: { id: room.id, kind: room.kind, name: room.name, isAdmin: room.is_admin },
    members: rows.map((r) => ({ ...(people.get(r.user_id) || { id: r.user_id, name: 'Someone', role: '' }), isAdmin: r.is_admin })),
  })
}))

// ---- messages ---------------------------------------------------------------------
// The newest 200 (or those before ?before=<id> for older ones). Reading them
// marks the chat read. readUpTo = how far EVERY other member has read (for ✓✓).
chatRouter.get('/rooms/:id(\\d+)/messages', ah(async (req, res) => {
  const me = meId(req)
  if (!(await chatExists())) return res.status(404).json({ error: 'not found' })
  const room = await membership(roomIdOf(req), me)
  if (!room) return res.status(404).json({ error: 'not found' })
  const before = Number(req.query.before) || null
  const { rows } = await query(
    `SELECT id, sender_id, kind, body, attachments, created_at FROM chat_messages
      WHERE room_id = $1 ${before ? 'AND id < $2' : ''} ORDER BY id DESC LIMIT 200`, before ? [room.id, before] : [room.id])
  rows.reverse()
  const people = await peopleById(rows.map((r) => r.sender_id).filter((x) => x != null))
  const top = rows.length ? rows[rows.length - 1].id : 0
  if (!before && top > Number(room.last_read_id)) {
    await query(`UPDATE chat_members SET last_read_id = GREATEST(last_read_id, $3) WHERE room_id = $1 AND user_id = $2`, [room.id, me, top])
  }
  const { rows: [rd] } = await query(`SELECT COALESCE(min(last_read_id), 0) AS upto FROM chat_members WHERE room_id = $1 AND user_id <> $2`, [room.id, me])
  res.json({
    me,
    readUpTo: Number(rd?.upto || 0),
    hasMore: rows.length === 200,
    messages: rows.map((m) => ({
      id: Number(m.id), kind: m.kind, body: m.body, attachments: m.attachments || [], created_at: m.created_at,
      senderId: m.sender_id, senderName: m.sender_id == null ? '' : nameOf(people, m.sender_id), mine: m.sender_id === me,
    })),
  })
}))

chatRouter.post('/rooms/:id(\\d+)/messages', takeFiles, ah(async (req, res) => {
  const me = meId(req)
  if (!(await chatExists())) return res.status(404).json({ error: 'not found' })
  const room = await membership(roomIdOf(req), me)
  if (!room) return res.status(404).json({ error: 'not found' })
  const body = cleanBody(req.body?.body)
  if (!body && !(req.files || []).length) return res.status(400).json({ error: 'type a message or add a file' })
  const atts = await saveFiles(req.files || [])
  try {
    const { rows: [m] } = await query(
      `INSERT INTO chat_messages (room_id, sender_id, body, attachments) VALUES ($1, $2, $3, $4::jsonb)
       RETURNING id, kind, body, attachments, created_at`, [room.id, me, body, JSON.stringify(atts)])
    await query(`UPDATE chat_rooms SET last_msg_at = now() WHERE id = $1`, [room.id])
    await query(`UPDATE chat_members SET last_read_id = GREATEST(last_read_id, $3) WHERE room_id = $1 AND user_id = $2`, [room.id, me, m.id])
    const people = await peopleById([me])
    res.json({ ok: true, message: { ...m, id: Number(m.id), senderId: me, senderName: nameOf(people, me), mine: true } })
    // Desktop / phone notification to everyone else in the chat (lib/push.js, 2026-11-18).
    const { rows: others } = await query(`SELECT user_id FROM chat_members WHERE room_id = $1 AND user_id <> $2`, [room.id, me])
    const what = body || (atts.length > 1 ? `📎 ${atts.length} files` : atts[0]?.mime?.startsWith('audio/') ? '🎤 Voice message' : atts[0]?.mime?.startsWith('image/') ? '📷 Photo' : '📎 File')
    const from = nameOf(people, me)
    sendPush(others.map((o) => o.user_id), room.kind === 'group'
      ? { title: room.name || 'Group', body: `${from}: ${what}`, open: 'chat', tag: `chat-${room.id}` }
      : { title: from, body: what, open: 'chat', tag: `chat-${room.id}` })
  } catch (e) { await dropFiles(atts); throw e }
}))

// ---- group settings (group admins) -------------------------------------------------
async function groupAdmin(req, res) {
  const me = meId(req)
  if (!(await chatExists())) { res.status(404).json({ error: 'not found' }); return null }
  const room = await membership(roomIdOf(req), me)
  if (!room || room.kind !== 'group') { res.status(404).json({ error: 'not found' }); return null }
  if (!room.is_admin) { res.status(403).json({ error: 'only a group admin can do that' }); return null }
  return { me, room }
}

// Rename.
chatRouter.put('/rooms/:id(\\d+)', ah(async (req, res) => {
  const g = await groupAdmin(req, res); if (!g) return
  const name = String(req.body?.name || '').trim().slice(0, MAX_GROUP_NAME)
  if (!name) return res.status(400).json({ error: 'give the group a name' })
  const people = await peopleById([g.me])
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    await client.query(`UPDATE chat_rooms SET name = $2 WHERE id = $1`, [g.room.id, name])
    await sysMsg(client, g.room.id, `${nameOf(people, g.me)} renamed the group to “${name}”`)
    await client.query('COMMIT')
    res.json({ ok: true })
  } catch (e) { await client.query('ROLLBACK').catch(() => {}); throw e } finally { client.release() }
}))

// Add people.
chatRouter.post('/rooms/:id(\\d+)/members', ah(async (req, res) => {
  const g = await groupAdmin(req, res); if (!g) return
  const want = await validPeople(req.body?.userIds)
  const { rows: cur } = await query(`SELECT user_id FROM chat_members WHERE room_id = $1`, [g.room.id])
  const have = new Set(cur.map((r) => r.user_id))
  const add = want.filter((x) => !have.has(x))
  if (!add.length) return res.status(400).json({ error: 'they are already in the group' })
  const people = await peopleById([g.me, ...add])
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    // New members start reading from now — not the whole history as unread.
    await client.query(
      `INSERT INTO chat_members (room_id, user_id, last_read_id)
       SELECT $1, x, COALESCE((SELECT max(id) FROM chat_messages WHERE room_id = $1), 0) FROM unnest($2::int[]) x
       ON CONFLICT DO NOTHING`, [g.room.id, add])
    await sysMsg(client, g.room.id, `${nameOf(people, g.me)} added ${add.map((x) => nameOf(people, x)).join(', ')}`)
    await client.query('COMMIT')
    res.json({ ok: true, added: add })
  } catch (e) { await client.query('ROLLBACK').catch(() => {}); throw e } finally { client.release() }
}))

// Remove someone (a group admin), or leave (anyone, uid = yourself). A group
// is never left without an admin: the longest-standing member takes over.
chatRouter.delete('/rooms/:id(\\d+)/members/:uid(\\d+)', ah(async (req, res) => {
  const me = meId(req)
  const uid = Number(req.params.uid)
  if (!(await chatExists())) return res.status(404).json({ error: 'not found' })
  const room = await membership(roomIdOf(req), me)
  if (!room || room.kind !== 'group') return res.status(404).json({ error: 'not found' })
  const leaving = uid === me
  if (!leaving && !room.is_admin) return res.status(403).json({ error: 'only a group admin can remove people' })
  const people = await peopleById([me, uid])
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    await client.query(`SELECT pg_advisory_xact_lock(hashtext('vsl-chat-room:' || $1::text))`, [room.id])
    const { rowCount } = await client.query(`DELETE FROM chat_members WHERE room_id = $1 AND user_id = $2`, [room.id, uid])
    if (!rowCount) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'not in this group' }) }
    await sysMsg(client, room.id, leaving ? `${nameOf(people, me)} left` : `${nameOf(people, me)} removed ${nameOf(people, uid)}`)
    const { rows: [left] } = await client.query(
      `SELECT count(*)::int AS n, count(*) FILTER (WHERE is_admin)::int AS admins FROM chat_members WHERE room_id = $1`, [room.id])
    if (left.n > 0 && left.admins === 0) {
      await client.query(
        `UPDATE chat_members SET is_admin = true WHERE room_id = $1 AND user_id =
           (SELECT user_id FROM chat_members WHERE room_id = $1 ORDER BY joined_at, user_id LIMIT 1)`, [room.id])
    }
    await client.query('COMMIT')
    res.json({ ok: true })
  } catch (e) { await client.query('ROLLBACK').catch(() => {}); throw e } finally { client.release() }
}))

// Make / unmake a group admin.
chatRouter.post('/rooms/:id(\\d+)/admins/:uid(\\d+)', ah(async (req, res) => {
  const g = await groupAdmin(req, res); if (!g) return
  const uid = Number(req.params.uid)
  const on = req.body?.admin !== false
  if (!on && uid === g.me) {
    const { rows: [c] } = await query(`SELECT count(*) FILTER (WHERE is_admin)::int AS admins FROM chat_members WHERE room_id = $1`, [g.room.id])
    if ((c?.admins || 0) <= 1) return res.status(400).json({ error: 'make someone else an admin first' })
  }
  const { rowCount } = await query(`UPDATE chat_members SET is_admin = $3 WHERE room_id = $1 AND user_id = $2`, [g.room.id, uid, on])
  if (!rowCount) return res.status(404).json({ error: 'not in this group' })
  res.json({ ok: true })
}))

// ---- today's status of people (the tag after a name) ---------------------------------
// (the user's call, 2026-11-16) One tag per person, first match wins:
//   holiday   — today is on the office holiday list
//   leave     — a full day off today            ("On leave")
//   half      — a half day off today            ("Half day leave · 2nd half")
//   perm      — a 2 hrs permission today        ("2 hrs permission · 3:00 pm – 5:00 pm")
//   available — checked in today, not checked out, not on a break
//   away      — anything else                   ("Not available")
// Today's leave comes from the admin's attendance sheet mark, else an APPROVED
// leave request covering today (which also carries a permission's times).
// Read-only: missing tables / settings just mean "nothing today".
const setting = async (key) => {
  const { rows } = await query(`SELECT value FROM settings WHERE key = $1 AND funnel = 'paid'`, [key]).catch(() => ({ rows: [] }))
  try { return JSON.parse(rows[0]?.value || 'null') } catch { return null }
}
const ampm = (t) => { const m = /^(\d{2}):(\d{2})$/.exec(t || ''); if (!m) return ''; const h = Number(m[1]); return `${h % 12 || 12}:${m[2]} ${h < 12 ? 'am' : 'pm'}` }
export async function todayStatus(ids) {
  const want = [...new Set(ids.map(Number).filter((x) => Number.isInteger(x) && x > 0))].slice(0, 300)
  const out = {}
  if (!want.length) return out
  const { rows: [t] } = await query(`SELECT (now() AT TIME ZONE 'Asia/Kolkata')::date::text AS d`)
  const today = t.d                                  // YYYY-MM-DD (IST)
  const holidays = (await setting('holidays')) || {}
  if (today in holidays) {
    for (const id of want) out[id] = { kind: 'holiday', label: holidays[today] ? `Holiday · ${holidays[today]}` : 'Holiday' }
    return out
  }
  const marks = (await setting(`attendance_${today.slice(0, 7)}`)) || {}
  const day = String(Number(today.slice(8, 10)))
  const reqs = Array.isArray(await setting('leave_requests')) ? await setting('leave_requests') : []
  const todayReq = new Map()
  for (const r of reqs) {
    if (r?.status !== 'approved' || !r.from || today < r.from || today > (r.to || r.from)) continue
    if (!todayReq.has(Number(r.coachId))) todayReq.set(Number(r.coachId), r)
  }
  const { rows: ck } = await query(`SELECT to_regclass('public.staff_checkins') IS NOT NULL AS ok`)
  const live = new Map()                             // id → { in, out, onBreak }
  if (ck[0]?.ok) {
    const { rows } = await query(
      `SELECT user_id, kind FROM staff_checkins WHERE user_id = ANY($1::int[]) AND day = $2::date ORDER BY at`, [want, today])
    for (const r of rows) {
      const s = live.get(r.user_id) || { in: false, out: false, onBreak: false }
      if (r.kind === 'in') s.in = true
      else if (r.kind === 'out') s.out = true
      else if (r.kind === 'break_start') s.onBreak = true
      else if (r.kind === 'break_end') s.onBreak = false
      live.set(r.user_id, s)
    }
  }
  for (const id of want) {
    const req = todayReq.get(id)
    const mark = marks[`${id}:${day}`] || (req ? (req.duration === 'full' ? 'full' : req.duration === 'half' ? (req.part === '2nd' ? '2nd' : '1st')
      : req.duration === '2hrs' ? (req.part === '2nd' ? '2hrs2' : '2hrs') : '') : '')
    if (mark === 'full') { out[id] = { kind: 'leave', label: 'On leave' }; continue }
    if (mark === '1st' || mark === '2nd') { out[id] = { kind: 'half', label: `Half day leave · ${mark} half` }; continue }
    if (mark === '2hrs' || mark === '2hrs2') {
      const tm = req?.duration === '2hrs' && req.fromTime && req.toTime ? ` · ${ampm(req.fromTime)} – ${ampm(req.toTime)}` : ` · ${mark === '2hrs2' ? '2nd' : '1st'} half`
      out[id] = { kind: 'perm', label: `2 hrs permission${tm}` }
      continue
    }
    const s = live.get(id)
    out[id] = s?.in && !s.out && !s.onBreak ? { kind: 'available', label: 'Available' }
      : { kind: 'away', label: 'Not available', why: !s?.in ? 'Not checked in today' : s.out ? 'Checked out for the day' : 'On a break' }
  }
  return out
}
chatRouter.get('/status', ah(async (req, res) => {
  const ids = String(req.query.ids || '').split(',').map(Number).filter((x) => Number.isInteger(x) && x > 0)
  res.json({ status: await todayStatus(ids) })
}))

// ---- live voice (the user's call, 2026-11-16) -----------------------------------------
// A walkie-talkie between the two people of a one-to-one chat: mic ON = your voice
// goes to them live, mic OFF = you only hear them. The voice itself flows browser
// to browser (WebRTC); the server only passes the set-up messages along, over a
// chat-only live channel "chat:<person id>" (the setter call stream's machinery,
// separate key, so neither stream can read the other).
const VOICE_TYPES = new Set(['offer', 'answer', 'ice', 'mic', 'end'])
// A single-use ticket to open GET /api/admin/chat/events (EventSource can't send headers).
chatRouter.post('/rt-ticket', ah(async (req, res) => res.json({ ...issueTicket(`chat:${meId(req)}`), me: meId(req) })))
// Pass one set-up message to the other person — only within a one-to-one chat you share.
chatRouter.post('/voice/:uid(\\d+)', ah(async (req, res) => {
  const me = meId(req)
  const to = Number(req.params.uid)
  const type = String(req.body?.type || '')
  if (!VOICE_TYPES.has(type) || to === me) return res.status(400).json({ error: 'bad voice message' })
  const data = req.body?.data ?? null
  if (JSON.stringify(data ?? '').length > 20000) return res.status(413).json({ error: 'too big' })
  if (!(await chatExists())) return res.status(404).json({ error: 'no chat with that person' })
  const key = `${Math.min(me, to)}:${Math.max(me, to)}`
  const { rows: [room] } = await query(
    `SELECT r.id FROM chat_rooms r WHERE r.direct_key = $1
        AND EXISTS (SELECT 1 FROM chat_members m WHERE m.room_id = r.id AND m.user_id = $2)
        AND EXISTS (SELECT 1 FROM chat_members m WHERE m.room_id = r.id AND m.user_id = $3)`, [key, me, to])
  if (!room) return res.status(404).json({ error: 'no chat with that person' })
  const people = await peopleById([me])
  publish(`chat:${to}`, 'voice', { from: me, fromName: nameOf(people, me), roomId: Number(room.id), callId: String(req.body?.callId || '').slice(0, 64), type, data })
  res.json({ ok: true })
}))

// ---- a file's bytes — members of its chat only -------------------------------------
chatRouter.get('/files/:fid(\\d+)', ah(async (req, res) => {
  if (!(await chatExists())) return res.status(404).end()
  const fid = Number(req.params.fid)
  const { rows: [r] } = await query(
    `SELECT m.room_id, a->>'name' AS name FROM chat_messages m, jsonb_array_elements(m.attachments) a
      WHERE m.attachments @> $1::jsonb AND (a->>'id')::bigint = $2 LIMIT 1`, [JSON.stringify([{ id: fid }]), fid])
  if (!r) return res.status(404).end()
  if (!(await membership(r.room_id, meId(req)))) return res.status(403).end()
  res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(r.name || 'file')}`)
  res.setHeader('Cache-Control', 'private, max-age=3600')
  req.params.id = String(fid)
  return serveMedia(req, res, { allowPrivate: true })
}))
