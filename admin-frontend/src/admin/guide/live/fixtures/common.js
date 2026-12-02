// Sample data shared by every role's demo. All names, phones and numbers are made up.

// ---- Query: a small in-memory ticket store, so typing in the demo chat works ----
const now = Date.now()
const ago = (min) => new Date(now - min * 60000).toISOString()
const Q = [
  { id: '12', author_id: 1, author_name: 'Demo User', author_role: 'telecaller', subject: 'Call button not working on the Assigned page',
    status: 'resolved', created_at: ago(60 * 26), resolved_at: ago(60 * 20), resolved_by: 'Arun Dev', closed_at: null, closed_by: '', last_msg_at: ago(60 * 20), dev_unread: 0, user_unread: 0 },
  { id: '15', author_id: 2, author_name: 'Kavya Example', author_role: 'health_coach', subject: 'Payment link shows the wrong amount',
    status: 'open', created_at: ago(35), resolved_at: null, resolved_by: '', closed_at: null, closed_by: '', last_msg_at: ago(12), dev_unread: 2, user_unread: 0 },
  { id: '9', author_id: 3, author_name: 'Selvi Sample', author_role: 'manager', subject: 'Export CSV on Leads is slow',
    status: 'closed', created_at: ago(60 * 72), resolved_at: ago(60 * 60), resolved_by: 'Arun Dev', closed_at: ago(60 * 59), closed_by: 'Arun Dev', last_msg_at: ago(60 * 59), dev_unread: 0, user_unread: 0 },
]
let nextMsg = 100
const M = [
  { id: '1', query_id: '12', sender: 'user', sender_name: 'Demo User', body: 'Call button not working on the Assigned page', created_at: ago(60 * 26) },
  { id: '2', query_id: '12', sender: 'developer', sender_name: 'Arun Dev', body: 'Thanks — the dialer was paused for your account. Fixed now, please try again.', created_at: ago(60 * 21) },
  { id: '3', query_id: '12', sender: 'system', sender_name: 'Arun Dev', body: 'Marked resolved by Arun Dev', created_at: ago(60 * 20) },
  { id: '4', query_id: '15', sender: 'user', sender_name: 'Kavya Example', body: 'Payment link shows the wrong amount', created_at: ago(35) },
  { id: '5', query_id: '15', sender: 'user', sender_name: 'Kavya Example', body: 'It says ₹50 but the plan is ₹199.', created_at: ago(12) },
  { id: '6', query_id: '9', sender: 'user', sender_name: 'Selvi Sample', body: 'Export CSV on Leads is slow', created_at: ago(60 * 72) },
  { id: '7', query_id: '9', sender: 'developer', sender_name: 'Arun Dev', body: 'Sped it up — it now takes a few seconds.', created_at: ago(60 * 61) },
  { id: '8', query_id: '9', sender: 'system', sender_name: 'Arun Dev', body: 'Marked resolved by Arun Dev', created_at: ago(60 * 60) },
  { id: '9', query_id: '9', sender: 'system', sender_name: 'Arun Dev', body: 'Closed by Arun Dev', created_at: ago(60 * 59) },
]
const MY_ID = 1 // the demo user's own queries are author 1
const msg = (query_id, sender, sender_name, body) => {
  const m = { id: String(nextMsg++), query_id: String(query_id), sender, sender_name, body, created_at: new Date().toISOString() }
  M.push(m)
  return m
}
const counts = () => ({ open: Q.filter((q) => q.status === 'open').length, resolved: Q.filter((q) => q.status === 'resolved').length,
  closed: Q.filter((q) => q.status === 'closed').length, all: Q.length })
function myQueries() {
  const mine = Q.filter((q) => q.author_id === MY_ID).sort((a, b) => b.created_at.localeCompare(a.created_at))
  const ids = new Set(mine.map((q) => q.id))
  return { queries: mine, messages: M.filter((m) => ids.has(m.query_id)) }
}
// Files sent in the demo stay in memory, served back by GET /queries/files/:id.
const FILES = new Map()
let nextFile = 500
const fields = (body) => (typeof FormData !== 'undefined' && body instanceof FormData
  ? { body: body.get('body') || '', queryId: body.get('queryId'), newQuery: body.get('newQuery') === '1', files: body.getAll('files') }
  : { body: body?.body || '', queryId: body?.queryId, newQuery: !!body?.newQuery, files: [] })
