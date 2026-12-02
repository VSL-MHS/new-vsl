// Sample data for half of the admin guide demos (see admin.js). Made-up data only:
// every name, phone and number below is invented.
//
// Screens: management-goals, goals-set-targets, 
// tactical-meeting, marketing-lead-registry. Some endpoints here (/users,
// /sales-dashboard, /marketing-dashboard …) are shared with other screens, and this
// table is checked first — so it only answers while one of ITS screens is playing
// (the demo frame's ?screen=); for any other screen it is empty and part B answers.
const MY_SCREENS = ['management-goals', 'goals-set-targets', 'tactical-meeting', 'tactical-meeting-view', 'marketing-lead-registry']
const SCREEN = (() => { try { return new URLSearchParams(location.search).get('screen') || '' } catch { return '' } })()

// ---- dates -----------------------------------------------------------------
const pad = (n) => String(n).padStart(2, '0')
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
const today = new Date()
const daysAgo = (n) => { const d = new Date(today); d.setDate(d.getDate() - n); return d }
const minsAgo = (n) => new Date(Date.now() - n * 60000).toISOString()
// Days covered by a from/to query (no range = a 30-day month).
function spanDays(query) {
  const a = new Date(`${query?.from || ''}T00:00:00`); const b = new Date(`${query?.to || ''}T00:00:00`)
  if (Number.isNaN(a.getTime()) || Number.isNaN(b.getTime()) || b < a) return 30
  return Math.round((b - a) / 864e5) + 1
}
const csv = (v) => String(v || '').split(',').map((s) => s.trim()).filter(Boolean)

// ---- people ----------------------------------------------------------------
const user = (id, name, role, extra = {}) => ({
  id, name, role, phone: `9000000${id}`, email: `${name.split(' ')[0].toLowerCase()}@example.com`,
  department: role === 'telecaller' ? 'Sales' : role === 'health_coach' ? 'Health' : 'Sales',
  manager: null, assistantManager: null, pages: null, sfAccount: null, sfExt: null, sfAgent: null, sfCaller: null,
  isActive: true, autoPausedAt: null, autoPauseReason: null, photo: null, photoSquare: null, enabled: true,
  seniority: 'junior', created_at: '2026-05-04T05:30:00.000Z', ...extra,
})
const USERS = [
  user(301, 'Asha Demo', 'telecaller', { seniority: 'senior' }),
  user(302, 'Ravi Demo', 'telecaller', { seniority: 'senior' }),
  user(303, 'Meena Demo', 'telecaller'),
  user(304, 'Karan Demo', 'telecaller'),
  user(305, 'Divya Demo', 'telecaller'),
  user(311, 'Dr. Priya Demo', 'health_coach', { seniority: 'senior' }),
  user(312, 'Dr. Arjun Demo', 'health_coach', { seniority: 'senior' }),
  user(313, 'Neha Demo', 'health_coach'),
  user(314, 'Rahul Demo', 'health_coach'),
  user(321, 'Sunita Demo', 'manager', { department: 'Sales' }),
  user(322, 'Vikram Demo', 'manager', { department: 'Marketing' }),
]

// ---- monthly (30-day) figures per person; every window is pro-rated --------
// Setters own every lead; the coaches split the same appointments, so the team
// totals agree whichever way they are added up (1000 leads, 342 appointments,
// 209 consultations, 64 conversions a month).
const SETTER = {
  301: { totalLeads: 240, dnp: 60, junk: 18, apptFixed: 96, showedUp: 62, conversion: 21 },
  302: { totalLeads: 220, dnp: 58, junk: 20, apptFixed: 84, showedUp: 52, conversion: 17 },
  303: { totalLeads: 200, dnp: 62, junk: 24, apptFixed: 64, showedUp: 38, conversion: 11 },
  304: { totalLeads: 180, dnp: 55, junk: 22, apptFixed: 52, showedUp: 30, conversion: 8 },
  305: { totalLeads: 160, dnp: 50, junk: 19, apptFixed: 46, showedUp: 27, conversion: 7 },
}
const COACH = {
  311: { totalLeads: 292, dnp: 83, junk: 30, apptFixed: 100, showedUp: 66, conversion: 24 },
  312: { totalLeads: 269, dnp: 77, junk: 28, apptFixed: 92, showedUp: 58, conversion: 20 },
  313: { totalLeads: 234, dnp: 67, junk: 24, apptFixed: 80, showedUp: 47, conversion: 12 },
  314: { totalLeads: 205, dnp: 58, junk: 21, apptFixed: 70, showedUp: 38, conversion: 8 },
}
const MANUAL_PAID = 40        // offline (setter-booked) payments a month
const SPEND = 240000          // ad spend a month (₹)
const ONLINE_PAID = 600       // online ₹199 payments a month (payment success)
const REVENUE_PER_SALE = 15000 // average programme amount coaches enter

