// Sample data for one batch of admin sub-page demos (see admin.js). Made-up data only:
// every name, phone and number below is invented for the guide.
//
// Screens: sales-leads, sales-attendance, sales-wati,
// users-my-profile, notifications. (tactical-meeting-view plays on the data in
// admin-a.js.) This table is checked before A and B, so it only answers while
// one of ITS screens is playing (the demo frame's ?screen=).
const MY_SCREENS = ['sales-leads', 'sales-attendance', 'sales-wati', 'users-my-profile', 'notifications']
const SCREEN = (() => { try { return new URLSearchParams(location.search).get('screen') || '' } catch { return '' } })()
const MINE = MY_SCREENS.includes(SCREEN)

// ---- dates -----------------------------------------------------------------
const pad = (n) => String(n).padStart(2, '0')
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
const today = new Date()
const dayOff = (n) => { const d = new Date(today); d.setDate(d.getDate() + n); return ymd(d) }
const minsAgo = (n) => new Date(Date.now() - n * 60000).toISOString()
const atDay = (n, h, m = 0) => { const d = new Date(today); d.setDate(d.getDate() + n); d.setHours(h, m, 0, 0); return d.toISOString() }

// ---- people ----------------------------------------------------------------
const SETTERS = [
  { id: 701, name: 'Asha Demo' }, { id: 702, name: 'Ravi Demo' }, { id: 703, name: 'Meena Demo' }, { id: 704, name: 'Karan Demo' },
]
const COACHES = [
  { id: 711, name: 'Dr. Priya Demo' }, { id: 712, name: 'Neha Demo' }, { id: 713, name: 'Rahul Demo' },
]
const USERS = [
  ...SETTERS.map((u) => ({ ...u, role: 'telecaller', phone: `90000007${u.id - 690}`, enabled: true, seniority: 'junior' })),
  ...COACHES.map((u) => ({ ...u, role: 'health_coach', phone: `90000007${u.id - 690}`, enabled: true, seniority: 'senior' })),
]

// ---- Sales → Leads (arrivals list) ------------------------------------------
const LANDING = { 199: 'https://consult.example.org/', '199-mnj': 'https://consult.myhealthschool.example/', 50: 'https://example.org/' }
const FIRST = ['Asha', 'Bhavna', 'Chetan', 'Deepa', 'Esha', 'Farhan', 'Gita', 'Hari', 'Isha', 'Jatin', 'Kavya', 'Lalit',
  'Mohan', 'Nisha', 'Pooja', 'Rekha', 'Sanjay', 'Tara', 'Uday', 'Vani']
const OUTCOMES = [null, 'completed', 'dnp', 'follow_up', 'not_interested', 'completed', 'dnp', null]
const LEADS = []
for (let i = 0; i < 28; i++) {
  const fk = ['199', '199-mnj', '199', '50'][i % 4]
  const setter = i % 5 === 2 ? null : SETTERS[i % SETTERS.length]
  const outcome = setter ? OUTCOMES[i % OUTCOMES.length] : null
  const pay = i % 6 === 3 ? 'failed' : i % 4 === 1 ? null : 'success'
  const reg = minsAgo(12 + i * 47)
  const appt = outcome === 'completed'
  LEADS.push({
    _fk: fk,
    arr_id: 9000 + i,
    lead_id: 618400 - i * 37, // Sales → Leads' Lead ID column (2026-12-03)
    registered_at: reg,
    name: `${FIRST[i % FIRST.length]} Demo`,
    phone: `90000007${pad(i + 10)}`,
    pay_phone: pay === 'success' && i % 7 === 0 ? `90000008${pad(i + 10)}` : null,
    landing_page_url: LANDING[fk],
    funnel: 'paid',
    paid: pay === 'success',
    payment_status: pay,
    lead_pay_status: i === 9 ? 'manual' : pay,
    online_booking: pay === 'success' ? 'Yes' : null,
    offline_booking: i === 14 ? 'Yes' : null,
    batch_code: null,
    setter_id: setter?.id || null,
    setter_name: setter?.name || null,
    first_call_at: setter ? new Date(new Date(reg).getTime() + (4 + i * 3) * 60000).toISOString() : null,
    outcome,
    note_lead_tag: outcome === 'not_interested' ? 'JUNK' : null,
    outcome_subtag: outcome === 'follow_up' ? 'call_back_later' : null,
    sugar_level: setter ? ['150-200', '200-250', 'Above 250', 'Below 150'][i % 4] : null,
    age: setter ? ['35-45', '45-55', '55-65'][i % 3] : null,
    gender: setter ? (i % 2 ? 'Female' : 'Male') : null,
    professional: setter ? ['Business', 'Salaried', 'Retired', 'Homemaker'][i % 4] : null,
    location: setter ? ['Chennai', 'Coimbatore', 'Madurai', 'Bengaluru'][i % 4] : null,
    appt_dt: appt ? atDay(1 + (i % 3), 11 + (i % 5)) : null,
    coach_name: appt ? COACHES[i % COACHES.length].name : null,
    hc_user_id: appt ? COACHES[i % COACHES.length].id : null,
    hc_status: null,
    hc_data: null,
    remarks: outcome === 'completed' ? 'Keen to start. Booked a 1:1 for this week.' : outcome === 'follow_up' ? 'Asked to call back in the evening.' : null,
    recording_url: null,
    is_duplicate: i % 7 === 4,
    already_converted: i === 20,
    // Sales → Paid Leads: on the L1 / L2 paid sheets → Already Paid + Paid Date columns.
    paid_sheet: i % 9 === 2,
    paid_sheet_on: i % 9 === 2 ? new Date(Date.now() - (40 + i) * 86400000).toISOString().slice(0, 10) : null,
    paid_sheet_level: i % 9 === 2 ? (i % 2 ? 'L1 & L2' : 'L1') : null,
  })
}
const csv = (v) => String(v || '').split(',').map((s) => s.trim()).filter(Boolean)
const statusOf = (r) => (r.lead_pay_status === 'manual' ? 'offline_paid' : r.offline_booking === 'Yes' ? 'offline_booked'
  : r.paid ? 'payment_success' : r.payment_status === 'failed' ? 'payment_failed' : 'order_created')
