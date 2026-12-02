// Google Meet for health-coach 1:1s (the user's call, 2026-11-23).
//
// One Google service account (project mhs-vsl-meet) with DOMAIN-WIDE DELEGATION in
// the myheathschool.net Workspace acts AS each coach — so a meeting the app makes is
// hosted by that coach, records into that coach's Drive, and the coach can admit the
// patient. No coach ever signs in to Google from our app.
//
// The key is NEVER in the repo. A server reads it from either:
//   GOOGLE_MEET_SA_FILE = /path/to/key.json     (preferred — a file only the app can read)
//   GOOGLE_MEET_SA_JSON = {...the whole key...} (one line)
// Without one, meetConfigured() is false and every Meet feature says "not set up".
import fs from 'node:fs'
import crypto from 'node:crypto'
import { Readable } from 'node:stream'

export const MEET_SCOPES = [
  'https://www.googleapis.com/auth/meetings.space.created',   // create rooms as the coach
  'https://www.googleapis.com/auth/meetings.space.readonly',  // read meetings, recordings, participants
  'https://www.googleapis.com/auth/calendar.events',          // (spare — calendar entries later)
  'https://www.googleapis.com/auth/drive.meet.readonly',      // read ONLY Meet-made Drive files
]
// The Workspace domain coach accounts must belong to (delegation only works there).
export const meetDomain = () => (process.env.GOOGLE_MEET_DOMAIN || 'myheathschool.net').toLowerCase()

let _key // undefined = not read yet, null = none
function serviceKey() {
  if (_key !== undefined) return _key
  _key = null
  try {
    const raw = process.env.GOOGLE_MEET_SA_FILE
      ? fs.readFileSync(process.env.GOOGLE_MEET_SA_FILE, 'utf8')
      : process.env.GOOGLE_MEET_SA_JSON || ''
    if (raw) {
      const k = JSON.parse(raw)
      if (k.client_email && k.private_key) _key = k
    }
  } catch (e) { console.warn('[meet] could not read the service-account key:', e.message) }
  return _key
}
export const meetConfigured = () => Boolean(serviceKey())
export const _resetMeetKeyForTest = () => { _key = undefined; tokens.clear() }

// ---- access tokens (one per coach email, reused until 5 min before expiry) -------
const tokens = new Map()   // email → { token, exp }
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url')

export class MeetError extends Error {
  constructor(message, { status = 502, code = '' } = {}) { super(message); this.status = status; this.code = code }
}

// Plain-language reason for Google's token refusals (shown on All Users → Test).
function tokenProblem(j, email) {
  const e = `${j.error || ''} ${j.error_description || ''}`
  if (/invalid_grant/.test(e) && /account|user|subject/i.test(e)) return `${email} is not an account in ${meetDomain()}.`
  if (/unauthorized_client/.test(e)) return 'Google has not approved the app for this (domain-wide delegation is missing or still taking effect).'
  if (/invalid_grant/.test(e)) return `Google refused ${email} — check the spelling.`
  return `Google refused the sign-in (${(j.error || 'error')}).`
}

export async function tokenFor(email) {
  const sub = String(email || '').trim().toLowerCase()
  if (!sub) throw new MeetError('No Google Meet account is set for this coach.', { status: 409, code: 'no_account' })
  const key = serviceKey()
  if (!key) throw new MeetError('Google Meet is not set up on this server.', { status: 503, code: 'not_configured' })
  const hit = tokens.get(sub)
  if (hit && hit.exp > Date.now() + 5 * 60 * 1000) return hit.token
  const now = Math.floor(Date.now() / 1000)
  const unsigned = `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64({
    iss: key.client_email, sub, scope: MEET_SCOPES.join(' '),
    aud: key.token_uri || 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600,
  })}`
  const sig = crypto.sign('RSA-SHA256', Buffer.from(unsigned), key.private_key).toString('base64url')
  const r = await fetch(key.token_uri || 'https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${unsigned}.${sig}` }),
  })
  const j = await r.json().catch(() => ({}))
  if (!j.access_token) throw new MeetError(tokenProblem(j, sub), { status: 409, code: 'token_refused' })
  tokens.set(sub, { token: j.access_token, exp: Date.now() + (Number(j.expires_in) || 3600) * 1000 })
  return j.access_token
}

async function gapi(email, url, init = {}) {
  const token = await tokenFor(email)
  const r = await fetch(url, { ...init, headers: { authorization: `Bearer ${token}`, ...(init.body ? { 'content-type': 'application/json' } : {}), ...init.headers } })
  if (init.raw) return r
  const j = await r.json().catch(() => ({}))
  if (!r.ok) throw new MeetError(`Google ${r.status}: ${j.error?.message || r.statusText}`.slice(0, 300), { status: r.status >= 500 ? 502 : r.status, code: j.error?.status || '' })
  return j
}

