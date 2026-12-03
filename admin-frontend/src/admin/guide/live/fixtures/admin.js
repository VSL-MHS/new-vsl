// Sample data for the admin guide demos. All names, phones and numbers are made up.
// Split into batches (admin-a … admin-e) so the screens can be built side by side.
import A from './admin-a.js'
import B from './admin-b.js'
import C from './admin-c.js'
import D from './admin-d.js'
import E from './admin-e.js'
import SS from './admin-sales-setter.js'
import { organicSample } from './organic.js'
import { rbSample } from './rb.js'

// Repeat Lead Agent demo (Agent page) — names and phones are made up.
const RA = { mode: 'dry_run' }
function repeatAgentSample() {
  const t = (mins) => new Date(Date.now() - mins * 60_000).toISOString()
  const row = (id, mins, name, phone, state, action, prev, reason, extra = {}) => ({
    id, phone, lead_name: name, arrived_at: t(mins + 3), created_at: t(mins), visit_no: 2, lead_state: state, action,
    dry_run: RA.mode === 'dry_run', prev_setter: prev, reason, assigned_to_name: null, assigned_by_name: null, current_setter: null, ...extra })
  return {
    settings: { mode: RA.mode, changedAt: t(180), changedBy: 'Demo Admin' }, days: 7, jobOnThisServer: false,
    stateLabels: { active_1to1: 'Active 1:1', consult_done: 'Consult done', no_show: 'Coach no-show', cancelled: 'Cancelled', dnp: 'DNP', not_booked: 'Not Booked', call_back: 'Follow up (Call back)', next_batch: 'Next batch', never_called: 'Never called', other: 'Still being worked', unassigned: 'No setter', converted: 'Converted', test: 'Test lead' },
    actionLabels: { kept: 'Kept · Contact now', cleared: 'Cleared to Unassigned', unassigned: 'Waits in Unassigned', logged: 'Logged only', merged: 'Counted (already open)', waiting: 'Waiting (setter on it)', error: 'Error' },
    rows: [
      row(6, 12, 'Anitha Demo', '9000000131', 'active_1to1', 'kept', 'Demo Setter', 'Has an active 1:1 — stays with Demo Setter at the top of Assigned.'),
      row(5, 25, 'Suresh Example', '9000000132', 'not_booked', 'cleared', 'Keerthana', 'Marked Not Booked — cleared from Keerthana to Unassigned.', { assigned_to_name: 'Demo Setter', assigned_by_name: 'Mona' }),
      row(4, 41, 'Ramesh Sample', '9000000133', 'dnp', 'waiting', 'Priya', 'Priya worked this lead 6 min ago — it is cleared only after 20 quiet minutes.'),
      row(3, 64, 'Kavya Demo', '9000000134', 'cancelled', 'cleared', 'Keerthana', 'Its 1:1 was cancelled — cleared from Keerthana to Unassigned.'),
      row(2, 95, 'Vinoth Example', '9000000135', 'converted', 'logged', 'Priya', 'Already converted — never reassigned to a setter.'),
      row(1, 130, 'Deepa Sample', '9000000136', 'unassigned', 'unassigned', null, 'No setter has it — it waits in Unassigned for a manager.'),
    ],
  }
}
const UNASSIGNED = [
  { phone: '9000000134', name: 'Kavya Demo', assigned_user_id: null, registered_at: new Date(Date.now() - 9 * 864e5).toISOString(), last_note_outcome: 'not_interested', appt_label: 'cancelled',
    repeat_open: false, repeat_kind: 'held', repeat_count: 1, repeat_at: new Date(Date.now() - 67 * 60_000).toISOString(), repeat_prev_setter: 'Keerthana', repeat_state: 'cancelled' },
  { phone: '9000000136', name: 'Deepa Sample', assigned_user_id: null, registered_at: new Date(Date.now() - 4 * 864e5).toISOString(), last_note_outcome: null,
    repeat_open: false, repeat_kind: 'held', repeat_count: 1, repeat_at: new Date(Date.now() - 133 * 60_000).toISOString(), repeat_prev_setter: null, repeat_state: 'unassigned' },
  { phone: '9000000137', name: 'Arun Demo', assigned_user_id: null, registered_at: new Date(Date.now() - 50 * 60_000).toISOString(), last_note_outcome: null,
    repeat_open: false, repeat_kind: null, repeat_count: 0 },
]

