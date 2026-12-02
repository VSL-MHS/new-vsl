// Staff self check-in + breaks (the user's call, 2026-11-15) — the Attendance
// panel's "Mark attendance" and "Break" buttons.
//
//   Mark attendance  — a selfie + the phone/laptop location. The client fetches
//                      the location once for the preview and AGAIN at the moment
//                      the button is pressed; both fixes come here, and a second
//                      fix far from the first is refused (retake). One check-in
//                      per person per IST day.
//   Break            — start / end rows; the app shows a full-screen card while
//                      a break is open.
//
// The table is created by the FIRST write, not at startup: a local server shares
// the live database, so nothing is created until the feature is used. Reads
// never create it (before the first check-in there is nothing to read).
// The selfie lives in the shared media store under kind 'checkin', which the
// public /media/:id route refuses — it is served only by GET /checkins/photo/:id.
import { Router } from 'express'
import multer from 'multer'
import { query } from '../db.js'
import { ah } from '../lib/ah.js'
import { storeMedia, deleteMedia, serveMedia } from '../lib/storage.js'
import { plainActivity, plainPhone } from '../lib/plain-activity.js'

export const checkinsRouter = Router()

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 3 * 1024 * 1024, files: 1 } })
const takePhoto = (req, res, next) => upload.single('photo')(req, res, (err) => {
  if (!err) return next()
  res.status(400).json({ error: err.code === 'LIMIT_FILE_SIZE' ? 'The photo is too big' : 'Could not read the photo' })
})

// How far the location may move between the preview fix and the fix taken when
// "Mark attendance" is pressed before we ask for a retake (metres).
const MAX_DRIFT_M = 300

let _ready = null
let _seen = false
function ensureTable() {
  if (!_ready) {
    _ready = query(`CREATE TABLE IF NOT EXISTS staff_checkins (
        id BIGSERIAL PRIMARY KEY,
        user_id INT NOT NULL,
        kind TEXT NOT NULL,                 -- 'in' | 'out' | 'break_start' | 'break_end'
        at TIMESTAMPTZ NOT NULL DEFAULT now(),
        day DATE NOT NULL DEFAULT (now() AT TIME ZONE 'Asia/Kolkata')::date,
        lat DOUBLE PRECISION, lng DOUBLE PRECISION, accuracy_m DOUBLE PRECISION,
        photo_id BIGINT,
        meta JSONB NOT NULL DEFAULT '{}'::jsonb )`)
      .then(() => query(`CREATE INDEX IF NOT EXISTS staff_checkins_user_day_idx ON staff_checkins (user_id, day, at)`))
      .then(() => { _seen = true })
      .catch((e) => { _ready = null; throw e })
  }
  return _ready
}
async function tableExists() {
  if (_seen) return true
  const { rows } = await query(`SELECT to_regclass('public.staff_checkins') IS NOT NULL AS ok`)
  if (rows[0]?.ok === true) _seen = true
  return _seen
}

// Check-ins belong to a user id; the super admin has none.
const needUser = (req, res) => {
  if (req.userId) return true
  res.status(403).json({ error: 'Attendance is for team members — the super admin has no attendance.' })
  return false
}
// Whose attendance a READ is for: an admin / manager may look at one team member
// (?userId=, the admin's Attendance → Daily view, 2026-11-17); everyone else reads
// their own. Writes (check-in / out / breaks) always stay the caller's own.
const readUid = (req) => (req.role === 'admin' && Number(req.query.userId) > 0 ? Number(req.query.userId) : req.userId)
const needReader = (req, res) => {
  if (readUid(req)) return true
  res.status(403).json({ error: 'Attendance is for team members — the super admin has no attendance.' })
  return false
}
const num = (v) => (v === '' || v == null || !Number.isFinite(Number(v)) ? null : Number(v))
// Great-circle distance in metres.
function metres(a, b) {
  const R = 6371000, rad = (d) => (d * Math.PI) / 180
  const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng)
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2
  return 2 * R * Math.asin(Math.sqrt(h))
}

