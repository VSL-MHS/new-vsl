// ============================================================
// Ad Farmer register in the adf_* tables (rebuild phase 2a, 2026-11-26).
//
// wrapRegisterStore(store) returns the same store interface Ad Farmer already
// uses (read / write / …), but a REGISTER key ('library', 'library@<funnel>') is
// read from the adf_* tables and saved row by row: only the rows that changed are
// written, rows that went away are deleted — one transaction per save.
//
// Nothing else changes: every other key (leads, spend, chats, funnels …) passes
// straight through, the API still answers with the same document, the version
// check / wipe guard in app.js still run first, and the document is STILL
// written too (with its daily snapshot), so backups, restore and switching back
// (ADFARMER_REGISTER unset) keep working. If the tables ever fall behind the
// document (a failed table write), the document wins and the tables are re-synced.
//
// Switched on with ADFARMER_REGISTER=tables (postgres storage only), after
// scripts/migrate.mjs and scripts/adfarmer-import.mjs have run.
// ============================================================
import { docToRows, rowsToDoc, TABLE_COLUMNS, JSON_COLS } from './lib/register-tables.js'

const isRegisterKey = (key) => key === 'library' || String(key).startsWith('library@')
const funnelOf = (key) => (key === 'library' ? 'main' : String(key).slice('library@'.length))

// Primary key of each table (besides funnel_id), to match a saved row with a new one.
const PK = {
  adf_campaigns: ['id'], adf_adsets: ['id'], adf_ads: ['id'], adf_page_tests: ['id'],
  adf_lookups: ['kind', 'ord'], adf_ideas: ['ord'], adf_decisions: ['ad_id'],
  adf_ladder_sets: ['adset_id'], adf_name_genders: ['name'], adf_config: ['key'],
}
const keyOfRow = (t, r) => PK[t].map((k) => String(r[k])).join('\u0001')
// A row's content as the columns we write, so a row read from the DB compares
// equal to the same row built from a document.
const sig = (t, r) => JSON.stringify(TABLE_COLUMNS[t].map((c) => {
  const v = r[c] === undefined ? null : r[c]
  if (c === 'nulls') return [...(v || [])]
  return v
}))

async function readRows(q, f) {
  const out = {}
  for (const t of Object.keys(TABLE_COLUMNS)) out[t] = (await q(`SELECT * FROM ${t} WHERE funnel_id = $1`, [f])).rows
  return out
}
const hasRows = (rows) => Object.values(rows).some((l) => l.length)
const revOfRows = (rows) => {
  const r = (rows.adf_config || []).find((x) => x.key === 'rev')
  return Number.isInteger(r?.value) ? r.value : null
}

// Save one funnel's register as rows: upsert what changed, delete what is gone.
export async function writeRegisterRows(q, f, doc) {
  const next = docToRows(doc, f)
  const cur = await readRows(q, f)
  let changed = 0; let removed = 0
  await q('BEGIN')
  try {
    for (const t of Object.keys(TABLE_COLUMNS)) {
      const cols = TABLE_COLUMNS[t]
      const have = new Map(cur[t].map((r) => [keyOfRow(t, r), r]))
      const want = new Map(next[t].map((r) => [keyOfRow(t, r), r]))
      for (const [k, r] of have) {
        if (want.has(k)) continue
        await q(`DELETE FROM ${t} WHERE funnel_id = $1 AND ${PK[t].map((c, i) => `${c} = $${i + 2}`).join(' AND ')}`, [f, ...PK[t].map((c) => r[c])])
        removed++
      }
      for (const [k, r] of want) {
        const old = have.get(k)
        if (old && sig(t, old) === sig(t, r)) continue
        const vals = cols.map((c) => (JSON_COLS.has(c) && r[c] !== null && r[c] !== undefined ? JSON.stringify(r[c]) : (r[c] ?? null)))
        const conflict = ['funnel_id', ...PK[t]]
        const updates = cols.filter((c) => !conflict.includes(c))
        await q(
          `INSERT INTO ${t} (${cols.join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')})
           ON CONFLICT (${conflict.join(', ')}) DO UPDATE SET ${updates.length ? updates.map((c) => `${c} = EXCLUDED.${c}`).join(', ') : 'funnel_id = EXCLUDED.funnel_id'}${t === 'adf_name_genders' ? '' : ', updated_at = now()'}`,
          vals)
        changed++
      }
    }
    await q('COMMIT')
  } catch (e) {
    await q('ROLLBACK').catch(() => {})
    throw e
  }
  return { changed, removed }
}

export function wrapRegisterStore(store, { log = console } = {}) {
  if (store.kind !== 'postgres' || typeof store.query !== 'function' || typeof store.withClient !== 'function') return store
  const q = (sql, params) => store.query(sql, params)
  return {
    ...store,
    registerMode: 'tables',
    async read(key) {
      if (!isRegisterKey(key)) return store.read(key)
      const f = funnelOf(key)
      const rows = await readRows(q, f)
      // The document's version, cheaply, to catch tables that fell behind.
      const docRev = (await q(`SELECT (value->>'rev')::int AS rev FROM adfarmer_docs WHERE key = $1`, [key])).rows[0]?.rev ?? null
      const tableRev = revOfRows(rows)
      if (!hasRows(rows) || (docRev !== null && (tableRev === null || tableRev < docRev))) {
        const doc = await store.read(key)
        if (doc) {
          store.withClient((c) => writeRegisterRows(c, f, doc)).then((r) => log.log(`[adfarmer] register tables re-synced for ${f}: ${r.changed} changed, ${r.removed} removed`))
            .catch((e) => log.error(`[adfarmer] register re-sync failed for ${f}:`, e.message))
        }
        return doc
      }
      return rowsToDoc(rows)
    },
    async write(key, value, opts) {
      if (!isRegisterKey(key)) return store.write(key, value, opts)
      // The document first (snapshot, backups, the old mirror, rollback), then the rows.
      await store.write(key, value, opts)
      try {
        await store.withClient((c) => writeRegisterRows(c, funnelOf(key), value))
      } catch (e) {
        // The document is saved; the next read sees the tables behind it and re-syncs.
        log.error(`[adfarmer] register rows not written for ${funnelOf(key)} (document saved):`, e.message)
      }
    },
  }
}
