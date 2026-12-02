// TEST data for checking duplicate leads in priya's health-coach login.
// NOTE: local admin-backend points at the PRODUCTION database — this writes live.
//
//   node scripts/priya-dup-test.mjs           add 5 TEST duplicate leads
//   node scripts/priya-dup-test.mjs --remove  delete them again (and their arrivals/notes/calls)
//
// Each lead: batch_code='TEST' + source='test' (excluded from every dashboard,
// dials route to the test number), source_detail='priya_dup_test', handed to
// priya (users.id 16, health coach) as a 1:1 booked for tomorrow 11:00 IST, and
// TWO lead_arrivals — first registration 3 days ago, a re-registration now — so
// it carries the Duplicate tag on Sales → Leads.
import { query } from '../src/db.js'

const PRIYA = 16
const TAG = 'priya_dup_test'
const PHONES = Array.from({ length: 5 }, (_, i) => `87546895${70 + i}`) // 8754689570 .. 74

if (process.argv.includes('--remove')) {
  await query('DELETE FROM calls WHERE lead_phone = ANY($1)', [PHONES]).catch((e) => console.log('calls skip:', e.message))
  await query('DELETE FROM call_notes WHERE lead_phone = ANY($1)', [PHONES]).catch((e) => console.log('notes skip:', e.message))
  const a = await query('DELETE FROM lead_arrivals WHERE phone = ANY($1)', [PHONES])
  const l = await query(`DELETE FROM leads WHERE phone = ANY($1) AND source_detail = $2`, [PHONES, TAG])
  console.log(`removed ${l.rowCount} test leads, ${a.rowCount} arrivals`)
  process.exit(0)
}

const me = await query('SELECT id, name, role FROM users WHERE id = $1', [PRIYA])
if (me.rows[0]?.role !== 'health_coach') { console.error('user 16 is not a health coach — aborting', me.rows[0]); process.exit(1) }

let added = 0
for (let i = 0; i < PHONES.length; i++) {
  const phone = PHONES[i]
  const r = await query(
    `INSERT INTO leads (phone, name, funnel, source, source_detail, batch_code,
                        registered_at, updated_at,
                        hc_user_id, hc_assigned_at, appt_at)
     VALUES ($1, $2, 'paid', 'test', $3, 'TEST',
             now() - interval '3 days', now(),
             $4, now(),
             (date_trunc('day', now() AT TIME ZONE 'Asia/Kolkata') + interval '1 day 11 hours') AT TIME ZONE 'Asia/Kolkata')
     ON CONFLICT (phone) DO NOTHING`,
    [phone, `Priya Dup Test ${i + 1}`, TAG, PRIYA],
  )
  if (!r.rowCount) { console.log(`${phone} already exists — skipped`); continue }
  // first registration 3 days ago, then the re-registration today → Duplicate
  await query(
    `INSERT INTO lead_arrivals (phone, funnel, arrived_at)
     VALUES ($1, 'paid', now() - interval '3 days'), ($1, 'paid', now())`, [phone])
  added++
}
console.log(`added ${added} TEST duplicate leads for priya (id ${PRIYA}):`, PHONES.join(', '))
process.exit(0)
