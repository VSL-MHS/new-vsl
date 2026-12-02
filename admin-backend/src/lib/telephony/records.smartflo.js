// ============================================================
// Smartflo (Tata Tele) Call Detail Records fetch — used to BACKFILL recording
// URLs for calls that were already placed (e.g. when the live PCA webhook wasn't
// configured yet). The realtime path is still webhook-driven (events.js); this is
// a catch-up pull over a date range.
//
// Needs SMARTFLO_API_TOKEN (+ SMARTFLO_API_BASE). The CDR path can vary by tenant,
// so it's overridable via SMARTFLO_RECORDS_PATH without a code change. The raw
// shape of the first record is logged so field names can be confirmed/tightened.
// ============================================================
import { config } from '../../config.js'

const sf = () => config.telephony.smartflo
export const last10 = (n) => String(n || '').replace(/\D/g, '').slice(-10)

// Tata wants "YYYY-MM-DD HH:MM:SS" in the tenant's local (IST) clock.
function fmtIst(d) {
  // Shift the UTC instant into IST (+5:30), then read the calendar fields.
  const ist = new Date(d.getTime() + 5.5 * 3600 * 1000)
  const p = (n) => String(n).padStart(2, '0')
  return `${ist.getUTCFullYear()}-${p(ist.getUTCMonth() + 1)}-${p(ist.getUTCDate())} `
    + `${p(ist.getUTCHours())}:${p(ist.getUTCMinutes())}:${p(ist.getUTCSeconds())}`
}

// Pull an array of records out of whatever envelope Tata returns.
function extractList(data) {
  if (Array.isArray(data)) return data
  for (const k of ['results', 'data', 'records', 'call_records', 'response']) {
    const v = data?.[k]
    if (Array.isArray(v)) return v
    if (v && Array.isArray(v.data)) return v.data
  }
  return []
}

// Normalize one CDR row to the few fields we care about.
export function normalizeRecord(r) {
  const recordingUrl = r.recording_url || r.recording || r.call_recording
    || r.recording_url_v1 || r.file || r.recording_file || null
  // The customer/destination leg — several possible field names.
  const customer = r.client_number || r.customer_number || r.destination
    || r.destination_number || r.called_number || r.did_number || r.caller || ''
  const when = r.date_time || r.start_stamp || r.answer_stamp || r.call_date
    || r.date || r.time || r.initiated_at || null
  const ids = [r.ref_id, r.reference_id, r.custom_identifier, r.call_id, r.callId, r.uuid, r.id]
    .map((v) => (v == null ? '' : String(v))).filter(Boolean)
  return { recordingUrl, customer: last10(customer), when, ids, raw: r }
}

// Fetch CDRs between two Date instants. Paginates defensively up to `maxPages`.
export async function fetchSmartfloRecords({ from, to, maxPages = 20, pageSize = 500 }) {
  const { apiBase, apiToken } = sf()
  if (!apiToken) throw new Error('Smartflo not configured — set SMARTFLO_API_TOKEN')
  const base = (apiBase || 'https://api-smartflo.tatateleservices.com/v1').replace(/\/$/, '')
  const path = (process.env.SMARTFLO_RECORDS_PATH || '/call/records').replace(/^(?!\/)/, '/')

  const out = []
  let logged = false
  for (let page = 1; page <= maxPages; page++) {
    const qs = new URLSearchParams({
      from_date: fmtIst(from), to_date: fmtIst(to),
      page: String(page), limit: String(pageSize),
    })
    const url = `${base}${path}?${qs.toString()}`
    const r = await fetch(url, {
      headers: { Authorization: `Bearer ${apiToken}`, Accept: 'application/json' },
    })
    const raw = await r.json().catch(() => ({}))
    if (!r.ok || raw?.success === false) {
      throw new Error(`Smartflo records ${r.status}: ${JSON.stringify(raw).slice(0, 200)}`)
    }
    const list = extractList(raw)
    if (!logged && list[0]) {
      // eslint-disable-next-line no-console
      console.log('[smartflo] records sample', JSON.stringify(list[0]).slice(0, 600))
      logged = true
    }
    out.push(...list)
    if (list.length < pageSize) break // last page
  }
  return out.map(normalizeRecord)
}
