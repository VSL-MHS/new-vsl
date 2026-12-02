// Repeat Lead Agent — the pure rules (no database).
import { describe, test, expect } from 'vitest'
import {
  isRepeatArrival, visitNumber, classifyRepeat, applyGrace, cleanRepeatSettings, REPEAT_SQL_OFF, REPEAT_SQL_ON,
  strandedToHeld, repeatLeadsTick, STRANDED_REPEATS_SQL, noteRepeatAssigned,
} from '../../src/lib/repeat-leads.js'

const T = Date.parse('2026-11-19T10:00:00Z')
const at = (mins) => new Date(T + mins * 60000).toISOString()
// A lead owned by a live setter, nothing else — override per case.
const lead = (x = {}) => ({ assigned_user_id: 7, owner_live: true, owner_name: 'Keerthika', ...x })

describe('which forms are repeats', () => {
  test('a brand-new lead’s first form is not a repeat', () => {
    expect(isRepeatArrival({ arrivedAt: at(0), prevArrivalAt: null, registeredAt: at(0) })).toBe(false)
  })
  test('a second form within the hour is the same visit (double click, back button)', () => {
    expect(isRepeatArrival({ arrivedAt: at(40), prevArrivalAt: at(0), registeredAt: at(0) })).toBe(false)
  })
  test('a form more than an hour after the last one is a repeat', () => {
    expect(isRepeatArrival({ arrivedAt: at(61), prevArrivalAt: at(0), registeredAt: at(0) })).toBe(true)
  })
  test('an imported / older lead with no earlier form counts its first form as a repeat', () => {
    expect(isRepeatArrival({ arrivedAt: at(0), prevArrivalAt: null, registeredAt: at(-2 * 24 * 60) })).toBe(true)
  })
  test('missing times never make a repeat', () => {
    expect(isRepeatArrival({ arrivedAt: null, prevArrivalAt: at(0) })).toBe(false)
    expect(isRepeatArrival({ arrivedAt: at(0), prevArrivalAt: null, registeredAt: null })).toBe(false)
  })
})

describe('registration numbers', () => {
  test('every form counts — even ones minutes apart (show all the times they came)', () => {
    expect(visitNumber([at(0), at(10), at(50)], at(0))).toBe(3)
    expect(visitNumber([at(0), at(10), at(200)], at(0))).toBe(3)
    expect(visitNumber(Array.from({ length: 100 }, (_, i) => at(i)), at(0))).toBe(100)
  })
  test('a lead created long before its first recorded form counts that registration', () => {
    expect(visitNumber([at(0)], at(-3000))).toBe(2)
  })
  test('never below 1', () => { expect(visitNumber([], null)).toBe(1) })
})

