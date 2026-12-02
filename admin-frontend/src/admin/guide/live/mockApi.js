/* Sample-data API for the guide demos (see sandbox.js). Each role has a route
   table in ./fixtures — { method?, path: RegExp, data: value | ({ m, query, body }) => value }.
   The path is what follows /api/admin (or the /af path for Ad Farmer), without
   ?funnel=. First match wins: the role's table, then the shared one. Anything
   unmatched answers [] for a read and { ok: true } for a write, so a page still
   renders (empty) and an action still "succeeds" — but nothing real happens. */
import common from './fixtures/common.js'
import admin from './fixtures/admin.js'
import setter from './fixtures/setter.js'
import hc from './fixtures/hc.js'
import chatRoutes from './fixtures/chat.js'
import meetRoutes from './fixtures/meet.js'

const ROLE = { admin, setter, hc }

// Pay Support (demo only): requests + messages kept in window.name, so one tab can
// show the coach's side, then the admin's side of the same conversation.
function psStore() { try { const v = JSON.parse(window.name || '{}'); return v.ps || { reqs: [], msgs: [], seq: 1 } } catch { return { reqs: [], msgs: [], seq: 1 } } }
function psSave(ps) { let v = {}; try { v = JSON.parse(window.name || '{}') } catch { v = {} } v.ps = ps; window.name = JSON.stringify(v) }
function psRoutes(role) {
  const now = () => new Date().toISOString()
  const live = (r) => !r.closed_at && r.live_at && Date.now() - new Date(r.live_at).getTime() < 30000
  const view = (r) => ({ ...r, live: live(r) })
  const coachMe = { id: 16, name: 'Demo Coach' }
  const add = (ps, r, sender, body, verify = false) => {
    const m = { id: ps.seq++, request_id: r.id, sender, sender_id: sender === 'coach' ? 16 : null, sender_name: sender === 'coach' ? coachMe.name : 'Super Admin', body, attachments: [], created_at: now(),
      kind: verify ? 'verify' : 'msg', v_status: verify ? 'pending' : null }
    ps.msgs.push(m); r.last_msg_at = m.created_at
    if (sender === 'coach') r.team_unread++; else r.coach_unread++
    return m
  }
  return [
    // Desktop notifications (demo): a throw-away public key; nothing is really pushed.
    { method: 'GET', path: /^\/push\/key$/, data: () => ({ publicKey: 'BE9DSHEm3cJn9xjpdrEkljF0NWYJ7jU0pQRZNwvHSz__Q77wJVosOzhtnpVgUEDaEoc1tLnIQhXRmvNGZr22dPI' }) },
    { method: 'POST', path: /^\/push\/(subscribe|unsubscribe|test)$/, data: () => ({ ok: true }) },
    // Lead claims (demo): the setter's Send for approval → Sales → Requests → Lead Claims.
    { method: 'POST', path: /^\/caller\/claim\/[^/]+$/, data: ({ m, body }) => {
      const ps = psStore(); ps.claims = ps.claims || []
      const phone = decodeURIComponent(m[0].split('/').pop())
      ps.claims.push({ id: ps.seq++, lead_phone: phone, lead_name: phone === '9840011223' ? 'Lakshmi Narayanan' : 'Lalitha Raman', setter_name: 'Demo Setter',
        owner_name: phone === '9840011223' ? 'Keerthana' : '', from_name: '', note: body || {}, status: 'pending', result: '', created_at: now() })
      psSave(ps); return { ok: true }
    } },
    { method: 'GET', path: /^\/lead-claims$/, data: () => ({ requests: [...(psStore().claims || [])].reverse() }) },
    { method: 'GET', path: /^\/caller\/lead-claims$/, data: () => ({ requests: [...(psStore().claims || [])].reverse() }) },
    { method: 'POST', path: /^\/lead-claims\/\d+\/decide$/, data: ({ m, body }) => {
      const ps = psStore(); const id = Number(m[0].split('/')[2]); const r = (ps.claims || []).find((x) => x.id === id)
      if (r) { r.status = body?.decision; r.from_name = r.owner_name; r.decided_by_name = 'Super Admin'; r.result = body?.decision === 'approved' ? 'saved' : '' }
      psSave(ps); return { ok: true, status: body?.decision, result: r?.result || '' }
    } },
    { method: 'POST', path: /^\/pay-support$/, data: ({ body }) => {
      const ps = psStore(); const b = body || {}
      let r = [...ps.reqs].reverse().find((x) => x.lead_phone === b.phone)
      if (!r) {
        r = { id: ps.seq++, lead_phone: b.phone, lead_name: b.name || '', coach_id: 16, coach_name: coachMe.name, emi_provider: b.provider || '', paid_amount: b.amount || '',
          payment_date: b.paymentDate || '', status: 'pending', handler_id: null, handler_name: '', team_unread: 0, coach_unread: 0, created_at: now(), live_at: now(), closed_at: null }
        ps.reqs.push(r)
        add(ps, r, 'coach', `Verification needed — ${r.lead_name} (${r.lead_phone}) · EMI via ${String(r.emi_provider).replace(/\b\w/g, (c) => c.toUpperCase())}${r.paid_amount ? ` · ₹${r.paid_amount}` : ''}${r.payment_date ? ` · paid ${r.payment_date}` : ''}`, true)
      } else {
        const changed = r.emi_provider !== (b.provider || '') || r.paid_amount !== (b.amount || '') || r.payment_date !== (b.paymentDate || '')
        Object.assign(r, { emi_provider: b.provider || '', paid_amount: b.amount || '', payment_date: b.paymentDate || '', live_at: now(), closed_at: null })
        if (changed) { r.status = 'pending'; add(ps, r, 'coach', `Verification needed — ${r.lead_name} (${r.lead_phone}) · EMI via ${String(r.emi_provider).replace(/\b\w/g, (c) => c.toUpperCase())}${r.paid_amount ? ` · ₹${r.paid_amount}` : ''}`, true) }
      }
      psSave(ps)
      return { request: view(r), messages: ps.msgs.filter((m) => m.request_id === r.id) }
    } },
    { method: 'GET', path: /^\/pay-support\/mine$/, data: ({ query }) => {
      const ps = psStore(); const r = [...ps.reqs].reverse().find((x) => x.lead_phone === query.phone)
      return { request: r ? view(r) : null }
    } },
    { method: 'GET', path: /^\/pay-support$/, data: ({ query }) => {
      const ps = psStore(); const st = query.status || 'all'
      const rows = ps.reqs.filter((r) => st === 'all' || r.status === st).map((r) => ({ ...view(r), last_body: [...ps.msgs].reverse().find((m) => m.request_id === r.id)?.body || '' }))
        .sort((a, b) => (b.live - a.live) || String(b.last_msg_at).localeCompare(String(a.last_msg_at)))
      const n = (f) => ps.reqs.filter(f).length
      return { requests: rows, counts: { pending: n((r) => r.status === 'pending'), approved: n((r) => r.status === 'approved'), denied: n((r) => r.status === 'denied'), all: ps.reqs.length, live: n(live) } }
    } },
    { method: 'GET', path: /^\/pay-support\/(\d+)$/, data: ({ m }) => {
      const ps = psStore(); const r = ps.reqs.find((x) => String(x.id) === m[1])
      if (!r) return { __status: 404, body: { error: 'not found' } }
      if (role === 'hc') r.coach_unread = 0; else r.team_unread = 0
      psSave(ps)
      return { request: view(r), messages: ps.msgs.filter((x) => x.request_id === r.id), side: role === 'hc' ? 'coach' : 'team' }
    } },
    { method: 'POST', path: /^\/pay-support\/(\d+)\/messages$/, data: ({ m, body }) => {
      const ps = psStore(); const r = ps.reqs.find((x) => String(x.id) === m[1])
      const text = body instanceof FormData ? String(body.get('body') || '') : String(body?.body || '')
      const msg = add(ps, r, role === 'hc' ? 'coach' : 'team', text)
      if (role !== 'hc' && !r.handler_name) r.handler_name = 'Super Admin'
      psSave(ps); return { ok: true, message: msg }
    } },
    { method: 'POST', path: /^\/pay-support\/messages\/(\d+)\/decision$/, data: ({ m, body }) => {
      const ps = psStore(); const card = ps.msgs.find((x) => String(x.id) === m[1] && x.kind === 'verify')
      if (!card) return { __status: 404, body: { error: 'not a verification' } }
      const r = ps.reqs.find((x) => x.id === card.request_id)
      if (card.v_status === body.decision) return { ok: true, unchanged: true, message: null, card, request: view(r) }
      card.v_status = body.decision
      const latest = [...ps.msgs].reverse().find((x) => x.request_id === r.id && x.kind === 'verify')
      r.status = latest.v_status; r.handler_name = r.handler_name || 'Super Admin'
      const msg = add(ps, r, 'team', body.decision === 'approved' ? 'EMI approved' : 'EMI denied')
      psSave(ps); return { ok: true, message: msg, card, request: view(r) }
    } },
    { method: 'POST', path: /^\/pay-support\/(\d+)\/live$/, data: ({ m }) => { const ps = psStore(); const r = ps.reqs.find((x) => String(x.id) === m[1]); if (r) { r.live_at = now(); r.closed_at = null; psSave(ps) } return { ok: true } } },
    { method: 'POST', path: /^\/pay-support\/(\d+)\/close$/, data: ({ m }) => { const ps = psStore(); const r = ps.reqs.find((x) => String(x.id) === m[1]); if (r) { r.closed_at = now(); psSave(ps) } return { ok: true } } },
  ]
}

export async function mockApi(role, method, path, query, body, isAf = false) {
  const routes = [...psRoutes(role), ...meetRoutes(role), ...(ROLE[role] || []), ...chatRoutes(role), ...common]
  for (const r of routes) {
    if (r.method && r.method !== method) continue
    if (!!r.af !== !!isAf) continue
    const m = path.match(r.path)
    if (m) return typeof r.data === 'function' ? r.data({ m, query, body, role }) : r.data
  }
  return method === 'GET' ? [] : { ok: true }
}
