// Google Meet links + recordings → S3 (the user's call, 2026-11-23).
//
// Tables are made by the FIRST write, not at start-up: a local server shares the
// live database, so nothing is created until the feature is really used.
//   meet_accounts   — app user ⇄ their @myheathschool.net Google account
//   meet_links      — the Meet room the app made for a lead's 1:1 (one per lead+coach)
//   meet_recordings — every recording seen in a coach's Meet, its lead and S3 copy
//
// The recordings job (Developer → Cron Jobs → "Meet recordings") looks at every
// linked coach's meetings — app-made AND ones the coach started themself — every
// 10 minutes. ONLY app-made rooms are matched to their lead (for certain); every
// other recording — a coach's own link or a meeting they started — waits as
// "unmatched" for an admin to assign (the user's rule, 2026-11-27: no name or time
// guessing). Only matched recordings are copied into S3.
import { query } from '../db.js'
import { s3Enabled, s3Put, s3SignedUrl, s3Delete } from './storage.js'
import { listConferences, listRecordings, listParticipants, listParticipantSessions, participantName, driveFile, meetConfigured } from './google-meet.js'
import { namesDuring, peopleDuring, MATCH_WINDOW_MS } from './meet-match.js'

let _ready = null
let _seen = false
export function ensureMeetTables() {
  if (!_ready) {
    _ready = query(`CREATE TABLE IF NOT EXISTS meet_accounts (
        user_id INT PRIMARY KEY,
        google_email TEXT NOT NULL,
        checked_at TIMESTAMPTZ,
        updated_by TEXT NOT NULL DEFAULT '',
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now() )`)
      .then(() => query(`CREATE TABLE IF NOT EXISTS meet_links (
        id BIGSERIAL PRIMARY KEY,
        lead_phone TEXT NOT NULL,
        coach_id INT,
        google_email TEXT NOT NULL,
        space_name TEXT NOT NULL,                 -- "spaces/abc123" (a coach's own reused link can serve many leads)
        meeting_uri TEXT NOT NULL,
        meeting_code TEXT NOT NULL DEFAULT '',
        auto_record BOOLEAN NOT NULL DEFAULT false,
        own BOOLEAN NOT NULL DEFAULT false,       -- pasted by the coach (made in Meet / Calendar), not made by the app
        created_by INT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now() )`))
      .then(() => query(`CREATE INDEX IF NOT EXISTS meet_links_lead_idx ON meet_links (lead_phone, coach_id, id DESC)`))
      .then(() => query(`CREATE INDEX IF NOT EXISTS meet_links_space_idx ON meet_links (space_name)`))
      .then(() => query(`CREATE TABLE IF NOT EXISTS meet_recordings (
        id BIGSERIAL PRIMARY KEY,
        recording_name TEXT NOT NULL UNIQUE,      -- "conferenceRecords/x/recordings/y"
        conference_name TEXT NOT NULL,
        space_name TEXT NOT NULL DEFAULT '',
        coach_id INT,
        google_email TEXT NOT NULL DEFAULT '',
        lead_phone TEXT,
        match_kind TEXT,                          -- link | auto | manual
        participants JSONB NOT NULL DEFAULT '[]'::jsonb,
        start_at TIMESTAMPTZ,
        end_at TIMESTAMPTZ,
        drive_file_id TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'processing', -- processing | unmatched | copying | copied | failed | ignored
        s3_key TEXT,
        size BIGINT,
        error TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now() )`))
      .then(() => query(`CREATE INDEX IF NOT EXISTS meet_rec_lead_idx ON meet_recordings (lead_phone, start_at DESC)`))
      .then(() => query(`CREATE INDEX IF NOT EXISTS meet_rec_status_idx ON meet_recordings (status, start_at DESC)`))
      .then(() => { _seen = true })
      .catch((e) => { _ready = null; throw e })
  }
  return _ready
}
// Reads never create tables: false = the feature was never used, so nothing exists.
export async function meetTablesExist() {
  if (_seen) return true
  const { rows } = await query(`SELECT to_regclass('public.meet_recordings') IS NOT NULL AS ok`)
  if (rows[0]?.ok === true) _seen = true
  return _seen
}

// ---- S3 copy -------------------------------------------------------------------
const pad = (n) => String(n).padStart(2, '0')
function recordingKey(r) {
  const d = r.start_at ? new Date(r.start_at) : new Date()
  const phone = String(r.lead_phone || 'x').replace(/\D/g, '') || 'x'
  return `consult-recordings/${d.getUTCFullYear()}/${pad(d.getUTCMonth() + 1)}/${phone}_c${r.coach_id || 0}_${r.id}.mp4`
}

