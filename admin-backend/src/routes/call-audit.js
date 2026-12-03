// Sales → Audit (the user's call, 2026-11-25). Read-only.
//
//   Setter tab: every setter call that has a recording — Tata softphone calls
//               (tata_calls, linked to a setter, connected) plus app-dialled calls
//               (calls) that Tata didn't log. Opening one = the call audit view:
//               the recording, Transcript / Audit tabs, and the lead's history.
//   Health Coach tab: every coach 1:1 video copied to S3 (meet_recordings) with
//               the lead's result tag. Opening one = the YouTube-style view.
//
// Transcripts: Google Meet keeps one per coach call (English only — Tamil speech
// comes out wrong, so the page says so). Setter calls have none yet; a speech-to-
// text service is the user's later decision. The Audit tab is left blank for now.
//
// Who may see it: the super admin, or anyone granted Sales or its Audit page.
import { Router } from 'express'
import { ah } from '../lib/ah.js'
import { query } from '../db.js'
import { s3Enabled, s3SignedUrl } from '../lib/storage.js'
import { meetTablesExist } from '../lib/meet-recordings.js'
import { meetConfigured, tokenFor } from '../lib/google-meet.js'

export const callAuditRouter = Router()

// The Audit page left the Sales menu (2026-12-02): a lead's audit now opens from the
// Audit button on Sales → Leads and Sales → Appointment, so those two pages' ticks
// open it too (the old Audit tick still works).
const AUDIT_KEYS = ['appointfix', 'appointfix:audit', 'appointfix:leads', 'appointfix:appointments']
function canSee(req) {
  if (!req.userId) return req.role === 'admin'
  const p = req.pages
  if (Array.isArray(p)) return AUDIT_KEYS.some((k) => p.includes(k))
  return Boolean(p && AUDIT_KEYS.some((k) => p[k] && p[k].view))
}
callAuditRouter.use((req, res, next) => (canSee(req) ? next() : res.status(403).json({ error: 'audit only' })))

const pageArgs = (req) => ({
  limit: Math.min(Math.max(Number(req.query.limit) || 50, 1), 200),
  offset: Math.max(Number(req.query.offset) || 0, 0),
})
const searchArgs = (req, args) => {
  const q = String(req.query.q || '').trim()
  if (!q) return ''
  args.push(`%${q.toLowerCase()}%`)
  const n = args.length
  const d = q.replace(/\D/g, '')
  if (d.length >= 3) { args.push(`%${d}%`); return `AND (lower(COALESCE(lead_name,'')) LIKE $${n} OR lower(COALESCE(setter_name,'')) LIKE $${n} OR phone LIKE $${args.length})` }
  return `AND (lower(COALESCE(lead_name,'')) LIKE $${n} OR lower(COALESCE(setter_name,'')) LIKE $${n})`
}
// A recording link the browser can play: the S3 copy (signed) when there is one,
// else the provider's own link (Tata links play directly).
async function playUrl(s3Key, url) {
  if (s3Key && s3Enabled()) { try { return await s3SignedUrl(s3Key, 3 * 3600) } catch { /* fall through */ } }
  return /^https?:\/\//.test(url || '') ? url : null
}

// ---- Setter calls --------------------------------------------------------------
// 't<id>' = a Tata call, 'a<id>' = an app call (same id space as the detail route).
// tata_calls is created by the Tata job on first real call — staging (mock
// telephony) has none, so the list then shows app calls only.
let _tataSeen = false
async function tataExists() {
  if (_tataSeen) return true
  const { rows } = await query(`SELECT to_regclass('public.tata_calls') IS NOT NULL AS ok`)
  if (rows[0]?.ok === true) _tataSeen = true
  return _tataSeen
}
const SETTER_CALLS = (tata) => `${tata ? `
  SELECT 't' || t.id AS id, t.call_at AS at, t.direction, t.talk_secs AS secs, t.customer AS phone,
         u.name AS setter_name, l.name AS lead_name, t.recording_url AS rec_url, NULL::text AS rec_key
    FROM tata_calls t
    JOIN users u ON u.id = t.user_id
    LEFT JOIN leads l ON l.phone = t.customer
   WHERE COALESCE(t.recording_url, '') <> '' AND t.talk_secs > 0
  UNION ALL` : ''}
  -- named here too: without Tata this half is the whole list
  SELECT 'a' || c.id AS id, c.created_at AS at, CASE WHEN c.direction = 'inbound' THEN 'in' ELSE 'out' END AS direction,
         c.duration_secs AS secs, c.lead_phone AS phone,
         u.name AS setter_name, l.name AS lead_name, c.recording_url AS rec_url, c.recording_s3_key AS rec_key
    FROM calls c
    LEFT JOIN users u ON u.id = c.caller_id
    LEFT JOIN leads l ON l.phone = c.lead_phone
   WHERE (c.recording_url IS NOT NULL OR c.recording_s3_key IS NOT NULL) AND c.duration_secs > 0
     -- the same call already came in from Tata
     ${tata ? `AND NOT EXISTS (SELECT 1 FROM tata_calls t2 WHERE t2.customer = c.lead_phone AND t2.talk_secs > 0
           AND t2.call_at BETWEEN c.created_at - interval '10 minutes' AND c.created_at + interval '10 minutes')` : ''}`

