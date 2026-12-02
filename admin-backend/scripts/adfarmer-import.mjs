// Ad Farmer rebuild phase 1 (2026-11-26): copy each funnel's register document
// (adfarmer_docs 'library' / 'library@<funnel>') into the adf_* tables.
//
//   node scripts/adfarmer-import.mjs            --check (default): read-only. Splits every
//                                               register into rows in memory, rebuilds it and
//                                               proves the rebuilt one equals the original.
//   node scripts/adfarmer-import.mjs --apply    writes the rows (one transaction per funnel:
//                                               replace that funnel's rows, read them back from
//                                               the tables, compare with the document again —
//                                               any difference rolls the whole funnel back).
//
// The documents are NOT changed or deleted: Ad Farmer keeps working from them until
// a later phase switches it over. Re-running is safe (it replaces the funnel's rows).
// Only the funnels in the 'funnels' document are imported; old snapshots such as
// library@pre-animus are left as they are (archived, not part of the register).
// DATABASE_URL decides the database — point it at a copy first.
import 'dotenv/config'
import pg from 'pg'
import { docToRows, rowsToDoc, sameDoc, TABLE_COLUMNS, JSON_COLS } from '../src/adfarmer/lib/register-tables.js'
import { normalizeData } from '../src/adfarmer/lib/model.js'

const APPLY = process.argv.includes('--apply')
const c = new pg.Client({ connectionString: process.env.DATABASE_URL })
await c.connect()
if (!APPLY) await c.query('SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY')
console.log(`database: ${c.host}:${c.port}/${c.database} · ${APPLY ? 'APPLY' : 'check (read-only)'}`)

const docs = Object.fromEntries((await c.query(`SELECT key, value FROM adfarmer_docs WHERE key = 'library' OR key LIKE 'library@%' OR key = 'funnels'`)).rows.map((r) => [r.key, r.value]))
const funnels = (docs.funnels?.funnels || [{ id: 'main' }]).map((f) => f.id)
const keyOf = (f) => (f === 'main' ? 'library' : `library@${f}`)
const skipped = Object.keys(docs).filter((k) => k.startsWith('library') && !funnels.map(keyOf).includes(k))
if (skipped.length) console.log(`not part of any funnel (left as an archive): ${skipped.join(', ')}`)

const counts = (rows) => Object.fromEntries(Object.entries(rows).map(([t, r]) => [t.replace('adf_', ''), r.length]).filter(([, n]) => n))
let bad = 0
for (const f of funnels) {
  const doc = docs[keyOf(f)]
  if (!doc) { console.log(`\n[${f}] no register document — nothing to import`); continue }
  const rows = docToRows(doc, f)
  const back = rowsToDoc(rows)
  const exact = sameDoc(doc, back)
  const same = sameDoc(normalizeData(doc), normalizeData(back))
  console.log(`\n[${f}] ${JSON.stringify(counts(rows))}`)
  console.log(`  round trip in memory: exact ${exact ? 'YES' : 'NO'} · as Ad Farmer reads it ${same ? 'YES' : 'NO'}`)
  if (!exact || !same) { bad++; continue }
  if (!APPLY) continue

  try {
    await c.query('BEGIN')
    for (const t of Object.keys(TABLE_COLUMNS)) await c.query(`DELETE FROM ${t} WHERE funnel_id = $1`, [f])
    let n = 0
    for (const [t, list] of Object.entries(rows)) {
      const cols = TABLE_COLUMNS[t]
      for (const r of list) {
        const vals = cols.map((col) => (JSON_COLS.has(col) && r[col] !== null && r[col] !== undefined ? JSON.stringify(r[col]) : (r[col] ?? null)))
        await c.query(`INSERT INTO ${t} (${cols.join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')})`, vals)
        n++
      }
    }
    // Read back from the tables and compare once more.
    const fromDb = {}
    for (const t of Object.keys(TABLE_COLUMNS)) fromDb[t] = (await c.query(`SELECT * FROM ${t} WHERE funnel_id = $1`, [f])).rows
    const rebuilt = rowsToDoc(fromDb)
    if (!sameDoc(doc, rebuilt)) throw new Error('the register read back from the tables differs from the document')
    await c.query('COMMIT')
    console.log(`  written: ${n} rows · read back from the tables: identical ✔`)
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {})
    console.error(`  FAILED — rolled back, nothing written for ${f}: ${e.message}`)
    bad++
  }
}
await c.end()
process.exit(bad ? 1 : 0)
