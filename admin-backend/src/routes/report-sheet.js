import express from 'express'
import { query } from '../db.js'
import { ah } from '../lib/ah.js'
import { ensureApiKeys, hashKey } from './external.js'
import { teamPerformanceData } from './admin.js'

// ============================================================
// Report sheet API — /api/report-sheet
// The Update button in the team performance Google Sheet calls this. The sheet's
// script holds its key where any sheet editor can read it, so it gets its own key
// type (vsl_rpt_): it opens this one read-only report and nothing else, because
// /api/v1 and MCP only accept vsl_ro_ keys. Revoke it from /api/admin/api-keys.
// Create one with createApiKey(name, createdBy, REPORT_KEY_PREFIX).
// ============================================================

export const REPORT_KEY_PREFIX = 'vsl_rpt_'
const YMD = /^\d{4}-\d{2}-\d{2}$/

export const reportSheetRouter = express.Router()

reportSheetRouter.get('/team-performance', ah(async (req, res) => {
  const raw = String(req.headers['x-api-key'] || '').trim()
  if (!raw.startsWith(REPORT_KEY_PREFIX)) return res.status(401).json({ error: 'missing or invalid report key' })
  await ensureApiKeys()
  const { rows: [k] } = await query('SELECT id FROM api_keys WHERE key_hash = $1 AND revoked_at IS NULL', [hashKey(raw)])
  if (!k) return res.status(401).json({ error: 'missing or invalid report key' })

  const from = String(req.query.from || '')
  const to = String(req.query.to || '')
  if (!YMD.test(from) || !YMD.test(to) || Number.isNaN(Date.parse(from)) || Number.isNaN(Date.parse(to))) {
    return res.status(400).json({ error: 'from and to must be dates as YYYY-MM-DD' })
  }
  if (from > to) return res.status(400).json({ error: 'From date is after To date' })
  query('UPDATE api_keys SET last_used_at = now() WHERE id = $1', [k.id]).catch(() => {})
  res.json(await teamPerformanceData(from, to))
}))
