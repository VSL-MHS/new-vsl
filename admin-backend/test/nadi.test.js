// Tests for the NADI dashboard module (/api/nadi/v1).
//   npm test                                  → unit + route tests (no database)
//   NADI_TEST_DATABASE_URL=postgres://…/scratch npm test
//                                             → also the SQL tests, in a throwaway
//                                               schema that is dropped afterwards.
// NEVER point NADI_TEST_DATABASE_URL at production or staging: the SQL tests
// create and drop their own tables. Nothing here sends a message, takes a
// payment, places a call or calls Meta/Google.
import { test, describe, before, after } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import express from 'express'
import pg from 'pg'
import {
  resolveRange, prevRange, hcDay, moneyLoose, istIso, suppressRow, buildDashboard,
  assertNoPersonalFields, computeDashboard, withReadOnly,
} from '../src/nadi/dashboard.js'
import { createNadiRouter } from '../src/routes/nadi.js'
import * as nadi from './fixtures/nadi-aggregate.js'

const NOW = new Date('2026-11-12T06:30:00Z') // 12:00 IST
const KEY = 'k'.repeat(40)
const KEY_NEXT = 'n'.repeat(40)

// ---------------- pure functions ----------------

describe('date range', () => {
  test('month to date by default', () => {
    assert.deepEqual(resolveRange({}, NOW), { from: '2026-11-01', to: '2026-11-12' })
  })
  test('default uses the IST day, not UTC', () => {
    // 2026-11-30 19:00 UTC = 2026-12-01 00:30 IST
    assert.deepEqual(resolveRange({}, new Date('2026-11-30T19:00:00Z')), { from: '2026-12-01', to: '2026-12-01' })
  })
  test('only date_from → to today; only date_to → from first of that month', () => {
    assert.deepEqual(resolveRange({ date_from: '2026-10-15' }, NOW), { from: '2026-10-15', to: '2026-11-12' })
    assert.deepEqual(resolveRange({ date_to: '2026-10-15' }, NOW), { from: '2026-10-01', to: '2026-10-15' })
  })
  test('bad input is rejected', () => {
    for (const q of [{ date_from: '2026-02-30' }, { date_from: '12-11-2026' }, { date_to: 'x' },
      { date_from: '2026-11-05', date_to: '2026-11-01' }, { foo: '1' }, { api_key: KEY },
      { date_from: ['2026-11-01', '2026-11-02'] }, { date_from: '2024-01-01', date_to: '2026-01-01' }]) {
      assert.throws(() => resolveRange(q, NOW), { name: 'Error' }, JSON.stringify(q))
    }
  })
  test('previous period has the same length and ends the day before', () => {
    assert.deepEqual(prevRange({ from: '2026-11-01', to: '2026-11-12' }), { from: '2026-10-20', to: '2026-10-31' })
    assert.deepEqual(prevRange({ from: '2026-03-01', to: '2026-03-01' }), { from: '2026-02-28', to: '2026-02-28' })
  })
  test('generated_at is IST with offset', () => {
    assert.equal(istIso(NOW), '2026-11-12T12:00:00+05:30')
  })
})

