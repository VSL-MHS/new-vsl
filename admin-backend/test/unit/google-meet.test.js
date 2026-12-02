// Google Meet (lib/google-meet.js + lib/meet-recordings.js) — Google, the DB and S3
// are all MOCKED: no network, no database, no bucket. A throw-away RSA key stands
// in for the real service-account key.
import crypto from 'node:crypto'
import { describe, test, expect, beforeEach, afterEach, vi } from 'vitest'

vi.mock('../../src/db.js', () => ({ query: vi.fn(), pool: {} }))
vi.mock('../../src/lib/storage.js', () => ({
  s3Enabled: vi.fn(() => true), s3Put: vi.fn(async (k) => k), s3Delete: vi.fn(async () => {}), s3SignedUrl: vi.fn(async (k) => `https://signed/${k}`),
}))
vi.mock('../../src/lib/meet-match.js', async (orig) => ({ ...(await orig()), matchRecording: vi.fn(() => null) }))

import { query } from '../../src/db.js'
import { s3Put, s3Delete } from '../../src/lib/storage.js'
import { matchRecording } from '../../src/lib/meet-match.js'
import { tokenFor, checkAccount, createSpace, getSpace, meetingCodeOf, meetConfigured, _resetMeetKeyForTest } from '../../src/lib/google-meet.js'
import { runMeetSync, purgeOldMeetRecordings } from '../../src/lib/meet-recordings.js'

const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 })
const KEY = { client_email: 'robot@test.iam.gserviceaccount.com', private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }), token_uri: 'https://oauth2.googleapis.com/token' }

const json = (body, status = 200) => ({ ok: status < 400, status, statusText: '', json: async () => body,
  body: new ReadableStream({ start(c) { c.enqueue(new Uint8Array([1, 2, 3])); c.close() } }) })
let calls
function fakeGoogle(handler) {
  calls = []
  globalThis.fetch = vi.fn(async (url, init = {}) => {
    calls.push({ url: String(url), init })
    if (String(url).includes('oauth2.googleapis.com/token')) {
      const sub = JSON.parse(Buffer.from(String(init.body.get('assertion')).split('.')[1], 'base64url')).sub
      if (sub.startsWith('nobody')) return json({ error: 'invalid_grant', error_description: 'Invalid email or User ID' }, 400)
      return json({ access_token: `tok-${sub}`, expires_in: 3600 })
    }
    return handler(String(url), init)
  })
}

const realFetch = globalThis.fetch
beforeEach(() => {
  process.env.GOOGLE_MEET_SA_JSON = JSON.stringify(KEY)
  delete process.env.GOOGLE_MEET_SA_FILE
  _resetMeetKeyForTest()
  query.mockReset(); s3Put.mockClear(); matchRecording.mockReset(); matchRecording.mockReturnValue(null)
})
afterEach(() => { globalThis.fetch = realFetch })

describe('accounts + tokens', () => {
  test('no key → not configured, and a clear error', async () => {
    delete process.env.GOOGLE_MEET_SA_JSON; _resetMeetKeyForTest()
    expect(meetConfigured()).toBe(false)
    await expect(tokenFor('a@myheathschool.net')).rejects.toThrow(/not set up/)
  })

  test('signs a JWT for the coach and reuses the token', async () => {
    fakeGoogle(() => json({}))
    expect(await tokenFor('Deva@MyHeathSchool.net')).toBe('tok-deva@myheathschool.net')
    await tokenFor('deva@myheathschool.net')
    expect(calls.filter((c) => c.url.includes('/token'))).toHaveLength(1)
  })

  test('wrong domain is refused before calling Google', async () => {
    fakeGoogle(() => json({}))
    await expect(checkAccount('deva@gmail.com')).rejects.toThrow(/@myheathschool\.net/)
    expect(calls).toHaveLength(0)
  })

  test('an account Google does not know → plain message', async () => {
    fakeGoogle(() => json({}))
    await expect(checkAccount('nobody@myheathschool.net')).rejects.toThrow(/not an account in myheathschool\.net/)
  })
})

describe('createSpace', () => {
  test('asks for auto recording + transcript', async () => {
    fakeGoogle((url, init) => json({ name: 'spaces/abc', meetingUri: 'https://meet.google.com/abc-defg-hij', meetingCode: 'abc-defg-hij', echo: JSON.parse(init.body) }))
    const s = await createSpace('deva@myheathschool.net')
    expect(s.autoRecord).toBe(true)
    expect(s.echo.config.artifactConfig.recordingConfig.autoRecordingGeneration).toBe('ON')
    expect(s.echo.config.accessType).toBe('TRUSTED')
  })

  test('falls back to a plain room when Google refuses artifactConfig', async () => {
    fakeGoogle((url, init) => (JSON.parse(init.body).config.artifactConfig
      ? json({ error: { message: 'Invalid JSON payload: artifactConfig' } }, 400)
      : json({ name: 'spaces/x', meetingUri: 'https://meet.google.com/x' })))
    const s = await createSpace('deva@myheathschool.net')
    expect(s.autoRecord).toBe(false)
    expect(s.name).toBe('spaces/x')
  })
})

