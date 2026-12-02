// Leads Upload: a number already in the CRM is asked about first (the user's call,
// 2026-11-30). Yes → re-registered + unassigned; No → left out. Pure rule + the
// importer against a fake database — no real DB.
import { describe, test, expect } from 'vitest'
import { uploadRepeatDecision } from '../../src/lib/repeat-leads.js'
import { importLeadRows } from '../../src/lib/lead-sheet-import.js'

const T = Date.parse('2026-11-30T10:00:00Z')
const at = (mins) => new Date(T + mins * 60000).toISOString()
const lead = (x = {}) => ({ assigned_user_id: 7, owner_live: true, owner_name: 'Keerthika', ...x })

describe('what "upload as re-registered" does to a lead already in the CRM', () => {
  test('TC-UPR-001 kept-by-a-form states are unassigned too: active 1:1, call back, still being worked', () => {
    expect(uploadRepeatDecision(lead({ appt_at: at(600), booked: true }))).toMatchObject({ state: 'active_1to1', action: 'cleared' })
    expect(uploadRepeatDecision(lead({ follow_up_at: at(60), last_note_saved_at: at(-60) }))).toMatchObject({ state: 'call_back', action: 'cleared' })
    expect(uploadRepeatDecision(lead({ last_outcome: 'completed', any_call: true, last_note_saved_at: at(-60), booked: true, completed_at: at(-60) })).action).toBe('cleared')
  })
  test('TC-UPR-002 DNP / not touched → cleared, the reason names the file and the setter', () => {
    const d = uploadRepeatDecision(lead({ last_outcome: 'not_picked', last_note_saved_at: at(-60) }), { fileName: 'webinar.xlsx' })
    expect(d).toMatchObject({ state: 'dnp', action: 'cleared' })
    expect(d.reason).toMatch(/Uploaded again \(webinar\.xlsx\).*Keerthika/)
  })
  test('TC-UPR-003 no setter / switched-OFF setter → waits in Unassigned', () => {
    expect(uploadRepeatDecision(lead({ assigned_user_id: null }))).toMatchObject({ action: 'unassigned' })
    expect(uploadRepeatDecision(lead({ owner_live: false }))).toMatchObject({ action: 'unassigned' })
  })
  test('TC-UPR-004 converted, test and with-the-coach leads are left as they are', () => {
    expect(uploadRepeatDecision(lead({ converted: true }))).toMatchObject({ action: 'logged' })
    expect(uploadRepeatDecision(lead({ is_test: true }))).toMatchObject({ action: 'logged' })
    expect(uploadRepeatDecision(lead({ consulted: true, hc_user_id: 9, coach_live: true, hc_result: 'follow up' })))
      .toMatchObject({ state: 'coach_follow_up', action: 'coach' })
  })
  test('TC-UPR-005 an already-open repeat is only counted (merged)', () => {
    expect(uploadRepeatDecision(lead({ last_outcome: 'not_picked' }), { open: true })).toMatchObject({ action: 'merged' })
  })
})

// A fake pool: `inCrm` = phones already in leads. Records every SQL a client runs.
function fakePool(inCrm = []) {
  const log = []
  const client = {
    query: async (sql, args = []) => {
      const s = String(sql).trim()
      log.push(s.split(/\s+/).slice(0, 4).join(' '))
      if (s.startsWith('SELECT 1 FROM leads WHERE phone')) return { rowCount: inCrm.includes(args[0]) ? 1 : 0, rows: [] }
      if (s.startsWith('INSERT INTO leads')) return { rows: [{ inserted: !inCrm.includes(args[0]), uploaded: false }] }
      return { rows: [], rowCount: 0 }
    },
    release: () => {},
  }
  return { log, pool: { query: async () => ({ rows: [] }), connect: async () => client } }
}
const rows = [
  { rowNumber: 2, name: 'New One', whatsapp: '9000000001' },
  { rowNumber: 3, name: 'Old One', whatsapp: '9000000002' },
  { rowNumber: 4, name: 'Old One again', whatsapp: '9000000002' },
]

describe('the importer with numbers already in the CRM', () => {
  test('TC-UPR-010 reregister: the new number is imported, the old one goes to the hook once, its row is not applied', async () => {
    const { pool, log } = fakePool(['9000000002'])
    const seen = []
    const r = await importLeadRows(pool, rows, {
      funnel: 'spl-webinar', existing: 'reregister',
      reRegister: async (_c, phone, fn) => { seen.push([phone, fn.funnel]); return { decision: { action: 'cleared', state: 'dnp' }, snapshot: { name: 'Old One' } } },
    })
    expect(seen).toEqual([['9000000002', 'paid']])
    expect(r).toMatchObject({ imported: 1, reregistered: 1, skipped: 0, failed: 0 })
    expect(r.repeats[0]).toMatchObject({ phone: '9000000002', action: 'cleared' })
    expect(log.filter((x) => x.startsWith('INSERT INTO leads')).length).toBe(1) // only the new number
  })
  test('TC-UPR-011 skip: the old number is left out and counted', async () => {
    const { pool } = fakePool(['9000000002'])
    const r = await importLeadRows(pool, rows, { funnel: 'spl-webinar', existing: 'skip' })
    expect(r).toMatchObject({ imported: 1, skipped: 2, reregistered: 0, failed: 0 })
  })
  test('TC-UPR-012 update (default, older clients): every row is applied as before', async () => {
    const { pool } = fakePool(['9000000002'])
    const r = await importLeadRows(pool, rows, { funnel: 'spl-webinar' })
    expect(r).toMatchObject({ imported: 3, skipped: 0, reregistered: 0, existing: 2 })
  })
})