function mirrorLeads({ query = {} }) {
  const q = String(query.q || '').toLowerCase()
  const pays = csv(query.pay); const setters = csv(query.setter)
  const rows = LEADS.filter((r) => (!query.funnel || query.funnel === 'all' || r._fk === query.funnel)
    && (!q || r.name.toLowerCase().includes(q) || r.phone.includes(q) || String(r.setter_name || '').toLowerCase().includes(q))
    && (query.assign !== 'assigned' || r.setter_id) && (query.assign !== 'unassigned' || !r.setter_id)
    && (query.dup !== 'duplicate' || r.is_duplicate) && (query.dup !== 'unique' || !r.is_duplicate)
    && (!pays.length || pays.includes(statusOf(r)))
    && (!setters.length || setters.includes(String(r.setter_id))))
  const limit = Number(query.limit) || 100; const offset = Number(query.offset) || 0
  return { rows: rows.slice(offset, offset + limit), total: rows.length }
}
const FILTER_OPTIONS = {
  lead_tag: ['Appointment Fixed', 'Follow up', 'Junk', 'Not interested'],
  outcome_subtag: ['call_back_later'],
  tag_subtags: { 'Follow up': ['call_back_later'] },
  sugar_level: ['Below 150', '150-200', '200-250', 'Above 250'],
  age: ['35-45', '45-55', '55-65'],
  gender: ['Female', 'Male'],
  professional: ['Business', 'Homemaker', 'Retired', 'Salaried'],
  location: ['Bengaluru', 'Chennai', 'Coimbatore', 'Madurai'],
}
function timeline({ m }) {
  const lead = LEADS.find((r) => r.phone === decodeURIComponent(m[1])) || LEADS[0]
  const t0 = new Date(lead.registered_at).getTime()
  const at = (mins) => new Date(t0 + mins * 60000).toISOString()
  const ev = [
    { at: at(0), kind: 'registered', title: 'Registered', tags: [{ text: '199 funnel', tone: 'funnel' },
      lead.paid ? { text: 'Payment successful', tone: 'green' } : { text: 'Order created', tone: 'amber' }] },
  ]
  if (lead.is_duplicate) ev.push({ at: at(-2880), kind: 'registered', title: 'Registered', badge: 'visit 1 · first' })
  if (lead.setter_name) {
    ev.push({ at: at(2), kind: 'assigned', title: 'Assigned to setter', detail: lead.setter_name, badge: '1st' })
    ev.push({ at: at(9), kind: 'call', title: `Call by ${lead.setter_name}`, badge: '1st attempt',
      tag: { text: lead.outcome === 'completed' ? 'Appointment fixed' : 'Did not pick', tone: lead.outcome === 'completed' ? 'green' : 'amber' },
      detail: lead.remarks || null })
  }
  if (lead.appt_dt) ev.push({ at: lead.appt_dt, kind: 'appt_pending', title: `1:1 scheduled · ${lead.coach_name}`, detail: 'Awaiting the consult', tag: { text: 'Scheduled', tone: 'amber' } })
  return { events: ev.sort((a, b) => (a.at < b.at ? -1 : 1)), summary: { visits: lead.is_duplicate ? 2 : 1 } }
}