callAuditRouter.get('/setter', ah(async (req, res) => {
  const { limit, offset } = pageArgs(req)
  const args = []
  const where = searchArgs(req, args)
  args.push(limit, offset)
  const { rows } = await query(
    `SELECT x.*, COUNT(*) OVER() AS total FROM (${SETTER_CALLS(await tataExists())}) x
      WHERE true ${where}
      ORDER BY x.at DESC NULLS LAST LIMIT $${args.length - 1} OFFSET $${args.length}`, args)
  res.set('Cache-Control', 'no-store')
  // Every row carries its play link, so the list plays each call in place
  // (signing an S3 link is local work, no network call).
  const out = await Promise.all(rows.map(async ({ total, rec_url: u, rec_key: k, ...r }) => ({ ...r, url: await playUrl(k, u) })))
  res.json({ rows: out, total: Number(rows[0]?.total || 0), limit, offset })
}))

async function setterCall(id) {
  const m = /^([ta])(\d+)$/.exec(String(id))
  if (!m) return null
  if (m[1] === 't') {
    if (!(await tataExists())) return null
    const { rows: [r] } = await query(
      `SELECT t.id, t.call_at AS at, t.direction, t.talk_secs AS secs, t.customer AS phone, t.recording_url,
              u.name AS setter_name, l.name AS lead_name
         FROM tata_calls t LEFT JOIN users u ON u.id = t.user_id LEFT JOIN leads l ON l.phone = t.customer
        WHERE t.id = $1`, [Number(m[2])])
    if (!r) return null
    const { recording_url: u, ...rest } = r
    return { ...rest, id: `t${r.id}`, url: await playUrl(null, u) }
  }
  const { rows: [r] } = await query(
    `SELECT c.id, c.created_at AS at, c.direction, c.duration_secs AS secs, c.lead_phone AS phone,
            c.recording_url, c.recording_s3_key, u.name AS setter_name, l.name AS lead_name
       FROM calls c LEFT JOIN users u ON u.id = c.caller_id LEFT JOIN leads l ON l.phone = c.lead_phone
      WHERE c.id = $1`, [Number(m[2])])
  if (!r) return null
  const { recording_url: u, recording_s3_key: k, ...rest } = r
  return { ...rest, id: `a${r.id}`, url: await playUrl(k, u) }
}

// ---- The lead's history (right-hand panel on both views) ------------------------
// Every setter call-form save (what they picked) + the coach's 1:1 form.
async function leadHistory(phone) {
  if (!phone) return { lead: null, setterNotes: [], coach: null }
  const { rows: [lead] } = await query(
    `SELECT l.phone, l.name, l.funnel, l.registered_at, l.appt_at, l.converted, l.hc_status, l.hc_data,
            l.appt_history, s.name AS setter_name, c.name AS coach_name
       FROM leads l LEFT JOIN users s ON s.id = l.assigned_user_id LEFT JOIN users c ON c.id = l.hc_user_id
      WHERE l.phone = $1`, [phone])
  const { rows: notes } = await query(
    `SELECT n.id, n.created_at, u.name AS setter_name, n.outcome, n.call_status, n.lead_tag, n.outcome_subtag,
            n.lead_type, n.interested, n.online_booking, n.offline_booking, n.sugar_level, n.age, n.gender,
            n.l1_detox, n.professional, n.location, n.appt_dt, n.appt_status, n.pay_status, n.decline_reason,
            n.unreachable_reason, n.follow_up_at, n.remarks
       FROM call_notes n LEFT JOIN users u ON u.id = n.caller_id
      WHERE n.lead_phone = $1 ORDER BY n.created_at DESC, n.id DESC LIMIT 50`, [phone])
  if (!lead) return { lead: null, setterNotes: notes, coach: null }
  const { hc_data: hc, appt_history: hist, ...l } = lead
  return {
    lead: l,
    setterNotes: notes,
    setterExtra: hc?.form_extra?.setter || null,
    coach: hc && Object.keys(hc).length ? { name: lead.coach_name, status: lead.hc_status, data: hc } : null,
    rounds: Array.isArray(hist) ? hist : [],
  }
}

callAuditRouter.get('/setter/:id', ah(async (req, res) => {
  const call = await setterCall(req.params.id)
  if (!call) return res.status(404).json({ error: 'call not found' })
  res.set('Cache-Control', 'no-store')
  // No transcript for phone calls yet (needs a speech-to-text service).
  res.json({ call, transcript: { source: 'none', entries: [] }, history: await leadHistory(call.phone) })
}))

