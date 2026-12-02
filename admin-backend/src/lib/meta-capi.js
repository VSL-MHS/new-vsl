// ============================================================
// Meta Conversions API (CAPI) sender — admin/CRM server events
// ------------------------------------------------------------
// Sends the team-triggered events (tb_show_up, tb_purchase ₹29,000) to the ₹199
// dataset (Pixel MHS_Jul_199_Pixel). These have no browser twin, so they carry a
// deterministic event_id and rely on hashed phone (+ stored fbc/fbp) for match.
//
// Config from env: META_PIXEL_ID, META_CAPI_TOKEN (falls back to the ads
// system-user token if it has events permission), META_TEST_EVENT_CODE.
// No-ops with a log when not configured.
// ============================================================
import crypto from 'node:crypto'

const GRAPH = 'https://graph.facebook.com/v19.0'
const PIXEL_ID = process.env.META_PIXEL_ID || ''
const CAPI_TOKEN =
  process.env.META_CAPI_TOKEN || process.env.META_SYSTEM_ACCESS_TOKEN || process.env.META_ACCESS_TOKEN || ''
const TEST_EVENT_CODE = process.env.META_TEST_EVENT_CODE || ''

export function hashPhone(phone) {
  const d = String(phone || '').replace(/\D/g, '')
  if (!d) return undefined
  const withCc = d.length === 10 ? `91${d}` : d
  return crypto.createHash('sha256').update(withCc).digest('hex')
}

export function metaCapiConfigured() {
  return Boolean(PIXEL_ID && CAPI_TOKEN)
}

export async function sendCapiEvent({
  event_name,
  event_id,
  event_time = Math.floor(Date.now() / 1000),
  action_source = 'system_generated',
  phone = null,
  fbc = null,
  fbp = null,
  value = null,
  currency = 'INR',
}) {
  if (!metaCapiConfigured()) {
    // eslint-disable-next-line no-console
    console.log(`[capi] skipped ${event_name} (META not configured)`)
    return { ok: false, error: 'not_configured' }
  }
  const user_data = {}
  const ph = hashPhone(phone); if (ph) user_data.ph = [ph]
  if (fbc) user_data.fbc = fbc
  if (fbp) user_data.fbp = fbp

  const custom_data = {}
  if (value != null) { custom_data.value = value; custom_data.currency = currency }

  const data = [{
    event_name,
    event_time,
    action_source,
    ...(event_id ? { event_id } : {}),
    user_data,
    ...(Object.keys(custom_data).length ? { custom_data } : {}),
  }]
  const body = { data }
  if (TEST_EVENT_CODE) body.test_event_code = TEST_EVENT_CODE

  try {
    const url = `${GRAPH}/${PIXEL_ID}/events?access_token=${encodeURIComponent(CAPI_TOKEN)}`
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
