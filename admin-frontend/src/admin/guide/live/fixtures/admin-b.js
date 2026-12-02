// Sample data for half of the admin guide demos (see admin.js). Made-up data only:
// every name, phone, email and number below is invented for the guide.
//
// Screens: Sales Board, Fixed Appointments, Board (setter / HC), All Users,
// All Controls, Audit Logs. The numbers tie out with each other:
//   Sales Board "This month" (all levels): 1,240 leads → 312 appointments fixed
//   (= the setters' Appoint Fixed) → 236 consultations → 58 converted (= the
//   coaches' conversions) → revenue ₹8,11,420 (coach-entered paid amounts).
// The sandbox iframe reloads on every replay, so the in-memory user list below
// starts fresh each time a demo plays.

import { shapeRows } from '../../../adfarmer/lib/leads.js'
import { shapeConversionRows } from '../../../adfarmer/lib/conversions.js'
import { sheetFigures as afSheet, adsDataFigures as afAdsData, resultsFigures as afResults, creativeFigures as afCreative, dashboardFigures as afDashboard } from '../../../adfarmer/lib/figures.js'

const DAY = 864e5
const pad = (n) => String(n).padStart(2, '0')
const ymdOf = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
const dayOff = (n) => ymdOf(new Date(Date.now() + n * DAY))
const isoAt = (n, h, m = 0) => { const d = new Date(Date.now() + n * DAY); d.setHours(h, m, 0, 0); return d.toISOString() }

/* ---------------------------------------------------------------- users -- */
const P = (keys) => Object.fromEntries(keys.map((k) => [k, { view: true, edit: true }]))
const SETTER_BASE = ['setter:dashboard', 'setter:assigned', 'setter:all', 'setter:notifications']
const HCW_BASE = ['hcw:dashboard', 'hcw:appointments', 'hcw:appointments:all', 'hcw:appointments:mine',
  'hcw:appointments:converted', 'hcw:appointments:notconverted', 'hcw:tactical', 'hcw:leave', 'hcw:notifications']
const USERS0 = [
  { id: 401, name: 'Asha Demo', phone: '9000000401', email: 'asha.demo@example.com', role: 'telecaller', seniority: 'junior',
    department: 'Sales', manager: 'Ravi Demo', sfExt: '501', sfAgent: '9000000501', sfCaller: '9000000601', pages: P(SETTER_BASE) },
  { id: 402, name: 'Bala Demo', phone: '9000000402', email: 'bala.demo@example.com', role: 'telecaller', seniority: 'junior',
    department: 'Sales', manager: 'Ravi Demo', sfExt: '502', sfAgent: '9000000502', sfCaller: '9000000602', pages: P(SETTER_BASE) },
  { id: 403, name: 'Chitra Demo', phone: '9000000403', email: 'chitra.demo@example.com', role: 'telecaller', seniority: 'senior',
    department: 'Sales', manager: 'Ravi Demo', sfExt: '503', sfAgent: '9000000503', sfCaller: '9000000603',
    pages: P([...SETTER_BASE, 'setter:tactical', 'setter:leave']) },
  { id: 404, name: 'Gopi Demo', phone: '9000000404', email: 'gopi.demo@example.com', role: 'telecaller', seniority: 'junior',
    department: 'Sales', manager: 'Ravi Demo', enabled: false, pages: P(SETTER_BASE) },
  { id: 405, name: 'Divya Demo', phone: '9000000405', email: 'divya.demo@example.com', role: 'payment_setter', seniority: '',
    department: 'Sales', manager: 'Ravi Demo', pages: P(['psetter:assigned', 'psetter:all', 'psetter:profile']) },
  { id: 406, name: 'Meena Demo', phone: '9000000406', email: 'meena.demo@example.com', role: 'health_coach', seniority: 'senior',
    department: 'Sales', manager: 'Ravi Demo', pages: P(HCW_BASE) },
  { id: 407, name: 'Karthik Demo', phone: '9000000407', email: 'karthik.demo@example.com', role: 'health_coach', seniority: 'junior',
    department: 'Sales', manager: 'Ravi Demo', pages: P(HCW_BASE) },
  { id: 408, name: 'Priya Demo', phone: '9000000408', email: 'priya.demo@example.com', role: 'health_coach', seniority: 'junior',
    department: 'Sales', manager: 'Ravi Demo', pages: P(HCW_BASE) },
  { id: 409, name: 'Ravi Demo', phone: '9000000409', email: 'ravi.demo@example.com', role: 'manager', seniority: '',
    department: 'Sales', pages: P(['goals', 'goals:goals', 'goals:daily', 'tactical', 'appointfix', 'users']) },
  { id: 410, name: 'Lakshmi Demo', phone: '9000000410', email: 'lakshmi.demo@example.com', role: 'assistant_manager', seniority: '',
    department: 'Sales', manager: 'Ravi Demo', pages: P(['tactical', 'appointfix']) },
  { id: 411, name: 'Suresh Demo', phone: '9000000411', email: 'suresh.demo@example.com', role: 'team_leader', seniority: '',
    department: 'Marketing', manager: 'Ravi Demo', pages: P(['leads', 'leads:leads']) },
]
let users = USERS0.map((u) => ({ ...u }))
let nextId = 420