describe('coach-typed fields', () => {
  test('payment date shapes', () => {
    assert.equal(hcDay('2026-11-05', NOW), '2026-11-05')
    assert.equal(hcDay('2026-11-03T23:30:00+05:30', NOW), '2026-11-03')
    assert.equal(hcDay('2026-11-03T20:00:00Z', NOW), '2026-11-04') // 01:30 IST next day
    assert.equal(hcDay('27 Aug 2026', NOW), '2026-08-27')
    assert.equal(hcDay('27 Aug 2026, 06:55 PM', NOW), '2026-08-27')
    assert.equal(hcDay('5 Nov', NOW), '2026-11-05') // no year → current year
    assert.equal(hcDay('garbage', NOW), null)
    assert.equal(hcDay('', NOW), null)
    assert.equal(hcDay(null, NOW), null)
  })
  test('amounts', () => {
    assert.equal(moneyLoose('₹29,168'), 29168)
    assert.equal(moneyLoose('29000'), 29000)
    assert.equal(moneyLoose(''), 0)
    assert.equal(moneyLoose('1.2.3'), 0)
    assert.equal(moneyLoose(null), 0)
  })
  test('same parse as NADI for every shape seen in production', () => {
    // NADI's hcDay is private; it is exercised through projectLead().
    for (const v of ['2026-11-05', '2026-11-03T23:30:00+05:30', '27 Aug 2026', '27 Aug 2026, 06:55 PM', '7 Oct 2026, 10:05 AM', 'garbage']) {
      const p = nadi.projectLead({ registered_at: '2026-11-01T00:00:00Z', hc_data: { status: 'paid', paid_amount: '1', payment_date: v } })
      assert.equal(hcDay(v, NOW), p.enrolledDay, v)
    }
  })
})

describe('small-number floor', () => {
  test('1 and 2 become null and are listed; 0 and 3 stay', () => {
    const r = suppressRow({ source: 'x', leads: 3, paid: 2, converted: 0, other: 1 }, ['leads', 'paid', 'converted'])
    assert.equal(r.leads, 3)
    assert.equal(r.paid, null)
    assert.equal(r.converted, 0)
    assert.equal(r.other, 1) // not a listed key
    assert.deepEqual(r.suppressed, ['paid'])
    const clean = suppressRow({ n: 5 }, ['n'])
    assert.equal('suppressed' in clean, false)
    assert.equal(suppressRow({ n: 1 }, ['n']).n, null)
  })
})

describe('privacy guard', () => {
  test('rejects personal / credential keys and e-mail values', () => {
    for (const bad of [{ phone: '1' }, { rows: [{ email: 'x' }] }, { name: 'A' }, { token: 'x' },
      { rzp_payment_id: 'x' }, { recording_url: 'x' }, { hc_data: {} }, { a: 'someone@example.com' }]) {
      assert.throws(() => assertNoPersonalFields(bad), /privacy guard/, JSON.stringify(bad))
    }
    assertNoPersonalFields({ key: 'leads', label: 'Leads', source: 'meta', caller: 'Priya', role: 'setter' })
  })
  test('an empty dashboard passes the guard and has the contract shape', () => {
    const range = { from: '2026-11-01', to: '2026-11-12' }
    const body = buildDashboard({}, range, prevRange(range), { now: NOW })
    assertNoPersonalFields(body)
    assert.equal(body.version, 1)
    assert.equal(body.app, 'vsl')
    for (const k of body.kpis) {
      assert.ok(k.value === null || typeof k.value === 'number', k.key)
      assert.ok(['count', 'inr', 'percent', 'ratio', 'days', 'hours', 'text'].includes(k.unit), k.key)
      assert.equal(k.target, null)
      assert.match(k.key, /^[a-z][a-z0-9_]*$/)
    }
    const hib = Object.fromEntries(body.kpis.map((k) => [k.key, k.higher_is_better]))
    for (const k of ['ad_spend', 'cpl', 'cost_per_paid', 'cost_per_conversion', 'hours_since_latest_lead']) assert.equal(hib[k], false, k)
    for (const k of ['leads', 'paid', 'converted', 'converted_revenue', 'roas', 'answer_rate']) assert.equal(hib[k], true, k)
    for (const t of body.tables) assert.ok(t.rows.length <= 200)
  })
})

// ---------------- route (no database) ----------------

function fakePool() {
  // Every query returns no rows → a valid all-zero dashboard.
  const client = { query: async () => ({ rows: [] }), release() {} }
  return { connect: async () => client }
}
async function serve(router) {
  const app = express()
  app.use('/api/nadi/v1', router)
  const server = http.createServer(app)
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const base = `http://127.0.0.1:${server.address().port}/api/nadi/v1`
  return { base, close: () => new Promise((r) => server.close(r)) }
}

