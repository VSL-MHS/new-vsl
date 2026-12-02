// ============================================================
// Mock telephony provider — simulates Smartflo by scheduling normalized events,
// so the entire auto-call engine (state machine, form window, auto-pause, save,
// re-bucketing) is testable with NO real carrier. Enable: TELEPHONY_PROVIDER=mock.
//
// Test hooks by the customer number's last digit:
//   …0 → customer never answers (customer.missed)
//   …9 → agent never answers    (agent.missed)  → exercises the retry cap / auto-pause
//   else → happy path (agent answers → customer answers → hangup w/ recording)
// ============================================================
import { applyCallEvent, EVENTS } from './events.js'

let seq = 0

export function verifySignature() { return true } // no inbound webhook in mock
export function parseWebhook() { return null }

export async function placeCall({ callId, customerPhone }) {
  const providerCallId = `mock_${Date.now()}_${++seq}`
  const tail = String(customerPhone || '').slice(-1)
  const miss = tail === '0' ? 'customer' : tail === '9' ? 'agent' : null

  const fire = (delay, type, extra) => setTimeout(() => {
    applyCallEvent({ callId, provider: 'mock', providerCallId }, { type, ...extra }).catch(() => {})
  }, delay)

  fire(500, EVENTS.AGENT_RINGING)
  if (miss === 'agent') {
    fire(3000, EVENTS.AGENT_MISSED)
    return { providerCallId, raw: { simulated: 'agent_missed' } }
  }
  fire(1800, EVENTS.AGENT_ANSWERED)
  fire(2300, EVENTS.CUSTOMER_RINGING)
  if (miss === 'customer') {
    fire(6000, EVENTS.CUSTOMER_MISSED)
    return { providerCallId, raw: { simulated: 'customer_missed' } }
  }
  fire(4500, EVENTS.CUSTOMER_ANSWERED)
  fire(9000, EVENTS.HANGUP, { durationSecs: 12, recordingUrl: `https://example.com/rec/${providerCallId}.mp3` })
  return { providerCallId, raw: { simulated: 'happy' } }
}