// ---- Sales → Attendance + Notifications (leave + blocked) -------------------
const LEAVES = [
  { id: 51, coachId: 712, coachName: 'Neha Demo', from: dayOff(2), to: dayOff(2), duration: 'half', status: 'pending', createdAt: minsAgo(90) },
  { id: 52, coachId: 713, coachName: 'Rahul Demo', from: dayOff(5), to: dayOff(6), duration: 'full', status: 'pending', createdAt: minsAgo(40) },
]
const BLOCKED = [
  { id: 704, name: 'Karan Demo', auto_pause_reason: 'inactivity', auto_paused_at: minsAgo(25) },
]
const MARK_CYCLE = ['full', 'full', '1st', 'full', '2hrs', 'full', '2nd']
function attendance({ query }) {
  const [y, mo] = String(query?.month || '').split('-').map(Number)
  const marks = {}
  if (!y || !mo) return { marks }
  const last = (y === today.getFullYear() && mo === today.getMonth() + 1) ? today.getDate() - 1
    : (new Date(y, mo - 1, 1) < today ? new Date(y, mo, 0).getDate() : 0)
  for (const [k, u] of [...SETTERS, ...COACHES].entries()) {
    for (let d = 1; d <= last; d++) {
      if (new Date(y, mo - 1, d).getDay() === 0) continue // Sundays off
      if ((d + k) % 9 === 0) continue // the odd unmarked day
      marks[`${u.id}:${d}`] = MARK_CYCLE[(d + k) % MARK_CYCLE.length]
    }
  }
  return { marks }
}

// ---- Sales → WATI -------------------------------------------------------------
const CHATS = [
  { wa_id: '919000000711', name: 'Asha Demo', unread: 2, msgs: [
    ['out', 'template', 'Welcome to My Health School! Your 1:1 consult link will follow shortly.', 300],
    ['in', 'text', 'Thank you. What time is my consult?', 42],
    ['in', 'text', 'Can I bring my latest sugar report?', 40],
  ] },
  { wa_id: '919000000712', name: 'Bhavna Demo', unread: 0, msgs: [
    ['in', 'text', 'Hello, I paid ₹199. Please confirm.', 200],
    ['out', 'text', 'Payment received, thank you! Our setter will call you today.', 190],
  ] },
  { wa_id: '919000000713', name: 'Chetan Demo', unread: 1, msgs: [
    ['out', 'template', 'Your appointment is booked for tomorrow at 11:00 am.', 600],
    ['in', 'text', 'Can we move it to the evening?', 15],
  ] },
  { wa_id: '919000000714', name: 'Deepa Demo', unread: 0, msgs: [
    ['in', 'text', 'Is the programme online or in person?', 1500],
    ['out', 'text', 'It is fully online. Your coach will explain everything on the call.', 1490],
  ] },
]
let msgSeq = 1
for (const c of CHATS) {
  c.messages = c.msgs.map(([direction, type, text, ago]) => ({ id: msgSeq++, direction, type, text, created_at: minsAgo(ago) }))
}
const convos = () => ({
  watiConfigured: true,
  conversations: CHATS.map((c) => {
    const last = c.messages[c.messages.length - 1]
    return { wa_id: c.wa_id, name: c.name, text: last.text, direction: last.direction, created_at: last.created_at, unread: c.unread }
  }).sort((a, b) => (a.created_at < b.created_at ? 1 : -1)),
})
const chatOf = (m) => CHATS.find((c) => c.wa_id === decodeURIComponent(m[1]))

// ---- Sales → Settings ---------------------------------------------------------
let RECIPIENTS = [
  { telegramId: '7000000701', role: 'manager', label: 'Sunita Demo' },
  { telegramId: '7000000702', role: 'setter', label: 'Asha Demo' },
]
let PAGE_BLOCK = { enabled: true, minutes: 30 }

