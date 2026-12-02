// Sample data for the hc guide demos. All names, phones and numbers are made up.
//
// One small in-memory dataset shared by every coach screen. It lives in this
// module, so each demo frame starts fresh, and the coach's own actions (Grab,
// Revert, saving a 1:1, a refund, a WhatsApp reply) change it like the real
// server would — the page then re-reads it and updates.

const ME = { id: 902, name: 'Demo Coach' }
const KAVYA = { id: 903, name: 'Kavya Example' }

const pad = (n) => String(n).padStart(2, '0')
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
// A day `off` days from today at hh:mm (local time).
const at = (off, h = 10, m = 0) => { const d = new Date(); d.setHours(h, m, 0, 0); d.setDate(d.getDate() + off); return d }
const iso = (off, h, m) => at(off, h, m).toISOString()
// The app's date-picker text, e.g. "25 Oct 2026, 04:00 PM".
const dtp = (off, h, m = 0) => {
  const d = at(off, h, m)
  return `${d.getDate()} ${MON[d.getMonth()]} ${d.getFullYear()}, ${pad(((h + 11) % 12) + 1)}:${pad(m)} ${h >= 12 ? 'PM' : 'AM'}`
}

const P199 = 'https://consult.doctorfarmer.org/'
const P50 = 'https://doctorfarmer.org/'

// ---- the coach's own leads (what /hc/appointments returns) -----------------
function lead(phone, name, apptOff, h, m, setter, extra = {}) {
  return {
    phone, name, appt_at: iso(apptOff, h, m), slot_date: null, slot_time: null, slot_status: null,
    batch_code: extra.batch || 'B-24', paid: true, payment_status: 'success',
    funnel: 'paid', landing_page_url: extra.url || P199,
    hc_status: extra.done ? 'done' : null, hc_assigned_at: iso(apptOff - 1, 18), hc_data: extra.hc || null,
    converted: Boolean(extra.converted), setter_name: setter, coach_name: ME.name, hc_user_id: ME.id,
  }
}
const LEADS = [
  // Fresh 1:1s, not held yet
  lead('9000000201', 'Asha Demo', 0, 11, 30, 'Neha Sample'),
  lead('9000000202', 'Meera Sample', 0, 15, 0, 'Rohit Demo'),
  lead('9000000203', 'Ravi Sample', 0, 17, 30, 'Neha Sample', { url: P50 }),
  lead('9000000204', 'Kiran Demo', 1, 10, 0, 'Divya Example'),
  // Follow up (consult held, decision pending)
  lead('9000000205', 'Pooja Example', -2, 12, 0, 'Rohit Demo', { done: true, hc: {
    showup: true, level: 'level 1', consult_date: dtp(-2, 12), status: 'follow up',
    followup_date: dtp(0, 16), hc_remarks: 'Keen to join, will confirm after talking to family', saved_at: iso(-2, 13),
  } }),
  // Partial payment (paid, balance due)
  lead('9000000206', 'Sunil Test', -3, 11, 0, 'Divya Example', { done: true, converted: true, hc: {
    showup: true, level: 'level 2', consult_date: dtp(-3, 11), status: 'paid', payment_mode: 'partial payment',
    paid_amount: '10000', payment_date: dtp(-3, 16), partial_followup: dtp(0, 18),
    hc_remarks: 'Paid first part, balance next week', saved_at: iso(-3, 16, 30),
  } }),
  // Converted
  lead('9000000207', 'Lakshmi Demo', 0, 9, 30, 'Neha Sample', { done: true, converted: true, hc: {
    showup: true, level: 'level 1', consult_date: dtp(0, 9, 30), status: 'paid', payment_mode: 'full payment',
    paid_amount: '25000', payment_date: dtp(0, 10, 45), hc_remarks: 'Joined the 3-month programme', saved_at: iso(0, 10, 50),
  } }),
  lead('9000000208', 'Vijay Sample', -1, 14, 0, 'Rohit Demo', { done: true, converted: true, hc: {
    showup: true, level: 'level 1 & 2', consult_date: dtp(-1, 14), status: 'paid', payment_mode: 'emi', emi_mode: 'fibe',
    paid_amount: '30000', payment_date: dtp(-1, 15, 30), hc_remarks: 'Chose EMI over 6 months', saved_at: iso(-1, 15, 40),
  } }),
  lead('9000000209', 'Anita Example', -4, 16, 0, 'Divya Example', { url: P50, done: true, converted: true, hc: {
    showup: true, level: 'level 1', consult_date: dtp(-4, 16), status: 'paid', payment_mode: 'full payment',
    paid_amount: '15000', payment_date: dtp(-4, 17), hc_remarks: 'Paid on the call', saved_at: iso(-4, 17, 10),
  } }),
  // Not converted
  lead('9000000210', 'Ganesh Demo', -2, 10, 0, 'Neha Sample', { done: true, hc: {
    showup: true, level: 'level 1', consult_date: dtp(-2, 10), status: 'not paid',
    hc_remarks: 'Not ready this month, budget concern', saved_at: iso(-2, 10, 40),
  } }),
  lead('9000000211', 'Farah Sample', -1, 12, 30, 'Rohit Demo', { done: true, hc: {
    showup: true, level: 'level 2', consult_date: dtp(-1, 12, 30), status: 'not paid',
    hc_remarks: 'Prefers a clinic nearby', saved_at: iso(-1, 13),
  } }),
  // Refunded
  lead('9000000212', 'Deepak Test', -6, 11, 0, 'Divya Example', { done: true, hc: {
    showup: true, level: 'level 1', consult_date: dtp(-6, 11), status: 'refunded', payment_mode: 'full payment',
    paid_amount: '15000', payment_date: dtp(-6, 12), hc_remarks: 'Paid in full', saved_at: iso(-6, 12, 10),
    refund: { amount: 15000, date: ymd(at(-1)), reason: 'Moved abroad, cannot attend', at: iso(-1, 11) },
  } }),
]
const byPhone = (p) => LEADS.find((l) => l.phone === p)

