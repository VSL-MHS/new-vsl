// Database migrations for every VSL backend (Ad Farmer rebuild phase 1; DB phase A, 2026-11-26).
//
// Every schema change is a numbered .sql file in admin-backend/migrations/, run once, in
// order, and recorded in schema_migrations. 0000_baseline.sql is the whole schema as
// production had it on 2026-11-26 (taken from a copy, see scripts/schema-baseline.mjs);
// everything after it is a change.
//
// It NEVER runs on its own — not at server start — because a developer's backend on this
// Mac points at the LIVE database through the 5432 tunnel. Run it on purpose:
//   node scripts/migrate.mjs                       list applied / pending (read-only)
//   node scripts/migrate.mjs --apply               apply the pending ones, each in its own transaction
//   node scripts/migrate.mjs --baseline            mark 0000_baseline.sql as applied WITHOUT running it
//                                                  (for a database that already has that schema: production)
//   node scripts/migrate.mjs --deploy              what a deploy runs: --baseline if the database has the
//                                                  schema but no record of 0000 yet, then --apply
// Target: MIGRATE_DATABASE_URL if set, else DATABASE_URL.
// Production guard: --apply / --baseline against the production database (the 5432 tunnel,
// the prod DB host, or a database named vsl_funnel) also needs --production.
import 'dotenv/config'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import pg from 'pg'

const args = new Set(process.argv.slice(2))
const APPLY = args.has('--apply')
const BASELINE = args.has('--baseline')
const PROD_OK = args.has('--production')
const DEPLOY = args.has('--deploy')
const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'migrations')
const BASE = '0000_baseline.sql'
const url = process.env.MIGRATE_DATABASE_URL || process.env.DATABASE_URL
if (!url) { console.error('MIGRATE_DATABASE_URL / DATABASE_URL is not set'); process.exit(1) }

const target = (() => { try { const u = new URL(url); return { host: u.hostname, port: u.port || '5432', db: u.pathname.slice(1) } } catch { return { host: '?', port: '?', db: '?' } } })()
const isProd = (target.host === '127.0.0.1' && target.port === '5432') || target.host === '172.31.9.159' || target.db === 'vsl_funnel'
if ((APPLY || BASELINE || DEPLOY) && isProd && !PROD_OK) {
  console.error(`Refusing to change ${target.host}:${target.port}/${target.db} — this looks like PRODUCTION. Add --production if that is really meant.`)
  process.exit(2)
}

const files = fs.readdirSync(DIR).filter((f) => /^\d{4}_[a-z0-9_]+\.sql$/.test(f)).sort()
const c = new pg.Client({ connectionString: url })
await c.connect()
console.log(`database: ${target.host}:${target.port}/${target.db}${isProd ? ' (PRODUCTION)' : ''} · ${DEPLOY ? 'DEPLOY' : APPLY ? 'APPLY' : BASELINE ? 'BASELINE' : 'dry run'}`)

const hasTable = (await c.query(`SELECT to_regclass('public.schema_migrations') IS NOT NULL AS ok`)).rows[0].ok
const done = new Set(hasTable ? (await c.query('SELECT name FROM schema_migrations')).rows.map((r) => r.name) : [])
const ensureLog = () => c.query(`CREATE TABLE IF NOT EXISTS public.schema_migrations (name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now(), how TEXT NOT NULL DEFAULT 'applied')`)

// --deploy on a database that was built before migrations (production, staging): its
// schema IS the baseline, so record 0000 instead of running it. An empty database
// (no leads/users) gets 0000 run like any other migration.
if (DEPLOY && !done.has(BASE)) {
  const has = (await c.query(`SELECT to_regclass('public.leads') IS NOT NULL AND to_regclass('public.users') IS NOT NULL AS ok`)).rows[0].ok
  if (has) {
    // Only when every baseline table is really there — a database that is behind
    // (an old staging copy) must not be marked as having it. Stop the deploy instead.
    const want = [...fs.readFileSync(path.join(DIR, BASE), 'utf8').matchAll(/^CREATE TABLE public\.(\w+)/gm)].map((m) => m[1])
    const have = new Set((await c.query(`SELECT tablename FROM pg_tables WHERE schemaname = 'public'`)).rows.map((r) => r.tablename))
    const missing = want.filter((t) => !have.has(t))
    if (missing.length) {
      console.error(`  this database lacks ${missing.length} of the baseline's ${want.length} tables (${missing.slice(0, 12).join(', ')}${missing.length > 12 ? ', …' : ''}) — not recording ${BASE}. Bring it level with production first (npm run db:check shows what differs).`)
      await c.end(); process.exit(1)
    }
    await ensureLog()
    await c.query(`INSERT INTO public.schema_migrations (name, how) VALUES ($1, 'baseline') ON CONFLICT (name) DO NOTHING`, [BASE])
    done.add(BASE)
    console.log(`  recorded ${BASE} as applied (baseline — the database already has this schema)`)
  }
}
const pending = files.filter((f) => !done.has(f))
console.log(`${files.length} migration file(s), ${done.size} applied, ${pending.length} pending`)
for (const f of files) console.log(`  ${done.has(f) ? 'applied ' : 'pending '} ${f}`)
if (!APPLY && !BASELINE && !DEPLOY) { await c.end(); process.exit(0) }

if (BASELINE) {
  // Only on a database that already has the baseline's tables; on an empty one, --apply runs it.
  const has = (await c.query(`SELECT to_regclass('public.leads') IS NOT NULL AND to_regclass('public.users') IS NOT NULL AS ok`)).rows[0].ok
  if (!has) { console.error('This database does not have the baseline schema (no leads/users table) — use --apply instead.'); await c.end(); process.exit(1) }
  if (done.has(BASE)) { console.log(`  ${BASE} is already recorded.`); await c.end(); process.exit(0) }
  await ensureLog()
  await c.query(`INSERT INTO public.schema_migrations (name, how) VALUES ($1, 'baseline')`, [BASE])
  console.log(`  recorded ${BASE} as applied (baseline — not run)`)
  await c.end(); process.exit(0)
}

for (const f of pending) {
  const sql = fs.readFileSync(path.join(DIR, f), 'utf8')
  try {
    await c.query('BEGIN')
    await c.query(sql)
    await ensureLog()
    await c.query('INSERT INTO public.schema_migrations (name) VALUES ($1)', [f])
    await c.query('COMMIT')
    console.log(`  applied  ${f}`)
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {})
    console.error(`  FAILED   ${f}: ${e.message} — rolled back, nothing from it was kept`)
    await c.end(); process.exit(1)
  }
}
await c.end()
