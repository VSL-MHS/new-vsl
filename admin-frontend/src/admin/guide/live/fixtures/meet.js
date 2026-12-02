// Google Meet sample data for the guide demos — the shapes routes/meet.js returns,
// kept in memory for the page's life. No Google call is ever made here.
const ago = (min) => new Date(Date.now() - min * 60000).toISOString()
const code = () => {
  const r = (n) => Array.from({ length: n }, () => 'abcdefghijkmnopqrstuvwxyz'[Math.floor(Math.random() * 25)]).join('')
  return `${r(3)}-${r(4)}-${r(3)}`
}
const DOMAIN = 'myheathschool.net'
const ACCOUNTS = new Map([[902, 'demo.coach@myheathschool.net'], [16, 'demo.coach@myheathschool.net']])
const LINKS = new Map([
  ['9000000207', { meeting_uri: 'https://meet.google.com/qrt-mnbv-xyz', meeting_code: 'qrt-mnbv-xyz', auto_record: true, created_at: ago(300) }],
  ['9000000205', { meeting_uri: 'https://meet.google.com/kdw-pqzs-hfa', meeting_code: 'kdw-pqzs-hfa', auto_record: true, created_at: ago(40) }],
])
const RECS = new Map([
  ['9000000207', [{ id: 11, status: 'copied', match_kind: 'link', start_at: ago(290), end_at: ago(252), size: 182000000, coach_name: 'Demo Coach', url: '/demo-consult.mp4' }]],
  ['9000000205', [{ id: 12, status: 'processing', match_kind: 'link', start_at: ago(35), end_at: ago(4), size: null, coach_name: 'Demo Coach', url: null }]],
])
let UNMATCHED = [
  { id: 21, start_at: ago(26 * 60), end_at: ago(26 * 60 - 31), participants: ['Guest', 'R K'], coach_id: 906, coach_name: 'Bhavani Demo',
    nearby: [{ phone: '9000000203', name: 'Ravi Sample', appt_at: ago(26 * 60 + 5) }, { phone: '9000000202', name: 'Meera Sample', appt_at: ago(26 * 60 - 40) }] },
  { id: 22, start_at: ago(50 * 60), end_at: ago(50 * 60 - 12), participants: ['Arun Example', 'Selvi Sample'], coach_id: 906, coach_name: 'Bhavani Demo', nearby: [] },
]

const phoneOf = (m) => decodeURIComponent(m[1])
export default function meetRoutes(role) {
  const coachId = role === 'hc' ? 902 : 16
  return [
    { method: 'GET', path: /^\/meet\/status$/, data: () => ({ configured: true, domain: DOMAIN, s3: true }) },
    { method: 'GET', path: /^\/meet\/accounts\/(\d+)$/, data: ({ m }) => {
      const e = ACCOUNTS.get(Number(m[1]))
      return { configured: true, domain: DOMAIN, account: e ? { user_id: Number(m[1]), google_email: e, checked_at: ago(600), updated_by: 'Super Admin', updated_at: ago(600) } : null }
    } },
    { method: 'POST', path: /^\/meet\/accounts\/(\d+)\/test$/, data: ({ body }) => {
      const e = String(body?.email || '').trim().toLowerCase()
      if (!e.endsWith(`@${DOMAIN}`)) throw new Error(`Use the coach's @${DOMAIN} account — the app can only act for that Workspace.`)
      return { email: e, ok: true }
    } },
    { method: 'PUT', path: /^\/meet\/accounts\/(\d+)$/, data: ({ m, body }) => {
      const e = String(body?.email || '').trim().toLowerCase()
      if (!e) { ACCOUNTS.delete(Number(m[1])); return { account: null } }
      if (!e.endsWith(`@${DOMAIN}`)) throw new Error(`Use the coach's @${DOMAIN} account — the app can only act for that Workspace.`)
      ACCOUNTS.set(Number(m[1]), e)
      return { account: { user_id: Number(m[1]), google_email: e, checked_at: new Date().toISOString(), updated_by: 'Super Admin', updated_at: new Date().toISOString() } }
    } },
    { method: 'GET', path: /^\/meet\/lead\/([^/]+)$/, data: ({ m }) => {
      const p = phoneOf(m)
      const email = ACCOUNTS.get(coachId) || null
      return { configured: true, hasAccount: Boolean(email), coachEmail: email, coachName: 'Demo Coach', link: LINKS.get(p) || null, recordings: RECS.get(p) || [] }
    } },
    { method: 'POST', path: /^\/meet\/lead\/([^/]+)\/link$/, data: ({ m }) => {
      const p = phoneOf(m)
      if (LINKS.has(p)) return { link: LINKS.get(p), reused: true }
      const c = code()
      const l = { meeting_uri: `https://meet.google.com/${c}`, meeting_code: c, auto_record: true, created_at: new Date().toISOString() }
      LINKS.set(p, l)
      return { link: l, reused: false }
    } },
    { method: 'POST', path: /^\/meet\/lead\/([^/]+)\/own-link$/, data: ({ m, body }) => {
      const c = String(body?.url || '').trim().toLowerCase().match(/([a-z]{3})-?([a-z]{4})-?([a-z]{3})(?:[/?#].*)?$/)
      if (!c) throw new Error('Paste a Google Meet link like meet.google.com/abc-defg-hij.')
      const code = `${c[1]}-${c[2]}-${c[3]}`
      const l = { meeting_uri: `https://meet.google.com/${code}`, meeting_code: code, auto_record: false, own: true, created_at: new Date().toISOString() }
      LINKS.set(phoneOf(m), l)
      return { link: l }
    } },
    { method: 'GET', path: /^\/meet\/unmatched$/, data: () => ({ rows: role === 'admin' ? UNMATCHED : [] }) },
    { method: 'POST', path: /^\/meet\/recordings\/(\d+)\/(assign|ignore)$/, data: ({ m }) => {
      UNMATCHED = UNMATCHED.filter((r) => r.id !== Number(m[1]))
      return { ok: true }
    } },
  ]
}