describe('runMeetSync', () => {
  // One coach, one finished meeting with one ready recording.
  // links = rows the room was saved for: [{ lead_phone, appt_at }]
  // sessions = { p1: [[from, to]], p2: [...] } — who was in the call when (absent = Google won't say).
  function world({ linkedLead = null, links = linkedLead ? [{ lead_phone: linkedLead, appt_at: '2026-11-23T09:30:00Z' }] : [], sessions = null } = {}) {
    const rows = []
    query.mockImplementation(async (text, params) => {
      if (/to_regclass\('public\.meet_recordings'\)/.test(text)) return { rows: [{ ok: true }] }
      if (/FROM meet_accounts a JOIN users/.test(text)) return { rows: [{ user_id: 7, google_email: 'deva@myheathschool.net', coach_name: 'Deva' }] }
      if (/SELECT recording_name, status FROM meet_recordings/.test(text)) return { rows: [] }
      // The sync must ask for app-made rooms only (own IS NOT TRUE) — modelled here.
      if (/FROM meet_links k LEFT JOIN leads/.test(text)) return { rows: /own IS NOT TRUE/.test(text) ? links.filter((l) => !l.own) : links }
      if (/FROM leads l\s+WHERE l\.hc_user_id/.test(text)) return { rows: [{ phone: '9000000001', name: 'Ravi', appt_at: '2026-11-23T09:30:00Z' }] }
      if (/INSERT INTO meet_recordings/.test(text)) { const r = { id: 1, lead_phone: params[5], status: params[11], participants: JSON.parse(params[7]) }; rows.push(r); return { rows: [r] } }
      if (/UPDATE meet_recordings SET status = 'copying'/.test(text)) return { rows: [{ id: 1, lead_phone: rows[0].lead_phone, coach_id: 7, google_email: 'deva@myheathschool.net', drive_file_id: 'f1', start_at: '2026-11-23T09:31:00Z' }] }
      return { rows: [], rowCount: 0 }
    })
    fakeGoogle((url) => {
      if (url.includes('/conferenceRecords?')) return json({ conferenceRecords: [{ name: 'conferenceRecords/c1', space: 'spaces/s1', startTime: '2026-11-23T09:31:00Z', endTime: '2026-11-23T10:02:00Z' }] })
      if (url.endsWith('/recordings?pageSize=100')) return json({ recordings: [{ name: 'conferenceRecords/c1/recordings/r1', state: 'FILE_GENERATED', driveDestination: { file: 'f1' } }] })
      if (url.endsWith('/participants?pageSize=100')) return json({ participants: [{ name: 'conferenceRecords/c1/participants/p1', signedinUser: { displayName: 'Deva' } }, { name: 'conferenceRecords/c1/participants/p2', anonymousUser: { displayName: 'Ravi K' } }] })
      const ps = url.match(/participants\/(p\d)\/participantSessions/)
      if (ps && sessions) return json({ participantSessions: (sessions[ps[1]] || []).map(([startTime, endTime]) => ({ startTime, endTime })) })
      if (url.includes('/drive/v3/files/f1?fields')) return json({ size: '3', mimeType: 'video/mp4' })
      if (url.includes('/drive/v3/files/f1?alt=media')) return json({})
      return json({}, 404)
    })
    return rows
  }

  test('an app-made room is filed under its lead for certain and copied to S3', async () => {
    const rows = world({ linkedLead: '9000000001' })
    const out = await runMeetSync()
    expect(matchRecording).not.toHaveBeenCalled()
    expect(rows[0].lead_phone).toBe('9000000001')
    expect(s3Put).toHaveBeenCalledTimes(1)
    expect(s3Put.mock.calls[0][0]).toMatch(/^consult-recordings\/2026\/11\/9000000001_c7_1\.mp4$/)
    expect(out.counts.matched).toBe(1)
  })

  // The user's rule (2026-11-27): a recording with only ONE person in it is not a consultation.
  test('only the coach in the call (patient never came) → skipped, not copied, not shown', async () => {
    const rows = world({ linkedLead: '9000000001', sessions: { p1: [['2026-11-23T09:31:00Z', '2026-11-23T10:02:00Z']], p2: [] } })
    const out = await runMeetSync()
    expect(rows[0].status).toBe('ignored')
    expect(s3Put).not.toHaveBeenCalled()
    expect(out.counts.solo).toBe(1)
    expect(out.counts.matched).toBe(0)
  })

  test('coach and patient both in the call → filed and copied as usual', async () => {
    const rows = world({ linkedLead: '9000000001', sessions: {
      p1: [['2026-11-23T09:31:00Z', '2026-11-23T10:02:00Z']],
      p2: [['2026-11-23T09:33:00Z', '2026-11-23T10:01:00Z']],
    } })
    await runMeetSync()
    expect(rows[0].lead_phone).toBe('9000000001')
    expect(s3Put).toHaveBeenCalledTimes(1)
  })

  test('the patient only looked in for a few seconds → still one person → skipped', async () => {
    const rows = world({ linkedLead: '9000000001', sessions: {
      p1: [['2026-11-23T09:31:00Z', '2026-11-23T10:02:00Z']],
      p2: [['2026-11-23T09:40:00Z', '2026-11-23T09:40:20Z']],
    } })
    await runMeetSync()
    expect(rows[0].status).toBe('ignored')
  })

  // The user's rule (2026-11-27): only the app-made link files a video — no name or time guess.
  test('a coach-made meeting is never guessed by name → Unmatched, with who was in it', async () => {
    const rows = world()       // a lead "Ravi" has a 1:1 right then — still not guessed
    await runMeetSync()
    expect(matchRecording).not.toHaveBeenCalled()
    expect(rows[0].lead_phone).toBe(null)
    expect(rows[0].status).toBe('unmatched')
    expect(rows[0].participants).toContain('Ravi K')   // shown to the admin in Review
    expect(s3Put).not.toHaveBeenCalled()               // never copied until it has a lead
  })

  test('a coach\'s OWN link saved for one lead → Unmatched, even right at their 1:1', async () => {
    const rows = world({ links: [{ lead_phone: '9000000001', appt_at: '2026-11-23T09:30:00Z', own: true }] })
    await runMeetSync()
    expect(rows[0].lead_phone).toBe(null)
    expect(rows[0].status).toBe('unmatched')
    expect(s3Put).not.toHaveBeenCalled()
  })

  test('a coach\'s own link reused for several leads → Unmatched (one room, many patients)', async () => {
    const rows = world({ links: [
      { lead_phone: '9000000001', appt_at: '2026-11-23T09:30:00Z', own: true },
      { lead_phone: '9000000002', appt_at: '2026-11-23T12:00:00Z', own: true },
    ] })
    await runMeetSync()
    expect(rows[0].status).toBe('unmatched')
    expect(s3Put).not.toHaveBeenCalled()
  })

  test('an app-made room saved for two leads with 1:1s about as near → waits for an admin', async () => {
    const rows = world({ links: [
      { lead_phone: '9000000001', appt_at: '2026-11-23T09:25:00Z' },
      { lead_phone: '9000000002', appt_at: '2026-11-23T09:35:00Z' },
    ] })
    await runMeetSync()
    expect(matchRecording).not.toHaveBeenCalled()
    expect(rows[0].status).toBe('unmatched')
    expect(s3Put).not.toHaveBeenCalled()
  })
})