// GET /checkins/mine?month=YYYY-MM → { days: { 'YYYY-MM-DD': { in, breaks: [{start,end}] } },
//   today: { checkedIn, at }, onBreak: { since } | null }
checkinsRouter.get('/mine', ah(async (req, res) => {
  if (!needReader(req, res)) return
  const uid = readUid(req)
  const ym = String(req.query.month || '')
  const empty = { days: {}, today: { checkedIn: false, at: null }, onBreak: null }
  if (!(await tableExists())) return res.json(empty)
  const args = [uid]
  let monthCond = ''
  if (/^\d{4}-(0[1-9]|1[0-2])$/.test(ym)) { args.push(`${ym}-01`); monthCond = `AND day >= $2::date AND day < ($2::date + interval '1 month')` }
  const { rows } = await query(
    `SELECT kind, at, day::text AS day FROM staff_checkins
      WHERE user_id = $1 AND (day = (now() AT TIME ZONE 'Asia/Kolkata')::date ${monthCond ? `OR (TRUE ${monthCond})` : ''})
      ORDER BY at`, args)
  const days = {}
  for (const r of rows) {
    const d = (days[r.day] = days[r.day] || { in: null, out: null, breaks: [] })
    if (r.kind === 'in' && !d.in) d.in = r.at
    else if (r.kind === 'out' && !d.out) d.out = r.at
    else if (r.kind === 'break_start') d.breaks.push({ start: r.at, end: null })
    else if (r.kind === 'break_end') { const open = [...d.breaks].reverse().find((b) => !b.end); if (open) open.end = r.at }
  }
  const { rows: [t] } = await query(`SELECT (now() AT TIME ZONE 'Asia/Kolkata')::date::text AS d`)
  const td = days[t.d]
  const open = td ? [...td.breaks].reverse().find((b) => !b.end) : null
  res.json({ days, today: { checkedIn: Boolean(td?.in), at: td?.in || null, checkedOut: Boolean(td?.out), outAt: td?.out || null }, onBreak: open ? { since: open.start } : null })
}))

