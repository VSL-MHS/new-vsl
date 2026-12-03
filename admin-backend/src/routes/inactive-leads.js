// Marketing → Retargeting (the user's call, 2026-12-03): upload INACTIVE LEADS.
// They live in public.inactive_leads (migration 0016) — NOT in public.leads — so they never
// show on Sales → Leads and never enter any lead count, funnel, dashboard, /api/v1 or MCP.
// Who may use it: the super admin, or anyone granted Marketing (adfarmer) or its Retargeting
// page; uploading needs Edit on one of them. Setters / coaches are already stopped by STAFF_ALLOW.
//
// GET  /inactive-leads?q=&page=1&size=50 → { ready, rows, total, inCrm, page, size }
// GET  /inactive-leads/export?q=          → { rows } (≤ 50,000), for the page's CSV — an /export
//                                           path, so Audit Logs records it as a download.
// POST /inactive-leads/upload  (file)      → { added, updated, total, invalid, invalidRows, repeated, inCrm }
import { Router } from 'express'
import multer from 'multer'
import { ah } from '../lib/ah.js'
import { query } from '../db.js'
import { parseInactiveFile } from '../lib/inactive-leads.js'

export const inactiveLeadsRouter = Router()

const MAX_BYTES = 10 * 1024 * 1024
const fileUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_BYTES } })

function access(req) {
  if (!req.userId) return req.role === 'admin' ? 'edit' : null
  const p = req.pages
  if (Array.isArray(p)) return p.includes('adfarmer') || p.includes('adfarmer:retarget') ? 'view' : null
  const g = (k) => (p && p[k]) || {}
  if (g('adfarmer').edit || g('adfarmer:retarget').edit) return 'edit'
  if (g('adfarmer').view || g('adfarmer:retarget').view) return 'view'
  return null
}

// The table arrives with migration 0016 at deploy. Until then the page reads empty and an upload
// says so — the running server never makes tables (lib/schema-guard.js).
let ready = false
async function tableReady() {
  if (ready) return true
  const { rows: [r] } = await query(`SELECT to_regclass('public.inactive_leads') IS NOT NULL AS ok`)
  ready = Boolean(r?.ok)
  return ready
}

function searchSql(q, params) {
  if (!q) return ''
  const like = `$${params.push(`%${q.replace(/[%_\\]/g, '\\$&')}%`)}`
  return `WHERE (i.phone ILIKE ${like} OR i.name ILIKE ${like} OR i.email ILIKE ${like} OR i.city ILIKE ${like})`
}
// in_crm: the same number is also a real lead (shown as a mark only; nothing is linked or moved).
const ROW_SQL = `i.id, i.phone, i.name, i.email, i.city, i.note, i.extra, i.source_file, i.uploaded_by_name, i.created_at, i.updated_at,
  EXISTS (SELECT 1 FROM leads l WHERE l.phone = i.phone) AS in_crm`

inactiveLeadsRouter.get('/', ah(async (req, res) => {
  if (!access(req)) return res.status(403).json({ error: 'not allowed' })
  res.set('Cache-Control', 'no-store')
  const size = Math.min(200, Math.max(10, parseInt(req.query?.size, 10) || 50))
  const page = Math.max(1, parseInt(req.query?.page, 10) || 1)
  if (!(await tableReady())) return res.json({ ready: false, rows: [], total: 0, inCrm: 0, page, size, canUpload: access(req) === 'edit' })
  const q = String(req.query?.q || '').trim().slice(0, 80)
  const params = []
  const where = searchSql(q, params)
  const { rows: [out] } = await query(
    `WITH f AS (SELECT i.* FROM inactive_leads i ${where})
     SELECT (SELECT COUNT(*) FROM f) AS total,
            (SELECT COUNT(*) FROM f WHERE EXISTS (SELECT 1 FROM leads l WHERE l.phone = f.phone)) AS in_crm,
            (SELECT COALESCE(json_agg(r), '[]'::json) FROM (
               SELECT ${ROW_SQL} FROM f i ORDER BY i.updated_at DESC, i.id DESC
                LIMIT ${size} OFFSET ${(page - 1) * size}) r) AS rows`, params)
  res.json({ ready: true, rows: out.rows, total: Number(out.total) || 0, inCrm: Number(out.in_crm) || 0, page, size, canUpload: access(req) === 'edit' })
}))

