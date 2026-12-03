// Lead ID of one registration (the user's call, 2026-12-03: every return = a NEW Lead ID,
// migration 0017). lead_ids holds every Lead ID a phone was ever given, each with the time
// it opened; a visit's Lead ID = the newest one opened at or before the visit.
// Before 0017 runs (lead_ids missing) every visit shows the lead's one Lead ID. Read-only:
// this never creates anything.
import { query } from '../db.js'

const MIN = 60 * 1000
let _exists = null // { ok, at }
async function leadIdsReady() {
  if (_exists?.ok) return true
  if (_exists && Date.now() - _exists.at < MIN) return false
  try {
    const { rows } = await query(`SELECT to_regclass('public.lead_ids') IS NOT NULL AS ok`)
    _exists = { ok: Boolean(rows[0]?.ok), at: Date.now() }
  } catch { _exists = { ok: false, at: Date.now() } }
  return _exists.ok
}

// SQL for the Lead ID of the visit of `phoneExpr` at `atExpr`; `currentExpr` = leads.lead_id.
// A visit older than every Lead ID (an arrival logged before the lead row) → the first one.
export async function visitLeadIdSql(phoneExpr, atExpr, currentExpr) {
  if (!(await leadIdsReady())) return currentExpr
  return `COALESCE(
      (SELECT i.lead_id FROM lead_ids i WHERE i.phone = ${phoneExpr} AND i.opened_at <= ${atExpr}
        ORDER BY i.opened_at DESC, i.lead_id DESC LIMIT 1),
      (SELECT i.lead_id FROM lead_ids i WHERE i.phone = ${phoneExpr} ORDER BY i.opened_at, i.lead_id LIMIT 1),
      ${currentExpr})`
}