function salesDashboard({ query }) {
  const k = spanDays(query) / 30
  const setters = csv(query?.setter); const coaches = csv(query?.hc)
  const pool = setters.length ? setters.map((id) => SETTER[id]) : coaches.length ? coaches.map((id) => COACH[id]) : Object.values(SETTER)
  const sum = (key) => pool.reduce((a, p) => a + (p ? p[key] : 0), 0)
  const r = (v) => Math.round(v * k)
  const everyone = !setters.length && !coaches.length
  const funnel = {
    totalLeads: r(sum('totalLeads')), dnp: r(sum('dnp')), junk: r(sum('junk')),
    apptFixed: r(sum('apptFixed')), showedUp: r(sum('showedUp')), consultDone: r(sum('showedUp')),
    manualPaid: everyone ? r(MANUAL_PAID) : 0,
  }
  const conversion = r(sum('conversion'))
  return { funnel, funnelToggle: funnel, conversion, revenue: conversion * REVENUE_PER_SALE }
}

const FUNNEL_SHARE = { all: 1, 199: 0.55, '199-mnj': 0.3, 50: 0.15, '50-organic': 0, pennovate: 0, incoming: 0 }
function marketingDashboard({ query }) {
  const k = spanDays(query) / 30
  const share = FUNNEL_SHARE[query?.funnel || 'all'] ?? 1
  const r = (v) => Math.round(v * k * share)
  const spend = r(SPEND); const online = r(ONLINE_PAID); const conversions = r(64)
  return {
    leads: r(1000), onlineOrders: online, offlineOrders: r(MANUAL_PAID),
    cpl: online ? spend / online : null,
    meta: { spend, impressions: r(1450000), clicks: r(26000), linkClicks: r(21500), landingPageViews: r(15800), reach: r(610000), daily: [] },
    metaError: null,
    cards: {
      revenue: conversions * REVENUE_PER_SALE, conversions, consultDone: r(209), apptFixed: r(342),
      manualPaid: r(MANUAL_PAID), paySuccess: online, paidOrders: online, payFailed: r(140), orderCreated: r(260), untouched24h: r(18),
    },
    visits: { totalLeads: r(1000), paySuccess: online, payFailed: r(140), orderCreated: r(300) },
  }
}

