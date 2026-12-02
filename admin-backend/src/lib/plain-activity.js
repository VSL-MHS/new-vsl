// Attendance → "Work done": one audit row → a plain title + sentence a setter or
// manager can read at a glance (the user's call, 2026-11-16): the lead's NAME and
// number, what was done, where the lead went — no POST / caller / request / ISO
// dates. Works for rows written before the wording changed too, because it reads
// what was saved with the row (the form data and the lead's number), not the old
// description.

const when = (v) => {
  const d = v ? new Date(v) : null
  return d && !Number.isNaN(d.getTime())
    ? d.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })
    : ''
}
const words = (v) => String(v || '').replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim()
export const plainPhone = (row) => {
  const m = /\/caller\/(?:note|change-request|hc-send)\/([^/?]+)/.exec(row.path || '')
  return row.target || (m ? decodeURIComponent(m[1]) : '')
}

/** { title, text } in plain words; text is '' when there is nothing more to say. */
export function plainActivity(row, leadName = '') {
  const body = (row.details && typeof row.details.body === 'object' && row.details.body) || {}
  const phone = plainPhone(row)
  const name = String(leadName || body.name || '').trim()
  const who = name ? `${name} (${phone})` : phone ? `the lead ${phone}` : 'a lead'
  const path = String(row.path || '')

  if (/\/caller\/change-request\//.test(path)) {
    const why = String(body.reason || '').trim()
    return { title: 'Sent to manager for approval',
      text: `Asked the manager for permission to change the booked 1:1 of ${who}.${why ? ` Reason: “${why}”.` : ''} Waiting for the manager to approve.` }
  }
  if (/\/caller\/hc-send\//.test(path)) {
    return { title: 'Sent to health coach', text: `Sent ${who} to the health coach for the 1:1.` }
  }
  if (/\/caller\/note\//.test(path)) {
    const reason = words(body.declineReason || body.unreachableReason)
    const cancelled = body.cancelAppt === true ? ' The booked 1:1 was cancelled.' : ''
    // Rows saved since 2026-11-16 name the exact result (booked vs moved vs edited).
    if (row.action === 'Appointment Rescheduled')
      return { title: '1:1 time changed', text: `Moved the 1:1 of ${who} to ${when(body.apptDt)}. The lead stays in Booked.` }
    if (row.action === 'Booked Lead Edited')
      return { title: 'Booked lead updated', text: `Updated the booked 1:1 details of ${who} after the manager’s approval. The lead stays in Booked.` }
    switch (body.outcome || '') {
      case 'completed':
        return { title: '1:1 booked', text: `Booked a 1:1 for ${who}${body.apptDt ? ` on ${when(body.apptDt)}` : ''}. The lead moved to Booked.` }
      case 'not_picked':
        return { title: 'Did not pick up', text: `Called ${who} — did not pick up${reason ? ` (${reason})` : ''}.${cancelled} The lead moved to Not Picked.` }
      case 'follow_up':
        return { title: 'Call back set', text: `Spoke to ${who} and set a call back${body.followUpAt ? ` for ${when(body.followUpAt)}` : ''}.${reason ? ` Reason: ${reason}.` : ''}${cancelled} The lead moved to Call Back.` }
      case 'not_interested':
        return { title: 'Not booked', text: `${who.charAt(0).toUpperCase()}${who.slice(1)} did not book a 1:1${reason ? ` — reason: ${reason}` : ''}.${cancelled} The lead moved to Not Booked.` }
      default:
        break
    }
    // Old row whose form data was too large to keep: fall back on its action.
    const t = { 'Appointment Fixed': '1:1 booked', 'Appointment Booked': '1:1 booked', 'Marked Not Picked': 'Did not pick up', 'Marked DNP': 'Did not pick up',
      'Call Back Set': 'Call back set', 'Marked Not Interested': 'Not booked', 'Marked Not Booked': 'Not booked' }[row.action]
    if (t) return { title: t, text: `For ${who}.` }
  }
  // Anything else (a coach's 1:1 result, a lead assigned…): its own title and
  // description, minus any raw "POST /path" text.
  const text = /^(POST|PUT|PATCH|DELETE) \//.test(String(row.description || '')) ? '' : String(row.description || '')
  return { title: String(row.action || '').replace(/^(Saved|Updated|Deleted) · /, ''), text }
}
