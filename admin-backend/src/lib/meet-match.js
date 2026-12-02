// Which appointment does a Meet recording belong to?
//
// Recordings from a link the APP made never come here: that room's id is saved on
// the appointment, so the answer is certain. This decides only for meetings a coach
// started by themself in Google Meet (meet.new, Calendar, the Meet app…), where all
// we know is WHO hosted it, WHEN it ran and the names people typed when joining.
//
// Getting it wrong is worse than not deciding: a health consultation filed under the
// wrong patient. So when unsure, return null — the recording then waits on
// Sales → Appointment → Unmatched recordings for an admin to pick the lead.

// "Ravi Kumar " → "ravi kumar"; drops titles, dots and digits Meet sometimes adds.
export function normName(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/\b(mr|mrs|ms|dr|sir|madam)\b\.?/g, ' ')
    .replace(/[^a-z஀-௿\s]/g, ' ')   // keep Latin + Tamil letters
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * @param {{ startAt: Date, endAt: Date|null, names: string[] }} meeting
 *   the meeting's start / end and every participant name EXCEPT the coach's own
 * @param {{ phone: string, name: string, apptAt: Date|null }[]} candidates
 *   this coach's 1:1s whose appointment time is within 12 hours of the meeting
 * @returns {string|null} the lead's phone, or null when not sure
 */
export function matchRecording(meeting, candidates) {
  const start = meeting?.startAt instanceof Date ? meeting.startAt.getTime() : NaN
  if (!Number.isFinite(start)) return null
  // 1) Only 1:1s booked within ±180 min of when the meeting started (the user's
  //    call, 2026-11-23: first ±60, widened to ±180) — coaches start early or run late.
  const near = (candidates || []).filter((c) => c?.phone && c.apptAt instanceof Date
    && Math.abs(c.apptAt.getTime() - start) <= MATCH_WINDOW_MS)
  if (!near.length) return null

  // 2) Names people typed when joining → words of 3+ letters, minus Meet's fillers.
  const said = new Set((meeting.names || []).flatMap(nameWords))
  const hits = near.filter((c) => nameWords(c.name).some((w) => said.has(w)))
  if (hits.length === 1) return hits[0].phone          // one 1:1 in the window, and its name is in the call
  if (hits.length > 1) return null                      // e.g. two "Ravi"s in the window — let an admin pick

  // 3) No name matched. Accept only when there is exactly ONE 1:1 in the window AND
  //    nobody in the call gave a real name (a guest / "R K" / phone dial-in) —
  //    a named stranger means it may be a team meeting, so it waits for an admin.
  return near.length === 1 && said.size === 0 ? near[0].phone : null
}

export const MATCH_WINDOW_MS = 180 * 60 * 1000

/**
 * Who was in the call WHILE this one recording ran.
 *
 * A coach who stays in the same Meet room sees patients back to back, and Google
 * keeps it all as ONE meeting with one recording per stop/start (2026-11-25: Gokila
 * saw Devadoss Samuel 11:16–12:16, then joe badhri 12:16–13:18 — the call-wide
 * name list put BOTH recordings on Devadoss). So each recording is matched only on
 * the people actually there during it.
 *
 * A person counts when they were in for at least a minute of the recording (or half
 * of it, for a recording under two minutes): the next patient joining a few seconds
 * before the last recording stops is not "in" it.
 *
 * @param {{ name: string, sessions: { start: Date, end: Date|null }[] }[]} people
 *   end null = still in the call
 * @param {Date} from  @param {Date|null} to  the recording's start / end (null = still running)
 * @returns {string[]} names, in the order given
 */
function presentDuring(people, from, to) {
  const a = from instanceof Date ? from.getTime() : NaN
  if (!Number.isFinite(a)) return []
  const b = to instanceof Date ? to.getTime() : Infinity
  const need = Math.min(60 * 1000, Number.isFinite(b) ? (b - a) / 2 : 60 * 1000)
  return (people || []).filter((p) => (p?.sessions || []).some((s) => {
    const s0 = s?.start instanceof Date ? s.start.getTime() : -Infinity
    const s1 = s?.end instanceof Date ? s.end.getTime() : Infinity
    return Math.min(b, s1) - Math.max(a, s0) >= need
  }))
}
export function namesDuring(people, from, to) {
  return presentDuring(people, from, to).filter((p) => p.name).map((p) => p.name)
}
// How many people (named or not) were in the call for ≥ 1 min of this recording.
// 0 or 1 = nobody to consult — the coach waiting alone, or the patient waiting
// alone (the user's call, 2026-11-27: those videos are skipped).
export function peopleDuring(people, from, to) {
  return presentDuring(people, from, to).length
}
const FILLER = new Set(['guest', 'user', 'unknown', 'phone', 'iphone', 'android', 'meet', 'google'])
// "Ravi Kumar" → ['ravi', 'kumar']; "R K" → []; "Guest 2" → [].
function nameWords(s) {
  return normName(s).split(' ').filter((w) => w.length >= 3 && !FILLER.has(w))
}
