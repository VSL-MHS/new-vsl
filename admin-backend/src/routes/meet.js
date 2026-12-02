// Google Meet for health-coach 1:1s — routes under /api/admin/meet (the user's call,
// 2026-11-23). See lib/google-meet.js (Google side) and lib/meet-recordings.js
// (tables, recordings job, S3 copy).
//
//   GET  /meet/status                       is Meet set up on this server?
//   GET  /meet/accounts/:userId             a person's linked Google account
//   POST /meet/accounts/:userId/test        check an email without saving   (managers)
//   PUT  /meet/accounts/:userId             check + save ('' unlinks)        (managers)
//   GET  /meet/lead/:phone                  the lead's Meet link + recordings
//   POST /meet/lead/:phone/link             make (or re-show) the lead's Meet link
//   POST /meet/lead/:phone/own-link         save the coach's OWN Meet link for this lead
//   GET  /meet/unmatched                    recordings waiting for a lead     (managers)
//   POST /meet/recordings/:id/assign        file one under a lead, copy to S3 (managers)
//   POST /meet/recordings/:id/ignore        not a consultation                (managers)
//   POST /meet/sync                         run the recordings job now        (managers)
import { Router } from 'express'
import { query } from '../db.js'
import { ah } from '../lib/ah.js'
import { meetConfigured, meetDomain, checkAccount, createSpace, getSpace, meetingCodeOf, MeetError } from '../lib/google-meet.js'
import { ensureMeetTables, meetTablesExist, recordingsForLead, copyRecording, runMeetSync } from '../lib/meet-recordings.js'
import { s3Enabled } from '../lib/storage.js'

export const meetRouter = Router()

// Managers = the super admin / elevated roles, or anyone who may open All Users.
function isManager(req) {
  if (req.role === 'admin') return true
  const p = req.pages
  if (Array.isArray(p)) return p.includes('users')
  return Boolean(p && p.users && p.users.view)
}
const mustManage = (req, res, next) => (isManager(req) ? next() : res.status(403).json({ error: 'not allowed' }))
const send = (res, e) => {
  if (e instanceof MeetError) return res.status(e.status).json({ error: e.message, code: e.code })
  throw e
}
async function whoName(req) {
  if (!req.userId) return 'Super Admin'
  const { rows: [u] } = await query(`SELECT name FROM users WHERE id = $1`, [req.userId])
  return u?.name || 'User'
}
async function leadOf(phone) {
  const { rows: [l] } = await query(
    `SELECT l.phone, l.name, l.hc_user_id, l.appt_at, hu.name AS coach_name
       FROM leads l LEFT JOIN users hu ON hu.id = l.hc_user_id WHERE l.phone = $1`, [phone])
  return l || null
}
// A coach may act only on their own 1:1s; managers on any.
const mayTouch = (req, lead) => isManager(req) || (req.userId && lead?.hc_user_id === req.userId)
async function accountOf(userId) {
  if (!userId || !(await meetTablesExist())) return null
  const { rows: [a] } = await query(`SELECT user_id, google_email, checked_at, updated_by, updated_at FROM meet_accounts WHERE user_id = $1`, [userId])
  return a || null
}

meetRouter.get('/status', (_req, res) => res.json({ configured: meetConfigured(), domain: meetDomain(), s3: s3Enabled() }))

// ---- accounts (All Users → Edit) ----------------------------------------------
meetRouter.get('/accounts/:userId', ah(async (req, res) => {
  const id = Number(req.params.userId) || 0
  if (!isManager(req) && id !== req.userId) return res.status(403).json({ error: 'not allowed' })
  res.json({ configured: meetConfigured(), domain: meetDomain(), account: await accountOf(id) })
}))

meetRouter.post('/accounts/:userId/test', mustManage, ah(async (req, res) => {
  try { res.json(await checkAccount(req.body?.email)) } catch (e) { send(res, e) }
}))

