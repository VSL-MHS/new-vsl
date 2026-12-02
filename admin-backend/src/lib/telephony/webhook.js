// Provider webhook receiver (per-leg call events). Mounted with a RAW body parser
// in index.js BEFORE express.json (so signature verification sees exact bytes),
// and OUTSIDE the staff router (it's carrier→server, authed by signature).
import { query } from '../../db.js'
import { verifySignature, parseWebhook, applyCallEvent, providerName } from './index.js'
import { saveTataCall } from './tata-calls.js'

// A Tata payload that describes a FINISHED call (hang-up stamp or cause), for
// webhooks that arrive on a URL we don't map to an event.
const looksEnded = (raw) => !!raw && (
  (raw.end_stamp && String(raw.end_stamp).trim() !== '0') || (raw.hangup_cause && String(raw.hangup_cause).trim() !== ''))

export async function telephonyWebhook(req, res) {
  if (!verifySignature(req)) return res.status(401).json({ error: 'bad signature' })
  const ev = parseWebhook(req)

  // Every Tata call that ends — dialled from the app or not, outgoing or
  // incoming — is kept for the Sales Board's Call talk time cards
  // (lib/telephony/tata-calls.js). Before the duplicate check: saving is
  // idempotent (one row per Tata call), and a failure here never blocks the
  // live call screen below — the 'tata-calls' job catches anything missed.
  if (providerName === 'smartflo' && ev?.raw
    && (ev.type === 'call.hangup' || ev.type === 'customer.missed' || (!ev.type && looksEnded(ev.raw)))) {
    // eslint-disable-next-line no-console
    await saveTataCall(ev.raw, { source: 'hook', fallbackAt: new Date() }).catch((e) => console.error('[tata-calls] save failed:', e.message))
  }
  if (!ev || !ev.type) return res.status(200).json({ ok: true, ignored: true })

  // Idempotency: one row per (call, event-type) — a single call emits several legs.
  const eventId = `${ev.providerCallId || ev.callId || 'unknown'}:${ev.type}`
  try {
    await query(
      `INSERT INTO webhook_events (source, event_id, event_type) VALUES ($1, $2, $3)`,
      [providerName, eventId, ev.type],
    )
  } catch (e) {
    if (e.code === '23505') return res.status(200).json({ ok: true, duplicate: true })
    throw e
  }

  try {
    await applyCallEvent({ callId: ev.callId, provider: providerName, providerCallId: ev.providerCallId }, ev)
  } catch (e) {
    // Let the carrier retry: drop the idempotency row + 500 (mirror payment.js).
    await query(`DELETE FROM webhook_events WHERE source = $1 AND event_id = $2`, [providerName, eventId]).catch(() => {})
    // eslint-disable-next-line no-console
    console.error('[telephony] webhook processing failed:', e.message)
    return res.status(500).json({ error: 'processing failed' })
  }
  res.status(200).json({ ok: true })
}