// Copy one matched recording Drive → S3 (streamed; a 1-hour video never sits in memory).
export async function copyRecording(id) {
  if (!s3Enabled()) return 'no bucket'
  const { rows: [r] } = await query(
    `UPDATE meet_recordings SET status = 'copying', error = NULL, updated_at = now()
      WHERE id = $1 AND lead_phone IS NOT NULL AND drive_file_id <> '' AND (status IN ('processing','failed','unmatched') OR (status = 'copying' AND updated_at < now() - interval '45 minutes'))
      RETURNING *`, [id])   // a fresh 'copying' row is another run's — never copied twice at once
  if (!r) return 'skipped'
  try {
    const f = await driveFile(r.google_email, r.drive_file_id)
    const key = recordingKey(r)
    await s3Put(key, f.stream, f.mime || 'video/mp4', f.size ? { ContentLength: f.size } : {})
    await query(`UPDATE meet_recordings SET status = 'copied', s3_key = $2, size = $3, updated_at = now() WHERE id = $1`, [id, key, f.size || null])
    return 'copied'
  } catch (e) {
    await query(`UPDATE meet_recordings SET status = 'failed', error = $2, updated_at = now() WHERE id = $1`, [id, String(e.message || e).slice(0, 500)])
    return 'failed'
  }
}

// ---- matching ------------------------------------------------------------------
// The lead an app-made room was saved for — certain, no names involved. A room saved
// for ONE lead is that lead; one saved for several (rare) goes to the lead whose 1:1
// is nearest, within ±180 min and clearly nearer than the next.
// → { phone, many } (phone null = no lead could be told apart).
// ONLY rooms the app made for a 1:1 (the user's rule, 2026-11-27: "match it with the
// video link the app is generating so the matching will never be wrong"). A coach's
// own personal link is one room for many patients, so a call there is never filed
// by itself — the admin assigns it from Unmatched recordings.
async function leadForSpace(spaceName, startAt) {
  if (!spaceName) return { phone: null, many: false }
  const { rows } = await query(
    `SELECT DISTINCT ON (k.lead_phone) k.lead_phone, l.appt_at
       FROM meet_links k LEFT JOIN leads l ON l.phone = k.lead_phone
      WHERE k.space_name = $1 AND k.own IS NOT TRUE
      ORDER BY k.lead_phone, k.id DESC`, [spaceName])
  if (!rows.length) return { phone: null, many: false }
  if (rows.length === 1) return { phone: rows[0].lead_phone, many: false }
  const t = startAt ? new Date(startAt).getTime() : NaN
  const near = rows
    .map((r) => ({ phone: r.lead_phone, gap: r.appt_at && Number.isFinite(t) ? Math.abs(new Date(r.appt_at).getTime() - t) : Infinity }))
    .filter((r) => r.gap <= MATCH_WINDOW_MS)
    .sort((a, b) => a.gap - b.gap)
  // the nearest must be clearly nearer (15 min) than the next, or it's a guess
  const sure = near.length === 1 || (near.length > 1 && near[1].gap - near[0].gap >= 15 * 60 * 1000)
  return { phone: sure ? near[0].phone : null, many: true }
}

// Everyone in a meeting with each join → leave. false = Google wouldn't say
// (then a meeting with several recordings goes to the admin rather than a guess).
async function peopleWithSessions(email, conferenceName) {
  try {
    const ps = await listParticipants(email, conferenceName)
    const out = []
    for (const p of ps) {
      const name = participantName(p)   // '' kept: a nameless guest still counts as a person
      const ss = await listParticipantSessions(email, p.name)
      out.push({ name, sessions: ss.map((s) => ({ start: s.startTime ? new Date(s.startTime) : null, end: s.endTime ? new Date(s.endTime) : null })) })
    }
    return out
  } catch { return false }
}

