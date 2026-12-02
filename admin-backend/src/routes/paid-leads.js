// Sales → Paid Leads (the user's call, 2026-11-30): everyone who already paid, from public.paid_leads —
// the online team's L1 CSV (loaded 2026-11-30) + the L1 and L2 paid Google Sheets (lib/paid-sheets.js).
// One row per person (phone number): Name · Phone · Level (L1 / L2 / L1 & L2) · Converted date (the
// latest paid date across both). Read-only. Who may see it: the super admin, or anyone granted Sales or
// its Paid Leads page (setters / coaches are already stopped by STAFF_ALLOW).
//
// GET /paid-leads?q=&level=all|L1|L2|both&page=1&size=50
//   → { rows: [{ phone, name, level, converted_on }], total, counts: { all, L1, L2, both }, sheets }
// Opening the page first re-reads the sheets when the last read is over a minute old (syncIfStale).
import { Router } from 'express'
import { ah } from '../lib/ah.js'
import { query } from '../db.js'
import { syncIfStale, paidSheetsStatus } from '../lib/paid-sheets.js'

export const paidLeadsRouter = Router()

function canSee(req) {
  if (!req.userId) return req.role === 'admin'
  const p = req.pages
  // Also Sales → Leads: the list opens there now ("Paid leads" card, 2026-12-02); the old Paid Leads tick still works.
  if (Array.isArray(p)) return p.includes('appointfix') || p.includes('appointfix:paidleads') || p.includes('appointfix:leads')
  const v = (k) => Boolean(p && p[k] && p[k].view)
  return v('appointfix') || v('appointfix:paidleads') || v('appointfix:leads')
}

// One row per person. A row whose number isn't a valid mobile still shows (as typed in the sheet).
export const PAID_PEOPLE_SQL = `
  SELECT COALESCE(p.phone, NULLIF(p.phone_raw, ''), 'row-' || p.id) AS key,
         MAX(COALESCE(p.phone, p.phone_raw)) AS phone,
         (ARRAY_AGG(p.name ORDER BY p.paid_on DESC NULLS LAST, p.id DESC) FILTER (WHERE COALESCE(p.name, '') <> ''))[1] AS name,
         BOOL_OR(p.level = 'L1') AS l1, BOOL_OR(p.level = 'L2') AS l2,
         MAX(p.paid_on) AS converted_on
    FROM paid_leads p
   GROUP BY 1`

paidLeadsRouter.get('/', ah(async (req, res) => {
  if (!canSee(req)) return res.status(403).json({ error: 'not allowed' })
  await syncIfStale()
  const q = String(req.query?.q || '').trim().slice(0, 80)
  const level = ['L1', 'L2', 'both'].includes(String(req.query?.level)) ? String(req.query.level) : 'all'
  const size = Math.min(200, Math.max(10, parseInt(req.query?.size, 10) || 50))
  const page = Math.max(1, parseInt(req.query?.page, 10) || 1)
  const params = []
  const conds = []
  if (q) {
    const like = `$${params.push(`%${q.replace(/[%_\\]/g, '\\$&')}%`)}`
    conds.push(`(x.phone ILIKE ${like} OR x.name ILIKE ${like})`)
  }
  const lv = { L1: 'x.l1 AND NOT x.l2', L2: 'x.l2 AND NOT x.l1', both: 'x.l1 AND x.l2' }[level]
  const { rows: [out] } = await query(
    `WITH x AS (${PAID_PEOPLE_SQL}), f AS (SELECT * FROM x ${conds.length ? `WHERE ${conds.join(' AND ')}` : ''})
     SELECT json_build_object('all', COUNT(*), 'L1', COUNT(*) FILTER (WHERE l1 AND NOT l2),
                              'L2', COUNT(*) FILTER (WHERE l2 AND NOT l1), 'both', COUNT(*) FILTER (WHERE l1 AND l2)) AS counts,
            (SELECT COALESCE(json_agg(r), '[]'::json) FROM (
               SELECT f.phone, f.name, CASE WHEN f.l1 AND f.l2 THEN 'L1 & L2' WHEN f.l2 THEN 'L2' ELSE 'L1' END AS level, f.converted_on
                 FROM f ${lv ? `WHERE ${lv.replace(/x\./g, 'f.')}` : ''}
                ORDER BY f.converted_on DESC NULLS LAST, f.phone
                LIMIT ${size} OFFSET ${(page - 1) * size}) r) AS rows
       FROM f`, params)
  const counts = Object.fromEntries(Object.entries(out.counts).map(([k, v]) => [k, Number(v) || 0]))
  res.set('Cache-Control', 'no-store')
  res.json({ rows: out.rows, counts, total: level === 'all' ? counts.all : counts[level], page, size, sheets: paidSheetsStatus() })
}))