// ---- the shared pool (All Appointments = /appointments-page) ----------------
const poolRow = (phone, name, off, h, m, setter, coach = null) => ({
  phone, name, slot_date: ymd(at(off)), apptStartMin: h * 60 + m, kind: coach ? 'assigned' : 'unassigned',
  setter_name: setter, coach_name: coach ? coach.name : null, hc_user_id: coach ? coach.id : null,
})
const POOL = [
  poolRow('9000000207', 'Lakshmi Demo', 0, 9, 30, 'Neha Sample', ME),
  poolRow('9000000221', 'Nisha Demo', 0, 10, 0, 'Divya Example'),
  poolRow('9000000224', 'Mohan Demo', 0, 10, 30, 'Rohit Demo', KAVYA),
  poolRow('9000000201', 'Asha Demo', 0, 11, 30, 'Neha Sample', ME),
  poolRow('9000000223', 'Asha Rani Sample', 0, 12, 0, 'Rohit Demo'),
  poolRow('9000000222', 'Prakash Sample', 0, 12, 30, 'Divya Example'),
  poolRow('9000000225', 'Rekha Sample', 0, 13, 0, 'Neha Sample', KAVYA),
  poolRow('9000000202', 'Meera Sample', 0, 15, 0, 'Rohit Demo', ME),
  poolRow('9000000226', 'Suresh Example', 0, 16, 0, 'Divya Example'),
  poolRow('9000000203', 'Ravi Sample', 0, 17, 30, 'Neha Sample', ME),
  poolRow('9000000227', 'Geeta Demo', 1, 10, 30, 'Rohit Demo'),
  poolRow('9000000204', 'Kiran Demo', 1, 10, 0, 'Divya Example', ME),
]
// Prakash looks free, but another coach grabs him first — shows the clash note.
const CLASH = { '9000000222': KAVYA }

