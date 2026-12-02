// senior-qa-pro · Chunk A · admin-backend
// Converted-leads sheet builder (buildConvertedSheet). DB is MOCKED — no DB, no
// production access. Expected values are derived independently from the business
// rules the user approved (Wellness "Enrolled Leads" format), NOT from the code.
import { describe, test, expect, beforeEach, vi } from 'vitest'

vi.mock('../../src/db.js', () => ({ query: vi.fn(), pool: {} }))
vi.mock('../../src/lib/google-sheets.js', () => ({
  accessToken: vi.fn(), sheets: vi.fn(), isConfigured: vi.fn(() => true), spreadsheetIdFromUrl: vi.fn(),
}))
vi.mock('../../src/lib/settings.js', () => ({ getSettings: vi.fn(async () => ({})) }))

import { query } from '../../src/db.js'
import { buildConvertedSheet } from '../../src/lib/converted-sync.js'

const HEADER = ['Access Batch', 'Web Batch/Course', 'Paid Date', 'Paid Name', 'Phone Number',
  'Alternate number', 'Email', 'Payment mode', 'Conversion Mode', 'Type', 'Caller Name',
  'Health Coach', 'Lead status', 'Remarks', 'Freeze/Refund']
const col = (name) => HEADER.indexOf(name)

// A converted lead row as the builder's SQL would return it.
const row = (o) => ({
  phone: o.phone, name: o.name ?? 'Test Name', email: o.email ?? null,
  payment_phone: o.payment_phone ?? null, payment_status: o.payment_status ?? 'success',
  sort_date: o.sort_date ?? '2026-08-01', pay_mode: o.pay_mode ?? 'emi', amount: o.amount ?? '29000',
  hc_remarks: o.hc_remarks ?? null, level: o.level ?? null,
  setter_name: o.setter_name ?? 'Setter One', coach_name: o.coach_name ?? 'Coach One',
})

beforeEach(() => { query.mockReset() })

describe('buildConvertedSheet — Wellness "Enrolled Leads" format', () => {
  test('TC-CS-001 header has the 15 expected columns in order (incl. Health Coach)', async () => {
    query.mockResolvedValue({ rows: [] })
    const [header] = await buildConvertedSheet([])
    expect(header).toEqual(HEADER)
    expect(col('Health Coach')).toBe(11)
  })

  test('TC-CS-002 Type = "L2 (29,000)" when level and amount are present', async () => {
    query.mockResolvedValue({ rows: [row({ phone: '9000000001', level: 'level 2', amount: '29000' })] })
    const [, r] = await buildConvertedSheet([])
    expect(r[col('Type')]).toBe('L2 (29,000)')
  })

  test('TC-CS-003 Type = bare "25,000" when amount present but no level', async () => {
    query.mockResolvedValue({ rows: [row({ phone: '9000000002', level: null, amount: '25000' })] })
    const [, r] = await buildConvertedSheet([])
    expect(r[col('Type')]).toBe('25,000')
  })

  test('TC-CS-004 Type L1 and Indian grouping for large amounts', async () => {
    query.mockResolvedValue({ rows: [
      row({ phone: '9000000003', level: 'level 1', amount: '3500' }),
      row({ phone: '9000000004', level: 'level 2', amount: '128318', sort_date: '2026-08-02' }),
    ] })
    const sheet = await buildConvertedSheet([])
    expect(sheet[1][col('Type')]).toBe('L1 (3,500)')
    expect(sheet[2][col('Type')]).toBe('L2 (1,28,318)') // Indian digit grouping
  })

  test('TC-CS-005 Paid Date is DD-Mon-YYYY', async () => {
    query.mockResolvedValue({ rows: [row({ phone: '9000000005', sort_date: '2026-10-13' })] })
    const [, r] = await buildConvertedSheet([])
    expect(r[col('Paid Date')]).toBe('13-Oct-2026')
  })

  test('TC-CS-006 Web Batch/Course pre-fills "VSL" for every lead', async () => {
    query.mockResolvedValue({ rows: [row({ phone: '9000000006' }), row({ phone: '9000000007', sort_date: '2026-08-03' })] })
    const sheet = await buildConvertedSheet([])
    for (const r of sheet.slice(1)) expect(r[col('Web Batch/Course')]).toBe('VSL')
  })

  test('TC-CS-007 Conversion Mode = Offline for manual payment, Online otherwise', async () => {
    query.mockResolvedValue({ rows: [
      row({ phone: '9000000008', payment_status: 'manual' }),
      row({ phone: '9000000009', payment_status: 'success', sort_date: '2026-08-04' }),
    ] })
    const sheet = await buildConvertedSheet([])
    expect(sheet[1][col('Conversion Mode')]).toBe('Offline')
    expect(sheet[2][col('Conversion Mode')]).toBe('Online')
  })

  test('TC-CS-008 void@razorpay.com placeholder email is blanked; real email kept', async () => {
    query.mockResolvedValue({ rows: [
      row({ phone: '9000000010', email: 'void@razorpay.com' }),
      row({ phone: '9000000011', email: 'real@example.com', sort_date: '2026-08-05' }),
    ] })
    const sheet = await buildConvertedSheet([])
    expect(sheet[1][col('Email')]).toBe('')
    expect(sheet[2][col('Email')]).toBe('real@example.com')
  })

  test('TC-CS-009 Lead status is "Enrolled"; Payment mode caps EMI; Health Coach filled', async () => {
    query.mockResolvedValue({ rows: [row({ phone: '9000000012', pay_mode: 'emi', coach_name: 'Swathika' })] })
    const [, r] = await buildConvertedSheet([])
    expect(r[col('Lead status')]).toBe('Enrolled')
    expect(r[col('Payment mode')]).toBe('EMI')
    expect(r[col('Health Coach')]).toBe('Swathika')
  })

  test('TC-CS-010 one row per phone — duplicate phone is deduped', async () => {
    query.mockResolvedValue({ rows: [
      row({ phone: '9000000013', name: 'First' }),
      row({ phone: '919000000013', name: 'Dup same 10-digit', sort_date: '2026-08-06' }),
    ] })
    const sheet = await buildConvertedSheet([])
    expect(sheet.length - 1).toBe(1) // header + exactly one data row
  })

  test('TC-CS-011 team-typed values (Access Batch, Remarks) are preserved by phone', async () => {
    const existing = [
      HEADER,
      // prior sheet row for this phone with hand-typed team values
      ['BATCH-7', 'VSL', '01-Aug-2026', 'Test Name', '919000000014', '', '', 'EMI', 'Online',
        'L2 (29,000)', 'Setter One', 'Coach One', 'Enrolled', 'hand-written note', 'FREEZE'],
    ]
    query.mockResolvedValue({ rows: [row({ phone: '9000000014', hc_remarks: 'app remark' })] })
    const [, r] = await buildConvertedSheet(existing)
    expect(r[col('Access Batch')]).toBe('BATCH-7')       // kept
    expect(r[col('Remarks')]).toBe('hand-written note')   // kept, not overwritten by app remark
    expect(r[col('Freeze/Refund')]).toBe('FREEZE')        // kept
  })

  test('TC-CS-012 empty converted set → header only, no rows', async () => {
    query.mockResolvedValue({ rows: [] })
    const sheet = await buildConvertedSheet([])
    expect(sheet.length).toBe(1)
    expect(sheet[0]).toEqual(HEADER)
  })
})
