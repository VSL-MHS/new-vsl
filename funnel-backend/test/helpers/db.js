// senior-qa-pro · funnel-backend · shared test-DB helpers
// Talks to the SAME isolated vsl_test cluster the app is pointed at (via the
// DATABASE_URL in vitest.config.js). Provides table reset + tiny seed builders
// so each test starts from a known, empty state. Never touches production.
import { query, pool } from '../../src/db.js'

// Tables the funnel app writes to, in an order safe to TRUNCATE together.
const TABLES = [
  'payments', 'webhook_events', 'unmatched_payments', 'submissions',
  'slots', 'slot_days', 'wa_messages', 'wa_reads', 'media',
  'testimonials', 'leads', 'users', 'settings',
]

export async function resetDb() {
  // RESTART IDENTITY so serial ids are deterministic across tests; CASCADE to
  // clear anything FK-linked that the explicit list missed.
  await query(`TRUNCATE ${TABLES.join(', ')} RESTART IDENTITY CASCADE`)
}

export async function seedLead(overrides = {}) {
  const l = {
    name: 'Test Lead', phone: '9000000001', email: null,
    paid: false, slot_date: null, slot_time: null,
    landing_page_url: 'https://offer.example.com/', funnel: '199b',
    ...overrides,
  }
  const { rows } = await query(
    `INSERT INTO leads (name, phone, email, paid, slot_date, slot_time, landing_page_url, funnel)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
    [l.name, l.phone, l.email, l.paid, l.slot_date, l.slot_time, l.landing_page_url, l.funnel],
  )
  return rows[0]
}

export async function closeDb() {
  await pool.end()
}

export { query }
