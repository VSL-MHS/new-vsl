const BASE = import.meta.env.VITE_API_URL || ''
const TOKEN_KEY = 'vsl_admin_token'
const ROLE_KEY = 'vsl_admin_role'
const FUNNEL_KEY = 'vsl_admin_funnel'

// ACT AS: Sales → Setter / Health Coach loads this app in a frame at ?actAs=<id>.
// Every request from that frame carries X-Act-As, so the server answers as that
// setter / coach. The frame shares the admin's saved sign-in, so it must never
// change or clear it.
const ACT_AS = (() => {
  try { const v = new URLSearchParams(window.location.search).get('actAs') || ''; return /^\d+(,\d+)*$/.test(v) ? v : '' } catch { return '' }
})()
export const actingAs = () => ACT_AS
// Which console the frame shows: 'hc' (Sales → Health Coach) or 'setter'.
const ACT_KIND = (() => { try { return new URLSearchParams(window.location.search).get('actKind') === 'hc' ? 'hc' : 'setter' } catch { return 'setter' } })()
export const actingKind = () => ACT_KIND
// The frame hides Logout and the like (see html.is-actas in vsl-theme.css).
if (ACT_AS) try { document.documentElement.classList.add('is-actas') } catch { /* no DOM */ }
// The admin's own Sales → Setter page (no frame) asks "as these setters" one
// request at a time: viewAsApi(ids).callerQueue(…) sets VIEW_AS only while the
// call starts — req() reads the header synchronously before its first await —
// so nothing else on the admin page is ever sent as a setter. The server keeps
// these requests view only, like the frame.
let VIEW_AS = ''
const actHdr = () => { const v = VIEW_AS || ACT_AS; return v ? { 'X-Act-As': v } : {} }
export function viewAsApi(ids) {
  const v = String(ids || '')
  return new Proxy({}, {
    get: (_, k) => (...args) => {
      const prev = VIEW_AS
      VIEW_AS = v
      try { return adminApi[k](...args) } finally { VIEW_AS = prev }
    },
  })
}

export const getToken = () => localStorage.getItem(TOKEN_KEY) || ''
export const setToken = (t) => { if (!ACT_AS) localStorage.setItem(TOKEN_KEY, t) }
export const getRole = () => localStorage.getItem(ROLE_KEY) || ''
export const setRole = (r) => { if (!ACT_AS) localStorage.setItem(ROLE_KEY, r) }
export const clearToken = () => { if (ACT_AS) return; localStorage.removeItem(TOKEN_KEY); localStorage.removeItem(ROLE_KEY) }

// Which funnel the admin is viewing: all | paid | free | 50 | 199. ₹50/₹199 are
// the two price tiers of the paid funnel (told apart server-side by landing
// page). Appended to every request so leads/stats/etc. are scoped to it; the
// non-lead endpoints (slots/settings) safely treat 50/199 as 'paid'.
const FUNNEL_VALUES = ['all', 'paid', 'free', '50', '50-organic', '199', '199-mnj', 'spl-webinar']
export const getAdminFunnel = () => localStorage.getItem(FUNNEL_KEY) || 'paid'
export const setAdminFunnel = (f) => localStorage.setItem(FUNNEL_KEY, FUNNEL_VALUES.includes(f) ? f : 'paid')
// Append the current funnel — unless the path already specifies one (so an
// explicit override like ?funnel=all wins).
const withFunnel = (path) =>
  /[?&]funnel=/.test(path) ? path : `${path}${path.includes('?') ? '&' : '?'}funnel=${getAdminFunnel()}`

async function req(path, options = {}) {
  const res = await fetch(`${BASE}/api/admin${withFunnel(path)}`, {
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${getToken()}`, ...actHdr(),
      ...(options.headers || {}),
    },
    ...options,
  })
  if (res.status === 401) {
    const e = new Error('unauthorized')
    e.code = 401
    throw e
  }
  if (!res.ok) {
    const body = await res.json().catch(() => ({}))
    const e = new Error(body?.error || 'request failed')
    // Keep the status + whole body on the error so a caller can react to a
    // specific code (e.g. appointment_hour_full carries its cap and count).
    e.status = res.status
    e.body = body
    // 429 is a hard "stop asking" signal, not a random blip — surface how long
    // the server wants us to wait (falls back to 30s if it didn't say) so a
    // caller's retry logic can back off properly instead of hammering the same
    // limiter again a second later and digging the lockout in deeper.
    if (res.status === 429) {
      const ra = Number(res.headers.get('retry-after'))
      e.retryAfterMs = (Number.isFinite(ra) && ra > 0 ? ra : 30) * 1000
    }
    throw e
  }
  return res.status === 204 ? null : res.json()
}

// multipart POST (file uploads) — no JSON content-type, browser sets boundary
async function postForm(path, formData) {
  const res = await fetch(`${BASE}/api/admin${withFunnel(path)}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${getToken()}`, ...actHdr() },
    body: formData,
  })
  if (!res.ok) throw new Error((await res.json().catch(() => ({})))?.error || 'upload failed')
  return res.json()
}

// multipart POST with upload-progress (XHR exposes upload.onprogress; fetch can't)
function postFormProgress(path, formData, onProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open('POST', `${BASE}/api/admin${withFunnel(path)}`)
    xhr.setRequestHeader('Authorization', `Bearer ${getToken()}`)
    if (ACT_AS) xhr.setRequestHeader('X-Act-As', ACT_AS)
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable && onProgress) onProgress(Math.round((e.loaded / e.total) * 100))
    }
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        try { resolve(JSON.parse(xhr.responseText || '{}')) } catch { resolve({}) }
      } else {
        let msg = 'upload failed'
        try { msg = JSON.parse(xhr.responseText).error || msg } catch { /* ignore */ }
        reject(new Error(msg))
      }
    }
    xhr.onerror = () => reject(new Error('network error'))
    xhr.send(formData)
  })
}

// Shared in-flight promise for adminApi.me() — see the de-dupe comment below.
let meInFlight = null

// Sales Board picks for the Audience insights cards (see setterDemographics).
const boardQs = (b) => {
  if (!b) return ''
  const p = new URLSearchParams({ board: '1' })
  if (b.basis) p.set('basis', b.basis)
  if (b.funnel && b.funnel !== 'all') p.set('bfunnel', Array.isArray(b.funnel) ? b.funnel.join(',') : b.funnel)
  if (b.level && b.level.length) p.set('blevel', Array.isArray(b.level) ? b.level.join(',') : b.level)
  if (b.pay && b.pay !== 'all') p.set('bpay', b.pay)
  return `&${p.toString()}`
}
// ---- Ad Farmer, native pages (rebuild phase 3, 2026-11-26) ----
// Ad Farmer's API sits at /af/api on the same backend and takes the same login.
// The funnel is the one picked in Ad Farmer's own funnel switcher (same key).
export const afFunnel = () => { try { return localStorage.getItem('adfarmer.funnel') || 'main' } catch { return 'main' } }
async function afReq(path, options = {}, { funnel = true } = {}) {
  const f = funnel ? afFunnel() : 'main'
  const sep = path.includes('?') ? '&' : '?'
  const res = await fetch(`${BASE}/af/api${path}${f && f !== 'main' ? `${sep}funnel=${encodeURIComponent(f)}` : ''}`, {
    ...options,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${getToken()}`, ...(options.headers || {}) },
  })
  if (!res.ok) {
    const body = await res.json().catch(() => ({}))
    const e = new Error(body?.error || 'request failed'); e.status = res.status; e.body = body
    throw e
  }
  return res.json()
}
export const afApi = {
  // Figures worked out on the server with Ad Farmer's own code (adfarmer/figures.js).
  figures: (name, params = {}) => afReq(`/figures/${name}?${new URLSearchParams(params)}`),
  // Like the old Sheet tab: backups / restore always act on the main register (no funnel).
  /* One small change to Ad Farmer's register (rebuild phase 3): load it, apply `edit`
     (a pure function from Ad Farmer's own lib — addIgnored, removeIgnored, applyBackfill …),
     save it carrying the version it was read at. If somebody saved in between, the server
     answers 409; the change is then re-applied to the newer register (up to 3 tries), so
     nobody's edit is lost and none is applied twice. Tells the old app to reload its copy. */
  editRegister: async (edit) => {
    for (let attempt = 0; attempt < 3; attempt++) {
      const doc = await afReq('/data')
      const next = edit(doc)
      if (!next || next === doc) return doc
      try {
        const r = await afReq('/data', { method: 'PUT', body: JSON.stringify({ ...next, rev: doc.rev }) })
        try { window.dispatchEvent(new CustomEvent('af:register-changed', { detail: { rev: r?.rev } })) } catch { /* no window */ }
        return { ...next, rev: r?.rev ?? doc.rev }
      } catch (e) {
        if (e.status === 409 && e.body?.stale && attempt < 2) continue
        throw e
      }
    }
    return null
  },
  // Whether Meta is connected for this funnel (the play buttons only show when it is).
  // The register itself (Creative edits it in place: names, codes, ideas).
  register: () => afReq('/data'),
  metaStatus: () => afReq('/spend/meta'),
  // Re-read spend from Meta now (Results' "Re-read the full history" link). The server saves it.
  pullMeta: ({ full = false } = {}) => afReq(`/spend/meta${full ? '?full=1' : ''}`, { method: 'POST' }),
  backups: () => afReq('/backups', {}, { funnel: false }),
  restore: (key, day) => afReq('/restore', { method: 'POST', body: JSON.stringify({ key, day }) }, { funnel: false }),
}