// ---- one pass over one coach ---------------------------------------------------
async function syncCoach(acc, sinceIso, items) {
  const counts = { seen: 0, matched: 0, unmatched: 0, processing: 0, solo: 0 }
  const confs = await listConferences(acc.google_email, sinceIso)
  for (const conf of confs) {
    const recs = await listRecordings(acc.google_email, conf.name)
    if (!recs.length) continue
    const { rows: known } = await query(`SELECT recording_name, status FROM meet_recordings WHERE conference_name = $1`, [conf.name])
    const done = new Map(known.map((k) => [k.recording_name, k.status]))
    let people = null       // [{ name, sessions }] for the whole meeting, or false = Google wouldn't say
    let here = []           // who was in during THIS recording (saved on the row for the admin's review)
    for (const rec of recs) {
      const prev = done.get(rec.name)
      if (prev && prev !== 'processing') continue          // already decided (copied / unmatched / ignored / failed)
      counts.seen += 1
      const ready = rec.state === 'FILE_GENERATED' && rec.driveDestination?.file
      // Each recording by its OWN start, not the meeting's: one room can hold several
      // patients back to back, one recording each (see namesDuring in meet-match.js).
      const start = new Date(rec.startTime || conf.startTime)
      const end = rec.endTime ? new Date(rec.endTime) : null
      const byLink = await leadForSpace(conf.space, start.toISOString())
      let phone = byLink.phone
      let kind = phone ? 'link' : null
      here = []
      let solo = false
      // Only ONE person in the call (the coach waiting alone, or the patient) → not a
      // consultation: kept on the row but 'ignored' — never copied, never shown (the
      // user's call, 2026-11-27). If Google won't say who was there, it is filed.
      if (phone && ready) {
        if (people === null) people = await peopleWithSessions(acc.google_email, conf.name)
        if (people !== false) {
          here = namesDuring(people, start, end)
          solo = peopleDuring(people, start, end) <= 1
        }
      }
      // Not in an app-made room → Unmatched; NO guessing by name or time (the user's
      // rule, 2026-11-27). Who was in it is still saved so the admin can see whose
      // call it was in the Review list.
      if (!phone && ready) {
        if (people === null) people = await peopleWithSessions(acc.google_email, conf.name)
        here = people !== false ? namesDuring(people, start, end)
          : (await listParticipants(acc.google_email, conf.name).catch(() => [])).map(participantName).filter(Boolean)
      }
      const status = !ready ? 'processing' : solo ? 'ignored' : phone ? 'processing' : 'unmatched'
      const { rows: [row] } = await query(
        `INSERT INTO meet_recordings (recording_name, conference_name, space_name, coach_id, google_email, lead_phone, match_kind,
                                      participants, start_at, end_at, drive_file_id, status, error)
              VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10,$11,$12,$13)
         ON CONFLICT (recording_name) DO UPDATE SET lead_phone = COALESCE(meet_recordings.lead_phone, EXCLUDED.lead_phone),
               match_kind = COALESCE(meet_recordings.match_kind, EXCLUDED.match_kind), participants = EXCLUDED.participants,
               end_at = EXCLUDED.end_at, drive_file_id = EXCLUDED.drive_file_id,
               status = CASE WHEN meet_recordings.status = 'processing' THEN EXCLUDED.status ELSE meet_recordings.status END,
               error = CASE WHEN meet_recordings.status = 'processing' THEN EXCLUDED.error ELSE meet_recordings.error END,
               updated_at = now()
         RETURNING id, lead_phone, status`,
        [rec.name, conf.name, conf.space || '', acc.user_id, acc.google_email, phone, kind,
          JSON.stringify(here), rec.startTime || conf.startTime || null, rec.endTime || conf.endTime || null,
          rec.driveDestination?.file || '', status, solo ? 'Only one person was in the call — not a consultation' : null])
      if (!ready) { counts.processing += 1; continue }
      if (row.status === 'ignored') { counts.solo += 1; continue }
      if (row.lead_phone) {
        counts.matched += 1
        const out = await copyRecording(row.id)
        items.push({ phone: row.lead_phone, note: `${acc.coach_name || acc.google_email}: recording ${out} (${kind || 'manual'})` })
      } else counts.unmatched += 1
    }
  }
  return counts
}

// The whole pass (every linked coach). First pass of a server's life looks back 30
// days (Google keeps meeting records ~30 days); later passes look back 2 days.
// Retention (the user's call, 2026-11-24): a consult recording is kept 90 days from
// the meeting, then its S3 copy is deleted and the row marked 'expired' (the row
// stays, so the sync never copies it again). Unmatched ones that old just expire.
// The coach's own Google Drive copy is not touched (the app can only read Drive).
export const MEET_RECORDING_DAYS = 90
let lastPurgeAt = 0
export async function purgeOldMeetRecordings() {
  const { rows } = await query(
    `SELECT id, s3_key FROM meet_recordings
      WHERE status NOT IN ('expired','ignored')
        AND COALESCE(start_at, end_at, created_at) < now() - interval '${MEET_RECORDING_DAYS} days'
      ORDER BY id LIMIT 500`)
  let deleted = 0
  for (const r of rows) {
    if (r.s3_key) { await s3Delete(r.s3_key); deleted += 1 }
    await query(`UPDATE meet_recordings SET status = 'expired', s3_key = NULL, updated_at = now() WHERE id = $1`, [r.id])
  }
  return { expired: rows.length, deleted }
}

