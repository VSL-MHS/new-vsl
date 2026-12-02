// Desktop / phone notifications (2026-11-18).
//   • Push (works even when VSL is closed): the server sends; public/sw.js shows it.
//   • In-app (the bell, worked out in the browser): osNotify() while you're elsewhere.
// Turning on needs a click (Chrome asks once); after that each visit quietly renews.
// A click on a notification asks the app to open a page: window event 'vx-open'
// with detail = 'chat' | 'bell' | 'paysupport' | 'query' | 'query-desk' | 'assigned' | 'appointments'.
import { adminApi } from './adminApi.js'

export const notifySupported = () => typeof window !== 'undefined' && 'Notification' in window && 'serviceWorker' in navigator
export const notifyPermission = () => (notifySupported() ? Notification.permission : 'unsupported')   // default | granted | denied
const pushSupported = () => notifySupported() && 'PushManager' in window

const unb64u = (s) => {
  const b = atob(String(s).replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4))
  return Uint8Array.from(b, (c) => c.charCodeAt(0))
}

let _reg = null
async function registration() {
  if (_reg) return _reg
  _reg = await navigator.serviceWorker.register('/sw.js')
  await navigator.serviceWorker.ready
  return _reg
}

// Subscribe this browser to the server's pushes (or renew) and tell the server.
async function subscribe() {
  if (!pushSupported()) return false
  const reg = await registration()
  const { publicKey } = await adminApi.pushKey()
  let sub = await reg.pushManager.getSubscription()
  // A subscription made for another key (e.g. a different server) can't be reused.
  const same = sub?.options?.applicationServerKey && btoa(String.fromCharCode(...new Uint8Array(sub.options.applicationServerKey)))
    === btoa(String.fromCharCode(...unb64u(publicKey)))
  if (sub && !same) { await sub.unsubscribe().catch(() => {}); sub = null }
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: unb64u(publicKey) })
  await adminApi.pushSubscribe(sub.toJSON(), location.origin)
  return true
}

// The "Turn on" click. Returns the new permission.
export async function enableNotifications() {
  if (!notifySupported()) return 'unsupported'
  const p = await Notification.requestPermission()
  if (p === 'granted') { try { await subscribe() } catch (e) { console.warn('[notify] push subscribe failed', e) } }
  return p
}

// Every visit: if already allowed, make sure this browser is still registered.
export async function syncNotifications() {
  if (notifyPermission() !== 'granted') return
  try { await subscribe() } catch { /* offline / blocked — the in-app ones still work */ }
}

// Turn off for this browser (keeps Chrome's permission — that's the person's own setting).
export async function disableNotifications() {
  try {
    const reg = await navigator.serviceWorker.getRegistration('/sw.js')
    const sub = await reg?.pushManager.getSubscription()
    if (sub) { await adminApi.pushUnsubscribe(sub.endpoint).catch(() => {}); await sub.unsubscribe() }
  } catch { /* nothing to undo */ }
}

// A system notification from the open app — only when you aren't looking at it.
export async function osNotify(title, { body = '', tag = '', open = '' } = {}) {
  if (notifyPermission() !== 'granted') return
  if (document.visibilityState === 'visible' && document.hasFocus()) return
  try {
    const reg = await registration()
    await reg.showNotification(title, { body, tag: tag || undefined, renotify: Boolean(tag), icon: '/favicon.png', data: { open } })
  } catch {
    try { const n = new Notification(title, { body, tag: tag || undefined }); n.onclick = () => { window.focus(); if (open) window.dispatchEvent(new CustomEvent('vx-open', { detail: open })) } } catch { /* ignore */ }
  }
}

// Clicks on notifications → 'vx-open' events (from the helper, or ?open= on a fresh tab).
let _wired = false
export function wireNotificationClicks() {
  if (_wired || !notifySupported()) return
  _wired = true
  navigator.serviceWorker.addEventListener('message', (e) => {
    if (e.data?.type === 'vx-open') window.dispatchEvent(new CustomEvent('vx-open', { detail: e.data.open }))
  })
  const u = new URL(location.href)
  const open = u.searchParams.get('open')
  if (open) {
    u.searchParams.delete('open')
    history.replaceState(null, '', u.pathname + (u.search || '') + u.hash)
    setTimeout(() => window.dispatchEvent(new CustomEvent('vx-open', { detail: open })), 1200)   // after the page has drawn
  }
}
