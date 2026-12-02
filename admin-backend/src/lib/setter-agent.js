// Setter Lead Logic Agent (the user's call, 2026-11-16): Leads Logic's ONE
// rotation (lib/lead-rotation.js, run by roundRobinAssign) as an agent on the
// admin Agent page — one ON/OFF switch, plus a record of every lead the rotation
// shared, to whom, and why.
//
// - The switch gates the AUTOMATIC share only (the 5-minute scheduler in
//   index.js, itself gated to one server by ENABLE_AUTO_ASSIGN). OFF — and no
//   saved row at all reads as OFF — means no automatic sharing; an admin
//   pressing Done in Leads Logic still shares the waiting leads at once.
// - Who takes part and which payment states each setter takes stay on the Leads
//   Logic page; the agent page only shows them.
// - The record (agent_setter_log) is written inside roundRobinAssign's own
//   transaction, so a share and its record land together or not at all.
//   The table is created by the first share that needs it — never by a page
//   read — so a local copy that only views the page creates nothing in the DB.
import { query } from '../db.js'
import { RUNTIME_DDL } from './schema-guard.js'

const KEY = 'setter_agent'

export async function getSetterAgent() {
  const { rows } = await query(`SELECT value FROM settings WHERE key = $1 AND funnel = 'paid'`, [KEY])
  let v = null
  try { v = JSON.parse(rows[0]?.value || 'null') } catch { v = null }
  return { on: v?.on === true, changedAt: v?.changedAt || null, changedBy: v?.changedBy || null }
}

export async function setSetterAgent(on, changedBy = null) {
  const value = { on: on === true, changedAt: new Date().toISOString(), changedBy }
  await query(
    `INSERT INTO settings (key, funnel, value) VALUES ($1, 'paid', $2)
     ON CONFLICT (key, funnel) DO UPDATE SET value = EXCLUDED.value`,
    [KEY, JSON.stringify(value)],
  )
  return value
}

let logReady = false
async function logTableExists(db) {
  if (logReady) return true
  const { rows } = await db.query(`SELECT to_regclass('agent_setter_log') IS NOT NULL AS ok`)
  if (rows[0]?.ok) logReady = true
  return logReady
}

// Called by roundRobinAssign inside its transaction (after its advisory lock, so
// two runs never race the CREATE). `rows` = [{ phone, callerId, state, why, passed }].
export async function logSetterShares(client, rows, source) {
  if (!rows.length) return
  if (!(await logTableExists(client))) {
    // Migration 0002 makes this table. Without RUNTIME_DDL=on a database that lacks it
    // skips the log (never the share itself — this runs inside roundRobinAssign's transaction).
    if (!RUNTIME_DDL) {
      console.error('[setter-agent] agent_setter_log missing — run migration 0002 (npm run db:migrate). Share not logged.')
      return
    }
    // Checked first (not a bare CREATE … IF NOT EXISTS every run): once the
    // table exists this is a plain catalog read, never a DDL lock.
    await client.query(`CREATE TABLE IF NOT EXISTS agent_setter_log (
      id          BIGSERIAL PRIMARY KEY,
      lead_phone  TEXT NOT NULL,
      caller_id   INT NOT NULL,
      pay_state   TEXT,
      why         TEXT,                        -- 'turn' | 'owed' | 'next' (re-registered: 'repeat_' + one)
      passed      INT[] NOT NULL DEFAULT '{}', -- whose turn it was, but who don't take this state
      source      TEXT NOT NULL DEFAULT 'agent', -- 'agent' (every 5 min) | 'done' (Leads Logic Done)
      created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
    )`)
    await client.query(`CREATE INDEX IF NOT EXISTS agent_setter_log_at ON agent_setter_log (created_at DESC)`)
    // logReady stays false until a later run sees the committed table, so a
    // rolled-back first run can't leave this process thinking it exists.
  }
  const vals = []
  const params = []
  for (const r of rows) {
    params.push(r.phone, r.callerId, r.state || null, r.why || null, r.passed || [], source)
    const b = params.length - 6
    vals.push(`($${b + 1}, $${b + 2}, $${b + 3}, $${b + 4}, $${b + 5}::int[], $${b + 6})`)
  }
  await client.query(
    `INSERT INTO agent_setter_log (lead_phone, caller_id, pay_state, why, passed, source) VALUES ${vals.join(',')}`,
    params,
  )
}

