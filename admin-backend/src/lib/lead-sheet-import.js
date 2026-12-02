// ---- Lead sheet import (Sales → Leads → Upload → Import) --------------------
//
// Turns a row from the Leads Upload Template into the same DB state a setter
// taking a live incoming call produces by hand: a lead row (see POST
// /caller/lead in routes/admin.js) plus one call_notes entry (see POST
// /caller/note/:phone). This sheet exists for ONE purpose — logging leads
// that came in by phone, not through a funnel. 2026-11-22 (the user's call):
// the uploader now PICKS the funnel after each upload (UPLOAD_FUNNELS below);
// the sheet's own Funnel column is still ignored. Every imported lead keeps
// source_detail = 'sheet-import' — that is what greys its row on the Leads page.
//
// A sheet row is one snapshot, not a call history: it can only carry the
// LATEST tag/remarks/appointment for a lead, so each row becomes exactly one
// call_notes entry, not several. A lead already in the system (same phone)
// is updated, not skipped — matching how every other importer in this app
// (sheet-import.js, pennovate-import.js, POST /caller/lead) already treats a
// repeat phone number.
import ExcelJS from 'exceljs'
import { customUploadFunnel } from './custom-funnels.js'

const HEADER_ALIASES = {
  date: ['date'],
  name: ['name'],
  whatsapp: ['whatsapp'],
  payPhone: ['pay phone'],
  status: ['status'],
  batch: ['batch'],
  assignedSetter: ['assigned setter'],
  paymentMode: ['payment mode'],
  firstCall: ['first call'],
  tag: ['tag'],
  subTag: ['sub tag'],
  sugarLevel: ['sugar level'],
  age: ['age'],
  gender: ['gender'],
  professional: ['professional'],
  location: ['location'],
  apptAt: ['appt date & time', 'appt date and time', 'appt date'],
  assignedHc: ['assigned hc'],
  hcStatus: ['hc status'],
  setterRemarks: ['setter remarks'],
  hcRemarks: ['hc remarks'],
  paymentAmount: ['payment amount'],
  paymentPlatform: ['payment platform'],
  convertedDate: ['converted date'],
  recording: ['recording'],
  // Funnel is read from the sheet but never used — see the header comment.
  funnel: ['funnel'],
}

// The funnels an upload can be filed under (the uploader picks one after each
// upload). The Leads page tells the page funnels apart by LANDING PAGE, not by
// a name (see tierSql in routes/admin.js and funnelInfo in Admin.jsx), so each
// one is stored as the funnel column + a landing page of that funnel's site.
export const UPLOAD_FUNNELS = {
  '199': { label: '199 - MHS', funnel: 'paid', landing: 'https://consult.doctorfarmer.org/' },
  '199-mnj': { label: '199 - TFS', funnel: 'paid', landing: 'https://consult.myhealthschool.in/' },
  'spl-webinar': { label: 'SPL Webinar', funnel: 'paid', landing: 'https://1to1consult.myhealthschool.in/' },
  '50': { label: '50 - MHS', funnel: 'paid', landing: 'https://doctorfarmer.org/' },
  '50-organic': { label: '50 - Organic', funnel: 'paid', landing: 'https://doctorfarmer.org/support' },
  pennovate: { label: 'Pennovate', funnel: 'pennovate', landing: null },
  incoming: { label: 'Incoming', funnel: 'incoming', landing: null },
  'mdc-camp': { label: 'MDC Camp', funnel: 'mdc-camp', landing: null },
  retargeting: { label: 'Retargeting', funnel: 'retargeting', landing: null },
}

// "Tag" → the same outcome enum POST /caller/note/:phone enforces (see
// OUTCOMES in routes/admin.js). "Junk" has no outcome of its own; it's the
// same decline as "Not Booked" with the JUNK tag applied explicitly instead
// of left to computeLeadTagV2's automatic rule.
const TAG_TO_OUTCOME = {
  'appointment fixed': 'completed',
  'call back': 'follow_up',
  'not booked': 'not_interested',
  'not picked': 'not_picked',
  'incomplete': 'incomplete',
  'junk': 'not_interested',
}
const TAG_FORCES_JUNK = new Set(['junk'])

