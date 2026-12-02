// Web Push — system notifications outside the browser, even when the app is closed
// (the user's call, 2026-11-18). Standard Web Push (RFC 8030) with VAPID (RFC 8292)
// and aes128gcm payload encryption (RFC 8291), done with Node's own crypto — no
// extra package to install on the servers.
//
//   push_subscriptions   one row per browser that switched notifications on
//                        (user_id 0 = the super admin, who has no users row)
//   settings 'web_push_vapid'   the server's key pair, made once on first use
//   settings 'push_lead_cursor' how far the new-lead watcher has looked
//
// Who gets what is decided by the callers (chat, pay support, query, the lead
// watcher below); sendPush(userIds, msg) never throws — a failed push must not
// break the save that triggered it.
import crypto from 'node:crypto'
import { query } from '../db.js'

const b64u = (buf) => Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const unb64u = (s) => Buffer.from(String(s).replace(/-/g, '+').replace(/_/g, '/'), 'base64')

let _ready = null
export function ensurePushTable() {
  if (!_ready) {
    _ready = query(`CREATE TABLE IF NOT EXISTS push_subscriptions (
        id BIGSERIAL PRIMARY KEY,
        user_id INT NOT NULL,
        endpoint TEXT NOT NULL UNIQUE,
        p256dh TEXT NOT NULL,
        auth TEXT NOT NULL,
        origin TEXT NOT NULL DEFAULT '',
        ua TEXT NOT NULL DEFAULT '',
        fail_count INT NOT NULL DEFAULT 0,
        last_ok_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now() )`)
      .then(() => query(`CREATE INDEX IF NOT EXISTS push_subscriptions_user_idx ON push_subscriptions (user_id)`))
      .catch((e) => { _ready = null; throw e })
  }
  return _ready
}

// ---- the server's VAPID key pair (one per database, made on first use) ----
let _keys = null
export async function vapidKeys() {
  if (_keys) return _keys
  const { rows: [r] } = await query(`SELECT value FROM settings WHERE key = 'web_push_vapid' AND funnel = 'paid'`)
  let k = null
  try { k = JSON.parse(r?.value || 'null') } catch { k = null }
  if (!k?.publicKey || !k?.d) {
    const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
    const pub = publicKey.export({ format: 'jwk' })
    const prv = privateKey.export({ format: 'jwk' })
    k = { publicKey: b64u(Buffer.concat([Buffer.from([4]), unb64u(pub.x), unb64u(pub.y)])), x: pub.x, y: pub.y, d: prv.d }
    // ON CONFLICT DO NOTHING: two servers starting together keep ONE pair.
    await query(`INSERT INTO settings (key, funnel, value) VALUES ('web_push_vapid', 'paid', $1) ON CONFLICT (key, funnel) DO NOTHING`, [JSON.stringify(k)])
    const { rows: [again] } = await query(`SELECT value FROM settings WHERE key = 'web_push_vapid' AND funnel = 'paid'`)
    k = JSON.parse(again.value)
  }
  _keys = { ...k, privateKey: crypto.createPrivateKey({ key: { kty: 'EC', crv: 'P-256', x: k.x, y: k.y, d: k.d }, format: 'jwk' }) }
  return _keys
}

// VAPID: a short-lived ES256 JWT for the push service of this endpoint.
function vapidJwt(endpoint, keys) {
  const aud = new URL(endpoint).origin
  const head = b64u(JSON.stringify({ typ: 'JWT', alg: 'ES256' }))
  const body = b64u(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: 'https://admin.doctorfarmer.org' }))
  const sig = crypto.sign('sha256', Buffer.from(`${head}.${body}`), { key: keys.privateKey, dsaEncoding: 'ieee-p1363' })
  return `${head}.${body}.${b64u(sig)}`
}

// RFC 8291 aes128gcm: one record holding the JSON payload.
function encrypt(payload, p256dh, authSecret) {
  const uaPublic = unb64u(p256dh)
  const auth = unb64u(authSecret)
  const ecdh = crypto.createECDH('prime256v1')
  ecdh.generateKeys()
  const asPublic = ecdh.getPublicKey()
  const shared = ecdh.computeSecret(uaPublic)
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic])
  const ikm = Buffer.from(crypto.hkdfSync('sha256', shared, auth, keyInfo, 32))
  const salt = crypto.randomBytes(16)
  const cek = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16))
  const nonce = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12))
  const cipher = crypto.createCipheriv('aes-128-gcm', cek, nonce)
  const enc = Buffer.concat([cipher.update(Buffer.concat([Buffer.from(payload), Buffer.from([2])])), cipher.final(), cipher.getAuthTag()])
  const rs = Buffer.alloc(4); rs.writeUInt32BE(4096)
  return Buffer.concat([salt, rs, Buffer.from([asPublic.length]), asPublic, enc])
}

async function sendOne(sub, payload, keys) {
  const res = await fetch(sub.endpoint, {
    method: 'POST',
    headers: {
      TTL: '86400', Urgency: 'high', 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream',
      Authorization: `vapid t=${vapidJwt(sub.endpoint, keys)}, k=${keys.publicKey}`,
    },
    body: encrypt(payload, sub.p256dh, sub.auth),
    signal: AbortSignal.timeout(10000),
  })
  return res.status
}