// ---- tab scoping, as the server does it (HC_TABS) ---------------------------
const st = (l) => String(l.hc_data?.status || '').toLowerCase()
const done = (l) => l.hc_status === 'done'
const TABS = {
  appointments: (l) => !done(l),
  mine: (l) => !done(l) || st(l) === 'follow up',
  follow_up: (l) => st(l) === 'follow up',
  partial: (l) => String(l.hc_data?.payment_mode || '').toLowerCase() === 'partial payment',
  completed: (l) => done(l) && st(l) === 'paid',
  not_converted: (l) => done(l) && !['paid', 'follow up', 'refunded'].includes(st(l)),
  refunded: (l) => done(l) && st(l) === 'refunded',
}
const apptDay = (l) => (l.appt_at ? ymd(new Date(l.appt_at)) : l.slot_date || '')
function hcAppointments({ query }) {
  const mine = LEADS.filter((l) => l.hc_user_id === ME.id)
    .sort((a, b) => String(b.appt_at).localeCompare(String(a.appt_at)))
  if (query.limit == null) return mine
  const q = String(query.q || '').trim().toLowerCase()
  const digits = q.replace(/\D/g, '')
  const rows = mine.filter((l) => {
    if (query.tab && TABS[query.tab] && !TABS[query.tab](l)) return false
    if (query.apptFrom && apptDay(l) < query.apptFrom) return false
    if (query.apptTo && apptDay(l) > query.apptTo) return false
    if (q && !`${l.name} ${l.setter_name}`.toLowerCase().includes(q) && !(digits && l.phone.includes(digits))) return false
    return true
  })
  const off = Number(query.offset) || 0
  return { rows: rows.slice(off, off + (Number(query.limit) || 20)), total: rows.length }
}

// ---- setter discovery notes (read-only in the 1:1 form) ---------------------
// Kept short on purpose: the demo frame is one screen tall and cannot scroll,
// so the whole consult form (down to its Save button) has to fit.
const NOTES = {
  '9000000201': { sugar_level: '180 fasting', age: '45', location: 'Pune',
    remarks: 'Wants to cut tablets. Husband will join the call.' },
  '9000000202': { sugar_level: '160 fasting' },
  '9000000203': { sugar_level: '210 fasting', age: '52', location: 'Bengaluru',
    remarks: 'Wants to know about the diet plan first.' },
}
function detail({ m }) {
  const phone = decodeURIComponent(m[1])
  const l = byPhone(phone)
  const n = NOTES[phone] || { sugar_level: '170 fasting', age: '41', location: 'Hyderabad', remarks: 'Asked about fees.' }
  return { note: { ...n, setter_name: l?.setter_name || 'Neha Sample' }, hc_data: l?.hc_data || null, name: l?.name || '' }
}
// Saving the 1:1 form — the same field mapping the server stores in hc_data.
function complete({ m, body }) {
  const l = byPhone(decodeURIComponent(m[1]))
  if (!l) return { ok: true }
  const b = body || {}
  if (b.showup === false) { l.hc_user_id = null; l.hc_status = null; return { ok: true, noShow: true } }
  l.hc_status = 'done'
  l.converted = String(b.status).toLowerCase() === 'paid'
  l.hc_data = {
    ...(l.hc_data || {}), showup: true, level: b.level || '', consult_date: b.consultDate || '', status: b.status || '',
    hc_remarks: b.hcRemarks || '', followup_date: b.followupDate || '', payment_mode: b.paymentMode || '',
    paid_amount: b.paidAmount || '', emi_mode: b.emiMode || '', payment_date: b.paymentDate || '',
    partial_followup: b.partialFollowup || '', saved_at: new Date().toISOString(),
  }
  return { ok: true }
}

// ---- dashboard -------------------------------------------------------------
const OTHERS = [
  { id: 903, name: 'Kavya Example', photo: null, conversions: 9 },
  { id: 904, name: 'Arjun Test', photo: null, conversions: 6 },
  { id: 905, name: 'Sneha Sample', photo: null, conversions: 3 },
  { id: 906, name: 'Imran Demo', photo: null, conversions: 2 },
]
function leaderboard() {
  const mine = LEADS.filter((l) => l.hc_user_id === ME.id && TABS.completed(l)).length
  return { coaches: [...OTHERS, { id: ME.id, name: ME.name, photo: null, conversions: mine }]
    .sort((a, b) => b.conversions - a.conversions || a.name.localeCompare(b.name)) }
}
// This month's attendance: full days, a few half days and one 2-hour day.
function attendance() {
  const marks = {}
  const today = new Date().getDate()
  for (let d = 1; d < today; d++) {
    const dow = new Date(new Date().getFullYear(), new Date().getMonth(), d).getDay()
    if (dow === 0) continue
    marks[String(d)] = d % 9 === 0 ? '2hrs' : d % 5 === 0 ? '1st' : 'full'
  }
  return { marks }
}