// "Status" → the entry (₹50/₹199) payment, in the same payment_status
// vocabulary every other path in this app writes (see routes/payment.js and
// the Offline Paid toggle in POST /caller/note/:phone): 'success' for a real
// capture, 'manual' for a setter-confirmed offline payment, 'failed' for a
// refused one, null while nothing has happened yet.
const STATUS_TO_PAYMENT = {
  payment_success: { paid: true, paymentStatus: 'success' },
  offline_paid: { paid: true, paymentStatus: 'manual' },
  payment_failed: { paid: false, paymentStatus: 'failed' },
  order_created: { paid: false, paymentStatus: null },
  offline_booked: { paid: false, paymentStatus: null },
}

// "HC Status" → hc_status/hc_data.status. The DB only really distinguishes
// "not done yet" (hc_status NULL/'') from "done" (hc_status='done'), with
// hc_data->>'status' saying how a done consult ended ('paid', 'follow up',
// anything else reads as not-converted) — see LEAD_CONVERTED in
// routes/admin.js for the exact rule this mirrors.
const HC_STATUS_MAP = {
  'no coach yet': { done: false, status: null },
  'coach assigned': { done: false, status: null },
  'coach follow-up': { done: true, status: 'follow up' },
  converted: { done: true, status: 'paid' },
  'not converted': { done: true, status: 'not converted' },
}

// An approved sale (same rule as SALE_LOCKED_SQL in routes/admin.js), as the row already in the table.
const LOCKED = `(leads.hc_status = 'done' AND lower(COALESCE(leads.hc_data->>'status','')) IN ('paid','refunded') AND COALESCE(leads.hc_data->>'conv_pending','') <> 'true')`

const norm = (v) => String(v ?? '').trim()
const normKey = (v) => norm(v).toLowerCase()

export function normalizePhone(raw) {
  let p = String(raw ?? '').replace(/\D/g, '')
  if (p.length === 12 && p.startsWith('91')) p = p.slice(2)
  if (p.length === 11 && p.startsWith('0')) p = p.slice(1)
  if (p.length < 10) return null
  p = p.slice(-10)
  return /^[6-9]\d{9}$/.test(p) ? p : null
}

// ExcelJS hands back a real Date for a date-formatted cell, or a string/number
// otherwise (CSV, or a cell someone typed free text into).
function parseDate(v) {
  if (v == null || v === '') return null
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v
  if (typeof v === 'object' && v.result != null) return parseDate(v.result) // formula cell
  const d = new Date(v)
  return Number.isNaN(d.getTime()) ? null : d
}

// The appointment cell, read as IST wall-clock. ExcelJS hands a date cell back
// as a Date whose UTC fields ARE what the person typed, so passing it on as-is
// stored 10:00 AM as 10:00 UTC = 3:30 PM IST. Text cells are parsed and their
// typed fields kept the same way. `dateOnly` = the cell had a date but no time:
// it's saved at 00:00 IST, which the app shows as "Time not recorded".
function parseApptIST(v) {
  const none = { at: null, dateOnly: false }
  if (v == null || v === '') return none
  if (typeof v === 'object' && !(v instanceof Date) && v.result != null) return parseApptIST(v.result) // formula cell
  const p2 = (n) => String(n).padStart(2, '0')
  const build = (y, mo, d, h, mi) => ({
    at: new Date(`${y}-${p2(mo)}-${p2(d)}T${p2(h)}:${p2(mi)}:00+05:30`),
    dateOnly: h === 0 && mi === 0,
  })
  if (v instanceof Date) {
    if (Number.isNaN(v.getTime())) return none
    return build(v.getUTCFullYear(), v.getUTCMonth() + 1, v.getUTCDate(), v.getUTCHours(), v.getUTCMinutes())
  }
  const d = new Date(cellText(v)) // parsed in local time → its local fields are what was typed
  if (Number.isNaN(d.getTime())) return none
  return build(d.getFullYear(), d.getMonth() + 1, d.getDate(), d.getHours(), d.getMinutes())
}

