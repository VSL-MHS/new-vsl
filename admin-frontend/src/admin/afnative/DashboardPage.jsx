import React, { useEffect, useMemo, useState } from 'react'
import { afApi } from '../adminApi.js'
import Loader from '../Loader.jsx'
// Ad Farmer's own pieces, imported (not copied) — the old tab was adfarmer/views/Dashboard.jsx.
import Cockpit from '../adfarmer/ui/cockpit.jsx'
import { LANES, setMonthTarget } from '../adfarmer/lib/cockpit.js'
import { defaultCards } from '../adfarmer/lib/board.js'
import { spanRange, todayIso } from '../adfarmer/lib/daterange.js'
import { Empty } from '../adfarmer/ui/bits.jsx'
import './afnative.css'
import './af-shared.css'

/* Ad Farmer → Dashboard, rebuilt as a native admin page (rebuild phase 3, 2026-11-26).
   The cockpit: the money, the month and its target ring, the last thirty days and the
   Playbook lanes waiting on a decision. Figures from the server (GET /af/api/figures/dashboard
   → adfarmer/lib/figures.js dashboardFigures: the same buildSnapshot the Ask panel reads, and
   Moves' own plan for the lanes). A lane opens the Playbook on the ads it counted; the target
   ring saves into the board's cards through afApi.editRegister, as the old tab did. */

export default function DashboardPage() {
  const today = todayIso()
  // Starts on the week every visit, deliberately (a saved absolute range goes stale).
  const [range, setRange] = useState(() => spanRange(7, today))
  const [f, setF] = useState(null)
  const [err, setErr] = useState('')
  const [tick, setTick] = useState(0)

  useEffect(() => {
    let alive = true
    setErr('')
    afApi.figures('dashboard', { from: range.from || '', to: range.to || '' }).then((r) => alive && setF(r)).catch((e) => alive && setErr(e.message || 'Could not load the Dashboard'))
    return () => { alive = false }
  }, [range.from, range.to, tick])

  // "All time" = the first dated opt-in to today, with `all` set so the chip shows as picked.
  const pickRange = (from, to) => {
    if (from || to) return setRange({ from, to })
    setRange({ from: f?.firstLead || spanRange(30, today).from, to: today, all: true })
  }
  const leadAgg = useMemo(() => (f?.leadsByAd ? { byAd: new Map(Object.entries(f.leadsByAd).map(([id, leads]) => [id, { leads }])) } : null), [f])
  const openLane = (key) => {
    const lane = LANES.find((l) => l.key === key)
    window.dispatchEvent(new CustomEvent('af:open-lane', { detail: { key, label: lane?.label || key, note: lane?.note || '', adIds: f?.lanes?.[key] || [] } }))
  }
  // The ring writes to the board's own target card. A never-arranged board is made real
  // first (defaultCards), or one target card would replace the whole implicit board.
  const saveTarget = (n) => afApi.editRegister((prev) => {
    const saved = prev.settings?.board?.cards
    const cards = saved && saved.length ? saved : defaultCards(prev, leadAgg)
    return { ...prev, settings: { ...prev.settings, board: { ...prev.settings?.board, cards: setMonthTarget(cards, n) } } }
  }).then(() => setTick((t) => t + 1)).catch((e) => setErr(e.message || 'Could not save the target'))

  if (err && !f) return <div className="afn"><p className="afn-err">{err}</p></div>
  if (!f) return <div className="afn"><Loader /></div>
  if (!f.hasLeads) {
    return (
      <div className="afn">
        <header className="afn-head"><div><h2>How the ads are doing</h2></div></header>
        <Empty>Import the leads sheet on the Results screen — this reads the same figures.</Empty>
      </div>
    )
  }
  return (
    <div className="afn">
      {err && <p className="afn-err">{err}</p>}
      <div className="deck">
        <Cockpit snap={f.snap} counts={f.counts} onOpenLane={openLane} onTarget={saveTarget} range={range} onRange={pickRange} />
      </div>
    </div>
  )
}
