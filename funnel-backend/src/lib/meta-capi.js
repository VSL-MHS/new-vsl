// ============================================================
// Meta Conversions API (CAPI) sender — server-side event copies
// ------------------------------------------------------------
// Sends events to the ₹199 dataset (Pixel MHS_Jul_199_Pixel) so conversions are
// captured even when the browser Pixel is blocked. Each event carries the SAME
// `event_id` its browser-Pixel twin used, so Meta deduplicates the two.
//
// Uses native fetch + crypto (no new deps), mirroring razorpay.js / admin.js.
// No-ops with a log if META_CAPI_TOKEN / META_PIXEL_ID isn't configured.
// ============================================================
import crypto from 'node:crypto'
import { config } from '../config.js'

const GRAPH = 'https://graph.facebook.com/v19.0'

// SHA-256 hash of a normalized value (Meta requires lowercase/trimmed, hashed).
function hash(v) {
  if (!v) return undefined
  return crypto.createHash('sha256').update(String(v).trim().toLowerCase()).digest('hex')
}

// Phone → digits only, with country code, then hashed (this funnel = India).
export function hashPhone(phone) {
  const d = String(phone || '').replace(/\D/g, '')
  if (!d) return undefined
  const withCc = d.length === 10 ? `91${d}` : d
  return crypto.createHash('sha256').update(withCc).digest('hex')
}

export function metaConfigured() {
  return Boolean(config.meta?.pixelId && config.meta?.capiToken)
}

// Send one CAPI event. `user_data` values here are the RAW phone/email — we hash
// them; pass fbc/fbp/ip/ua through as-is. Returns { ok, error }.
export async function sendCapiEvent({
  event_name,
  event_id,
  event_time = Math.floor(Date.now() / 1000),
  action_source = 'website',
  event_source_url = null,
  phone = null,
  email = null,
  fbc = null,
  fbp = null,
  client_ip = null,
  client_user_agent = null,
  value = null,
  currency = 'INR',
  extra_custom = {},
}) {
  if (!metaConfigured()) {
    // eslint-disable-next-line no-console
    console.log(`[capi] skipped ${event_name} (META not configured)`)
    return { ok: false, error: 'not_configured' }
  }

  const user_data = {}
  const ph = hashPhone(phone); if (ph) user_data.ph = [ph]
  const em = hash(email); if (em) user_data.em = [em]
  if (fbc) user_data.fbc = fbc
  if (fbp) user_data.fbp = fbp
  if (client_ip) user_data.client_ip_address = client_ip
  if (client_user_agent) user_data.client_user_agent = client_user_agent

  const custom_data = { ...extra_custom }
  if (value != null) { custom_data.value = value; custom_data.currency = currency }

  const data = [{
    event_name,
    event_time,
    action_source,
    ...(event_source_url ? { event_source_url } : {}),
    ...(event_id ? { event_id } : {}),
    user_data,
    ...(Object.keys(custom_data).length ? { custom_data } : {}),
  }]

  const body = { data }
  if (config.meta.testEventCode) body.test_event_code = config.meta.testEventCode

  try {
    const url = `${GRAPH}/${config.meta.pixelId}/events?access_token=${encodeURIComponent(config.meta.capiToken)}`
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    const j = await res.json().catch(() => ({}))
    if (!res.ok || j.error) {
      // eslint-disable-next-line no-console
      console.error(`[capi] ${event_name} failed:`, j.error?.message || res.status)
      return { ok: false, error: j.error?.message || `http_${res.status}` }
    }
    // eslint-disable-next-line no-console
    console.log(`[capi] sent ${event_name} id=${event_id || '-'} received=${j.events_received ?? '?'}`)
    return { ok: true }
  } catch (e) {
    // eslint-disable-next-line no-console
    console.error(`[capi] ${event_name} error:`, e.message)
    return { ok: false, error: e.message }
  }
}
