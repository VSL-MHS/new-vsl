// Custom funnels (the user's call, 2026-11-27): funnels an admin adds on
// Settings → Funnel Forms → "Add funnel". They are NOT linked to any website,
// form or sheet — leads only get in by Sales → Leads Upload or Add lead, stored as
// funnel = <value> with no landing page (like MDC Camp). Later they can be merged
// into another funnel by code (UPDATE leads SET funnel = … WHERE funnel = <value>).
//
// The list lives in the settings row 'custom_funnels' ([{ value, label, at, by }]).
// SQL builders (tierSql) can't wait for the database, so routes/admin.js keeps this
// in-memory copy fresh: it loads it at start-up and after every add / remove.

let list = []

export function setCustomFunnels(next) {
  list = Array.isArray(next) ? next.filter((f) => f && SLUG_RE.test(String(f.value || ''))) : []
}
export const customFunnelList = () => list
// Values are slugs (a-z 0-9 -), so they are safe to put in SQL as a literal.
export const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,23}$/
export const isCustomFunnel = (v) => SLUG_RE.test(String(v || '')) && list.some((f) => f.value === v)
export const customFunnelLabel = (v) => list.find((f) => f.value === v)?.label || null
// What an upload / Add lead stores for a custom funnel: its own value, no site.
export const customUploadFunnel = (v) => (isCustomFunnel(v)
  ? { label: customFunnelLabel(v), funnel: v, landing: null, custom: true } : null)
