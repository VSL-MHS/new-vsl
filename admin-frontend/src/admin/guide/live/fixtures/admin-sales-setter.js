// Sample data for the Sales Board's insight blocks (SetterInsights.jsx /
// CoachInsights.jsx) in the guide demo. Made-up names and numbers only. The lead lists
// reuse the setter / coach demos' own data.
import S from './setter.js'
import H from './hc.js'

const SETTERS = [
  { id: 701, name: 'Asha Demo' }, { id: 702, name: 'Ravi Demo' }, { id: 703, name: 'Meena Demo' }, { id: 704, name: 'Karan Demo' },
]
const fromSetter = (src) => S.find((r) => r.method === 'GET' && r.path.source === src)
const fromCoach = (src) => H.find((r) => r.method === 'GET' && r.path.source === src)

// Raw call-form answers as the server sends them: [[value, count], …]
const FIELDS = {
  age: [['35-44', 412], ['45-54', 338], ['above', 141], ['25-34', 129], ['18-24', 6], ['<18', 2]],
  gender: [['Male', 742], ['Female', 291], ['Others', 3]],
  sugar: [['200-250', 301], ['160-200', 236], ['250-300', 188], ['300 above', 171], ['<160', 52], ['No sugar', 22]],
  profession: [['Private', 352], ['Business', 241], ['House wife', 118], ['Others', 104], ['Private Employee', 44], ['Govt', 38],
    ['Retired', 35], ['Daily wages', 25], ['Daily Waiger', 11], ['Government Employee', 8], ['Un Employed', 2]],
  location: [['Chennai', 338], ['Coimbatore', 71], ['Madurai', 34], ['Salem', 31], ['Anna Nagar', 22], ['Velachery', 18], ['Tambaram', 15],
    ['Dharmapuri', 26], ['Tiruppur', 19], ['Erode', 18], ['Vellore', 17], ['Trichy', 6], ['Tiruchirappalli', 14], ['Tirunelveli', 13],
    ['Thanjavur', 12], ['Bangalore', 7], ['Kerala', 1], ['pondicherry', 1], ['mumbai', 1], ['Others', 2]],
  hba1c: [],
}
const TOTAL = 1500
const NAMES = ['Kavya', 'Arjun', 'Sneha', 'Imran', 'Divya', 'Rahul', 'Meera', 'Vikram', 'Anitha', 'Suresh', 'Lakshmi', 'Prakash']
function leads({ query }) {
  const field = query.field || 'age'
  const missing = query.missing === '1'
  let values = []
  try { values = JSON.parse(query.values || '[]') } catch { values = [] }
  const pairs = (FIELDS[field] || []).filter(([v]) => values.includes(v))
  const total = missing ? 64 : pairs.reduce((a, [, n]) => a + n, 0)
  const offset = Number(query.offset) || 0
  const rows = []
  for (let i = offset; i < Math.min(total, offset + 200); i++) {
    rows.push({
      phone: `98400${String(10000 + i).slice(-5)}`, name: `${NAMES[i % NAMES.length]} Demo`,
      registered_at: new Date(Date.now() - i * 3.6e6).toISOString(), setter_name: SETTERS[i % SETTERS.length].name,
      value: missing ? null : pairs[i % Math.max(1, pairs.length)]?.[0] || null,
    })
  }
  return { total, rows }
}

export default [
  { method: 'GET', path: /^\/setters$/, data: { setters: SETTERS } },
  // The setter demo's queue, each lead owned by one of the four demo setters.
  { method: 'GET', path: /^\/caller\/queue$/, data: (ctx) => {
    const r = fromSetter('^\\/caller\\/queue$').data(ctx)
    return { ...r, rows: (r.rows || []).map((x, i) => ({ ...x, assigned_user_id: SETTERS[i % SETTERS.length].id })) }
  } },
  // Caller insights Live / Record (2026-12-03): every lead in one status, so each row adds up.
  { method: 'GET', path: /^\/caller\/breakdown$/, data: (ctx) => {
    const rec = ctx?.query?.mode === 'record'
    const row = (id, u, np, cb, nb, fx, rs, sh, ns, ca, mv, cv) => ({ id, untouched: u, not_picked: np, call_back: cb, not_booked: nb,
      booked: fx + rs + sh + ns + ca, moved: 0, parked: 0, b_fixed: fx, b_rescheduled: rs, b_showed: sh, b_no_show: ns, b_cancelled: ca, c_noshow: Math.min(1, ca), c_resched: 0, c_fixed: ca - Math.min(1, ca), converted: cv,
      total: u + np + cb + nb + fx + rs + sh + ns + ca })
    return { mode: rec ? 'record' : 'live', setters: [
      row(701, 12, 40, 18, 30, 6, 2, 28, 3, 9, 7, 9), row(702, 8, 35, 11, 22, 4, 1, 19, 2, 6, 4, 5),
      row(703, 15, 28, 9, 19, 5, 3, 22, 1, 7, 2, 7), row(704, 4, 31, 14, 25, 3, 2, 15, 4, 5, 6, 3)] }
  } },
  { method: 'GET', path: /^\/caller\/breakdown\/leads$/, data: (ctx) => fromSetter('^\\/caller\\/queue$').data(ctx) },
  fromSetter('^\\/setters\\/leaderboard$'),
  fromSetter('^\\/setter\\/goals$'),
  { method: 'GET', path: /^\/setter\/response-time$/, data: { day: { leads: 18, called: 15, waiting: 3, avgSecs: 742 }, night: { leads: 9, called: 9, waiting: 0, avgSecs: 2310 } } },
  { method: 'GET', path: /^\/caller\/change-requests$/, data: { requests: [
    { id: 1, status: 'pending', lead_name: 'Kavya Demo', lead_phone: '9840011111', setter_id: 701, setter_name: 'Asha Demo', reason: 'Customer asked to move the 1:1 to Saturday.',
      appt_at: new Date(Date.now() + 864e5).toISOString(), lead_appt_at: new Date(Date.now() + 864e5).toISOString(), created_at: new Date(Date.now() - 36e5).toISOString() },
    { id: 2, status: 'approved', lead_name: 'Arjun Demo', lead_phone: '9840022222', setter_id: 702, setter_name: 'Ravi Demo', reason: 'Wrong slot picked on the call.',
      appt_at: new Date(Date.now() + 2 * 864e5).toISOString(), lead_appt_at: new Date(Date.now() + 2 * 864e5).toISOString(), created_at: new Date(Date.now() - 864e5).toISOString(), decided_by_name: 'Demo Admin' },
  ] } },
  { method: 'GET', path: /^\/sales\/setter-demographics$/, data: { total: TOTAL, fields: FIELDS } },
  { method: 'GET', path: /^\/sales\/setter-demographics\/leads$/, data: leads },
  // Sales → Health Coach
  fromCoach('^\\/hc\\/leaderboard'),
  fromCoach('^\\/hc\\/appointments\\/?$'),
  fromCoach('^\\/wa\\/conversations'),
  fromCoach('^\\/wa\\/messages\\/([^/]+)'),
].filter(Boolean)
