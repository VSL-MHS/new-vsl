// ============================================================
// Smartflo (Tata Tele) provider adapter — real Click-to-Call + webhook mapping.
// Enable: TELEPHONY_PROVIDER=smartflo (+ SMARTFLO_API_TOKEN, SMARTFLO_API_BASE).
//
// Click-to-Call rings the AGENT's phone first, then bridges the customer — the
// agent-leg-first flow the engine expects. We pass our calls.id as
// `custom_identifier` so every webhook can be correlated back to our call even if
// the dial HTTP response is lost.
//
// Event typing is by URL path (the 6 Smartflo webhooks each POST to a distinct
// suffix), with a payload-status fallback. Raw payloads are logged the first few
// times so the exact field names can be confirmed and tightened.
// ============================================================
import { config } from '../../config.js'

const sf = () => config.telephony.smartflo
const digits = (n) => String(n || '').replace(/\D/g, '')

export async function placeCall({ agentPhone, agentExt, customerPhone, callId }) {
  const { apiBase, apiToken, callerId } = sf()
  if (!apiToken) throw new Error('Smartflo not configured — set SMARTFLO_API_TOKEN')
  const base = (apiBase || 'https://api-smartflo.tatateleservices.com/v1').replace(/\/$/, '')
  const body = {
    agent_number: digits(agentPhone || agentExt),
    destination_number: digits(customerPhone),
    caller_id: callerId || undefined,
    async: 1,
    get_call_id: 1,
    custom_identifier: String(callId), // echoed back on every webhook
  }
  const r = await fetch(`${base}/click_to_call`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiToken}`, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(body),
  })
  const raw = await r.json().catch(() => ({}))
  // eslint-disable-next-line no-console
  console.log('[smartflo] click_to_call', r.status, JSON.stringify(raw).slice(0, 300))
  if (!r.ok || raw.success === false) {
    throw new Error(`Smartflo click_to_call ${r.status}: ${JSON.stringify(raw).slice(0, 200)}`)
  }
  // Correlation anchor: Tata's webhooks echo `ref_id` (NOT call_id/uuid), so store
  // ref_id as our provider_call_id to match events back to this call.
  const providerCallId = raw.ref_id || raw.reference_id || raw.call_id || raw.callId || raw.uuid || raw.id || null
  return { providerCallId, raw }
}

// Tata Smartflo webhooks are unsigned (delivered to a private URL). Optionally
// restrict by source IP via SMARTFLO_ALLOW_IPS (comma-separated); else accept.
export function verifySignature(req) {
  const allow = (process.env.SMARTFLO_ALLOW_IPS || '').split(',').map((s) => s.trim()).filter(Boolean)
  if (!allow.length) return true
  // nginx (the only proxy in front of this app) APPENDS the real peer IP to
  // X-Forwarded-For rather than replacing it, so a client can prepend any IP
  // it wants as the FIRST value — taking [0] let a forged
  // "X-Forwarded-For: <allowed-ip>" header bypass this allow-list entirely.
  // Only the LAST hop is trustworthy (the one nginx itself added), so read
  // from the end of the chain, and require an exact match rather than a
  // substring one (`.includes` would let "21.2.3.4" match an allowed "1.2.3.4").
  const xff = String(req.headers['x-forwarded-for'] || '').split(',').map((s) => s.trim()).filter(Boolean)
  const ip = xff.length ? xff[xff.length - 1] : (req.socket?.remoteAddress || '')
  return allow.some((a) => ip === a)
}

// URL suffix (set per Smartflo webhook) → normalized event. Primary signal.
const URL_EVENT = {
  // our original suffixes (kept for compat)
  'agent-answered': 'agent.answered',
  'customer-answered': 'customer.answered',
  hangup: 'call.hangup',
  pca: 'call.hangup', // Post Call Analysis carries the recording
  // Tata Smartflo's actual suffixes
  'answered-by-agent': 'agent.answered',
  'answered-by-customer': 'customer.answered', // opens the post-call form
  'post-call-analysis': 'call.hangup',
}

export function parseWebhook(req) {
  // Tata can deliver the payload as a JSON body, a form-urlencoded body, or as
  // query-string params — read all three and merge (body wins over query).
  const raw = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : String(req.body || '')
  const t = raw.trim()
  let body = {}
  if (t.startsWith('{') || t.startsWith('[')) { try { body = JSON.parse(t) } catch { body = {} } }
  else if (t.includes('=')) { try { body = Object.fromEntries(new URLSearchParams(t)) } catch { body = {} } }
  const q = req.query && typeof req.query === 'object' ? req.query : {}
  const p = { ...q, ...body }
  // eslint-disable-next-line no-console
  console.log('[smartflo] webhook', req.params?.event || '-',
    'ct=' + (req.headers['content-type'] || '-'),
    'query=' + JSON.stringify(q).slice(0, 300),
    'body=' + raw.slice(0, 1500))

  // ref_id is the click-to-call reference we stored; prefer it. (Tata sends it
  // non-empty only for API-placed calls — exactly ours. Others fall through to
  // uuid and simply don't match any of our calls → ignored.)
  const providerCallId = p.ref_id || p.reference_id || p.call_id || p.callId || p.uuid || p.id || null
  const callId = p.custom_identifier || p.customer_ref_id || p.custom || null
  const recordingUrl = p.recording_url || p.recording || p.call_recording || p.recording_url_v1 || null
  const dur = p.duration != null ? Number(p.duration) : (p.billsec != null ? Number(p.billsec) : (p.call_duration != null ? Number(p.call_duration) : null))
  const status = String(p.call_status || p.status || p.hangup_cause || p.answered_agent_no || p.state || '').toLowerCase()

  // Prefer the URL suffix; fall back to payload status.
  let type = URL_EVENT[req.params?.event] || null
  if (!type) {
    if (/agent.*answer/.test(status)) type = 'agent.answered'
    else if (/customer.*answer|click.*answer/.test(status)) type = 'customer.answered'
    else if (/hangup|complete|end|missed|noanswer|failed/.test(status)) type = 'call.hangup'
  }
  // No event we act on — still hand back the payload (webhook.js keeps finished
  // calls for the talk-time cards even when the URL suffix is one we don't map).
  if (!type) return { type: null, raw: p }

  // A hangup where the CUSTOMER never connected → surface a missed so the engine
  // shows the DNP card instead of ending on "Customer is on the call".
  // Tata's hangup carries AGENT-side stamps (answer_stamp = the agent answering),
  // so we must NOT infer a customer answer from those — a call where the agent
  // picked up but the customer didn't still has answer_stamp + billsec > 0.
  // `call_status` is authoritative: "answered" only when the customer connected,
  // "missed"/"cancel"/"failed"/"busy" otherwise. Fall back to the customer-specific
  // stamp / ring time when call_status is absent.
  if (type === 'call.hangup') {
    const custAnswered = /answered/.test(status)
      ? !/missed|noanswer|no[-\s]?answer|failed|cancel|reject|busy/.test(status)
      : !!(p.customer_answer_stamp && Number(p.customer_answer_stamp)) // no status → trust a real customer answer stamp
    if (!custAnswered) type = 'customer.missed'
  }

  return { providerCallId, callId, type, at: p.timestamp || Date.now(), recordingUrl, durationSecs: dur, raw: p }
}
