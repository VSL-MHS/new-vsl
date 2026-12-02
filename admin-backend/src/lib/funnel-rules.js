// ============================================================
// The CRM's core lead rules, in ONE place (Ad Farmer rebuild phase 0, 2026-11-26).
// routes/admin.js and Ad Farmer (adfarmer/app.js) both import these, so a funnel,
// a test checkout, a conversion and its date mean the same thing on every page.
// Every function returns a SQL fragment built only from fixed literals and the
// column names passed in (no user input), so it is injection-safe.
// ============================================================
import { isCustomFunnel } from './custom-funnels.js'

// Match the organic funnel by the SITE only: its HOST (…organic… in prod, :6004 in
// dev) or the /support PATH on the apex (funnel 2 is served at
// doctorfarmer.org/support). The path regex is anchored to a segment, so
// /supportfoo doesn't false-match. A utm_campaign named ORGANIC… (the InstaDM
// automation, ORGANIC_MHS_INTERNAL) does NOT make a lead organic any more — those
// people land on the apex ₹50 site, so they are 50 - MHS (the user's call,
// 2026-11-25; it had moved 58 apex leads into 50 - Organic). Same rule as the
// page's funnelInfo().
export const ORGANIC_LP = (lp) =>
  `(substring(${lp} from '^https?://([^/?#]+)') ILIKE '%organic%'`
  + ` OR ${lp} ILIKE '%:6004%'`
  + ` OR ${lp} ~* '^https?://[^/?#]+/support(/|\\?|#|$)')`
