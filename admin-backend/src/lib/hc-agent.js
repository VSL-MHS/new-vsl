// ============================================================
// HC Lead Assign Agent (Admin → Agent page).
//
// Gives each booked 1:1 that has no health coach yet to the coach most likely to
// convert that kind of person, without double-booking anyone:
//   1. Score every enabled health coach on the coach's own consult history over
//      the last `historyDays` days: of the consults they did with people who
//      share this lead's age band / gender / location / profession / sugar level
//      (the ticked "Match on" details), how many converted. Small samples are
//      pulled toward the coach's overall rate, which is pulled toward the team
//      rate, so one lucky conversion can't top the list.
//   2. Walk the coaches in score order (priority 1, 2, 3 …) and give the lead to
//      the first one with no other 1:1 within `slotMinutes` of this one.
//   3. Nobody free → keep the lead (status "waiting") and try again on every run,
//      so a coach who frees up (a cancel / reschedule) gets it. Once the
//      appointment is less than `deadlineMinutes` away it is flagged "needs you"
//      for the admin instead.
// Every decision is written to agent_hc_log with the reason shown on the page.
//
// The pure parts (normalise, stats, score, pick) take plain data so they can be
// tested without a database. hcAgentTick() does the reading and writing.
// ============================================================

export const AGENT_KEY = 'hc_agent'
export const FACTORS = ['age', 'gender', 'location', 'profession', 'sugar']
export const DEFAULT_SETTINGS = Object.freeze({
  enabled: false, historyDays: 30, factors: [...FACTORS], deadlineMinutes: 30, slotMinutes: 60,
})
const K_COACH = 10 // weight of the team rate behind a coach's overall rate
const K_FACTOR = 5 // weight of the coach's overall rate behind a per-detail rate
const MIN_SHOWN = 3 // a per-detail rate is quoted in the reason only from this many consults

const FACTOR_LABEL = { age: 'age', gender: 'gender', location: 'location', profession: 'profession', sugar: 'sugar level' }

export function cleanSettings(raw = {}) {
  const s = { ...DEFAULT_SETTINGS, ...(raw && typeof raw === 'object' ? raw : {}) }
  const days = Number(s.historyDays)
  return {
    enabled: s.enabled === true,
    historyDays: [1, 7, 15, 30].includes(days) ? days : DEFAULT_SETTINGS.historyDays,
    factors: Array.isArray(s.factors) ? FACTORS.filter((f) => s.factors.includes(f)) : [...FACTORS],
    deadlineMinutes: Math.min(Math.max(Number(s.deadlineMinutes) || DEFAULT_SETTINGS.deadlineMinutes, 0), 24 * 60),
    slotMinutes: Math.min(Math.max(Number(s.slotMinutes) || DEFAULT_SETTINGS.slotMinutes, 15), 240),
  }
}

// One person's details as the setter typed them → comparable keys ('' = unknown).
const norm = (v) => String(v ?? '').trim().toLowerCase().replace(/\s+/g, ' ')
export function normDemo(r = {}) {
  let profession = norm(r.professional ?? r.profession)
  if (profession === 'private employee') profession = 'private'
  return {
    age: norm(r.age),
    gender: norm(r.gender),
    location: norm(r.location).replace(/[.,]+$/, ''),
    profession,
    sugar: norm(r.sugar_level ?? r.sugar),
  }
}

// history: [{ coachId, converted, demo }] — one row per consult the coach did.
export function buildStats(history = []) {
  const coaches = new Map()
  let n = 0
  let conv = 0
  for (const h of history) {
    const id = Number(h.coachId)
    if (!coaches.has(id)) coaches.set(id, { n: 0, conv: 0, by: {} })
    const c = coaches.get(id)
    c.n += 1; n += 1
    if (h.converted) { c.conv += 1; conv += 1 }
    for (const f of FACTORS) {
      const v = h.demo?.[f]
      if (!v) continue
      const key = `${f}:${v}`
      const b = c.by[key] || (c.by[key] = { n: 0, conv: 0 })
      b.n += 1
      if (h.converted) b.conv += 1
    }
  }
  return { teamRate: n ? conv / n : 0.35, coaches }
}

