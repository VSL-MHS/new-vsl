// ============================================================
// Repeat leads — the user's flow, 2026-11-19 (rules confirmed the same day).
//
// A REPEAT = a funnel registration form (a lead_arrivals row, written by all four
// registration backends) whose phone registered before, more than an hour earlier.
// Forms within the hour are one visit (double clicks, the back button). Payments,
// call outcomes, cancellations, imports and admin-created leads never write
// lead_arrivals, so they can never start this.
//
// Every minute (live server only — ENABLE_REPEAT_LEADS; there is no on/off switch
// in the app, the user's call) the job reads the new forms (after a 3-minute
// settle), locks the lead row, reads its CURRENT state and decides:
//   · active 1:1 (incl. rescheduled), follow up / call back, a coach no-show the
//     setter is rebooking, next batch, "still being worked" → KEPT by the setter:
//     top of Assigned, light red, "Repeat Lead · Contact now"
//   · with the health coach — coach follow up, partial payment, showed up and the
//     form not filed yet → COACH: the coach is alerted, nothing moves
//   · Cancelled / DNP / Not Booked / coach Not converted / never touched → CLEARED:
//     the setter is removed, it waits once in Unassigned, and a manager gives it
//     to a DIFFERENT setter (never back to the one it left) as a Fresh "Repeat Lead"
//   · no setter, or the setter is switched OFF → waits in Unassigned (UNASSIGNED)
//   · a kept / handed-out repeat nobody has called, whose setter is switched OFF
//     later → moved back to Unassigned on the next run (2026-11-25)
//   · converted / test lead → only LOGGED, never reassigned
//   · already an open repeat → MERGED (counted, nothing moves)
//   · the setter touched it in the last 20 minutes → WAITING, tried again later
// Every decision is a lead_repeats row (one per form, UNIQUE arrival_id), so a
// re-run never acts twice. The cursor starts at the newest form on the first run,
// and forms older than MAX_AGE_HOURS are passed over (a server that was down never
// acts on a stale backlog) — old leads are never touched (additive only).
//
// The pure parts (rules, visit numbers, settings) take plain data so they can be
// tested without a database. The read-side SQL fragments are neutral until the
// table exists, so the app reads the same as before until the job first runs.
// ============================================================

export const REPEAT_KEY = 'repeat_leads'
export const CURSOR_KEY = 'repeat_leads_cursor'
export const MODES = ['off', 'dry_run', 'on']
export const GAP_MINUTES = 60
export const SETTLE_MINUTES = 3
export const GRACE_MINUTES = 20
export const MAX_AGE_HOURS = 6
// Setter counts go by RECORD (who did the work) for every lead that changed setter
// from this day on — by a repeat or by any manager move. Earlier moves keep the
// owner rule, so no past number shifts.
export const CREDIT_SINCE = '2026-11-19T00:00:00+05:30'
const LOCK_KEY = 742301190 // pg advisory lock: one runner at a time across servers
const MIN = 60 * 1000

export const STATE_LABEL = {
  active_1to1: 'Active 1:1', no_show: 'Coach no-show', call_back: 'Follow up (Call back)',
  coach_follow_up: 'Coach follow up', partial_payment: 'Partial payment', with_coach: 'With the coach',
  not_converted: 'Not converted (coach)', cancelled: 'Cancelled', dnp: 'DNP', not_booked: 'Not Booked',
  not_touched: 'Not touched', next_batch: 'Next batch', other: 'Still being worked',
  unassigned: 'No setter', converted: 'Converted', test: 'Test lead',
}
export const ACTION_LABEL = {
  kept: 'Kept · Contact now', coach: 'Coach alerted', cleared: 'Cleared to Unassigned', unassigned: 'Waits in Unassigned',
  logged: 'Logged only', merged: 'Counted (already open)', waiting: 'Waiting (setter on it)', error: 'Error',
}

const ms = (v) => (v == null ? null : new Date(v).getTime())

export function cleanRepeatSettings(raw = {}) {
  const s = raw && typeof raw === 'object' ? raw : {}
  return {
    // No switch in the app (the user's call): the job is ON wherever the server
    // runs it (ENABLE_REPEAT_LEADS). A saved 'off' / 'dry_run' is still honoured.
    mode: MODES.includes(s.mode) ? s.mode : 'on',
    changedAt: s.changedAt || null,
    changedBy: s.changedBy || null,
  }
}

// ---- pure rules ----------------------------------------------------------------

// Is this form a repeat? prevArrivalAt = the phone's previous form (if any);
// registeredAt = when the lead row was first created (an imported / pre-arrivals
// lead has no earlier form but did register before).
export function isRepeatArrival({ arrivedAt, prevArrivalAt, registeredAt }, gapMinutes = GAP_MINUTES) {
  const at = ms(arrivedAt)
  const prev = prevArrivalAt != null ? ms(prevArrivalAt) : ms(registeredAt)
  if (at == null || prev == null || Number.isNaN(at) || Number.isNaN(prev)) return false
  return at - prev > gapMinutes * MIN
}