// The squeeze pages — mycare (Tamil) and myjourney (English) .myhealthschool.in —
// hand every lead to the ₹199 consult VSL, so their leads ARE "199 - MHS" even
// though their host has no "consult" in it. Anchored to the host.
export const SQUEEZE199_LP = (lp) => `${lp} ~* '^https?://(mycare|myjourney)\\.myhealthschool\\.in([/?#:]|$)'`
export const SQUEEZE199_RE = /^https?:\/\/(mycare|myjourney)\.myhealthschool\.in([/?#:]|$)/i
// A landing URL's host / path ('' when it isn't a URL) — for the JS twin of ORGANIC_LP.
export const hostOfLp = (u) => { try { return new URL(String(u || '')).host } catch { return '' } }
export const pathOfLp = (u) => { try { return new URL(String(u || '')).pathname } catch { return '' } }
// Test / preview checkouts (the user's call, 2026-11-25): a form filled on a
// developer copy of a site — localhost, a local-network IP (this Mac's dev
// servers on the prod DB tunnel) or a *.netlify.app preview — is not a real
// lead. Marketing (via mktScopeSql), the checkout-visit counts and the Sales
// Board (which feeds Analytics' cards) skip them. NULL landing pages are kept.
export const TEST_LP_RX = '^https?://(localhost|127\\.0\\.0\\.1|0\\.0\\.0\\.0|10\\.[0-9]+\\.[0-9]+\\.[0-9]+|192\\.168\\.[0-9]+\\.[0-9]+|172\\.(1[6-9]|2[0-9]|3[01])\\.[0-9]+\\.[0-9]+)([:/?#]|$)|^https?://[^/?#]*\\.netlify\\.app([:/?#]|$)'
export const notTestLp = (lp) => `COALESCE(${lp}, '') !~* '${TEST_LP_RX}'`
// SPL Webinar — the 1to1consult.myhealthschool.in form (tier 'spl-webinar').
// Its host has BOTH "consult" and "myhealthschool", so it must be matched before
// (and excluded from) 199 - TFS ('199-mnj'). Anchored to the host.
export const SPLWEB_LP = (lp) => `${lp} ~* '^https?://1to1consult\\.myhealthschool\\.in([/?#:]|$)'`
export const SPLWEB_RE = /^https?:\/\/1to1consult\.myhealthschool\.in([/?#:]|$)/i
export function tierSql(value, { col = 'funnel', lp = 'landing_page_url' } = {}) {
  // Multi-funnel: a comma-separated list (from the analytics multi-select) is the
  // OR of each funnel's clause. Single values fall through unchanged. Any 'all'
  // in the list means no scope (every funnel).
  const raw = String(value || '')
  if (raw.includes(',')) {
    const parts = raw.split(',').map((s) => s.trim()).filter(Boolean)
    if (parts.some((p) => p.toLowerCase() === 'all')) return ''
    const clauses = parts.map((p) => tierSql(p, { col, lp })).filter(Boolean)
    return clauses.length ? `(${clauses.map((c) => `(${c})`).join(' OR ')})` : ''
  }
  const v = raw.toLowerCase()
  if (v === 'all') return ''
  if (v === 'free') return `${col} = 'free'`
  // Pennovate: a separate paid product, imported from its own Google Sheet and
  // tagged funnel='pennovate' by the importer. Not a landing-page tier.
  if (v === 'pennovate') return `${col} = 'pennovate'`
  // Incoming: leads a setter created from an inbound call (POST /caller/lead) —
  // tagged funnel='incoming' at creation. No landing page, so not a page tier.
  if (v === 'incoming') return `${col} = 'incoming'`
  // MDC Camp (the user's call, 2026-11-24): a free camp funnel, leads come in by
  // upload or Add lead, tagged funnel='mdc-camp'. No landing page, so not a page tier.
  if (v === 'mdc-camp') return `${col} = 'mdc-camp'`
  // Retargeting (the user's call, 2026-12-02): leads by upload or Add lead, tagged
  // funnel='retargeting'; its Meta campaigns are mapped under the same key.
  if (v === 'retargeting') return `${col} = 'retargeting'`
  // 199 splits by SITE: myhealthschool's consult site (imported sheet leads)
  // is "199-mnj"; doctorfarmer's consult site stays "199" (199 - MHS).
  if (v === 'spl-webinar') return `${col} = 'paid' AND ${SPLWEB_LP(lp)}`
  if (v === '199-mnj') return `${col} = 'paid' AND ${lp} ILIKE '%consult%' AND ${lp} ILIKE '%myhealthschool%' AND NOT ${SPLWEB_LP(lp)}`
  if (v === '199') return `${col} = 'paid' AND ((${lp} ILIKE '%consult%' AND ${lp} NOT ILIKE '%myhealthschool%') OR ${SQUEEZE199_LP(lp)})`
  if (v === '50-organic') return `${col} = 'paid' AND ${ORGANIC_LP(lp)}`
  if (v === '50') {
    return `${col} = 'paid' AND (${lp} IS NULL OR (`
      + `${lp} NOT ILIKE '%consult%' AND NOT ${ORGANIC_LP(lp)} AND NOT ${SQUEEZE199_LP(lp)}))`
  }
  // A custom funnel added on Settings → Funnel Forms (2026-11-27): upload-only,
  // stored as funnel = <its value>. Values are slugs, so safe as a literal.
  if (isCustomFunnel(v)) return `${col} = '${v}'`
  return `${col} = 'paid'` // 'paid' (both tiers) or any default
}

// Converted = the coach marked the 1:1 paid (and it is not waiting for approval),
// OR an admin flipped the manual flag. `p` is the leads alias with its dot ('l.').
export const convertedSql = (p = '') => `(${p}converted IS TRUE OR (${p}hc_status = 'done' AND (${p}hc_data->>'status' = 'paid' AND COALESCE(${p}hc_data->>'conv_pending', '') <> 'true')))`
// The same rule on the bare leads table.
export const LEAD_CONVERTED = convertedSql('')
// The coach-recorded payment date IS the conversion date (YYYY-MM-DD… or "DD Mon YYYY").
export const PD_DATE_SQL = (p = '') => `CASE
  WHEN ${p}hc_data->>'payment_date' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}' THEN (substring(${p}hc_data->>'payment_date' for 10))::date
  WHEN ${p}hc_data->>'payment_date' ~ '^[0-9]{1,2} [A-Za-z]{3} [0-9]{4}' THEN to_date(substring(${p}hc_data->>'payment_date' from '^[0-9]{1,2} [A-Za-z]{3} [0-9]{4}'), 'DD Mon YYYY')
  ELSE NULL END`