// ---- WATI inbox ------------------------------------------------------------
const wa = (p) => `91${p}`
const CHATS = [
  { wa_id: wa('9000000201'), name: 'Asha Demo', unread: 3, msgs: [
    ['in', 'Hello, is my 1:1 consultation today?', -1, 18, 10],
    ['out', 'Hi Asha, yes! It is today at 11:30 AM. I will call you on this number.', -1, 18, 25],
    ['in', 'Thank you. Can my husband also join?', 0, 8, 2],
    ['in', 'He has sugar too.', 0, 8, 3],
    ['in', 'Please tell me what to keep ready.', 0, 8, 5],
  ] },
  { wa_id: wa('9000000205'), name: 'Pooja Example', unread: 1, msgs: [
    ['out', 'Hi Pooja, just checking in after our 1:1. Any questions on the plan?', -1, 11, 0],
    ['in', 'I spoke to my family, can we talk at 4 PM today?', 0, 9, 40],
  ] },
  { wa_id: wa('9000000207'), name: 'Lakshmi Demo', unread: 0, msgs: [
    ['in', 'Payment done, thank you doctor!', 0, 10, 50],
    ['out', 'Welcome to the programme, Lakshmi! Your onboarding call is tomorrow.', 0, 11, 0],
  ] },
  { wa_id: wa('9000000202'), name: 'Meera Sample', unread: 0, msgs: [
    ['out', 'Hi Meera, your 1:1 is today at 3:00 PM.', 0, 9, 0],
    ['in', 'Okay, noted 👍', 0, 9, 12],
  ] },
  { wa_id: wa('9000000210'), name: 'Ganesh Demo', unread: 0, msgs: [
    ['in', 'I will think about it next month.', -2, 11, 0],
    ['out', 'Sure Ganesh, I am here whenever you are ready.', -2, 11, 5],
  ] },
]
let msgSeq = 1
for (const c of CHATS) c.msgs = c.msgs.map(([direction, text, off, h, mi]) => ({ id: msgSeq++, direction, type: 'text', text, created_at: iso(off, h, mi) }))
const chatOf = (id) => CHATS.find((c) => c.wa_id === id)
function conversations() {
  return {
    watiConfigured: true,
    conversations: CHATS.map((c) => { const last = c.msgs[c.msgs.length - 1]; return {
      wa_id: c.wa_id, name: c.name, unread: c.unread, text: last.text, direction: last.direction, created_at: last.created_at,
    } }).sort((a, b) => String(b.created_at).localeCompare(String(a.created_at))),
  }
}

