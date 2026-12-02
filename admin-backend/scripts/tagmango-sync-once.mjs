// One TagMango + SMS CRM sync run by hand (same as the 3-hourly job / the pages' Sync now).
//   node --env-file=.env scripts/tagmango-sync-once.mjs            full run
//   node --env-file=.env scripts/tagmango-sync-once.mjs --sms-only SMS CRM only (API key ~3 min first time; DB login seconds)
import { query } from '../src/db.js'
import { CONVERTED_SQL, TAIL_SQL, ensureTmTables, runTmSync, syncSms, tmSyncStatus } from '../src/lib/tagmango.js'
if (process.argv.includes('--sms-only')) {
  await ensureTmTables(query)
  const tails = (await query(`SELECT DISTINCT ${TAIL_SQL()} AS t FROM leads WHERE ${CONVERTED_SQL}
    AND COALESCE(batch_code,'') <> 'TEST' AND COALESCE(source,'') <> 'test'`)).rows.map((r) => r.t).filter((t) => t.length === 10)
  const r = await syncSms(query, tails)
  console.log(`[${r.via}] ${r.matched} of ${tails.length} converted students found in SMS CRM · ${r.history ?? "unchanged"} course-% history rows since August · ${r.payments} SMS payments`)
  process.exit(0)
}
const t = setInterval(() => { const s = tmSyncStatus(); console.log(`${s.phase} ${s.done}/${s.total} errors ${s.errors}`) }, 20000)
const r = await runTmSync({ query })
clearInterval(t)
console.log(JSON.stringify(r), tmSyncStatus().lastError || '')
process.exit(0)
