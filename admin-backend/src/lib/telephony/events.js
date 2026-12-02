// ============================================================
// Normalized telephony event contract + the shared handler that BOTH the mock
// provider and the real Smartflo webhook feed into. It updates the `calls` row
// (forward-only per-leg) and pushes the event to the caller's SSE channel.
// Provider-specific payloads never reach here — only these normalized types.
// ============================================================
import { query } from '../../db.js'
import { config } from '../../config.js'
import { publish } from '../realtime.js'
import { archiveRecordingSoon } from '../s3-media.js'

export const EVENTS = {
  AGENT_RINGING: 'agent.ringing',
  AGENT_ANSWERED: 'agent.answered',
  AGENT_MISSED: 'agent.missed',
  CUSTOMER_RINGING: 'customer.ringing',
  CUSTOMER_ANSWERED: 'customer.answered',
  CUSTOMER_MISSED: 'customer.missed',
  HANGUP: 'call.hangup',
}

// event → the calls.status it drives + the timestamp column it stamps.
const MAP = {
  'agent.ringing':     { status: 'agent_ringing',     col: 'agent_ringing_at' },
  'agent.answered':    { status: 'agent_answered',    col: 'agent_answered_at' },
  'agent.missed':      { status: 'agent_missed',      col: 'hangup_at' },
  'customer.ringing':  { status: 'customer_ringing',  col: 'customer_ringing_at' },
  'customer.answered': { status: 'customer_answered', col: 'customer_answered_at' },
  'customer.missed':   { status: 'customer_missed',   col: 'hangup_at' },
  'call.hangup':       { status: 'hangup',            col: 'hangup_at' },
}
// Forward-only guard: never let a late leg downgrade the status.
const RANK = {
  initiated: 0, dialing: 1, agent_ringing: 2, agent_answered: 3,
  customer_ringing: 4, customer_answered: 5,
  hangup: 6, customer_missed: 6, agent_missed: 6, completed: 7, failed: 7,
}

// The customer's number as Tata reports it, across the field names it uses.
function webhookCustomerPhone(raw) {
  const p = raw || {}
  return String(
    p.call_to_number || p.customer_no_with_prefix || p.destination_number
    || p.did_number || p.customer_number || p.destination || '',
  ).replace(/\D/g, '').slice(-10)
}

// Find the calls row by our own id, else by (provider, providerCallId); backfill
// provider_call_id when we matched on our reference (handles webhook-before-dial).
// Final fallback: Tata frequently sends an EMPTY ref_id and never echoes our
// custom_identifier, so neither key matches — then match on the customer's phone
// to the most recent call placed for that number (so the live banner still tracks
// the real leg state). `ev` carries the raw payload for that phone lookup.
async function correlate({ callId, provider, providerCallId }, ev) {
  const numId = Number(callId)
  if (callId != null && callId !== '' && Number.isInteger(numId)) {
    const { rows } = await query(`SELECT * FROM calls WHERE id = $1`, [numId])
    const row = rows[0]
    if (row && providerCallId && !row.provider_call_id) {
      await query(
        `UPDATE calls SET provider_call_id = $2, provider = COALESCE(provider, $3), updated_at = now() WHERE id = $1`,
        [row.id, providerCallId, provider || null],
      )
      row.provider_call_id = providerCallId
    }
    return row || null
  }
  if (providerCallId) {
    const { rows } = await query(
      `SELECT * FROM calls WHERE provider = $1 AND provider_call_id = $2`, [provider, providerCallId])
    if (rows[0]) return rows[0]
  }
  // Phone fallback — keyed on the last 10 digits, tolerant of a letter-suffixed
  // test-lead PK (regexp_replace strips it). Most recent call within 30 min wins.
  const cust = webhookCustomerPhone(ev && ev.raw)
  if (cust.length === 10) {
    const { rows } = await query(
      `SELECT * FROM calls
        WHERE provider = $1
          AND right(regexp_replace(lead_phone, '[^0-9]', '', 'g'), 10) = $2
          AND created_at > now() - interval '30 minutes'
        ORDER BY created_at DESC
        LIMIT 1`,
      [provider, cust],
    )
    if (rows[0]) return rows[0]
  }
  return null
}

// Apply one normalized event to its calls row (forward-only) + fan out to the
// caller's SSE channel. Idempotent: repeated same-leg events just re-COALESCE.
export async function applyCallEvent(correlation, ev) {
  const row = await correlate(correlation, ev)
  if (!row) return { ok: false, reason: 'no-call' }
  const m = MAP[ev.type]
  if (!m) return { ok: false, reason: 'unknown-event' }

  const advance = (RANK[m.status] ?? -1) > (RANK[row.status] ?? -1)
  const sets = [`${m.col} = COALESCE(${m.col}, now())`, 'last_event_type = $2', 'updated_at = now()']
  const params = [row.id, ev.type]
  if (advance) { params.push(m.status); sets.push(`status = $${params.length}`) }
  if (ev.type === 'customer.answered') {
    const deadline = Date.now() + (config.telephony.formWindowMs || 40000)
    params.push(deadline); sets.push(`form_deadline_ms = COALESCE(form_deadline_ms, $${params.length})`)
  }
  if (ev.type === 'call.hangup') {
    // Guard against a non-numeric duration (NaN would break the integer column).
    const dur = Number(ev.durationSecs)
    if (ev.durationSecs != null && Number.isFinite(dur)) { params.push(dur); sets.push(`duration_secs = $${params.length}`) }
    if (ev.recordingUrl) {
      params.push(String(ev.recordingUrl)); sets.push(`recording_url = $${params.length}`)
      // A new recording link → copy it to S3 again (only when it actually changed).
      sets.push(`recording_s3_key = CASE WHEN recording_url IS DISTINCT FROM $${params.length} THEN NULL ELSE recording_s3_key END`,
        `recording_s3_tries = CASE WHEN recording_url IS DISTINCT FROM $${params.length} THEN 0 ELSE recording_s3_tries END`)
    }
  }
  const { rows: upd } = await query(
    `UPDATE calls SET ${sets.join(', ')} WHERE id = $1 RETURNING *`, params)
  const call = upd[0] || row
  if (ev.type === 'call.hangup' && ev.recordingUrl) archiveRecordingSoon()

  publish(row.caller_id, ev.type, {
    callId: row.id,
    leadPhone: row.lead_phone,
    status: call.status,
    formDeadlineMs: call.form_deadline_ms != null ? Number(call.form_deadline_ms) : null,
    recordingUrl: call.recording_url || null,
    at: Date.now(),
  })
  return { ok: true, call }
}
