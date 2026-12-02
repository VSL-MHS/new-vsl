// Tata call log (src/lib/telephony/tata-calls.js) — reading Tata's payloads.
// Logic only, no database. Payload shapes follow Tata Smartflo's documented
// webhook / call-record fields; the real ones are confirmed on the live server.
import { test, describe } from 'node:test'
import assert from 'node:assert/strict'

// config.js refuses to load without ADMIN_TOKEN; nothing here uses it or the DB.
process.env.ADMIN_TOKEN ||= 'tata-calls-test-only-not-a-real-token'
const { readTataCall, buildUserIndex, tataTime, tataSecs } = await import('../src/lib/telephony/tata-calls.js')

const USERS = [
  { id: 13, phone: '9000000013', sf_ext: '0606089050007', sf_agent: '', sf_caller: '0606089050007' },
  { id: 24, phone: '9000000024', sf_ext: '0606089050011', sf_agent: '', sf_caller: '919240213776' },
  { id: 48, phone: '9000000048', sf_ext: '0606089050019', sf_agent: '', sf_caller: '+919240262131' },
  { id: 41, phone: '9000000041', sf_ext: '', sf_agent: '', sf_caller: '' },
]
const idx = buildUserIndex(USERS)

describe('tataTime / tataSecs', () => {
  test('IST wall clock, epoch seconds and ms, ISO; "0" means none', () => {
    assert.equal(tataTime('2026-11-16 10:20:30').toISOString(), '2026-11-16T04:50:30.000Z')
    assert.equal(tataTime('16-11-2026 10:20:30').toISOString(), '2026-11-16T04:50:30.000Z')
    assert.equal(tataTime('1794840939').toISOString(), new Date(1794840939000).toISOString())
    assert.equal(tataTime(1794840939123).getTime(), 1794840939123)
    assert.equal(tataTime('2026-11-16T04:50:30Z').toISOString(), '2026-11-16T04:50:30.000Z')
    assert.equal(tataTime('0'), null)
    assert.equal(tataTime(''), null)
    assert.equal(tataTime('95'), null) // a duration, not a time
  })
  test('seconds from numbers and clock text', () => {
    assert.equal(tataSecs('75'), 75)
    assert.equal(tataSecs('00:01:15'), 75)
    assert.equal(tataSecs('1:15'), 75)
    assert.equal(tataSecs('abc'), null)
    assert.equal(tataSecs(null), null)
  })
})

describe('buildUserIndex', () => {
  test('agent ids, caller ids and own phone all point at the setter', () => {
    assert.equal(idx.agent.get('0606089050011'), 24)
    assert.equal(idx.agent.get('9240213776'), 24)     // caller id, last 10
    assert.equal(idx.did.get('9240262131'), 48)
    assert.equal(idx.agent.get('9000000041'), 41)     // own phone (follow-me number)
  })
  test('a key two people share is never used', () => {
    const i = buildUserIndex([
      { id: 1, sf_ext: '0606000000001', sf_caller: '9240000000' },
      { id: 2, sf_ext: '0606000000002', sf_caller: '9240000000' },
    ])
    assert.equal(i.did.get('9240000000'), null)
    assert.equal(i.agent.get('0606000000001'), 1)
  })
})