/* ----------------------------------------------------------- Sales Board -- */
// Per-day base for "This month" scaled by the date span and the Level filter.
const LEVEL_K = { level1: 0.62, level2: 0.38 }
function scaleOf(query) {
  const lv = LEVEL_K[String(query.level || '')] || 1
  if (!query.from || !query.to) return 3.4 * lv // Maximum / all time
  const days = Math.max(1, Math.round((new Date(`${query.to}T00:00:00`) - new Date(`${query.from}T00:00:00`)) / DAY) + 1)
  return (days / 25) * lv
}
const S = (n, k) => Math.max(0, Math.round(n * k))
const pct = (a, b) => (b > 0 ? Math.round((a / b) * 1000) / 10 : null)

function salesDashboard({ query }) {
  const k = scaleOf(query)
  const setters = [['Asha Demo', 96], ['Chitra Demo', 88], ['Bala Demo', 81], ['Gopi Demo', 47]]
    .map(([setter, n]) => ({ setter, n: S(n, k) }))
  const apptFixed = setters.reduce((s, x) => s + x.n, 0)
  const coachConv = [['Meena Demo', 24], ['Karthik Demo', 19], ['Priya Demo', 15]].map(([coach, n]) => ({ coach, n: S(n, k) }))
  const converted = coachConv.reduce((s, x) => s + x.n, 0)
  const f = {
    totalLeads: S(1240, k), assigned: S(1180, k), called: S(1012, k), notCalled: 0,
    paySuccess: S(934, k), payFailed: S(188, k), orderCreated: S(118, k), manualPaid: S(22, k),
    apptFixed, consultDone: S(236, k), showedUp: S(236, k), convByReg: S(41, k),
  }
  f.notCalled = f.assigned - f.called
  f.totalLeads = f.paySuccess + f.payFailed + f.orderCreated
  const revenue = converted * 13990 // coach-entered paid amounts
  const rates = {
    leadToAppt: pct(f.apptFixed, f.totalLeads), apptToShow: pct(f.showedUp, f.apptFixed), leadToShow: pct(f.showedUp, f.totalLeads),
    paySuccessRate: pct(f.paySuccess, f.totalLeads), manualRecovery: pct(f.manualPaid, f.payFailed + f.orderCreated),
    callConnect: pct(f.called, f.assigned), apptToConv: pct(converted, f.apptFixed),
    showToConv: pct(converted, f.showedUp), paySuccessToConv: pct(converted, f.paySuccess),
  }
  return {
    funnel: f, conversion: converted, coaches: coachConv,
    coachLeads: [['Meena Demo', 104], ['Karthik Demo', 92], ['Priya Demo', 82]].map(([coach, n]) => ({ coach, n: S(n, k) })),
    setters, rates, visitRates: rates,
    gender: { male: S(520, k), female: S(610, k) },
    funnelToggle: { totalLeads: f.totalLeads, apptFixed, consultDone: f.consultDone, converted, revenue, revenueMissing: 0 },
    funnelBasis: query.basis || 'activity',
    visits: { totalLeads: f.totalLeads, paySuccess: f.paySuccess, payFailed: f.payFailed, orderCreated: f.orderCreated },
  }
}

const DEMO_COUNTS = {
  age: { '30-40': 214, '40-50': 402, '50-60': 371, '60+': 168 },
  gender: { Male: 520, Female: 610 },
  sugar: { '120-180': 298, '180-250': 386, '250-350': 271, '350+': 96 },
  professional: { 'Business': 236, 'Private job': 318, 'Government job': 142, 'Homemaker': 251, 'Retired': 129 },
  location: { Chennai: 64, 'Anna Nagar': 118, Velachery: 96, Tambaram: 74, Coimbatore: 162,
    Madurai: 131, Salem: 88, Tiruchirappalli: 79, Erode: 52 },
}
function megaCounts({ query }) {
  const k = scaleOf(query)
  if (query.topic === 'total') return { total: S(1240, k) }
  const c = DEMO_COUNTS[query.topic] || {}
  return { counts: Object.fromEntries(Object.entries(c).map(([v, n]) => [v, S(n, k)])) }
}