// Registration number of the LAST form in `arrivals` (sorted oldest first): EVERY
// form counts (the user's call, 2026-11-19 — "show all the times they came"), the
// same count as the journey card; a lead created more than an hour before its first
// recorded form counts that earlier registration too. (Whether a form STARTS the
// agent is a different question — isRepeatArrival's 1-hour rule.)
export function visitNumber(arrivals = [], registeredAt = null, gapMinutes = GAP_MINUTES) {
  const ts = arrivals.map(ms).filter((t) => t != null && !Number.isNaN(t))
  const reg = ms(registeredAt)
  const before = reg != null && ts.length && ts[0] - reg > gapMinutes * MIN ? 1 : 0
  return Math.max(1, ts.length + before)
}

// What to do with a lead whose person came back. `s` = the locked lead snapshot
// (see REPEAT_SNAPSHOT_SQL in routes/admin.js). Order matters: the first match wins.
export function classifyRepeat(s = {}) {
  const who = s.owner_name || 'the setter'
  const coach = s.coach_name || 'the health coach'
  if (s.is_test) return { state: 'test', action: 'logged', reason: 'Test lead — left alone.' }
  // With the HEALTH COACH (the user's rule): follow up / partial payment / showed
  // up and the form not filed yet → alert the coach, move nothing. A partial
  // payment counts as converted elsewhere, so it is checked first.
  const coachLive = Boolean(s.hc_user_id && s.coach_live)
  if (s.consulted && coachLive) {
    if (s.pay_mode === 'partial payment') return { state: 'partial_payment', action: 'coach', reason: `On partial payment with ${coach} — the coach is alerted to call them soon.` }
    if (!s.converted && s.hc_result === 'follow up') return { state: 'coach_follow_up', action: 'coach', reason: `On ${coach}'s follow up — the coach is alerted to call them soon.` }
    if (!s.converted && s.hc_status !== 'done') return { state: 'with_coach', action: 'coach', reason: `With ${coach}, the consult form not filed yet — the coach is alerted.` }
  }
  if (s.converted) return { state: 'converted', action: 'logged', reason: 'Already converted — never reassigned to a setter.' }
  // Coach marked NOT CONVERTED (or refunded): a new start with a DIFFERENT setter.
  if (s.consulted && s.hc_status === 'done') {
    if (!s.assigned_user_id || !s.owner_live) return { state: 'not_converted', action: 'unassigned', reason: `${coach} marked it not converted — it waits in Unassigned for a manager.` }
    return { state: 'not_converted', action: 'cleared', reason: `${coach} marked it not converted — cleared from ${who}; a manager gives it to a different setter.` }
  }
  if (!s.assigned_user_id || !s.owner_live) {
    return { state: 'unassigned', action: 'unassigned', reason: 'No setter has it — it waits in Unassigned for a manager.' }
  }
  if (s.appt_at && !s.consulted && !s.coach_no_show) {
    return { state: 'active_1to1', action: 'kept', reason: `Has an active 1:1 — stays with ${who} at the top of Assigned.` }
  }
  const out = s.last_outcome || null
  // On the setter's FOLLOW UP (Call Back list) — the same as an active 1:1.
  // Checked BEFORE Cancelled / DNP / Not Booked: a 1:1 cancelled by choosing
  // "Call back" is on their Call Back list, so it stays with them too. (A call
  // back saved before the call-back time was stored has only its note.)
  if ((s.follow_up_at && !s.completed_at && !s.next_batch_parked) || (out === 'follow_up' && !s.completed_at)) {
    return { state: 'call_back', action: 'kept', reason: `On ${who}'s follow up (Call Back) — came back, call them soon.` }
  }
  const lastNote = ms(s.last_note_saved_at)
  const lastNoShow = ms(s.last_no_show_at)
  if (s.coach_no_show || (lastNoShow != null && (lastNote == null || lastNote <= lastNoShow))) {
    return { state: 'no_show', action: 'kept', reason: `The coach marked a no-show and ${who} is rebooking it — stays with them.` }
  }
  if (s.show_state === 'cancelled') {
    return { state: 'cancelled', action: 'cleared', reason: `Its 1:1 was cancelled — cleared from ${who}; a manager gives it to a different setter.` }
  }
  if ((out === 'not_picked' || out === 'auto_paused') && !s.follow_up_at) {
    return { state: 'dnp', action: 'cleared', reason: `Last call was DNP — cleared from ${who}; a manager gives it to a different setter.` }
  }
  // Not Booked — but a form that only timed out ('incomplete') is no "no".
  if (out === 'not_interested' || (s.completed_at && !s.booked && out !== 'incomplete')) {
    return { state: 'not_booked', action: 'cleared', reason: `Marked Not Booked — cleared from ${who}; a manager gives it to a different setter.` }
  }
  if (s.next_batch_parked) return { state: 'next_batch', action: 'kept', reason: `Parked for the next batch — stays with ${who}.` }
  // NEVER TOUCHED (the user's rule): no call, no saved form → Unassigned; the
  // history keeps "assigned to …, not touched".
  if (!out && !lastNote && !s.any_call) {
    return { state: 'not_touched', action: 'cleared', reason: `${who} never called it (not touched) — cleared; a manager gives it to a different setter.` }
  }
  return { state: 'other', action: 'kept', reason: `Still being worked — stays with ${who}.` }
}