// Rank coaches for one lead. Returns [{ coachId, score, overall, parts }] best first.
export function scoreCoaches(demo, coachIds, stats, factors = FACTORS) {
  const ranked = coachIds.map((id) => {
    const c = stats.coaches.get(Number(id)) || { n: 0, conv: 0, by: {} }
    const overall = (c.conv + K_COACH * stats.teamRate) / (c.n + K_COACH)
    const parts = []
    for (const f of factors) {
      const v = demo?.[f]
      if (!v) continue
      const b = c.by[`${f}:${v}`] || { n: 0, conv: 0 }
      parts.push({ factor: f, value: v, n: b.n, conv: b.conv, rate: (b.conv + K_FACTOR * overall) / (b.n + K_FACTOR) })
    }
    const score = parts.length ? parts.reduce((s, p) => s + p.rate, 0) / parts.length : overall
    return { coachId: Number(id), score, overall, consults: c.n, parts }
  })
  // Ties: more history first, then lower id — stable and explainable.
  return ranked.sort((a, b) => b.score - a.score || b.consults - a.consults || a.coachId - b.coachId)
}

// First coach (in rank order) with no other 1:1 within slotMinutes of apptAt.
// busy: Map coachId → [ms timestamps of their booked 1:1s].
export function pickFree(ranked, busy, apptAtMs, slotMinutes) {
  const gap = slotMinutes * 60 * 1000
  const skipped = []
  for (let i = 0; i < ranked.length; i++) {
    const r = ranked[i]
    const clash = (busy.get(r.coachId) || []).some((t) => Math.abs(t - apptAtMs) < gap)
    if (!clash) return { pick: r, priority: i + 1, skipped }
    skipped.push(r)
  }
  return { pick: null, priority: null, skipped }
}

const pct = (x) => `${Math.round(x * 100)}%`
export function reasonFor({ pick, priority, skipped }, names, apptLabel) {
  const nm = (id) => names.get(Number(id)) || `Coach #${id}`
  if (!pick) {
    return `Every coach already has a 1:1 around ${apptLabel} — waiting for one to free up.`
  }
  const shown = pick.parts.filter((p) => p.n >= MIN_SHOWN)
  const like = shown.length
    ? `${pct(shown.reduce((s, p) => s + p.conv, 0) / shown.reduce((s, p) => s + p.n, 0))} of consults with similar people (${shown.map((p) => `${FACTOR_LABEL[p.factor]} ${p.value}`).join(', ')})`
    : pick.consults ? `${pct(pick.overall)} overall (not enough history with similar people yet)` : 'no history yet — ranked on the team rate'
  const head = priority === 1
    ? `Best match: ${nm(pick.coachId)} converts ${like}.`
    : `${skipped.map((s) => nm(s.coachId)).join(', ')} already ${skipped.length === 1 ? 'has' : 'have'} a 1:1 then, so it went to priority #${priority}: ${nm(pick.coachId)}, who converts ${like}.`
  return `${head} Free at ${apptLabel}.`
}

const IST = 'Asia/Kolkata'
const apptLabelOf = (d) => new Date(d).toLocaleString('en-IN', { timeZone: IST, day: '2-digit', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true })

// ---------------- database side ----------------

let _ready = null
export function ensureAgentTables(query) {
  if (!_ready) {
    _ready = query(`CREATE TABLE IF NOT EXISTS agent_hc_log (
        id BIGSERIAL PRIMARY KEY,
        lead_phone TEXT NOT NULL,
        appt_at TIMESTAMPTZ NOT NULL,
        status TEXT NOT NULL,              -- assigned | waiting | needs_you
        coach_id INT,
        priority INT,
        score NUMERIC,
        reason TEXT NOT NULL DEFAULT '',
        setter_id INT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        UNIQUE (lead_phone, appt_at) )`)
      .then(() => query(`CREATE INDEX IF NOT EXISTS agent_hc_log_created_idx ON agent_hc_log (created_at DESC)`))
      .catch((e) => { _ready = null; throw e })
  }
  return _ready
}