// Send { title, body, open, tag } to every browser of these users. user id 0 = the
// super admin. Never throws.
export async function sendPush(userIds, msg) {
  try {
    const ids = [...new Set((userIds || []).filter((v) => v != null).map(Number))]
    if (!ids.length) return
    const { rows: [t] } = await query(`SELECT to_regclass('public.push_subscriptions') IS NOT NULL AS ok`)
    if (!t?.ok) return
    const { rows: subs } = await query(`SELECT id, endpoint, p256dh, auth FROM push_subscriptions WHERE user_id = ANY($1::int[])`, [ids])
    if (!subs.length) return
    const keys = await vapidKeys()
    const payload = JSON.stringify({ title: String(msg.title || 'VSL').slice(0, 120), body: String(msg.body || '').slice(0, 300),
      open: msg.open || '', tag: msg.tag || '' })
    await Promise.all(subs.map(async (s) => {
      try {
        const st = await sendOne(s, payload, keys)
        if (st === 404 || st === 410) await query(`DELETE FROM push_subscriptions WHERE id = $1`, [s.id])   // that browser unsubscribed
        else if (st >= 200 && st < 300) await query(`UPDATE push_subscriptions SET last_ok_at = now(), fail_count = 0 WHERE id = $1`, [s.id])
        else await query(`UPDATE push_subscriptions SET fail_count = fail_count + 1 WHERE id = $1`, [s.id])
      } catch { /* one browser failing must not stop the others */ }
    }))
  } catch (e) { console.warn('[push] send failed:', e?.message || e) }
}

// Users with a page grant (users.pages JSON), plus the super admin (0).
export async function usersWithPage(pageKeys) {
  const { rows } = await query(`SELECT id, pages FROM users WHERE COALESCE(pages, '') <> '' AND COALESCE(enabled, true) IS NOT FALSE`)
  const out = [0]
  for (const r of rows) {
    let p = null
    try { p = JSON.parse(r.pages) } catch { p = null }
    const ok = Array.isArray(p) ? pageKeys.some((k) => p.includes(k)) : pageKeys.some((k) => p?.[k]?.view)
    if (ok) out.push(r.id)
  }
  return out
}

// ---- new leads / appointments watcher ---------------------------------------
// Every 30 s: leads newly assigned to a setter (assigned_at) or handed to a coach
// (hc_assigned_at) since the last look → a push to that person. The window is
// claimed atomically in the database, so if two servers share it (a dev Mac on the
// live DB) each assignment is pushed once. Off where PUSH_WATCH_OFF=true.
let _watch = null
export function startPushWatcher() {
  if (_watch || process.env.PUSH_WATCH_OFF === 'true') return
  const tick = async () => {
    try {
      const { rows: [t] } = await query(`SELECT to_regclass('public.push_subscriptions') IS NOT NULL AS ok`)
      if (!t?.ok) return   // nobody has switched notifications on yet
      await query(`INSERT INTO settings (key, funnel, value) VALUES ('push_lead_cursor', 'paid', now()::text) ON CONFLICT (key, funnel) DO NOTHING`)
      const { rows: [w] } = await query(
        `WITH old AS (SELECT value FROM settings WHERE key = 'push_lead_cursor' AND funnel = 'paid' FOR UPDATE)
         UPDATE settings SET value = now()::text WHERE key = 'push_lead_cursor' AND funnel = 'paid'
         RETURNING (SELECT value FROM old) AS since, value AS until`)
      if (!w?.since) return
      const { rows: setters } = await query(
        `SELECT assigned_user_id AS uid, count(*)::int AS n, min(name) AS name FROM leads
          WHERE assigned_user_id IS NOT NULL AND assigned_at > $1::timestamptz AND assigned_at <= $2::timestamptz
          GROUP BY assigned_user_id`, [w.since, w.until])
      for (const s of setters) {
        sendPush([s.uid], { title: s.n > 1 ? `${s.n} new leads assigned` : 'New lead assigned', body: s.n > 1 ? 'Open your Assigned list to call them.' : `${s.name || 'A new lead'} — open Assigned to call.`, open: 'assigned', tag: 'leads' })
      }
      const { rows: coaches } = await query(
        `SELECT hc_user_id AS uid, count(*)::int AS n, min(name) AS name FROM leads
          WHERE hc_user_id IS NOT NULL AND hc_assigned_at > $1::timestamptz AND hc_assigned_at <= $2::timestamptz
          GROUP BY hc_user_id`, [w.since, w.until])
      for (const c of coaches) {
        sendPush([c.uid], { title: c.n > 1 ? `${c.n} new appointments` : 'New appointment assigned', body: c.n > 1 ? 'Open My Appointments to see them.' : `${c.name || 'A new lead'} — open My Appointments.`, open: 'appointments', tag: 'appts' })
      }
    } catch (e) { console.warn('[push] lead watcher:', e?.message || e) }
  }
  _watch = setInterval(tick, 30000)
}
export { encrypt as _encryptForTest, vapidJwt as _vapidJwtForTest }   // tests only
