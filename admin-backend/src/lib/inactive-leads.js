// Marketing → Retargeting: reading an uploaded file of INACTIVE LEADS (the user's call, 2026-12-03).
// An .xlsx (first sheet) or a .csv. Row 1 is the header; only a phone column is required.
// Known headers fill name / phone / email / city / note; every other column is kept in `extra`.
import ExcelJS from 'exceljs'
import { normalizePhone } from './lead-sheet-import.js'

const ALIASES = {
  name: ['name', 'full name', 'lead name', 'customer name', 'student name', 'first name'],
  phone: ['phone', 'phone number', 'mobile', 'mobile number', 'mobile no', 'mobile no.', 'whatsapp', 'whatsapp number',
    'whatsapp no', 'number', 'contact', 'contact number', 'phone no', 'phone no.', 'ph no', 'cell'],
  email: ['email', 'email id', 'e-mail', 'mail', 'email address'],
  city: ['city', 'location', 'place', 'district', 'state'],
  note: ['note', 'notes', 'remark', 'remarks', 'comment', 'comments'],
}
const FIELD_OF = new Map(Object.entries(ALIASES).flatMap(([f, list]) => list.map((a) => [a, f])))
const key = (v) => String(v ?? '').trim().toLowerCase().replace(/\s+/g, ' ')

function cellText(v) {
  if (v == null) return ''
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? '' : v.toISOString().slice(0, 10)
  if (typeof v === 'object' && v.text != null) return String(v.text)          // hyperlink / rich text
  if (typeof v === 'object' && Array.isArray(v.richText)) return v.richText.map((t) => t.text).join('')
  if (typeof v === 'object' && v.result != null) return cellText(v.result)     // formula
  return String(v)
}

// A small RFC-4180 reader: quoted fields, "" inside quotes, commas and newlines inside quotes.
export function parseCsv(text) {
  const rows = []
  let row = []
  let cell = ''
  let quoted = false
  const s = String(text).replace(/^﻿/, '')
  for (let i = 0; i < s.length; i++) {
    const c = s[i]
    if (quoted) {
      if (c === '"' && s[i + 1] === '"') { cell += '"'; i++ } else if (c === '"') quoted = false
      else cell += c
    } else if (c === '"') quoted = true
    else if (c === ',') { row.push(cell); cell = '' }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i++
      row.push(cell); rows.push(row); row = []; cell = ''
    } else cell += c
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row) }
  return rows
}

async function readGrid(buffer, fileName) {
  if (/\.csv$/i.test(fileName)) return parseCsv(buffer.toString('utf8'))
  const wb = new ExcelJS.Workbook()
  await wb.xlsx.load(buffer)
  const sheet = wb.worksheets[0]
  if (!sheet) throw new Error('The workbook has no sheet to read.')
  const grid = []
  sheet.eachRow({ includeEmpty: false }, (row) => {
    const cells = []
    row.eachCell({ includeEmpty: true }, (cell, col) => { cells[col - 1] = cellText(cell.value) })
    grid.push(Array.from(cells, (v) => v ?? ''))
  })
  return grid
}

// → { rows: [{ phone, name, email, city, note, extra }], total, invalid: [{ row, value }], repeated }
// `rows` holds one entry per valid phone (a number twice in the file = its last row).
export async function parseInactiveFile(buffer, fileName) {
  const grid = await readGrid(buffer, fileName)
  if (!grid.length) throw new Error('The file is empty.')
  const header = grid[0].map((h) => String(h ?? '').trim())
  const colOf = {}
  header.forEach((h, i) => { const f = FIELD_OF.get(key(h)); if (f && colOf[f] == null) colOf[f] = i })
  if (colOf.phone == null) throw new Error('No phone column found — name one column "Phone" (or Mobile / WhatsApp).')
  const known = new Set(Object.values(colOf))

  const byPhone = new Map()
  const invalid = []
  let total = 0
  let repeated = 0
  grid.slice(1).forEach((cells, i) => {
    const text = (c) => (c == null ? '' : String(cells[c] ?? '').trim())
    if (!cells.some((v) => String(v ?? '').trim())) return   // a blank row
    total++
    const raw = text(colOf.phone)
    const phone = normalizePhone(raw)
    if (!phone) { invalid.push({ row: i + 2, value: raw }); return }
    const extra = {}
    header.forEach((h, c) => { if (!known.has(c) && h && text(c)) extra[h.slice(0, 80)] = text(c).slice(0, 500) })
    if (byPhone.has(phone)) repeated++
    byPhone.set(phone, {
      phone,
      name: text(colOf.name).slice(0, 200),
      email: text(colOf.email).slice(0, 200),
      city: text(colOf.city).slice(0, 120),
      note: text(colOf.note).slice(0, 1000),
      extra: Object.keys(extra).length ? extra : null,
    })
  })
  return { rows: [...byPhone.values()], total, invalid, repeated }
}
