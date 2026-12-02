// Leads Logic: one rotation for every lead, with owed turns (the user's rule, 2026-11-12).
// Pure function — no DB.
import { describe, test, expect } from 'vitest'
import { shareInRotation } from '../../src/lib/lead-rotation.js'

const P = 24, K = 36, R = 41 // Pavithra, Keerthika, Renu — turn order is staff id
const NAME = { [P]: 'P', [K]: 'K', [R]: 'R' }
const ALL = ['paid', 'order_created', 'failed']
const S = { PS: 'paid', OC: 'order_created', PF: 'failed' }
const leadsOf = (codes) => codes.split(' ').map((c, i) => ({ phone: `L${i + 1}`, state: S[c] }))
const who = (picks) => picks.map((p) => NAME[p.callerId]).join('')

describe('one rotation with owed turns', () => {
  const ticks = { [P]: ALL, [K]: ['paid'], [R]: ALL }
  const statesFor = (id) => ticks[id] || []
  const trial = leadsOf('OC PS OC PF OC PS OC PF OC PS')

  test('TC-ROT-001 the 10-lead trial: P K R P R K P R P K, 4 / 3 / 3', () => {
    const { picks, rotation } = shareInRotation({ leads: trial, callerIds: [P, K, R], statesFor, restart: true })
    expect(who(picks)).toBe('PKRPRKPRPK')
    expect(rotation).toEqual({ next: K, waiting: [] })
  })

  test('TC-ROT-001b each pick says why: their turn, an owed turn, or next after a passed turn', () => {
    const { picks } = shareInRotation({ leads: trial, callerIds: [P, K, R], statesFor, restart: true })
    expect(picks.map((p) => p.why)).toEqual(['turn', 'turn', 'turn', 'turn', 'next', 'owed', 'turn', 'next', 'turn', 'owed'])
    // Lead 5 (OC) was Keerthika's turn, but she only takes Payment success → Renu got it.
    expect(picks[4]).toMatchObject({ callerId: R, why: 'next', passed: [K] })
    expect(picks.filter((p) => p.why !== 'next').every((p) => p.passed.length === 0)).toBe(true)
  })

  test('TC-ROT-002 everyone ticking everything is a plain rotation', () => {
    const { picks } = shareInRotation({ leads: trial, callerIds: [P, K, R], statesFor: () => ALL, restart: true })
    expect(who(picks)).toBe('PKRPKRPKRP')
  })

  test('TC-ROT-003 the rotation carries over between runs exactly as one long run', () => {
    const one = shareInRotation({ leads: trial, callerIds: [P, K, R], statesFor, restart: true })
    let rotation = null
    let joined = ''
    for (const part of [trial.slice(0, 3), trial.slice(3, 5), trial.slice(5, 9), trial.slice(9)]) {
      const r = shareInRotation({ leads: part, callerIds: [P, K, R], statesFor, rotation })
      joined += who(r.picks)
      rotation = r.rotation
    }
    expect(joined).toBe(who(one.picks))
    expect(rotation).toEqual(one.rotation)
  })

  test('TC-ROT-004 a waiting caller is owed one turn at most', () => {
    // K is skipped on L2 and again on L4 before any paid lead arrives. She gets
    // the first PS (her owed turn); the second PS is P's normal turn, not a
    // second owed one.
    const { picks, rotation } = shareInRotation({ leads: leadsOf('OC OC OC OC PS PS'), callerIds: [P, K, R], statesFor, restart: true })
    expect(who(picks)).toBe('PRPRKP')
    expect(rotation).toEqual({ next: K, waiting: [] })
  })

  test('TC-ROT-005 two callers waiting for the same state: longest-waiting first', () => {
    const t = { [P]: ['paid'], [K]: ['paid'], [R]: ALL }
    const { picks } = shareInRotation({ leads: leadsOf('OC PS PS'), callerIds: [P, K, R], statesFor: (id) => t[id] || [], restart: true })
    expect(who(picks)).toBe('RPK')
  })

  test('TC-ROT-006 restart starts from the first caller and clears the waiting list', () => {
    const { picks, rotation } = shareInRotation({ leads: leadsOf('PS'), callerIds: [P, K, R], statesFor, rotation: { next: R, waiting: [K] }, restart: true })
    expect(who(picks)).toBe('P')
    expect(rotation).toEqual({ next: K, waiting: [] })
  })

  test('TC-ROT-007 a caller who left the pool hands on their turn and stops waiting', () => {
    // Saved: next = K, K also waiting. K is switched off, so the pool is [P, R].
    const { picks, rotation } = shareInRotation({ leads: leadsOf('PS OC'), callerIds: [P, R], statesFor, rotation: { next: K, waiting: [K] } })
    expect(who(picks)).toBe('RP')
    expect(rotation).toEqual({ next: R, waiting: [] })
  })

  test('TC-ROT-008 a state nobody ticked is left with no caller and owes nobody a turn', () => {
    const t = { [P]: ['paid'], [K]: ['paid'] }
    const { picks, rotation } = shareInRotation({ leads: leadsOf('PF PS'), callerIds: [P, K], statesFor: (id) => t[id] || [], restart: true })
    expect(picks).toEqual([{ phone: 'L2', callerId: P, why: 'turn', passed: [] }])
    expect(rotation).toEqual({ next: K, waiting: [] })
  })

  test('TC-ROT-009 an empty pool shares nothing', () => {
    expect(shareInRotation({ leads: trial, callerIds: [], statesFor }).picks).toEqual([])
  })
})

// Re-registered leads (the user's call, 2026-11-30): the agent shares them too,
// never back to the setter the lead left (`avoid`).
describe('re-registered leads never go back to the setter they left', () => {
  const statesFor = () => ALL

  test('TC-ROT-010 it is P’s turn but the lead left P → K gets it, P is owed the next turn', () => {
    const leads = [{ phone: 'R1', state: 'paid', avoid: [P] }, { phone: 'L2', state: 'paid' }]
    const { picks, rotation } = shareInRotation({ leads, callerIds: [P, K, R], statesFor, restart: true })
    expect(picks[0]).toMatchObject({ phone: 'R1', callerId: K, why: 'next', passed: [P] })
    expect(picks[1]).toMatchObject({ phone: 'L2', callerId: P, why: 'owed' })
    expect(rotation).toEqual({ next: R, waiting: [] })
  })

  test('TC-ROT-011 an owed turn is not paid with a lead that left that setter', () => {
    const leads = [{ phone: 'R1', state: 'paid', avoid: [P] }]
    const { picks } = shareInRotation({ leads, callerIds: [P, K, R], statesFor, rotation: { next: R, waiting: [P] } })
    expect(picks[0]).toMatchObject({ callerId: R, why: 'turn' })
  })

  test('TC-ROT-012 the only setter who could take it is the one it left → stays unassigned, nobody owed', () => {
    const leads = [{ phone: 'R1', state: 'paid', avoid: [P] }]
    const { picks, rotation } = shareInRotation({ leads, callerIds: [P], statesFor, restart: true })
    expect(picks).toEqual([])
    expect(rotation).toEqual({ next: P, waiting: [] })
  })
})
