// Funnel dropdowns list only the funnels that HAVE something in the picked dates
// (the user's call, 2026-12-02 — "why do I see all funnels in This month?").
// One shared helper for every dated funnel picker: the server sends, once, the days
// each funnel had activity (GET /sales-dashboard/funnels, cached 5 min there); any
// date range is then worked out here instantly. The map is shared across pages (one
// request per funnel list + basis) and re-read every 5 minutes.
//   basis ''    = any activity: registered, appointment or payment (Sales Board)
//   basis 'reg' = registration day only (Leads pages — their dates are registration dates)
// While the map loads (or for a non-admin, who can't read it) every funnel shows.
// A picked funnel with nothing in the new dates goes back to All funnels.
import { useEffect, useMemo, useState } from 'react'
import { adminApi } from './adminApi.js'

const TTL = 5 * 60 * 1000
const cache = new Map() // `${basis}|${funnels}` → { at, days, p }

function loadDays(key, funnels, basis) {
  const c = cache.get(key)
  if (c?.p) return c.p
  if (c && Date.now() - c.at < TTL) return Promise.resolve(c.days)
  const p = adminApi.salesDashboardFunnels({ funnels, basis })
    .then((r) => { const days = r?.days || null; cache.set(key, { at: Date.now(), days }); return days })
    .catch(() => { cache.set(key, { at: Date.now(), days: c?.days || null }); return c?.days || null })
  cache.set(key, { at: c?.at || 0, days: c?.days || null, p })
  return p
}

export function useActiveFunnelOpts(opts, from, to, { basis = '', funnel = 'all', onFunnel = null } = {}) {
  const funnels = opts.map((o) => o.value).filter((v) => v !== 'all').join(',')
  const key = `${basis}|${funnels}`
  const [days, setDays] = useState(() => cache.get(key)?.days || null)
  useEffect(() => {
    if (!funnels) return undefined
    let alive = true
    const run = () => loadDays(key, funnels, basis).then((d) => { if (alive && d) setDays(d) })
    run()
    const t = setInterval(run, TTL)
    return () => { alive = false; clearInterval(t) }
  }, [key]) // eslint-disable-line react-hooks/exhaustive-deps
  const active = useMemo(() => {
    if (!days) return null
    const inRange = (d) => (!from || d >= from) && (!to || d <= to)
    return new Set(Object.entries(days).filter(([, ds]) => ds.some(inRange)).map(([v]) => v))
  }, [days, from, to])
  const shown = useMemo(() => (active
    ? opts.filter((o) => o.value === 'all' || active.has(String(o.value).toLowerCase()))
    : opts), [opts, active])
  useEffect(() => {
    if (active && onFunnel && funnel && funnel !== 'all' && !active.has(String(funnel).toLowerCase())) onFunnel('all')
  }, [active, funnel]) // eslint-disable-line react-hooks/exhaustive-deps
  return shown
}