meetRouter.put('/accounts/:userId', mustManage, ah(async (req, res) => {
  const id = Number(req.params.userId) || 0
  const { rows: [u] } = await query(`SELECT id FROM users WHERE id = $1`, [id])
  if (!u) return res.status(404).json({ error: 'No such user' })
  const raw = String(req.body?.email || '').trim()
  if (!raw) {                                         // unlink
    if (await meetTablesExist()) await query(`DELETE FROM meet_accounts WHERE user_id = $1`, [id])
    return res.json({ account: null })
  }
  let ok
  try { ok = await checkAccount(raw) } catch (e) { return send(res, e) }
  await ensureMeetTables()
  const { rows: [dup] } = await query(
    `SELECT a.user_id, u.name FROM meet_accounts a JOIN users u ON u.id = a.user_id WHERE lower(a.google_email) = $1 AND a.user_id <> $2`, [ok.email, id])
  if (dup) return res.status(409).json({ error: `${ok.email} is already linked to ${dup.name}.` })
  const { rows: [a] } = await query(
    `INSERT INTO meet_accounts (user_id, google_email, checked_at, updated_by, updated_at) VALUES ($1, $2, now(), $3, now())
     ON CONFLICT (user_id) DO UPDATE SET google_email = EXCLUDED.google_email, checked_at = now(), updated_by = EXCLUDED.updated_by, updated_at = now()
     RETURNING user_id, google_email, checked_at, updated_by, updated_at`, [id, ok.email, await whoName(req)])
  res.json({ account: a })
}))

// ---- a lead's link + recordings (the coach's 1:1 form) ---------------------------
meetRouter.get('/lead/:phone', ah(async (req, res) => {
  const lead = await leadOf(String(req.params.phone))
  if (!lead) return res.status(404).json({ error: 'No such lead' })
  if (!mayTouch(req, lead)) return res.status(403).json({ error: 'not allowed' })
  const acc = await accountOf(lead.hc_user_id)
  let link = null
  if (await meetTablesExist()) {
    const { rows: [l] } = await query(
      `SELECT meeting_uri, meeting_code, auto_record, own, created_at FROM meet_links
        WHERE lead_phone = $1 AND coach_id IS NOT DISTINCT FROM $2 ORDER BY id DESC LIMIT 1`, [lead.phone, lead.hc_user_id])
    link = l || null
  }
  res.json({
    configured: meetConfigured(), hasAccount: Boolean(acc), coachEmail: acc?.google_email || null,
    coachName: lead.coach_name || '', link, recordings: await recordingsForLead(lead.phone),
  })
}))

meetRouter.post('/lead/:phone/link', ah(async (req, res) => {
  const lead = await leadOf(String(req.params.phone))
  if (!lead) return res.status(404).json({ error: 'No such lead' })
  if (!mayTouch(req, lead)) return res.status(403).json({ error: 'Only this lead’s health coach can make its meeting link.' })
  if (!lead.hc_user_id) return res.status(409).json({ error: 'Give this 1:1 to a health coach first.' })
  if (!meetConfigured()) return res.status(503).json({ error: 'Google Meet is not set up on this server.' })
  const acc = await accountOf(lead.hc_user_id)
  if (!acc) return res.status(409).json({ error: `${lead.coach_name || 'This coach'} has no Google Meet account yet — ask an admin to add it in All Users.`, code: 'no_account' })
  await ensureMeetTables()
  // One link per lead + coach: pressing again (or a double-click) shows the same one.
  const { rows: [had] } = await query(
    `SELECT meeting_uri, meeting_code, auto_record, own, created_at FROM meet_links
      WHERE lead_phone = $1 AND coach_id = $2 ORDER BY id DESC LIMIT 1`, [lead.phone, lead.hc_user_id])
  if (had) return res.json({ link: had, reused: true })
  let space
  try { space = await createSpace(acc.google_email) } catch (e) { return send(res, e) }
  const { rows: [l] } = await query(
    `INSERT INTO meet_links (lead_phone, coach_id, google_email, space_name, meeting_uri, meeting_code, auto_record, created_by)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
     RETURNING meeting_uri, meeting_code, auto_record, own, created_at`,
    [lead.phone, lead.hc_user_id, acc.google_email, space.name, space.meetingUri, space.meetingCode || '', space.autoRecord, req.userId || null])
  res.json({ link: l, reused: false })
}))