// Developer → Cron Jobs: a made-up server that has been up 3 hours, times relative to now.
const MIN = 60_000
function cronJobsSample() {
  const now = Date.now()
  const boot = now - 3 * 60 * MIN
  const job = (id, name, everyMs, description, last = {}) => ({
    id, name, everyMs, description, group: 'This server', enabled: true, offReason: '', firstDelayMs: 0,
    runs: Math.floor((now - boot) / everyMs), failures: 0, running: false,
    lastStartAt: now - 40_000, lastEndAt: now - 38_000, lastMs: 1200, lastOk: true, lastError: null, lastNote: '',
    nextAt: now - 40_000 + everyMs, ...last,
  })
  return {
    now,
    server: { bootedAt: boot, uptimeSec: Math.round((now - boot) / 1000), env: 'production' },
    jobs: [
      job('sheet-import', '₹199 sheet lead import', 2 * MIN, 'Reads the ₹199 Google Sheet and adds or updates its rows as leads.', { lastNote: '3 lead(s) from 204 sheet rows' }),
      job('pennovate-import', 'Pennovate lead import', 2 * MIN, 'Reads the Pennovate “Paid Leads” sheet, adds its people as paid Pennovate leads and rebuilds the Pennovate order list.', { lastNote: '0 lead(s), 116 order(s) from 116 sheet rows' }),
      job('converted-sync', 'Converted leads sheet', 2 * MIN, 'Adds every newly converted lead to the “vsl paid” Google Sheet (does nothing until a sheet link is saved).', { lastOk: false, failures: 2, lastNote: '', lastError: 'Sheets API 429: Quota exceeded for quota metric \'Read requests\' — too many sheet reads this minute.' }),
      job('pennovate-sheet', 'Pennovate live sheet', MIN, 'Mirrors every Pennovate lead, with its setter and health-coach work, into the Pennovate Google Sheet — writes only when something changed.', { lastNote: 'No change (116 leads)', lastMs: 640 }),
      job('auto-assign', 'Auto-assign new leads', 5 * MIN, 'Shares new unassigned leads round-robin across the setter pool chosen in Leads Logic.', { lastNote: '2 lead(s) shared across 6 setter(s)' }),
      job('page-block', 'Idle setter lock', MIN, 'When switched on in settings, locks the pages of setters who have been idle too long.', { lastNote: 'Switched off in settings', lastMs: 12 }),
      job('auto-no-show', 'Stale appointment bounce', 10 * MIN, 'Sends any appointment that is 24 hours past its time with no health-coach update back to its setter.', { lastNote: '0 appointment(s) sent back', lastMs: 380 }),
      job('meta-sync', 'Meta ad data sync', 10 * MIN, 'Pulls today’s and yesterday’s per-ad spend, clicks and views from Facebook (a 7-day catch-up at start-up).', { running: true, lastStartAt: now - 4000, lastMs: 8400, lastNote: '412 ad-day rows from 9 campaign(s)' }),
      job('view-snapshots', 'Dashboard snapshots', 10 * MIN, 'Pre-computes Analytics, Sales Board, ads report and comparison numbers for the preset date ranges, so those views open instantly.', { lastNote: 'Built 94 views', lastMs: 31200 }),
      { ...job('s3-archive', 'Recording & media archive', 2 * MIN, 'Copies call recordings and stored media into the S3 bucket.'), enabled: false, offReason: 'No S3 bucket is configured — files stay in the database.', runs: 0, lastStartAt: null, lastOk: null, nextAt: null },
    ],
    otherServers: [
      { id: 'slot-hold-sweeper', name: 'Slot hold sweeper', everyMs: MIN, where: '₹199 consult, funnel and funnel 2 servers',
        description: 'Frees appointment slots whose payment hold ran out without a payment, and sends that person the WhatsApp rescue message (only if still unpaid).' },
    ],
  }
}

