// matchRecording (lib/meet-match.js) — which 1:1 a coach-made Meet recording
// belongs to. Rules (the user's call, 2026-11-23): ±180 min of the appointment;
// when unsure → null (the recording waits for an admin).
import { describe, test, expect } from 'vitest'
import { matchRecording, namesDuring, peopleDuring, normName } from '../../src/lib/meet-match.js'

const at = (hhmm) => new Date(`2026-11-23T${hhmm}:00+05:30`)
const lead = (phone, name, hhmm) => ({ phone, name, apptAt: at(hhmm) })
const meet = (hhmm, names = []) => ({ startAt: at(hhmm), endAt: null, names })

describe('matchRecording', () => {
  test('name in the call + appointment in the hour → that lead', () => {
    expect(matchRecording(meet('15:10', ['Ravi K']), [lead('1', 'Ravi Kumar', '15:00'), lead('2', 'Meera', '15:30')])).toBe('1')
  })

  test('outside ±180 min → nothing, even with the right name', () => {
    expect(matchRecording(meet('18:05', ['Ravi']), [lead('1', 'Ravi Kumar', '15:00')])).toBe(null)
    expect(matchRecording(meet('11:55', ['Ravi']), [lead('1', 'Ravi Kumar', '15:00')])).toBe(null)
    expect(matchRecording(meet('18:00', ['Ravi']), [lead('1', 'Ravi Kumar', '15:00')])).toBe('1')   // exactly 180 min
    expect(matchRecording(meet('17:00', ['Ravi']), [lead('1', 'Ravi Kumar', '15:00')])).toBe('1')   // 2 h late still counts
  })

  test('two leads with the matching name that hour → unsure', () => {
    expect(matchRecording(meet('15:00', ['Ravi']), [lead('1', 'Ravi Kumar', '14:45'), lead('2', 'Ravi Shankar', '15:20')])).toBe(null)
  })

  test('only one 1:1 that hour and the patient joined as a guest → that lead', () => {
    expect(matchRecording(meet('15:05', ['Guest']), [lead('1', 'Lakshmi', '15:00')])).toBe('1')
    expect(matchRecording(meet('15:05', ['R K']), [lead('1', 'Lakshmi', '15:00')])).toBe('1')
    expect(matchRecording(meet('15:05', []), [lead('1', 'Lakshmi', '15:00')])).toBe('1')
  })

  test('a named stranger (maybe a team meeting) → unsure', () => {
    expect(matchRecording(meet('15:05', ['Arun Example']), [lead('1', 'Lakshmi', '15:00')])).toBe(null)
  })

  test('two 1:1s that hour and no name to tell them apart → unsure', () => {
    expect(matchRecording(meet('15:05', ['Guest']), [lead('1', 'Lakshmi', '15:00'), lead('2', 'Meera', '17:30')])).toBe(null)
  })

  test('bad input never throws', () => {
    expect(matchRecording({}, [lead('1', 'Ravi', '15:00')])).toBe(null)
    expect(matchRecording(meet('15:00', ['Ravi']), null)).toBe(null)
    expect(matchRecording(meet('15:00', ['Ravi']), [{ phone: '1', name: 'Ravi', apptAt: null }])).toBe(null)
  })

  test('normName drops titles and symbols', () => {
    expect(normName('Dr. Ravi  Kumar (2)')).toBe('ravi kumar')
  })
})

// namesDuring — who was in the call while ONE recording ran (2026-11-25 fix).
describe('namesDuring', () => {
  const t = (hms) => new Date(`2026-11-25T${hms}+05:30`)
  const who = (name, ...spans) => ({ name, sessions: spans.map(([a, b]) => ({ start: t(a), end: b ? t(b) : null })) })
  // The real case: Gokila's one room, two patients back to back, two recordings.
  const people = [
    who('GOKILA E', ['11:15:30', '13:17:51']),
    who('Devadoss Samuel', ['11:16:43', '12:16:04']),
    who('joe badhri', ['12:16:11', '13:18:01']),
  ]
  const leads = [lead('9789612696', 'Devadoss Samuel', '13:00'), lead('9894581099', 'Maria joseph', '13:00')]
  const onDay = (l) => ({ ...l, apptAt: new Date(l.apptAt.getTime() + 2 * 86400000) })   // 23 → 25 Nov

  test('first recording = Devadoss only (joe was in for 14 s of it)', () => {
    expect(namesDuring(people, t('11:17:16'), t('12:16:25'))).toEqual(['GOKILA E', 'Devadoss Samuel'])
  })
  test('second recording = joe only — no longer filed under Devadoss', () => {
    const names = namesDuring(people, t('12:16:35'), t('13:18:02'))
    expect(names).toEqual(['GOKILA E', 'joe badhri'])
    expect(matchRecording({ startAt: t('12:16:35'), endAt: t('13:18:02'), names: names.slice(1) }, leads.map(onDay))).toBe(null)
  })
  test('still in the call (no end yet) counts', () => {
    expect(namesDuring([who('Ravi', ['10:00:00', null])], t('10:30:00'), t('11:00:00'))).toEqual(['Ravi'])
  })
  test('a short recording needs half of it, not a full minute', () => {
    expect(namesDuring([who('Ravi', ['10:00:00', '10:00:20'])], t('10:00:00'), t('10:01:00'))).toEqual([])
    expect(namesDuring([who('Ravi', ['10:00:00', '10:00:40'])], t('10:00:00'), t('10:01:10'))).toEqual(['Ravi'])
  })
  test('left and came back: any session in the recording counts', () => {
    expect(namesDuring([who('Ravi', ['09:00:00', '09:10:00'], ['10:05:00', '10:20:00'])], t('10:00:00'), t('10:30:00'))).toEqual(['Ravi'])
  })
  test('no start → nobody', () => {
    expect(namesDuring(people, null, null)).toEqual([])
  })
})

describe('peopleDuring', () => {
  const t = (m) => new Date(Date.parse('2026-11-23T10:00:00Z') + m * 60000)
  test('counts people present ≥ 1 min of the recording, named or not', () => {
    const people = [
      { name: 'Swathika up', sessions: [{ start: t(0), end: t(40) }] },
      { name: '', sessions: [{ start: t(5), end: t(30) }] },            // a nameless guest is still a person
      { name: 'Ravi', sessions: [{ start: t(50), end: t(60) }] },       // after this recording ended
    ]
    expect(peopleDuring(people, t(0), t(40))).toBe(2)
    expect(namesDuring(people, t(0), t(40))).toEqual(['Swathika up'])
  })
  test('the coach waiting alone → 1', () => {
    expect(peopleDuring([{ name: 'Swathika up', sessions: [{ start: t(0), end: t(20) }] }], t(0), t(20))).toBe(1)
  })
})