function cellText(v) {
  if (v == null) return ''
  if (typeof v === 'object' && v.text != null) return String(v.text) // rich text
  if (typeof v === 'object' && v.result != null) return String(v.result) // formula
  return String(v)
}

/** Reads the first worksheet of an .xlsx buffer into an array of header→cellValue row objects. */
export async function parseLeadSheet(buffer) {
  const wb = new ExcelJS.Workbook()
  await wb.xlsx.load(buffer)
  const sheet = wb.worksheets[0]
  if (!sheet) throw new Error('The workbook has no sheet to read.')

  const headerRow = sheet.getRow(1)
  const colOf = {} // field key -> column number
  headerRow.eachCell((cell, colNumber) => {
    const key = normKey(cellText(cell.value))
    for (const [field, aliases] of Object.entries(HEADER_ALIASES)) {
      if (aliases.includes(key)) colOf[field] = colNumber
    }
  })
  if (!colOf.name || !colOf.whatsapp) {
    throw new Error('Expected columns "Name" and "WhatsApp" were not found on the first sheet row.')
  }

  const rows = []
  sheet.eachRow((row, rowNumber) => {
    if (rowNumber === 1) return
    const get = (field) => (colOf[field] ? row.getCell(colOf[field]).value : null)
    const name = norm(cellText(get('name')))
    const whatsapp = cellText(get('whatsapp'))
    if (!name && !whatsapp) return // a fully blank row (trailing rows Excel sometimes keeps)
    const appt = parseApptIST(get('apptAt'))
    rows.push({
      rowNumber,
      date: parseDate(get('date')),
      name,
      whatsapp,
      payPhone: cellText(get('payPhone')),
      status: normKey(cellText(get('status'))),
      batch: norm(cellText(get('batch'))),
      assignedSetter: norm(cellText(get('assignedSetter'))),
      paymentMode: norm(cellText(get('paymentMode'))),
      firstCall: parseDate(get('firstCall')),
      tag: normKey(cellText(get('tag'))),
      subTag: norm(cellText(get('subTag'))),
      sugarLevel: norm(cellText(get('sugarLevel'))),
      age: norm(cellText(get('age'))),
      gender: norm(cellText(get('gender'))),
      professional: norm(cellText(get('professional'))),
      location: norm(cellText(get('location'))),
      apptAt: appt.at,
      apptDateOnly: appt.dateOnly, // → a warning on the upload result
      assignedHc: norm(cellText(get('assignedHc'))),
      hcStatus: normKey(cellText(get('hcStatus'))),
      setterRemarks: norm(cellText(get('setterRemarks'))),
      hcRemarks: norm(cellText(get('hcRemarks'))),
      paymentAmount: norm(cellText(get('paymentAmount'))),
      paymentPlatform: norm(cellText(get('paymentPlatform'))),
      convertedDate: parseDate(get('convertedDate')),
      recording: norm(cellText(get('recording'))),
    })
  })
  return rows
}

/**
 * Imports already-parsed rows (see parseLeadSheet) into leads + call_notes.
 * `client` is a pg Pool/PoolClient; `actingUserId`/`actingUserName` attribute
 * the import in `source_detail`. Returns { imported, failed, errors, warnings }.
 *
 * Every row is its own transaction — one bad row rolls back only itself, not
 * the whole file, which is why "N of M rows failed" is a meaningful result
 * rather than all-or-nothing.
 */
