// Sample data for the setter guide demos. All names, phones and numbers are made up.
//
// One small, shared "book" of leads for the setter console. It is STATEFUL inside
// a demo frame: saving a call form moves the lead to the right bucket (Assigned →
// Booked / Call Back / Not Picked / Not Booked), just like the real app, so the
// lists and counts update after a save. Each demo frame starts from the same data.
//
// Calls: the console's call engine needs its realtime channel to say "connected"
// before the Call buttons work. The sandbox's EventSource never connects, so the
// rt-ticket route below swaps in a small LOCAL stand-in (no network at all) that
// says hello and, after a dial, plays made-up call-leg events (your line ringing →
// customer ringing → customer on the call).

const MIN = 60 * 1000
const HOUR = 60 * MIN
const DAY = 24 * HOUR
const T0 = Date.now()
const iso = (ms) => new Date(ms).toISOString()
const ago = (ms) => iso(T0 - ms)
const ahead = (ms) => iso(T0 + ms)
const pad = (n) => String(n).padStart(2, '0')
const ymdOf = (v) => { const d = new Date(v); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` }
const demoScreen = () => {
  try { return (window.__GUIDE_DEMO__ && window.__GUIDE_DEMO__.screen) || new URLSearchParams(location.search).get('screen') || '' } catch { return '' }
}

const LANDING = 'https://consult.example.org/'   // made-up host → "199 - MHS" lead type
const PAY = {
  success: { paid: true, payment_status: 'success', rzp_order_id: 'order_demo' },
  failed: { paid: false, payment_status: 'failed', rzp_order_id: 'order_demo' },
  order: { paid: false, payment_status: null, rzp_order_id: 'order_demo' },
}
function lead(phone, name, pay, reg, asg, extra = {}) {
  return {
    phone, name, funnel: '199', source: 'meta', source_detail: null, landing_page_url: LANDING,
    assigned_user_id: 901, owner_name: 'Demo Setter', // the demo setter's own lead (see /me)
    registered_at: reg, assigned_at: asg,
    last_note_outcome: null, last_note_at: null, completed_at: null, follow_up_at: null,
    last_note_interested: null, lead_tag: null, last_note_outcome_subtag: null,
    batch_code: 'B-DEMO-07', pinned_at: null, next_batch_parked: false,
    hc_status: null, hc_data: null, slot_date: null, slot_time: null, slot_status: null, converted: false,
    appt_at: null, payment_phone: null,
    lead_type: null, online_booking: null, offline_booking: null, pay_status: null,
    // Repeat Lead Agent fields (none unless the person came back)
    repeat_open: false, repeat_kind: null, repeat_count: 0, repeat_at: null, repeat_prev_setter: null, repeat_state: null,
    ...PAY[pay], ...extra,
  }
}

// ---- the setter's leads ----------------------------------------------------
const LEADS = [
  // Assigned — never called yet (paid first, then payment failed, then order created)
  lead('9000000101', 'Asha Demo', 'success', ago(2 * HOUR), ago(80 * MIN)),
  lead('9000000104', 'Nikhil Sample', 'success', ago(3 * HOUR), ago(30 * MIN), { payment_phone: '9000000194' }),
  lead('9000000102', 'Ravi Sample', 'failed', ago(150 * MIN), ago(70 * MIN)),
  lead('9000000107', 'Fathima Example', 'failed', ago(2 * DAY), ago(2 * DAY + HOUR)),
  lead('9000000103', 'Meena Example', 'order', ago(4.5 * DAY), ago(4.4 * DAY)),
  lead('9000000108', 'Harish Example', 'order', ago(4 * HOUR), ago(40 * MIN)),
  lead('9000000105', 'Joseph Demo', 'order', ago(9 * DAY), ago(2 * DAY + 3 * HOUR)),
  lead('9000000106', 'Sangeetha Sample', 'order', ago(12 * DAY), ago(3 * DAY + 2 * HOUR)),
  // Call Back — booked for later
  lead('9000000109', 'Karthik Demo', 'success', ago(4 * DAY), ago(4 * DAY), {
    last_note_outcome: 'follow_up', last_note_at: ago(22 * HOUR), follow_up_at: ahead(26 * HOUR),
    last_note_interested: 'yes', lead_tag: 'CALL BACK' }),
  lead('9000000110', 'Lakshmi Sample', 'order', ago(5 * DAY), ago(5 * DAY), {
    last_note_outcome: 'follow_up', last_note_at: ago(2 * DAY), follow_up_at: ahead(50 * HOUR),
    last_note_interested: 'yes', lead_tag: 'CALL BACK' }),
  // Not Picked
  lead('9000000111', 'Suresh Example', 'order', ago(6 * DAY), ago(6 * DAY), {
    last_note_outcome: 'not_picked', last_note_at: ago(DAY), lead_tag: 'DNP', last_note_outcome_subtag: 'switch off' }),
  lead('9000000112', 'Divya Demo', 'failed', ago(5 * DAY), ago(5 * DAY), {
    last_note_outcome: 'not_picked', last_note_at: ago(30 * HOUR), lead_tag: 'DNP', last_note_outcome_subtag: 'DNP' }),
  lead('9000000113', 'Prakash Sample', 'order', ago(7 * DAY), ago(7 * DAY), {
    last_note_outcome: 'not_picked', last_note_at: ago(2 * DAY), lead_tag: 'DNP', last_note_outcome_subtag: 'not reachable' }),
  // Not Booked
  lead('9000000114', 'Anand Demo', 'order', ago(8 * DAY), ago(8 * DAY), {
    last_note_outcome: 'not_interested', last_note_at: ago(2 * DAY), completed_at: ago(2 * DAY),
    last_note_interested: 'no', lead_tag: 'JUNK', last_note_outcome_subtag: 'not interested' }),
  lead('9000000115', 'Revathi Sample', 'failed', ago(9 * DAY), ago(9 * DAY), {
    last_note_outcome: 'not_interested', last_note_at: ago(3 * DAY), completed_at: ago(3 * DAY),
    last_note_interested: 'no', lead_tag: 'JUNK', last_note_outcome_subtag: 'financial issue' }),
  // Booked — 1:1 fixed (awaiting / showed up / did not show up)
  lead('9000000116', 'Priya Example', 'success', ago(3.2 * DAY), ago(3.2 * DAY), {
    last_note_outcome: 'completed', last_note_at: ago(DAY), completed_at: ago(DAY), last_note_interested: 'yes',
    appt_at: ahead(2 * DAY), online_booking: 'Yes', lead_type: '199 - MHS' }),
  lead('9000000117', 'Gopal Demo', 'success', ago(3.4 * DAY), ago(3.4 * DAY), {
    last_note_outcome: 'completed', last_note_at: ago(3 * DAY), completed_at: ago(3 * DAY), last_note_interested: 'yes',
    appt_at: ago(DAY), hc_data: { showup: 'true' }, online_booking: 'Yes', lead_type: '199 - MHS' }),
  lead('9000000118', 'Kavya Sample', 'order', ago(3.6 * DAY), ago(3.6 * DAY), {
    last_note_outcome: 'completed', last_note_at: ago(3.2 * DAY), completed_at: ago(3.2 * DAY), last_note_interested: 'yes',
    appt_at: ago(1.2 * DAY), hc_data: { showup: 'false' }, offline_booking: 'Yes', lead_type: '199 - MHS' }),
]

// Older assigned leads that only appear on page 2 of Assigned (Next →).
const PAGE2 = [
  ['9000000151', 'Vimal Demo', 14], ['9000000152', 'Ramya Sample', 15], ['9000000153', 'Arjun Example', 15],
  ['9000000154', 'Nandhini Demo', 16], ['9000000155', 'Senthil Sample', 17], ['9000000156', 'Pooja Example', 18],
  ['9000000157', 'Murali Demo', 19], ['9000000158', 'Keerthi Sample', 20],
].map(([p, n, d]) => lead(p, n, 'order', ago(d * DAY), ago((d - 1) * DAY)))

// The setter has more leads than the few listed here; these extra counts make the
// dashboard cards and the Assigned pager look like a real working day.
// ---- Repeat Lead Agent (2026-11-19): two people who registered again ----------
// Anitha has an active 1:1 with this setter → kept, "Repeat Lead · Contact now".
// Suresh was Not Booked with Keerthana → cleared, then a manager gave him to this
// setter → a Fresh "Repeat Lead". Both sit at the very top of Assigned.
LEADS.push(
  lead('9000000131', 'Anitha Demo', 'success', ago(5 * DAY), ago(5 * DAY), {
    appt_at: ahead(DAY + 3 * HOUR), completed_at: ago(2 * DAY), last_note_at: ago(2 * DAY), last_note_outcome: 'completed',
    repeat_open: true, repeat_kind: 'contact_now', repeat_count: 1, repeat_at: ago(20 * MIN), repeat_state: 'active_1to1',
  }),
  // Ramya was this setter's DNP; she registered again and a manager gave her to
// Priya. She stays on this setter's Not Picked — their record, so the count never
// drops — but view only ("now with Priya", no Call / Edit).
  lead('9000000139', 'Ramya Example', 'order', ago(5 * DAY), ago(5 * DAY), {
    last_note_outcome: 'not_picked', last_note_at: ago(2 * DAY), assigned_user_id: 902, owner_name: 'Priya',
    repeat_count: 1, repeat_at: ago(50 * MIN),
  }),
  // Kumar is on this setter's follow up (call back this evening) and registered again.
  lead('9000000138', 'Kumar Demo', 'failed', ago(3 * DAY), ago(3 * DAY), {
    last_note_outcome: 'follow_up', last_note_at: ago(DAY), follow_up_at: ahead(5 * HOUR),
    repeat_open: true, repeat_kind: 'contact_now', repeat_count: 1, repeat_at: ago(10 * MIN), repeat_state: 'call_back',
  }),
  lead('9000000132', 'Suresh Example', 'success', ago(6 * DAY), ago(15 * MIN), {
    repeat_open: true, repeat_kind: 'fresh', repeat_count: 1, repeat_at: ago(40 * MIN), repeat_prev_setter: 'Keerthana', repeat_state: 'not_booked',
  }),
)
const REPEAT_HISTORY = {
  '9000000138': { summary: { registrations: 2, latestRegistration: ago(10 * MIN), currentSetter: 'Demo Setter', previousSetters: [], visits: 2 },
    events: [
      { at: ago(3 * DAY), kind: 'registered', title: 'Lead registered', tags: [{ text: '199 - MHS', tone: 'funnel' }, { text: 'Payment failed', tone: 'red' }] },
      { at: ago(DAY), kind: 'call_follow_up', title: 'Assigned to setter · Demo Setter', detail: 'call back this evening · Asked to call after 6 pm', badge: '1st', tag: { text: 'Call back scheduled', tone: 'amber' } },
      { at: ago(10 * MIN), kind: 'registered', title: 'Lead registered', badge: 'visit 2 · re-registered', tags: [{ text: '199 - MHS', tone: 'funnel' }, { text: 'Order created', tone: 'amber' }] },
      { at: ago(7 * MIN), kind: 'repeat', title: 'Came back on follow up · visit 2 — kept by Demo Setter', detail: 'On Demo Setter’s follow up (Call Back) — came back, call them soon.', tag: { text: 'Contact now', tone: 'red' } },
    ] },
  '9000000131': { summary: { registrations: 2, latestRegistration: ago(20 * MIN), currentSetter: 'Demo Setter', previousSetters: [], visits: 2 },
    events: [
      { at: ago(5 * DAY), kind: 'registered', title: 'Lead registered', tags: [{ text: '199 - MHS', tone: 'funnel' }, { text: 'Payment successful', tone: 'green' }] },
      { at: ago(2 * DAY), kind: 'call_completed', title: 'Assigned to setter · Demo Setter', detail: `1:1 on ${new Date(T0 + DAY + 3 * HOUR).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })} · Wants to start this month`, badge: '1st', tag: { text: '1:1 booked', tone: 'green' } },
      { at: ago(20 * MIN), kind: 'registered', title: 'Lead registered', badge: 'visit 2 · re-registered', tags: [{ text: '199 - MHS', tone: 'funnel' }] },
      { at: ago(17 * MIN), kind: 'repeat', title: 'Came back · visit 2 — kept by Demo Setter', detail: 'Has an active 1:1 — stays with Demo Setter at the top of Assigned.', tag: { text: 'Contact now', tone: 'red' } },
      { at: ahead(DAY + 3 * HOUR), kind: 'appt_pending', title: '1:1 scheduled', detail: 'Awaiting the consult', tag: { text: 'Scheduled', tone: 'amber' } },
    ] },
  '9000000132': { summary: { registrations: 2, latestRegistration: ago(40 * MIN), currentSetter: 'Demo Setter', previousSetters: ['Keerthana'], visits: 2 },
    events: [
      { at: ago(6 * DAY), kind: 'registered', title: 'Lead registered', tags: [{ text: '199 - MHS', tone: 'funnel' }, { text: 'Payment successful', tone: 'green' }] },
      { at: ago(6 * DAY - 2 * HOUR), kind: 'call_not_picked', title: 'Assigned to setter · Keerthana', detail: 'switch off', badge: '1st', tag: { text: 'Not picked', tone: 'red' } },
      { at: ago(5 * DAY), kind: 'call_not_interested', title: 'Assigned to setter · Keerthana', detail: 'price concern · Said he will think about it', badge: '1st', tag: { text: 'Not interested', tone: 'grey' } },
      { at: ago(40 * MIN), kind: 'registered', title: 'Lead registered', badge: 'visit 2 · re-registered', tags: [{ text: '199 - MHS', tone: 'funnel' }, { text: 'Order created', tone: 'amber' }] },
      { at: ago(37 * MIN), kind: 'repeat', title: 'Came back · visit 2 — cleared from Keerthana', detail: 'Marked Not Booked — cleared from Keerthana to Unassigned.', tag: { text: 'To Unassigned', tone: 'red' } },
      { at: ago(15 * MIN), kind: 'reassigned', title: 'Repeat lead given to Demo Setter by Mona', tag: { text: 'Fresh lead', tone: 'red' } },
    ] },
}

const EXTRA = { assigned: 50, untouched: 44, follow_up: 4, not_picked: 6, not_eligible: 9, eligible: 12 }
EXTRA.all = EXTRA.assigned + EXTRA.follow_up + EXTRA.not_picked + EXTRA.not_eligible + EXTRA.eligible

// Saved call notes (for the Edit pencil), keyed by phone.
const NOTES = {}
let noteId = 500
function seedNote(phone, n) { NOTES[phone] = { id: ++noteId, lead_phone: phone, ...n } }
seedNote('9000000109', { name: 'Karthik Demo', lead_type: '199 - MHS', online_booking: 'Yes', sugar_level: '200-250', age: '45-54',
  gender: 'Male', professional: 'Business', location: 'Coimbatore', remarks: 'Driving now, asked to call back tomorrow evening', interested: 'yes', outcome: 'follow_up' })
seedNote('9000000116', { name: 'Priya Example', lead_type: '199 - MHS', online_booking: 'Yes', sugar_level: '160-200', age: '35-44',
  gender: 'Female', professional: 'Private', location: 'Madurai', remarks: 'Happy to join, prefers afternoon slot', interested: 'yes',
  appt_dt: LEADS.find((l) => l.phone === '9000000116').appt_at, outcome: 'completed' })

// ---- buckets (mirror CALLER_PAGE_WHERE in admin-backend routes/admin.js) ----
const isDue = (l) => l.follow_up_at && new Date(l.follow_up_at).getTime() <= Date.now()
const BUCKET = {
  assigned: (l) => l.repeat_open || (!l.completed_at && ((!l.last_note_at && !l.appt_at) || isDue(l))),
  untouched: (l) => !l.last_note_at && !l.appt_at,
  follow_up: (l) => l.follow_up_at && !l.completed_at,
  not_picked: (l) => ['not_picked', 'auto_paused'].includes(l.last_note_outcome) && !l.completed_at,
  eligible: (l) => !!(l.completed_at && l.appt_at),
  not_eligible: (l) => !!(l.completed_at && !l.appt_at),
  completed: (l) => !!l.completed_at,
  all: () => true,
}
const OVERALL_STATUS = {
  untouched: BUCKET.untouched, callback: BUCKET.follow_up, notpicked: BUCKET.not_picked,
  notbooked: BUCKET.not_eligible, booked: BUCKET.eligible,
}
const PAY_OK = {
  success: (l) => l.paid || l.payment_status === 'success',
  failed: (l) => !l.paid && l.payment_status === 'failed',
  order_created: (l) => !l.paid && l.payment_status !== 'failed' && !!l.rzp_order_id,
}
const SHOWUP_OK = {
  booked: (l) => l.appt_at && (l.hc_data?.showup == null),
  showed_up: (l) => l.hc_data?.showup === 'true',
  not_showed_up: (l) => l.hc_data?.showup === 'false',
}
const list = (s) => String(s || '').split(',').map((x) => x.trim()).filter(Boolean)
const inRange = (v, from, to) => {
  if (!from && !to) return true
  if (!v) return false
  const d = ymdOf(v)
  return (!from || d >= String(from).slice(0, 10)) && (!to || d <= String(to).slice(0, 10))
}
const ms = (v) => (v ? new Date(v).getTime() : 0)
const payRank = (l) => (l.paid ? 0 : l.payment_status === 'failed' ? 1 : 2)

function queue(query) {
  const page = query.page || 'assigned'
  const limit = Number(query.limit) || 50
  const offset = Number(query.offset) || 0
  const reply = (rows, total) => ({ rows, total, limit, offset })

  if (page === 'search') {
    const q = String(query.q || '').trim().toLowerCase()
    const digits = q.replace(/\D/g, '')
    if (!q) return reply([], 0)
    let rows = LEADS.filter((l) => l.name.toLowerCase().includes(q) || (digits && l.phone.includes(digits)))
    // Incoming call searches every lead (scope=all): a demo lead of another
    // setter's and an unassigned one, so both kinds show up.
    if (query.scope === 'all') {
      const others = [
        { phone: '9840011223', name: 'Lakshmi Narayanan', funnel: '199', owner_name: 'Keerthana', mine: false, last_note_outcome: 'follow_up' },
        { phone: '9840099887', name: 'Lalitha Raman', funnel: '199-mnj', owner_name: null, mine: false, last_note_outcome: null },
      ].filter((l) => l.name.toLowerCase().includes(q) || (digits && l.phone.includes(digits)))
      rows = [...rows.map((l) => ({ ...l, mine: true })), ...others]
    }
    return reply(rows.slice(offset, offset + limit), rows.length)   // paged like the server
  }
  if (page === 'all') {
    const q = String(query.q || '').trim().toLowerCase()
    const digits = q.replace(/\D/g, '')
    const st = list(query.statuses).filter((s) => OVERALL_STATUS[s])
    const pays = list(query.pay).filter((s) => PAY_OK[s])
    const sus = list(query.showup).filter((s) => SHOWUP_OK[s])
    const filtered = !!(q || st.length || pays.length || sus.length || query.from || query.to || query.assignedFrom || query.assignedTo)
    const rows = LEADS
      .filter((l) => !q || l.name.toLowerCase().includes(q) || (digits && l.phone.includes(digits)))
      .filter((l) => !st.length || st.some((s) => OVERALL_STATUS[s](l)))
      .filter((l) => !pays.length || pays.some((s) => PAY_OK[s](l)))
      .filter((l) => !sus.length || sus.some((s) => SHOWUP_OK[s](l)))
      .filter((l) => inRange(l.registered_at, query.from, query.to))
      .filter((l) => inRange(l.assigned_at, query.assignedFrom, query.assignedTo))
      .sort((a, b) => ms(b.registered_at) - ms(a.registered_at))
    if (offset > 0) return reply([], filtered ? rows.length : rows.length + EXTRA.all)
    return reply(rows, filtered ? rows.length : rows.length + EXTRA.all)
  }
  const where = BUCKET[page]
  if (!where) return reply([], 0)
  const reg = query.range === 'custom' ? [query.from, query.to] : ['', '']
  const asg = query.assignedRange === 'custom' ? [query.assignedFrom, query.assignedTo] : ['', '']
  const filtered = !!(reg[0] || reg[1] || asg[0] || asg[1])
  let rows = LEADS.filter(where)
    .filter((l) => inRange(l.registered_at, reg[0], reg[1]))
    .filter((l) => inRange(l.assigned_at, asg[0], asg[1]))
  if (page === 'eligible' || page === 'not_eligible' || page === 'completed') rows.sort((a, b) => ms(b.completed_at) - ms(a.completed_at))
  else {
    rows.sort((a, b) => (page === 'assigned' ? Number(!!b.repeat_open) - Number(!!a.repeat_open) : 0)
      || (Number(!!isDue(b)) - Number(!!isDue(a)))
      || (page === 'assigned' ? payRank(a) - payRank(b) : 0)
      || ms(a.follow_up_at || a.assigned_at) - ms(b.follow_up_at || b.assigned_at))
  }
  const extra = filtered ? 0 : (EXTRA[page] || 0)
  const total = rows.length + extra
  if (offset > 0) {
    // Only Assigned has a second page to show (the older leads).
    rows = page === 'assigned' && !filtered && offset >= 50 ? PAGE2 : []
  }
  return reply(rows, total)
}

// ---- saving a call form -------------------------------------------------------
function saveNote(phone, b) {
  const l = LEADS.find((x) => x.phone === phone)
  if (!l) return { __status: 404, body: { error: 'lead not found' } }
  const outcome = String(b?.outcome || '')
  // The demo's "this hour is full" moment: the 1 PM – 2 PM slot is already full.
  if (outcome === 'completed' && b.apptDt && !l.appt_at && new Date(b.apptDt).getHours() === 13) {
    return { __status: 409, body: { error: 'appointment_hour_full', cap: 3, booked: 3 } }
  }
  const now = iso(Date.now())
  let tag = null
  l.repeat_open = false // the first call after a repeat ends its red row
  l.name = b.name || l.name
  l.last_note_at = now
  l.last_note_outcome = outcome
  l.last_note_interested = b.interested || null
  if (outcome === 'completed') {
    l.completed_at = now; l.follow_up_at = null
    if (b.apptDt && !l.appt_at) l.appt_at = b.apptDt
    l.lead_type = b.leadType || l.lead_type
  } else if (outcome === 'follow_up') {
    l.follow_up_at = b.followUpAt; l.completed_at = null; tag = 'CALL BACK'
  } else if (outcome === 'not_interested') {
    l.completed_at = now; l.follow_up_at = null; tag = 'JUNK'; l.last_note_outcome_subtag = b.declineReason || null
  } else if (outcome === 'not_picked') {
    l.follow_up_at = null; tag = 'DNP'; l.last_note_outcome_subtag = b.unreachableReason || null
  }
  l.lead_tag = tag
  NOTES[phone] = {
    id: b.noteId || ++noteId, lead_phone: phone, outcome,
    name: b.name, lead_type: b.leadType, online_booking: b.onlineBooking, offline_booking: b.offlineBooking,
    sugar_level: b.sugarLevel, age: b.age, gender: b.gender, professional: b.professional, location: b.location,
    remarks: b.remarks, appt_dt: b.apptDt || l.appt_at, interested: b.interested, decline_reason: b.declineReason,
  }
  return { ok: true, lead_tag: tag, paused: false }
}

// ---- the local stand-in for the call engine's realtime channel -------------------
let liveES = null
let callTimers = []
let dialCount = 0
const clearCall = () => { callTimers.forEach(clearTimeout); callTimers = [] }
class DemoEventSource {
  constructor(url) {
    this.url = url; this.readyState = 1; this.listeners = {}; this.onerror = null
    liveES = this
    setTimeout(() => this.emit('hello', {}), 150)
  }
  addEventListener(name, fn) { (this.listeners[name] = this.listeners[name] || []).push(fn) }
  removeEventListener(name, fn) { this.listeners[name] = (this.listeners[name] || []).filter((f) => f !== fn) }
  emit(name, data) { for (const fn of this.listeners[name] || []) fn({ data: JSON.stringify(data || {}) }) }
  close() { this.readyState = 2; if (liveES === this) liveES = null }
}
function playCall(phone, callId) {
  clearCall()
  dialCount += 1
  const screen = demoScreen()
  const slow = screen === 'call-a-lead'
  // In the "not reached" demo, Ravi never picks up (that is the DNP example).
  const answers = !(screen === 'not-reached' && phone === '9000000102')
  const steps = slow
    ? [[1500, 'agent.ringing'], [5000, 'agent.answered'], [6500, 'customer.ringing'], [11000, 'customer.answered']]
    : [[600, 'agent.ringing'], [1400, 'agent.answered'], [2000, 'customer.ringing'], [3400, 'customer.answered']]
  for (const [t, name] of steps) {
    if (name === 'customer.answered' && !answers) continue
    callTimers.push(setTimeout(() => liveES?.emit(name, { callId, formDeadlineMs: null }), t))
  }
}

// The call form is taller than the demo frame and scrolls inside, but the demo
// player has no "scroll" step. So, in the demos that fill the form, keep the
// form scrolled to its end once the lead is on the call (Name stays in view;
// Remarks, Call Status and any field that appears below, like Call back on or
// Reason, come into view).
// Not in "Calling a lead", where the call-status banner at the top matters.
let formScroller = null
function keepFormInView() {
  if (formScroller || demoScreen() === 'call-a-lead') return
  formScroller = setInterval(() => {
    const body = document.querySelector('.usr-dialog .usr-body')
    // While the lead's phone is still ringing, leave the top (banner + DNP) in view.
    if (body && !body.querySelector('.pcf-banner--is-wait') && body.scrollHeight - body.clientHeight - body.scrollTop > 2) body.scrollTop = body.scrollHeight
  }, 80)
}

// ---- dashboard numbers --------------------------------------------------------
const today = new Date()
const monthKey = `${today.getFullYear()}-${pad(today.getMonth() + 1)}`
const pastDays = []                      // days of this month before today
for (let d = 1; d < today.getDate(); d += 1) pastDays.push(d)
const BOOKED_DAYS = pastDays.filter((d) => d % 4 !== 0).map((d) => `${monthKey}-${pad(d)}`)
const MARKS = Object.fromEntries(pastDays.filter((d) => new Date(today.getFullYear(), today.getMonth(), d).getDay() !== 0)
  .map((d) => [String(d), d % 9 === 0 ? '1st' : d % 7 === 0 ? '2hrs' : 'full']))
const LEADERBOARD = [
  { id: 902, name: 'Kavin Demo', photo: null, appointments: 22, conversions: 9 },
  { id: 903, name: 'Selvi Sample', photo: null, appointments: 19, conversions: 7 },
  { id: 901, name: 'Demo Setter', photo: null, appointments: 15, conversions: 6 },
  { id: 904, name: 'Arun Example', photo: null, appointments: 12, conversions: 5 },
  { id: 905, name: 'Bhavani Demo', photo: null, appointments: 9, conversions: 3 },
  { id: 906, name: 'Deepak Sample', photo: null, appointments: 6, conversions: 2 },
]

// ---- Tactical Meeting, Leave Details, Notifications ---------------------------
// Meetings are dated around today. The setter sees them read-only: View shows
// their own numbers (/mine) against Set Targets, PPT the same as slides.
const ymd = (ms) => ymdOf(T0 + ms)
const MEETINGS = [
  { id: 71, name: 'Week review · Sales team', calcFrom: ymd(-11 * DAY), calcTo: ymd(-5 * DAY), meetingDate: ymd(-4 * DAY), createdAt: ago(5 * DAY) },
  { id: 70, name: 'Fortnight review · Setters', calcFrom: ymd(-25 * DAY), calcTo: ymd(-12 * DAY), meetingDate: ymd(-11 * DAY), createdAt: ago(12 * DAY) },
  { id: 69, name: 'Monthly review', calcFrom: ymd(-55 * DAY), calcTo: ymd(-26 * DAY), meetingDate: ymd(-25 * DAY), createdAt: ago(26 * DAY) },
]
// The setter's own numbers for a meeting window (same shape as /tactical-meetings/:id/mine).
const MINE = {
  71: { totalLeads: 120, dnp: 18, junk: 14, apptFixed: 30, showedUp: 21, conversion: 6 },
  70: { totalLeads: 210, dnp: 26, junk: 22, apptFixed: 68, showedUp: 52, conversion: 21 },
  69: { totalLeads: 380, dnp: 41, junk: 37, apptFixed: 118, showedUp: 90, conversion: 34 },
}
// Set Targets, by month (the setter card's three stage rates; EPI = minimum, LPI = expected).
const SETTER_TGT = { setter_leadToAppt_epi: 20, setter_leadToAppt_lpi: 30, setter_apptToVisit_epi: 60, setter_apptToVisit_lpi: 75,
  setter_visitToConv_epi: 30, setter_visitToConv_lpi: 40 }
const TARGETS = {}
for (let k = -3; k <= 1; k += 1) { const d = new Date(today.getFullYear(), today.getMonth() + k, 1); TARGETS[`${d.getFullYear()}-${pad(d.getMonth() + 1)}`] = SETTER_TGT }
// Below-target alerts for the latest meeting (they clear once an explanation is saved).
const ALERTS = [
  { meetingId: 71, meetingName: MEETINGS[0].name, from: MEETINGS[0].calcFrom, to: MEETINGS[0].calcTo, meetingDate: MEETINGS[0].meetingDate,
    metric: 'Visited → Converted', actual: 28.6, state: 'red', tier: 'EPI', target: 30 },
  { meetingId: 71, meetingName: MEETINGS[0].name, from: MEETINGS[0].calcFrom, to: MEETINGS[0].calcTo, meetingDate: MEETINGS[0].meetingDate,
    metric: 'Total Leads → Appointment Fixed', actual: 25, state: 'yellow', tier: 'LPI', target: 30 },
]
const EXPLAINED = {}   // meeting id → the setter's explanation
const TASKS = { 71: [{ id: 801, userId: 901, name: 'Demo Setter', role: 'telecaller', department: '', body: 'Call every Booked lead the day before the 1:1',
  dueDate: ymd(2 * DAY), doneAt: null, createdAt: ago(4 * DAY), byAdmin: true }] }
// The setter's leave requests (newest first); a new request starts as pending (Requested).
let leaveSeq = 3
const LEAVES = [
  { id: 'lv_demo_2', coachId: 901, coachName: 'Demo Setter', userRole: 'telecaller', from: ymd(6 * DAY), to: ymd(6 * DAY), duration: 'half',
    reason: 'Bank work', status: 'rejected', createdAt: ago(3 * DAY), decidedAt: ago(2 * DAY + 3 * HOUR) },
  { id: 'lv_demo_1', coachId: 901, coachName: 'Demo Setter', userRole: 'telecaller', from: ymd(-9 * DAY), to: ymd(-8 * DAY), duration: 'full',
    reason: 'Family function', status: 'approved', createdAt: ago(14 * DAY), decidedAt: ago(13 * DAY) },
]
const STAFF_ROUTES = [
  { method: 'GET', path: /^\/tactical-meetings$/, data: () => ({ meetings: MEETINGS }) },
  { method: 'GET', path: /^\/tactical-meetings\/(\d+)\/mine$/, data: ({ m }) => {
    const n = MINE[m[1]] || MINE[71]
    return { team: 'setter', funnel: { totalLeads: n.totalLeads, dnp: n.dnp, junk: n.junk, apptFixed: n.apptFixed, showedUp: n.showedUp }, conversion: n.conversion }
  } },
  { method: 'GET', path: /^\/tactical-meetings\/(\d+)\/explanations$/, data: ({ m }) => ({
    explanations: EXPLAINED[m[1]] ? [{ userId: 901, name: 'Demo Setter', role: 'telecaller', department: '', body: EXPLAINED[m[1]], updatedAt: iso(Date.now()) }] : [] }) },
  { method: 'PUT', path: /^\/tactical-meetings\/(\d+)\/explanation$/, data: ({ m, body }) => { EXPLAINED[m[1]] = String(body?.body || ''); return { ok: true } } },
  { method: 'GET', path: /^\/tactical-meetings\/(\d+)\/tasks$/, data: ({ m }) => ({ tasks: TASKS[m[1]] || [] }) },
  { method: 'GET', path: /^\/goal-targets$/, data: () => ({ targets: TARGETS }) },
  { method: 'GET', path: /^\/me\/target-alerts$/, data: () => ({ alerts: ALERTS.filter((a) => !String(EXPLAINED[a.meetingId] || '').trim()) }) },
  { method: 'GET', path: /^\/hc\/leave$/, data: () => ({ requests: LEAVES }) },
  { method: 'POST', path: /^\/hc\/leave$/, data: ({ body }) => {
    const b = body || {}
    const rec = { id: `lv_demo_${leaveSeq++}`, coachId: 901, coachName: 'Demo Setter', userRole: 'telecaller', from: b.from, to: b.to || b.from,
      duration: b.duration || 'full', ...(b.part ? { part: b.part } : {}), ...(b.fromTime ? { fromTime: b.fromTime, toTime: b.toTime, part: b.fromTime < '13:00' ? '1st' : '2nd' } : {}), reason: String(b.reason || ''), status: 'pending', createdAt: iso(Date.now()) }
    LEAVES.unshift(rec)
    return { ok: true, request: rec }
  } },
]

export default [
  // View profile → Change password: the demo's current password is demo1234.
  { method: 'POST', path: /^\/me\/password$/, data: ({ body }) => (body?.current === 'demo1234' ? { ok: true } : { __status: 400, body: { error: 'current password is incorrect' } }) },
  { method: 'GET', path: /^\/me$/, data: { id: 901, name: 'Demo Setter', role: 'staff', orgRole: 'telecaller', seniority: 'senior', department: 'sales', phone: '9876500901', email: 'setter@example.com', pages: null, photo: null } },

  // Lead queues (Dashboard cards, Assigned, Overall Leads, search)
  { method: 'GET', path: /^\/caller\/queue$/, data: ({ query }) => queue(query) },
  { method: 'GET', path: /^\/caller\/lead-history\/([^/]+)$/, data: ({ m }) => {
    const ph = decodeURIComponent(m[1]); const l = LEADS.find((x) => x.phone === ph)
    return { phone: ph, name: l?.name || ph, ...(REPEAT_HISTORY[ph] || { summary: { registrations: 1, previousSetters: [] }, events: [] }) }
  } },
  { method: 'GET', path: /^\/caller\/batches$/, data: [] },
  { method: 'GET', path: /^\/caller\/note\/([^/]+)\/latest$/, data: ({ m }) => NOTES[decodeURIComponent(m[1])] || { __status: 404, body: { error: 'no note yet' } } },
  { method: 'POST', path: /^\/caller\/note\/([^/]+)$/, data: ({ m, body }) => { clearCall(); return saveNote(decodeURIComponent(m[1]), body || {}) } },

  // Call engine (all local: nothing is dialled)
  { method: 'POST', path: /^\/caller\/rt-ticket$/, data: () => { window.EventSource = DemoEventSource; keepFormInView(); return { ticket: 'demo-ticket' } } },
  { method: 'GET', path: /^\/caller\/state$/, data: () => ({ paused: false, autoPauseReason: null, activeCall: null, serverNow: Date.now() }) },
  { method: 'POST', path: /^\/caller\/dial$/, data: ({ body }) => { const callId = `demo-call-${dialCount + 1}`; playCall(String(body?.phone || ''), callId); return { ok: true, callId, providerCallId: null } } },
  { method: 'POST', path: /^\/caller\/hangup$/, data: () => { clearCall(); return { ok: true } } },

  // Dashboard
  { method: 'GET', path: /^\/setter\/goals$/, data: { goals: { twohr: 2, half: 3, full: 18, monthly: 30 } } },
  { method: 'GET', path: /^\/setter\/appt-count$/, data: ({ query }) => ({ month: query.month || monthKey, count: 15, days: BOOKED_DAYS }) },
  { method: 'GET', path: /^\/setters\/leaderboard$/, data: { setters: LEADERBOARD } },
  { method: 'GET', path: /^\/hc\/my-attendance$/, data: ({ query }) => ({ month: query.month || monthKey, marks: MARKS }) },

  // Tactical Meeting, Leave Details, Notifications
  ...STAFF_ROUTES,
]
