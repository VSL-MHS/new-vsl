// Team chat sample data for the guide demos — the same shapes routes/chat.js
// returns, kept in memory for the page's life. Each role signs in as a
// different person: admin = Super Admin (0), setter = Demo Setter (901),
// hc = Demo Coach (902).
const ME_BY_ROLE = { admin: 0, setter: 901, hc: 902 }
const PEOPLE = [
  { id: 0, name: 'Super Admin', role: 'super_admin', photo: null },
  { id: 901, name: 'Demo Setter', role: 'telecaller', photo: null },
  { id: 902, name: 'Demo Coach', role: 'health_coach', photo: null },
  { id: 903, name: 'Kavin Demo', role: 'telecaller', photo: null },
  { id: 904, name: 'Selvi Sample', role: 'telecaller', photo: null },
  { id: 905, name: 'Arun Example', role: 'manager', photo: null },
  { id: 906, name: 'Bhavani Demo', role: 'health_coach', photo: null },
]
const who = (id) => PEOPLE.find((p) => p.id === Number(id)) || { id, name: 'Someone', role: '' }
const ago = (min) => new Date(Date.now() - min * 60000).toISOString()

let nextRoom = 3
let nextMsg = 100
let nextFile = 900
const FILES = new Map()
// rooms: { id, kind, name, members: [{ id, admin, read }], msgs: [...] }
let ROOMS = null
function seed(me) {
  const other = me === 903 ? 904 : 903
  const sm = (sender, body, min, kind = 'text') => ({ id: nextMsg++, senderId: sender, kind, body, attachments: [], created_at: ago(min) })
  ROOMS = [
    { id: 1, kind: 'direct', name: null, members: [{ id: me, admin: false, read: 0 }, { id: other, admin: false, read: 0 }],
      msgs: [sm(other, 'Good morning! Did the new leads come in?', 70), sm(me, 'Yes, 12 so far. Calling them now 📞', 66), sm(other, 'Super. Tell me if any want a Tamil call back.', 64)] },
    { id: 2, kind: 'group', name: 'Morning team', members: [{ id: 905, admin: true, read: 0 }, { id: me, admin: false, read: 0 }, { id: 904, admin: false, read: 0 }, { id: 906, admin: false, read: 0 }],
      msgs: [sm(null, 'Arun Example created the group “Morning team”', 300, 'system'), sm(905, 'Team, target today is 15 bookings. Let’s go! 💪', 240),
        sm(904, 'On it 👍', 238), sm(906, 'Coaches are free from 11 am — book the 1:1s from then.', 30), sm(905, 'Please update the call notes before lunch.', 12)] },
  ]
  // What I have read: the direct chat fully except its last message; the group up to the morning messages.
  ROOMS[0].members[0].read = ROOMS[0].msgs[1].id
  ROOMS[0].members[1].read = ROOMS[0].msgs[2].id
  ROOMS[1].members[1].read = ROOMS[1].msgs[2].id
  for (const m of ROOMS[1].members) if (m.id !== me) m.read = ROOMS[1].msgs[ROOMS[1].msgs.length - 1].id
}
const rooms = (me) => { if (!ROOMS) seed(me); return ROOMS }
const roomOf = (me, id) => rooms(me).find((r) => r.id === Number(id) && r.members.some((m) => m.id === me))
const preview = (m) => (m.body ? m.body.slice(0, 120) : m.attachments.length ? (m.attachments[0].kind === 'image' ? '📷 Photo' : m.attachments[0].kind === 'audio' ? '🎤 Voice message' : `📎 ${m.attachments[0].name}`) : '')
const unreadOf = (r, me) => { const mm = r.members.find((m) => m.id === me); return r.msgs.filter((x) => x.id > mm.read && x.senderId !== me && x.kind !== 'system').length }
const sys = (r, body) => r.msgs.push({ id: nextMsg++, senderId: null, kind: 'system', body, attachments: [], created_at: new Date().toISOString() })
const fields = (body) => (typeof FormData !== 'undefined' && body instanceof FormData
  ? { body: body.get('body') || '', files: body.getAll('files') } : { body: body?.body || '', files: [] })

