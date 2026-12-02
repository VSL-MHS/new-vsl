// Meta Retargeting → Meta custom audiences (the user's call, 2026-12-01). The sync against a fake Graph API
// and an in-memory settings table — no real DB, nothing sent to Meta.
import { describe, test, expect, vi, beforeEach } from 'vitest'
import crypto from 'node:crypto'

const store = new Map()
vi.mock('../../src/lib/settings.js', () => ({
  getSettings: async (keys) => Object.fromEntries(keys.filter((k) => store.has(k)).map((k) => [k, store.get(k)])),
  setSetting: async (k, v) => { store.set(k, v) },
}))
const { syncMetaAudiences, audienceHashes, META_AUDIENCES } = await import('../../src/lib/meta-audience-sync.js')
const { hashPhone } = await import('../../src/lib/meta-capi.js')

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex')
let calls = []
let editable = { META_SYSTEM_ACCESS_TOKEN: false, META_ACCESS_TOKEN: true }
let failReplace = null
function fakeGraph() {
  calls = []
  vi.stubGlobal('fetch', async (url, opt = {}) => {
    const tok = String(opt.headers?.Authorization || '').replace('Bearer ', '')
    const name = Object.keys(editable).find((k) => process.env[k] === tok)
    calls.push({ url: String(url), method: opt.method, token: name, body: opt.body ? JSON.parse(opt.body) : null })
    const ok = (j) => ({ ok: true, status: 200, json: async () => j })
    if (opt.method === 'GET') return editable[name] ? ok({ permission_for_actions: { can_edit: true } }) : { ok: false, status: 400, json: async () => ({ error: { code: 200, message: 'Ad account owner has NOT grant ads_management' } }) }
    if (failReplace) return { ok: false, status: 400, json: async () => ({ error: { code: 2650, message: failReplace } }) }
    const b = JSON.parse(opt.body)
    return ok({ audience_id: '1', session_id: b.session.session_id, num_received: b.payload.data.length, num_invalid_entries: 0 })
  })
}
const replaces = (kind) => calls.filter((c) => c.method === 'POST' && c.url.includes(`/${META_AUDIENCES[kind].id}/usersreplace`))

beforeEach(() => {
  store.clear(); failReplace = null
  process.env.META_SYSTEM_ACCESS_TOKEN = 'sys-token'; process.env.META_ACCESS_TOKEN = 'user-token'; delete process.env.META_AUDIENCE_ACCESS_TOKEN
  editable = { META_SYSTEM_ACCESS_TOKEN: false, META_ACCESS_TOKEN: true }
  fakeGraph()
})

const LISTS = { cancelled: ['9840011223', '9840022334', '9840022334'], notconv: ['9840033445'] }

describe('Meta Retargeting → Meta audiences', () => {
  test('TC-MAS-001 phones are hashed like the CAPI events: 91 + number, SHA-256, no duplicates, sorted', () => {
    const h = audienceHashes(LISTS.cancelled)
    expect(h).toEqual([sha('919840011223'), sha('919840022334')].sort())
    expect(h).toEqual([hashPhone('9840011223'), hashPhone('9840022334')].sort())
  })

  test('TC-MAS-002 first run: the system key is refused → the next key; each audience REPLACED with its whole list', async () => {
    const r = await syncMetaAudiences(LISTS)
    expect(r.map((x) => [x.kind, x.sent, x.token])).toEqual([['cancelled', 2, 'META_ACCESS_TOKEN'], ['notconv', 1, 'META_ACCESS_TOKEN']])
    const [c] = replaces('cancelled')
    expect(c.body.payload).toEqual({ schema: 'PHONE_SHA256', data: audienceHashes(LISTS.cancelled) })
    expect(c.body.session).toMatchObject({ batch_seq: 1, last_batch_flag: true, estimated_num_total: 2 })
    expect(JSON.stringify(calls)).not.toMatch(/9840011223/)   // no readable phone ever leaves
    expect(JSON.parse(store.get('meta_audience_sync')).audiences.cancelled).toMatchObject({ ok: true, count: 2 })
  })

  test('TC-MAS-003 the same list next hour → nothing sent to Meta', async () => {
    await syncMetaAudiences(LISTS); fakeGraph()
    const r = await syncMetaAudiences(LISTS)
    expect(r.every((x) => x.skipped === 'no change')).toBe(true)
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(0)
  })

  test('TC-MAS-004 a lead whose status changed leaves the page → the next replace leaves it out (removed in Meta)', async () => {
    await syncMetaAudiences(LISTS); fakeGraph()
    await syncMetaAudiences({ cancelled: ['9840011223'], notconv: LISTS.notconv })
    const [c] = replaces('cancelled')
    expect(c.body.payload.data).toEqual([sha('919840011223')])
    expect(c.body.payload.data).not.toContain(sha('919840022334'))
    expect(replaces('notconv')).toHaveLength(0)   // unchanged list untouched
  })

  test('TC-MAS-005 a Meta error is recorded and retried next run even with the same list', async () => {
    failReplace = 'Audience is being updated'
    const r = await syncMetaAudiences(LISTS)
    expect(r[0].error).toMatch(/being updated/)
    expect(JSON.parse(store.get('meta_audience_sync')).audiences.cancelled.ok).toBe(false)
    failReplace = null; fakeGraph()
    const r2 = await syncMetaAudiences(LISTS)
    expect(r2[0].sent).toBe(2)
  })

  test('TC-MAS-006 the system key is used once it can edit the audience', async () => {
    editable.META_SYSTEM_ACCESS_TOKEN = true
    const r = await syncMetaAudiences(LISTS)
    expect(r[0].token).toBe('META_SYSTEM_ACCESS_TOKEN')
  })

  test('TC-MAS-007 more than 10,000 people → batches of 10,000 in ONE replace session', async () => {
    const big = Array.from({ length: 12345 }, (_, i) => String(9000000000 + i))
    await syncMetaAudiences({ cancelled: big, notconv: [] })
    const c = replaces('cancelled')
    expect(c.map((x) => x.body.payload.data.length)).toEqual([10000, 2345])
    expect(new Set(c.map((x) => x.body.session.session_id)).size).toBe(1)
    expect(c.map((x) => x.body.session.last_batch_flag)).toEqual([false, true])
  })

  test('TC-MAS-008 dry run: works it out, calls nothing at Meta, saves nothing', async () => {
    const r = await syncMetaAudiences(LISTS, { dryRun: true })
    expect(r.map((x) => x.skipped)).toEqual(['dry run', 'dry run'])
    expect(calls).toHaveLength(0)
    expect(store.has('meta_audience_sync')).toBe(false)
  })
})