// Agent page → Setter Lead Logic Agent: three made-up setters, one taking only
// Payment success, and a day of shares that shows every kind of reason.
const SA = {
  on: true, changedAt: null, changedBy: 'Demo Admin',
  setup: { 101: ['paid', 'order_created', 'failed'], 102: ['paid'], 103: ['paid', 'order_created', 'failed'] },
}
const SA_NAMES = { 101: 'Setter Anu', 102: 'Setter Bala', 103: 'Setter Chitra', 104: 'Setter Divya' }
function setterAgentSample(query) {
  const now = Date.now()
  const days = Number(query?.days) || 7
  const names = SA_NAMES
  const ago = (min) => new Date(now - min * MIN).toISOString()
  const all = [
    [12, '9800000010', 'Lead Ten', 101, 'order_created', 'turn', [], 'agent'],
    [17, '9800000009', 'Lead Nine', 102, 'paid', 'owed', [], 'agent'],
    [22, '9800000008', 'Lead Eight', 103, 'order_created', 'next', [102], 'agent'],
    [27, '9800000007', 'Lead Seven', 101, 'failed', 'turn', [], 'agent'],
    [32, '9800000006', 'Lead Six', 103, 'order_created', 'turn', [], 'agent'],
    [37, '9800000005', 'Lead Five', 102, 'paid', 'turn', [], 'agent'],
    [42, '9800000004', 'Lead Four', 101, 'order_created', 'turn', [], 'agent'],
    [60 * 26, '9800000003', 'Lead Three', 103, 'paid', 'turn', [], 'done'],
    [60 * 26, '9800000002', 'Lead Two', 102, 'paid', 'turn', [], 'done'],
    [60 * 26, '9800000001', 'Lead One', 101, 'failed', 'turn', [], 'done'],
  ]
  const rows = all.filter(([m]) => m <= days * 1440).map(([m, phone, name, id, st, why, passed, source], i) => ({
    id: 100 - i, phone, lead_name: name, caller_id: id, owner_now: i === 3 ? 103 : id, pay_state: st, why, passed, source, created_at: ago(m),
  }))
  const pool = Object.keys(SA.setup).map(Number).sort((a, b) => a - b)
    .map((id) => ({ id, name: names[id], states: SA.setup[id], active: true }))
  return {
    on: SA.on, changedAt: SA.changedAt, changedBy: SA.changedBy, runsHere: true, everyMinutes: 5, since: ago(60 * 30),
    uploads: { on: SA.uploads === true, at: null, by: null },
    setters: Object.entries(names).map(([id, name]) => ({ id: Number(id), name })),
    pool, next: pool.some((p) => p.id === 102) ? 102 : pool[0]?.id ?? null, waiting: pool.some((p) => p.id === 102) ? [102] : [],
    names, days, rows, capped: false,
  }
}
// One page of the shares, filtered like the server (/agents/setter/log, 2026-12-02).
function setterAgentLogSample(query) {
  const { rows } = setterAgentSample(query)
  const q = String(query?.q || '').trim().toLowerCase()
  const hit = rows.filter((r) => (!query?.setter || String(r.caller_id) === String(query.setter))
    && (!query?.source || r.source === query.source)
    && (!q || [r.lead_name, r.phone, SA_NAMES[r.caller_id]].some((v) => String(v || '').toLowerCase().includes(q))
      || (/owe/.test(q) && r.why === 'owed') || (/next/.test(q) && r.why === 'next')))
  const off = Number(query?.offset) || 0, lim = Number(query?.limit) || 50
  const tally = Object.entries(rows.reduce((m, r) => ({ ...m, [r.caller_id]: (m[r.caller_id] || 0) + 1 }), {}))
    .map(([id, n]) => ({ caller_id: Number(id), n })).sort((a, b) => b.n - a.n)
  return { days: Number(query?.days) || 7, rows: hit.slice(off, off + lim), total: hit.length, all: rows.length, tally }
}

