// Marketing → Retargeting: reading an inactive-leads upload (lib/inactive-leads.js).
// Pure — no DB. Expected values are counted by hand from the rows below.
import { describe, test, expect } from 'vitest'
import ExcelJS from 'exceljs'
import { parseCsv, parseInactiveFile } from '../../src/lib/inactive-leads.js'

describe('parseCsv', () => {
  test('quotes, doubled quotes, commas and newlines inside quotes, CRLF, BOM', () => {
    expect(parseCsv('﻿a,b\r\n"x, y","say ""hi"""\n"two\nlines",z')).toEqual([['a', 'b'], ['x, y', 'say "hi"'], ['two\nlines', 'z']])
  })
})

describe('parseInactiveFile', () => {
  const csv = [
    'Full Name,Mobile Number,Email ID,City,Remarks,Source',
    'Asha,+91 98765 43210,asha@x.in,Chennai,old lead,FB',
    'Bad,12345,,,,',
    ',,,,,',                                   // blank row — not counted
    'Ravi,09876543211,,Madurai,,',
    'Asha again,9876543210,,,,Insta',          // same number → the last row wins
  ].join('\n')

  test('csv: headers by alias, phones normalised, invalid + repeated counted, extras kept', async () => {
    const out = await parseInactiveFile(Buffer.from(csv), 'list.csv')
    expect(out.total).toBe(4)
    expect(out.invalid).toEqual([{ row: 3, value: '12345' }])
    expect(out.repeated).toBe(1)
    expect(out.rows.map((r) => r.phone)).toEqual(['9876543210', '9876543211'])
    expect(out.rows[0]).toMatchObject({ name: 'Asha again', email: '', city: '', extra: { Source: 'Insta' } })
    expect(out.rows[1]).toMatchObject({ name: 'Ravi', city: 'Madurai', extra: null })
  })

  test('xlsx: first sheet read the same way', async () => {
    const wb = new ExcelJS.Workbook()
    const ws = wb.addWorksheet('S')
    ws.addRow(['Name', 'WhatsApp', 'Note'])
    ws.addRow(['Meena', 9123456789, 'call back'])
    const out = await parseInactiveFile(Buffer.from(await wb.xlsx.writeBuffer()), 'list.xlsx')
    expect(out.rows).toEqual([{ phone: '9123456789', name: 'Meena', email: '', city: '', note: 'call back', extra: null }])
  })

  test('no phone column → a clear error', async () => {
    await expect(parseInactiveFile(Buffer.from('Name,City\nA,B'), 'x.csv')).rejects.toThrow(/phone column/)
  })
})
