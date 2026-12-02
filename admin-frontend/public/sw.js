// VSL notifications helper (service worker) — 2026-11-18.
// Chrome keeps this running in the background, so a push from the server shows as a
// system notification even when every VSL tab is closed. If the app is open and in
// front of you, it stays quiet (the app already shows the news on screen).
// Clicking a notification brings the app forward — or opens it — on the right page.
self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()))

self.addEventListener('push', (event) => {
  let d = {}
  try { d = event.data ? event.data.json() : {} } catch { d = { title: 'VSL', body: event.data ? event.data.text() : '' } }
  event.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
    // Already looking at the app → stay quiet — except a lead's WhatsApp reply (tag "wa-…"), which always
    // shows: it is urgent, and the setter may be busy on another screen of the app (2026-11-27).
    const urgent = String(d.tag || '').startsWith('wa-')
    if (!urgent && wins.some((w) => w.visibilityState === 'visible' && w.focused)) return
    await self.registration.showNotification(d.title || 'VSL', {
      body: d.body || '',
      tag: d.tag || undefined,
      renotify: Boolean(d.tag),
      icon: '/favicon.png',
      badge: '/favicon.png',
      data: { open: d.open || '' },
    })
  })())
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const open = event.notification.data?.open || ''
  event.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
    const win = wins.find((w) => new URL(w.url).origin === self.location.origin)
    if (win) {
      await win.focus()
      if (open) win.postMessage({ type: 'vx-open', open })
      return
    }
    await self.clients.openWindow(open ? `/?open=${encodeURIComponent(open)}` : '/')
  })())
})