// ---- Set Targets: the same targets for every month around today -----------
// Senior / junior cards: LPI < MPI < EPI. The older team groups (used by a
// meeting's slides): EPI is the minimum line, LPI the next one up.
const MONTH_TARGETS = {
  seniorsetter_apptToVisit_lpi: '55', seniorsetter_apptToVisit_mpi: '60', seniorsetter_apptToVisit_epi: '70', seniorsetter_apptToVisit_tag: 'key',
  seniorsetter_leadToAppt_lpi: '35', seniorsetter_leadToAppt_mpi: '40', seniorsetter_leadToAppt_epi: '45', seniorsetter_leadToAppt_tag: 'critical',
  juniorsetter_apptToVisit_lpi: '55', juniorsetter_apptToVisit_mpi: '62', juniorsetter_apptToVisit_epi: '68', juniorsetter_apptToVisit_tag: 'key',
  juniorsetter_leadToAppt_lpi: '32', juniorsetter_leadToAppt_mpi: '36', juniorsetter_leadToAppt_epi: '40', juniorsetter_leadToAppt_tag: 'critical',
  seniorhc_consultToConv_lpi: '30', seniorhc_consultToConv_mpi: '35', seniorhc_consultToConv_epi: '40', seniorhc_consultToConv_tag: 'critical',
  juniorhc_consultToConv_lpi: '25', juniorhc_consultToConv_mpi: '30', juniorhc_consultToConv_epi: '35', juniorhc_consultToConv_tag: 'key',
  setter_leadToAppt_epi: '28', setter_leadToAppt_lpi: '34',
  setter_apptToVisit_epi: '55', setter_apptToVisit_lpi: '62',
  setter_visitToConv_epi: '25', setter_visitToConv_lpi: '32',
  hc_leadToConv_epi: '5', hc_leadToConv_lpi: '7',
  sales_manualPaid_epi: '30', sales_manualPaid_lpi: '45',
  sales_consultToSales_epi: '25', sales_consultToSales_lpi: '32',
  sales_convCount_epi: '50', sales_convCount_lpi: '60',
  sales_leadsToConv_epi: '5', sales_leadsToConv_lpi: '6.5',
  mkt_spent_epi: '200000', mkt_spent_lpi: '230000',
  mkt_onlinePaid_epi: '500', mkt_onlinePaid_lpi: '580',
  mkt_onlinePaidLeads_epi: '500', mkt_onlinePaidLeads_lpi: '580',
  mkt_manualPaid_epi: '30', mkt_manualPaid_lpi: '45',
  mkt_cpl_epi: '450', mkt_cpl_lpi: '380',
  mkt_roas_epi: '3', mkt_roas_lpi: '3.5',
}
const TARGETS = {}
for (let i = -12; i <= 2; i++) {
  const d = new Date(today.getFullYear(), today.getMonth() + i, 1)
  TARGETS[`${d.getFullYear()}-${pad(d.getMonth() + 1)}`] = { ...MONTH_TARGETS }
}

// ---- Tactical meetings -----------------------------------------------------
// Windows sit just before today, so the slides read against this month's targets.
const MEETINGS = [
  { id: 3, name: 'Week review — last 7 days', calcFrom: ymd(daysAgo(8)), calcTo: ymd(daysAgo(2)), meetingDate: ymd(daysAgo(1)), createdAt: minsAgo(1500) },
  { id: 2, name: 'Fortnight sales review', calcFrom: ymd(daysAgo(16)), calcTo: ymd(daysAgo(3)), meetingDate: ymd(daysAgo(2)), createdAt: minsAgo(4400) },
  { id: 1, name: 'Monthly team review', calcFrom: ymd(daysAgo(35)), calcTo: ymd(daysAgo(6)), meetingDate: ymd(daysAgo(5)), createdAt: minsAgo(8800) },
]
const EXPLANATIONS = [
  { userId: 301, name: 'Asha Demo', role: 'telecaller', department: 'Sales', body: 'Two days of low lead flow mid-week. I called every DNP lead again the next morning.', updatedAt: minsAgo(900) },
  { userId: 303, name: 'Meena Demo', role: 'telecaller', department: 'Sales', body: 'Many leads asked for a weekend slot. I will offer Saturday slots first from now on.', updatedAt: minsAgo(800) },
  { userId: 313, name: 'Neha Demo', role: 'health_coach', department: 'Health', body: 'Several follow-ups are due this week — expecting three more conversions.', updatedAt: minsAgo(700) },
]

// ---- Lead registry -----------------------------------------------------------
const LANDING = {
  199: 'https://consult.example.org/',
  '199-mnj': 'https://consult.myhealthschool.example/',
  50: 'https://example.org/',
  '50-organic': 'https://organic.example.org/',
}
const FIRST = ['Asha', 'Bhavna', 'Chetan', 'Deepa', 'Esha', 'Farhan', 'Gita', 'Hari', 'Isha', 'Jatin', 'Kavya', 'Lalit',
  'Mohan', 'Nisha', 'Om', 'Pooja', 'Qadir', 'Rekha', 'Sanjay', 'Tara', 'Uday', 'Vani', 'Yash', 'Zoya']