let lookedBackFar = false
let syncing = false   // a big backfill can outlast the 10-min tick — never two passes at once
export async function runMeetSync() {
  if (syncing) return { note: 'Previous pass still copying — skipped' }
  syncing = true
  try { return await syncOnce() } finally { syncing = false }
}
async function syncOnce() {
  if (!meetConfigured()) return { note: 'Google Meet is not set up on this server' }
  if (!(await meetTablesExist())) return { note: 'No coach is linked to Google Meet yet' }
  const sinceIso = new Date(Date.now() - (lookedBackFar ? 2 : 30) * 24 * 3600 * 1000).toISOString()
  const { rows: accs } = await query(
    `SELECT a.user_id, a.google_email, u.name AS coach_name
       FROM meet_accounts a JOIN users u ON u.id = a.user_id
      WHERE u.enabled IS NOT FALSE`)   // a user switched OFF in All Users isn't watched (a paused coach still is)
  const items = []
  const total = { coaches: 0, seen: 0, matched: 0, unmatched: 0, processing: 0, solo: 0, errors: 0 }
  for (const acc of accs) {
    try {
      const c = await syncCoach(acc, sinceIso, items)
      total.coaches += 1
      for (const k of ['seen', 'matched', 'unmatched', 'processing', 'solo']) total[k] += c[k]
    } catch (e) {
      total.errors += 1
      items.push({ phone: '', note: `${acc.coach_name || acc.google_email}: ${String(e.message || e).slice(0, 160)}` })
    }
  }
  // Retry copies that failed (Drive hiccup, S3 blip) — at most 20 a pass.
  const { rows: retry } = await query(`SELECT id FROM meet_recordings WHERE lead_phone IS NOT NULL AND ((status = 'failed' AND updated_at < now() - interval '9 minutes') OR (status = 'copying' AND updated_at < now() - interval '45 minutes')) ORDER BY id LIMIT 20`)
  for (const r of retry) await copyRecording(r.id)
  lookedBackFar = true
  // Once a day: recordings past 90 days leave S3.
  let purged = null
  if (Date.now() - lastPurgeAt > 24 * 3600 * 1000) {
    try { purged = await purgeOldMeetRecordings(); lastPurgeAt = Date.now() }
    catch (e) { items.push({ phone: '', note: `90-day clean-up: ${String(e.message || e).slice(0, 160)}` }) }
  }
  return {
    note: `${total.coaches} coach(es) · ${total.matched} matched · ${total.unmatched} unmatched · ${total.processing} still processing${total.solo ? ` · ${total.solo} skipped (one person only)` : ''}${total.errors ? ` · ${total.errors} error(s)` : ''}${purged?.expired ? ` · ${purged.expired} over ${MEET_RECORDING_DAYS} days removed` : ''}`,
    counts: total, items,
  }
}

// Rows for the 1:1 form / Appointment page, with short-lived play links.
export async function recordingsForLead(phone) {
  if (!(await meetTablesExist())) return []
  const { rows } = await query(
    `SELECT r.id, r.status, r.match_kind, r.start_at, r.end_at, r.size, r.s3_key, r.error, u.name AS coach_name
       FROM meet_recordings r LEFT JOIN users u ON u.id = r.coach_id
      WHERE r.lead_phone = $1 AND r.status <> 'ignored'
      ORDER BY r.start_at DESC NULLS LAST`, [phone])
  return Promise.all(rows.map(async ({ s3_key: key, ...r }) => ({
    ...r, url: key && r.status === 'copied' && s3Enabled() ? await s3SignedUrl(key, 3 * 3600) : null,
    // Copied, but this server has no video storage keys (local copies never do) → no play link;
    // the page says so instead of a bare "Recorded" (the user's call, 2026-12-03).
    noPlay: r.status === 'copied' && !(key && s3Enabled()) ? (key ? 'no_storage' : 'no_file') : null,
  })))
}