export async function getAgentSettings(query) {
  const { rows } = await query(`SELECT value FROM settings WHERE key = $1 AND funnel = 'paid'`, [AGENT_KEY])
  let v = null
  try { v = JSON.parse(rows[0]?.value || 'null') } catch { v = null }
  return cleanSettings(v || {})
}
export async function saveAgentSettings(query, patch) {
  const next = cleanSettings({ ...(await getAgentSettings(query)), ...patch })
  await query(
    `INSERT INTO settings (key, funnel, value) VALUES ($1, 'paid', $2)
     ON CONFLICT (key, funnel) DO UPDATE SET value = EXCLUDED.value`,
    [AGENT_KEY, JSON.stringify(next)],
  )
  return next
}

const REAL = `COALESCE(l.batch_code,'') <> 'TEST' AND COALESCE(l.source,'') <> 'test'`
// Null-safe on purpose: a lead with no consult yet has hc_status NULL, and
// NOT (… OR NULL) would be NULL — which would silently drop every new lead.
const CONVERTED = `(l.converted IS TRUE OR COALESCE(l.hc_status = 'done' AND (l.hc_data->>'status' = 'paid' AND COALESCE(l.hc_data->>'conv_pending', '') <> 'true'), false))`
// The latest call note that carries any of the person details, per lead.
const LATEST_DEMO = `SELECT DISTINCT ON (lead_phone) lead_phone, age, gender, location, professional, sugar_level
   FROM call_notes
  WHERE COALESCE(age,'') <> '' OR COALESCE(gender,'') <> '' OR COALESCE(location,'') <> ''
     OR COALESCE(professional,'') <> '' OR COALESCE(sugar_level,'') <> ''
  ORDER BY lead_phone, created_at DESC`

