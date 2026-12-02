// Marketing → Meta Retargeting → Meta custom audiences (the user's call, 2026-12-01).
//
// The page's two lists (Cancelled / Not converted, unchanged 15+ days — metaRetargetLists in admin.js)
// are mirrored into two customer-list audiences in the MHS VSL 01 ad account:
//   cancelled → "Booking Cancelled Lead (Consultation_Recovery)"
//   notconv   → "Not Converted Leads (Sales_Recovery)"
// Each run REPLACES an audience's whole list with today's list (Graph API /usersreplace), so a lead that
// joins the page is added and a lead whose status changed is removed — and a missed or failed run is
// healed by the next one. A list identical to the last one sent is skipped (fingerprint in settings).
//
// Phones go as SHA-256 of 91 + the 10-digit number (meta-capi.js hashPhone) — never readable numbers.
// Token: the first of META_AUDIENCE_ACCESS_TOKEN / META_SYSTEM_ACCESS_TOKEN / META_ACCESS_TOKEN that the
// audience accepts, so giving the system user access to the ad account switches to it by itself.
// Runs hourly on the production server (index.js 'meta-audiences', off where SHEET_JOBS_OFF=true).
import crypto from 'node:crypto'
import { hashPhone } from './meta-capi.js'
import { getSettings, setSetting } from './settings.js'

const GRAPH = 'https://graph.facebook.com/v21.0'
const STATE_KEY = 'meta_audience_sync'

export const META_AUDIENCES = {
  cancelled: { id: process.env.META_AUDIENCE_CANCELLED || '120252331957150425', label: 'Booking Cancelled Lead (Consultation_Recovery)' },
  notconv: { id: process.env.META_AUDIENCE_NOTCONV || '120252331921970425', label: 'Not Converted Leads (Sales_Recovery)' },
}
const TOKENS = ['META_AUDIENCE_ACCESS_TOKEN', 'META_SYSTEM_ACCESS_TOKEN', 'META_ACCESS_TOKEN']
export const metaAudienceSyncConfigured = () => TOKENS.some((k) => process.env[k])

async function graph(method, path, token, body) {
  const res = await fetch(`${GRAPH}/${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: body ? JSON.stringify(body) : undefined,
  })
  const j = await res.json().catch(() => ({}))
  if (!res.ok || j.error) {
    const e = new Error(j.error?.error_user_msg || j.error?.message || `Graph ${res.status}`)
    e.code = j.error?.code
    throw e
  }
  return j
}

// The first token the audience lets us edit (permission errors move on to the next one).
async function pickToken(audienceId) {
  let last = null
  for (const name of TOKENS) {
    const tok = process.env[name]
    if (!tok) continue
    try {
      const a = await graph('GET', `${audienceId}?fields=permission_for_actions`, tok)
      if (a.permission_for_actions?.can_edit) return { name, tok }
      last = new Error(`${name} cannot edit audience ${audienceId}`)
    } catch (e) { last = e }
  }
  throw last || new Error('No Meta access token is set on this server')
}

// Today's phones → unique hashes (sorted, so the fingerprint only changes when the people do).
export function audienceHashes(phones) {
  return [...new Set((phones || []).map(hashPhone).filter(Boolean))].sort()
}
const fingerprint = (hashes) => crypto.createHash('sha1').update(hashes.join('\n')).digest('hex')

// Replace the audience's whole list (Meta takes batches of ≤ 10,000; one session for all of them).
async function replaceAudience(audienceId, token, hashes) {
  const sessionId = Date.now() * 1000 + Math.floor(Math.random() * 1000)
  const BATCH = 10000
  const n = Math.max(1, Math.ceil(hashes.length / BATCH))
  let received = 0, invalid = 0
  for (let i = 0; i < n; i++) {
    const part = hashes.slice(i * BATCH, (i + 1) * BATCH)
    const r = await graph('POST', `${audienceId}/usersreplace`, token, {
      session: { session_id: sessionId, batch_seq: i + 1, last_batch_flag: i === n - 1, estimated_num_total: hashes.length },
      payload: { schema: 'PHONE_SHA256', data: part },
    })
    received += Number(r.num_received) || 0
    invalid += Number(r.num_invalid_entries) || 0
  }
  return { received, invalid }
}

async function readState() {
  try { return JSON.parse((await getSettings([STATE_KEY]))[STATE_KEY] || '{}') } catch { return {} }
}

// One run. `lists` = metaRetargetLists() → { cancelled: [phones], notconv: [phones] }.
// dryRun: work everything out (hashes, fingerprints, what would change) but call nothing at Meta.
export async function syncMetaAudiences(lists, { dryRun = false, force = false } = {}) {
  const prev = await readState()
  const next = { at: new Date().toISOString(), audiences: {} }
  const out = []
  for (const [kind, aud] of Object.entries(META_AUDIENCES)) {
    const hashes = audienceHashes(lists[kind])
    const fp = fingerprint(hashes)
    const was = prev.audiences?.[kind] || {}
    const same = !force && was.fp === fp && was.ok
    const row = { kind, label: aud.label, people: (lists[kind] || []).length, hashes: hashes.length, changed: !same }
    if (dryRun || same) {
      next.audiences[kind] = same ? { ...was, checkedAt: next.at } : was
      out.push({ ...row, skipped: same ? 'no change' : 'dry run' })
      continue
    }
    try {
      const { name, tok } = await pickToken(aud.id)
      const r = await replaceAudience(aud.id, tok, hashes)
      next.audiences[kind] = { ok: true, fp, count: hashes.length, received: r.received, invalid: r.invalid, token: name, at: next.at, checkedAt: next.at }
      out.push({ ...row, sent: r.received, invalid: r.invalid, token: name })
    } catch (e) {
      // keep the last good fingerprint out, so the next run tries again
      next.audiences[kind] = { ...was, ok: false, error: e.message, errorAt: next.at, checkedAt: next.at }
      out.push({ ...row, error: e.message })
    }
  }
  if (!dryRun) await setSetting(STATE_KEY, JSON.stringify(next))
  return out
}

// For the page's status line: per list { ok, count, at (last real send), checkedAt, error }.
export async function metaAudienceSyncStatus() {
  const s = await readState()
  return Object.fromEntries(Object.keys(META_AUDIENCES).map((k) => {
    const a = s.audiences?.[k] || {}
    return [k, { ok: a.ok ?? null, count: a.count ?? null, at: a.at || null, checkedAt: a.checkedAt || null, error: a.ok === false ? a.error : null }]
  }))
}