// Agent page → HC Lead Assign Agent: made-up settings (kept while the demo runs)
// and a few decisions showing each status.
const HCA = { enabled: false, historyDays: 30, factors: ['age', 'gender', 'sugar'], deadlineMinutes: 30, slotMinutes: 60 }
const HCA_FACTORS = ['age', 'gender', 'location', 'profession', 'sugar']
function hcAgentSample() {
  const now = Date.now()
  const at = (min) => new Date(now + min * MIN).toISOString()
  const row = (id, ago, inMin, lead, setter, coach, status, priority, reason) => ({
    id, lead_phone: `98000002${String(id).padStart(2, '0')}`, appt_at: at(inMin), status, priority, score: priority ? 0.6 - priority * 0.1 : null, reason,
    created_at: at(-ago), updated_at: at(-ago), lead_name: lead, setter_name: setter, coach_name: coach,
    current_coach_id: coach ? 311 : null, current_coach_name: coach, lead_appt_at: at(inMin),
  })
  return {
    settings: { ...HCA }, factors: HCA_FACTORS,
    rows: [
      row(5, 8, 160, 'Kiran Demo', 'Setter Anu', 'Dr. Priya Demo', 'assigned', 1, 'Dr. Priya Demo converts 47% of 35–44, male, high-sugar people — the best match, and free at that time.'),
      row(4, 25, 220, 'Meera Sample', 'Setter Bala', 'Dr. Arjun Demo', 'assigned', 2, 'Best match Dr. Priya Demo already has a 1:1 within the hour, so it went to the next priority, Dr. Arjun Demo.'),
      row(3, 40, 95, 'Ravi Sample', 'Setter Chitra', '', 'waiting', null, 'Every matching coach has a 1:1 within the hour — re-checked every 5 minutes.'),
      row(2, 70, 20, 'Asha Demo', 'Setter Anu', '', 'needs_you', null, 'Less than 30 minutes to the 1:1 and no coach is free — please hand it over yourself.'),
    ],
  }
}

const FFS = { at: '2026-11-25T18:20:00Z', by: 'Demo Admin', funnels: [
  { key: '199', label: '199 - MHS', site: 'https://consult.doctorfarmer.org/', on: true, moveTo: null, offAt: null, moved: 0 },
  { key: '199-mnj', label: '199 - TFS', site: 'https://consult.myhealthschool.in/', on: false, moveTo: '199', offAt: '2026-11-25T18:20:00Z', moved: 1, lastMoved: '2026-11-26T04:10:00Z' },
  { key: 'spl-webinar', label: 'SPL Webinar', site: 'https://1to1consult.myhealthschool.in/', on: true, moveTo: null, offAt: null, moved: 0 },
  { key: '50', label: '50 - MHS', site: 'https://doctorfarmer.org/', on: false, moveTo: '199', offAt: '2026-11-25T18:20:00Z', moved: 3, lastMoved: '2026-11-26T05:02:00Z' },
  { key: '50-organic', label: '50 - Organic', site: 'https://doctorfarmer.org/support', on: true, moveTo: null, offAt: null, moved: 0 },
  { key: 'pennovate', label: 'Pennovate', site: null, on: true, moveTo: null, offAt: null, moved: 0 },
  { key: 'incoming', label: 'Incoming', site: null, on: true, moveTo: null, offAt: null, moved: 0 },
  { key: 'mdc-camp', label: 'MDC Camp', site: null, on: true, moveTo: null, offAt: null, moved: 0 },
  { key: 'retargeting', label: 'Retargeting', site: null, on: true, moveTo: null, offAt: null, moved: 0 },
] }
// Upload-only funnels added with "Add funnel" (2026-11-27) — made-up.
const CUSTOM_FUNNELS = [
  { value: 'diabetes-camp-dec', label: 'Diabetes Camp Dec', at: '2026-11-27T05:10:00Z', by: 'Demo Admin', leads: 42 },
  { value: 'walk-in-trial', label: 'Walk-in Trial', at: '2026-11-27T06:30:00Z', by: 'Demo Admin', leads: 0 },
]
const slug = (t) => String(t || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24)
// Leads Upload: one file waiting, with numbers already in the CRM (2026-11-30) — made-up.
const UPLOADS = [{ id: 901, fileName: 'Webinar_Leads_Demo.xlsx', sizeBytes: 94000, createdAt: '2026-11-30T05:56:00Z',
  uploadedBy: 'Demo Admin', status: 'received', totalRows: null, importedRows: null, funnel: null, funnelLabel: null, note: '' }]