/* ---------------------------------------------------- Fixed Appointments -- */
const COACH = { 406: 'Meena Demo', 407: 'Karthik Demo', 408: 'Priya Demo' }
const SETTER = { 401: 'Asha Demo', 402: 'Bala Demo', 403: 'Chitra Demo', 404: 'Gopi Demo' }
const L199 = 'https://consult.example-funnel.test/'
const L50 = 'https://www.example-funnel.test/'
// [name, last digits, day offset, start minute, kind, setter id, coach id, attempt, landing]
const APPTS = [
  ['Anand Demo', '21', 0, 600, 'assigned', 401, 406, 1, L199],
  ['Bhavani Demo', '22', 0, 660, 'assigned', 403, 407, 1, L199],
  ['Charan Demo', '23', 0, 720, 'unassigned', 402, null, 1, L50],
  ['Deepa Demo', '24', 1, 630, 'assigned', 401, 408, 2, L199],
  ['Elango Demo', '25', 1, 690, 'followup', 403, 406, 1, L199],
  ['Fathima Demo', '26', 1, 900, 'assigned', 402, 407, 1, L50],
  ['Ganesh Demo', '27', 2, 600, 'unassigned', 404, null, 1, L199],
  ['Hema Demo', '28', -1, 1020, 'converted', 401, 406, 1, L199],
  ['Imran Demo', '29', -1, 1080, 'not_converted', 403, 408, 1, L50],
  ['Janani Demo', '30', -2, 960, 'converted', 402, 406, 1, L199],
  ['Kavin Demo', '31', -2, 1110, 'no_show', 401, 407, 2, L199],
  ['Latha Demo', '32', -3, 990, 'converted', 403, 407, 1, L199],
  ['Mohan Demo', '33', -3, 1050, 'followup', 402, 408, 1, L50],
  ['Nandhini Demo', '34', -4, 930, 'converted', 401, 406, 1, L199],
]
const APPT_ROWS = APPTS.map(([name, d, off, sm, kind, sid, cid, round, url]) => ({
  name, phone: `90000004${d}`, landing_page_url: url, funnel: url === L199 ? '199' : 'paid',
  appt_round: round, slot_date: dayOff(off), apptStartMin: sm, appt_at: isoAt(off, Math.floor(sm / 60), sm % 60),
  apptFixed: dayOff(off - 2), convertedDate: kind === 'converted' ? dayOff(off) : null,
  kind, setter_name: SETTER[sid], setter_id: sid, coach_name: cid ? COACH[cid] : null, hc_user_id: cid,
  hc_status: ['converted', 'not_converted'].includes(kind) ? 'done' : null,
  hc_data: kind === 'converted' ? { status: 'paid', paid_amount: '13990' } : {},
  converted: kind === 'converted',
}))
// Sales Board's Appointment Types tiles (limit=1 count calls), "This month".
const KIND_TOTALS = { assigned: 128, converted: 58, unassigned: 34, followup: 41, not_converted: 36, no_show: 15 }
const csv = (v) => String(v || '').split(',').map((x) => x.trim()).filter(Boolean)
function appointmentsPage({ query }) {
  const kinds = query.kinds !== undefined ? csv(query.kinds) : null
  if (String(query.limit) === '1' && kinds && kinds.length === 1) {
    return { rows: [], total: S(KIND_TOTALS[kinds[0]] || 0, scaleOf(query)) }
  }
  let rows = APPT_ROWS
  if (kinds && kinds.length) rows = rows.filter((r) => kinds.includes(r.kind))
  const coach = csv(query.coach); const setter = csv(query.setter)
  if (coach.length) rows = rows.filter((r) => (r.hc_user_id ? coach.includes(String(r.hc_user_id)) : coach.includes('none')))
  if (setter.length) rows = rows.filter((r) => setter.includes(String(r.setter_id)))
  if (query.attempt) rows = rows.filter((r) => String(r.appt_round) === String(query.attempt))
  const q = String(query.q || '').toLowerCase()
  if (q) rows = rows.filter((r) => r.name.toLowerCase().includes(q) || r.phone.includes(q))
  rows = [...rows].sort((a, b) => (a.slot_date === b.slot_date ? a.apptStartMin - b.apptStartMin : a.slot_date < b.slot_date ? 1 : -1))
  const off = Number(query.offset) || 0; const lim = Number(query.limit) || 25
  // The page's one date filter (anyFrom/anyTo) also asks for each event's count in the dates.
  const counts = (query.anyFrom || query.anyTo) ? {
    fixed: rows.length, consults: rows.filter((r) => r.hc_data && r.hc_data.status).length,
    converted: rows.filter((r) => r.kind === 'converted').length, followups: rows.filter((r) => r.kind === 'followup').length,
  } : undefined
  return { rows: rows.slice(off, off + lim), total: rows.length, ...(counts ? { counts } : {}) }
}
function hcDetail({ m }) {
  const r = APPT_ROWS.find((x) => x.phone === decodeURIComponent(m[1])) || APPT_ROWS[0]
  return {
    note: {
      setter_name: r.setter_name, sugar_level: '180-250', age: '40-50', gender: 'Female', professional: 'Private job',
      location: 'Coimbatore', appt_dt: `${r.slot_date} ${pad(Math.floor(r.apptStartMin / 60))}:${pad(r.apptStartMin % 60)}`,
      online_booking: 'Yes', pay_status: 'Payment success', call_status: 'Completed', interested: 'Yes', lead_tag: 'Appointment Fixed',
    },
    hc_data: r.hc_data && r.hc_data.status ? { showup: true, level: 'level1', consult_date: r.slot_date, status: 'paid',
      payment_mode: 'upi', paid_amount: '13990', payment_date: r.slot_date } : null,
  }
}

