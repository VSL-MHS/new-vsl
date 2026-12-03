// Sales → Organic: the ORGANIC dashboard's data (lib/organic.js reads the Google
// Sheet). Read-only. Who may see it: the super admin, or anyone granted Sales or
// its Organic page (setters / coaches are already stopped by STAFF_ALLOW).
//
// GET /organic           → { ok, ver, updatedAt, error?, LEADS, PAID, SALARY }
// GET /organic?since=ver → just { ok, ver, updatedAt, same: true } when nothing
//                          changed since `ver`, so the open page can poll cheaply.
import { Router } from 'express'
import { ah } from '../lib/ah.js'
import { getOrganic } from '../lib/organic.js'

export const organicRouter = Router()

// Organic is its own main page since 2026-12-02 (was Sales › Organic): its own 'organic'
// tick decides; until that's set for someone, the old Sales › Organic / Sales tick does.
function canSee(req) {
  if (!req.userId) return req.role === 'admin'
  const p = req.pages
  if (Array.isArray(p)) return p.includes('organic') || p.includes('appointfix') || p.includes('appointfix:organic')
  if (!p) return false
  if (p.organic !== undefined) return Boolean(p.organic && p.organic.view)
  return Boolean((p.appointfix && p.appointfix.view) || (p['appointfix:organic'] && p['appointfix:organic'].view))
}

organicRouter.get('/', ah(async (req, res) => {
  if (!canSee(req)) return res.status(403).json({ error: 'organic only' })
  res.set('Cache-Control', 'no-store')
  let d
  try { d = await getOrganic() } catch (e) {
    return res.status(502).json({ error: `Could not read the Organic sheet: ${e.message}` })
  }
  const head = { ok: d.ok, error: d.error, ver: d.ver, updatedAt: d.updatedAt }
  if (req.query.since && String(req.query.since) === d.ver) return res.json({ ...head, same: true })
  res.json({ ...head, LEADS: d.LEADS, PAID: d.PAID, SALARY: d.SALARY })
}))
