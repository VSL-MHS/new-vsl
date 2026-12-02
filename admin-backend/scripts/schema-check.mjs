// Schema drift check (DB phase A, 2026-11-26): does a database match what the migrations say?
//
//   CHECK_DATABASE_URL=postgres://…/target  SCRATCH_ADMIN_URL=postgres://localhost:5433/postgres \
//     node scripts/schema-check.mjs
//
// 1. Builds a throw-away database on SCRATCH_ADMIN_URL's server from every migration, in order.
// 2. Dumps its schema and the target's (read-only), normalises both, and prints what differs.
// 3. Drops the throw-away database. Never changes the target.
// Exit code 0 = no drift, 1 = drift (listed), 2 = could not run.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import pg from 'pg'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const target = process.env.CHECK_DATABASE_URL
const admin = process.env.SCRATCH_ADMIN_URL
if (!target || !admin) { console.error('Set CHECK_DATABASE_URL (the database to check) and SCRATCH_ADMIN_URL (a server where a temp database may be created)'); process.exit(2) }

const dump = (url) => execFileSync('pg_dump', ['--schema-only', '--no-owner', '--no-privileges', '--no-comments', url], {
  encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, env: { ...process.env, PGOPTIONS: '-c default_transaction_read_only=on' },
})
// One statement per entry, comments / session settings / migrations log dropped, sorted —
// so only real differences remain, not dump order.
const norm = (sql) => {
  const out = []; let cur = []
  for (const line of sql.split('\n')) {
    if (/^\\(restrict|unrestrict)\b/.test(line) || /^--/.test(line) || !line.trim()) continue
    cur.push(line.trim())
    if (/;$/.test(line.trim())) { out.push(cur.join(' ')); cur = [] }
  }
  return out.filter((s) => !/^SET\s/i.test(s) && !/^SELECT pg_catalog\.set_config/i.test(s) && !/schema_migrations/.test(s) && !/^CREATE SCHEMA/i.test(s)).sort()
}

const scratchName = `vsl_schema_check_${Date.now()}`
const a = new pg.Client({ connectionString: admin })
await a.connect()
let code = 0
try {
  await a.query(`CREATE DATABASE ${scratchName}`)
  const scratchUrl = (() => { const u = new URL(admin); u.pathname = '/' + scratchName; return u.toString() })()
  const s = new pg.Client({ connectionString: scratchUrl })
  await s.connect()
  for (const f of fs.readdirSync(path.join(ROOT, 'migrations')).filter((x) => /^\d{4}_[a-z0-9_]+\.sql$/.test(x)).sort()) {
    await s.query(fs.readFileSync(path.join(ROOT, 'migrations', f), 'utf8'))
    await s.query(`SET search_path = public`)
  }
  await s.end()
  const want = new Set(norm(dump(scratchUrl)))
  const have = new Set(norm(dump(target)))
  const missing = [...want].filter((x) => !have.has(x))
  const extra = [...have].filter((x) => !want.has(x))
  if (!missing.length && !extra.length) console.log('No drift: the database matches the migrations.')
  else {
    code = 1
    console.log(`DRIFT — ${missing.length} in the migrations but not in the database, ${extra.length} in the database but not in the migrations.`)
    for (const x of missing) console.log(`  - missing: ${x.slice(0, 220)}`)
    for (const x of extra) console.log(`  + extra:   ${x.slice(0, 220)}`)
  }
} catch (e) {
  console.error(`Could not run the check: ${e.message}`); code = 2
} finally {
  await a.query(`DROP DATABASE IF EXISTS ${scratchName}`).catch(() => {})
  await a.end()
}
process.exit(code)