/* ----------------------------------------------------------------- Board -- */
const SETTER_STATS = {
  unassigned: 37,
  pool: [401, 402, 403],
  callerStates: {},
  setters: [
    { id: 401, name: 'Asha Demo', phone: '9000000401', assigned: 352, pay_success: 268, pay_failed: 51, order_created: 33,
      interested: 131, appoint_fixed: 96, not_interested: 74, dnp: 58, follow_up: 41, showup: 74 },
    { id: 403, name: 'Chitra Demo', phone: '9000000403', assigned: 331, pay_success: 255, pay_failed: 47, order_created: 29,
      interested: 122, appoint_fixed: 88, not_interested: 69, dnp: 61, follow_up: 36, showup: 67 },
    { id: 402, name: 'Bala Demo', phone: '9000000402', assigned: 318, pay_success: 241, pay_failed: 46, order_created: 31,
      interested: 109, appoint_fixed: 81, not_interested: 77, dnp: 66, follow_up: 38, showup: 61 },
    { id: 404, name: 'Gopi Demo', phone: '9000000404', assigned: 179, pay_success: 131, pay_failed: 27, order_created: 21,
      interested: 63, appoint_fixed: 47, not_interested: 41, dnp: 39, follow_up: 22, showup: 34 },
  ],
}
const HC_BOARD = {
  coaches: [
    { id: 406, name: 'Meena Demo', total: 104, appointments: 104, showup: 88, follow_up: 17, partial: 4, converted: 24, not_converted: 43, streak: 6 },
    { id: 407, name: 'Karthik Demo', total: 92, appointments: 92, showup: 79, follow_up: 14, partial: 3, converted: 19, not_converted: 43, streak: 4 },
    { id: 408, name: 'Priya Demo', total: 82, appointments: 82, showup: 69, follow_up: 12, partial: 2, converted: 15, not_converted: 40, streak: 3 },
  ],
}