// ---- users-my-profile: open on the Profile page ---------------------------------
// The super admin's name card opens Users, so the demo starts on the Profile page
// itself (where staff without the Users page land). Seeded into the frame's
// in-memory storage only, once the sandbox has installed it — never real storage.
if (SCREEN === 'users-my-profile') {
  const seed = (tries = 0) => {
    try {
      if (window.localStorage.getItem('vsl_admin_token') === 'guide-demo') {
        window.localStorage.setItem('vslps:admin:adm-tab', JSON.stringify({ t: Date.now(), v: 'profile' }))
        return
      }
    } catch { /* ignore */ }
    if (tries < 20) setTimeout(() => seed(tries + 1), 0)
  }
  queueMicrotask(() => seed())
}

const ROUTES = [
  { method: 'GET', path: /^\/users$/, data: () => USERS.map((u) => ({ ...u })) },
  { method: 'GET', path: /^\/setters$/, data: { setters: SETTERS } },
  { method: 'GET', path: /^\/health-coaches$/, data: { coaches: COACHES } },
  // Leads
  { method: 'GET', path: /^\/caller\/mirror-leads$/, data: mirrorLeads },
  { method: 'GET', path: /^\/mirror-filter-options$/, data: FILTER_OPTIONS },
  { method: 'GET', path: /^\/lead-timeline\/([^/]+)$/, data: timeline },
  // Attendance + leave + blocked
  { method: 'GET', path: /^\/attendance$/, data: attendance },
  { method: 'POST', path: /^\/attendance$/, data: { ok: true } },
  { method: 'GET', path: /^\/leave-requests$/, data: () => ({ requests: LEAVES.map((l) => ({ ...l })) }) },
  { method: 'POST', path: /^\/leave-requests\/(\d+)\/decide$/, data: ({ m, body }) => {
    const l = LEAVES.find((x) => x.id === Number(m[1])); if (l) l.status = body?.decision || 'approved'
    return { ok: true }
  } },
  { method: 'GET', path: /^\/caller\/blocked$/, data: () => ({ blocked: BLOCKED.map((b) => ({ ...b })) }) },
  { method: 'POST', path: /^\/caller\/resume\/(\d+)$/, data: ({ m }) => {
    const i = BLOCKED.findIndex((b) => b.id === Number(m[1])); if (i >= 0) BLOCKED.splice(i, 1)
    return { ok: true }
  } },
  // WATI
  { method: 'GET', path: /^\/wa\/conversations$/, data: convos },
  { method: 'GET', path: /^\/wa\/messages\/([^/]+)$/, data: ({ m }) => (chatOf(m)?.messages || []).map((x) => ({ ...x })) },
  { method: 'POST', path: /^\/wa\/read\/([^/]+)$/, data: ({ m }) => { const c = chatOf(m); if (c) c.unread = 0; return { ok: true } } },
  { method: 'POST', path: /^\/wa\/send$/, data: ({ body }) => {
    const c = CHATS.find((x) => x.wa_id === body?.waId)
    const message = { id: msgSeq++, direction: 'out', type: 'text', text: String(body?.text || ''), created_at: new Date().toISOString() }
    if (c) c.messages.push(message)
    return { ok: true, message }
  } },
  // Settings
  { method: 'GET', path: /^\/setter\/goals$/, data: { goals: { twohr: 5, half: 10, full: 20, monthly: 60 } } },
  { method: 'POST', path: /^\/setter\/goals$/, data: { ok: true } },
  { method: 'GET', path: /^\/hc\/goals$/, data: { goals: { twohr: 5, half: 10, full: 20, monthly: 25 } } },
  { method: 'POST', path: /^\/hc\/goals$/, data: { ok: true } },
  { method: 'GET', path: /^\/telegram\/recipients$/, data: () => ({ recipients: RECIPIENTS.map((r) => ({ ...r })) }) },
  { method: 'POST', path: /^\/telegram\/recipients$/, data: ({ body }) => { RECIPIENTS = (body?.recipients || []).map((r) => ({ ...r })); return { recipients: RECIPIENTS } } },
  { method: 'POST', path: /^\/telegram\/test$/, data: { ok: true } },
  { method: 'GET', path: /^\/caller\/page-block$/, data: () => ({ ...PAGE_BLOCK }) },
  { method: 'POST', path: /^\/caller\/page-block$/, data: ({ body }) => { PAGE_BLOCK = { enabled: !!body?.enabled, minutes: Number(body?.minutes) || 30 }; return { ...PAGE_BLOCK } } },
  { method: 'POST', path: /^\/caller\/run-block-check$/, data: { blocked: [] } },
]

export default MINE ? ROUTES : []