// A repeat that went to a setter — kept ("Contact now") or handed out as Fresh —
// and nobody has called it since, but that setter is now switched OFF (or paused,
// or deleted): nobody will ever call it. The user's rule (2026-11-25): ANY
// re-registered lead on an OFF setter waits in Unassigned, ready for a manager to
// move — even with a 1:1 fixed. So it becomes "held", exactly like a repeat that
// came in while the setter was already OFF.
// `r` = { action, assigned_to, reason } of its deciding row; returns the new fields.
export function strandedToHeld(r = {}, ownerName = '') {
  const who = ownerName || 'Its setter'
  return {
    // a kept row becomes "waits in Unassigned"; a cleared row stays cleared (its
    // setter's record credit hangs on that) and only loses the hand-out
    action: r.action === 'kept' ? 'unassigned' : r.action,
    leadState: r.action === 'kept' ? 'unassigned' : null,   // null = leave as it was
    reason: `${r.reason ? `${r.reason} · ` : ''}Later: ${who} was switched off — it waits in Unassigned for a manager.`,
  }
}
// The deciding rows that are stranded like that (live server, one pass).
export const STRANDED_REPEATS_SQL = `SELECT r.id, r.phone, r.action, r.assigned_to, r.reason, l.name, ou.name AS owner_name
   FROM lead_repeats r
   JOIN leads l ON l.phone = r.phone
   LEFT JOIN users ou ON ou.id = l.assigned_user_id
  WHERE NOT r.dry_run AND r.action IN ('kept', 'cleared', 'unassigned')
    AND r.id = (SELECT max(r2.id) FROM lead_repeats r2 WHERE r2.phone = r.phone AND NOT r2.dry_run
                 AND r2.action IN ('kept', 'cleared', 'unassigned'))
    AND (r.action = 'kept' OR r.assigned_to IS NOT NULL)
    AND NOT EXISTS (SELECT 1 FROM call_notes n WHERE n.lead_phone = r.phone
                     AND n.created_at > COALESCE(r.assigned_at, r.arrived_at))
    AND NOT (ou.id IS NOT NULL AND ou.is_active IS NOT FALSE AND ou.enabled IS NOT FALSE)
  ORDER BY r.id LIMIT $1`

// A lead UPLOADED again (Sales → Leads Upload) while it is already in the CRM, and
// the admin answered "yes, upload as re-registered" (the user's call, 2026-11-30):
// it is a re-registration and leaves its setter — even with a 1:1 or a call back,
// which a form would keep with them. Converted, with the health coach, test leads
// and an already-open repeat keep the agent's own rule (nothing moves). No grace
// wait: the admin chose it. `open` = the lead's last repeat is still open.
export function uploadRepeatDecision(s = {}, { open = false, fileName = '' } = {}) {
  const c = classifyRepeat(s)
  const src = fileName ? `Uploaded again (${String(fileName).slice(0, 80)})` : 'Uploaded again'
  if (c.action === 'logged' || c.action === 'coach') return { ...c, reason: `${src} — ${c.reason}` }
  if (open) return { state: c.state, action: 'merged', reason: `${src} while its last repeat was still open — counted, nothing moved.` }
  if (c.action === 'unassigned') return { ...c, reason: `${src} — ${c.reason}` }
  return { state: c.state, action: 'cleared', reason: `${src} — cleared from ${s.owner_name || 'the setter'}; it goes to a different setter.` }
}

