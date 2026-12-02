// Schema statements belong to migrations (DB phase A, 2026-11-26).
//
// For years each feature made its own tables on first use ("CREATE TABLE IF NOT EXISTS …",
// "ALTER TABLE … ADD COLUMN IF NOT EXISTS …") from the running server. That is how a
// developer's Mac on the 5432 tunnel could change the LIVE schema, and why the four
// backends' schema.sql files drifted apart. Now every table / column / index is a numbered
// file in admin-backend/migrations, run on purpose by scripts/migrate.mjs.
//
// The old "ensure" code is still in the features (their seen/ready flags keep working),
// but its schema statements are skipped here — the db query helper asks skipSchemaDdl()
// first. RUNTIME_DDL=on runs them again (an emergency switch, not for normal use).
// If a skipped statement names a table/index/column the database does NOT have, a loud
// warning says which migration is missing, once per object.
export const RUNTIME_DDL = process.env.RUNTIME_DDL === 'on'

// Only the "make it if it isn't there" forms the features use — never real queries,
// temp tables or anything a migration tool sends (that uses its own connection).
const SCHEMA_DDL = /^\s*(create\s+(unique\s+)?(table|index)\s+(concurrently\s+)?if\s+not\s+exists|alter\s+table\s+(if\s+exists\s+)?(only\s+)?[\w."]+\s+(add\s+column\s+if\s+not\s+exists|alter\s+column\s+[\w"]+\s+drop\s+not\s+null))/i

export const isSchemaDdl = (text) => typeof text === 'string' && SCHEMA_DDL.test(text)

// What a skipped statement returns, shaped like a pg result.
export const SKIPPED_RESULT = Object.freeze({ command: 'SKIPPED', rowCount: 0, rows: [], fields: [] })

let toldOnce = false
const checked = new Set()

// The objects one statement would make: tables, indexes, and table.column pairs.
function objectsOf(text) {
  const out = []
  const sql = text.replace(/--[^\n]*/g, '')
  for (const m of sql.matchAll(/create\s+(?:unique\s+)?(table|index)\s+(?:concurrently\s+)?if\s+not\s+exists\s+([\w."]+)/gi)) {
    out.push({ kind: m[1].toLowerCase(), name: m[2].replace(/"/g, '') })
  }
  const alter = sql.match(/alter\s+table\s+(?:if\s+exists\s+)?(?:only\s+)?([\w."]+)/i)
  if (alter) {
    for (const m of sql.matchAll(/add\s+column\s+if\s+not\s+exists\s+([\w"]+)/gi)) {
      out.push({ kind: 'column', table: alter[1].replace(/"/g, ''), name: m[1].replace(/"/g, '') })
    }
  }
  return out
}

// Read-only look-up; never throws (a warning helper must not break a request).
async function warnIfMissing(text, run) {
  for (const o of objectsOf(text)) {
    const key = o.kind === 'column' ? `${o.table}.${o.name}` : o.name
    if (checked.has(key)) continue
    checked.add(key)
    try {
      const { rows } = o.kind === 'column'
        ? await run(`SELECT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = to_regclass($1) AND attname = $2 AND NOT attisdropped) AS ok`, [o.table, o.name])
        : await run(`SELECT to_regclass($1) IS NOT NULL AS ok`, [o.name])
      if (rows[0]?.ok !== true) {
        // eslint-disable-next-line no-console
        console.error(`[db] MISSING ${o.kind} ${key} — the code expects it but no migration has made it here. Add it to admin-backend/migrations and run npm run db:migrate.`)
      }
    } catch { /* look-up failed: say nothing, the real query will speak */ }
  }
}

// true = do NOT send this statement. `run` is a plain query function, used only for the
// read-only "is it there?" check.
export function skipSchemaDdl(text, run) {
  if (RUNTIME_DDL || !isSchemaDdl(text)) return false
  if (!toldOnce) {
    toldOnce = true
    // eslint-disable-next-line no-console
    console.log('[db] runtime schema statements are skipped — migrations own the schema (RUNTIME_DDL=on runs them).')
  }
  if (run) warnIfMissing(text, run).catch(() => {})
  return true
}