export default function chatRoutes(role) {
  const me = ME_BY_ROLE[role] ?? 901
  return [
    { method: 'GET', path: /^\/chat\/people$/, data: () => ({ me, people: PEOPLE.filter((p) => p.id !== me) }) },
    { method: 'GET', path: /^\/chat\/unread$/, data: () => ({ unread: rooms(me).filter((r) => r.members.some((m) => m.id === me)).reduce((n, r) => n + unreadOf(r, me), 0) }) },
    { method: 'GET', path: /^\/chat\/rooms$/, data: () => ({
      me,
      rooms: rooms(me).filter((r) => r.members.some((m) => m.id === me)).map((r) => {
        const last = r.msgs[r.msgs.length - 1]
        const op = r.kind === 'direct' ? who(r.members.find((m) => m.id !== me)?.id) : null
        return { id: r.id, kind: r.kind, name: r.kind === 'group' ? r.name : op.name, photo: null, role: op?.role || '', otherId: op?.id ?? null,
          members: r.members.length, unread: unreadOf(r, me), lastAt: last?.created_at,
          last: last ? { text: last.kind === 'system' ? last.body : preview(last), system: last.kind === 'system', mine: last.senderId === me, sender: last.senderId == null ? '' : who(last.senderId).name } : null }
      }).sort((a, b) => String(b.lastAt).localeCompare(String(a.lastAt))),
    }) },
    { method: 'POST', path: /^\/chat\/direct$/, data: ({ body }) => {
      const other = Number(body?.userId)
      let r = rooms(me).find((x) => x.kind === 'direct' && x.members.some((m) => m.id === me) && x.members.some((m) => m.id === other))
      if (!r) { r = { id: nextRoom++, kind: 'direct', name: null, members: [{ id: me, admin: false, read: 0 }, { id: other, admin: false, read: 0 }], msgs: [] }; ROOMS.push(r) }
      return { ok: true, roomId: r.id }
    } },
    { method: 'POST', path: /^\/chat\/groups$/, data: ({ body }) => {
      const r = { id: nextRoom++, kind: 'group', name: String(body?.name || 'Group'), msgs: [],
        members: [{ id: me, admin: true, read: 0 }, ...(body?.memberIds || []).map((id) => ({ id: Number(id), admin: false, read: 0 }))] }
      ROOMS.push(r); sys(r, `${who(me).name} created the group “${r.name}”`)
      return { ok: true, roomId: r.id }
    } },
    { method: 'GET', path: /^\/chat\/rooms\/(\d+)$/, data: ({ m }) => {
      const r = roomOf(me, m[1]); if (!r) return { __status: 404, body: { error: 'not found' } }
      return { me, room: { id: r.id, kind: r.kind, name: r.name, isAdmin: r.members.find((x) => x.id === me).admin },
        members: r.members.map((x) => ({ ...who(x.id), isAdmin: x.admin })) }
    } },
    { method: 'GET', path: /^\/chat\/rooms\/(\d+)\/messages$/, data: ({ m }) => {
      const r = roomOf(me, m[1]); if (!r) return { __status: 404, body: { error: 'not found' } }
      const mm = r.members.find((x) => x.id === me)
      if (r.msgs.length) mm.read = Math.max(mm.read, r.msgs[r.msgs.length - 1].id)
      const others = r.members.filter((x) => x.id !== me)
      return { me, readUpTo: others.length ? Math.min(...others.map((x) => x.read)) : 0, hasMore: false,
        messages: r.msgs.map((x) => ({ ...x, senderName: x.senderId == null ? '' : who(x.senderId).name, mine: x.senderId === me })) }
    } },
    { method: 'POST', path: /^\/chat\/rooms\/(\d+)\/messages$/, data: ({ m, body: raw }) => {
      const r = roomOf(me, m[1]); if (!r) return { __status: 404, body: { error: 'not found' } }
      const b = fields(raw)
      const atts = b.files.map((f) => {
        const id = nextFile++; FILES.set(String(id), f)
        const mime = f.type || 'application/octet-stream'
        return { id, name: f.name || 'file', mime, size: f.size, kind: /^image\//.test(mime) ? 'image' : /^audio\//.test(mime) ? 'audio' : /^video\//.test(mime) ? 'video' : 'file' }
      })
      const msg = { id: nextMsg++, senderId: me, kind: 'text', body: String(b.body || '').trim(), attachments: atts, created_at: new Date().toISOString() }
      r.msgs.push(msg); r.members.find((x) => x.id === me).read = msg.id
      // In the demo the others read it a few seconds later, so the ticks turn green.
      setTimeout(() => { for (const x of r.members) x.read = Math.max(x.read, msg.id) }, 4000)
      return { ok: true, message: { ...msg, senderName: who(me).name, mine: true } }
    } },
    { method: 'PUT', path: /^\/chat\/rooms\/(\d+)$/, data: ({ m, body }) => {
      const r = roomOf(me, m[1]); r.name = String(body?.name || r.name); sys(r, `${who(me).name} renamed the group to “${r.name}”`); return { ok: true }
    } },
    { method: 'POST', path: /^\/chat\/rooms\/(\d+)\/members$/, data: ({ m, body }) => {
      const r = roomOf(me, m[1]); const top = r.msgs.length ? r.msgs[r.msgs.length - 1].id : 0
      const add = (body?.userIds || []).map(Number).filter((id) => !r.members.some((x) => x.id === id))
      add.forEach((id) => r.members.push({ id, admin: false, read: top }))
      sys(r, `${who(me).name} added ${add.map((id) => who(id).name).join(', ')}`); return { ok: true, added: add }
    } },
    { method: 'DELETE', path: /^\/chat\/rooms\/(\d+)\/members\/(\d+)$/, data: ({ m }) => {
      const r = roomOf(me, m[1]); const uid = Number(m[2])
      r.members = r.members.filter((x) => x.id !== uid)
      sys(r, uid === me ? `${who(me).name} left` : `${who(me).name} removed ${who(uid).name}`)
      if (r.members.length && !r.members.some((x) => x.admin)) r.members[0].admin = true
      return { ok: true }
    } },
    { method: 'POST', path: /^\/chat\/rooms\/(\d+)\/admins\/(\d+)$/, data: ({ m, body }) => {
      const r = roomOf(me, m[1]); const x = r.members.find((y) => y.id === Number(m[2])); if (x) x.admin = body?.admin !== false; return { ok: true }
    } },
    // Live voice needs the real server's live channel — the demo has none, so the
    // listener stays quiet (the mic button still shows).
    { method: 'POST', path: /^\/chat\/rt-ticket$/, data: { __status: 404, body: { error: 'no live channel in the demo' } } },
    // Today's tags — one of each kind across the sample people.
    { method: 'GET', path: /^\/chat\/status$/, data: ({ query }) => {
      const ST = {
        901: { kind: 'available', label: 'Available' }, 902: { kind: 'leave', label: 'On leave' },
        903: { kind: 'available', label: 'Available' }, 904: { kind: 'perm', label: '2 hrs permission · 3:00 pm – 5:00 pm' },
        905: { kind: 'away', label: 'Not available', why: 'On a break' }, 906: { kind: 'half', label: 'Half day leave · 2nd half' },
      }
      const ids = String(query?.ids || '').split(',').map(Number)
      return { status: Object.fromEntries(ids.filter((i) => ST[i]).map((i) => [i, ST[i]])) }
    } },
    { method: 'GET', path: /^\/chat\/files\/(\d+)$/, data: ({ m }) => FILES.get(m[1]) || { __status: 404, body: { error: 'not found' } } },
  ]
}
