/* ==========================================================================
   GUIDE DEMO SANDBOX — runs inside the demo <iframe> (guide-demo.html) BEFORE
   the app loads, so the real app can play with sample data and nothing else:

   - storage: localStorage/sessionStorage are in-memory for this frame only, so
     a demo never reads or overwrites the viewer's saved filters, tabs or token;
   - network: every /api/admin and /af call is answered by mockApi (sample
     data); anything else fails. XHR, WebSocket and EventSource never connect,
     so a demo cannot send, save or call anything real;
   - page: confirm/alert/open are inert, media never plays, and focus /
     scrollIntoView never scroll the guide page around the frame.
   ========================================================================== */
import { mockApi } from './mockApi.js'

const params = new URLSearchParams(location.search)
export const DEMO = window.__GUIDE_DEMO__ || {
  role: params.get('role') || 'admin',     // admin | setter | hc
  screen: params.get('screen') || '',
}

// ---- storage ---------------------------------------------------------------
function memStorage(seed = {}) {
  const m = new Map(Object.entries(seed))
  return {
    getItem: (k) => (m.has(String(k)) ? m.get(String(k)) : null),
    setItem: (k, v) => { m.set(String(k), String(v)) },
    removeItem: (k) => { m.delete(String(k)) },
    clear: () => m.clear(),
    key: (i) => [...m.keys()][i] ?? null,
    get length() { return m.size },
  }
}
const local = memStorage({
  vsl_admin_token: 'guide-demo',
  vsl_admin_role: DEMO.role === 'admin' ? 'admin' : 'staff',
  vsl_admin_funnel: 'all',
})
for (const [name, store] of [['localStorage', local], ['sessionStorage', memStorage()]]) {
  try { Object.defineProperty(window, name, { configurable: true, get: () => store }) } catch { /* ignore */ }
}

// ---- network ---------------------------------------------------------------
const json = (data, status = 200) => new Response(JSON.stringify(data ?? null), { status, headers: { 'Content-Type': 'application/json' } })
window.fetch = async (input, init = {}) => {
  const href = typeof input === 'string' ? input : input?.url
  const url = new URL(href, location.origin)
  const method = String(init.method || input?.method || 'GET').toUpperCase()
  let body = init.body
  if (typeof body === 'string') { try { body = JSON.parse(body) } catch { /* keep text */ } }
  const isApi = url.pathname.startsWith('/api/admin') || url.pathname.startsWith('/af')
  if (!isApi) return new Response('', { status: 404 })
  const path = url.pathname.replace(/^\/api\/admin/, '') || '/'
  // query keeps ?funnel= so sample data can react to the funnel picker.
  const out = await mockApi(DEMO.role, method, path, Object.fromEntries(url.searchParams), body, url.pathname.startsWith('/af'))
  await new Promise((r) => setTimeout(r, 120)) // a touch of latency, like the real thing
  if (out instanceof Blob) return new Response(out, { status: 200, headers: { 'Content-Type': out.type || 'application/octet-stream' } })
  return out && out.__status ? json(out.body, out.__status) : json(out)
}
class DeadXHR {
  constructor() { this.readyState = 0; this.status = 0; this.upload = { addEventListener() {} } }
  open() {} setRequestHeader() {} abort() {} addEventListener() {}
  send() { setTimeout(() => { this.readyState = 4; this.onerror?.(new Event('error')); this.onloadend?.() }, 50) }
}
window.XMLHttpRequest = DeadXHR
window.WebSocket = class { constructor() { this.readyState = 3; setTimeout(() => this.onclose?.({ code: 1006 }), 50) } send() {} close() {} addEventListener() {} removeEventListener() {} }
window.EventSource = class { constructor() { this.readyState = 2 } close() {} addEventListener() {} removeEventListener() {} }

// ---- page ------------------------------------------------------------------
window.confirm = () => false   // a demo never confirms a destructive action
window.alert = () => {}
window.open = () => null
try { HTMLMediaElement.prototype.play = function play() { return Promise.resolve() } } catch { /* ignore */ }
try { if (navigator.mediaDevices) navigator.mediaDevices.getUserMedia = () => Promise.reject(new Error('demo')) } catch { /* ignore */ }
// Never scroll the guide page (the parent document) from inside the frame.
const nativeFocus = HTMLElement.prototype.focus
HTMLElement.prototype.focus = function focus(opts) { return nativeFocus.call(this, { ...(opts || {}), preventScroll: true }) }
Element.prototype.scrollIntoView = function scrollIntoView() {
  // Scroll only this frame's own scroll boxes so the element is visible.
  let box = this.parentElement
  while (box && box !== document.documentElement) {
    const oy = getComputedStyle(box).overflowY
    if ((oy === 'auto' || oy === 'scroll') && box.scrollHeight > box.clientHeight) {
      const r = this.getBoundingClientRect(); const b = box.getBoundingClientRect()
      if (r.top < b.top) box.scrollTop -= b.top - r.top
      else if (r.bottom > b.bottom) box.scrollTop += r.bottom - b.bottom
    }
    box = box.parentElement
  }
}
