// Desktop / phone notifications (Web Push) — each signed-in person registers the
// browsers they switched notifications on in (lib/push.js does the sending).
import { Router } from 'express'
import { query } from '../db.js'
import { ah } from '../lib/ah.js'
import { ensurePushTable, vapidKeys, sendPush } from '../lib/push.js'

export const pushRouter = Router()
const me = (req) => (req.userId == null ? 0 : Number(req.userId))   // 0 = the super admin

// The server's public key — the browser needs it to subscribe.
pushRouter.get('/key', ah(async (req, res) => {
  const k = await vapidKeys()
  res.json({ publicKey: k.publicKey })
}))

// This browser switched notifications on (or renewed its subscription).
pushRouter.post('/subscribe', ah(async (req, res) => {
  const s = req.body?.subscription || {}
  const endpoint = String(s.endpoint || '')
  const p256dh = String(s.keys?.p256dh || ''); const auth = String(s.keys?.auth || '')
  if (!/^https:\/\//.test(endpoint) || !p256dh || !auth) return res.status(400).json({ error: 'bad subscription' })
  await ensurePushTable()
  await query(
    `INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth, origin, ua) VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (endpoint) DO UPDATE SET user_id = EXCLUDED.user_id, p256dh = EXCLUDED.p256dh, auth = EXCLUDED.auth,
       origin = EXCLUDED.origin, ua = EXCLUDED.ua, fail_count = 0`,
    [me(req), endpoint, p256dh, auth, String(req.body?.origin || '').slice(0, 200), String(req.headers['user-agent'] || '').slice(0, 300)])
  res.json({ ok: true })
}))

// This browser switched them off (or signed out).
pushRouter.post('/unsubscribe', ah(async (req, res) => {
  const endpoint = String(req.body?.endpoint || '')
  const { rows: [t] } = await query(`SELECT to_regclass('public.push_subscriptions') IS NOT NULL AS ok`)
  if (endpoint && t?.ok) await query(`DELETE FROM push_subscriptions WHERE endpoint = $1`, [endpoint])
  res.json({ ok: true })
}))

// "Send me a test" — to every browser of the signed-in person.
pushRouter.post('/test', ah(async (req, res) => {
  await sendPush([me(req)], { title: 'Notifications are on', body: 'You will see VSL alerts here, even when Chrome is in the background.', open: '', tag: 'test' })
  res.json({ ok: true })
}))
