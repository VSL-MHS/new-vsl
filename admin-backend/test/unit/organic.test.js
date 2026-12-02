// Sales → Organic: the ORGANIC sheet builders (lib/organic.js). Pure functions —
// no network, no DB. Expected values are counted by hand from the made-up rows
// below, not taken from the code.
import { describe, test, expect } from 'vitest'
import { buildLeads, buildPaid, buildSalary, buildAll, toLeadCsv, parseCsv } from '../../src/lib/organic.js'

const FORM = 'ORGANIC FORM LEADS 2026', CALL = 'ORGANIC INCOMMING CALL - 2026'
const leadCsv = (rows) => ['LEAD GENERATED,PHONE NUMBER,SHEET NAME,MONTH', ...rows.map((r) => `${r[0]},${r[1]},${r[2]},x`)].join('\n') + '\n'

describe('organic sheet builders', () => {
  test('CSV parser keeps quoted commas and doubled quotes', () => {
    expect(parseCsv('a,"b,c","d ""e"""\r\n1,2,3')).toEqual([['a', 'b,c', 'd "e"'], ['1', '2', '3']])
  })

  test('LEAD GENERATION tab: dd-Mon-yyyy and m/d/yyyy dates, phone from column G when B is empty', () => {
    const tab = 'DATE,PHONE,SHEET,MONTH,E,F,ALT\n05-Nov-2026,+91 98765 43210,' + FORM + ',Nov,,,\n11/6/2026 10:00,,' + CALL + ',Nov,,,9123456789\nnot a date,1,2,3\n'
    expect(toLeadCsv(tab).split('\n')).toEqual(['LEAD GENERATED,PHONE NUMBER,SHEET NAME,MONTH',
      `05-Nov-2026,+919876543210,${FORM},Nov`, `11/6/2026 10:00,9123456789,${CALL},Nov`, ''])
  })

  test('leads: totals, unique numbers (first-seen month), per source', () => {
    const L = buildLeads(leadCsv([
      ['30-Oct-2026', '9000000001', FORM],
      ['01-Nov-2026', '9000000001', CALL], // same person again, new month
      ['01-Nov-2026', '9000000002', FORM],
      ['02-Nov-2026', '9000000003', CALL],
    ]))
    expect(L.total).toBe(4)
    expect(L.unique).toBe(3)
    expect(L.daily['2026-11-01']).toEqual({ [CALL]: 1, [FORM]: 1 })
    expect(L.uniqueByMonth).toEqual({ '2026-10': 1, '2026-11': 2 })
    expect(L.uniqueBySource).toEqual({ [FORM]: 2, [CALL]: 2 })
    expect(L.uniqueM['2026-11']).toEqual({ all: 3, [CALL]: 2, [FORM]: 1 })
  })

  test('paid: L1 per day, L2 matched through the L2-PAID tab, split by the lead source', () => {
    const leads = leadCsv([['01-Oct-2026', '9000000001', FORM], ['02-Oct-2026', '9000000002', CALL]])
    const paid = ['h,PHONE,,,L1 PAID DATE,,,STATUS,L2 DATE,,,TYPE',
      'a,9000000001,,,05-Oct-2026,,,,,,,FORM',
      'b,9000000002,,,05-Oct-2026,,,,03-Nov-2026,,,CALL',
      'c,9000000009,,,06-Oct-2026,,,,,,,CALL'].join('\n')
    const l2 = 'a,b,PHONE,c,ALT\nx,y,9000000002,z,\n'
    const P = buildPaid(paid, leads, l2)
    expect(P.l1).toBe(3)
    expect(P.l2).toBe(1)
    expect(P.daily['2026-10-05']).toMatchObject({ l1: 2, l2: 1, l1f: 1, l1c: 1, l2c: 1, l2f: 0 })
    expect(P.daily['2026-10-06']).toMatchObject({ l1: 1, l1u: 1 }) // not in LEAD GENERATION
    expect(P.d2['2026-11-03']).toEqual({ n: 1, tf: 0, tc: 1 })
    expect(P.split['2026-11']).toEqual({ '2026-10': 1 }) // L2 in Nov from an Oct lead
    expect(P.match).toEqual({ form: 1, call: 1, both: 0, unmatched: 1 })
  })

  test('salary: VALUE + JOINING date only, bad rows skipped', () => {
    expect(buildSalary('NAME,VALUE,JOINING DATE\na,"22,000",3-Jun-2026\nb,0,1-Jul-2026\nc,500,someday\n'))
      .toEqual([{ v: 22000, j: '2026-06-03' }])
    expect(() => buildSalary('NAME,AMOUNT\na,1\n')).toThrow(/columns/)
  })

  describe('buildAll sanity checks (a broken pull must not replace good data)', () => {
    const many = (n) => Array.from({ length: n }, (_, i) => `${String((i % 28) + 1).padStart(2, '0')}-Oct-2026,${9000000000 + i},${FORM},Oct`)
    const lead = ['DATE,PHONE,SHEET,MONTH', ...many(600)].join('\n')
    const paid = ['h,PHONE,,,L1 PAID DATE,,,STATUS,L2 DATE,,,TYPE', ...Array.from({ length: 60 }, (_, i) => `a,${9000000000 + i},,,05-Oct-2026,,,,,,,FORM`)].join('\n')
    const l2 = ['a,b,PHONE', ...Array.from({ length: 60 }, () => 'x,y,1')].join('\n')

    test('a healthy pull builds all three', () => {
      const d = buildAll({ lead, paid, l2, salary: 'NAME,VALUE,JOINING DATE\na,100,1-Oct-2026' })
      expect(d.LEADS.total).toBe(600)
      expect(d.PAID.l1).toBe(60)
      expect(d.SALARY).toEqual([{ v: 100, j: '2026-10-01' }])
    })
    test('too few lead rows, a wrong paid tab or a short L2 tab is refused', () => {
      expect(() => buildAll({ lead: ['DATE', ...many(100)].join('\n'), paid, l2 })).toThrow(/too small/)
      expect(() => buildAll({ lead, paid: paid.replace('L1 PAID', 'X'), l2 })).toThrow(/ORGANIC PAID/)
      expect(() => buildAll({ lead, paid, l2: 'a\nb' })).toThrow(/L2-PAID/)
    })
    test('a missing or broken SALARY tab keeps the last good salary', () => {
      const prev = [{ v: 1, j: '2026-01-01' }]
      expect(buildAll({ lead, paid, l2, salary: null }, prev).SALARY).toBe(prev)
      expect(buildAll({ lead, paid, l2, salary: 'NAME\nx' }, prev).SALARY).toBe(prev)
    })
  })
})