describe('90-day retention', () => {
  test('old recordings leave S3 and are marked expired; unmatched ones just expire', async () => {
    const updates = []
    query.mockImplementation(async (text, params) => {
      if (/SELECT id, s3_key FROM meet_recordings/.test(text)) {
        expect(text).toMatch(/interval '90 days'/)
        expect(text).toMatch(/NOT IN \('expired','ignored'\)/)
        return { rows: [{ id: 1, s3_key: 'consult-recordings/2026/08/a.mp4' }, { id: 2, s3_key: null }] }
      }
      if (/SET status = 'expired'/.test(text)) { updates.push(params[0]); return { rowCount: 1 } }
      return { rows: [] }
    })
    s3Delete.mockClear()
    expect(await purgeOldMeetRecordings()).toEqual({ expired: 2, deleted: 1 })
    expect(s3Delete).toHaveBeenCalledWith('consult-recordings/2026/08/a.mp4')
    expect(updates).toEqual([1, 2])
  })
})

describe('own links', () => {
  test('meetingCodeOf reads every way a link is pasted', () => {
    expect(meetingCodeOf('https://meet.google.com/abc-defg-hij?authuser=0')).toBe('abc-defg-hij')
    expect(meetingCodeOf(' meet.google.com/ABC-DEFG-HIJ ')).toBe('abc-defg-hij')
    expect(meetingCodeOf('abcdefghij')).toBe('abc-defg-hij')
    expect(meetingCodeOf('https://zoom.us/j/123')).toBe(null)
    expect(meetingCodeOf('meet.google.com/lookup/team')).toBe(null)
  })

  test('a room not in the coach\'s account is refused with a plain reason', async () => {
    fakeGoogle(() => json({ error: { message: 'Requested entity was not found.' } }, 404))
    await expect(getSpace('deva@myheathschool.net', 'abc-defg-hij')).rejects.toThrow(/isn’t a meeting in deva@myheathschool\.net/)
  })

  test('the coach\'s own room resolves to its space', async () => {
    fakeGoogle((url) => json({ name: 'spaces/own1', meetingUri: 'https://meet.google.com/abc-defg-hij', meetingCode: 'abc-defg-hij', url }))
    const sp = await getSpace('deva@myheathschool.net', 'abc-defg-hij')
    expect(sp.name).toBe('spaces/own1')
    expect(sp.url).toBe('https://meet.googleapis.com/v2/spaces/abc-defg-hij')
  })
})