// ---- Health coach 1:1 videos ---------------------------------------------------
// Tag = the coach's result on the lead: Converted / Not converted / Follow up.
const HC_TAG = `CASE WHEN l.converted IS TRUE OR l.hc_data->>'status' = 'paid' THEN 'Converted'
                     WHEN l.hc_data->>'status' = 'not_paid' THEN 'Not converted'
                     WHEN l.hc_data->>'status' = 'follow' THEN 'Follow up'
                     WHEN COALESCE(l.hc_data->>'showup', '') = 'false' THEN 'No show'
                     ELSE '' END`

callAuditRouter.get('/hc', ah(async (req, res) => {
  const { limit, offset } = pageArgs(req)
  if (!(await meetTablesExist())) return res.json({ rows: [], total: 0, limit, offset })
  const args = []
  const where = searchArgs(req, args)
  args.push(limit, offset)
  const { rows } = await query(
    `SELECT x.*, COUNT(*) OVER() AS total FROM (
       SELECT r.id, r.start_at AS at, r.end_at, r.lead_phone AS phone, l.name AS lead_name, u.name AS coach_name,
              u.name AS setter_name, ${HC_TAG} AS tag
         FROM meet_recordings r
         LEFT JOIN leads l ON l.phone = r.lead_phone
         LEFT JOIN users u ON u.id = r.coach_id
        WHERE r.status = 'copied' AND r.lead_phone IS NOT NULL) x
      WHERE true ${where}
      ORDER BY x.at DESC NULLS LAST LIMIT $${args.length - 1} OFFSET $${args.length}`, args)
  res.set('Cache-Control', 'no-store')
  res.json({ rows: rows.map(({ total, setter_name: _s, ...r }) => r), total: Number(rows[0]?.total || 0), limit, offset })
}))

// Google Meet transcript of one conference, read once and kept in memory
// (it never changes after the call).
const transcriptCache = new Map()
async function meetTranscript(conferenceName, email, startAt) {
  if (!conferenceName || !email || !meetConfigured()) return { source: 'none', entries: [] }
  if (transcriptCache.has(conferenceName)) return transcriptCache.get(conferenceName)
  const token = await tokenFor(email)
  const H = { headers: { Authorization: `Bearer ${token}` } }
  const get = async (url) => {
    const r = await fetch(url, H)
    if (!r.ok) throw new Error(`Google ${r.status}`)
    return r.json()
  }
  const people = new Map()
  let pt = ''
  do {
    const j = await get(`https://meet.googleapis.com/v2/${conferenceName}/participants?pageSize=100${pt ? `&pageToken=${pt}` : ''}`)
    for (const p of j.participants || []) {
      people.set(p.name, p.signedinUser?.displayName || p.anonymousUser?.displayName || p.phoneUser?.displayName || 'Someone')
    }
    pt = j.nextPageToken || ''
  } while (pt)
  const { transcripts = [] } = await get(`https://meet.googleapis.com/v2/${conferenceName}/transcripts`)
  const t0 = startAt ? new Date(startAt).getTime() : null
  const entries = []
  for (const t of transcripts) {
    let et = ''
    do {
      const j = await get(`https://meet.googleapis.com/v2/${t.name}/entries?pageSize=100${et ? `&pageToken=${et}` : ''}`)
      for (const e of j.transcriptEntries || []) {
        const at = new Date(e.startTime).getTime()
        entries.push({ at: e.startTime, sec: t0 ? Math.max(0, Math.round((at - t0) / 1000)) : null,
          who: people.get(e.participant) || 'Someone', text: e.text || '', lang: e.languageCode || '' })
      }
      et = j.nextPageToken || ''
    } while (et && entries.length < 5000)
  }
  entries.sort((a, b) => String(a.at).localeCompare(String(b.at)))
  const out = { source: entries.length ? 'meet' : 'none', entries }
  transcriptCache.set(conferenceName, out)
  if (transcriptCache.size > 300) transcriptCache.delete(transcriptCache.keys().next().value)
  return out
}

callAuditRouter.get('/hc/:id', ah(async (req, res) => {
  if (!(await meetTablesExist())) return res.status(404).json({ error: 'not found' })
  const { rows: [r] } = await query(
    `SELECT r.id, r.start_at AS at, r.end_at, r.lead_phone AS phone, r.s3_key, r.conference_name, r.google_email,
            l.name AS lead_name, u.name AS coach_name, ${HC_TAG} AS tag
       FROM meet_recordings r LEFT JOIN leads l ON l.phone = r.lead_phone LEFT JOIN users u ON u.id = r.coach_id
      WHERE r.id = $1 AND r.status = 'copied'`, [Number(req.params.id) || 0])
  if (!r) return res.status(404).json({ error: 'video not found' })
  const { s3_key: key, conference_name: conf, google_email: email, ...video } = r
  video.url = key && s3Enabled() ? await s3SignedUrl(key, 3 * 3600) : null
  if (!video.url) video.note = 'The video plays on the live server (this computer has no S3 access).'
  let transcript
  try { transcript = await meetTranscript(conf, email, r.at) } catch (e) {
    transcript = { source: 'error', entries: [], error: String(e.message || e).slice(0, 200) }
  }
  res.set('Cache-Control', 'no-store')
  res.json({ video, transcript, history: await leadHistory(r.phone) })
}))