// ---- Tactical Meeting, Leave Details, Notifications ---------------------------
// Meetings are dated around today. Coaches see them read-only: View shows their
// own numbers (/mine) against Set Targets, PPT the same numbers as slides.
const DAY_MS = 864e5
const NOW = Date.now()
const dayIso = (off) => ymd(at(off))
const MEETINGS = [
  { id: 71, name: 'Week review · Sales team', calcFrom: dayIso(-11), calcTo: dayIso(-5), meetingDate: dayIso(-4), createdAt: new Date(NOW - 5 * DAY_MS).toISOString() },
  { id: 70, name: 'Fortnight review · Coaches', calcFrom: dayIso(-25), calcTo: dayIso(-12), meetingDate: dayIso(-11), createdAt: new Date(NOW - 12 * DAY_MS).toISOString() },
  { id: 69, name: 'Monthly review', calcFrom: dayIso(-55), calcTo: dayIso(-26), meetingDate: dayIso(-25), createdAt: new Date(NOW - 26 * DAY_MS).toISOString() },
]
// The coach's own numbers for a meeting window (same shape as /tactical-meetings/:id/mine).
const MINE = {
  71: { totalLeads: 40, apptFixed: 30, showedUp: 24, conversion: 5 },
  70: { totalLeads: 72, apptFixed: 55, showedUp: 44, conversion: 16 },
  69: { totalLeads: 130, apptFixed: 101, showedUp: 80, conversion: 27 },
}
// Set Targets by month: the coach card's Total Leads → Conversion (EPI = minimum, LPI = expected).
const TARGETS = {}
for (let k = -3; k <= 1; k++) { const d = new Date(new Date().getFullYear(), new Date().getMonth() + k, 1); TARGETS[`${d.getFullYear()}-${pad(d.getMonth() + 1)}`] = { hc_leadToConv_epi: 15, hc_leadToConv_lpi: 20 } }
const ALERTS = [
  { meetingId: 71, meetingName: MEETINGS[0].name, from: MEETINGS[0].calcFrom, to: MEETINGS[0].calcTo, meetingDate: MEETINGS[0].meetingDate,
    metric: 'Total Leads → Conversion', actual: 12.5, state: 'red', tier: 'EPI', target: 15 },
]
const EXPLAINED = {}   // meeting id → the coach's explanation
// The coach's leave requests (newest first); a new request starts as pending (Requested).
let leaveSeq = 3
const LEAVES = [
  { id: 'lv_demo_2', coachId: ME.id, coachName: ME.name, userRole: 'health_coach', from: dayIso(5), to: dayIso(5), duration: '2hrs',
    reason: 'School meeting', status: 'rejected', createdAt: new Date(NOW - 3 * DAY_MS).toISOString(), decidedAt: new Date(NOW - 2 * DAY_MS).toISOString() },
  { id: 'lv_demo_1', coachId: ME.id, coachName: ME.name, userRole: 'health_coach', from: dayIso(-9), to: dayIso(-8), duration: 'full',
    reason: 'Family function', status: 'approved', createdAt: new Date(NOW - 14 * DAY_MS).toISOString(), decidedAt: new Date(NOW - 13 * DAY_MS).toISOString() },
]
const STAFF_ROUTES = [
  { method: 'GET', path: /^\/tactical-meetings$/, data: () => ({ meetings: MEETINGS }) },
  { method: 'GET', path: /^\/tactical-meetings\/(\d+)\/mine$/, data: ({ m }) => {
    const n = MINE[m[1]] || MINE[71]
    return { team: 'healthcoach', funnel: { totalLeads: n.totalLeads, dnp: 0, junk: 0, apptFixed: n.apptFixed, showedUp: n.showedUp }, conversion: n.conversion }
  } },
  { method: 'GET', path: /^\/tactical-meetings\/(\d+)\/explanations$/, data: ({ m }) => ({
    explanations: EXPLAINED[m[1]] ? [{ userId: ME.id, name: ME.name, role: 'health_coach', department: '', body: EXPLAINED[m[1]], updatedAt: new Date().toISOString() }] : [] }) },
  { method: 'PUT', path: /^\/tactical-meetings\/(\d+)\/explanation$/, data: ({ m, body }) => { EXPLAINED[m[1]] = String(body?.body || ''); return { ok: true } } },
  { method: 'GET', path: /^\/tactical-meetings\/(\d+)\/tasks$/, data: { tasks: [] } },
  { method: 'GET', path: /^\/goal-targets$/, data: () => ({ targets: TARGETS }) },
  { method: 'GET', path: /^\/me\/target-alerts$/, data: () => ({ alerts: ALERTS.filter((a) => !String(EXPLAINED[a.meetingId] || '').trim()) }) },
  { method: 'GET', path: /^\/hc\/leave$/, data: () => ({ requests: LEAVES }) },
  { method: 'POST', path: /^\/hc\/leave$/, data: ({ body }) => {
    const b = body || {}
    const rec = { id: `lv_demo_${leaveSeq++}`, coachId: ME.id, coachName: ME.name, userRole: 'health_coach', from: b.from, to: b.to || b.from,
      duration: b.duration || 'full', ...(b.part ? { part: b.part } : {}), ...(b.fromTime ? { fromTime: b.fromTime, toTime: b.toTime, part: b.fromTime < '13:00' ? '1st' : '2nd' } : {}), reason: String(b.reason || ''), status: 'pending', createdAt: new Date().toISOString() }
    LEAVES.unshift(rec)
    return { ok: true, request: rec }
  } },
  // Profile photo: the demo never reaches the upload, but answer it anyway.
  { method: 'POST', path: /^\/me\/photo$/, data: { ok: true } },
]