/* ------------------------------------------------------------ Audit Logs -- */
const AUD = [
  // [minutes ago, user, role, action, category, module, description, ok]
  [6, 'Demo Admin', 'super_admin', 'Created · User', 'create', 'Users', 'User created — Nila Demo (Junior Setter)', true],
  [14, 'Priya Demo', 'health_coach', 'Updated · Consult', 'update', 'Health Coach', 'Consult saved for Hema Demo — Paid ₹13,990', true],
  [21, 'Asha Demo', 'telecaller', 'Call', 'call', 'Setter Console', 'Called Anand Demo (9000000421) — appointment fixed', true],
  [27, 'Priya Demo', 'health_coach', 'Login', 'auth', 'Authentication', 'Signed in', true],
  [33, 'Ravi Demo', 'manager', 'Assigned · Coach', 'assign', 'Sales', 'Moved 3 appointments to Meena Demo', true],
  [41, 'Ravi Demo', 'manager', 'Page Opened', 'view', 'Sales', 'Opened Sales › Appointment', true],
  [48, 'Bala Demo', 'telecaller', 'Call', 'call', 'Setter Console', 'Called Charan Demo (9000000423) — DNP', true],
  [55, 'Unknown', 'unknown', 'Login Failed', 'failed', 'Authentication', 'Wrong password for 9000000499', false],
  [63, 'Demo Admin', 'super_admin', 'Updated · Access', 'update', 'Users', 'Page access changed for Junior Setter', true],
  [72, 'Suresh Demo', 'team_leader', 'Export / Download', 'export', 'Marketing', 'Exported the lead registry (CSV)', true],
  [80, 'Chitra Demo', 'telecaller', 'Login', 'auth', 'Authentication', 'Signed in', true],
  [95, 'Meena Demo', 'health_coach', 'Updated · Consult', 'update', 'Health Coach', 'Follow-up booked for Elango Demo', true],
  [110, 'Divya Demo', 'payment_setter', 'Call', 'call', 'Setter Console', 'Payment reminder call to Fathima Demo', true],
  [130, 'Lakshmi Demo', 'assistant_manager', 'Created · Meeting', 'create', 'Tactical Meeting', 'Tactical meeting created for this week', true],
  [150, 'Demo Admin', 'super_admin', 'Uploaded · Leads', 'create', 'Marketing', 'Uploaded a lead sheet (42 rows)', true],
  [175, 'Karthik Demo', 'health_coach', 'Page Opened', 'view', 'Appointments', 'Opened My Appointments', true],
  [1500, 'Ravi Demo', 'manager', 'Updated · Targets', 'update', 'Management', 'Set Targets saved for this month', true],
  [1560, 'Asha Demo', 'telecaller', 'Logout', 'auth', 'Authentication', 'Signed out', true],
  [1620, 'Demo Admin', 'super_admin', 'Changed · Enabled', 'update', 'Users', 'Gopi Demo switched off', true],
  [1700, 'System', 'system', 'Auto-assign', 'system', 'Sales', 'Auto-assigned 18 new leads to 3 setters', true],
]
const AUD_ROWS = AUD.map(([mins, name, role, action, category, module, description, ok], i) => ({
  id: 9000 + i, created_at: new Date(Date.now() - mins * 60000).toISOString(), user_name: name, user_role: role,
  action, category: ok ? category : 'failed', module, description, ok, status: ok ? 200 : 401,
  method: category === 'view' || category === 'auth' ? 'POST' : (category === 'export' ? 'GET' : 'POST'),
  path: category === 'auth' ? '/api/admin/login' : '/api/admin/…', target: '', ip: '10.0.0.' + (20 + i),
  user_agent: i % 2 ? 'Chrome on Android' : 'Chrome on Windows', details: { ms: 40 + (i * 7) % 90 },
}))
function auditLogs({ query }) {
  let rows = AUD_ROWS
  if (query.hideRoutine === '1') rows = rows.filter((r) => !(['Login', 'Logout'].includes(r.action) || r.category === 'view'))
  if (query.user) rows = rows.filter((r) => r.user_name === query.user)
  if (query.action) rows = rows.filter((r) => r.action === query.action)
  if (query.module) rows = rows.filter((r) => r.module === query.module)
  const q = String(query.q || '').toLowerCase()
  if (q) rows = rows.filter((r) => [r.user_name, r.action, r.module, r.description].some((v) => String(v).toLowerCase().includes(q)))
  return { rows, total: rows.length }
}
const uniq = (a) => [...new Set(a)]
const AUD_FACETS = {
  users: uniq(AUD.map((r) => r[1])).map((n) => ({ value: n, label: n })),
  actions: uniq(AUD.map((r) => r[3])),
  modules: uniq(AUD.map((r) => r[5])),
}