const keepFiles = (files) => files.map((f) => {
  const id = nextFile++
  FILES.set(String(id), f)
  const mime = f.type || 'application/octet-stream'
  return { id, name: f.name || 'file', mime, size: f.size, kind: /^image\//.test(mime) ? 'image' : /^audio\//.test(mime) ? 'audio' : /^video\//.test(mime) ? 'video' : 'file' }
})
function sendMine({ body: raw }) {
  const body = fields(raw)
  const text = String(body.body || '').trim()
  const atts = keepFiles(body.files)
  const latest = Q.filter((q) => q.author_id === MY_ID).sort((a, b) => b.created_at.localeCompare(a.created_at))[0]
  let q = body.newQuery ? null
    : body.queryId ? Q.find((x) => x.id === String(body.queryId) && x.author_id === MY_ID)
      : latest && latest.status !== 'closed' ? latest : null
  if (q && q.status === 'closed') return { __status: 409, body: { error: 'This query is closed — start a new query' } }
  if (q && q.status === 'resolved') { q.status = 'open'; msg(q.id, 'system', 'Demo User', 'Reopened by Demo User') }
  const created = !q
  if (!q) {
    q = { id: String(20 + Q.length), author_id: MY_ID, author_name: 'Demo User', author_role: 'telecaller', subject: (text.split('\n')[0] || (atts[0]?.kind === 'audio' ? '🎤 Voice message' : atts.length ? `📎 ${atts[0].name}` : '')).slice(0, 140),
      status: 'open', created_at: new Date().toISOString(), resolved_at: null, resolved_by: '', closed_at: null, closed_by: '', dev_unread: 0, user_unread: 0 }
    Q.push(q)
  }
  q.last_msg_at = new Date().toISOString()
  q.dev_unread += 1
  const m = msg(q.id, 'user', 'Demo User', text)
  m.attachments = atts
  return { ok: true, created, queryId: q.id, message: m }
}
function deskList({ query }) {
  const s = query?.status || ''
  const term = String(query?.q || '').toLowerCase().replace('#', '')
  const rows = Q.filter((q) => (!s || q.status === s)
    && (!term || q.author_name.toLowerCase().includes(term) || q.subject.toLowerCase().includes(term) || q.id === term))
    .map((q) => {
      const ms = M.filter((m) => m.query_id === q.id && m.sender !== 'system')
      return { ...q, msg_count: ms.length, last_body: ms[ms.length - 1]?.body || '' }
    })
    .sort((a, b) => (b.status === 'open') - (a.status === 'open') || b.last_msg_at.localeCompare(a.last_msg_at))
  return { queries: rows, counts: counts(), unread: Q.reduce((n, q) => n + q.dev_unread, 0) }
}
function deskThread({ m }) {
  const q = Q.find((x) => x.id === m[1])
  if (!q) return { query: null, messages: [] }
  q.dev_unread = 0
  return { query: q, messages: M.filter((x) => x.query_id === q.id) }
}
function deskReply({ m, body: raw }) {
  const body = fields(raw)
  const q = Q.find((x) => x.id === m[1])
  q.last_msg_at = new Date().toISOString()
  const out = msg(q.id, 'developer', 'Demo Admin', String(body.body || '').trim())
  out.attachments = keepFiles(body.files)
  return { ok: true, message: out }
}
function deskStatus({ m, body }) {
  const q = Q.find((x) => x.id === m[1])
  const s = body?.status
  q.status = s
  if (s === 'resolved') { q.resolved_at = new Date().toISOString(); q.resolved_by = 'Demo Admin'; q.closed_by = '' }
  if (s === 'closed') { q.closed_at = new Date().toISOString(); q.closed_by = 'Demo Admin'; q.resolved_by = q.resolved_by || 'Demo Admin' }
  if (s === 'open') { q.resolved_by = ''; q.closed_by = '' }
  msg(q.id, 'system', 'Demo Admin', s === 'resolved' ? 'Marked resolved by Demo Admin' : s === 'closed' ? 'Closed by Demo Admin' : 'Reopened by Demo Admin')
  return { ok: true, query: q }
}

// Office holidays (Holidays button on the admin's attendance sheet) — kept in
// memory for the demo, shared by every role's calendar.
const HOL_NOW = new Date()
const holIso = (d) => `${HOL_NOW.getFullYear()}-${String(HOL_NOW.getMonth() + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`
let HOLIDAYS = { [holIso(7)]: 'Demo festival', [holIso(8)]: 'Demo festival', [holIso(9)]: '' }

export default [
  { method: 'GET', path: /^\/holidays$/, data: () => ({ holidays: { ...HOLIDAYS } }) },
  { method: 'POST', path: /^\/holidays$/, data: ({ body }) => { HOLIDAYS = { ...(body?.holidays || {}) }; return { ok: true, holidays: { ...HOLIDAYS } } } },
  { method: 'POST', path: /^\/audit/, data: { ok: true } },
  { method: 'GET', path: /^\/queries\/mine\/unread$/, data: { unread: 0 } },
  { method: 'GET', path: /^\/queries\/mine$/, data: myQueries },
  { method: 'POST', path: /^\/queries\/mine$/, data: sendMine },
  { method: 'GET', path: /^\/queries$/, data: deskList },
  { method: 'GET', path: /^\/queries\/(\d+)$/, data: deskThread },
  { method: 'POST', path: /^\/queries\/(\d+)\/reply$/, data: deskReply },
  { method: 'POST', path: /^\/queries\/(\d+)\/status$/, data: deskStatus },
  { method: 'GET', path: /^\/queries\/files\/(\d+)$/, data: ({ m }) => FILES.get(m[1]) || { __status: 404, body: { error: 'not found' } } },
]