const UPLOAD_EXISTING = [
  { phone: '5000000101', name: 'Demo Kavya', setter: 'Demo Setter A', coach: null, action: 'cleared', state: 'dnp', stateLabel: 'DNP' },
  { phone: '5000000102', name: 'Demo Ravi', setter: 'Demo Setter B', coach: null, action: 'cleared', state: 'active_1to1', stateLabel: 'Active 1:1' },
  { phone: '5000000103', name: 'Demo Meena', setter: null, coach: null, action: 'unassigned', state: 'unassigned', stateLabel: 'No setter' },
  { phone: '5000000104', name: 'Demo Arun', setter: 'Demo Setter A', coach: 'Demo Coach', action: 'coach', state: 'coach_follow_up', stateLabel: 'Coach follow up' },
  { phone: '5000000105', name: 'Demo Latha', setter: 'Demo Setter B', coach: null, action: 'logged', state: 'converted', stateLabel: 'Converted' },
]

export default [
  { method: 'GET', path: /^\/me$/, data: { id: 1, name: 'Demo Admin', role: 'admin', orgRole: 'admin', email: 'admin@example.com', pages: null } },
  { method: 'GET', path: /^\/agents\/hc$/, data: () => hcAgentSample() },
  // Sales Board → Caller / HC insights → Efficiency (made-up; Registration vs Assigned differ).
  { method: 'GET', path: /^\/team\/efficiency$/, data: ({ query }) => {
    const reg = query?.basis === 'registered'
    const s = (id, name, seniority, total, talked, booked) => ({ id, name, seniority, total_leads: total, talked, booked })
    return {
      basis: reg ? 'registered' : 'assigned',
      setters: reg
        ? [s(701, 'Asha Demo', 'senior', 52, 40, 37), s(702, 'Ravi Demo', 'senior', 47, 35, 30), s(703, 'Meena Demo', 'junior', 38, 26, 21)]
        : [s(701, 'Asha Demo', 'senior', 58, 44, 39), s(702, 'Ravi Demo', 'senior', 44, 33, 29), s(703, 'Meena Demo', 'junior', 41, 27, 22)],
      coaches: [{ id: 311, name: 'Dr. Priya Demo', seniority: 'senior', consultations: 30, conversions: 16 }, { id: 312, name: 'Dr. Arjun Demo', seniority: 'senior', consultations: 26, conversions: 11 }],
    }
  } },
  // Sales Board → Call talk time (made-up Tata numbers; one setter has no Tata ID).
  { method: 'GET', path: /^\/caller\/talk-time$/, data: () => ({
    ready: true, total: 412, outgoing: 371, incoming: 41, leads: 268, connected: 174, missed: 238, missedIn: 9,
    uniqConnected: 131, talkSecs: 61_380, days: 6, setters: 3, setterDays: 16, medianGapSecs: 214, gaps: 396,
    lastAt: new Date(Date.now() - 3 * MIN).toISOString(), unlinked: 57, noTataId: ['Meena Demo'],
  }) },
  { method: 'PUT', path: /^\/agents\/hc$/, data: ({ body }) => {
    if (typeof body?.enabled === 'boolean') HCA.enabled = body.enabled
    if (body?.historyDays != null) HCA.historyDays = Number(body.historyDays)
    if (Array.isArray(body?.factors)) HCA.factors = body.factors.filter((f) => HCA_FACTORS.includes(f))
    return { settings: { ...HCA } }
  } },
  { method: 'POST', path: /^\/agents\/hc\/run$/, data: () => (HCA.enabled ? { assigned: 1, waiting: 1, needsYou: 0 } : { __status: 409, body: { error: 'Switch the agent ON first — while it is OFF the old process runs.' } }) },
  { method: 'GET', path: /^\/cron-jobs$/, data: () => cronJobsSample() },
  // Sales → Organic: made-up sheet numbers (fixtures/organic.js).
  { method: 'GET', path: /^\/organic$/, data: ({ query }) => organicSample(query) },
  // RB Module → VSL Funnel: made-up rows in the live /rb-vsl shape (fixtures/rb.js).
  { method: 'GET', path: /^\/rb-vsl$/, data: ({ query }) => rbSample(query) },
  // Settings → Funnel Forms (2026-11-26): made-up switches; a save is echoed back.
  { method: 'GET', path: /^\/funnel-switches$/, data: () => ({ ...FFS, custom: CUSTOM_FUNNELS }) },
  { method: 'GET', path: /^\/funnels$/, data: () => ({ funnels: CUSTOM_FUNNELS.map(({ value, label }) => ({ value, label })) }) },
  { method: 'GET', path: /^\/lead-uploads$/, data: () => ({ uploads: UPLOADS }) },
  // Sales → Paid Leads: L1 / L2 paid sheets, one row per person.
  { method: 'GET', path: /^\/paid-leads$/, data: ({ query = {} }) => {
    const d = (n) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10)
    const all = [
      { phone: '9840011223', name: 'Lakshmi Narayanan', level: 'L1 & L2', converted_on: d(1) },
      { phone: '9840022334', name: 'Murugan S', level: 'L1', converted_on: d(3) },
      { phone: '9840033445', name: 'Revathi K', level: 'L2', converted_on: d(12) },
      { phone: '9840044556', name: 'Senthil Kumar', level: 'L1', converted_on: d(30) },
    ]
    const q = String(query.q || '').toLowerCase()
    const hit = all.filter((r) => !q || r.phone.includes(q) || r.name.toLowerCase().includes(q))
    const counts = { all: hit.length, L1: hit.filter((r) => r.level === 'L1').length, L2: hit.filter((r) => r.level === 'L2').length, both: hit.filter((r) => r.level === 'L1 & L2').length }
    const want = { L1: 'L1', L2: 'L2', both: 'L1 & L2' }[query.level]
    const rows = want ? hit.filter((r) => r.level === want) : hit
    return { rows, counts, total: rows.length, page: 1, size: 50, sheets: [] }
  } },
  // Marketing → Retargeting: uploaded INACTIVE leads (own table, in no lead count). Made-up people.
  { method: 'GET', path: /^\/inactive-leads(\/export)?$/, data: ({ query }) => {
    const ago = (d) => new Date(Date.now() - d * 86400000).toISOString()
    const all = [
      { id: 4, phone: '9790011223', name: 'Kavitha R', email: 'kavitha.r@example.com', city: 'Coimbatore', note: 'Joined 2024 webinar', extra: { Source: 'Old FB list' }, in_crm: false, source_file: 'old-webinar-2024.xlsx', uploaded_by_name: 'Admin', created_at: ago(2), updated_at: ago(2) },
      { id: 3, phone: '9790022334', name: 'Prakash M', email: '', city: 'Salem', note: '', extra: null, in_crm: true, source_file: 'old-webinar-2024.xlsx', uploaded_by_name: 'Admin', created_at: ago(2), updated_at: ago(2) },
      { id: 2, phone: '9790033445', name: 'Deepa S', email: 'deepa@example.com', city: 'Trichy', note: 'Asked for Tamil batch', extra: { Batch: 'B12', Age: '46' }, in_crm: false, source_file: 'camp-list.csv', uploaded_by_name: 'Admin', created_at: ago(9), updated_at: ago(9) },
      { id: 1, phone: '9790044556', name: 'Ganesh V', email: '', city: '', note: '', extra: null, in_crm: false, source_file: 'camp-list.csv', uploaded_by_name: 'Admin', created_at: ago(9), updated_at: ago(9) },
    ]
    const q = String(query.q || '').toLowerCase()
    const rows = all.filter((r) => !q || r.phone.includes(q) || `${r.name} ${r.email} ${r.city}`.toLowerCase().includes(q))
    return { ready: true, rows, total: rows.length, inCrm: rows.filter((r) => r.in_crm).length, page: 1, size: 50, canUpload: true }
  } },
  // Marketing → Meta Retargeting: Cancelled / Not converted leads unchanged for 15+ days.
  { method: 'GET', path: /^\/meta-retargeting(\/export)?$/, data: ({ query }) => {
    const ago = (d) => new Date(Date.now() - d * 86400000).toISOString()
    const all = [
      { phone: '9840011223', name: 'Lakshmi Narayanan', funnel: 'paid', landing_page_url: 'https://consult.doctorfarmer.org/', st: 'notconv', since: ago(16), days: 16, setter: 'Keerthana', coach: 'Gokila', hc_remarks: 'Wants to talk to family first', registered_at: ago(24) },
      { phone: '9840022334', name: 'Murugan S', funnel: 'paid', landing_page_url: 'https://consult.doctorfarmer.org/', st: 'cancelled', since: ago(18), days: 18, setter: 'Pavithra', coach: null, hc_remarks: null, registered_at: ago(21) },
      { phone: '9840033445', name: 'Revathi K', funnel: 'pennovate', landing_page_url: '', st: 'cancelled', since: ago(27), days: 27, setter: 'Gayathri', coach: null, hc_remarks: null, registered_at: ago(30) },
      { phone: '9840044556', name: 'Senthil Kumar', funnel: 'paid', landing_page_url: 'https://consult.myhealthschool.in/', st: 'notconv', since: ago(41), days: 41, setter: 'Keerthika', coach: 'Aarifa Bathool', hc_remarks: 'Price too high', registered_at: ago(45) },
    ]
    const q = String(query.q || '').toLowerCase()
    const hit = all.filter((r) => !q || r.phone.includes(q) || r.name.toLowerCase().includes(q))
    const counts = { cancelled: hit.filter((r) => r.st === 'cancelled').length, notconv: hit.filter((r) => r.st === 'notconv').length }
    const rows = query.kind && query.kind !== 'all' ? hit.filter((r) => r.st === query.kind) : hit
    const t = new Date(Date.now() - 20 * 60000).toISOString()
    const sync = { cancelled: { ok: true, count: counts.cancelled, at: t, checkedAt: t }, notconv: { ok: true, count: counts.notconv, at: t, checkedAt: t } }
    return { rows, counts, total: rows.length, days: 15, page: 1, size: 50, sync }
  } },
  { method: 'POST', path: /^\/lead-uploads\/\d+\/check$/, data: () => ({ total: 34, numbers: 34, existingCount: UPLOAD_EXISTING.length, existing: UPLOAD_EXISTING, capped: false }) },
  { method: 'POST', path: /^\/lead-uploads\/\d+\/import$/, data: ({ body }) => {
    const rereg = body?.existing === 'reregister'
    const repeats = rereg ? UPLOAD_EXISTING.map(({ phone, name, action, state }) => ({ phone, name, action, state })) : []
    const cleared = repeats.filter((x) => x.action === 'cleared' || x.action === 'unassigned').length
    return { imported: 29, existing: 0, futureDates: 0, skipped: body?.existing === 'skip' ? UPLOAD_EXISTING.length : 0,
      reregistered: repeats.length, repeats, cleared, leftAlone: repeats.length - cleared,
      failed: 0, errors: [], warnings: [], funnel: 'SPL Webinar' }
  } },
  { method: 'POST', path: /^\/funnels$/, data: ({ body }) => {
    const label = String(body?.label || '').trim()
    const value = slug(label)
    if (!value) return { __status: 400, body: { error: 'label must contain letters or numbers' } }
    if (CUSTOM_FUNNELS.some((f) => f.value === value)) return { __status: 400, body: { error: `"${value}" already exists` } }
    CUSTOM_FUNNELS.push({ value, label, at: new Date().toISOString(), by: 'Demo Admin', leads: 0 })
    return { ok: true, funnels: CUSTOM_FUNNELS }
  } },
  { method: 'DELETE', path: /^\/funnels\/([^/]+)$/, data: ({ m }) => {
    const v = decodeURIComponent(m[1])
    const f = CUSTOM_FUNNELS.find((x) => x.value === v)
    if (f?.leads) return { __status: 409, body: { error: `"${f.label}" has ${f.leads} leads — it can't be removed while it holds leads.` } }
    CUSTOM_FUNNELS.splice(CUSTOM_FUNNELS.indexOf(f), 1)
    return { ok: true, funnels: CUSTOM_FUNNELS }
  } },
  { method: 'POST', path: /^\/funnel-switches$/, data: ({ body }) => {
    const b = (body && body.funnels) || {}
    if (!Object.keys(b).some((k) => b[k].on)) return { __status: 400, body: { error: 'Keep at least one funnel ON — moved leads need somewhere to go.' } }
    FFS.funnels = FFS.funnels.map((f) => (b[f.key] ? { ...f, on: !!b[f.key].on, moveTo: b[f.key].on ? null : b[f.key].moveTo, offAt: b[f.key].on ? null : (f.offAt || new Date().toISOString()) } : f))
    FFS.at = new Date().toISOString(); FFS.by = 'Demo Admin'
    return { ...FFS, custom: CUSTOM_FUNNELS }
  } },
  // RB Module play button: no real Meta video in the demo — the pop-up shows the ad's still image.
  { method: 'GET', path: /^\/meta-ad-video$/, data: () => ({}) },
  { method: 'GET', path: /^\/agents\/setter$/, data: ({ query }) => setterAgentSample(query) },
  { method: 'GET', path: /^\/agents\/setter\/log$/, data: ({ query }) => setterAgentLogSample(query) },
  // Repeat Lead Agent (2026-11-19): made-up decisions, newest first.
  { method: 'GET', path: /^\/agents\/repeat$/, data: ({ query }) => repeatAgentSample(query) },
  { method: 'PUT', path: /^\/agents\/repeat$/, data: ({ body }) => {
    RA.mode = ['off', 'dry_run', 'on'].includes(body?.mode) ? body.mode : 'off'
    return { settings: { mode: RA.mode, changedAt: new Date().toISOString(), changedBy: 'Demo Admin' } }
  } },
  // Caller insights → Unassigned card: two repeat leads waiting for a manager + new ones.
  { method: 'GET', path: /^\/sales\/unassigned-count$/, data: { total: UNASSIGNED.length } },
  { method: 'GET', path: /^\/sales\/unassigned-leads$/, data: () => ({ rows: UNASSIGNED, total: UNASSIGNED.length, limit: 200, offset: 0 }) },
  { method: 'PUT', path: /^\/agents\/setter$/, data: ({ body }) => Object.assign(SA, { on: body?.on === true, changedAt: new Date().toISOString(), changedBy: 'Demo Admin' }) },
  { method: 'PUT', path: /^\/agents\/setter\/uploads$/, data: ({ body }) => { SA.uploads = body?.on === true; return { ok: true, uploads: { on: SA.uploads, at: new Date().toISOString(), by: 'Demo Admin' } } } },
  { method: 'PUT', path: /^\/agents\/setter\/setup$/, data: ({ body }) => {
    SA.setup = Object.fromEntries((body?.callerIds || []).map((id) => [id, (body?.callerStates || {})[String(id)] || []]).filter(([, s]) => s.length))
    return { ok: true }
  } },
  // C/D/E (sub-page batches) and A only answer while one of their own screens is
  // playing, so they go first; B answers for everything else.
  ...C,
  ...D,
  ...E,
  ...A,
  ...B,
  // Sales → Setter (the admin's own page): after the rest, so it only answers what they don't.
  ...SS,
]