// All Users → Test: can the app act as this person, and do they have Meet?
export async function checkAccount(email) {
  const e = String(email || '').trim().toLowerCase()
  if (!/^[^@\s]+@[^@\s]+$/.test(e)) throw new MeetError('Enter a Google email address.', { status: 400 })
  if (!e.endsWith(`@${meetDomain()}`)) throw new MeetError(`Use the coach's @${meetDomain()} account — the app can only act for that Workspace.`, { status: 400 })
  tokens.delete(e)
  await tokenFor(e)
  // A real read proves Meet is on for them (not just that the account exists).
  await gapi(e, 'https://meet.googleapis.com/v2/conferenceRecords?pageSize=1')
  return { email: e, ok: true }
}

// A new Meet room hosted by the coach, recording + transcript on from the start.
// Google added artifactConfig later than the rest — if a server's API refuses it,
// the room is made without it (the coach then presses Record) and we say so.
export async function createSpace(email) {
  const base = { accessType: 'TRUSTED', entryPointAccess: 'ALL' }
  const auto = {
    ...base,
    artifactConfig: {
      recordingConfig: { autoRecordingGeneration: 'ON' },
      transcriptionConfig: { autoTranscriptionGeneration: 'ON' },
    },
  }
  try {
    const s = await gapi(email, 'https://meet.googleapis.com/v2/spaces', { method: 'POST', body: JSON.stringify({ config: auto }) })
    return { ...s, autoRecord: true }
  } catch (e) {
    if (e.status !== 400) throw e
    const s = await gapi(email, 'https://meet.googleapis.com/v2/spaces', { method: 'POST', body: JSON.stringify({ config: base }) })
    return { ...s, autoRecord: false }
  }
}

// "https://meet.google.com/abc-defg-hij?authuser=0" / "meet.google.com/abc-defg-hij" /
// "abc-defg-hij" / "abcdefghij" → "abc-defg-hij"; anything else → null.
export function meetingCodeOf(input) {
  const s = String(input || '').trim().toLowerCase()
  const m = s.match(/^(?:https?:\/\/)?(?:meet\.google\.com\/)?([a-z]{3})-?([a-z]{4})-?([a-z]{3})(?:[/?#].*)?$/)
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null
}

// A coach's OWN Meet link (made in Meet / Calendar, not by the app) → its room.
// Meet looks a room up by its code too ("spaces/abc-defg-hij"). Only a room this
// coach's account can see is accepted — its recordings land in their Drive, so
// those are the only ones the app could ever fetch.
export async function getSpace(email, meetingCode) {
  try {
    return await gapi(email, `https://meet.googleapis.com/v2/spaces/${encodeURIComponent(meetingCode)}`)
  } catch (e) {
    if (e.status === 404 || e.status === 403 || e.status === 400) {
      throw new MeetError(`That link isn’t a meeting in ${email}. Make it while signed in to that account, or use Create Meet link.`, { status: 409, code: 'not_coach_space' })
    }
    throw e
  }
}

async function listAll(email, url, field) {
  const out = []
  let page = ''
  for (let i = 0; i < 20; i += 1) {
    const sep = url.includes('?') ? '&' : '?'
    const j = await gapi(email, `${url}${sep}pageSize=100${page ? `&pageToken=${encodeURIComponent(page)}` : ''}`)
    out.push(...(j[field] || []))
    if (!j.nextPageToken) break
    page = j.nextPageToken
  }
  return out
}

// Every meeting this coach HOSTED that ended since `sinceIso` — app-made or not.
export const listConferences = (email, sinceIso) =>
  listAll(email, `https://meet.googleapis.com/v2/conferenceRecords?filter=${encodeURIComponent(`end_time>="${sinceIso}"`)}`, 'conferenceRecords')
export const listRecordings = (email, conferenceName) =>
  listAll(email, `https://meet.googleapis.com/v2/${conferenceName}/recordings`, 'recordings')
export const listParticipants = (email, conferenceName) =>
  listAll(email, `https://meet.googleapis.com/v2/${conferenceName}/participants`, 'participants')
// When one participant was in the call: each join → leave ("conferenceRecords/x/participants/y").
export const listParticipantSessions = (email, participantName) =>
  listAll(email, `https://meet.googleapis.com/v2/${participantName}/participantSessions`, 'participantSessions')

// The name a participant showed in the call ("Ravi", "Guest", a phone dial-in…).
export function participantName(p) {
  return p?.signedinUser?.displayName || p?.anonymousUser?.displayName || p?.phoneUser?.displayName || ''
}

// Drive file size + a stream of its bytes (for the S3 copy — never held in memory).
export async function driveFile(email, fileId) {
  const meta = await gapi(email, `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?fields=id,name,size,mimeType&supportsAllDrives=true`)
  const r = await gapi(email, `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true`, { raw: true })
  if (!r.ok || !r.body) throw new MeetError(`Google Drive ${r.status} while downloading the recording`, { status: 502 })
  return { size: Number(meta.size || 0), mime: meta.mimeType || 'video/mp4', name: meta.name || '', stream: Readable.fromWeb(r.body) }
}