inactiveLeadsRouter.get('/export', ah(async (req, res) => {
  if (!access(req)) return res.status(403).json({ error: 'not allowed' })
  res.set('Cache-Control', 'no-store')
  if (!(await tableReady())) return res.json({ rows: [] })
  const q = String(req.query?.q || '').trim().slice(0, 80)
  const params = []
  const { rows } = await query(`SELECT ${ROW_SQL} FROM inactive_leads i ${searchSql(q, params)} ORDER BY i.updated_at DESC, i.id DESC LIMIT 50000`, params)
  res.json({ rows })
}))

inactiveLeadsRouter.post('/upload', (req, res, next) => {
  fileUpload.single('file')(req, res, (err) => {
    if (err) return res.status(400).json({ error: err.code === 'LIMIT_FILE_SIZE' ? 'File is larger than 10 MB.' : 'Upload failed.' })
    next()
  })
}, ah(async (req, res) => {
  if (access(req) !== 'edit') return res.status(403).json({ error: 'You can view this page but not upload to it.' })
  const f = req.file
  if (!f || !f.size) return res.status(400).json({ error: 'Choose a file to upload.' })
  const name = String(f.originalname || '').slice(0, 200)
  if (!/\.(xlsx|csv)$/i.test(name)) return res.status(400).json({ error: 'Upload an Excel (.xlsx) or CSV file.' })
  if (!(await tableReady())) return res.status(503).json({ error: 'Inactive leads can be uploaded once this update is released to the server.' })

  let parsed
  try { parsed = await parseInactiveFile(f.buffer, name) } catch (e) {
    return res.status(400).json({ error: `Couldn't read that file: ${e.message || e}` })
  }
  const base = { total: parsed.total, invalid: parsed.invalid.length, invalidRows: parsed.invalid.slice(0, 20), repeated: parsed.repeated }
  if (!parsed.rows.length) return res.json({ ...base, added: 0, updated: 0, inCrm: 0 })

  let who = 'Admin'
  if (req.userId) {
    const u = await query(`SELECT name FROM users WHERE id = $1`, [req.userId]).catch(() => ({ rows: [] }))
    who = u.rows[0]?.name || who
  }
  const col = (k) => parsed.rows.map((r) => r[k] || null)
  // One statement: all rows go in together or none do. A number already here is updated
  // (blank cells keep what it had); `xmax = 0` tells a new row from an updated one.
  const { rows } = await query(
    `INSERT INTO inactive_leads (phone, name, email, city, note, extra, source_file, uploaded_by, uploaded_by_name)
     SELECT u.phone, NULLIF(u.name, ''), NULLIF(u.email, ''), NULLIF(u.city, ''), NULLIF(u.note, ''), u.extra::jsonb, $6, $7, $8
       FROM unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $9::text[]) AS u(phone, name, email, city, note, extra)
     ON CONFLICT (phone) DO UPDATE SET
       name = COALESCE(EXCLUDED.name, inactive_leads.name),
       email = COALESCE(EXCLUDED.email, inactive_leads.email),
       city = COALESCE(EXCLUDED.city, inactive_leads.city),
       note = COALESCE(EXCLUDED.note, inactive_leads.note),
       extra = COALESCE(inactive_leads.extra, '{}'::jsonb) || COALESCE(EXCLUDED.extra, '{}'::jsonb),
       source_file = EXCLUDED.source_file, uploaded_by = EXCLUDED.uploaded_by,
       uploaded_by_name = EXCLUDED.uploaded_by_name, updated_at = now()
     RETURNING (xmax = 0) AS added, EXISTS (SELECT 1 FROM leads l WHERE l.phone = inactive_leads.phone) AS in_crm`,
    [col('phone'), col('name'), col('email'), col('city'), col('note'), name, req.userId || null, who,
      parsed.rows.map((r) => (r.extra ? JSON.stringify(r.extra) : null))])
  const added = rows.filter((r) => r.added).length
  res.json({ ...base, added, updated: rows.length - added, inCrm: rows.filter((r) => r.in_crm).length })
}))