/* ------------------------------------------------------------ Ad Farmer -- */
// One made-up campaign (C901) with two ad sets and five ads, 35 days of spend,
// ₹199 checkouts and programme sales. Built the way the server builds its
// documents (lib/leads.js shapeRows etc.), so every screen reads it as real.
// Programme revenue = the coach-entered paid amounts; ROAS = revenue ÷ spend;
// CPL = spend ÷ paid ₹199 leads. Phones are 9000005xxx (invented).
const AF_DAYS = 35
const AF_CAMP = { id: 'demo_camp_c901', number: 'C901', name: 'C901_DEMO_Prospect', type: 'Prospect', createdAt: null }
const AF_SETS = [
  { id: 'demo_as_901', number: 'AS901', name: 'AS901_Demo_Broad', campaignId: AF_CAMP.id, type: 'Prospect', createdAt: null, historicalAdRange: null },
  { id: 'demo_as_902', number: 'AS902', name: 'AS902_Demo_Testimonial', campaignId: AF_CAMP.id, type: 'Testimonial', createdAt: null, historicalAdRange: null },
]
// [number, set, concept, format, description, status, headline, text, ₹/day, paid leads per ₹1000, start day ago]
const AF_ADS = [
  ['AD101', 0, 'C1', 'F1', 'DemoHook', 'Active', 'AD101 Demo hook', 'Demo copy: a short hook that asks one question.', 2200, 4.6, 35],
  ['AD102', 0, 'C2', 'F2', 'DemoMyth', 'Active', 'AD102 Demo myth', 'Demo copy: a common myth, answered in a minute.', 1600, 3.6, 35],
  ['AD103', 0, 'C3', 'F1', 'DemoWalk', 'Active', 'AD103 Demo walk', 'Demo copy: one small daily habit.', 1200, 3.1, 28],
  ['AD104', 1, 'C4', 'F3', 'DemoStory', 'Inactive', 'AD104 Demo story', 'Demo copy: a sample testimonial placeholder.', 900, 1.6, 35],
  ['AD105', 1, 'C1', 'F4', 'DemoCall', 'Active', 'AD105 Demo call', 'Demo copy: book a short call.', 1000, 3.9, 12],
]
const afRand = (() => { let x = 20261025; return () => { x = (x * 1103515245 + 12345) % 2147483648; return x / 2147483648 } })()
const afAds = AF_ADS.map(([n, si, c, f, d, status, headline, text, perDay, rate, start]) => {
  const set = AF_SETS[si]
  const adName = [n, AF_CAMP.number, set.number, c, f, 'V', d].join('|')
  const utmContent = [n, c, f, 'V', d].join('_')
  return {
    ad: {
      id: `demo_ad_${n.toLowerCase()}`, number: n, campaignId: AF_CAMP.id, adsetId: set.id, isTestimonial: false,
      testimonialVersion: null, concept: c, format: f, mediaType: 'V', description: d, adName, primaryText: text, headline,
      status, utmContent, notes: 'Demo ad for the guide.', creativeId: `demo_cr_${n.toLowerCase()}`, sourceAdId: null,
      utmUrl: `https://example.com/?utm_source=meta&utm_campaign=${AF_CAMP.name}&utm_term=${set.name}&utm_content=${utmContent}`,
      createdAt: new Date(Date.now() - start * DAY).toISOString(),
    },
    set, adName, utmContent, perDay, rate, start, live: status === 'Active', metaId: `9${n.slice(2)}000`,
  }
})
const AF_COACHES = ['Meena Demo', 'Karthik Demo', 'Priya Demo']
const AF_SETTERS = ['Asha Demo', 'Bala Demo', 'Chitra Demo']
const AF_FIRST = ['Anand', 'Bhavani', 'Chandran', 'Deepa', 'Elango', 'Fathima', 'Ganesh', 'Hema', 'Imran', 'Jaya', 'Kumar', 'Latha', 'Mohan', 'Nirmala', 'Prakash', 'Revathi', 'Selvam', 'Tamil', 'Usha', 'Vijay']
const AF_PAID = [9990, 13990, 13990, 14000, 19990, 24000]
const afSpendRows = []
const afLeadRaw = []
const afConvRaw = []
let afPhone = 0
for (let ago = AF_DAYS - 1; ago >= 0; ago -= 1) {
  const iso = dayOff(-ago)
  for (const a of afAds) {
    if (ago >= a.start || (!a.live && ago < 6)) continue
    const spend = Math.round(a.perDay * (0.8 + afRand() * 0.4))
    const impressions = Math.round(spend * (5.5 + afRand()))
    const clicks = Math.round(impressions * (0.014 + afRand() * 0.006))
    const lp = Math.round(clicks * 0.72)
    const v3 = Math.round(impressions * (0.24 + afRand() * 0.1))
    afSpendRows.push({
      adName: a.adName, adsetName: a.set.name, adNumber: a.ad.number, adsetNumber: a.set.number, spend, impressions,
      clicks, results: 0, reach: Math.round(impressions * 0.78), linkClicks: clicks, lpViews: lp, conversations: 0,
      purchases: 0, purchaseValue: 0, videoViews3s: v3, videoPlays: Math.round(impressions * 0.9),
      videoThruplays: Math.round(v3 * 0.35), videoP25: Math.round(v3 * 0.6), videoP50: Math.round(v3 * 0.4),
      videoP75: Math.round(v3 * 0.25), videoP100: Math.round(v3 * 0.15), delivery: a.live ? 'ACTIVE' : 'PAUSED',
      dateStart: iso, dateEnd: iso, iso, adId: a.metaId, src: 'meta',
    })
    const paid = Math.max(0, Math.round((spend / 1000) * a.rate * (0.75 + afRand() * 0.5)))
    const failed = Math.round(paid * 0.25 + afRand())
    for (let i = 0; i < paid + failed; i += 1) {
      afPhone += 1
      const phone = `9000005${String(afPhone % 1000).padStart(3, '0')}`
      const name = `${AF_FIRST[afPhone % AF_FIRST.length]} Demo`
      const isPaid = i < paid
      const consulted = isPaid && afRand() < 0.2
      const converted = consulted && afRand() < 0.22 && ago > 0
      const level = converted ? (afRand() < 0.6 ? 'level 1' : 'level 2') : ''
      const amt = converted ? AF_PAID[Math.floor(afRand() * AF_PAID.length)] : ''
      const convIso = converted ? dayOff(-Math.max(0, ago - 1 - Math.floor(afRand() * 2))) : ''
      const hh = pad(8 + Math.floor(afRand() * 13)); const mm = pad(Math.floor(afRand() * 60))
      afLeadRaw.push([a.utmContent, a.set.name, AF_CAMP.name, isPaid ? 'payment_success' : 'order_created', '199', '',
        consulted ? 'Yes' : '', convIso, `${iso} ${hh}:${mm}:00`, '', '', name, '', phone, level, amt ? String(amt) : ''])
      if (converted) {
        afConvRaw.push([phone, convIso, name, AF_COACHES[afPhone % 3], AF_SETTERS[afPhone % 3], 'meta', ''])
      }
    }
  }
}
const AF_LEAD_COLS = ['utmContent', 'utmTerm', 'utmCampaign', 'orderStatus', 'amount', 'leadStatus', 'consultation',
  'conversionDate', 'date', 'time', 'month', 'name', 'duplicate', 'person', 'level', 'paidAmount']