// File one "uploaded again" as a re-registration, inside the caller's transaction:
// an arrival row (what every repeat hangs on), the decision row, and for a clear
// the setter removed — exactly what the Repeat Lead Agent writes for a form. The
// agent later meets this arrival, finds it decided (UNIQUE arrival_id) and skips
// it. `snapshotSql` = routes/admin.js REPEAT_SNAPSHOT_SQL (locks the lead row).
// Returns { decision, snapshot } or null when the lead is gone.
export async function fileUploadRepeat(client, { phone, funnel = null, landing = null, fileName = '', snapshotSql }) {
  const q = (s, a) => client.query(s, a)
  const { rows: [s] } = await q(snapshotSql, [phone])
  if (!s) return null
  const { rows: [o] } = await q(
    `SELECT EXISTS (SELECT 1 FROM lead_repeats w WHERE w.phone = $1 AND w.action = 'waiting') AS waiting,
            (SELECT (r.action IN ('cleared', 'unassigned') AND r.assigned_to IS NULL)
                 OR ((r.action = 'kept' OR r.assigned_to IS NOT NULL)
                     AND NOT EXISTS (SELECT 1 FROM call_notes n WHERE n.lead_phone = r.phone
                                      AND n.created_at > COALESCE(r.assigned_at, r.arrived_at)))
               FROM lead_repeats r WHERE r.phone = $1 AND NOT r.dry_run AND r.action IN ('kept', 'cleared', 'unassigned')
              ORDER BY r.id DESC LIMIT 1) AS open`, [phone])
  const d = uploadRepeatDecision(s, { open: Boolean(o?.waiting || o?.open), fileName })
  const { rows: [a] } = await q(
    `INSERT INTO lead_arrivals (phone, funnel, landing_page_url) VALUES ($1, $2, $3) RETURNING id, arrived_at`,
    [phone, funnel, landing])
  const { rows: [vr] } = await q(
    `SELECT COALESCE(array_agg(arrived_at ORDER BY arrived_at, id), '{}') AS ts FROM lead_arrivals WHERE phone = $1 AND id <= $2`,
    [phone, a.id])
  await q(
    `INSERT INTO lead_repeats (phone, arrival_id, arrived_at, visit_no, lead_state, action, dry_run, prev_setter_id, reason)
     VALUES ($1, $2, $3, $4, $5, $6, false, $7, $8)`,
    [phone, a.id, a.arrived_at, visitNumber(vr?.ts || [], s.registered_at), d.state, d.action, s.assigned_user_id || null, d.reason])
  if (d.action === 'cleared') {
    await q(`UPDATE leads SET assigned_user_id = NULL, pinned_at = NULL, updated_at = now() WHERE phone = $1`, [phone])
    await q(`INSERT INTO lead_assignments (lead_phone, caller_id, kind) VALUES ($1, NULL, 'repeat_cleared')`, [phone])
  }
  return { decision: d, snapshot: s }
}

// A clear waits while the setter is on the lead: a call or a saved form by them in
// the last GRACE_MINUTES. The row is looked at again on every run.
export function applyGrace(d, s = {}, nowMs = Date.now(), graceMinutes = GRACE_MINUTES) {
  if (d.action !== 'cleared') return d
  const t = ms(s.owner_last_touch_at)
  if (t == null || nowMs - t >= graceMinutes * MIN) return d
  const mins = Math.max(0, Math.round((nowMs - t) / MIN))
  return { ...d, action: 'waiting', reason: `${s.owner_name || 'The setter'} worked this lead ${mins} min ago — it is cleared only after ${graceMinutes} quiet minutes.` }
}

// ---- tables, settings ---------------------------------------------------------

let _ready = null
export function ensureRepeatTables(query) {
  if (!_ready) {
    _ready = (async () => {
      await query(`CREATE TABLE IF NOT EXISTS lead_repeats (
        id BIGSERIAL PRIMARY KEY,
        phone TEXT NOT NULL,
        arrival_id BIGINT NOT NULL UNIQUE,
        arrived_at TIMESTAMPTZ NOT NULL,
        visit_no INT,
        lead_state TEXT NOT NULL,
        action TEXT NOT NULL,
        dry_run BOOLEAN NOT NULL DEFAULT false,
        prev_setter_id INT,
        reason TEXT NOT NULL DEFAULT '',
        assigned_to INT,
        assigned_by INT,
        assigned_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now() )`)
      await query(`CREATE INDEX IF NOT EXISTS lead_repeats_phone_idx ON lead_repeats (phone, id DESC)`)
      await query(`CREATE INDEX IF NOT EXISTS lead_repeats_created_idx ON lead_repeats (created_at DESC)`)
      _exists = { ok: true, at: Date.now() }
    })().catch((e) => { _ready = null; throw e })
  }
  return _ready
}

// Read-only "does the table exist yet" — cached a minute; never creates anything,
// so a page read can't change the database.
let _exists = null
export async function repeatReady(query) {
  if (_exists?.ok) return true
  if (_exists && Date.now() - _exists.at < MIN) return false
  try {
    const { rows } = await query(`SELECT to_regclass('public.lead_repeats') IS NOT NULL AS ok`)
    _exists = { ok: Boolean(rows[0]?.ok), at: Date.now() }
  } catch { _exists = { ok: false, at: Date.now() } }
  return _exists.ok
}

