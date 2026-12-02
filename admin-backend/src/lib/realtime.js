// ============================================================
// In-process SSE event bus for the telecaller console.
// admin-crm-api runs as a SINGLE pm2 fork, so an in-memory bus is correct: the
// Smartflo webhook handler and the SSE sockets live in the same process. If the
// app is ever scaled to >1 instance, move fan-out to Postgres LISTEN/NOTIFY.
//
// Channels are keyed by users.id (a caller may have several tabs = a Set of res).
// Server->client only; every client->server action is an ordinary HTTP POST.
// ============================================================
import crypto from 'node:crypto'

const conns = new Map()   // key -> Set<res>
const buffers = new Map() // key -> { seq, events: [{id,event,data}] }  (Last-Event-ID replay)
const tickets = new Map() // ticket -> { userId, exp }
const RING = 50
const ADMIN_KEY = '__admin__'

function bufFor(key) {
  let b = buffers.get(key)
  if (!b) { b = { seq: 0, events: [] }; buffers.set(key, b) }
  return b
}
function frame({ id, event, data }) {
  return `id: ${id}\nevent: ${event}\ndata: ${JSON.stringify(data)}\n\n`
}

// ---- pub/sub ----
function emit(key, event, data) {
  const b = bufFor(key)
  const id = ++b.seq
  const rec = { id, event, data }
  b.events.push(rec)
  if (b.events.length > RING) b.events.shift()
  const set = conns.get(key)
  if (set) {
    const f = frame(rec)
    for (const res of [...set]) {
      try { res.write(f) } catch { unsubscribe(key, res) }
    }
  }
  return id
}
export function publish(userId, event, data = {}) { return emit(String(userId), event, data) }
export function publishAdmin(event, data = {}) { return emit(ADMIN_KEY, event, data) }

export function subscribe(key, res, lastEventId) {
  key = String(key)
  let set = conns.get(key)
  if (!set) { set = new Set(); conns.set(key, set) }
  set.add(res)
  if (lastEventId != null && lastEventId !== '') {
    const since = Number(lastEventId)
    if (Number.isFinite(since)) {
      for (const ev of bufFor(key).events) {
        if (ev.id > since) { try { res.write(frame(ev)) } catch { /* dropped */ } }
      }
    }
  }
}
export function unsubscribe(key, res) {
  key = String(key)
  const set = conns.get(key)
  if (set) { set.delete(res); if (!set.size) conns.delete(key) }
}

// ---- single-use SSE tickets (keep the staff token out of the events URL/logs) ----
export function issueTicket(userId, ttlMs = 60000) {
  const ticket = crypto.randomBytes(18).toString('hex')
  tickets.set(ticket, { userId, exp: Date.now() + ttlMs })
  return { ticket, ttlMs }
}
export function redeemTicket(ticket) {
  const t = tickets.get(String(ticket || ''))
  if (!t) return null
  tickets.delete(String(ticket)) // single-use
  return t.exp >= Date.now() ? t.userId : null
}

// ---- the SSE endpoint handler (mounted OUTSIDE the Bearer-auth router in index.js,
// because EventSource can't send an Authorization header — it authenticates via ?ticket) ----
export function callerEventsHandler(req, res) {
  const url = new URL(req.url, 'http://x')
  const userId = redeemTicket(url.searchParams.get('ticket'))
  if (!userId) { res.writeHead(401).end('invalid ticket'); return }

  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no', // tell nginx not to buffer this stream
  })
  res.write('retry: 3000\n\n') // client reconnect backoff hint
  res.write(frame({ id: 0, event: 'hello', data: { serverNow: Date.now(), userId } }))

  const lastEventId = req.headers['last-event-id']
  subscribe(userId, res, lastEventId)
  req.on('close', () => unsubscribe(userId, res))
}

// ---- heartbeat: keep proxies from closing idle SSE connections ----
const hb = setInterval(() => {
  for (const set of conns.values()) {
    for (const res of [...set]) {
      try { res.write(':ping\n\n') } catch { /* cleaned on next emit */ }
    }
  }
}, 20000)
hb.unref?.()