// The coach made the meeting themself (meet.new, Calendar, a personal room…) —
// pasting its link here ties that room to this lead, so its recording is matched
// by the link, not by the names people type when joining. The room must belong to
// the coach's Google account (that's whose Drive the recording lands in). One
// personal link may be saved for many leads; the recordings job then tells them
// apart by appointment time. Saving again replaces what this lead shows.
meetRouter.post('/lead/:phone/own-link', ah(async (req, res) => {
  const lead = await leadOf(String(req.params.phone))
  if (!lead) return res.status(404).json({ error: 'No such lead' })
  if (!mayTouch(req, lead)) return res.status(403).json({ error: 'Only this lead’s health coach can set its meeting link.' })
  if (!lead.hc_user_id) return res.status(409).json({ error: 'Give this 1:1 to a health coach first.' })
  if (!meetConfigured()) return res.status(503).json({ error: 'Google Meet is not set up on this server.' })
  const code = meetingCodeOf(req.body?.url)
  if (!code) return res.status(400).json({ error: 'Paste a Google Meet link like meet.google.com/abc-defg-hij.' })
  const acc = await accountOf(lead.hc_user_id)
  if (!acc) return res.status(409).json({ error: `${lead.coach_name || 'This coach'} has no Google Meet account yet — ask an admin to add it in All Users.`, code: 'no_account' })
  let space
  try { space = await getSpace(acc.google_email, code) } catch (e) { return send(res, e) }
  await ensureMeetTables()
  const { rows: [l] } = await query(
    `INSERT INTO meet_links (lead_phone, coach_id, google_email, space_name, meeting_uri, meeting_code, auto_record, own, created_by)
          VALUES ($1,$2,$3,$4,$5,$6,false,true,$7)
     RETURNING meeting_uri, meeting_code, auto_record, own, created_at`,
    [lead.phone, lead.hc_user_id, acc.google_email, space.name, space.meetingUri || `https://meet.google.com/${code}`, space.meetingCode || code, req.userId || null])
  res.json({ link: l })
}))

// ---- recordings no lead could be found for (admin) --------------------------------
meetRouter.get('/unmatched', mustManage, ah(async (_req, res) => {
  if (!(await meetTablesExist())) return res.json({ rows: [] })
  const { rows } = await query(
    `SELECT r.id, r.start_at, r.end_at, r.participants, r.coach_id, u.name AS coach_name,
            (SELECT json_agg(json_build_object('phone', l.phone, 'name', l.name, 'appt_at', l.appt_at) ORDER BY l.appt_at)
               FROM leads l WHERE l.hc_user_id = r.coach_id AND l.appt_at IS NOT NULL
                AND l.appt_at BETWEEN r.start_at - interval '12 hours' AND r.start_at + interval '12 hours') AS nearby
       FROM meet_recordings r LEFT JOIN users u ON u.id = r.coach_id
      WHERE r.status = 'unmatched' ORDER BY r.start_at DESC LIMIT 300`)
  res.json({ rows })
}))

meetRouter.post('/recordings/:id/assign', mustManage, ah(async (req, res) => {
  const id = Number(req.params.id) || 0
  const lead = await leadOf(String(req.body?.phone || ''))
  if (!lead) return res.status(404).json({ error: 'No such lead' })
  if (!(await meetTablesExist())) return res.status(404).json({ error: 'No such recording' })
  const { rows: [r] } = await query(
    `UPDATE meet_recordings SET lead_phone = $2, match_kind = 'manual', updated_at = now()
      WHERE id = $1 AND status IN ('unmatched','failed') RETURNING id`, [id, lead.phone])
  if (!r) return res.status(404).json({ error: 'That recording is not waiting for a lead.' })
  copyRecording(id).catch(() => {})          // the copy takes minutes for a long call
  res.json({ ok: true })
}))

meetRouter.post('/recordings/:id/ignore', mustManage, ah(async (req, res) => {
  if (!(await meetTablesExist())) return res.status(404).json({ error: 'No such recording' })
  await query(`UPDATE meet_recordings SET status = 'ignored', updated_at = now() WHERE id = $1 AND status = 'unmatched'`, [Number(req.params.id) || 0])
  res.json({ ok: true })
}))

meetRouter.post('/sync', mustManage, ah(async (_req, res) => {
  res.json(await runMeetSync())
}))