async function readSetting(query, key) {
  const { rows } = await query(`SELECT value FROM settings WHERE key = $1 AND funnel = 'paid'`, [key])
  return rows[0]?.value ?? null
}
async function writeSetting(query, key, value) {
  await query(
    `INSERT INTO settings (key, funnel, value) VALUES ($1, 'paid', $2)
     ON CONFLICT (key, funnel) DO UPDATE SET value = EXCLUDED.value`, [key, value])
}
export async function getRepeatSettings(query) {
  let v = null
  try { v = JSON.parse((await readSetting(query, REPEAT_KEY)) || 'null') } catch { v = null }
  return cleanRepeatSettings(v || {})
}
// Switching away from OFF creates the table and, the first time, starts the cursor
// at the newest form — so nothing that registered before is ever looked at.
export async function saveRepeatSettings(query, mode, by) {
  const next = cleanRepeatSettings({ mode, changedAt: new Date().toISOString(), changedBy: by || null })
  if (next.mode !== 'off') {
    await ensureRepeatTables(query)
    if ((await readSetting(query, CURSOR_KEY)) == null) {
      const { rows } = await query(`SELECT COALESCE(max(id), 0)::text AS m FROM lead_arrivals`)
      await writeSetting(query, CURSOR_KEY, rows[0]?.m || '0')
    }
  }
  await writeSetting(query, REPEAT_KEY, JSON.stringify(next))
  return next
}

// ---- read-side SQL (p = leads column prefix: '' / 'l.' / 'leads.') -------------
// The phone's DECIDING repeat = its newest kept / cleared / unassigned row (merged,
// logged, waiting and dry-run rows never decide anything).
const DECIDING = (p) => `(SELECT max(r2.id) FROM lead_repeats r2 WHERE r2.phone = ${p}phone
    AND NOT r2.dry_run AND r2.action IN ('kept', 'cleared', 'unassigned'))`
// Every phone's deciding row, as a set — read ONCE per query (an uncorrelated IN
// list the planner hashes), never once per lead: a whole-table filter stays one
// small lookup per lead and the cost estimate stays low (no JIT compile).
const DECIDING_ROWS = `SELECT d.* FROM lead_repeats d WHERE NOT d.dry_run AND d.action IN ('kept', 'cleared', 'unassigned')
    AND d.id = (SELECT max(d2.id) FROM lead_repeats d2 WHERE d2.phone = d.phone AND NOT d2.dry_run
                 AND d2.action IN ('kept', 'cleared', 'unassigned'))`
// Open = shows as a red "Repeat Lead" row: kept (Contact now) or reassigned (Fresh),
// with no call saved since the repeat / the reassignment.
const OPEN = (p) => `${p}phone IN (SELECT o.phone FROM (${DECIDING_ROWS}) o
    WHERE (o.action = 'kept' OR o.assigned_to IS NOT NULL)
      AND NOT EXISTS (SELECT 1 FROM call_notes rn WHERE rn.lead_phone = o.phone
                       AND rn.created_at > COALESCE(o.assigned_at, o.arrived_at)))`
// Held = cleared (or came back with no setter) and no manager has given it out yet.
const HELD = (p) => `${p}phone IN (SELECT h.phone FROM (${DECIDING_ROWS}) h
    WHERE h.action IN ('cleared', 'unassigned') AND h.assigned_to IS NULL)`
// The held repeats as rows (phone, when the form came, the setter it left) — the
// Setter Lead Logic Agent shares these too (the user's call, 2026-11-30), never to
// the setter it left. Only valid once the table exists (repeatSql(...).ready).
// h_upload = filed by a Leads Upload "Yes, upload as re-registered" (fileUploadRepeat),
// not by a form — the agent's "Uploaded leads" box decides those.
export const HELD_ROWS_SQL = `SELECT h.phone AS h_phone, h.arrived_at AS h_at, h.prev_setter_id AS h_left,
           (h.reason LIKE 'Uploaded again%') AS h_upload
    FROM (${DECIDING_ROWS}) h WHERE h.action IN ('cleared', 'unassigned') AND h.assigned_to IS NULL`
// Moved = the lead changed setter — a repeat cleared it, or a manager / claim moved
// it (lead_assignments, from CREDIT_SINCE on). For these leads every setter count
// goes by RECORD (call_notes.caller_id — who did the work), so nobody's count
// drops when a lead leaves them (the user's rule, 2026-11-19).
// (An IN list, not EXISTS: the planner reads the moved phones ONCE into a hash,
// so a whole-table count pays one lookup per lead instead of a subquery each.)
const MOVED_BY_HAND = `SELECT ma.lead_phone FROM lead_assignments ma WHERE ma.created_at >= '${CREDIT_SINCE}'::timestamptz
    AND ma.kind IN ('manual', 'moved', 'repeat_assign', 'repeat_reclaim', 'repeat_cleared')`
const MOVED = (p) => `${p}phone IN (SELECT r.phone FROM lead_repeats r WHERE NOT r.dry_run AND r.action = 'cleared'
    UNION ${MOVED_BY_HAND})`
const MOVED_NO_TABLE = (p) => `${p}phone IN (${MOVED_BY_HAND})`
// A lead a repeat cleared FROM this setter, still waiting — never given back to
// them (the user's rule: "a different setter").
const HELD_FROM = (p, own) => `${p}phone IN (SELECT f.phone FROM (${DECIDING_ROWS}) f
    WHERE f.action = 'cleared' AND f.assigned_to IS NULL AND f.prev_setter_id ${own})`