const AF_CONV_COLS = ['person', 'date', 'name', 'coach', 'setter', 'source', 'inLeads']
const afMap = (cols) => Object.fromEntries(cols.map((c, i) => [c, i]))
const AF_YEAR = new Date().getFullYear()
const afNow = new Date().toISOString()
const AF_REGISTER = {
  rev: 1,
  campaigns: [AF_CAMP],
  adsets: AF_SETS,
  ads: afAds.map((a) => a.ad),
  editors: [], agencies: [], ideas: [], decisions: {}, ladderSets: {}, nameGenders: {}, budgetPlan: null,
  settings: { websiteUrl: 'https://example.com/', adNumberFloor: 'AD100', frontPrice: 199, metaIds: true },
}
const AF_LEADS = { rows: shapeRows([AF_LEAD_COLS, ...afLeadRaw], afMap(AF_LEAD_COLS), AF_YEAR), mapping: {}, importedAt: afNow, source: 'crm', sheetUrl: '', year: AF_YEAR }
const AF_CONV = { rows: shapeConversionRows([AF_CONV_COLS, ...afConvRaw], afMap(AF_CONV_COLS), AF_YEAR), mapping: {}, importedAt: afNow, source: 'crm', sheetUrl: '', year: AF_YEAR }
const AF_SPEND = {
  rows: afSpendRows, mapping: {}, importedAt: afNow, source: 'meta', sheetUrl: '', currency: 'INR',
  ads: Object.fromEntries(afAds.map((a) => [a.ad.number, { created: dayOff(-a.start), id: a.metaId, name: a.adName, status: a.live ? 'ACTIVE' : 'PAUSED' }])),
  adsets: {
    AS901: { id: '9901', status: 'ACTIVE', daily: 5000, lifetime: null, goal: 'OFFSITE_CONVERSIONS', destination: 'WEBSITE' },
    AS902: { id: '9902', status: 'ACTIVE', daily: 1000, lifetime: null, goal: 'OFFSITE_CONVERSIONS', destination: 'WEBSITE' },
  },
  adsetsAt: afNow,
  meta: { account: null, since: dayOff(-(AF_DAYS - 1)), until: dayOff(0), backfill: false, timezone: 'Asia/Kolkata', fetched: afSpendRows.length,
    days: AF_DAYS, statuses: afAds.length, statusesFailed: null, at: afNow, via: 'Sample data (guide demo)', fieldsMissing: null },
}
const AF_FUNNELS = { funnels: [{ id: 'main', name: 'Demo ₹199 funnel', colour: '#2f49d1', meta: { configured: false, account: '' } }] }