export const adminApi = {
  // Audit Logs — who did what, and when (super admin, or anyone granted the Audit Logs page).
  auditLogs: (params = {}) => req(`/audit-logs?${new URLSearchParams(params)}`),
  auditFacets: () => req('/audit-logs/facets'),
  // Developer → Cron Jobs: the admin server's background jobs + their last runs.
  cronJobs: () => req('/cron-jobs'),
  // Sales → Organic: the ORGANIC dashboard's Google Sheet data. `since` = the ver the
  // page already shows → { same: true } when the sheet hasn't changed.
  // Sales → Audit (2026-11-25): setter call recordings + coach 1:1 videos.
  auditSetterCalls: ({ q = '', offset = 0, limit = 50 } = {}) =>
    req(`/call-audit/setter?${new URLSearchParams({ q, offset: String(offset), limit: String(limit) })}`),
  auditSetterCall: (id) => req(`/call-audit/setter/${encodeURIComponent(id)}`),
  auditHcVideos: ({ q = '', offset = 0, limit = 50 } = {}) =>
    req(`/call-audit/hc?${new URLSearchParams({ q, offset: String(offset), limit: String(limit) })}`),
  auditHcVideo: (id) => req(`/call-audit/hc/${encodeURIComponent(id)}`),
  // Sales → Paid Leads (2026-11-30): L1 / L2 paid sheets, one row per person → { rows, total, counts, sheets }.
  paidLeads: ({ q = '', level = 'all', page = 1, size = 50 } = {}) =>
    req(`/paid-leads?${new URLSearchParams({ q, level, page: String(page), size: String(size) })}`),
  organic: (since) => req(`/organic${since ? `?${new URLSearchParams({ since })}` : ''}`),
  // Marketing → WhatsApp Retargeting (2026-11-27): flow boards (server file), DoubleTick templates, send log.
  waBoards: () => req('/wa-retarget/boards'),
  waBoardsSave: (boards) => req('/wa-retarget/boards', { method: 'PUT', body: JSON.stringify({ boards }) }),
  waTemplates: (fresh = false) => req(`/wa-retarget/templates${fresh ? '?fresh=1' : ''}`),
  waSends: () => req('/wa-retarget/sends'),
  waPeople: () => req('/wa-retarget/people'),
  // Marketing → Meta Retargeting (2026-11-30): Cancelled / Not converted leads unchanged for `days` days.
  metaRetargeting: ({ kind = 'all', q = '', page = 1, size = 50, days = 15 } = {}) =>
    req(`/meta-retargeting?${new URLSearchParams({ kind, q, page: String(page), size: String(size), days: String(days) })}`),
  // …every matching lead at once, for the page's Export CSV (recorded in Audit Logs as a download).
  metaRetargetingExport: ({ kind = 'all', q = '', days = 15 } = {}) =>
    req(`/meta-retargeting/export?${new URLSearchParams({ kind, q, days: String(days) })}`),
  // Marketing → Retargeting (2026-12-03): uploaded INACTIVE leads — their own table, in no lead count.
  inactiveLeads: ({ q = '', page = 1, size = 50 } = {}) =>
    req(`/inactive-leads?${new URLSearchParams({ q, page: String(page), size: String(size) })}`),
  inactiveLeadsExport: ({ q = '' } = {}) => req(`/inactive-leads/export?${new URLSearchParams({ q })}`),
  uploadInactiveLeads: (file, onProgress) => {
    const fd = new FormData()
    fd.append('file', file)
    return postFormProgress('/inactive-leads/upload', fd, onProgress)
  },
  // The signed-in setter's own WhatsApp reply alerts (bell list).
  myWaReplies: () => req('/wa-retarget/my-replies'),
  // REAL WhatsApp send of a board's start template to the typed test numbers.
  waTest: (body) => req('/wa-retarget/test', { method: 'POST', body: JSON.stringify(body) }),
  // RB Module → VSL Funnel live rows (routes/rb-vsl.js); empty from/to = all time.
  rbVsl: ({ from = '', to = '' } = {}) => req(`/rb-vsl?${new URLSearchParams({ from, to })}`),
  rbVslLeaderboard: ({ from = '', to = '' } = {}) => req(`/rb-vsl/leaderboard?${new URLSearchParams({ from, to })}`),
  // Accounts + Operations (TagMango copy, routes/tagmango-pages.js).
  tmStatus: () => req('/tagmango/status'),
  tmSync: () => req('/tagmango/sync', { method: 'POST' }),
  accounts: ({ from = '', to = '' } = {}) => req(`/accounts?${new URLSearchParams({ from, to })}`),
  accountPayments: ({ from = '', to = '' } = {}) => req(`/accounts/payments?${new URLSearchParams({ from, to })}`),
  accountCheck: (body) => req('/accounts/check', { method: 'POST', body: JSON.stringify(body) }),
  operations: () => req('/operations'),
  // Students table, one page (2026-11-23) → { rows, total, all, batches, coaches, today, sync }.
  operationsPage: (f = {}) => req(`/operations?${new URLSearchParams(Object.entries(f).filter(([, v]) => v !== '' && v != null).map(([k, v]) => [k, String(v)]))}`),
  opsStudent: (tail) => req(`/operations/student/${encodeURIComponent(tail)}`),
  // One job's run log (newest first) and one run with every lead it touched.
  cronJobRuns: (id, { limit = 100, changed = false } = {}) => req(`/cron-jobs/${encodeURIComponent(id)}/runs?limit=${limit}${changed ? '&changed=1' : ''}`),
  cronJobRun: (id, n) => req(`/cron-jobs/${encodeURIComponent(id)}/runs/${encodeURIComponent(n)}`),
  // Agent page → Setter Lead Logic Agent: its switch, Leads Logic set-up, and the leads it shared.
  // Agent page — HC Lead Assign Agent: settings + its decisions (from/to = IST days).
  // (Production's calls, brought back 2026-11-16.)
  hcAgent: ({ from = '', to = '' } = {}) => {
    const p = new URLSearchParams()
    if (from) p.set('from', from)
    if (to) p.set('to', to)
    return req(`/agents/hc${p.toString() ? `?${p}` : ''}`)
  },
  hcAgentSave: (patch) => req('/agents/hc', { method: 'PUT', body: JSON.stringify(patch) }),
  hcAgentRun: () => req('/agents/hc/run', { method: 'POST', body: '{}' }),
  // log=0: the shared-leads table reads its own pages from /agents/setter/log.
  setterAgent: (days = 7) => req(`/agents/setter?days=${days}&log=0`),
  setterAgentLog: ({ days = 7, offset = 0, limit = 50, q = '', setter = 'all', source = 'all' } = {}) => req(`/agents/setter/log?${new URLSearchParams({
    days, offset, limit, q, setter: setter === 'all' ? '' : setter, source: source === 'all' ? '' : source })}`),
  setterAgentSave: (on) => req('/agents/setter', { method: 'PUT', body: JSON.stringify({ on }) }),
  // Its set-up: which setters take part + the payment states each one takes (shares nothing by itself).
  // callerFunnels: { id: [funnel keys] } — [] = every funnel (Leads Logic funnels, 2026-12-02). Omitted = keep the saved ones.
  setterAgentSetup: (callerIds, callerStates, callerFunnels) => req('/agents/setter/setup', { method: 'PUT', body: JSON.stringify({ callerIds, callerStates, ...(callerFunnels ? { callerFunnels } : {}) }) }),
  setterAgentUploads: (on) => req('/agents/setter/uploads', { method: 'PUT', body: JSON.stringify({ on }) }),
  // The browser tells the log what only it can see: opening a page, signing in as super admin, signing out.
  // Fire-and-forget - the log must never get in the way of the person using the app.
  // Team chat (routes/chat.js): one-to-one chats + groups for everyone signed in.
  chatPeople: () => req('/chat/people'),
  chatRooms: () => req('/chat/rooms'),
  chatUnread: () => req('/chat/unread'),
  chatDirect: (userId) => req('/chat/direct', { method: 'POST', body: JSON.stringify({ userId }) }),
  chatCreateGroup: (name, memberIds) => req('/chat/groups', { method: 'POST', body: JSON.stringify({ name, memberIds }) }),
  chatRoom: (id) => req(`/chat/rooms/${encodeURIComponent(id)}`),
  chatMessages: (id, before = null) => req(`/chat/rooms/${encodeURIComponent(id)}/messages${before ? `?before=${encodeURIComponent(before)}` : ''}`),
  chatSend: (id, body, files = []) => {
    if (!files.length) return req(`/chat/rooms/${encodeURIComponent(id)}/messages`, { method: 'POST', body: JSON.stringify({ body }) })
    const fd = new FormData()
    fd.append('body', body || '')
    files.forEach((f) => fd.append('files', f, f.name || 'file'))
    return postForm(`/chat/rooms/${encodeURIComponent(id)}/messages`, fd)
  },
  // Today's tag per person: Available / Not available / On leave / Half day / 2 hrs permission / Holiday.
  chatStatus: (ids) => req(`/chat/status?ids=${encodeURIComponent(ids.join(','))}`),
  // Live voice: a ticket for the chat live channel, and one set-up message to a person.
  chatTicket: () => req('/chat/rt-ticket', { method: 'POST' }),
  chatVoice: (uid, body) => req(`/chat/voice/${encodeURIComponent(uid)}`, { method: 'POST', body: JSON.stringify(body) }),
  chatRename: (id, name) => req(`/chat/rooms/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify({ name }) }),
  chatAddMembers: (id, userIds) => req(`/chat/rooms/${encodeURIComponent(id)}/members`, { method: 'POST', body: JSON.stringify({ userIds }) }),
  chatRemoveMember: (id, uid) => req(`/chat/rooms/${encodeURIComponent(id)}/members/${encodeURIComponent(uid)}`, { method: 'DELETE' }),
  chatSetAdmin: (id, uid, admin) => req(`/chat/rooms/${encodeURIComponent(id)}/admins/${encodeURIComponent(uid)}`, { method: 'POST', body: JSON.stringify({ admin }) }),
  chatFile: async (id) => {
    const res = await fetch(`${BASE}/api/admin/chat/files/${encodeURIComponent(id)}`, { headers: { Authorization: `Bearer ${getToken()}`, ...actHdr() } })
    if (!res.ok) throw new Error('could not load the file')
    return res.blob()
  },
  // Query — every user's own WhatsApp-style chat (/queries/mine) and the
  // developer's ticket list on Developer → Query (resolve / close / reopen).
  myQueries: () => req('/queries/mine'),
  myQueriesUnread: () => req('/queries/mine/unread'),
  // Words and/or files. queryId = the query that's open; newQuery = start a fresh one.
  sendQuery: (body, { files = [], queryId = null, newQuery = false } = {}) => {
    if (!files.length) return req('/queries/mine', { method: 'POST', body: JSON.stringify({ body, queryId, newQuery }) })
    const fd = new FormData()
    fd.append('body', body || '')
    if (queryId) fd.append('queryId', String(queryId))
    if (newQuery) fd.append('newQuery', '1')
    files.forEach((f) => fd.append('files', f, f.name || 'file'))
    return postForm('/queries/mine', fd)
  },
  // A query attachment's bytes (signed-in, owner/developer only) as a Blob.
  queryFile: async (id) => {
    const res = await fetch(`${BASE}/api/admin/queries/files/${encodeURIComponent(id)}`, { headers: { Authorization: `Bearer ${getToken()}`, ...actHdr() } })
    if (!res.ok) throw new Error('could not load the file')
    return res.blob()
  },
  queries: (params = {}) => req(`/queries?${new URLSearchParams(params)}`),
  queryThread: (id) => req(`/queries/${encodeURIComponent(id)}`),
  replyQuery: (id, body, files = []) => {
    if (!files.length) return req(`/queries/${encodeURIComponent(id)}/reply`, { method: 'POST', body: JSON.stringify({ body }) })
    const fd = new FormData()
    fd.append('body', body || '')
    files.forEach((f) => fd.append('files', f, f.name || 'file'))
    return postForm(`/queries/${encodeURIComponent(id)}/reply`, fd)
  },
  // Desktop / phone notifications (routes/push.js).
  pushKey: () => req('/push/key'),
  pushSubscribe: (subscription, origin) => req('/push/subscribe', { method: 'POST', body: JSON.stringify({ subscription, origin }) }),
  pushUnsubscribe: (endpoint) => req('/push/unsubscribe', { method: 'POST', body: JSON.stringify({ endpoint }) }),
  pushTest: () => req('/push/test', { method: 'POST' }),
  // Pay Support — a coach's "Send for verification" chat ⇄ Sales → Pay Support (routes/paysupport.js).
  paySupportSend: (d) => req('/pay-support', { method: 'POST', body: JSON.stringify(d) }),
  paySupportMine: (phone) => req(`/pay-support/mine?${new URLSearchParams({ phone })}`),
  paySupportList: (status = 'all') => req(`/pay-support?${new URLSearchParams({ status })}`),
  paySupportThread: (id) => req(`/pay-support/${encodeURIComponent(id)}`),
  paySupportMsg: (id, body, files = []) => {
    if (!files.length) return req(`/pay-support/${encodeURIComponent(id)}/messages`, { method: 'POST', body: JSON.stringify({ body }) })
    const fd = new FormData()
    fd.append('body', body || '')
    files.forEach((f) => fd.append('files', f, f.name || 'file'))
    return postForm(`/pay-support/${encodeURIComponent(id)}/messages`, fd)
  },
  // Approved / Denied under ONE verification card (its message id).
  paySupportDecide: (msgId, decision) => req(`/pay-support/messages/${encodeURIComponent(msgId)}/decision`, { method: 'POST', body: JSON.stringify({ decision }) }),
  paySupportLive: (id) => req(`/pay-support/${encodeURIComponent(id)}/live`, { method: 'POST' }).catch(() => null),
  paySupportClose: (id) => req(`/pay-support/${encodeURIComponent(id)}/close`, { method: 'POST' }).catch(() => null),
  // Sales Board "Live now": the coach's 1:1 form pings while open; open:false on close.
  // Google Meet for coach 1:1s (routes/meet.js): link per lead, recordings → S3.
  meetStatus: () => req('/meet/status'),
  meetAccount: (userId) => req(`/meet/accounts/${encodeURIComponent(userId)}`),
  meetAccountTest: (userId, email) => req(`/meet/accounts/${encodeURIComponent(userId)}/test`, { method: 'POST', body: JSON.stringify({ email }) }),
  meetAccountSave: (userId, email) => req(`/meet/accounts/${encodeURIComponent(userId)}`, { method: 'PUT', body: JSON.stringify({ email }) }),
  meetLead: (phone) => req(`/meet/lead/${encodeURIComponent(phone)}`),
  meetMakeLink: (phone) => req(`/meet/lead/${encodeURIComponent(phone)}/link`, { method: 'POST' }),
  meetOwnLink: (phone, url) => req(`/meet/lead/${encodeURIComponent(phone)}/own-link`, { method: 'POST', body: JSON.stringify({ url }) }),
  meetUnmatched: () => req('/meet/unmatched'),
  meetAssign: (id, phone) => req(`/meet/recordings/${encodeURIComponent(id)}/assign`, { method: 'POST', body: JSON.stringify({ phone }) }),
  meetIgnore: (id) => req(`/meet/recordings/${encodeURIComponent(id)}/ignore`, { method: 'POST' }),
  hcLive: (phone, open = true) => req('/hc-live', { method: 'POST', body: JSON.stringify({ phone, open }) }).catch(() => null),
  // Sales Board top cards: Live now + Follow-up overdue + Appointments overdue (as of now).
  salesTodayExtras: ({ funnel = 'all' } = {}) => req(`/sales-today-extras?${new URLSearchParams({ funnel })}`),
  paySupportFile: async (id) => {
    const res = await fetch(`${BASE}/api/admin/pay-support/files/${encodeURIComponent(id)}`, { headers: { Authorization: `Bearer ${getToken()}`, ...actHdr() } })
    if (!res.ok) throw new Error('could not load the file')
    return res.blob()
  },
  setQueryStatus: (id, status) => req(`/queries/${encodeURIComponent(id)}/status`, { method: 'POST', body: JSON.stringify({ status }) }),
  auditEvent: (type, page = '', module = '') => req('/audit-logs/event', { method: 'POST', body: JSON.stringify({ type, page, module }) }).catch(() => null),
  auditExport: async (params = {}) => {
    const res = await fetch(`${BASE}/api/admin/audit-logs/export?${new URLSearchParams(params)}`, { headers: { Authorization: `Bearer ${getToken()}`, ...actHdr() } })
    if (!res.ok) throw new Error('export failed')
    return res.blob()
  },
  // `email` is the login id; a phone number still works for legacy accounts
  // (the backend treats an identifier without "@" as a phone).
  login: (email, password) =>
    req('/login', { method: 'POST', body: JSON.stringify({ email, password }) }),
  // A dozen unrelated components each independently call this on their own
  // mount — sharing ONE in-flight request means a single page load costs the
  // rate limiter (and the network) one call instead of a dozen. Cleared as
  // soon as it settles, so it's a de-dupe window, not a stale cache.
  me: () => {
    if (!meInFlight) meInFlight = req('/me').finally(() => { meInFlight = null })
    return meInFlight
  },
  // Self-service profile (setter Profile page).
  updateMyProfile: (payload) => req('/me/profile', { method: 'POST', body: JSON.stringify(payload) }),
  changeMyPassword: (payload) => req('/me/password', { method: 'POST', body: JSON.stringify(payload) }),
  stats: () => req('/stats'),
  // Customer Metrics — real demographic × metric breakdown (funnel-agnostic).
  customerMetrics: (x, y, { from = '', to = '' } = {}) => {
    const p = new URLSearchParams({ x, y, funnel: 'all' })
    if (from) p.set('from', from)
    if (to) p.set('to', to)
    return req(`/customer-metrics?${p.toString()}`)
  },
  // toIds may name several callers — the server SPLITS the leads across them
  // round-robin, since a lead can only have one owner. Resolves to
  // { transferred, to, split: [{ id, name, moved }] }.
  transferLeads: (toIds, phones) =>
    req('/caller/transfer?funnel=all', {
      method: 'POST',
      body: JSON.stringify({ toIds: [].concat(toIds).map(Number), phones }),
    }),
  // Caller insights side panel → Move: only the owner changes (tag, call-back time
  // and call history kept). → { transferred, to, split }.
  // onlyUnassigned (the Unassigned card): a lead someone else gave out a moment
  // ago is left alone → { transferred, skipped, repeatFresh }.
  moveLeadsKeep: (toIds, phones, { onlyUnassigned = false } = {}) =>
    req('/caller/move-keep?funnel=all', { method: 'POST', body: JSON.stringify({ toIds: [].concat(toIds).map(Number), phones, ...(onlyUnassigned ? { onlyUnassigned: true } : {}) }) }),
  // Move Leads modal — classify the selected phones against the DNP/Junk/
  // Unassigned type filters + the appointment-fixed rule. → { eligible, skipped }.
  transferFilter: (phones, { incDnp = true, incJunk = true, incUnassigned = true, incRepeat = false } = {}) =>
    req('/caller/transfer-filter?funnel=all', {
      method: 'POST',
      body: JSON.stringify({ phones, incDnp, incJunk, incUnassigned, incRepeat }),
    }),
  // Marketing → Analytics: Where the leads are now + Audience cards (one compact row per opt-in).
  marketingAudience: ({ funnel = 'all', from = '', to = '', pay = '' } = {}) =>
    req(`/marketing-audience?${new URLSearchParams({ funnel, from, to, ...(pay && pay !== 'all' ? { pay } : {}) })}`),
  marketingDashboard: ({ funnel = 'all', from = '', to = '', pay = '', campaign = '', adCode = '', adId = '', basis = '', level = '' } = {}) => {
    const qs = new URLSearchParams({ funnel })
    if (level) qs.set('level', level) // Sales Board Level filter: level1 | level2
    if (basis === 'appt') qs.set('basis', 'appt') // funnel date basis (Sales Board toggle)
    if (from) qs.set('from', from)
    if (to) qs.set('to', to)
    if (pay && pay !== 'all') qs.set('pay', pay)
    if (campaign && campaign !== 'all') qs.set('campaign', campaign)
    if (adCode && adCode !== 'all') qs.set('adCode', adCode)
    if (adId) qs.set('adId', adId)
    return req(`/marketing-dashboard?${qs.toString()}`)
  },
  marketingAnalysis: ({ funnel = 'all', from = '', to = '', pay = '', campaign = '', adCode = '', adId = '', basis = '' } = {}) => {
    const qs = new URLSearchParams({ funnel })
    if (basis === 'appt') qs.set('basis', 'appt')
    if (from) qs.set('from', from)
    if (to) qs.set('to', to)
    if (pay && pay !== 'all') qs.set('pay', pay)
    if (campaign && campaign !== 'all') qs.set('campaign', campaign)
    if (adCode && adCode !== 'all') qs.set('adCode', adCode)
    if (adId) qs.set('adId', adId)
    return req(`/marketing-analysis?${qs.toString()}`)
  },
  funnelComparison: ({ from = '', to = '', basis = '' } = {}) => {
    const qs = new URLSearchParams()
    if (basis === 'appt') qs.set('basis', 'appt')
    if (from) qs.set('from', from)
    if (to) qs.set('to', to)
    return req(`/funnel-comparison?${qs.toString()}`)
  },
  metaAdVideo: (adId, campaign) => req(`/meta-ad-video?${adId ? `adId=${encodeURIComponent(adId)}` : ''}${campaign ? `&campaign=${encodeURIComponent(campaign)}` : ''}`),
  metaAdNames: (ids) => req(`/meta-ad-names?ids=${encodeURIComponent(ids.join(','))}`),
  metaForms: () => req('/meta-forms'),
  metaCampaigns: (force = false) => req(force ? '/meta-campaigns?refresh=1' : '/meta-campaigns'),
  metaAdsets: (campaignId) => req(`/meta-adsets?campaignId=${encodeURIComponent(campaignId)}`),
  metaAdsList: (adsetId) => req(`/meta-ads-list?adsetId=${encodeURIComponent(adsetId)}`),
  metaPages: () => req('/meta-pages'),
  metaBestAds: ({ funnel = 'all', from = '', to = '' } = {}) => {
    const qs = new URLSearchParams({ funnel })
    if (from) qs.set('from', from)
    if (to) qs.set('to', to)
    return req(`/meta-best-ads?${qs.toString()}`)
  },
  // Per-ad / per-campaign report from the meta_ad_daily fact table + app
  // attribution (leads matched to ads by ADnnn code), with an Untracked bucket.
  metaAdsReport: ({ funnel = 'all', from = '', to = '' } = {}) => {
    const qs = new URLSearchParams({ funnel })
    if (from) qs.set('from', from)
    if (to) qs.set('to', to)
    return req(`/meta-ads-report?${qs.toString()}`)
  },
  // Leads behind an ad / ad set / campaign, matched by ADnnn code(s). `metric`
  // narrows to a column's subset: all | paid | offline | consult | converted.
  adLeads: ({ funnel = 'all', from = '', to = '', codes = '', metric = 'all' } = {}) => {
    const qs = new URLSearchParams({ funnel, codes, metric })
    if (from) qs.set('from', from)
    if (to) qs.set('to', to)
    return req(`/ad-leads?${qs.toString()}`)
  },
  // Leads behind a marketing-dashboard card (status bucket), for the funnel + range.
  // cmp=true uses the Comparing page's funnel classification (splits 50/unclassified).
  dashboardLeads: ({ funnel = 'all', from = '', to = '', card = '', cmp = false, basis = '', pay = '' } = {}) => {
    const qs = new URLSearchParams({ funnel, card })
    if (pay === 'paidLeads' || pay === 'freeLeads') qs.set('pay', pay) // Analytics' All / Paid / Free switch
    if (basis === 'appt') qs.set('basis', 'appt')
    if (from) qs.set('from', from)
    if (to) qs.set('to', to)
    if (cmp) qs.set('cmp', '1')
    return req(`/dashboard-leads?${qs.toString()}`)
  },
  runningCampaigns: () => req('/running-campaigns?funnel=all'),
  saveRunningCampaigns: (campaigns) =>
    req('/running-campaigns?funnel=all', { method: 'POST', body: JSON.stringify({ campaigns }) }),
  // Custom funnels — extra "All funnels" / Comparing entries added from Settings.
  customFunnels: () => req('/funnels?funnel=all'),
  addFunnel: (label, value) =>
    req('/funnels?funnel=all', { method: 'POST', body: JSON.stringify({ label, value }) }),
  deleteFunnel: (value) =>
    req(`/funnels/${encodeURIComponent(value)}?funnel=all`, { method: 'DELETE' }),
  // Ads registry — creatives + their Hook/Body/Footer script.
  adsList: () => req('/ads?funnel=all'),
  saveAd: (payload) => req('/ads?funnel=all', { method: 'POST', body: JSON.stringify(payload) }),
  deleteAd: (id) => req(`/ads/${encodeURIComponent(id)}?funnel=all`, { method: 'DELETE' }),
  // Leave requests — coach files one, admin approves in Notifications.
  requestLeave: (payload) => req('/hc/leave?funnel=all', { method: 'POST', body: JSON.stringify(payload) }),
  myLeaves: () => req('/hc/leave?funnel=all'),
  leaveRequests: () => req('/leave-requests?funnel=all'),
  // Converted Leads approval (Sales → Requests): coach "paid" waits for an admin.
  conversions: (filter = 'pending') => req(`/conversions?funnel=all&filter=${encodeURIComponent(filter)}`),
  // details = { [phone]: { altPhone, email, age, address, studentType, appAccessNo, kitStatus, language, medicalHistory, tag } }
  approveConversions: (phones, details = null) => req('/conversions/approve?funnel=all', { method: 'POST', body: JSON.stringify({ phones, details }) }),
  saveConversionDetails: (phone, details) => req('/conversions/details?funnel=all', { method: 'POST', body: JSON.stringify({ phone, details }) }),
  rejectConversions: (phones, reason = '') => req('/conversions/reject?funnel=all', { method: 'POST', body: JSON.stringify({ phones, reason }) }),
  decideLeave: (id, decision) =>
    req(`/leave-requests/${encodeURIComponent(id)}/decide?funnel=all`, { method: 'POST', body: JSON.stringify({ decision }) }),
  // Attendance matrix — one month at a time; saving replaces that whole month.
  attendance: (month) => req(`/attendance?month=${encodeURIComponent(month)}&funnel=all`),
  saveAttendance: (month, marks) =>
    req('/attendance?funnel=all', { method: 'POST', body: JSON.stringify({ month, marks }) }),
  // Office holidays { 'YYYY-MM-DD': name } — everyone reads, admins save the whole list.
  // Settings → Forms: extra options + admin-added fields for the setter lead form
  // and the coach 1:1 form. Everyone reads; admins save the whole set-up.
  leadForms: () => req('/lead-forms?funnel=all'),
  saveLeadForms: (cfg) => req('/lead-forms?funnel=all', { method: 'POST', body: JSON.stringify(cfg) }),
  // Settings → Script (2026-11-23): { setter: {text, at, by}, hc: {…} }; save one at a time.
  scripts: () => req('/scripts?funnel=all'),
  saveScript: (kind, text) => req('/scripts?funnel=all', { method: 'POST', body: JSON.stringify({ kind, text }) }),
  // Settings → Funnel Forms (2026-11-26): funnel ON/OFF + where an OFF funnel's new leads move.
  funnelSwitches: () => req('/funnel-switches?funnel=all'),
  saveFunnelSwitches: (funnels) => req('/funnel-switches?funnel=all', { method: 'POST', body: JSON.stringify({ funnels }) }),
  holidays: () => req('/holidays?funnel=all'),
  saveHolidays: (holidays) => req('/holidays?funnel=all', { method: 'POST', body: JSON.stringify({ holidays }) }),
  // Health-coach streak goals (admin sets; coach's streak card reads).
  hcGoals: () => req('/hc/goals?funnel=all'),
  saveHcGoals: (goals) => req('/hc/goals?funnel=all', { method: 'POST', body: JSON.stringify(goals) }),
  // Attendance self check-in (selfie + location, rechecked on submit) and breaks.
  // userId: the admin's Attendance → Daily view reads one team member (2026-11-17).
  myCheckins: (month = '', userId = null) => req(`/checkins/mine?funnel=all${month ? `&month=${encodeURIComponent(month)}` : ''}${userId ? `&userId=${encodeURIComponent(userId)}` : ''}`),
  checkIn: ({ photo, lat, lng, acc, pLat, pLng }) => {
    const fd = new FormData()
    fd.append('photo', photo, 'checkin.jpg')
    for (const [k, v] of Object.entries({ lat, lng, acc, pLat, pLng })) if (v != null) fd.append(k, String(v))
    return postForm('/checkins/in?funnel=all', fd)
  },
  checkinDay: (date, userId = null) => req(`/checkins/day?funnel=all&date=${encodeURIComponent(date)}${userId ? `&userId=${encodeURIComponent(userId)}` : ''}`),
  checkinPhoto: async (id) => {
    const res = await fetch(`${BASE}/api/admin/checkins/photo/${encodeURIComponent(id)}`, { headers: { Authorization: `Bearer ${getToken()}`, ...actHdr() } })
    if (!res.ok) throw new Error('could not load the photo')
    return res.blob()
  },
  checkOut: ({ photo, lat, lng, acc, pLat, pLng }) => {
    const fd = new FormData()
    fd.append('photo', photo, 'checkout.jpg')
    for (const [k, v] of Object.entries({ lat, lng, acc, pLat, pLng })) if (v != null) fd.append(k, String(v))
    return postForm('/checkins/out?funnel=all', fd)
  },
  breakAction: (action) => req('/checkins/break?funnel=all', { method: 'POST', body: JSON.stringify({ action }) }),
  myAttendance: (month) => req(`/hc/my-attendance?month=${encodeURIComponent(month)}&funnel=all`),
  // Setter attendance + appointment goal.
  setters: () => req('/setters?funnel=all'),
  // The admin's own setter / coach list, sent WITHOUT act-as (the picker inside
  // the Sales → Setter frame needs every setter, which a setter may not read).
  actAsList: async (kind) => {
    const res = await fetch(`${BASE}/api/admin/${kind === 'hc' ? 'health-coaches' : 'setters'}?funnel=all`, { headers: { Authorization: `Bearer ${getToken()}` } })
    if (!res.ok) throw new Error('request failed')
    return res.json()
  },
  // Sales → Setter (admin page): demographic cards for the picked setters' leads.
  // status: '' (all) | notbooked | booked | showed | no_show — the Audience insights toggle.
  // board = the Sales Board's own picks ({ basis, funnel, level, pay }): the cards then
  // count the same people as the Board's tiles for those dates (2026-11-20).
  setterDemographics: (ids, status = '', { from = '', to = '', kind = '', board = null } = {}) => req(`/sales/setter-demographics?ids=${encodeURIComponent(ids)}${status ? `&status=${status}` : ''}${from ? `&from=${from}` : ''}${to ? `&to=${to}` : ''}${kind ? `&kind=${kind}` : ''}${boardQs(board)}&funnel=all`),
  setterDemographicLeads: (ids, field, { values = [], missing = false, offset = 0, status = '', from = '', to = '', kind = '', board = null } = {}) => req(
    `/sales/setter-demographics/leads?ids=${encodeURIComponent(ids)}&field=${encodeURIComponent(field)}${status ? `&status=${status}` : ''}${from ? `&from=${from}` : ''}${to ? `&to=${to}` : ''}${kind ? `&kind=${kind}` : ''}${boardQs(board)}`
    + `${missing ? '&missing=1' : `&values=${encodeURIComponent(JSON.stringify(values))}`}&offset=${offset}&funnel=all`),
  setterGoals: () => req('/setter/goals?funnel=all'),
  saveSetterGoals: (goals) => req('/setter/goals?funnel=all', { method: 'POST', body: JSON.stringify(goals) }),
  // Lead response time for today's two windows (day 9–6, night 6–9), IST.
  // Call talk time cards (Sales Board → under Caller insights): the act-as
  // setters' app calls, dated by the call.
  callerTalkTime: ({ from = '', to = '', perOwner = false } = {}) => {
    const p = new URLSearchParams({ funnel: 'all' })
    if (perOwner) p.set('perOwner', '1')
    if (from) p.set('from', from)
    if (to) p.set('to', to)
    return req(`/caller/talk-time?${p}`)
  },
  // Caller insights Live / Record (2026-12-03): every lead in one status, so the columns add up.
  callerBreakdown: ({ mode = 'live', ids = [], from = '', to = '' } = {}) => req(`/caller/breakdown?${new URLSearchParams({
    mode, ids: ids.join(','), ...(mode === 'record' ? { from, to } : {}) })}`),
  callerBreakdownLeads: ({ mode = 'live', ids = [], from = '', to = '', status = 'all', limit = 200, offset = 0 } = {}) => req(`/caller/breakdown/leads?${new URLSearchParams({
    mode, ids: ids.join(','), status, limit, offset, ...(mode === 'record' ? { from, to } : {}) })}`),
  // from/to (YYYY-MM-DD): leads registered in those days, split 9–6 / 6–9 by registration hour; none = today's windows
  setterResponseTime: ({ perOwner = false, from = '', to = '' } = {}) => req(`/setter/response-time?funnel=all${perOwner ? '&perOwner=1' : ''}${from ? `&from=${from}` : ''}${to ? `&to=${to}` : ''}`),
  unassignedCount: ({ from = '', to = '' } = {}) => req(`/sales/unassigned-count?funnel=all${from || to ? `&range=custom${from ? `&from=${from}` : ''}${to ? `&to=${to}` : ''}` : ''}`),
  unassignedLeads: ({ from = '', to = '', limit = 200, offset = 0 } = {}) => req(`/sales/unassigned-leads?funnel=all&limit=${limit}&offset=${offset}${from || to ? `&range=custom${from ? `&from=${from}` : ''}${to ? `&to=${to}` : ''}` : ''}`),
  setterApptCount: (month) => req(`/setter/appt-count?month=${encodeURIComponent(month)}&funnel=all`),
  // Option lists behind the Concept/Angle/Format/Avatar dropdowns on that form.
  adTaxonomy: () => req('/ad-taxonomy?funnel=all'),
  saveAdTaxonomy: (taxonomy) =>
    req('/ad-taxonomy?funnel=all', { method: 'POST', body: JSON.stringify({ taxonomy }) }),
  getConfig: () => req('/config'),
  saveConfig: (formData, onProgress) => postFormProgress('/config', formData, onProgress),
  listTestimonials: () => req('/testimonials'),
  addTestimonial: (formData) => postForm('/testimonials', formData),
  deleteTestimonial: (id) => req(`/testimonials/${id}`, { method: 'DELETE' }),
  leads: (funnel) => req(funnel ? `/leads?funnel=${encodeURIComponent(funnel)}` : '/leads'),
  // Server-side paged/filtered leads → { rows, total, stats }. Search, status,
  // day and heat are applied in SQL, so the page never holds the whole table.
  leadsPage: ({ funnel = 'all', limit = 50, offset = 0, q = '', status = 'all',
    day = '', from = '', to = '', heat = 'all', batch = '', sort = '' } = {}) => {
    const p = new URLSearchParams({ funnel, limit: String(limit), offset: String(offset) })
    if (sort) p.set('sort', sort)       // 'newest' = newest first, not paid first (Marketing Board)
    if (q) p.set('q', q)
    if (status && status !== 'all') p.set('status', status)
    if (day) p.set('day', day)          // single-day (legacy)
    if (from) p.set('from', from)       // inclusive range — what the filter bar sends
    if (to) p.set('to', to)
    if (heat && heat !== 'all') p.set('heat', heat)
    if (batch) p.set('batch', batch)
    return req(`/leads?${p.toString()}`)
  },
  unmatchedPayments: () => req('/unmatched-payments?funnel=all'),
  doublePayments: () => req('/double-payments?funnel=all'),
  // Batches — enrolment windows that stamp new leads' batch_code
  batches: () => req('/batches?funnel=all'),
  createBatch: (data) => req('/batches?funnel=all', { method: 'POST', body: JSON.stringify(data) }),
  updateBatch: (code, data) => req(`/batches/${encodeURIComponent(code)}?funnel=all`, { method: 'PUT', body: JSON.stringify(data) }),
  // Delete a batch. Its leads are kept and simply untagged; resolves to
  // { code, deleted, untagged }.
  deleteBatch: (code) => req(`/batches/${encodeURIComponent(code)}?funnel=all`, { method: 'DELETE' }),
  // Untag every lead in a batch (batch_code → NULL); the leads stay in the CRM.
  clearBatchLeads: (code) => req(`/batches/${encodeURIComponent(code)}/leads?funnel=all`, { method: 'DELETE' }),
  deleteLeads: (phones) =>
    req('/leads/delete', { method: 'POST', body: JSON.stringify({ phones }) }),
  slots: (funnel) => req(funnel ? `/slots?funnel=${encodeURIComponent(funnel)}` : '/slots'),
  settings: () => req('/settings'),
  openDate: (date, times) =>
    req('/slots', { method: 'POST', body: JSON.stringify({ date, times }) }),
  closeDate: (date) => req('/slots/close', { method: 'POST', body: JSON.stringify({ date }) }),
  slotTemplate: () => req('/slots/template'),
  saveSlotTemplate: (locked, seats) =>
    req('/slots/template', { method: 'POST', body: JSON.stringify({ locked, seats }) }),
  setSeats: (date, time, seats) =>
    req('/slots/seats', { method: 'POST', body: JSON.stringify({ date, time, seats }) }),
  slotSeats: (date, time) =>
    req(`/slots/seats?date=${encodeURIComponent(date)}&time=${encodeURIComponent(time)}`),
  addSeat: (date, time) =>
    req('/slots/seat/add', { method: 'POST', body: JSON.stringify({ date, time }) }),
  setDateActive: (date, active) =>
    req('/slots/date/active', { method: 'POST', body: JSON.stringify({ date, active }) }),
  assignSeat: (date, time, seatId, phone) =>
    req('/slots/seat/assign', { method: 'POST', body: JSON.stringify({ date, time, seatId, phone }) }),
  addLeadSeat: (date, time, seatId, name, phone) =>
    req('/slots/seat/add-lead', { method: 'POST', body: JSON.stringify({ date, time, seatId, name, phone }) }),
  freeSeat: (date, time, seatId) =>
    req('/slots/seat/free', { method: 'POST', body: JSON.stringify({ date, time, seatId }) }),
  setWave: (date, time, wave) =>
    req('/slots/wave', { method: 'POST', body: JSON.stringify({ date, time, wave }) }),
  blockSlot: (date, time, wave) =>
    req('/slots/block', { method: 'POST', body: JSON.stringify({ date, time, wave }) }),
  unblockSlot: (date, time) =>
    req('/slots/unblock', { method: 'POST', body: JSON.stringify({ date, time }) }),
  removeTime: (date, time) =>
    req('/slots/remove', { method: 'POST', body: JSON.stringify({ date, time }) }),
  waSent: (phone) => req(`/leads/${encodeURIComponent(phone)}/wa-sent`, { method: 'POST' }),
  setConverted: (phone, converted) =>
    req(`/leads/${encodeURIComponent(phone)}/converted`, { method: 'POST', body: JSON.stringify({ converted }) }),
  users: () => req('/users'),
  createUser: (data) =>
    req('/users', { method: 'POST', body: JSON.stringify(data) }),
  updateUser: (id, data) =>
    req(`/users/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  deleteUser: (id) => req(`/users/${id}`, { method: 'DELETE' }),
  // All Users on/off toggle — OFF hides the person from future pick lists & boards.
  setUserEnabled: (id, enabled) => req(`/users/${id}/enabled`, { method: 'POST', body: JSON.stringify({ enabled }) }),
  // Signed-in user replaces their own photo: kind 'portrait' (4:5) or 'square' (1:1).
  saveMyPhoto: ({ kind, photo }) => req('/me/photo', { method: 'POST', body: JSON.stringify({ kind, photo }) }),
  // Admin sets another user's crop the same way (Users → Create / Edit).
  saveUserPhoto: (id, { kind, photo }) => req(`/users/${id}/photo`, { method: 'POST', body: JSON.stringify({ kind, photo }) }),
  saveHc: (phone, data) =>
    req(`/leads/${encodeURIComponent(phone)}/hc`, { method: 'POST', body: JSON.stringify(data) }),
  waConversations: ({ mine = false } = {}) => req(`/wa/conversations${mine ? '?mine=1' : ''}`),
  waMarkRead: (waId) => req(`/wa/read/${encodeURIComponent(waId)}`, { method: 'POST' }),
  waMessages: (waId) => req(`/wa/messages/${encodeURIComponent(waId)}`),
  waSend: (waId, text) => req('/wa/send', { method: 'POST', body: JSON.stringify({ waId, text }) }),
  // Setter (telecaller) workspace
  // Paginated: resolves to { rows, total, limit, offset }. `total` is the full
  // count for the bucket (not rows.length) — the sidebar badges rely on it.
  // `callerId` lets an ADMIN inspect any caller's pages (staff always get their own).
  // "Already paid · L1" for one number (top of the setter's call form, 2026-12-02)
  callerPaidSheet: (phone) => req(`/caller/paid-sheet/${encodeURIComponent(phone)}`),
  callerQueue: (page, batch, { limit = 50, offset = 0, callerId = null, q = '', statuses = [],
    bookedSub = [], pay = [], showup = [], from = '', to = '', range = '',
    assignedFrom = '', assignedTo = '', assignedRange = '', sort = '', apptFrom = '', apptTo = '', perOwner = false } = {}) => {
    const p = new URLSearchParams({ page, limit: String(limit), offset: String(offset), funnel: 'all' })
    if (perOwner) p.set('perOwner', '1')                   // → { byOwner: { id: count } } (Caller insights list)
    if (batch) p.set('batch', batch)
    if (callerId) p.set('callerId', String(callerId))
    if (q) p.set('q', q)                                   // Overall-leads search
    if (statuses && statuses.length) p.set('statuses', statuses.join(',')) // status multiselect
    if (bookedSub && bookedSub.length) p.set('bookedSub', bookedSub.join(',')) // Booked's own dropdown
    if (pay && pay.length) p.set('pay', pay.join(','))     // payment-status multiselect (Overall)
    if (showup && showup.length) p.set('showup', showup.join(',')) // 1:1 show-up multiselect (Overall)
    if (apptFrom) p.set('apptFrom', apptFrom)              // appointment-date range (Follow up for appointment)
    if (apptTo) p.set('apptTo', apptTo)
    // Bucket pages read `range` (all|today|yesterday|custom) and, for custom,
    // from/to — each optionally carrying a time ("2026-08-11 09:30").
    if (range && range !== 'all') p.set('range', range)
    if (from) p.set('from', from)                          // registered-date range (YYYY-MM-DD)
    if (to) p.set('to', to)
    // Assigned-date range — a second, independent filter on assigned_at, own
    // keys server-side (see registeredRangeConds) so it never collides with
    // the registered-date one above when both are set at once.
    if (assignedRange && assignedRange !== 'all') p.set('assignedRange', assignedRange)
    if (assignedFrom) p.set('assignedFrom', assignedFrom)
    if (assignedTo) p.set('assignedTo', assignedTo)
    // "Sort by" (Assigned + Overall Leads): 'registered' | 'assigned', newest first.
    if (sort) p.set('sort', sort)
    return req(`/caller/queue?${p.toString()}`)
  },
  callerBatches: () => req('/caller/batches?funnel=all'),
  callerSearch: (q, { limit = 25, offset = 0 } = {}) =>
    req(`/caller/queue?page=search&q=${encodeURIComponent(q)}&limit=${limit}&offset=${offset}&funnel=all`),
  // Incoming call (2026-11-18): search EVERY lead — mine, other setters', unassigned.
  callerSearchAll: (q, { limit = 25, offset = 0 } = {}) =>
    req(`/caller/queue?page=search&scope=all&q=${encodeURIComponent(q)}&limit=${limit}&offset=${offset}&funnel=all`),
  // …and save the form on one that isn't mine → a claim a manager approves.
  claimLead: (phone, data) =>
    req(`/caller/claim/${encodeURIComponent(phone)}?funnel=all`, { method: 'POST', body: JSON.stringify(data) }),
  // "It's mine" (2026-11-25): ask for a lead in ANY stage — booked, with a coach,
  // converted. Approved = the lead AND its 1:1 booking credit move to me.
  claimMine: (phone, reason) =>
    req(`/caller/claim-mine/${encodeURIComponent(phone)}?funnel=all`, { method: 'POST', body: JSON.stringify({ reason }) }),
  leadClaims: () => req('/lead-claims?funnel=all'),
  myLeadClaims: () => req('/caller/lead-claims?funnel=all'),
  decideLeadClaim: (id, decision) =>
    req(`/lead-claims/${id}/decide?funnel=all`, { method: 'POST', body: JSON.stringify({ decision }) }),
  // Incoming call: create (or claim) a lead and assign it to me.
  createCallerLead: (payload) =>
    req('/caller/lead?funnel=all', { method: 'POST', body: JSON.stringify(payload) }),
  saveCallNote: (phone, data) =>
    req(`/caller/note/${encodeURIComponent(phone)}?funnel=all`, { method: 'POST', body: JSON.stringify(data) }),
  // One lead's full event history (registration, every setter call, each coach
  // no-show bounce, the consult) merged and sorted oldest-first.
  leadTimeline: (phone) => req('/lead-timeline/' + encodeURIComponent(phone) + '?funnel=all'),
  // The setter's history card beside the lead form (their own leads only).
  leadHistory: (phone) => req('/caller/lead-history/' + encodeURIComponent(phone) + '?funnel=all'),
  latestNote: (phone) => req(`/caller/note/${encodeURIComponent(phone)}/latest?funnel=all`),
  // Booked-lead change requests: setter asks (Need to Change), a manager decides.
  changeRequestFor: (phone) => req(`/caller/change-request/${encodeURIComponent(phone)}?funnel=all`),
  // Move to Health Coach — can this booked 1:1 be sent, and send it.
  hcSendFor: (phone) => req(`/caller/hc-send/${encodeURIComponent(phone)}?funnel=all`),
  hcSend: (phone, body = {}) => req(`/caller/hc-send/${encodeURIComponent(phone)}?funnel=all`, { method: 'POST', body: JSON.stringify(body) }),
  // Coaches' "Not showed up" marks on my leads (last 14 days) — setter Notifications.
  myHcNoShows: () => req('/caller/hc-noshows?funnel=all'),
  requestChange: (phone, reason) =>
    req(`/caller/change-request/${encodeURIComponent(phone)}?funnel=all`, { method: 'POST', body: JSON.stringify({ reason }) }),
  myChangeRequests: () => req('/caller/change-requests?funnel=all'),
  changeRequests: () => req('/change-requests?funnel=all'),
  decideChangeRequest: (id, decision) =>
    req(`/change-requests/${encodeURIComponent(id)}/decide?funnel=all`, { method: 'POST', body: JSON.stringify({ decision }) }),
  reopenLead: (phone) =>
    req(`/caller/reopen/${encodeURIComponent(phone)}?funnel=all`, { method: 'POST' }),
  assignLeads: (opts = {}) =>
    req('/caller/assign?funnel=all', { method: 'POST', body: JSON.stringify(opts) }),
  setterStats: () => req('/caller/setter-stats?funnel=all'),
  // Max 1:1s allowed to start in the same clock hour (0 = unlimited).
  apptLimit: () => req('/appointment-limit?funnel=all'),
  saveApptLimit: (limit) =>
    req('/appointment-limit?funnel=all', { method: 'POST', body: JSON.stringify({ limit }) }),
  // Paginated: resolves to { rows, total, limit, offset }. Search is server-side
  // so it covers every lead, not just the page in hand.
  mirrorLeads: ({ funnel = 'all', limit = 100, offset = 0, q = '',
    assign = '', dup = '', pay = '', bucket = '', setter = '', hc = '', hcKinds = '', range = 'all', from = '', to = '',
    tag = '', subtag = '', sugar = '', age = '', gender = '', professional = '', location = '', appt = '',
    apptFrom = '', apptTo = '', stage = '', asgFrom = '', asgTo = '', paidSheet = false, detail = false } = {}) => {
    const p = new URLSearchParams({ funnel: funnel || 'all', limit: String(limit), offset: String(offset) })
    if (paidSheet) p.set('paidSheet', '1') // only leads on the Paid Leads list (Sales → Leads "Paid leads" tick)
    // Leads page: one journey stage + the assigned-to-setter date range.
    if (stage) p.set('stage', stage)
    if (asgFrom || asgTo) { p.set('asgRange', 'custom'); if (asgFrom) p.set('asgFrom', asgFrom); if (asgTo) p.set('asgTo', asgTo) }
    // arrays are sent comma-joined (backend matches ANY)
    const csv = (v) => (Array.isArray(v) ? v.join(',') : v)
    if (detail) p.set('detail', '1') // export only: UTM + Meta ad / ad set / campaign names
    if (q) p.set('q', q)
    if (assign) p.set('assign', assign)
    if (dup) p.set('dup', dup)
    // pay / bucket / setter / hc / hcKinds are now multi-select arrays (OR)
    if (pay && pay.length) p.set('pay', csv(pay))
    if (bucket && bucket.length) p.set('bucket', csv(bucket))
    if (setter && setter.length) p.set('setter', csv(setter))
    if (hc && hc.length) p.set('hc', csv(hc))
    if (hcKinds && hcKinds.length) p.set('hcKinds', csv(hcKinds))
    if (range && range !== 'all') p.set('range', range)
    if (range === 'custom' && from) p.set('from', from)
    if (range === 'custom' && to) p.set('to', to)
    // column filters — arrays are sent comma-joined (backend matches ANY)
    if (tag && tag.length) p.set('tag', csv(tag))
    if (subtag && subtag.length) p.set('subtag', csv(subtag))
    if (sugar && sugar.length) p.set('sugar', csv(sugar))
    if (age && age.length) p.set('age', csv(age))
    if (gender && gender.length) p.set('gender', csv(gender))
    if (professional && professional.length) p.set('professional', csv(professional))
    if (location && location.length) p.set('location', csv(location))
    if (appt) p.set('appt', appt)
    if (appt && apptFrom) p.set('apptFrom', apptFrom)
    if (appt && apptTo) p.set('apptTo', apptTo)
    return req(`/caller/mirror-leads?${p.toString()}`)
  },
  mirrorFilterOptions: (funnel = 'all') => req(`/mirror-filter-options?funnel=${encodeURIComponent(funnel || 'all')}`),
  // Mega Filter — per-option lead counts for one topic, scoped by every OTHER
  // active Mega Filter selection. `context` is the current filters object
  // (minus the topic itself, which the backend strips).
  megaFilterCounts: (topic, context = {}) => {
    const p = new URLSearchParams({ topic })
    const csv = (v) => (Array.isArray(v) ? v.join(',') : v)
    Object.entries(context).forEach(([k, v]) => {
      if (Array.isArray(v) && v.length) p.set(k, csv(v))
      else if (!Array.isArray(v) && v) p.set(k, v)
    })
    return req(`/mega-filter-counts?${p.toString()}`)
  },
  // All Leads (Super Admin) — combined Marketing + Sales columns, one row per arrival.
  allLeads: ({ funnel = 'all', limit = 100, offset = 0, q = '',
    setter = [], tag = [], subtag = [], sugar = [], age = [], gender = [], professional = [], location = [],
    apptFrom = '', apptTo = '', hc = [], hcStatus = '' } = {}) => {
    const p = new URLSearchParams({ funnel: funnel || 'all', limit: String(limit), offset: String(offset) })
    const csv = (v) => (Array.isArray(v) ? v.join(',') : v)
    if (q) p.set('q', q)
    if (setter && setter.length) p.set('setter', csv(setter))
    if (tag && tag.length) p.set('tag', csv(tag))
    if (subtag && subtag.length) p.set('subtag', csv(subtag))
    if (sugar && sugar.length) p.set('sugar', csv(sugar))
    if (age && age.length) p.set('age', csv(age))
    if (gender && gender.length) p.set('gender', csv(gender))
    if (professional && professional.length) p.set('professional', csv(professional))
    if (location && location.length) p.set('location', csv(location))
    if (apptFrom || apptTo) {
      p.set('appt', 'booked')
      if (apptFrom) p.set('apptFrom', apptFrom)
      if (apptTo) p.set('apptTo', apptTo)
    }
    if (hc && hc.length) p.set('hc', csv(hc))
    if (hcStatus) p.set('hcStatus', hcStatus)
    return req(`/all-leads?${p.toString()}`)
  },
  // Manual lead assignment — how many unassigned leads (in a range) + each caller's load.
  assignable: ({ from, to, funnel = 'all', batch, payStatuses } = {}) => {
    const p = new URLSearchParams({ funnel: funnel || 'all' })
    if (from) p.set('from', from)
    if (to) p.set('to', to)
    if (batch) p.set('batch', batch)
    if (Array.isArray(payStatuses) && payStatuses.length) p.set('payStatuses', payStatuses.join(','))
    return req(`/caller/assignable?${p.toString()}`)
  },
  manualAssign: (body) => req('/caller/manual-assign?funnel=all', { method: 'POST', body: JSON.stringify(body) }),
  // Telegram alert recipients (Appoint Fix → Settings)
  telegramRecipients: () => req('/telegram/recipients'),
  saveTelegramRecipients: (recipients) => req('/telegram/recipients', { method: 'POST', body: JSON.stringify({ recipients }) }),
  telegramTest: (telegramId) => req('/telegram/test', { method: 'POST', body: JSON.stringify({ telegramId }) }),
  // Page Block — auto-lock idle setters + the Notifications page
  pageBlockGet: () => req('/caller/page-block?funnel=all'),
  pageBlockSave: (enabled, minutes) => req('/caller/page-block?funnel=all', { method: 'POST', body: JSON.stringify({ enabled, minutes }) }),
  runBlockCheck: () => req('/caller/run-block-check?funnel=all', { method: 'POST' }),
  blockedCallers: () => req('/caller/blocked?funnel=all'),
  completedCalls: () => req('/caller/completed-calls?funnel=all'),
  // Paged + server-searched completed calls → { rows, total }.
  completedCallsPage: ({ limit = 50, offset = 0, q = '' } = {}) => {
    const p = new URLSearchParams({ funnel: 'all', limit: String(limit), offset: String(offset) })
    if (q) p.set('q', q)
    return req(`/caller/completed-calls?${p.toString()}`)
  },
  // Health-coach handover
  healthCoaches: () => req('/health-coaches?funnel=all'),
  // batchId groups one bulk Move into a single notification for each coach.
  assignHealthCoach: (phone, coachId, batchId) =>
    req(`/leads/${encodeURIComponent(phone)}/health-coach?funnel=all`,
      { method: 'POST', body: JSON.stringify({ coachId, batchId }) }),
  myHcMoves: () => req('/my-hc-moves'),
  undoHcMove: (batchId) => req(`/hc-moves/${encodeURIComponent(batchId)}/undo`, { method: 'POST' }),
  hcAppointments: (coachId) =>
    req(`/hc/appointments?funnel=all${coachId ? `&coachId=${encodeURIComponent(coachId)}` : ''}`),
  // The shared daily pool of booked 1:1s ("All appointments" tab) → { rows, me }.
  // `date` is YYYY-MM-DD; omit for today (IST).
  hcAllAppointments: ({ date = '' } = {}) =>
    req(`/hc/all-appointments?funnel=all${date ? `&date=${encodeURIComponent(date)}` : ''}`),
  // A coach grabs one appointment (exclusive claim) → { ok, grabbed } or 409 { by }.
  hcGrab: (phone) => req('/hc/grab?funnel=all', { method: 'POST', body: JSON.stringify({ phone }) }),
  // A coach releases (reverts) one they hold back into the pool → { ok, released } or 409.
  hcRelease: (phone) => req('/hc/release?funnel=all', { method: 'POST', body: JSON.stringify({ phone }) }),
  // A coach reverts a conversion → back to My Appointments (keeps data, clears payment date).
  hcRevertConversion: (phone) => req('/hc/revert-conversion?funnel=all', { method: 'POST', body: JSON.stringify({ phone }) }),
  // A coach records a refund on a converted lead → it moves to My Refund and stops
  // counting as a conversion. body: { phone, amount, date: YYYY-MM-DD, reason }.
  // Management → Tactical Meeting. list → { meetings: [{ id, name, calcFrom, calcTo, meetingDate, createdAt }] }
  // Sales → Leads → Upload card. History list, upload a leads file (with progress),
  // and download a stored original. → { uploads } / { upload }.
  leadUploads: () => req('/lead-uploads?funnel=all'),
  uploadLeadFile: (file, onProgress) => {
    const fd = new FormData()
    fd.append('file', file)
    return postFormProgress('/lead-uploads', fd, onProgress)
  },
  // Actually imports a stored upload into leads/call_notes (funnel fixed to
  // 'incoming' server-side — this sheet is for incoming-call leads only).
  // → { imported, failed, errors }.
  // existing: 'reregister' | 'skip' | undefined (= update, as before) — numbers already in the CRM
  importLeadUpload: (id, uploadFunnel, existing) => req(`/lead-uploads/${encodeURIComponent(id)}/import?funnel=all`, { method: 'POST', body: JSON.stringify({ uploadFunnel, existing }) }),
  checkLeadUpload: (id) => req(`/lead-uploads/${encodeURIComponent(id)}/check?funnel=all`, { method: 'POST', body: '{}' }),
  addManualLead: (data) => req('/lead-uploads/manual?funnel=all', { method: 'POST', body: JSON.stringify(data) }),
  downloadLeadUpload: async (id, fileName) => {
    const res = await fetch(`${BASE}/api/admin/lead-uploads/${id}/file?funnel=all`, { headers: { Authorization: `Bearer ${getToken()}`, ...actHdr() } })
    if (!res.ok) throw new Error('download failed')
    const href = URL.createObjectURL(await res.blob())
    const a = document.createElement('a'); a.href = href; a.download = fileName || 'leads-upload'
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(href), 1000)
  },
  tacticalMeetings: () => req('/tactical-meetings?funnel=all'),
  // a setter's / coach's OWN numbers for one meeting (the server scopes it to them)
  tacticalMine: (id) => req(`/tactical-meetings/${encodeURIComponent(id)}/mine?funnel=all`),
  // explanations: admins get everyone's for the meeting, a setter/coach only their own
  tacticalExplanations: (id) => req(`/tactical-meetings/${encodeURIComponent(id)}/explanations?funnel=all`),
  // Solution → Task: admins see/add/complete every task; a setter/coach gets only theirs
  tacticalTasks: (id) => req(`/tactical-meetings/${encodeURIComponent(id)}/tasks?funnel=all`),
  addTacticalTask: (id, { userId, body, dueDate }) =>
    req(`/tactical-meetings/${encodeURIComponent(id)}/tasks?funnel=all`, { method: 'POST', body: JSON.stringify({ userId, body, dueDate }) }),
  setTacticalTaskDone: (id, taskId, done) =>
    req(`/tactical-meetings/${encodeURIComponent(id)}/tasks/${encodeURIComponent(taskId)}?funnel=all`, { method: 'PUT', body: JSON.stringify({ done }) }),
  deleteTacticalTask: (id, taskId) =>
    req(`/tactical-meetings/${encodeURIComponent(id)}/tasks/${encodeURIComponent(taskId)}?funnel=all`, { method: 'DELETE' }),
  saveTacticalExplanation: (id, body) =>
    req(`/tactical-meetings/${encodeURIComponent(id)}/explanation?funnel=all`, { method: 'PUT', body: JSON.stringify({ body }) }),
  // Set Targets — shared monthly targets ({ 'YYYY-MM': { group_metric_tier: '12' } })
  goalTargets: () => req('/goal-targets?funnel=all'),
  saveGoalTargets: (month, data) =>
    req(`/goal-targets/${encodeURIComponent(month)}?funnel=all`, { method: 'PUT', body: JSON.stringify({ data }) }),
  // a setter's / coach's own below-target metrics for recent meetings
  myTargetAlerts: () => req('/me/target-alerts?funnel=all'),
  createTacticalMeeting: ({ name, calcFrom, calcTo, meetingDate }) =>
    req('/tactical-meetings?funnel=all', { method: 'POST', body: JSON.stringify({ name, calcFrom, calcTo, meetingDate }) }),
  updateTacticalMeeting: (id, { name, calcFrom, calcTo, meetingDate }) =>
    req(`/tactical-meetings/${encodeURIComponent(id)}?funnel=all`, { method: 'PUT', body: JSON.stringify({ name, calcFrom, calcTo, meetingDate }) }),
  hcRefund: ({ phone, amount, date, reason }) =>
    req('/hc/refund?funnel=all', { method: 'POST', body: JSON.stringify({ phone, amount, date, reason }) }),
  // Health-coach leads (L2 Join page) — server-side searched, filtered and paged.
  // Pass { q, setter, coach, from, to, limit, offset }; returns { rows, total, setters, coaches }.
  l2Converted: (params = {}) => {
    const qs = new URLSearchParams()
    for (const [k, v] of Object.entries(params)) if (v != null && v !== '') qs.set(k, v)
    const s = qs.toString()
    return req('/l2-converted' + (s ? `?${s}` : ''))
  },
  // Per-coach tallies for the Health Coach → Board page (admin only).
  hcBoard: () => req('/hc/board?funnel=all'),
  // Board → Efficiency: setters (leads → booked) + coaches (consults → converted)
  // over the Board's date range (YYYY-MM-DD, '' = all time) and funnel.
  // basis: 'registered' (default — on the day the lead registered, like Overall Leads)
  // or 'assigned' (on the day the lead reached the setter).
  teamEfficiency: ({ from = '', to = '', funnel = 'all', basis = 'registered' } = {}) => {
    const p = new URLSearchParams({ funnel: funnel || 'all' })
    if (from) p.set('from', from)
    if (to) p.set('to', to)
    if (basis === 'assigned') p.set('basis', 'assigned')
    return req(`/team/efficiency?${p.toString()}`)
  },
  // Coach leaderboard — all coaches ranked by conversions in [from,to] (YYYY-MM-DD).
  hcLeaderboard: ({ from = '', to = '' } = {}) => {
    const p = new URLSearchParams()
    if (from) p.set('from', from)
    if (to) p.set('to', to)
    const qs = p.toString()
    return req(`/hc/leaderboard${qs ? `?${qs}` : ''}`)
  },
  // Setter leaderboard — all setters ranked by appointments fixed in [from,to)
  // (from inclusive, to exclusive; YYYY-MM-DD).
  setterLeaderboard: ({ from = '', to = '' } = {}) => {
    const p = new URLSearchParams()
    if (from) p.set('from', from)
    if (to) p.set('to', to)
    const qs = p.toString()
    return req(`/setters/leaderboard${qs ? `?${qs}` : ''}`)
  },
  // Leaderboard page — per-person counts for kind 'setter' | 'coach' in [from,to]
  // (both inclusive, YYYY-MM-DD). Admin + managers.
  leaderboardStats: ({ kind = 'setter', from = '', to = '' } = {}) => {
    const p = new URLSearchParams({ kind })
    if (from) p.set('from', from)
    if (to) p.set('to', to)
    return req(`/leaderboard/stats?${p.toString()}`)
  },
  // Leaderboard → one person: demographics of a slice of their leads in [from,to].
  leaderboardPerson: ({ kind = 'setter', id, scope = 'converted', from = '', to = '' } = {}) => {
    const p = new URLSearchParams({ kind, id: String(id), scope })
    if (from) p.set('from', from)
    if (to) p.set('to', to)
    return req(`/leaderboard/person?${p.toString()}`)
  },
  // Appoint Fix → Fixed Appointments TABLE view, server-paged → { rows, total }.
  // `kinds` are the card types ticked in the All-types filter; omitting the key
  // means "no filter", an empty array means "nothing ticked".
  appointmentsPage: ({ funnel = 'all', limit = 25, offset = 0, from = '', to = '', kinds = null,
    q = '', coach = '', setter = '',
    fixFrom = '', fixTo = '', apptFrom = '', apptTo = '', convFrom = '', convTo = '', consultFrom = '', consultTo = '', attempt = '',
    anyFrom = '', anyTo = '',
    tag = [], subtag = [], sugar = [], age = [], gender = [], professional = [], location = [], hcStatus = '',
    status = '' } = {}) => {
    const p = new URLSearchParams({ funnel, limit: String(limit), offset: String(offset) })
    if (from) p.set('from', from)
    if (to) p.set('to', to)
    if (Array.isArray(kinds)) p.set('kinds', kinds.join(','))
    if (q) p.set('q', q)
    // coach/setter may be a single id or an ARRAY of ids (multi-select). Empty =
    // any; 'none' = unassigned; otherwise user ids, sent comma-separated.
    const csv = (v) => (Array.isArray(v) ? v.filter(Boolean).join(',') : v)
    if (csv(coach)) p.set('coach', csv(coach))
    if (csv(setter)) p.set('setter', csv(setter))
    if (fixFrom) p.set('fixFrom', fixFrom)   // Appt Fixed date range (setter booked)
    if (fixTo) p.set('fixTo', fixTo)
    if (apptFrom) p.set('apptFrom', apptFrom) // Appointment date range (appt_at) — also the
    if (apptTo) p.set('apptTo', apptTo)       // Mega Filter's "Consultation date & time"
    if (convFrom) p.set('convFrom', convFrom) // Converted (payment) date range
    if (convTo) p.set('convTo', convTo)
    if (consultFrom) p.set('consultFrom', consultFrom) // coach's Consultation date range
    if (consultTo) p.set('consultTo', consultTo)
    if (attempt) p.set('attempt', attempt)   // attempt number (1..n)
    // The page's ONE date filter (2026-11-30): anything happened in the dates — booked, consulted,
    // converted or a dated row — whenever the lead registered. The reply then has per-event `counts`.
    if (anyFrom) p.set('anyFrom', anyFrom)
    if (anyTo) p.set('anyTo', anyTo)
    // Mega Filter list fields (tag/subtag/sugar/age/gender/professional/location) + HC status.
    if (tag && tag.length) p.set('tag', csv(tag))
    if (subtag && subtag.length) p.set('subtag', csv(subtag))
    if (sugar && sugar.length) p.set('sugar', csv(sugar))
    if (age && age.length) p.set('age', csv(age))
    if (gender && gender.length) p.set('gender', csv(gender))
    if (professional && professional.length) p.set('professional', csv(professional))
    if (location && location.length) p.set('location', csv(location))
    if (hcStatus) p.set('hcStatus', hcStatus)
    // Sales Board's demographic-columns status dropdown (see salesDashboard below).
    if (status) p.set('status', status)
    return req(`/appointments-page?${p.toString()}`)
  },
  // Sales Dashboard — the VSL-funnel formula dashboard metrics.
  // For each of `funnels` (comma list): every IST day it had a lead / appointment / payment.
  // basis (optional): fix | consult | conv | appt — that one event's days only (Fixed Appointments).
  salesDashboardFunnels: ({ funnels = '', basis = '' } = {}) =>
    req(`/sales-dashboard/funnels?${new URLSearchParams({ funnel: 'all', funnels, ...(basis ? { basis } : {}) }).toString()}`),
  salesDashboard: ({ funnel = 'all', from = '', to = '', batch = '', pay = '',
    setter = [], tag = [], subtag = [], sugar = [], age = [], gender = [], professional = [], location = [],
    apptFrom = '', apptTo = '', hc = [], hcStatus = '', level = [], status = '', basis = '' } = {}) => {
    const p = new URLSearchParams({ funnel })
    const csv = (v) => (Array.isArray(v) ? v.join(',') : v)
    if (from) p.set('from', from)
    if (to) p.set('to', to)
    if (batch) p.set('batch', batch)
    if (pay && pay !== 'all') p.set('pay', pay)
    if (setter && setter.length) p.set('setter', csv(setter))
    if (tag && tag.length) p.set('tag', csv(tag))
    if (subtag && subtag.length) p.set('subtag', csv(subtag))
    if (sugar && sugar.length) p.set('sugar', csv(sugar))
    if (age && age.length) p.set('age', csv(age))
    if (gender && gender.length) p.set('gender', csv(gender))
    if (professional && professional.length) p.set('professional', csv(professional))
    if (location && location.length) p.set('location', csv(location))
    if (apptFrom) p.set('apptFrom', apptFrom)
    if (apptTo) p.set('apptTo', apptTo)
    if (hc && hc.length) p.set('hc', csv(hc))
    if (hcStatus) p.set('hcStatus', hcStatus)
    if (level && level.length) p.set('level', csv(level)) // 1:1 consult level (level1, level2)
    // Sales Board's demographic-columns status dropdown — narrows row 2's
    // cards (calling activity, appointments, conversions, setters) the same
    // way it already narrows row 1's Age/Gender/... columns.
    if (status) p.set('status', status)
    // Funnel date-basis toggle: 'appt' (count each stage by the APPOINTMENT's own
    // date) vs 'activity' (count by when the action happened — booked/consulted/
    // paid today). Only affects the returned `funnelToggle` object, nothing else.
    if (basis) p.set('basis', basis)
    return req(`/sales-dashboard?${p.toString()}`)
  },
  // Daily conversion counts per health coach — the Goals dashboard's trend
  // chart. → { rows: [{ day, coach, n }] }. Same filters as salesDashboard,
  // minus the Mega Filter list fields (the trend chart doesn't need them).
  salesDashboardTrend: ({ funnel = 'all', from = '', to = '', batch = '', pay = '',
    setter = [], hc = [], hcStatus = '', level = [], status = '' } = {}) => {
    const p = new URLSearchParams({ funnel })
    const csv = (v) => (Array.isArray(v) ? v.join(',') : v)
    if (from) p.set('from', from)
    if (to) p.set('to', to)
    if (batch) p.set('batch', batch)
    if (pay && pay !== 'all') p.set('pay', pay)
    if (setter && setter.length) p.set('setter', csv(setter))
    if (hc && hc.length) p.set('hc', csv(hc))
    if (hcStatus) p.set('hcStatus', hcStatus)
    if (level && level.length) p.set('level', csv(level)) // 1:1 consult level (level1, level2)
    if (status) p.set('status', status)
    return req(`/sales-dashboard-trend?${p.toString()}`)
  },
  // Daily appointments-fixed per setter — the Goals dashboard's appointment
  // trend chart. → { rows: [{ day, setter, n }] }. Same filters as the
  // conversion trend above.
  salesDashboardApptTrend: ({ funnel = 'all', from = '', to = '', batch = '', pay = '',
    setter = [], hc = [], hcStatus = '', level = [], status = '', basis = '' } = {}) => {
    const p = new URLSearchParams({ funnel })
    const csv = (v) => (Array.isArray(v) ? v.join(',') : v)
    if (from) p.set('from', from)
    if (to) p.set('to', to)
    if (batch) p.set('batch', batch)
    if (pay && pay !== 'all') p.set('pay', pay)
    if (setter && setter.length) p.set('setter', csv(setter))
    if (hc && hc.length) p.set('hc', csv(hc))
    if (hcStatus) p.set('hcStatus', hcStatus)
    if (level && level.length) p.set('level', csv(level)) // 1:1 consult level (level1, level2)
    if (status) p.set('status', status)
    if (basis === 'appt') p.set('basis', 'appt')
    return req(`/sales-dashboard-appt-trend?${p.toString()}`)
  },
  // The leads behind one Sales-Dashboard tile → { leads }. `card` is the tile
  // key; `coachName`/`setterName` narrow the per-coach/per-setter tiles (by
  // name — distinct from the Mega Filter's id-list `hc`/`setter`).
  salesDashboardLeads: ({ funnel = 'all', from = '', to = '', batch = '', card = '', coachName = '', setterName = '',
    setter = [], tag = [], subtag = [], sugar = [], age = [], gender = [], professional = [], location = [],
    apptFrom = '', apptTo = '', hc = [], hcStatus = '', level = [], status = '', basis = '', pay = '' } = {}) => {
    const p = new URLSearchParams({ funnel, card })
    const csv = (v) => (Array.isArray(v) ? v.join(',') : v)
    if (from) p.set('from', from)
    if (to) p.set('to', to)
    if (batch) p.set('batch', batch)
    if (coachName) p.set('coachName', coachName)
    if (setterName) p.set('setterName', setterName)
    if (setter && setter.length) p.set('setter', csv(setter))
    if (tag && tag.length) p.set('tag', csv(tag))
    if (subtag && subtag.length) p.set('subtag', csv(subtag))
    if (sugar && sugar.length) p.set('sugar', csv(sugar))
    if (age && age.length) p.set('age', csv(age))
    if (gender && gender.length) p.set('gender', csv(gender))
    if (professional && professional.length) p.set('professional', csv(professional))
    if (location && location.length) p.set('location', csv(location))
    if (apptFrom) p.set('apptFrom', apptFrom)
    if (apptTo) p.set('apptTo', apptTo)
    if (hc && hc.length) p.set('hc', csv(hc))
    if (hcStatus) p.set('hcStatus', hcStatus)
    if (level && level.length) p.set('level', csv(level)) // 1:1 consult level (level1, level2)
    if (status) p.set('status', status)
    if (basis) p.set('basis', basis)
    // The Board's Paid / Free pick, so a tile's list is the same people as its number.
    if (pay && pay !== 'all') p.set('pay', pay)
    return req(`/sales-dashboard-leads?${p.toString()}`)
  },
  // Paged + server-filtered handovers → { rows, total }. `tab` scopes to the
  // console's tab (appointments / follow_up / partial / completed / not_converted).
  hcAppointmentsPage: ({ tab = '', limit = 20, offset = 0, q = '', coachIds = [], apptFrom = '', apptTo = '', ovStatus = [] } = {}) => {
    const p = new URLSearchParams({ funnel: 'all', limit: String(limit), offset: String(offset) })
    if (tab) p.set('tab', tab)
    if (ovStatus.length) p.set('ovStatus', ovStatus.join(','))  // Overall Leads status pick
    if (q) p.set('q', q)
    if (coachIds.length) p.set('coachIds', coachIds.join(','))
    if (apptFrom) p.set('apptFrom', apptFrom)
    if (apptTo) p.set('apptTo', apptTo)
    return req(`/hc/appointments?${p.toString()}`)
  },
  hcSetStatus: (phone, status) =>
    req(`/hc/appointments/${encodeURIComponent(phone)}/status?funnel=all`,
      { method: 'POST', body: JSON.stringify({ status }) }),
  syncRecordings: (days = 30) =>
    req('/caller/sync-recordings?funnel=all', { method: 'POST', body: JSON.stringify({ days }) }),
  hcDetail: (phone) =>
    req(`/hc/appointments/${encodeURIComponent(phone)}/detail?funnel=all`),
  hcComplete: (phone, data) =>
    req(`/hc/appointments/${encodeURIComponent(phone)}/complete?funnel=all`,
      { method: 'POST', body: JSON.stringify(data) }),
  // ---- telecaller auto-call engine ----
  rtTicket: () => req('/caller/rt-ticket?funnel=all', { method: 'POST' }),
  callerState: () => req('/caller/state?funnel=all'),
  dial: (phone) => req('/caller/dial?funnel=all', { method: 'POST', body: JSON.stringify({ phone }) }),
  hangup: ({ callId, phone } = {}) =>
    req('/caller/hangup?funnel=all', { method: 'POST', body: JSON.stringify({ callId, phone }) }),
  selfPause: (reason) => req('/caller/self-pause?funnel=all', { method: 'POST', body: JSON.stringify({ reason }) }),
  resumeCaller: (id) => req(`/caller/resume/${id}?funnel=all`, { method: 'POST' }),
  // Full SSE URL (EventSource can't send an Authorization header → auth via ?ticket).
  callerEventsUrl: (ticket) => `${BASE}/api/admin/caller/events?ticket=${encodeURIComponent(ticket)}`,
  // Custom-Audience CSV export (hashed phone + segment) — returns a Blob to download.
  audienceExport: async (segment) => {
    const res = await fetch(`${BASE}/api/admin/audience-export?segment=${encodeURIComponent(segment)}&funnel=all`, {
      headers: { Authorization: `Bearer ${getToken()}`, ...actHdr() },
    })
    if (!res.ok) throw new Error((await res.json().catch(() => ({})))?.error || 'export failed')
    return res.blob()
  },
  sheets: () => req('/sheets'),
  saveSheet: (url) => req('/sheets', { method: 'POST', body: JSON.stringify({ url }) }),
  syncSheet: () => req('/sheets/sync', { method: 'POST' }),
}