const AT = (p) => `(SELECT max(r.arrived_at) FROM lead_repeats r WHERE r.phone = ${p}phone AND NOT r.dry_run)`
const COUNT = (p) => `(SELECT count(*)::int FROM lead_repeats r WHERE r.phone = ${p}phone AND NOT r.dry_run)`
// contact_now | fresh | held | NULL — what the red row says.
const KIND = (p) => `(SELECT CASE WHEN r.action = 'kept' THEN 'contact_now'
                                WHEN r.assigned_to IS NOT NULL THEN 'fresh' ELSE 'held' END
    FROM lead_repeats r WHERE r.id = ${DECIDING(p)})`
const PREV = (p) => `(SELECT u.name FROM lead_repeats r JOIN users u ON u.id = r.prev_setter_id
    WHERE r.phone = ${p}phone AND NOT r.dry_run AND r.action = 'cleared' ORDER BY r.id DESC LIMIT 1)`
const STATE = (p) => `(SELECT r.lead_state FROM lead_repeats r WHERE r.id = ${DECIDING(p)})`

const NEUTRAL = {
  ready: false,
  open: () => 'FALSE', held: () => 'FALSE', moved: MOVED_NO_TABLE, heldFrom: () => 'FALSE',
  at: () => 'NULL::timestamptz', count: () => '0', kind: () => 'NULL::text', prev: () => 'NULL::text', state: () => 'NULL::text',
}
const LIVE = { ready: true, open: OPEN, held: HELD, moved: MOVED, heldFrom: HELD_FROM, at: AT, count: COUNT, kind: KIND, prev: PREV, state: STATE }
const colsOf = (x) => (p = '') => `${x.open(p)} AS repeat_open, ${x.kind(p)} AS repeat_kind, ${x.count(p)} AS repeat_count,
  ${x.at(p)} AS repeat_at, ${x.prev(p)} AS repeat_prev_setter, ${x.state(p)} AS repeat_state`
NEUTRAL.cols = colsOf(NEUTRAL)
LIVE.cols = colsOf(LIVE)
export const REPEAT_SQL_OFF = NEUTRAL
export const REPEAT_SQL_ON = LIVE
export async function repeatSql(query) {
  return (await repeatReady(query)) ? LIVE : NEUTRAL
}
// The same, for code that can't wait (SQL builders): the last known answer, with a
// background re-check when it is stale. A minute late at worst, right after the
// agent is first switched on.
export function repeatSqlNow(query) {
  if (!_exists?.ok && (!_exists || Date.now() - _exists.at >= MIN)) repeatReady(query).catch(() => {})
  return _exists?.ok ? LIVE : NEUTRAL
}

// A manager (or a claim approval) gave these leads to `toId`. Any of them that a
// repeat had cleared and is still holding becomes a FRESH lead for the new setter:
// the same field reset as /caller/transfer, the reassignment noted on the repeat
// row, and a 'repeat_assign' assignment row — the newest kind, so the Assigned
// list never hides it as a hand-move. `client` is inside the caller's transaction.
// Returns the phones it turned fresh.
// The SAME setter it was cleared from counts too (the user's call, 2026-11-27):
// since 19 Nov a manager may give it back to them, and leaving that out kept the
// repeat "waiting" while the setter already had the lead.
export async function noteRepeatAssigned(client, phones, toId, byId, kind = 'repeat_assign') {
  const list = [...new Set((phones || []).map(String))]
  if (!list.length || !toId) return []
  if (!(await repeatReady((s, a) => client.query(s, a)))) return []
  const { rows } = await client.query(
    `UPDATE lead_repeats r SET assigned_to = $2, assigned_by = $3, assigned_at = now(), updated_at = now()
      WHERE r.phone = ANY($1::text[]) AND r.assigned_to IS NULL
        AND r.id = ${DECIDING('r.')} AND r.action IN ('cleared', 'unassigned')
      RETURNING r.phone`, [list, Number(toId), byId == null ? null : Number(byId)])
  const fresh = rows.map((r) => r.phone)
  if (!fresh.length) return []
  await client.query(
    `UPDATE leads SET last_note_outcome = NULL, last_note_at = NULL, completed_at = NULL, follow_up_at = NULL,
            next_batch_parked = false, pinned_at = now(), updated_at = now()
      WHERE phone = ANY($1::text[]) AND assigned_user_id = $2`, [fresh, Number(toId)])
  const values = fresh.map((_, i) => `($${i * 3 + 1}, $${i * 3 + 2}, $${i * 3 + 3})`).join(',')
  await client.query(`INSERT INTO lead_assignments (lead_phone, caller_id, kind) VALUES ${values}`,
    fresh.flatMap((p) => [p, Number(toId), kind]))
  return fresh
}