const LEADS = []
for (let i = 0; i < 46; i++) {
  const fk = ['199', '199', '199-mnj', '199', '50', '199-mnj', '50-organic', '199', 'pennovate', '199-mnj'][i % 10]
  const status = i % 7 === 3 ? 'failed' : (i % 3 === 1 ? null : 'success')
  const paid = status === 'success'
  const reg = minsAgo(8 + i * 11)
  const dup = i % 9 === 4
  LEADS.push({
    _fk: fk,
    name: `${FIRST[i % FIRST.length]} Demo`,
    phone: `90000004${pad(i + 10)}`,
    funnel: fk === 'pennovate' ? 'pennovate' : 'paid',
    landing_page_url: LANDING[fk] || null,
    latest_landing_page_url: LANDING[fk] || null,
    batch_code: null,
    source: fk === 'pennovate' ? 'pennovate' : (i % 4 === 2 ? 'whatsapp' : 'meta'),
    source_detail: fk === 'pennovate' || i % 4 === 2 ? null : ['Sugar reversal — Reel A', 'Doctor talk — Video B', 'Patient story — Carousel'][i % 3],
    payment_phone: paid ? `90000004${pad(i + 10)}` : null,
    wa_payment: paid && i % 5 === 0 ? 'success' : null,
    registered_at: reg,
    paid_at: paid ? minsAgo(5 + i * 11) : null,
    paid,
    payment_status: status,
    rzp_order_id: status ? `order_DEMO${1000 + i}` : null,
    utm_source: fk === 'pennovate' ? null : 'facebook',
    utm_medium: fk === 'pennovate' ? null : 'paid',
    utm_campaign: fk === 'pennovate' ? null : `DEMO_${fk.toUpperCase()}_OCT`,
    utm_content: null, utm_term: null, fbclid: null, gclid: null,
    is_duplicate: dup, visit_count: dup ? 2 : 1, visit_no: 0,
    converted: paid && i % 6 === 0,
    watch_percent: 40 + ((i * 7) % 60),
  })
}
function leadsPage({ query }) {
  const q = String(query?.q || '').toLowerCase()
  const funnel = query?.funnel || 'all'
  const base = LEADS.filter((r) => (funnel === 'all' || r._fk === funnel)
    && (!q || r.name.toLowerCase().includes(q) || r.phone.includes(q)))
  const st = query?.status || 'all'
  const is = {
    paid: (r) => r.paid, failed: (r) => r.payment_status === 'failed', order: (r) => !r.paid && r.payment_status !== 'failed',
    duplicate: (r) => r.is_duplicate, converted: (r) => r.converted,
  }
  const rows = is[st] ? base.filter(is[st]) : base
  const limit = Number(query?.limit) || 10; const offset = Number(query?.offset) || 0
  return {
    rows: rows.slice(offset, offset + limit),
    total: rows.length,
    stats: {
      total: base.length, paid: base.filter(is.paid).length, failed: base.filter(is.failed).length,
      orderCreated: base.filter(is.order).length, duplicates: base.filter(is.duplicate).length,
      conversions: base.filter(is.converted).length, paidToday: base.filter(is.paid).length,
    },
  }
}
const DOUBLE_PAYMENTS = [
  { phone: '9000000412', name: 'Chetan Demo', tier: '199', times_paid: 2, total_amount: 398, span_secs: 140,
    first_paid: minsAgo(300), last_paid: minsAgo(298),
    payments: [{ payment_id: 'pay_DEMO7A1', amount: 199, at: minsAgo(300) }, { payment_id: 'pay_DEMO7A2', amount: 199, at: minsAgo(298) }] },
  { phone: '9000000427', name: 'Pooja Demo', tier: '199-mnj', times_paid: 2, total_amount: 398, span_secs: 1500,
    first_paid: minsAgo(1500), last_paid: minsAgo(1475),
    payments: [{ payment_id: 'pay_DEMO8B1', amount: 199, at: minsAgo(1500) }, { payment_id: 'pay_DEMO8B2', amount: 199, at: minsAgo(1475) }] },
  { phone: '9000000433', name: 'Tara Demo', tier: '50', times_paid: 2, total_amount: 100, span_secs: 9 * 86400,
    first_paid: minsAgo(13000), last_paid: minsAgo(40),
    payments: [{ payment_id: 'pay_DEMO9C1', amount: 50, at: minsAgo(13000) }, { payment_id: 'pay_DEMO9C2', amount: 50, at: minsAgo(40) }] },
]

