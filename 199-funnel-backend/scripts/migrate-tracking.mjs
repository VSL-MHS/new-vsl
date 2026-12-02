// Additive, non-destructive migration for Meta CAPI tracking on the ₹199 funnel.
// Adds the browser identifiers + dedup id + engagement column to `leads`.
// Every statement is idempotent (IF NOT EXISTS) and safe to re-run.
// Run:  node scripts/migrate-tracking.mjs
import { query } from '../src/db.js' // config.js loads dotenv transitively

const statements = [
  `ALTER TABLE leads ADD COLUMN IF NOT EXISTS fbp                  TEXT`,
  `ALTER TABLE leads ADD COLUMN IF NOT EXISTS fbc                  TEXT`,
  `ALTER TABLE leads ADD COLUMN IF NOT EXISTS application_event_id TEXT`,
  `ALTER TABLE leads ADD COLUMN IF NOT EXISTS time_on_page_seconds INTEGER`,
]

for (const sql of statements) {
  await query(sql)
  console.log('✓', sql.trim().slice(0, 70))
}

const { rows } = await query(
  `SELECT column_name FROM information_schema.columns
    WHERE table_name='leads' AND column_name IN
      ('fbp','fbc','application_event_id','time_on_page_seconds')
    ORDER BY column_name`,
)
console.log('\ntracking columns present:', rows.map((r) => r.column_name).join(', '))
console.log('migration complete')
process.exit(0)