describe('what the agent does with each lead state', () => {
  test('active 1:1 (incl. rescheduled) stays with the booking setter', () => {
    expect(classifyRepeat(lead({ appt_at: at(600), booked: true }))).toMatchObject({ state: 'active_1to1', action: 'kept' })
  })
  test('Cancelled → cleared', () => {
    expect(classifyRepeat(lead({ booked: true, show_state: 'cancelled', last_outcome: 'not_interested', last_note_saved_at: at(-60) })))
      .toMatchObject({ state: 'cancelled', action: 'cleared' })
  })
  test('DNP → cleared', () => {
    expect(classifyRepeat(lead({ last_outcome: 'not_picked', last_note_saved_at: at(-60) }))).toMatchObject({ state: 'dnp', action: 'cleared' })
    expect(classifyRepeat(lead({ last_outcome: 'auto_paused', last_note_saved_at: at(-60) }))).toMatchObject({ state: 'dnp', action: 'cleared' })
  })
  test('Not Booked → cleared', () => {
    expect(classifyRepeat(lead({ last_outcome: 'not_interested', completed_at: at(-60), last_note_saved_at: at(-60) })))
      .toMatchObject({ state: 'not_booked', action: 'cleared' })
  })
  test('no setter (or a switched-off one) → waits in Unassigned', () => {
    expect(classifyRepeat(lead({ assigned_user_id: null }))).toMatchObject({ action: 'unassigned' })
    expect(classifyRepeat(lead({ owner_live: false }))).toMatchObject({ action: 'unassigned' })
  })
  test('converted and test leads are only logged', () => {
    expect(classifyRepeat(lead({ converted: true, last_outcome: 'not_picked' }))).toMatchObject({ action: 'logged' })
    expect(classifyRepeat(lead({ is_test: true }))).toMatchObject({ state: 'test', action: 'logged' })
  })
  test('never touched (no call, no form) → cleared to Unassigned, tagged Not touched', () => {
    expect(classifyRepeat(lead({}))).toMatchObject({ state: 'not_touched', action: 'cleared' })
    // a dialled call with no saved form is a touch — still being worked
    expect(classifyRepeat(lead({ any_call: true }))).toMatchObject({ state: 'other', action: 'kept' })
  })
  test('with the health coach → the coach is alerted, nothing moves', () => {
    const coach = { consulted: true, booked: true, hc_user_id: 9, coach_live: true, coach_name: 'Divya' }
    expect(classifyRepeat(lead({ ...coach, hc_status: 'done', hc_result: 'follow up' }))).toMatchObject({ state: 'coach_follow_up', action: 'coach' })
    expect(classifyRepeat(lead({ ...coach, hc_status: 'done', hc_result: 'paid', pay_mode: 'partial payment', converted: true })))
      .toMatchObject({ state: 'partial_payment', action: 'coach' })
    expect(classifyRepeat(lead({ ...coach, hc_status: null }))).toMatchObject({ state: 'with_coach', action: 'coach' })
  })
  test('coach marked Not converted → cleared, for a DIFFERENT setter', () => {
    const d = classifyRepeat(lead({ consulted: true, booked: true, hc_user_id: 9, coach_live: true, hc_status: 'done', hc_result: 'not converted' }))
    expect(d).toMatchObject({ state: 'not_converted', action: 'cleared' })
    expect(d.reason).toMatch(/different setter/)
    expect(classifyRepeat(lead({ consulted: true, hc_status: 'done', hc_result: 'not converted', assigned_user_id: null })))
      .toMatchObject({ state: 'not_converted', action: 'unassigned' })
  })
  test('fully converted → logged only; a form timeout is not a Not Booked', () => {
    expect(classifyRepeat(lead({ consulted: true, hc_user_id: 9, coach_live: true, hc_status: 'done', hc_result: 'paid', converted: true })))
      .toMatchObject({ action: 'logged' })
    expect(classifyRepeat(lead({ last_outcome: 'incomplete', completed_at: at(-60), last_note_saved_at: at(-60) }))).toMatchObject({ state: 'other', action: 'kept' })
  })
  test('other states stay with the owner', () => {
    expect(classifyRepeat(lead({ follow_up_at: at(120), last_outcome: 'follow_up', last_note_saved_at: at(-5) }))).toMatchObject({ state: 'call_back', action: 'kept' })
    expect(classifyRepeat(lead({ booked: true, coach_no_show: true }))).toMatchObject({ state: 'no_show', action: 'kept' })
    expect(classifyRepeat(lead({ booked: true, last_no_show_at: at(-30), last_note_saved_at: at(-90) }))).toMatchObject({ state: 'no_show', action: 'kept' })
    expect(classifyRepeat(lead({ next_batch_parked: true, last_outcome: 'completed', last_note_saved_at: at(-90), booked: true, completed_at: at(-90) }))).toMatchObject({ action: 'kept' })
  })
  test('a DNP saved AFTER a coach no-show is a DNP (cleared), not a no-show', () => {
    expect(classifyRepeat(lead({ booked: true, last_no_show_at: at(-90), last_outcome: 'not_picked', last_note_saved_at: at(-30), show_state: 'no_show' })))
      .toMatchObject({ state: 'dnp', action: 'cleared' })
  })
  test('on the setter’s follow up (Call Back) → kept like an active 1:1, "call them soon"', () => {
    const d = classifyRepeat(lead({ follow_up_at: at(240), last_outcome: 'follow_up', last_note_saved_at: at(-30) }))
    expect(d).toMatchObject({ state: 'call_back', action: 'kept' })
    expect(d.reason).toMatch(/follow up.*call them soon/)
  })
  test('a 1:1 cancelled by choosing Call back stays with the setter (follow up wins over Cancelled)', () => {
    expect(classifyRepeat(lead({ booked: true, show_state: 'cancelled', follow_up_at: at(120), last_outcome: 'follow_up', last_note_saved_at: at(-10) })))
      .toMatchObject({ state: 'call_back', action: 'kept' })
  })
  test('an older call back saved with no call-back time is still follow up', () => {
    expect(classifyRepeat(lead({ last_outcome: 'follow_up', last_note_saved_at: at(-600) }))).toMatchObject({ state: 'call_back', action: 'kept' })
  })
  test('a call back parked for the next batch is not on the Call Back list', () => {
    expect(classifyRepeat(lead({ follow_up_at: at(120), next_batch_parked: true, last_outcome: 'completed', completed_at: null, last_note_saved_at: at(-10) })))
      .toMatchObject({ state: 'next_batch', action: 'kept' })
  })
  test('a DNP with a call-back time set is a pending call back (kept)', () => {
    expect(classifyRepeat(lead({ last_outcome: 'not_picked', follow_up_at: at(60), last_note_saved_at: at(-5) }))).toMatchObject({ state: 'call_back', action: 'kept' })
  })
})

