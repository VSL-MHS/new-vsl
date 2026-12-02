// HC Lead Assign Agent (src/lib/hc-agent.js).
//   npm test                                     → logic tests (no database)
//   TEST_DATABASE_URL=postgres://…/scratch npm test
//                                                → also a full run in a throwaway
//                                                  schema that is dropped afterwards.
// NEVER point TEST_DATABASE_URL at production or staging.
import { test, describe, before, after } from 'node:test'
import assert from 'node:assert/strict'
import pg from 'pg'
import {
  normDemo, buildStats, scoreCoaches, pickFree, reasonFor, cleanSettings, hcAgentTick, FACTORS,
} from '../src/lib/hc-agent.js'

const male3544 = normDemo({ age: '35-44', gender: 'Male', location: 'Chennai', professional: 'Private Employee', sugar_level: '200-300' })

describe('logic', () => {
  test('details are normalised', () => {
    assert.deepEqual(male3544, { age: '35-44', gender: 'male', location: 'chennai', profession: 'private', sugar: '200-300' })
    assert.equal(normDemo({ location: ' Madurai. ' }).location, 'madurai')
  })
  test('settings are cleaned', () => {
    assert.deepEqual(cleanSettings({ enabled: 'yes', historyDays: 9, factors: ['age', 'bogus'] }),
      { enabled: false, historyDays: 30, factors: ['age'], deadlineMinutes: 30, slotMinutes: 60 })
  })
  test('the coach who converts people like this ranks first', () => {
    const hist = []
    // Coach 1: 8 of 10 similar people converted. Coach 2: 2 of 10. Coach 3: no history.
    for (let i = 0; i < 10; i++) hist.push({ coachId: 1, converted: i < 8, demo: male3544 })
    for (let i = 0; i < 10; i++) hist.push({ coachId: 2, converted: i < 2, demo: male3544 })
    const ranked = scoreCoaches(male3544, [1, 2, 3], buildStats(hist), FACTORS)
    assert.deepEqual(ranked.map((r) => r.coachId), [1, 3, 2])
  })
  test('one lucky sale does not top the list', () => {
    // Coach 1: 1 of 1. Coach 2: 24 of 40 (60%). Coach 3: 10 of 40 (team ≈ 43%).
    const female = normDemo({ gender: 'female' })
    const hist = [{ coachId: 1, converted: true, demo: female }]
    for (let i = 0; i < 40; i++) hist.push({ coachId: 2, converted: i < 24, demo: female })
    for (let i = 0; i < 40; i++) hist.push({ coachId: 3, converted: i < 10, demo: female })
    const ranked = scoreCoaches(female, [1, 2, 3], buildStats(hist), ['gender'])
    assert.deepEqual(ranked.map((r) => r.coachId), [2, 1, 3])
  })
  test('unticked details are ignored', () => {
    const hist = []
    for (let i = 0; i < 10; i++) hist.push({ coachId: 1, converted: i < 9, demo: { ...male3544, gender: 'male' } })
    for (let i = 0; i < 10; i++) hist.push({ coachId: 2, converted: i < 1, demo: { ...male3544, gender: 'male' } })
    const ranked = scoreCoaches(normDemo({ gender: 'male' }), [1, 2], buildStats(hist), [])
    assert.equal(ranked[0].coachId, 1) // falls back to overall rate, still coach 1
    assert.equal(ranked[0].parts.length, 0)
  })
  test('a busy coach is skipped for the next priority', () => {
    const ranked = [{ coachId: 1, parts: [] }, { coachId: 2, parts: [] }, { coachId: 3, parts: [] }]
    const t = Date.parse('2026-11-14T10:30:00Z')
    const busy = new Map([[1, [t]], [2, [t + 30 * 60000]]])
    const c = pickFree(ranked, busy, t, 60)
    assert.equal(c.pick.coachId, 3)
    assert.equal(c.priority, 3)
    assert.deepEqual(c.skipped.map((s) => s.coachId), [1, 2])
    assert.equal(pickFree(ranked, new Map([[1, [t + 60 * 60000]]]), t, 60).pick.coachId, 1) // an hour apart is free
  })
  test('the reason names the match and the skipped coaches', () => {
    const names = new Map([[1, 'Gokila'], [2, 'Swathika']])
    const pick = { coachId: 2, consults: 30, overall: 0.4, parts: [{ factor: 'age', value: '35-44', n: 10, conv: 5 }] }
    const r = reasonFor({ pick, priority: 2, skipped: [{ coachId: 1 }] }, names, '14 Nov, 4:00 pm')
    assert.match(r, /Gokila already has a 1:1 then/)
    assert.match(r, /priority #2: Swathika, who converts 50% of consults with similar people \(age 35-44\)/)
    assert.match(reasonFor({ pick: null }, names, '4 pm'), /waiting/)
  })
})

// ---------------- full run in a throwaway schema ----------------
const DB_URL = process.env.TEST_DATABASE_URL
const dbDescribe = DB_URL ? describe : describe.skip

dbDescribe('agent run against a scratch database', () => {
  const schema = `hcagent_${process.pid}_${Date.now()}`
  let admin
  const NOW = new Date('2026-11-14T04:30:00Z') // 10:00 IST
  const at = (h, m = 0) => new Date(Date.UTC(2026, 10, 14, h - 5, m - 30)) // IST hh:mm on 14 Nov
  const q = (text, params) => admin.query(text, params)
  before(async () => {
    admin = new pg.Client({ connectionString: DB_URL })
    await admin.connect()
    await admin.query(`CREATE SCHEMA ${schema}; SET search_path = ${schema};
      CREATE TABLE users (id INT PRIMARY KEY, name TEXT, role TEXT, enabled BOOLEAN DEFAULT true);
      CREATE TABLE leads (phone TEXT PRIMARY KEY, name TEXT, source TEXT, batch_code TEXT, converted BOOLEAN DEFAULT false,
        hc_status TEXT, hc_data JSONB DEFAULT '{}', hc_user_id INT, hc_assigned_at TIMESTAMPTZ, appt_at TIMESTAMPTZ,
        assigned_user_id INT, updated_at TIMESTAMPTZ DEFAULT now());
      CREATE TABLE call_notes (id SERIAL PRIMARY KEY, lead_phone TEXT, age TEXT, gender TEXT, location TEXT, professional TEXT,
        sugar_level TEXT, created_at TIMESTAMPTZ DEFAULT now());
      CREATE TABLE settings (key TEXT, funnel TEXT, value TEXT, PRIMARY KEY (key, funnel));
      CREATE TABLE hc_moves (id BIGSERIAL PRIMARY KEY, batch_id TEXT, lead_phone TEXT, lead_name TEXT, from_coach_id INT,
        to_coach_id INT, moved_by_id INT, moved_by_name TEXT, created_at TIMESTAMPTZ DEFAULT now());
      INSERT INTO users VALUES (1,'Coach Good','health_coach',true),(2,'Coach Mid','health_coach',true),
        (3,'Coach Off','health_coach',false),(50,'Setter S','telecaller',true);`)
    // History (consults in the last 30 days): Good converts males 35-44 well, Mid poorly.
    let n = 0
    const past = new Date(NOW.getTime() - 5 * 86400000)
    for (const [coach, wins, total] of [[1, 8, 10], [2, 2, 10]]) {
      for (let i = 0; i < total; i++) {
        const ph = `h${n++}`
        await admin.query(`INSERT INTO leads (phone, name, hc_status, hc_data, hc_user_id, converted) VALUES ($1,'x','done',$2,$3,$4)`,
          [ph, JSON.stringify({ status: i < wins ? 'paid' : 'not paid', saved_at: past.toISOString() }), coach, i < wins])
        await admin.query(`INSERT INTO call_notes (lead_phone, age, gender) VALUES ($1,'35-44','Male')`, [ph])
      }
    }
    // Upcoming 1:1s without a coach (all males 35-44):
    //   a 12:00 — Good is free → Good #1
    //   b 15:00 — Good busy at 15:00 → Mid #2
    //   c 17:00 — both busy at 17:00, still far away → waiting
    //   d 10:20 — both busy at 10:20, inside 30 min → needs you
    //   t TEST lead — never touched
    const up = [['a', at(12)], ['b', at(15)], ['c', at(17)], ['d', at(10, 20)]]
    for (const [ph, when] of up) {
      await admin.query(`INSERT INTO leads (phone, name, appt_at, assigned_user_id) VALUES ($1,$2,$3,50)`, [ph, `Lead ${ph}`, when])
      await admin.query(`INSERT INTO call_notes (lead_phone, age, gender) VALUES ($1,'35-44','Male')`, [ph])
    }
    await admin.query(`INSERT INTO leads (phone, name, appt_at, batch_code) VALUES ('t','Test',$1,'TEST')`, [at(13)])
    // Existing bookings that make coaches busy.
    for (const [ph, coach, when] of [['b1', 1, at(15)], ['c1', 1, at(17)], ['c2', 2, at(17, 15)], ['d1', 1, at(10, 30)], ['d2', 2, at(10)]]) {
      await admin.query(`INSERT INTO leads (phone, name, appt_at, hc_user_id) VALUES ($1,'busy',$2,$3)`, [ph, when, coach])
    }
  })
  after(async () => {
    await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`)
    await admin.end()
  })

  test('does nothing while OFF', async () => {
    const r = await hcAgentTick({ query: q, now: () => NOW })
    assert.equal(r.skipped, 'agent is off')
  })

  test('assigns, skips busy coaches, waits, and flags close ones', async () => {
    await admin.query(`INSERT INTO settings VALUES ('hc_agent','paid','{"enabled":true}')`)
    const r = await hcAgentTick({ query: q, now: () => NOW })
    assert.deepEqual(r, { assigned: 2, waiting: 1, needsYou: 1 })
    const coachOf = async (ph) => (await admin.query('SELECT hc_user_id FROM leads WHERE phone = $1', [ph])).rows[0].hc_user_id
    assert.equal(await coachOf('a'), 1)
    assert.equal(await coachOf('b'), 2)
    assert.equal(await coachOf('c'), null)
    assert.equal(await coachOf('d'), null)
    assert.equal(await coachOf('t'), null)
    const log = Object.fromEntries((await admin.query('SELECT lead_phone, status, priority, reason FROM agent_hc_log')).rows.map((x) => [x.lead_phone, x]))
    assert.equal(log.a.status, 'assigned'); assert.equal(log.a.priority, 1); assert.match(log.a.reason, /Best match: Coach Good/)
    assert.equal(log.b.status, 'assigned'); assert.equal(log.b.priority, 2); assert.match(log.b.reason, /Coach Good already has a 1:1 then/)
    assert.equal(log.c.status, 'waiting')
    assert.equal(log.d.status, 'needs_you')
    const moves = (await admin.query(`SELECT count(*)::int n FROM hc_moves WHERE moved_by_name = 'HC Lead Assign Agent'`)).rows[0].n
    assert.equal(moves, 2)
  })

  test('switched OFF again: new leads are left for the old process', async () => {
    await admin.query(`UPDATE settings SET value = '{"enabled":false}' WHERE key = 'hc_agent'`)
    await admin.query(`INSERT INTO leads (phone, name, appt_at) VALUES ('e','Lead e',$1)`, [at(18)])
    const r = await hcAgentTick({ query: q, now: () => NOW })
    assert.equal(r.skipped, 'agent is off')
    assert.equal((await admin.query(`SELECT hc_user_id FROM leads WHERE phone = 'e'`)).rows[0].hc_user_id, null)
    assert.equal((await admin.query(`SELECT count(*)::int n FROM agent_hc_log WHERE lead_phone = 'e'`)).rows[0].n, 0)
    await admin.query(`UPDATE settings SET value = '{"enabled":true}' WHERE key = 'hc_agent'`)
    await admin.query(`DELETE FROM leads WHERE phone = 'e'`)
  })

  test('a waiting lead goes to the coach who frees up', async () => {
    await admin.query(`UPDATE leads SET appt_at = NULL WHERE phone = 'c2'`) // Mid's 17:15 1:1 is cancelled
    const r = await hcAgentTick({ query: q, now: () => NOW })
    assert.equal(r.assigned, 1)
    const row = (await admin.query(`SELECT hc_user_id FROM leads WHERE phone = 'c'`)).rows[0]
    assert.equal(row.hc_user_id, 2)
    const log = (await admin.query(`SELECT status, priority FROM agent_hc_log WHERE lead_phone = 'c'`)).rows[0]
    assert.equal(log.status, 'assigned'); assert.equal(log.priority, 2)
  })
})