// `existing` — what to do with a number that is ALREADY in the CRM (the user's call,
// 2026-11-30: the upload asks first):
//   'update'     (default, older clients) — the row updates the lead, as before
//   'reregister' — the row's data is NOT applied; `reRegister(client, phone)` files it
//                  as a re-registration (lib/repeat-leads.js fileUploadRepeat) and its
//                  result is returned in `repeats`
//   'skip'       — the row is left out (counted in `skipped`)
export async function importLeadRows(pool, rows, { actingUserName, funnel = 'incoming', existing: existingMode = 'update', reRegister = null } = {}) {
  // A custom funnel (Settings → Funnel Forms → Add funnel) stores its own value, no site.
  const fn = UPLOAD_FUNNELS[funnel] || customUploadFunnel(funnel) || UPLOAD_FUNNELS.incoming
  const leadSource = fn.funnel === 'incoming' ? 'incoming' : 'upload'
  // Setter/HC names in the sheet are free text typed by whoever filled it in,
  // so they're resolved once, up front, case/space-insensitively, rather than
  // once per row.
  const { rows: staff } = await pool.query(
    // Switched-OFF users (All Users toggle) never receive imported leads.
    `SELECT id, name, role FROM users WHERE role IN ('telecaller','health_coach') AND enabled IS NOT FALSE`
  )
  const byName = (role) => {
    const m = new Map()
    for (const u of staff) if (u.role === role) m.set(normKey(u.name), u.id)
    return m
  }
  const setterByName = byName('telecaller')
  const hcByName = byName('health_coach')

  // Imported, but worth fixing: an appointment with a date and no time.
  const warnings = []
  let imported = 0
  let existing = 0 // phones already in the system — updated, their funnel kept
  let futureDates = 0 // rows whose date was in the future → registered today instead
  let skipped = 0 // already in the CRM, left out ('skip')
  const repeats = [] // already in the CRM, filed as re-registered ('reregister')
  const errors = []
  const seen = new Set() // a number twice in one file is one person — only its first row counts

  for (const r of rows) {
    const phone = normalizePhone(r.whatsapp)
    if (!phone) { errors.push(`Row ${r.rowNumber}: "${r.whatsapp || ''}" isn't a valid 10-digit WhatsApp number.`); continue }
    if (!r.name) { errors.push(`Row ${r.rowNumber}: Name is required.`); continue }

    const client = await pool.connect()
    try {
      await client.query('BEGIN')

      // Already in the CRM (and not just added by an earlier row of this same file)?
      if (existingMode !== 'update' && !seen.has(phone)) {
        const { rowCount: inCrm } = await client.query(`SELECT 1 FROM leads WHERE phone = $1`, [phone])
        if (inCrm && existingMode === 'skip') {
          await client.query('ROLLBACK')
          skipped += 1
          continue
        }
        if (inCrm && existingMode === 'reregister' && reRegister) {
          const out = await reRegister(client, phone, fn)
          await client.query('COMMIT')
          seen.add(phone)
          if (out) repeats.push({ phone, name: out.snapshot?.name || r.name, ...out.decision, snapshot: out.snapshot })
          continue
        }
      }
      if (seen.has(phone) && existingMode === 'reregister') {
        // the same number again lower in the file — already filed once
        await client.query('ROLLBACK')
        continue
      }
      seen.add(phone)

      const assignedUserId = r.assignedSetter ? (setterByName.get(normKey(r.assignedSetter)) || null) : null
      const hcUserId = r.assignedHc ? (hcByName.get(normKey(r.assignedHc)) || null) : null
      const pay = STATUS_TO_PAYMENT[r.status] || { paid: false, paymentStatus: null }
      const hc = r.hcStatus ? HC_STATUS_MAP[r.hcStatus] : null
      // An upload never marks a lead converted by itself (2026-11-23): a "converted"
      // row is filed as a Paid consult WAITING for a manager's approval, like a coach's.
      const wantsPaid = Boolean(r.convertedDate) || r.hcStatus === 'converted'
      // A registration can't be in the future. A DATE column filled downwards in
      // Excel gives each row the next day (2026-11-23: 163 leads dated up to May
      // 2027), so a future date becomes the upload time (the user's call).
      let registeredAt = r.date || r.firstCall || new Date()
      if (registeredAt instanceof Date && registeredAt.getTime() > Date.now()) { registeredAt = new Date(); futureDates += 1 }
      const payPhone = normalizePhone(r.payPhone) || null

      // hc_data: the flexible bucket every other hc-side field without its
      // own column already lives in (see routes/admin.js's own hc_data
      // writes) — payment amount/platform and the HC's free-text remarks
      // have no dedicated columns on `leads`.
      // Saved under the SAME keys the coach form uses (2026-11-23) — before, the amount
      // went to paymentAmount / convertedDate, which no count or report reads.
      const hcData = {}
      if (hc?.status) hcData.status = hc.status
      if (wantsPaid) { hcData.status = 'paid'; hcData.conv_pending = 'true' }
      const amt = String(r.paymentAmount ?? '').replace(/,/g, '').match(/\d+(?:\.\d+)?/)
      if (amt) hcData.paid_amount = amt[0]
      if (r.paymentPlatform) hcData.pay_platform = String(r.paymentPlatform).trim().slice(0, 60)
      if (r.hcRemarks) hcData.hc_remarks = String(r.hcRemarks).slice(0, 2000)
      if (r.convertedDate) hcData.payment_date = r.convertedDate.toISOString()
      if (Object.keys(hcData).length) { hcData.saved_at = new Date().toISOString(); hcData.via = 'upload' }

      // 1) The lead itself — same INSERT ... ON CONFLICT shape as
      //    POST /caller/lead, filed under the funnel the uploader picked.
      //    A phone already in the system keeps the funnel it came in through
      //    (additive-only) — unless it was itself an earlier upload, which
      //    follows the newly picked funnel.
      const { rows: [up] } = await client.query(
        `INSERT INTO leads (
            phone, name, funnel, source, source_detail, registered_at,
            batch_code, assigned_user_id, assigned_at, payment_phone,
            paid, payment_status, hc_user_id, hc_assigned_at,
            hc_status, hc_data, converted, appt_at, landing_page_url
          ) VALUES (
            $1, NULLIF($2,''), $14, $15, 'sheet-import', $3,
            NULLIF($4,''), $5, CASE WHEN $5::int IS NULL THEN NULL ELSE now() END, $6,
            $7, $8, $9, CASE WHEN $9::int IS NULL THEN NULL ELSE now() END,
            $10, $11::jsonb, $12, $13, $16
          )
          ON CONFLICT (phone) DO UPDATE SET
            name             = COALESCE(NULLIF(EXCLUDED.name,''), leads.name),
            batch_code       = COALESCE(EXCLUDED.batch_code, leads.batch_code),
            assigned_user_id = COALESCE(EXCLUDED.assigned_user_id, leads.assigned_user_id),
            assigned_at      = CASE WHEN EXCLUDED.assigned_user_id IS NOT NULL THEN now() ELSE leads.assigned_at END,
            payment_phone    = COALESCE(EXCLUDED.payment_phone, leads.payment_phone),
            paid             = leads.paid OR EXCLUDED.paid,
            payment_status   = CASE WHEN leads.payment_status = 'success' THEN leads.payment_status ELSE COALESCE(EXCLUDED.payment_status, leads.payment_status) END,
            -- an APPROVED sale is locked (2026-11-23): an upload can't change its coach,
            -- consult or payment, and never marks anything converted
            hc_user_id       = CASE WHEN ${LOCKED} THEN leads.hc_user_id ELSE COALESCE(EXCLUDED.hc_user_id, leads.hc_user_id) END,
            hc_assigned_at   = CASE WHEN ${LOCKED} THEN leads.hc_assigned_at
                                    WHEN EXCLUDED.hc_user_id IS NOT NULL THEN now() ELSE leads.hc_assigned_at END,
            hc_status        = CASE WHEN ${LOCKED} THEN leads.hc_status ELSE COALESCE(EXCLUDED.hc_status, leads.hc_status) END,
            hc_data          = CASE WHEN ${LOCKED} THEN leads.hc_data ELSE COALESCE(leads.hc_data, '{}'::jsonb) || EXCLUDED.hc_data END,
            converted        = leads.converted,
            appt_at          = COALESCE(EXCLUDED.appt_at, leads.appt_at),
            funnel           = CASE WHEN leads.source_detail = 'sheet-import' THEN EXCLUDED.funnel ELSE leads.funnel END,
            source           = CASE WHEN leads.source_detail = 'sheet-import' THEN EXCLUDED.source ELSE leads.source END,
            landing_page_url = CASE WHEN leads.source_detail = 'sheet-import' THEN EXCLUDED.landing_page_url ELSE leads.landing_page_url END,
            updated_at       = now()
          RETURNING (xmax = 0) AS inserted, (source_detail = 'sheet-import') AS uploaded`,
        [
          phone, r.name, registeredAt,
          r.batch, assignedUserId, payPhone,
          pay.paid, pay.paymentStatus, hcUserId,
          // Only ever moves a lead TO 'done' on import — never back to "not yet
          // consulted", which a blank/ambiguous HC Status cell shouldn't be able
          // to force onto a lead a real consult had already closed out.
          (hc?.done || wantsPaid) ? 'done' : null, JSON.stringify(hcData), false /* never converted by an upload */, r.apptAt,
          fn.funnel, leadSource, fn.landing,
        ]
      )
      const wasExisting = !up.inserted && !up.uploaded

      // 2) One call_notes entry, if the row actually describes a call
      //    (a bare "lead only" row with no Tag just registers the lead).
      if (r.tag && TAG_TO_OUTCOME[r.tag]) {
        const outcome = TAG_TO_OUTCOME[r.tag]
        const leadTag = TAG_FORCES_JUNK.has(r.tag) ? 'JUNK' : (outcome === 'not_interested' ? 'JUNK' : null)
        const createdAt = r.firstCall || r.date || new Date()
        let remarks = r.setterRemarks || null
        if (r.recording) remarks = remarks ? `${remarks}\n\nRecording: ${r.recording}` : `Recording: ${r.recording}`

        const { rows: [note] } = await client.query(
          `INSERT INTO call_notes (
              lead_phone, caller_id, batch_code, remarks, outcome, follow_up_at,
              lead_tag, outcome_subtag, sugar_level, age, gender, professional, location,
              appt_dt, pay_status, created_at
            ) VALUES ($1,$2,$3,$4,$5,NULL,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
            RETURNING id`,
          [
            phone, assignedUserId, r.batch || null, remarks, outcome,
            leadTag, r.subTag || null, r.sugarLevel || null, r.age || null, r.gender || null,
            r.professional || null, r.location || null, r.apptAt || null, r.paymentMode ? normKey(r.paymentMode) : null,
            createdAt,
          ]
        )

        const completedAt = ['completed', 'not_interested', 'incomplete'].includes(outcome) ? createdAt : null
        // Same rule as the live note-save endpoint: a booked 1:1 clears
        // whatever tag the lead carried before; every other outcome only
        // sets a tag if this row actually supplied one (JUNK, from "Not
        // Booked"/"Junk") and otherwise leaves the existing tag alone.
        const tagSet = outcome === 'completed' ? '$3' : 'COALESCE($3, lead_tag)'
        await client.query(
          `UPDATE leads SET
              last_note_outcome        = $2,
              last_note_at             = $6,
              lead_tag                 = ${tagSet},
              last_note_outcome_subtag = $4,
              completed_at             = $5,
              updated_at               = now()
            WHERE phone = $1`,
          [phone, outcome, leadTag, r.subTag || null, completedAt, createdAt]
        )
        void note // id not currently surfaced; kept for a future per-row result link
      }

      await client.query('COMMIT')
      imported += 1
      if (wasExisting) existing += 1
      if (r.apptDateOnly) {
        warnings.push(`Row ${r.rowNumber} (${r.name || r.whatsapp}): the appointment has a date but no time — it shows as "Time not recorded". Add the time in "Appt date & time" and upload again.`)
      }
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {})
      errors.push(`Row ${r.rowNumber} (${r.whatsapp || r.name}): ${e.message || e}`)
    } finally {
      client.release()
    }
  }

  return { imported, existing, futureDates, skipped, reregistered: repeats.length, repeats,
    failed: errors.length, errors, warnings, importedBy: actingUserName || 'Admin', funnel: fn.label, funnelValue: fn.funnel, landing: fn.landing }
}
