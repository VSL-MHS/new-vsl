// Marketing → WhatsApp Retargeting (lib/wa-retarget.js). Mounted at /api/admin/wa-retarget.
//
// GET  /boards     → { boards, sending, doubletick }   the flow boards + whether real sending is on
// PUT  /boards     ← { boards }  → { boards }          save every board (the page sends the whole list)
// GET  /templates  → { templates }                     approved DoubleTick templates with their buttons
// GET  /sends      → { sends }                         the last 100 send attempts (sent / dry run / skipped / failed)
// GET  /people     → { setters, coaches }              pickers for the Test box
// POST /test       ← { boardId, cardId, people[] }      REAL test send of a start template to typed numbers
//
// Who: the super admin, or anyone granted the Marketing page or its WhatsApp Retargeting tab.
//
// POST /api/webhooks/doubletick (PUBLIC, mounted in index.js) — DoubleTick's incoming-message webhook.
// It must carry "Authorization: Bearer <DOUBLETICK_WEBHOOK_TOKEN>" (set when the webhook is registered in
// DoubleTick with authorization type BEARER); without the env var set it refuses everything (503).
import crypto from 'node:crypto'
import { Router } from 'express'
import { ah } from '../lib/ah.js'
import { config } from '../config.js'
import { readBoards, saveBoards, listTemplates, recentSends, doubletickReady, handleButtonTap, testSend, testPeople, myReplies } from '../lib/wa-retarget.js'

export const waRetargetRouter = Router()

function canSee(req, edit = false) {
  if (!req.userId) return req.role === 'admin'
  const p = req.pages
  const ok = (k) => (Array.isArray(p) ? p.includes(k) : Boolean(p && p[k] && (edit ? p[k].edit : p[k].view)))
  return ok('adfarmer') || ok('adfarmer:waretarget')
}

waRetargetRouter.get('/boards', ah(async (req, res) => {
  if (!canSee(req)) return res.status(403).json({ error: 'not allowed' })
  res.set('Cache-Control', 'no-store')
  res.json({ boards: await readBoards(), sending: config.doubletick.send, doubletick: doubletickReady() })
}))

waRetargetRouter.put('/boards', ah(async (req, res) => {
  if (!canSee(req, true)) return res.status(403).json({ error: 'not allowed' })
  try {
    res.json({ boards: await saveBoards(req.body?.boards) })
  } catch (e) {
    res.status(400).json({ error: e.message })
  }
}))

waRetargetRouter.get('/templates', ah(async (req, res) => {
  if (!canSee(req)) return res.status(403).json({ error: 'not allowed' })
  try {
    res.json({ templates: await listTemplates({ fresh: req.query.fresh === '1' }) })
  } catch (e) {
    res.status(502).json({ error: e.message })
  }
}))

waRetargetRouter.get('/sends', ah(async (req, res) => {
  if (!canSee(req)) return res.status(403).json({ error: 'not allowed' })
  res.set('Cache-Control', 'no-store')
  res.json({ sends: await recentSends(100) })
}))

// The signed-in person's OWN WhatsApp reply alerts, for their bell list (setters reach it through
// STAFF_ALLOW in routes/admin.js; nobody can read anyone else's).
waRetargetRouter.get('/my-replies', ah(async (req, res) => {
  res.set('Cache-Control', 'no-store')
  res.json({ items: await myReplies(req.userId) })
}))

// Test box: setters / coaches to pick, and the real test send (REAL WhatsApp messages to the typed numbers).
waRetargetRouter.get('/people', ah(async (req, res) => {
  if (!canSee(req)) return res.status(403).json({ error: 'not allowed' })
  res.json(await testPeople())
}))
waRetargetRouter.post('/test', ah(async (req, res) => {
  if (!canSee(req, true)) return res.status(403).json({ error: 'not allowed' })
  try {
    const b = req.body || {}
    res.json({ results: await testSend({ boardId: String(b.boardId || ''), cardId: String(b.cardId || ''), people: b.people, by: req.userId || 'admin' }) })
  } catch (e) {
    res.status(400).json({ error: e.message })
  }
}))

// Constant-time compare (hash both sides so the lengths always match).
const same = (a, b) => crypto.timingSafeEqual(
  crypto.createHash('sha256').update(String(a)).digest(),
  crypto.createHash('sha256').update(String(b)).digest(),
)

export async function doubletickWebhook(req, res) {
  const token = config.doubletick.webhookToken
  if (!token) return res.status(503).json({ error: 'webhook not configured' }) // fail closed
  const got = String(req.get('authorization') || '').replace(/^Bearer\s+/i, '')
  if (!got || !same(got, token)) return res.status(401).json({ error: 'unauthorized' })
  // Answer at once (DoubleTick retries on a slow answer); the work runs after.
  res.json({ ok: true })
  const body = req.body || {}
  const key = crypto.createHash('sha256').update(JSON.stringify(body)).digest('hex')
  handleButtonTap(body, key)
}