describe('route', () => {
  let srv
  before(async () => {
    srv = await serve(createNadiRouter({ pool: fakePool(), env: { NADI_API_KEY: KEY, NADI_API_KEY_NEXT: KEY_NEXT }, now: () => NOW }))
  })
  after(() => srv.close())
  const get = (path, headers = {}) => fetch(srv.base + path, { headers })

  test('health needs no key', async () => {
    const r = await get('/health')
    assert.equal(r.status, 200)
    assert.deepEqual(await r.json(), { ok: true, version: 1 })
  })
  test('401 for missing, wrong, vsl_ro_, admin and staff tokens', async () => {
    const tries = [{}, { 'x-api-key': 'wrong'.repeat(10) },
      { 'x-api-key': `vsl_ro_${'a'.repeat(32)}` }, { authorization: `Bearer vsl_ro_${'a'.repeat(32)}` },
      { authorization: 'Bearer 123456' }, { authorization: `Bearer staff.1.${'a'.repeat(32)}` }]
    for (const h of tries) {
      const r = await get('/dashboard', h)
      assert.equal(r.status, 401, JSON.stringify(h))
      assert.deepEqual(await r.json(), { error: 'unauthorized' })
    }
  })
  test('the key in the query string is not accepted', async () => {
    const r = await get(`/dashboard?api_key=${KEY}`)
    assert.equal(r.status, 401)
  })
  test('X-API-Key, Bearer and the NEXT key all work', async () => {
    for (const h of [{ 'x-api-key': KEY }, { authorization: `Bearer ${KEY}` }, { 'x-api-key': KEY_NEXT }]) {
      const r = await get('/dashboard', h)
      assert.equal(r.status, 200, JSON.stringify(Object.keys(h)))
      const b = await r.json()
      assert.deepEqual(b.range, { from: '2026-11-01', to: '2026-11-12' })
    }
  })
  test('400 for a bad date and an unknown parameter', async () => {
    for (const q of ['?date_from=2026-13-01', '?foo=1', '?date_from=2026-11-05&date_to=2026-11-01']) {
      const r = await get(`/dashboard${q}`, { 'x-api-key': KEY })
      assert.equal(r.status, 400, q)
      assert.equal((await r.json()).error, 'bad_request')
    }
  })
  test('nothing but GET', async () => {
    const r = await fetch(`${srv.base}/dashboard`, { method: 'POST', headers: { 'x-api-key': KEY } })
    assert.equal(r.status, 405)
  })
  test('no key configured → 401 for everyone', async () => {
    const s = await serve(createNadiRouter({ pool: fakePool(), env: {}, now: () => NOW }))
    const short = await serve(createNadiRouter({ pool: fakePool(), env: { NADI_API_KEY: 'short' }, now: () => NOW }))
    try {
      assert.equal((await fetch(`${s.base}/dashboard`, { headers: { 'x-api-key': KEY } })).status, 401)
      assert.equal((await fetch(`${short.base}/dashboard`, { headers: { 'x-api-key': 'short' } })).status, 401)
    } finally { await s.close(); await short.close() }
  })
  test('429 with Retry-After after 60 requests a minute', async () => {
    const s = await serve(createNadiRouter({ pool: fakePool(), env: { NADI_API_KEY: KEY }, now: () => NOW }))
    try {
      let last
      for (let i = 0; i < 61; i++) last = await fetch(`${s.base}/dashboard`, { headers: { 'x-api-key': KEY } })
      assert.equal(last.status, 429)
      assert.ok(last.headers.get('retry-after'))
      assert.deepEqual(await last.json(), { error: 'rate_limited' })
    } finally { await s.close() }
  })
  test('database down → 503, other failure → 500, no details leaked', async () => {
    const down = { connect: async () => { throw Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:5432'), { code: 'ECONNREFUSED' }) } }
    const broken = { connect: async () => { throw new Error('select * from secret_table failed') } }
    const a = await serve(createNadiRouter({ pool: down, env: { NADI_API_KEY: KEY }, now: () => NOW }))
    const b = await serve(createNadiRouter({ pool: broken, env: { NADI_API_KEY: KEY }, now: () => NOW }))
    try {
      const ra = await fetch(`${a.base}/dashboard`, { headers: { 'x-api-key': KEY } })
      assert.equal(ra.status, 503)
      assert.deepEqual(await ra.json(), { error: 'unavailable' })
      const rb = await fetch(`${b.base}/dashboard`, { headers: { 'x-api-key': KEY } })
      assert.equal(rb.status, 500)
      assert.deepEqual(await rb.json(), { error: 'internal' })
    } finally { await a.close(); await b.close() }
  })
  test('simultaneous callers share one computation (cache)', async () => {
    let connects = 0
    const pool = { connect: async () => { connects += 1; return { query: async () => ({ rows: [] }), release() {} } } }
    const s = await serve(createNadiRouter({ pool, env: { NADI_API_KEY: KEY }, now: () => NOW }))
    try {
      await Promise.all(Array.from({ length: 5 }, () => fetch(`${s.base}/dashboard`, { headers: { 'x-api-key': KEY } })))
      await fetch(`${s.base}/dashboard`, { headers: { 'x-api-key': KEY } })
      assert.equal(connects, 1)
    } finally { await s.close() }
  })
})

// ---------------- SQL (throwaway schema) ----------------

const DB_URL = process.env.NADI_TEST_DATABASE_URL
const dbDescribe = DB_URL ? describe : describe.skip

// Sample rows. Timestamps are written with an explicit offset.
const T = (s) => new Date(s).toISOString()
const LEADS = [
  // in range, IST edges
  { phone: 'p01', registered_at: T('2026-11-01T00:00:00+05:30'), source: 'meta', utm_campaign: 'camp-a', paid: true, hit_25: true, hit_8min: true, finished: true, form2_submitted: true },
  { phone: 'p02', registered_at: T('2026-11-12T23:59:00+05:30'), source: 'meta', utm_campaign: 'camp-a', paid: true, hit_25: true },
  { phone: 'p03', registered_at: T('2026-11-05T10:00:00+05:30'), source: 'meta', utm_campaign: 'camp-a', paid: false, hit_25: true, hit_15min: true },
  { phone: 'p04', registered_at: T('2026-11-06T10:00:00+05:30'), source: 'meta', utm_campaign: 'camp-b', paid: true, refunded_at: T('2026-11-07T10:00:00+05:30') },
  { phone: 'p05', registered_at: T('2026-11-06T11:00:00+05:30'), source: 'organic', utm_campaign: null, paid: false },
  { phone: 'p06', registered_at: T('2026-11-07T11:00:00+05:30'), source: null, utm_campaign: '', paid: false },
  // out of range
  { phone: 'p07', registered_at: T('2026-11-13T00:00:00+05:30'), source: 'meta', paid: true },
  { phone: 'p08', registered_at: T('2026-10-31T23:59:59+05:30'), source: 'meta', paid: true }, // previous period
  // test leads — never counted
  { phone: 'p09', registered_at: T('2026-11-05T10:00:00+05:30'), source: 'test', paid: true },
  { phone: 'p10', registered_at: T('2026-11-05T10:00:00+05:30'), source: 'meta', batch_code: 'TEST', paid: true, hc_data: { status: 'paid', paid_amount: '50000', payment_date: '2026-11-05' } },
  // enrolments (registered long before; counted by the coach payment day)
  { phone: 'e1', registered_at: T('2026-09-01T10:00:00+05:30'), source: 'meta', utm_campaign: 'camp-a', converted: true, hc_data: { status: 'Paid ', paid_amount: '₹29,168', payment_date: '27 Oct 2026, 06:55 PM' } },
  { phone: 'e2', registered_at: T('2026-09-02T10:00:00+05:30'), source: 'meta', utm_campaign: 'camp-a', converted: false, hc_data: { status: ' paid', paid_amount: '29000', payment_date: '2026-11-05' } },
  { phone: 'e3', registered_at: T('2026-09-03T10:00:00+05:30'), source: 'meta', utm_campaign: 'camp-b', hc_data: { status: 'paid', paid_amount: '30000', payment_date: '2026-11-03T23:30:00+05:30' } },
  { phone: 'e4', registered_at: T('2026-09-04T10:00:00+05:30'), source: 'meta', utm_campaign: 'camp-b', hc_data: { status: 'paid', paid_amount: '25000', converted_date: '2026-11-07' } },
  { phone: 'e5', registered_at: T('2026-09-05T10:00:00+05:30'), source: 'meta', hc_data: { status: 'paid', paid_amount: '', payment_date: '2026-11-07' } },
  { phone: 'e6', registered_at: T('2026-09-06T10:00:00+05:30'), source: 'meta', hc_data: { status: 'paid', paid_amount: '10000', payment_date: 'garbage' } },
  { phone: 'e7', registered_at: T('2026-09-07T10:00:00+05:30'), source: 'meta', converted: false, hc_data: { status: 'not paid', paid_amount: '9000', payment_date: '2026-11-07' } },
  { phone: 'e8', registered_at: T('2026-09-08T10:00:00+05:30'), source: 'organic', hc_data: { status: 'paid', paid_amount: '20000', payment_date: '5 Nov' } },
  { phone: 'e9', registered_at: T('2026-09-09T10:00:00+05:30'), source: 'meta', hc_data: { status: 'paid', paid_amount: '20000', payment_date: '2026-11-03T20:00:00Z' } },
]
const PAYMENTS = [
  { amount: 199, created_at: T('2026-11-12T23:59:00+05:30') },
  { amount: 199, created_at: T('2026-11-01T00:00:00+05:30') },
  { amount: 199, created_at: T('2026-11-13T00:00:00+05:30') }, // out
  { amount: 1, created_at: T('2026-11-05T10:00:00+05:30') }, // Rs 1 ping
  { amount: 50, created_at: T('2026-10-25T10:00:00+05:30') }, // previous period
]
const CALLS = [
  { caller_id: 1, status: 'completed', customer_answered_at: T('2026-11-05T10:00:10+05:30'), duration_secs: 120, created_at: T('2026-11-05T10:00:00+05:30') },
  { caller_id: 1, status: 'completed', customer_answered_at: T('2026-11-12T23:59:10+05:30'), duration_secs: 60, created_at: T('2026-11-12T23:59:00+05:30') },
  { caller_id: 1, status: 'customer_missed', customer_answered_at: null, duration_secs: 0, created_at: T('2026-11-06T10:00:00+05:30') },
  { caller_id: 2, status: 'hangup', customer_answered_at: null, duration_secs: 0, created_at: T('2026-11-13T00:00:00+05:30') }, // out
]
const NOTES = [
  { caller_id: 1, outcome: 'completed', created_at: T('2026-11-05T10:00:00+05:30') },
  { caller_id: 1, outcome: 'completed', created_at: T('2026-11-06T10:00:00+05:30') },
  { caller_id: 1, outcome: 'completed', created_at: T('2026-11-07T10:00:00+05:30') },
  { caller_id: 1, outcome: 'not_picked', created_at: T('2026-11-07T10:00:00+05:30') },
]
const ADS = [
  { ad_id: 'a1', day: '2026-11-01', campaign_name: 'Camp A', spend: 1000, impressions: 10000, clicks: 200, landing_page_views: 150 },
  { ad_id: 'a1', day: '2026-11-12', campaign_name: 'Camp A', spend: 500, impressions: 5000, clicks: 100, landing_page_views: 80 },
  { ad_id: 'a2', day: '2026-11-05', campaign_name: 'Camp B', spend: 2500, impressions: 20000, clicks: 300, landing_page_views: 200 },
  { ad_id: 'a2', day: '2026-11-13', campaign_name: 'Camp B', spend: 999, impressions: 1, clicks: 1, landing_page_views: 1 }, // out
  { ad_id: 'a2', day: '2026-10-25', campaign_name: 'Camp B', spend: 700, impressions: 7000, clicks: 70, landing_page_views: 50 }, // prev
]
const USERS = [{ id: 1, name: 'Caller One', role: 'setter' }, { id: 2, name: 'Caller Two', role: 'setter' }]

dbDescribe('SQL against a throwaway schema', () => {
  const schema = `nadi_test_${process.pid}_${Date.now()}`
  let admin
  let pool
  before(async () => {
    admin = new pg.Client({ connectionString: DB_URL })
    await admin.connect()
    await admin.query(`CREATE SCHEMA ${schema}`)
    await admin.query(`SET search_path = ${schema}`)
    await admin.query(`
      CREATE TABLE leads (phone TEXT PRIMARY KEY, name TEXT, registered_at TIMESTAMPTZ NOT NULL, source TEXT, utm_campaign TEXT,
        batch_code TEXT, funnel TEXT, paid BOOLEAN DEFAULT false, converted BOOLEAN DEFAULT false, refunded_at TIMESTAMPTZ,
        hit_25 BOOLEAN DEFAULT false, hit_8min BOOLEAN DEFAULT false, hit_15min BOOLEAN DEFAULT false, finished BOOLEAN DEFAULT false,
        form2_submitted BOOLEAN DEFAULT false, assigned_user_id INT, hc_data JSONB);
      CREATE TABLE payments (id SERIAL PRIMARY KEY, phone TEXT, amount NUMERIC, created_at TIMESTAMPTZ);
      CREATE TABLE calls (id SERIAL PRIMARY KEY, lead_phone TEXT, caller_id INT, status TEXT, customer_answered_at TIMESTAMPTZ,
        duration_secs INT, recording_url TEXT, created_at TIMESTAMPTZ);
      CREATE TABLE call_notes (id SERIAL PRIMARY KEY, lead_phone TEXT, caller_id INT, outcome TEXT, remarks TEXT, created_at TIMESTAMPTZ);
      CREATE TABLE meta_ad_daily (ad_id TEXT, day DATE, campaign_name TEXT, spend NUMERIC, impressions BIGINT, clicks BIGINT,
        landing_page_views BIGINT, updated_at TIMESTAMPTZ DEFAULT now(), PRIMARY KEY (ad_id, day));
      CREATE TABLE users (id INT PRIMARY KEY, name TEXT, role TEXT, email TEXT, phone TEXT);`)
    for (const l of LEADS) {
      await admin.query(`INSERT INTO leads (phone, name, registered_at, source, utm_campaign, batch_code, paid, converted, refunded_at,
          hit_25, hit_8min, hit_15min, finished, form2_submitted, assigned_user_id, hc_data)
        VALUES ($1,'Secret Name',$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,1,$14)`,
      [l.phone, l.registered_at, l.source ?? null, l.utm_campaign ?? null, l.batch_code ?? null, !!l.paid, !!l.converted,
        l.refunded_at ?? null, !!l.hit_25, !!l.hit_8min, !!l.hit_15min, !!l.finished, !!l.form2_submitted, l.hc_data ?? null])
    }
    for (const p of PAYMENTS) await admin.query('INSERT INTO payments (phone, amount, created_at) VALUES ($1,$2,$3)', ['p01', p.amount, p.created_at])
    for (const c of CALLS) {
      await admin.query(`INSERT INTO calls (lead_phone, caller_id, status, customer_answered_at, duration_secs, recording_url, created_at)
        VALUES ('p01',$1,$2,$3,$4,'https://rec.example/x.mp3',$5)`, [c.caller_id, c.status, c.customer_answered_at, c.duration_secs, c.created_at])
    }
    for (const n of NOTES) await admin.query(`INSERT INTO call_notes (lead_phone, caller_id, outcome, remarks, created_at) VALUES ('p01',$1,$2,'private text',$3)`, [n.caller_id, n.outcome, n.created_at])
    for (const a of ADS) {
      await admin.query('INSERT INTO meta_ad_daily (ad_id, day, campaign_name, spend, impressions, clicks, landing_page_views, updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
        [a.ad_id, a.day, a.campaign_name, a.spend, a.impressions, a.clicks, a.landing_page_views, T('2026-11-12T05:00:00Z')])
    }
    for (const u of USERS) await admin.query(`INSERT INTO users VALUES ($1,$2,$3,'u@example.com','9999999999')`, [u.id, u.name, u.role])
    pool = new pg.Pool({ connectionString: DB_URL, max: 2, options: `-c search_path=${schema}` })
  })
  after(async () => {
    await pool?.end()
    await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`)
    await admin.end()
  })

  const range = { from: '2026-11-01', to: '2026-11-12' }
  const kpis = (body) => Object.fromEntries(body.kpis.map((k) => [k.key, k]))

  test('totals, IST edges, test leads and Rs 1 payments', async () => {
    const body = await computeDashboard(pool, range, { now: NOW })
    const k = kpis(body)
    assert.equal(k.leads.value, 6) // p01..p06; p07 (next day), p08 (prev), p09/p10 (test) out
    assert.equal(k.leads.prev, 1) // p08
    assert.equal(k.meta_leads.value, 4)
    assert.equal(k.paid.value, 3)
    assert.equal(k.refunded.value, 1)
    assert.equal(k.finished_video.value, 1)
    assert.equal(k.payment_count.value, 2)
    assert.equal(k.payment_revenue.value, 398)
    assert.equal(k.payment_revenue.prev, 50)
    assert.equal(k.ad_spend.value, 4000)
    assert.equal(k.ad_spend.prev, 700)
    assert.equal(k.calls_total.value, 3)
    assert.equal(k.calls_answered.value, 2)
    assert.equal(k.talk_minutes.value, 3)
    assert.equal(k.notes_total.value, 4)
  })
  test('converted by coach payment day, status-paid without the flag, every date shape', async () => {
    const body = await computeDashboard(pool, range, { now: NOW })
    const k = kpis(body)
    // in range: e2 (11-05), e3 (11-03), e4 (converted_date 11-07), e8 ("5 Nov"), e9 (11-04 IST)
    assert.equal(k.converted.value, 5)
    assert.equal(k.converted_revenue.value, 29000 + 30000 + 25000 + 20000 + 20000)
    assert.equal(k.converted.prev, 1) // e1, 27 Oct, "₹29,168"
    assert.equal(k.converted_revenue.prev, 29168)
    assert.ok(body.warnings.some((w) => /1 converted lead had an unreadable payment date/.test(w))) // e6
    const conv = body.trend.find((t) => t.key === 'converted').points
    assert.equal(conv.find((p) => p.date === '2026-11-04').value, 1) // e9: 20:00 UTC = next IST day
  })
  test('percent is 0-100 and zero denominators give null', async () => {
    const k = kpis(await computeDashboard(pool, range, { now: NOW }))
    assert.equal(k.paid_rate.value, 50) // 3 / 6
    assert.equal(k.ctr.value, round2((600 / 35000) * 100))
    assert.equal(k.cpl.value, 1000) // 4000 / 4
    assert.equal(k.roas.value, round4(124000 / 4000))
    const empty = kpis(await computeDashboard(pool, { from: '2025-01-01', to: '2025-01-31' }, { now: NOW }))
    for (const key of ['paid_rate', 'converted_rate', 'paid_to_converted', 'ctr', 'cpl', 'cost_per_paid', 'cost_per_conversion', 'roas', 'answer_rate']) {
      assert.equal(empty[key].value, null, key)
    }
    assert.equal(empty.leads.value, 0)
  })
  test('breakdowns suppress 1-2 as null, keep 0', async () => {
    const body = await computeDashboard(pool, range, { now: NOW })
    const src = body.tables.find((t) => t.key === 'by_source').rows
    const organic = src.find((r) => r.source === 'organic')
    assert.equal(organic.leads, null) // 1 lead
    assert.equal(organic.paid, 0) // a real 0
    assert.deepEqual(organic.suppressed, ['leads', 'converted'])
    const notes = body.tables.find((t) => t.key === 'notes_by_outcome').rows
    assert.equal(notes.find((r) => r.outcome === 'completed').n, 3)
    assert.equal(notes.find((r) => r.outcome === 'not_picked').n, null)
  })
  test('response carries none of the personal fields', async () => {
    const body = await computeDashboard(pool, range, { now: NOW, includeStaff: true })
    const text = JSON.stringify(body)
    for (const s of ['Secret Name', 'p01', 'rec.example', 'private text', 'u@example.com', '9999999999']) assert.ok(!text.includes(s), s)
    const callers = body.tables.find((t) => t.key === 'callers')
    assert.deepEqual(Object.keys(callers.rows[0]).filter((x) => x !== 'suppressed').sort(),
      ['answered', 'assigned_leads', 'caller', 'calls', 'converted', 'notes', 'role', 'talk_minutes'])
    const off = await computeDashboard(pool, range, { now: NOW })
    assert.ok(!off.tables.some((t) => t.key === 'callers'))
  })
  test('the transaction is read-only', async () => {
    await assert.rejects(withReadOnly(pool, (c) => c.query(`INSERT INTO payments (amount) VALUES (5)`)), (e) => e.code === '25006')
    const { rows } = await admin.query('SELECT count(*)::int n FROM payments')
    assert.equal(rows[0].n, PAYMENTS.length)
  })
  test('numbers equal NADI overview() for the same rows', async () => {
    const body = await computeDashboard(pool, range, { now: NOW })
    const k = kpis(body)
    const tables = {
      leads: LEADS.map((l) => nadi.projectLead({ ...l, assigned_user_id: 1 })),
      payments: PAYMENTS.map(nadi.projectPayment),
      calls: CALLS.map(nadi.projectCall),
      notes: NOTES.map(nadi.projectNote),
      ads: ADS.map(nadi.projectAd),
      users: USERS.map(nadi.projectUser),
    }
    const o = nadi.overview(tables, range)
    const t = o.totals
    const same = {
      leads: t.leads, meta_leads: t.metaLeads, paid: t.paid, converted: t.converted, converted_revenue: t.convertedRevenue,
      payment_count: t.paymentCount, payment_revenue: t.paymentRevenue, refunded: t.refunded, finished_video: t.finished,
      form2_submitted: t.form2, ad_spend: t.spend, impressions: t.impressions, clicks: t.clicks,
      cpl: t.cpl, cost_per_paid: t.costPerPaid, cost_per_conversion: t.costPerConversion, roas: t.roas,
      paid_rate: t.paidRate * 100, converted_rate: t.convertedRate * 100, paid_to_converted: t.paidToConverted * 100,
      calls_total: o.calls.total, calls_answered: o.calls.answered, answer_rate: o.calls.answerRate * 100, talk_minutes: o.calls.talkMinutes,
    }
    for (const [key, want] of Object.entries(same)) {
      assert.ok(Math.abs(k[key].value - want) < 0.01, `${key}: ours ${k[key].value}, NADI ${want}`)
    }
    const funnel = body.tables.find((x) => x.key === 'funnel').rows.map((r) => r.n)
    assert.deepEqual(funnel, o.funnel.map((r) => r.count))
  })
})

const round2 = (v) => Math.round(v * 100) / 100
const round4 = (v) => Math.round(v * 10000) / 10000