// The agent page's list: the last `days` days, newest first (at most 2,000 rows).
// One PAGE of the shares (the user's call, 2026-12-02: server-side pagination).
// Filters run in SQL: setter, source (agent / done) and a search over the lead's
// name, phone, the setter's name and the reason. The reason text is written on
// the page from `why`, so a few of its words map back to the codes. `tally` is
// per setter over the whole period, unfiltered — the chips above the table.
const REASON_WORDS = [
  [/owe/i, `g.why = 'owed'`],
  [/re-?reg|repeat|left/i, `g.why LIKE 'repeat%'`],
  [/next/i, `(g.why = 'next' OR g.why LIKE 'repeat%')`],
]
export async function setterAgentLogPage({ days, offset = 0, limit = 50, q = '', setter = '', source = '' }) {
  if (!(await logTableExists({ query }))) return { rows: [], total: 0, all: 0, tally: [] }
  const base = ['g.created_at >= now() - make_interval(days => $1)']
  const params = [days]
  const where = [...base]
  if (/^\d+$/.test(String(setter))) { params.push(Number(setter)); where.push(`g.caller_id = $${params.length}`) }
  if (source === 'agent' || source === 'done') { params.push(source); where.push(`g.source = $${params.length}`) }
  const needle = String(q || '').trim().slice(0, 80)
  if (needle) {
    params.push(`%${needle.replace(/[\\%_]/g, (c) => `\\${c}`)}%`)
    const p = `$${params.length}`
    const ors = [`l.name ILIKE ${p}`, `g.lead_phone ILIKE ${p}`, `u.name ILIKE ${p}`,
      ...REASON_WORDS.filter(([re]) => re.test(needle)).map(([, sql]) => sql)]
    where.push(`(${ors.join(' OR ')})`)
  }
  const from = `FROM agent_setter_log g
       LEFT JOIN leads l ON l.phone = g.lead_phone
       LEFT JOIN users u ON u.id = g.caller_id
      WHERE ${where.join(' AND ')}`
  const lim = Math.min(200, Math.max(1, Number(limit) || 50))
  const off = Math.max(0, Number(offset) || 0)
  const [page, count, tally] = await Promise.all([
    query(
      `SELECT g.id, g.lead_phone AS phone, g.caller_id, g.pay_state, g.why, g.passed, g.source, g.created_at,
              l.name AS lead_name, l.assigned_user_id AS owner_now,
              CASE WHEN g.why LIKE 'repeat%' THEN (SELECT r.prev_setter_id FROM lead_repeats r
                WHERE r.phone = g.lead_phone AND NOT r.dry_run AND r.action IN ('cleared', 'unassigned')
                  AND r.assigned_to = g.caller_id
                ORDER BY r.id DESC LIMIT 1) END AS left_id
         ${from}
        ORDER BY g.created_at DESC, g.id DESC
        LIMIT ${lim} OFFSET ${off}`, params),
    query(`SELECT count(*)::int AS n ${from}`, params),
    query(`SELECT g.caller_id, count(*)::int AS n FROM agent_setter_log g WHERE ${base.join(' AND ')} GROUP BY g.caller_id`, [days]),
  ])
  return {
    rows: page.rows,
    total: count.rows[0]?.n || 0,
    all: tally.rows.reduce((s, r) => s + r.n, 0),
    tally: tally.rows.map((r) => ({ caller_id: r.caller_id, n: r.n })).sort((a, b) => b.n - a.n),
  }
}

export async function setterAgentLog(days) {
  if (!(await logTableExists({ query }))) return { rows: [], capped: false }
  const LIMIT = 2000
  const { rows } = await query(
    `SELECT g.id, g.lead_phone AS phone, g.caller_id, g.pay_state, g.why, g.passed, g.source, g.created_at,
            l.name AS lead_name, l.assigned_user_id AS owner_now,
            -- a re-registered lead (why 'repeat_…'): the setter it left, from its repeat row
            CASE WHEN g.why LIKE 'repeat%' THEN (SELECT r.prev_setter_id FROM lead_repeats r
              WHERE r.phone = g.lead_phone AND NOT r.dry_run AND r.action IN ('cleared', 'unassigned')
                AND r.assigned_to = g.caller_id
              ORDER BY r.id DESC LIMIT 1) END AS left_id
       FROM agent_setter_log g
       LEFT JOIN leads l ON l.phone = g.lead_phone
      WHERE g.created_at >= now() - make_interval(days => $1)
      ORDER BY g.created_at DESC, g.id DESC
      LIMIT ${LIMIT + 1}`,
    [days],
  )
  return { rows: rows.slice(0, LIMIT), capped: rows.length > LIMIT }
}