let _running = false
// One pass. `now` is injectable for tests. Returns a summary.
// The agent acts ONLY while the admin has switched it ON. OFF = the old process
// (coaches grab from the pool, admins hand over) carries on untouched.
export async function hcAgentTick({ query, now = () => new Date() } = {}) {
  if (_running) return { skipped: 'already running' }
  _running = true
  try {
    await ensureAgentTables(query)
    const settings = await getAgentSettings(query)
    if (!settings.enabled) return { skipped: 'agent is off' }

    const { rows: coaches } = await query(
      `SELECT id, name FROM users WHERE role = 'health_coach' AND enabled IS NOT FALSE ORDER BY id`)
    if (!coaches.length) return { assigned: 0, waiting: 0, needsYou: 0, note: 'no health coaches' }
    const names = new Map(coaches.map((c) => [Number(c.id), c.name]))
    const coachIds = coaches.map((c) => Number(c.id))

    // Upcoming booked 1:1s with no coach yet (not converted, real leads).
    const { rows: leads } = await query(
      `SELECT l.phone, l.appt_at, l.assigned_user_id, d.age, d.gender, d.location, d.professional, d.sugar_level
         FROM leads l LEFT JOIN (${LATEST_DEMO}) d ON d.lead_phone = l.phone
        WHERE l.appt_at > $1 AND l.hc_user_id IS NULL AND ${REAL} AND NOT ${CONVERTED}
        ORDER BY l.appt_at, l.phone
        LIMIT 300`, [now()])
    if (!leads.length) return { assigned: 0, waiting: 0, needsYou: 0 }

    // Coach history over the chosen window (consult filed = hc_status done).
    const { rows: hist } = await query(
      `SELECT l.hc_user_id AS coach_id, ${CONVERTED} AS converted,
              d.age, d.gender, d.location, d.professional, d.sugar_level
         FROM leads l LEFT JOIN (${LATEST_DEMO}) d ON d.lead_phone = l.phone
        WHERE l.hc_user_id = ANY($1::int[]) AND l.hc_status = 'done' AND ${REAL}
          AND COALESCE((l.hc_data->>'saved_at')::timestamptz, l.hc_assigned_at, l.updated_at) >= $2::timestamptz - make_interval(days => $3::int)`,
      [coachIds, now(), settings.historyDays])
    const stats = buildStats(hist.map((h) => ({ coachId: h.coach_id, converted: h.converted, demo: normDemo(h) })))

    // Coaches' existing 1:1s around the window we're filling.
    const first = new Date(leads[0].appt_at).getTime() - settings.slotMinutes * 60000
    const last = new Date(leads[leads.length - 1].appt_at).getTime() + settings.slotMinutes * 60000
    const { rows: booked } = await query(
      `SELECT hc_user_id, appt_at FROM leads
        WHERE hc_user_id = ANY($1::int[]) AND appt_at BETWEEN $2 AND $3`,
      [coachIds, new Date(first), new Date(last)])
    const busy = new Map()
    for (const b of booked) {
      const id = Number(b.hc_user_id)
      if (!busy.has(id)) busy.set(id, [])
      busy.get(id).push(new Date(b.appt_at).getTime())
    }

    const out = { assigned: 0, waiting: 0, needsYou: 0 }
    for (const lead of leads) {
      const apptMs = new Date(lead.appt_at).getTime()
      const ranked = scoreCoaches(normDemo(lead), coachIds, stats, settings.factors)
      const choice = pickFree(ranked, busy, apptMs, settings.slotMinutes)
      const label = apptLabelOf(lead.appt_at)
      let status
      let reason = reasonFor(choice, names, label)
      if (choice.pick) {
        // Only if still unclaimed — a coach may have grabbed it a moment ago.
        // eslint-disable-next-line no-await-in-loop
        const upd = await query(
          `UPDATE leads SET hc_user_id = $2, hc_assigned_at = now(), updated_at = now()
            WHERE phone = $1 AND hc_user_id IS NULL AND appt_at = $3 RETURNING name`,
          [lead.phone, choice.pick.coachId, lead.appt_at])
        if (!upd.rowCount) continue
        status = 'assigned'
        out.assigned += 1
        if (!busy.has(choice.pick.coachId)) busy.set(choice.pick.coachId, [])
        busy.get(choice.pick.coachId).push(apptMs)
        // Same notification trail as an admin hand-over, so the coach is told.
        try {
          // eslint-disable-next-line no-await-in-loop
          await query(
            `INSERT INTO hc_moves (batch_id, lead_phone, lead_name, from_coach_id, to_coach_id, moved_by_id, moved_by_name)
             VALUES ($1, $2, $3, NULL, $4, NULL, 'HC Lead Assign Agent')`,
            [`agent-${lead.phone}-${apptMs}`, lead.phone, upd.rows[0]?.name || '', choice.pick.coachId])
        } catch { /* hc_moves may not exist yet on a fresh DB — the assignment stands */ }
      } else if (apptMs - now().getTime() <= settings.deadlineMinutes * 60000) {
        status = 'needs_you'
        out.needsYou += 1
        reason = `No coach is free around ${label} and the appointment is close — please hand it to a coach yourself.`
      } else {
        status = 'waiting'
        out.waiting += 1
      }
      // eslint-disable-next-line no-await-in-loop
      await query(
        `INSERT INTO agent_hc_log (lead_phone, appt_at, status, coach_id, priority, score, reason, setter_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (lead_phone, appt_at) DO UPDATE SET status = EXCLUDED.status, coach_id = EXCLUDED.coach_id,
           priority = EXCLUDED.priority, score = EXCLUDED.score, reason = EXCLUDED.reason, updated_at = now()
         WHERE agent_hc_log.status <> 'assigned'`,
        [lead.phone, lead.appt_at, status, choice.pick?.coachId ?? null, choice.priority,
          choice.pick ? Math.round(choice.pick.score * 1000) / 1000 : null, reason, lead.assigned_user_id ?? null])
    }
    return out
  } finally {
    _running = false
  }
}