const ROUTES = [
  // people + dashboards (Goals cards, Set Targets "Current", meeting slides)
  { method: 'GET', path: /^\/users$/, data: USERS },
  { method: 'GET', path: /^\/sales-dashboard$/, data: salesDashboard },
  { method: 'GET', path: /^\/marketing-dashboard$/, data: marketingDashboard },
  // Analytics → Where the leads are now + Audience: sample opt-ins (MarketingAudience.jsx).
  { method: 'GET', path: /^\/marketing-audience$/, data: marketingAudience },
  // Set Targets
  { method: 'GET', path: /^\/goal-targets$/, data: { targets: TARGETS } },
  { method: 'PUT', path: /^\/goal-targets\/[\d-]+$/, data: { ok: true } },
  // Tactical Meeting
  { method: 'GET', path: /^\/tactical-meetings$/, data: { meetings: MEETINGS } },
  { method: 'POST', path: /^\/tactical-meetings$/, data: ({ body }) => ({ meeting: { id: 4, ...(body || {}), createdAt: new Date().toISOString() } }) },
  { method: 'PUT', path: /^\/tactical-meetings\/\d+$/, data: ({ m, body }) => ({ meeting: { id: Number(m[0].split('/').pop()), ...(body || {}) } }) },
  { method: 'GET', path: /^\/tactical-meetings\/\d+\/explanations$/, data: { explanations: EXPLANATIONS } },
  { method: 'GET', path: /^\/tactical-meetings\/\d+\/tasks$/, data: { tasks: [] } },
  { method: 'GET', path: /^\/me\/target-alerts$/, data: { alerts: [] } },
  // Lead registry
  { method: 'GET', path: /^\/leads$/, data: leadsPage },
  { method: 'GET', path: /^\/double-payments$/, data: { rows: DOUBLE_PAYMENTS } },
  { method: 'GET', path: /^\/config$/, data: {} },
  { method: 'POST', path: /^\/meta-ad-names/, data: { names: {} } },
]

export default (!SCREEN || MY_SCREENS.includes(SCREEN)) ? ROUTES : []

// Sample opt-ins for the Analytics audience cards — same compact rows as the
// server: [phone, name, registered_at, paid, converted, funnelKey, status,
// age, gender, sugar, profession, location]. Deterministic (seeded), ~150 people.
function marketingAudience() {
  let seed = 7
  const rnd = () => { seed = (seed * 9301 + 49297) % 233280; return seed / 233280 }
  const pickOf = (arr) => arr[Math.floor(rnd() * arr.length)]
  const NAMES = ['Kumar', 'Lakshmi', 'Murugan', 'Devi', 'Rajesh', 'Meena', 'Senthil', 'Kavitha', 'Arul', 'Priya', 'Bala', 'Saranya']
  const LOC = ['Vellore', 'Madurai', 'Coimbatore', 'Tiruchirappalli', 'Chennai', 'Erode', 'Tirunelveli', 'Salem', 'Thanjavur']
  const SUG = ['<160', '160-200', '200-250', '250-300', '300 above']
  const rows = []
  for (let i = 0; i < 153; i++) {
    const fk = i < 100 ? '199' : i < 138 ? '50' : 'free'
    const paid = fk !== 'free' && rnd() < 0.55 ? 1 : 0
    const called = paid && rnd() < 0.6
    const conv = called && rnd() < 0.2 ? 1 : 0
    const st = conv ? 'converted' : !called ? 'notcalled' : pickOf(['booked', 'booked', 'callback', 'talked', 'notpick', 'notint'])
    const d = new Date(Date.UTC(2026, 10, 1 + (i % 15), Math.floor(rnd() * 24), Math.floor(rnd() * 60)))
    rows.push([`98${String(40000000 + i * 7919).slice(0, 8)}`, `${pickOf(NAMES)} ${String.fromCharCode(65 + (i % 26))}`, d.toISOString(), paid, conv, fk, st,
      called ? String(25 + Math.floor(rnd() * 40)) : null, called ? pickOf(['Male', 'Male', 'Female']) : null,
      called ? pickOf(SUG) : null, null, called ? pickOf(LOC) : null])
  }
  return { total: rows.length, truncated: false, rows,
    speed: { paid: rows.filter((r) => r[3]).length, calledIn1h: 6, firstCallSecs: 9300, daysToConvert: 3, avgSale: 21400, repeat: 0 } }
}