export default [
  // Sales Board
  { method: 'GET', path: /^\/sales-dashboard$/, data: salesDashboard },
  { method: 'GET', path: /^\/sales-dashboard-leads$/, data: { leads: [] } },
  // Sales Board "today" cards (Live now / Follow-up overdue / Appointments overdue).
  { method: 'GET', path: /^\/sales-today-extras$/, data: { live: [], followups: [], appts: [] } },
  { method: 'GET', path: /^\/mega-filter-counts$/, data: megaCounts },
  // Fixed Appointments (and the Sales Board's Appointment Types tiles)
  { method: 'GET', path: /^\/appointments-page$/, data: appointmentsPage },
  { method: 'GET', path: /^\/health-coaches$/, data: { coaches: Object.entries(COACH).map(([id, name]) => ({ id: Number(id), name })) } },
  { method: 'GET', path: /^\/appointment-limit$/, data: { limit: 4 } },
  { method: 'GET', path: /^\/hc\/appointments\/([^/]+)\/detail$/, data: hcDetail },
  // Board
  { method: 'GET', path: /^\/caller\/setter-stats$/, data: SETTER_STATS },
  { method: 'GET', path: /^\/hc\/board$/, data: HC_BOARD },
  // Move Leads dialog (Leads + Sales Board side panel): every picked lead is
  // movable in the demo; the move itself only reports back, nothing changes.
  { method: 'POST', path: /^\/caller\/transfer-filter$/, data: ({ body }) => ({
    eligible: [...new Set(body?.phones || [])], skipped: { apptFixed: 0, dnp: 0, junk: 0, unassigned: 0 } }) },
  ...['transfer', 'move-keep'].map((p) => ({ method: 'POST', path: new RegExp(`^/caller/${p}$`), data: ({ body }) => {
    const n = (body?.phones || []).length
    const id = Number((body?.toIds || [])[0]) || 0
    return { transferred: n, to: '', split: [{ id, name: `Setter #${id}`, moved: n }] }
  } })),
  // Users (All Users + All Controls) — kept in memory so a save shows up.
  { method: 'GET', path: /^\/users$/, data: () => users.map((u) => ({ ...u })) },
  { method: 'POST', path: /^\/users$/, data: ({ body }) => {
    const u = { id: nextId++, enabled: true, pages: {}, ...(body || {}) }
    delete u.password; delete u.photo
    users = [...users, u]
    return { ...u }
  } },
  { method: 'POST', path: /^\/users\/(\d+)\/enabled$/, data: ({ m, body }) => {
    const on = body?.enabled !== false
    users = users.map((u) => (String(u.id) === m[1] ? { ...u, enabled: on } : u))
    return { ok: true, enabled: on }
  } },
  { method: 'PUT', path: /^\/users\/(\d+)$/, data: ({ m, body }) => {
    users = users.map((u) => (String(u.id) === m[1] ? { ...u, ...(body || {}), id: u.id } : u))
    return users.find((u) => String(u.id) === m[1]) || { ok: true }
  } },
  // Audit Logs
  { method: 'GET', path: /^\/audit-logs\/facets$/, data: AUD_FACETS },
  { method: 'GET', path: /^\/audit-logs$/, data: auditLogs },
  // Ad Farmer (/af/api/*, read by adfarmer/lib/store.js). Writes fall through to { ok: true }.
  { method: 'GET', af: true, path: /^\/af\/api\/session$/, data: { authRequired: false, authed: true } },
  { method: 'GET', af: true, path: /^\/af\/api\/funnels$/, data: AF_FUNNELS },
  { method: 'GET', af: true, path: /^\/af\/api\/data$/, data: () => JSON.parse(JSON.stringify(AF_REGISTER)) },
  // Native Sheet page (rebuild phase 3): the same shape as admin-backend/src/adfarmer/figures.js sheetFigures.
  { method: 'GET', af: true, path: /^\/af\/api\/figures\/sheet$/, data: () => afSheet({ data: JSON.parse(JSON.stringify(AF_REGISTER)) }) },
  { method: 'GET', af: true, path: /^\/af\/api\/figures\/adsdata$/, data: ({ query }) => afAdsData({ data: JSON.parse(JSON.stringify(AF_REGISTER)), leads: AF_LEADS, spend: AF_SPEND }, { from: query?.from || '', to: query?.to || '' }) },
  { method: 'GET', af: true, path: /^\/af\/api\/figures\/results$/, data: ({ query }) => afResults({ data: JSON.parse(JSON.stringify(AF_REGISTER)), leads: AF_LEADS, spend: AF_SPEND, conversions: AF_CONV }, { from: query?.from || '', to: query?.to || '' }) },
  { method: 'GET', af: true, path: /^\/af\/api\/figures\/creative$/, data: ({ query }) => afCreative({ data: JSON.parse(JSON.stringify(AF_REGISTER)), leads: AF_LEADS, spend: AF_SPEND }, { from: query?.from || '', to: query?.to || '' }) },
  { method: 'GET', af: true, path: /^\/af\/api\/figures\/dashboard$/, data: ({ query }) => afDashboard({ data: JSON.parse(JSON.stringify(AF_REGISTER)), leads: AF_LEADS, spend: AF_SPEND }, { from: query?.from || '', to: query?.to || '' }) },
  { method: 'GET', af: true, path: /^\/af\/api\/backups$/, data: { backups: [{ file: 'library-2026-11-25', size: 284000 }, { file: 'leads-2026-11-25', size: 1830000 }] } },
  { method: 'PUT', af: true, path: /^\/af\/api\/data$/, data: { ok: true, rev: 1 } },
  { method: 'GET', af: true, path: /^\/af\/api\/leads$/, data: AF_LEADS },
  { method: 'GET', af: true, path: /^\/af\/api\/spend\/meta$/, data: { configured: false, account: '' } },
  { method: 'GET', af: true, path: /^\/af\/api\/spend\/hourly$/, data: { __status: 409, body: { error: 'Hourly spend is not in the demo.' } } },
  { method: 'GET', af: true, path: /^\/af\/api\/spend$/, data: AF_SPEND },
  { method: 'GET', af: true, path: /^\/af\/api\/conversions$/, data: AF_CONV },
  { method: 'GET', af: true, path: /^\/af\/api\/chats$/, data: { days: [] } },
  { method: 'GET', af: true, path: /^\/af\/api\/ads\/[^/]+\/preview$/, data: { __status: 404, body: { error: 'No preview in the demo.' } } },
]