export default [
  { method: 'GET', path: /^\/me$/, data: { id: ME.id, name: ME.name, role: 'staff', orgRole: 'health_coach', email: 'coach@example.com', pages: null } },

  // Dashboard
  { method: 'GET', path: /^\/hc\/leaderboard/, data: leaderboard },
  { method: 'GET', path: /^\/hc\/goals/, data: { goals: { monthly: 20, twohr: 2, half: 4, full: 18 } } },
  { method: 'GET', path: /^\/hc\/my-attendance/, data: attendance },

  // Appointments
  { method: 'GET', path: /^\/hc\/appointments\/([^/]+)\/detail/, data: detail },
  { method: 'POST', path: /^\/hc\/appointments\/([^/]+)\/complete/, data: complete },
  { method: 'GET', path: /^\/hc\/appointments\/?$/, data: hcAppointments },
  { method: 'GET', path: /^\/appointments-page/, data: () => ({ rows: POOL, total: POOL.length }) },
  { method: 'POST', path: /^\/hc\/grab/, data: ({ body }) => {
    const r = POOL.find((p) => p.phone === body?.phone)
    if (!r) return { __status: 404, body: { error: 'appointment not found' } }
    const clash = CLASH[r.phone]
    if (clash) { r.hc_user_id = clash.id; r.coach_name = clash.name; return { __status: 409, body: { error: 'already_taken', by: clash.name } } }
    r.hc_user_id = ME.id; r.coach_name = ME.name
    if (!byPhone(r.phone)) {
      const d = new Date(`${r.slot_date}T00:00:00`); const off = Math.round((d - at(0, 0)) / 864e5)
      LEADS.push(lead(r.phone, r.name, off, Math.floor(r.apptStartMin / 60), r.apptStartMin % 60, r.setter_name))
    }
    return { ok: true, grabbed: true, phone: r.phone, hc_user_id: ME.id }
  } },
  { method: 'POST', path: /^\/hc\/release/, data: ({ body }) => {
    const l = byPhone(body?.phone); if (l) l.hc_user_id = null
    const r = POOL.find((p) => p.phone === body?.phone); if (r) { r.hc_user_id = null; r.coach_name = null }
    return { ok: true, released: true, phone: body?.phone }
  } },
  { method: 'POST', path: /^\/hc\/revert-conversion/, data: ({ body }) => {
    const l = byPhone(body?.phone)
    if (l) { l.hc_status = null; l.converted = false; if (l.hc_data) delete l.hc_data.payment_date }
    return { ok: true, reverted: true, phone: body?.phone }
  } },
  { method: 'POST', path: /^\/hc\/refund/, data: ({ body }) => {
    const l = byPhone(body?.phone)
    if (l) { l.converted = false; l.hc_data = { ...(l.hc_data || {}), status: 'refunded',
      refund: { amount: Number(body.amount) || 0, date: body.date, reason: body.reason || '', at: new Date().toISOString() } } }
    return { ok: true, refunded: true, phone: body?.phone }
  } },

  // WATI
  { method: 'GET', path: /^\/wa\/conversations/, data: conversations },
  { method: 'GET', path: /^\/wa\/messages\/([^/]+)/, data: ({ m }) => (chatOf(decodeURIComponent(m[1]))?.msgs || []) },
  { method: 'POST', path: /^\/wa\/read\/([^/]+)/, data: ({ m }) => { const c = chatOf(decodeURIComponent(m[1])); if (c) c.unread = 0; return { ok: true } } },
  { method: 'POST', path: /^\/wa\/send/, data: ({ body }) => {
    const message = { id: msgSeq++, direction: 'out', type: 'text', text: String(body?.text || ''), created_at: new Date().toISOString() }
    const c = chatOf(body?.waId); if (c) c.msgs.push(message)
    return { ok: true, message }
  } },

  // Tactical Meeting, Leave Details, Notifications
  ...STAFF_ROUTES,
]