// ---- the job --------------------------------------------------------------------

async function getCursor(query) {
  const v = await readSetting(query, CURSOR_KEY)
  return v == null || v === '' ? null : String(v)
}

let _running = false
// One pass. `snapshotSql` = the locked lead read (routes/admin.js owns the shared
// SQL rules); `notify` = { contactNow(lead), coach(lead, decision), held(lead), moved(prevSetterId, lead) }
// called after each commit (never in dry run). `now` is injectable for tests.
export async function repeatLeadsTick({ pool, snapshotSql, notify = {}, now = () => Date.now(), batch = 300 } = {}) {
  if (_running) return { skipped: 'already running' }
  _running = true
  const client = await pool.connect()
  const q = (s, a) => client.query(s, a)
  let locked = false
  try {
    const settings = await getRepeatSettings(q)
    if (settings.mode === 'off') return { skipped: 'off' }
    await ensureRepeatTables(q)
    const { rows: [lk] } = await q(`SELECT pg_try_advisory_lock($1) AS ok`, [LOCK_KEY])
    if (!lk?.ok) return { skipped: 'another server is running it' }
    locked = true
    const dry = settings.mode === 'dry_run'

    let cursor = await getCursor(q)
    if (cursor == null) {
      const { rows } = await q(`SELECT COALESCE(max(id), 0)::text AS m FROM lead_arrivals`)
      cursor = rows[0]?.m || '0'
      await writeSetting(q, CURSOR_KEY, cursor)
      return { note: `Started — only registrations after form #${cursor} are looked at`, counts: {} }
    }

    const runStart = new Date()
    const tally = { forms: 0, repeats: 0, kept: 0, coach: 0, cleared: 0, unassigned: 0, logged: 0, merged: 0, waiting: 0, error: 0 }
    const items = []

    // One decision, in its own transaction, with the lead row locked.
    const decide = async (a, reuse = null) => {
      await q('BEGIN')
      try {
        const { rows: [s] } = await q(snapshotSql, [a.phone])
        if (!s) { await q('ROLLBACK'); return null }
        let d
        if (!reuse) {
          const { rows: [o] } = await q(
            `SELECT EXISTS (SELECT 1 FROM lead_repeats w WHERE w.phone = $1 AND w.action = 'waiting') AS waiting,
                    (SELECT (r.action IN ('cleared', 'unassigned') AND r.assigned_to IS NULL)
                         OR ((r.action = 'kept' OR r.assigned_to IS NOT NULL)
                             AND NOT EXISTS (SELECT 1 FROM call_notes n WHERE n.lead_phone = r.phone
                                              AND n.created_at > COALESCE(r.assigned_at, r.arrived_at)))
                       FROM lead_repeats r WHERE r.phone = $1 AND r.dry_run = $2 AND r.action IN ('kept', 'cleared', 'unassigned')
                      ORDER BY r.id DESC LIMIT 1) AS open`, [a.phone, dry])
          if (o?.waiting || o?.open) {
            d = { state: classifyRepeat(s).state, action: 'merged', reason: 'Came back again while the last repeat was still open — counted, nothing moved.' }
          }
        }
        if (!d) d = applyGrace(classifyRepeat(s), s, now())
        const { rows: [vr] } = await q(
          `SELECT COALESCE(array_agg(arrived_at ORDER BY arrived_at, id), '{}') AS ts FROM lead_arrivals WHERE phone = $1 AND id <= $2`,
          [a.phone, a.arrival_id ?? a.id])
        const visitNo = visitNumber(vr?.ts || [], s.registered_at)
        // Whose lead it was when they came back (a switched-off owner too — the
        // Unassigned list says "was with …").
        const prev = s.assigned_user_id || null
        if (reuse) {
          await q(
            `UPDATE lead_repeats SET lead_state = $2, action = $3, reason = $4, prev_setter_id = $5, dry_run = $6,
                    visit_no = $7, updated_at = now() WHERE id = $1`,
            [reuse, d.state, d.action, d.reason, prev, dry, visitNo])
        } else {
          const ins = await q(
            `INSERT INTO lead_repeats (phone, arrival_id, arrived_at, visit_no, lead_state, action, dry_run, prev_setter_id, reason)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
             ON CONFLICT (arrival_id) DO NOTHING RETURNING id`,
            [a.phone, a.id, a.arrived_at, visitNo, d.state, d.action, dry, prev, d.reason])
          if (!ins.rowCount) { await q('ROLLBACK'); return null } // already decided by an earlier run
        }
        if (!dry && d.action === 'cleared') {
          await q(`UPDATE leads SET assigned_user_id = NULL, pinned_at = NULL, updated_at = now() WHERE phone = $1`, [a.phone])
          await q(`INSERT INTO lead_assignments (lead_phone, caller_id, kind) VALUES ($1, NULL, 'repeat_cleared')`, [a.phone])
        }
        await q('COMMIT')
        tally[d.action] = (tally[d.action] || 0) + 1
        items.push({ phone: a.phone, name: s.name || '', what: ACTION_LABEL[d.action] || d.action, detail: `${dry ? 'Dry run · ' : ''}${STATE_LABEL[d.state] || d.state} · ${d.reason}` })
        if (!dry) {
          try {
            if (d.action === 'kept') await notify.contactNow?.(s)
            if (d.action === 'coach') await notify.coach?.(s, d)
            if (d.action === 'cleared') { await notify.moved?.(s.assigned_user_id, s); await notify.held?.(s) }
            if (d.action === 'unassigned') await notify.held?.(s)
          } catch { /* a notification never undoes a decision */ }
        }
        return d
      } catch (e) {
        await q('ROLLBACK').catch(() => {})
        tally.error += 1
        items.push({ phone: a.phone, name: '', what: 'Error', detail: String(e?.message || e).slice(0, 200) })
        return null
      }
    }

    // 0) open repeats whose setter has since been switched OFF → back to Unassigned
    // (first, so a new form from the same person this run sees it held and merges)
    if (!dry) {
      const { rows: stranded } = await q(STRANDED_REPEATS_SQL, [batch])
      for (const st of stranded) {
        const h = strandedToHeld(st, st.owner_name)
        const { rowCount } = await q(
          `UPDATE lead_repeats SET action = $2, lead_state = COALESCE($3, lead_state), reason = $4,
                  assigned_to = NULL, assigned_by = NULL, assigned_at = NULL, updated_at = now()
            WHERE id = $1 AND (action = 'kept' OR assigned_to IS NOT NULL)`, [st.id, h.action, h.leadState, h.reason])
        if (!rowCount) continue
        tally.unassigned += 1
        items.push({ phone: st.phone, name: st.name || '', what: ACTION_LABEL.unassigned, detail: `${st.owner_name || 'Its setter'} is switched off — moved back to Unassigned` })
        try { await notify.held?.({ phone: st.phone, name: st.name }) } catch { /* a notification never undoes a decision */ }
      }
    }

    // 1) new forms, oldest first, once they have settled
    const { rows: forms } = await q(
      `SELECT id, phone, arrived_at FROM lead_arrivals
        WHERE id > $1::bigint AND arrived_at <= now() - make_interval(mins => $2::int)
        ORDER BY id LIMIT $3`, [cursor, SETTLE_MINUTES, batch])
    const tooOld = now() - MAX_AGE_HOURS * 60 * MIN
    for (const a of forms) {
      tally.forms += 1
      // A form from before a server stop / restart backlog: passed over, so nothing
      // acts on a person a setter may have handled long since.
      if (new Date(a.arrived_at).getTime() < tooOld) { cursor = String(a.id); continue }
      const { rows: [c] } = await q(
        `SELECT (SELECT max(x.arrived_at) FROM lead_arrivals x WHERE x.phone = $1 AND x.id < $2) AS prev_at,
                (SELECT l.registered_at FROM leads l WHERE l.phone = $1) AS registered_at`, [a.phone, a.id])
      if (c && isRepeatArrival({ arrivedAt: a.arrived_at, prevArrivalAt: c.prev_at, registeredAt: c.registered_at })) {
        tally.repeats += 1
        await decide(a)
      }
      cursor = String(a.id)
    }
    if (forms.length) await writeSetting(q, CURSOR_KEY, cursor)

    // 2) the ones waiting for the setter to finish — looked at again on every LATER
    // run (not the run that just decided to wait)
    const { rows: waits } = await q(
      `SELECT id AS row_id, phone, arrival_id, arrived_at FROM lead_repeats
        WHERE action = 'waiting' AND updated_at < $2 ORDER BY id LIMIT $1`, [batch, runStart])
    for (const w of waits) {
      await decide({ phone: w.phone, id: w.arrival_id, arrival_id: w.arrival_id, arrived_at: w.arrived_at }, w.row_id)
    }

    const parts = [`${tally.forms} form(s)`, `${tally.repeats} repeat(s)`]
    for (const k of ['kept', 'coach', 'cleared', 'unassigned', 'logged', 'merged', 'waiting', 'error']) if (tally[k]) parts.push(`${tally[k]} ${ACTION_LABEL[k].toLowerCase()}`)
    return {
      note: `${dry ? 'Dry run — nothing changed · ' : ''}${parts.join(' · ')}`,
      counts: { Forms: tally.forms, Repeats: tally.repeats, Kept: tally.kept, Coach: tally.coach, Cleared: tally.cleared, Waiting: tally.waiting, Merged: tally.merged },
      items,
      dry,
    }
  } finally {
    if (locked) await q(`SELECT pg_advisory_unlock($1)`, [LOCK_KEY]).catch(() => {})
    client.release()
    _running = false
  }
}