// POST /checkins/in  (multipart: photo, lat, lng, acc, pLat, pLng)
checkinsRouter.post('/in', takePhoto, ah(async (req, res) => {
  if (!needUser(req, res)) return
  const fix = { lat: num(req.body?.lat), lng: num(req.body?.lng) }
  const prev = { lat: num(req.body?.pLat), lng: num(req.body?.pLng) }
  const acc = num(req.body?.acc)
  if (fix.lat == null || fix.lng == null || Math.abs(fix.lat) > 90 || Math.abs(fix.lng) > 180) {
    return res.status(400).json({ error: 'Location is needed to mark attendance — allow location and try again.' })
  }
  if (!req.file || !/^image\//.test(req.file.mimetype || '')) return res.status(400).json({ error: 'A photo is needed to mark attendance.' })
  if (prev.lat != null && prev.lng != null) {
    const drift = metres(prev, fix)
    if (drift > MAX_DRIFT_M) {
      return res.status(409).json({ error: `Your location changed by about ${Math.round(drift)} m since the photo — please retake and mark again.`, code: 'location_moved' })
    }
  }
  await ensureTable()
  const dup = await query(
    `SELECT at FROM staff_checkins WHERE user_id = $1 AND kind = 'in' AND day = (now() AT TIME ZONE 'Asia/Kolkata')::date LIMIT 1`, [req.userId])
  if (dup.rows.length) return res.status(409).json({ error: 'Attendance is already marked for today.', code: 'already', at: dup.rows[0].at })
  const photoId = await storeMedia('checkin', req.file)
  try {
    const { rows: [r] } = await query(
      `INSERT INTO staff_checkins (user_id, kind, lat, lng, accuracy_m, photo_id, meta)
       VALUES ($1, 'in', $2, $3, $4, $5, $6) RETURNING at`,
      [req.userId, fix.lat, fix.lng, acc, photoId, JSON.stringify({ previewLat: prev.lat, previewLng: prev.lng, ua: String(req.headers['user-agent'] || '').slice(0, 200) })])
    res.json({ ok: true, at: r.at })
  } catch (e) {
    await deleteMedia(photoId).catch(() => {})
    throw e
  }
}))

// POST /checkins/out  (multipart: photo, lat, lng, acc, pLat, pLng) — today's
// check-out, the same way as the check-in: a selfie + a location fetched again
// when the button is pressed (refused if it moved far from the preview fix).
// Needs today's check-in; one per day. An open break is closed at the same moment.
checkinsRouter.post('/out', takePhoto, ah(async (req, res) => {
  if (!needUser(req, res)) return
  const fix = { lat: num(req.body?.lat), lng: num(req.body?.lng) }
  const prev = { lat: num(req.body?.pLat), lng: num(req.body?.pLng) }
  const acc = num(req.body?.acc)
  if (fix.lat == null || fix.lng == null || Math.abs(fix.lat) > 90 || Math.abs(fix.lng) > 180) {
    return res.status(400).json({ error: 'Location is needed to check out — allow location and try again.' })
  }
  if (!req.file || !/^image\//.test(req.file.mimetype || '')) return res.status(400).json({ error: 'A photo is needed to check out.' })
  if (prev.lat != null && prev.lng != null) {
    const drift = metres(prev, fix)
    if (drift > MAX_DRIFT_M) {
      return res.status(409).json({ error: `Your location changed by about ${Math.round(drift)} m since the photo — please retake and check out again.`, code: 'location_moved' })
    }
  }
  if (!(await tableExists())) return res.status(409).json({ error: 'Mark attendance first.' })
  const { rows } = await query(
    `SELECT kind FROM staff_checkins WHERE user_id = $1 AND day = (now() AT TIME ZONE 'Asia/Kolkata')::date ORDER BY at`, [req.userId])
  if (!rows.some((r) => r.kind === 'in')) return res.status(409).json({ error: 'Mark attendance first.' })
  if (rows.some((r) => r.kind === 'out')) return res.status(409).json({ error: 'You have already checked out today.', code: 'already' })
  const lastBreak = [...rows].reverse().find((r) => r.kind === 'break_start' || r.kind === 'break_end')
  const photoId = await storeMedia('checkin', req.file)
  try {
    if (lastBreak?.kind === 'break_start') await query(`INSERT INTO staff_checkins (user_id, kind) VALUES ($1, 'break_end')`, [req.userId])
    const { rows: [r] } = await query(
      `INSERT INTO staff_checkins (user_id, kind, lat, lng, accuracy_m, photo_id, meta)
       VALUES ($1, 'out', $2, $3, $4, $5, $6) RETURNING at`,
      [req.userId, fix.lat, fix.lng, acc, photoId, JSON.stringify({ previewLat: prev.lat, previewLng: prev.lng, ua: String(req.headers['user-agent'] || '').slice(0, 200) })])
    res.json({ ok: true, at: r.at })
  } catch (e) {
    await deleteMedia(photoId).catch(() => {})
    throw e
  }
}))

// POST /checkins/break  { action: 'start' | 'end' }
checkinsRouter.post('/break', ah(async (req, res) => {
  if (!needUser(req, res)) return
  const action = req.body?.action
  if (action !== 'start' && action !== 'end') return res.status(400).json({ error: 'action must be start or end' })
  await ensureTable()
  const { rows: [last] } = await query(
    `SELECT kind FROM staff_checkins WHERE user_id = $1 AND kind IN ('break_start','break_end')
      AND day = (now() AT TIME ZONE 'Asia/Kolkata')::date ORDER BY at DESC LIMIT 1`, [req.userId])
  const open = last?.kind === 'break_start'
  if (action === 'start') {
    const out = await query(`SELECT 1 FROM staff_checkins WHERE user_id = $1 AND kind = 'out' AND day = (now() AT TIME ZONE 'Asia/Kolkata')::date LIMIT 1`, [req.userId])
    if (out.rows.length) return res.status(409).json({ error: 'You have checked out for today.' })
  }
  // Idempotent: a second Start while on a break, or End with none open, is a no-op.
  if ((action === 'start' && open) || (action === 'end' && !open)) return res.json({ ok: true, unchanged: true })
  const { rows: [r] } = await query(
    `INSERT INTO staff_checkins (user_id, kind) VALUES ($1, $2) RETURNING at`, [req.userId, action === 'start' ? 'break_start' : 'break_end'])
  res.json({ ok: true, at: r.at })
}))

// The day's Activity shows WORK only (the user's call, 2026-11-16): a finished
// call and what it became (booked / rescheduled / DNP / call back / not booked,
// and the list the lead moved to), an edit-access request to the manager, a lead
// sent on, a coach's 1:1 result… Never page opens, logins, check-in/breaks (the
// card above already shows them), dial/hang-up, an incomplete call, or a profile,
// leave or query change.
const WORK_ONLY = `
        AND module IN ('Calling', 'Leads', 'Health Coach', 'Slots')
        AND category IN ('create', 'update', 'assign', 'delete')
        AND action NOT IN ('Self Pause', 'Page Block Changed', 'Block Check Run', 'Recordings Synced')
        AND COALESCE(description, '') NOT LIKE '%— incomplete call%' AND COALESCE(description, '') NOT LIKE '%— auto-paused%'`

// GET /checkins/day?date=YYYY-MM-DD → one day for the Attendance panel's right side:
//   { date, checkin: { at, lat, lng, acc, photoId } | null, breaks: [{ start, end, secs }],
//     breakSecs, activity: [{ at, action, module, description, category, ok }] }
// Activity = this person's WORK rows from Audit Logs for that IST day (see
// WORK_ONLY), from the check-in onward when they checked in, else the whole day.
checkinsRouter.get('/day', ah(async (req, res) => {
  if (!needReader(req, res)) return
  const uid = readUid(req)
  const date = String(req.query.date || '')
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return res.status(400).json({ error: 'date must be YYYY-MM-DD' })
  let checkin = null
  let checkout = null
  const breaks = []
  if (await tableExists()) {
    const { rows } = await query(
      `SELECT kind, at, lat, lng, accuracy_m, photo_id FROM staff_checkins WHERE user_id = $1 AND day = $2::date ORDER BY at`,
      [uid, date])
    for (const r of rows) {
      if (r.kind === 'in' && !checkin) checkin = { at: r.at, lat: r.lat, lng: r.lng, acc: r.accuracy_m, photoId: r.photo_id }
      else if (r.kind === 'out' && !checkout) checkout = { at: r.at, lat: r.lat, lng: r.lng, acc: r.accuracy_m, photoId: r.photo_id }
      else if (r.kind === 'break_start') breaks.push({ start: r.at, end: null })
      else if (r.kind === 'break_end') { const open = [...breaks].reverse().find((b) => !b.end); if (open) open.end = r.at }
    }
  }
  const now = Date.now()
  for (const b of breaks) b.secs = Math.max(0, Math.round(((b.end ? new Date(b.end).getTime() : now) - new Date(b.start).getTime()) / 1000))
  const breakSecs = breaks.reduce((t, b) => t + b.secs, 0)
  const args = [uid, date]
  let from = ''
  if (checkin) { args.push(checkin.at); from = `AND created_at >= $3` }
  const { rows: act } = await query(
    `SELECT created_at AS at, action, module, description, category, ok, target, path, details FROM audit_logs
      WHERE user_id = $1 AND (created_at AT TIME ZONE 'Asia/Kolkata')::date = $2::date ${from}
        AND ok IS NOT FALSE ${WORK_ONLY}
      ORDER BY created_at DESC LIMIT 500`, args).catch(() => ({ rows: [] }))
  // Worked = check-in → check-out (or now, while still in today), minus breaks.
  let workedSecs = null
  if (checkin) {
    const end = checkout ? new Date(checkout.at).getTime() : now
    workedSecs = Math.max(0, Math.round((end - new Date(checkin.at).getTime()) / 1000) - breakSecs)
  }
  // Plain words for each row, with the lead's name (one lookup for the day).
  const phones = [...new Set(act.map((r) => plainPhone(r)).filter(Boolean))]
  const names = new Map()
  if (phones.length) {
    const { rows } = await query(`SELECT phone, name FROM leads WHERE phone = ANY($1::text[])`, [phones]).catch(() => ({ rows: [] }))
    for (const r of rows) if (r.name) names.set(r.phone, r.name)
  }
  const activity = act.map((r) => {
    const p = plainActivity(r, names.get(plainPhone(r)))
    return { at: r.at, title: p.title, text: p.text, action: r.action, category: r.category, ok: r.ok }
  })
  res.json({ date, checkin, checkout, breaks, breakSecs, workedSecs, activity })
}))

// GET /checkins/photo/:id — the person's own selfie, or any for an admin.
checkinsRouter.get('/photo/:id', ah(async (req, res) => {
  if (!(await tableExists())) return res.status(404).end()
  const { rows } = await query(`SELECT user_id FROM staff_checkins WHERE photo_id = $1 LIMIT 1`, [Number(req.params.id) || 0])
  if (!rows.length || (req.role !== 'admin' && rows[0].user_id !== req.userId)) return res.status(404).end()
  return serveMedia(req, res, { allowPrivate: true })
}))