describe('20-minute grace while the setter is on it', () => {
  const cleared = { state: 'dnp', action: 'cleared', reason: '' }
  test('touched 5 minutes ago → waiting', () => {
    expect(applyGrace(cleared, { owner_last_touch_at: at(-5), owner_name: 'Priya' }, T)).toMatchObject({ action: 'waiting' })
  })
  test('quiet for 25 minutes → cleared', () => {
    expect(applyGrace(cleared, { owner_last_touch_at: at(-25) }, T)).toMatchObject({ action: 'cleared' })
  })
  test('only clears wait — a kept lead is untouched', () => {
    expect(applyGrace({ action: 'kept' }, { owner_last_touch_at: at(-1) }, T)).toMatchObject({ action: 'kept' })
  })
})

describe('settings and SQL', () => {
  test('no saved mode reads as ON (no switch in the app); a saved off is honoured', () => {
    expect(cleanRepeatSettings({ mode: 'maybe' }).mode).toBe('on')
    expect(cleanRepeatSettings({ mode: 'dry_run' }).mode).toBe('dry_run')
    expect(cleanRepeatSettings(null).mode).toBe('on')
    expect(cleanRepeatSettings({ mode: 'off' }).mode).toBe('off')
  })
  test('until the table exists every fragment is neutral', () => {
    expect(REPEAT_SQL_OFF.ready).toBe(false)
    expect(REPEAT_SQL_OFF.open('leads.')).toBe('FALSE')
    expect(REPEAT_SQL_OFF.cols('leads.')).toContain('FALSE AS repeat_open')
  })
  test('live fragments use the given prefix', () => {
    expect(REPEAT_SQL_ON.open('leads.')).toMatch(/^leads\.phone IN \(/)
    expect(REPEAT_SQL_ON.held('l.')).toMatch(/^l\.phone IN \(/)
    expect(REPEAT_SQL_ON.kind('l.')).toContain('r2.phone = l.phone')
  })
})

// The user's rule, 2026-11-25: ANY re-registered lead on a switched-OFF setter waits
// in Unassigned, ready for a manager to move — even a follow up or a fixed 1:1.
describe('setter switched OFF', () => {
  const off = (x) => lead({ owner_live: false, owner_name: 'Prem Kumar', ...x })
  test('comes back to an OFF setter → Unassigned, whatever the setter-side state', () => {
    for (const x of [
      { appt_at: at(60 * 24) },                                   // 1:1 fixed
      { follow_up_at: at(60), last_outcome: 'follow_up' },        // follow up / call back
      { coach_no_show: true, appt_at: at(-60) },                  // coach no-show, setter rebooking
      { next_batch_parked: true },                                // next batch
      { last_outcome: 'not_picked' }, {},                         // DNP, never touched
    ]) expect(classifyRepeat(off(x)).action).toBe('unassigned')
  })
  test('with the coach / converted keep their own rules', () => {
    expect(classifyRepeat(off({ consulted: true, hc_user_id: 9, coach_live: true, hc_result: 'follow up' })).action).toBe('coach')
    expect(classifyRepeat(off({ converted: true })).action).toBe('logged')
  })
  test('a kept repeat whose setter went OFF later → waits in Unassigned', () => {
    expect(strandedToHeld({ action: 'kept', reason: 'On X follow up' }, 'SARAMBEE')).toEqual({
      action: 'unassigned', leadState: 'unassigned',
      reason: 'On X follow up · Later: SARAMBEE was switched off — it waits in Unassigned for a manager.',
    })
  })
  test('a cleared repeat handed to a setter who went OFF stays cleared (record credit), only the hand-out goes', () => {
    const h = strandedToHeld({ action: 'cleared', assigned_to: 5 }, 'Renu')
    expect(h.action).toBe('cleared')
    expect(h.leadState).toBe(null)
  })

  test('the tick moves stranded repeats back to Unassigned and tells Sales', async () => {
    const calls = []
    const stranded = [{ id: 11, phone: '8637647931', action: 'kept', assigned_to: null, reason: 'kept', name: 'Amuthakarthi', owner_name: 'SARAMBEE' }]
    const client = {
      release() {},
      async query(sql, args) {
        calls.push([sql, args])
        if (sql.includes('FROM settings') && args?.[0] === 'repeat_leads_cursor') return { rows: [{ value: '100' }] }
        if (sql.includes('FROM settings')) return { rows: [] }
        if (sql.includes('pg_try_advisory_lock')) return { rows: [{ ok: true }] }
        if (sql === STRANDED_REPEATS_SQL) return { rows: stranded }
        if (sql.includes('UPDATE lead_repeats SET action')) return { rowCount: 1, rows: [] }
        return { rows: [], rowCount: 0 }
      },
    }
    const held = []
    const out = await repeatLeadsTick({ pool: { connect: async () => client }, snapshotSql: 'SELECT 1', notify: { held: async (l) => held.push(l) } })
    const upd = calls.find(([s]) => s.includes('UPDATE lead_repeats SET action'))
    expect(upd[1].slice(0, 3)).toEqual([11, 'unassigned', 'unassigned'])
    expect(upd[0]).toContain('assigned_to = NULL')
    expect(held).toEqual([{ phone: '8637647931', name: 'Amuthakarthi' }])
    expect(out.note).toContain('1 waits in unassigned')
  })
})

describe('manager hand-out', () => {
  // A fake client: the table exists, and the repeat row is still waiting for a setter.
  const fake = () => {
    const calls = []
    return {
      calls,
      async query(sql, args) {
        calls.push([sql, args])
        if (sql.includes('to_regclass')) return { rows: [{ ok: true }] }
        if (sql.includes('UPDATE lead_repeats')) return { rows: args[0].map((phone) => ({ phone })) }
        return { rows: [], rowCount: 0 }
      },
    }
  }
  test('given back to the SAME setter it was cleared from → no longer waiting, turned fresh', async () => {
    const c = fake()
    const fresh = await noteRepeatAssigned(c, ['9185262663'], 56, 1)   // Vinotha, the setter it was cleared from
    expect(fresh).toEqual(['9185262663'])
    const upd = c.calls.find(([sql]) => sql.includes('UPDATE lead_repeats'))[0]
    expect(upd).not.toMatch(/prev_setter_id/)                  // no "different setter only" guard left
    expect(c.calls.some(([sql]) => sql.includes('INSERT INTO lead_assignments'))).toBe(true)
  })
})