describe('readTataCall', () => {
  test('outgoing click-to-call, customer answered: talk = customer answer → hang-up', () => {
    const n = readTataCall({
      uuid: '01a1e4e5-67ed-730b-811c-020853b8823d', call_id: 'HYD19-T1-1794840939.89941', direction: 'clicktocall',
      caller_id_number: '+919240213776', call_to_number: '+919876543210', customer_no_with_prefix: '+919876543210',
      answered_agent_number: '0606089050011', answered_agent_name: 'Pavithra',
      start_stamp: '2026-11-16 10:20:00', answer_stamp: '2026-11-16 10:20:05', customer_answer_stamp: '2026-11-16 10:20:25',
      end_stamp: '2026-11-16 10:23:25', billsec: '200', duration: '205', call_status: 'answered',
      recording_url: 'https://rec.example/x.mp3',
    }, idx)
    assert.equal(n.direction, 'out')
    assert.equal(n.connected, true)
    assert.equal(n.userId, 24)
    assert.equal(n.customer, '9876543210')
    assert.equal(n.talkSecs, 180)
    assert.equal(n.talkFrom, 'customer_answer_stamp')
    assert.equal(n.callAt.toISOString(), '2026-11-16T04:50:00.000Z')
    assert.deepEqual(n.keys, ['01a1e4e5-67ed-730b-811c-020853b8823d', 'HYD19-T1-1794840939.89941'])
    assert.equal(n.recordingUrl, 'https://rec.example/x.mp3')
  })
  test('outgoing, customer did not answer: missed, no talk', () => {
    const n = readTataCall({
      uuid: 'aaaaaaaa-1111-2222-3333-444444444444', direction: 'outbound', caller_id_number: '919240262131',
      call_to_number: '9876500000', answered_agent_number: '0606089050019', start_stamp: '2026-11-16 11:00:00',
      end_stamp: '2026-11-16 11:00:40', billsec: '35', call_status: 'missed', customer_answer_stamp: '0',
    }, idx)
    assert.equal(n.connected, false)
    assert.equal(n.talkSecs, 0)
    assert.equal(n.userId, 48)
  })
  test('incoming answered by the setter: customer = the caller, talk = billsec', () => {
    const n = readTataCall({
      uuid: 'bbbbbbbb-1111-2222-3333-444444444444', direction: 'inbound', caller_id_number: '+919811122233',
      call_to_number: '+919240213776', answered_agent: [{ name: 'Pavithra', number: '0606089050011' }],
      start_stamp: '2026-11-16 12:00:00', end_stamp: '2026-11-16 12:02:00', billsec: '100', call_status: 'answered',
    }, idx)
    assert.equal(n.direction, 'in')
    assert.equal(n.customer, '9811122233')
    assert.equal(n.did, '9240213776')
    assert.equal(n.userId, 24)
    assert.equal(n.talkSecs, 100)
    assert.equal(n.agentName, 'Pavithra')
  })
  test('incoming nobody picked: linked to the setter by their caller id', () => {
    const n = readTataCall({
      uuid: 'cccccccc-1111-2222-3333-444444444444', direction: 'inbound', caller_id_number: '9811122233',
      call_to_number: '9240262131', start_stamp: '2026-11-16 12:10:00', call_status: 'missed',
    }, idx)
    assert.equal(n.connected, false)
    assert.equal(n.userId, 48)
  })
  test('no direction field: the setter caller id tells it', () => {
    const out = readTataCall({ uuid: 'dddddddd-1', caller_id_number: '9240213776', call_to_number: '9876543210', start_stamp: '2026-11-16 12:00:00' }, idx)
    assert.equal(out.direction, 'out'); assert.equal(out.customer, '9876543210'); assert.equal(out.userId, 24)
    const inc = readTataCall({ uuid: 'dddddddd-2', caller_id_number: '9876543210', call_to_number: '9240213776', start_stamp: '2026-11-16 12:00:00' }, idx)
    assert.equal(inc.direction, 'in'); assert.equal(inc.customer, '9876543210'); assert.equal(inc.userId, 24)
  })
  test('call-records row (date + time, answered_seconds, client_number)', () => {
    const n = readTataCall({
      id: '6f1e2d3c4b5a69788796a5b4c3d2e1f0', call_id: 'HYD19-T1-1794849999.1', direction: 'outbound', status: 'answered',
      date: '2026-11-16', time: '15:30:10', agent_number: '0606089050007', client_number: '+919000011111',
      did_number: '+919240000999', call_duration: '00:02:10', answered_seconds: '95',
    }, idx)
    assert.equal(n.userId, 13)
    assert.equal(n.customer, '9000011111')
    assert.equal(n.talkSecs, 95)
    assert.equal(n.talkFrom, 'answered_seconds')
    assert.equal(n.durationSecs, 130)
    assert.equal(n.callAt.toISOString(), '2026-11-16T10:00:10.000Z')
    assert.ok(n.keys.includes('6f1e2d3c4b5a69788796a5b4c3d2e1f0'))
  })
  test('a short plain id is not a call id; an HTTP code is not a status', () => {
    const n = readTataCall({ id: '42', status: '200', call_connected: '1', start_stamp: '2026-11-16 12:00:00', billsec: '30' }, idx)
    assert.deepEqual(n.keys, [])
    assert.equal(n.connected, true)
    assert.equal(n.talkSecs, 30)
  })
  test('someone not in All Users: kept, but linked to nobody', () => {
    const n = readTataCall({ uuid: 'eeeeeeee-1', direction: 'outbound', answered_agent_number: '0606999999999',
      caller_id_number: '9111111111', call_to_number: '9876543210', start_stamp: '2026-11-16 12:00:00', call_status: 'answered', billsec: '10' }, idx)
    assert.equal(n.userId, null)
    assert.deepEqual(n.agentIds, ['0606999999999'])
  })
  test('no time at all: dated from fallbackAt minus the duration', () => {
    const at = new Date('2026-11-16T10:00:00Z')
    const n = readTataCall({ uuid: 'ffffffff-1', duration: '60' }, idx, { fallbackAt: at })
    assert.equal(n.callAt.toISOString(), '2026-11-16T09:59:00.000Z')
    assert.equal(readTataCall({ uuid: 'ffffffff-2' }, idx).callAt, null)
  })
})
