// Leads Logic sharing — ONE rotation for every lead (the user's rule, 2026-11-12).
//
// The callers take turns in a fixed order (staff id), and each turn gets exactly
// one lead, whatever its payment state. When it is a caller's turn but the lead
// is a state they did not tick, the lead goes to the next caller who did tick
// it, and the skipped caller goes on a WAITING list. The next lead in a state a
// waiting caller ticked goes to them first — longest-waiting first — before the
// normal turn order is consulted. A caller is owed ONE turn at most: being
// skipped again while already waiting does not add a second.
//
// Example (Pavithra = all three, Keerthika = paid only, Renu = all three):
// OC → Pavithra · PS → Keerthika · OC → Renu · PF → Pavithra ·
// OC → Renu (Keerthika's turn, OC not ticked: she waits) ·
// PS → Keerthika (owed turn) · …  — 10 leads come out 4 / 3 / 3.
//
// Pure: no database. roundRobinAssign (routes/admin.js) reads the leads and
// the saved rotation, calls this, and writes back what it returns.

// Restore a saved rotation against the callers in the pool right now. Callers
// who have left the pool drop off the waiting list; a saved "next" caller who
// has left hands the turn to the next caller after them in id order.
function startPosition(callerIds, next) {
  if (next == null) return 0
  const exact = callerIds.indexOf(Number(next))
  if (exact >= 0) return exact
  const after = callerIds.findIndex((id) => id > Number(next))
  return after >= 0 ? after : 0
}

/**
 * @param {object}   args
 * @param {Array<{phone: string, state: string, avoid?: number[]}>} args.leads  oldest first (avoid = callers it must not go to)
 * @param {number[]} args.callerIds  the pool, in turn order (ascending id)
 * @param {(id: number) => string[]} args.statesFor  the states a caller ticked
 * @param {(id: number) => string[]} [args.funnelsFor]  the funnels a caller takes; [] = every funnel (2026-12-02)
 * @param {{next?: number|null, waiting?: number[]}|null} args.rotation  saved state
 * @param {boolean}  [args.restart]  start from the first caller, nobody waiting
 * @returns {{picks: Array<{phone: string, callerId: number, why: 'turn'|'owed'|'next', passed: number[]}>, rotation: {next: number|null, waiting: number[]}}}
 *
 * Each pick also says WHY that caller got it (the Setter Lead Logic Agent's list
 * shows it): 'turn' = it was their turn · 'owed' = an owed turn, paid back ·
 * 'next' = the turn passed over `passed` (callers who don't take this state).
 */
export function shareInRotation({ leads, callerIds, statesFor, funnelsFor = () => [], rotation = null, restart = false }) {
  const ids = (callerIds || []).map(Number).filter(Boolean)
  if (!ids.length) return { picks: [], rotation: { next: null, waiting: [] } }
  const saved = restart ? null : rotation
  let pos = startPosition(ids, saved?.next)
  const waiting = (saved?.waiting || []).map(Number).filter((id, i, a) => ids.includes(id) && a.indexOf(id) === i)
  // A caller takes a lead when they ticked its state — and it is not a
  // re-registered lead that left them (`lead.avoid`, the user's rule: a different
  // setter). Passed over for that, they are owed a turn like any skipped caller.
  // Funnels (the user's call, 2026-12-02): a caller with funnels picked takes only leads from those funnels;
  // none picked = every funnel. Passed over for it, they are owed a turn — same as for a payment state.
  const inFunnel = (id, lead) => { const f = funnelsFor(id) || []; return !f.length || f.includes(lead.funnel) }
  const takes = (id, lead) => statesFor(id).includes(lead.state) && inFunnel(id, lead) && !(lead.avoid || []).map(Number).includes(id)

  const picks = []
  for (const lead of leads || []) {
    // Nobody can take it (nobody ticked this state, or the only one who did is
    // the setter it left): it stays unassigned for a manager, and nobody is owed
    // a turn for a lead nobody could take.
    if (!ids.some((id) => takes(id, lead))) continue
    // An owed turn comes first.
    const w = waiting.findIndex((id) => takes(id, lead))
    if (w >= 0) {
      picks.push({ phone: lead.phone, callerId: waiting[w], why: 'owed', passed: [] })
      waiting.splice(w, 1)
      continue
    }
    // Otherwise the normal turn order, skipping (and parking) anyone who did
    // not tick this state.
    const passed = []
    for (let k = 0; k < ids.length; k++) {
      const at = (pos + k) % ids.length
      const id = ids[at]
      if (takes(id, lead)) {
        picks.push({ phone: lead.phone, callerId: id, why: passed.length ? 'next' : 'turn', passed })
        pos = (at + 1) % ids.length
        break
      }
      passed.push(id)
      if (!waiting.includes(id)) waiting.push(id)
    }
  }
  return { picks, rotation: { next: ids[pos], waiting } }
}
