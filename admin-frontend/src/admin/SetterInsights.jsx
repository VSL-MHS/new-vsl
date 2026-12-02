// Setter insight blocks for Sales → Sales Board (SalesBoardInsights.jsx):
// Caller insights (per-setter call counts / list) and the Audience cards
// (Demographics: age, gender, occupation, sugar, HbA1c, district, state).
// These came from the admin's Sales → Setter page, which was removed
// completely (the user's call, 2026-11-15); only what the board uses is kept.
import { useCallback, useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { adminApi } from './adminApi.js'
import Loader from './Loader.jsx'
import { EfficiencyList, classifyLocation, SegToggle, usePersistentState, setDT } from './Admin.jsx'
import CardLeadsDrawer from './CardLeadsDrawer.jsx'
import './sales-setter.css'
const NUM = (v) => Number(v || 0).toLocaleString('en-IN')
const PCT = (n, d) => (d ? `${((n / d) * 100).toFixed(1)}%` : '0.0%')

// ---------- Caller insights ----------
const ICON = {
  phone: <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M6.6 10.8c1.4 2.8 3.8 5.2 6.6 6.6l2.2-2.2c.3-.3.7-.4 1-.2 1.1.4 2.3.6 3.6.6.6 0 1 .4 1 1V20c0 .6-.4 1-1 1C10.6 21 3 13.4 3 4c0-.6.4-1 1-1h3.5c.6 0 1 .4 1 1 0 1.2.2 2.4.6 3.6.1.4 0 .8-.3 1l-2.2 2.2z" /></svg>,
  inbox: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 13v5a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-5M4 13l2.5-7h11L20 13M4 13h5l1 2h4l1-2h5" /></svg>,
  swap: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M8 7h11l-3-3M16 17H5l3 3" /></svg>,
  ban: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9" /><line x1="5.6" y1="5.6" x2="18.4" y2="18.4" /></svg>,
  calX: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="17" rx="2" /><path d="M3 9h18M8 2v4M16 2v4M10 14l4 4M14 14l-4 4" /></svg>,
  calCheck: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="17" rx="2" /><path d="M3 9h18M8 2v4M16 2v4M9 15l2 2 4-4" /></svg>,
  sun: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" /></svg>,
  moon: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z" /></svg>,
  calMove: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="17" rx="2" /><path d="M3 9h18M8 2v4M16 2v4M8 15h7M13 12.5l2.5 2.5-2.5 2.5" /></svg>,
  userX: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="9" cy="8" r="4" /><path d="M2 21c0-3.9 3.1-7 7-7s7 3.1 7 7M17 8l5 5M22 8l-5 5" /></svg>,
  userCheck: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="9" cy="8" r="4" /><path d="M2 21c0-3.9 3.1-7 7-7s7 3.1 7 7M16 11l2 2 4-4" /></svg>,
}
const BUCKETS = ['assigned', 'untouched', 'follow_up', 'not_picked', 'not_eligible', 'eligible', 'cancelled', 'no_show', 'showed',
  'nb_from_noshow', 'nb_from_resched', 'nb_from_fixed']
const dur = (s) => {
  if (s == null) return '—'
  if (s < 60) return `${s}s`
  const m = Math.round(s / 60)
  if (m < 60) return `${m}m`
  const h = Math.floor(m / 60)
  if (h < 24) return `${h}h ${String(m % 60).padStart(2, '0')}m`
  return `${Math.floor(h / 24)}d ${h % 24}h`
}

// Caller insights → List: every card's number per setter (one row each), in
// the same order as the cards.
const INSIGHT_COLS = [
  { b: 'assigned', label: 'Assigned' }, { b: 'untouched', label: 'Untouched' }, { b: 'follow_up', label: 'Call Back' },
  { b: 'not_picked', label: 'Not Picked' }, { b: 'not_eligible', label: 'Not Booked' }, { b: 'eligible', label: 'Booked' },
  { r: 'day', label: 'Response 9–6' }, { r: 'night', label: 'Response 6–9' },
  { b: 'cancelled', label: 'Cancelled' }, { b: 'no_show', label: 'Not Show Up' }, { b: 'showed', label: 'Show Up' },
  { b: 'nb_from_noshow', label: 'Not Show Up → Cancelled' }, { b: 'nb_from_resched', label: 'Rescheduled → Cancelled' },
  { b: 'nb_from_fixed', label: 'Appt Fixed → Cancelled' },
]
// The dashboard's date filter → the queue's registered-date range.
const rangeOpts = (from, to) => (from || to ? { range: 'custom', from, to } : {})
function InsightsList({ api, ids, nameById, from = '', to = '' }) {
  const [per, setPer] = useState(null)     // { bucket: { id: n } }
  const [resp, setResp] = useState({})     // { id: { day, night } }
  useEffect(() => {
    let live = true
    const load = () => {
      // One request per card for ALL the picked setters together (?perOwner=1).
      Promise.all(BUCKETS.map((b) => api.callerQueue(b, null, { limit: 1, perOwner: true, ...rangeOpts(from, to) }).then((d) => d?.byOwner || {}).catch(() => ({}))))
        .then((all) => { if (live) setPer(Object.fromEntries(BUCKETS.map((b, i) => [b, all[i]]))) })
      api.setterResponseTime({ perOwner: true }).then((d) => { if (live) setResp(d?.byOwner || {}) }).catch(() => {})
    }
    load()
    const t = setInterval(load, 60 * 1000)
    return () => { live = false; clearInterval(t) }
  }, [api, from, to])
  if (per === null) return <div className="ss-insights-empty"><Loader inline /></div>
  const rows = [...ids].sort((a, b) => String(nameById[a] || '').localeCompare(String(nameById[b] || '')))
  const cell = (c, id) => (c.r ? dur(resp[id]?.[c.r]?.avgSecs) : NUM(per[c.b]?.[id] || 0))
  const total = (c) => (c.r ? '' : NUM(rows.reduce((t, id) => t + (Number(per[c.b]?.[id]) || 0), 0)))
  return (
    <div className="set-card ss-insights-card">
      <div className="set-table-wrap">
        <table className="set-table ss-insights-table">
          <thead>
            <tr><th>#</th><th>Setter</th>{INSIGHT_COLS.map((c) => <th key={c.label}>{c.label}</th>)}</tr>
          </thead>
          <tbody>
            {rows.map((id, i) => (
              <tr key={id}>
                <td>{i + 1}</td>
                <td className="ss-insights-name">{nameById[id] || `User #${id}`}</td>
                {INSIGHT_COLS.map((c) => <td key={c.label} className="ss-insights-num">{cell(c, id)}</td>)}
              </tr>
            ))}
          </tbody>
          {rows.length > 1 && (
            <tfoot>
              <tr><td /><td className="ss-insights-name">Total</td>{INSIGHT_COLS.map((c) => <td key={c.label} className="ss-insights-num">{total(c)}</td>)}</tr>
            </tfoot>
          )}
        </table>
      </div>
    </div>
  )
}

// Caller insights — the cards (or one table row per setter) for the given
// setters and registered dates. Shared with Sales Board (SalesBoardInsights.jsx).
export function CallerInsights({ api, ids, nameById = {}, from = '', to = '', viewKey = 'ss-insights-view' }) {
  const [view, setView] = usePersistentState(viewKey, 'cards')
  // Efficiency: count a setter's leads by REGISTRATION day (default since
  // 2026-11-30, matches Overall Leads) or by the day they were ASSIGNED —
  // remembered per browser. New key so everyone starts on Registration.
  const [effBasis, setEffBasis] = usePersistentState('ss-eff-basis-v2', 'registered')
  const [counts, setCounts] = useState({})
  const [resp, setResp] = useState(null)
  // A clicked card → its leads in the side panel (CardLeadsDrawer), with Move.
  const [openCard, setOpenCard] = useState(null) // { title, theme, b }
  const [tick, setTick] = useState(0)            // bump after a Move to refresh the numbers
  const loadCard = useCallback((offset) => (openCard?.b === 'unassigned'
    ? adminApi.unassignedLeads({ from, to, limit: 200, offset })
    : api.callerQueue(openCard.b, null, { limit: 200, offset, ...rangeOpts(from, to) })), [openCard, api, from, to])
  useEffect(() => {
    let live = true
    const load = () => {
      // Totals only — one row per bucket is enough for the card numbers.
      Promise.all(BUCKETS.map((b) => api.callerQueue(b, null, { limit: 1, ...rangeOpts(from, to) }).then((d) => Number(d?.total) || 0).catch(() => null)))
        .then((n) => { if (live) setCounts((c) => ({ ...c, ...Object.fromEntries(BUCKETS.map((b, i) => [b, n[i]])) })) })
      api.setterResponseTime().then((d) => { if (live) setResp(d) }).catch(() => {})
      // Unassigned has no setter, so it is one count for everyone (plain admin call).
      adminApi.unassignedCount({ from, to }).then((d) => Number(d?.total) || 0).catch(() => null)
        .then((v) => { if (live) setCounts((c) => ({ ...c, unassigned: v })) })
    }
    load()
    const t = setInterval(load, 60 * 1000)
    return () => { live = false; clearInterval(t) }
  }, [api, from, to, tick])
  const n = (b) => (counts[b] == null ? '—' : String(counts[b]).padStart(2, '0'))
  const respSub = (w) => (!w || !w.leads ? 'No leads yet today' : `${w.called} of ${w.leads} called${w.waiting ? ` · ${w.waiting} waiting` : ''}`)
  const row1 = [
    { title: 'Assigned', b: 'assigned', theme: 'red', icon: ICON.phone },
    { title: 'Unassigned', b: 'unassigned', theme: 'purple', icon: ICON.userX },
    { title: 'Untouched', b: 'untouched', theme: 'teal', icon: ICON.inbox },
    { title: 'Call Back', b: 'follow_up', theme: 'amber', icon: ICON.swap },
    { title: 'Not Picked', b: 'not_picked', theme: 'purple', icon: ICON.ban },
    { title: 'Not Booked', b: 'not_eligible', theme: 'blue', icon: ICON.calX },
    { title: 'Booked', b: 'eligible', theme: 'green', icon: ICON.calCheck },
  ]
  return (
    <>
        <div className="ss-insights-head ss-insights-head--near">
          <h3>Caller insights</h3>
          <SegToggle value={view} onChange={setView} title="Caller insights view"
            options={[{ value: 'cards', label: 'Cards' }, { value: 'list', label: 'List' }, { value: 'efficiency', label: 'Efficiency' }]} />
          {/* Which day a setter's lead counts on (the user's call, 2026-11-16):
              Assigned = the day it reached them (production's rule), Registration =
              the day it registered. */}
          {view === 'efficiency' && (
            <SegToggle value={effBasis} onChange={setEffBasis} title="Count leads by"
              options={[{ value: 'registered', label: 'Registration' }, { value: 'assigned', label: 'Assigned' }]} />
          )}
        </div>
        {view === 'efficiency' ? <EfficiencyList kind="setter" ids={ids} from={from} to={to} basis={effBasis} />
          : view === 'list' ? <InsightsList api={api} ids={ids} nameById={nameById} from={from} to={to} /> : (<>
        {/* Every card in ONE grid, four to a row, all the same size (the user's call,
            2026-11-15 — admin page only; the setter's own dashboard is unchanged). */}
        <div className="sdc-grid sdc-grid--setter ss-kpis">
          {row1.map((c) => (
            <div className={`sdc sdc--${c.theme} sdc--click`} key={c.title} role="button" tabIndex={0}
              onClick={() => setOpenCard(c)} onKeyDown={(e) => { if (e.key === 'Enter') setOpenCard(c) }}>
              <span className="sdc-icon">{c.icon}</span>
              <div className="sdc-title">{c.title}</div>
              <div className="sdc-num">{n(c.b)}</div>
            </div>
          ))}
          {[
            { key: 'day', title: 'Response 9–6', theme: 'sky', icon: ICON.sun, hint: 'Leads that came in today 9 AM – 6 PM: average time from registration to the first call' },
            { key: 'night', title: 'Response 6–9', theme: 'night', icon: ICON.moon, hint: 'Leads that came in 6 PM yesterday – 9 AM today: average time from registration to the first call' },
          ].map((c) => (
            <div className={`sdc sdc--${c.theme} sdc--resp`} key={c.key} title={c.hint}>
              <span className="sdc-icon">{c.icon}</span>
              <div className="sdc-title">{c.title}</div>
              <div className="sdc-num">{dur(resp?.[c.key]?.avgSecs)}</div>
              <div className="sdc-sub">{resp ? respSub(resp[c.key]) : ' '}</div>
            </div>
          ))}
          {[
            { title: 'Cancelled', b: 'cancelled', theme: 'amber', icon: ICON.calX },
            { title: 'Not Show Up', b: 'no_show', theme: 'red', icon: ICON.userX },
            { title: 'Show Up', b: 'showed', theme: 'green', icon: ICON.userCheck },
            // Booked leads the setter later cancelled, by where their 1:1 stood then.
            { title: 'Not Show Up → Cancelled', b: 'nb_from_noshow', theme: 'red', icon: ICON.calX,
              hint: 'Leads the coach marked Not showed up that the setter then cancelled' },
            { title: 'Rescheduled → Cancelled', b: 'nb_from_resched', theme: 'amber', icon: ICON.calX,
              hint: 'Leads whose 1:1 was rescheduled that the setter then cancelled' },
            { title: 'Appt Fixed → Cancelled', b: 'nb_from_fixed', theme: 'blue', icon: ICON.calX,
              hint: 'Leads with an Appointment fixed that the setter then cancelled' },
          ].map((c) => (
            <div className={`sdc sdc--${c.theme} sdc--click`} key={c.title} title={c.hint} role="button" tabIndex={0}
              onClick={() => setOpenCard(c)} onKeyDown={(e) => { if (e.key === 'Enter') setOpenCard(c) }}>
              <span className="sdc-icon">{c.icon}</span>
              <div className="sdc-title">{c.title}</div>
              <div className="sdc-num">{n(c.b)}</div>
            </div>
          ))}
        </div>
        </>)}
        {openCard && (
          <CardLeadsDrawer title={openCard.title} theme={openCard.theme} load={loadCard} canMove
            onlyUnassigned={openCard.b === 'unassigned'}
            onMoved={() => setTick((x) => x + 1)} onClose={() => setOpenCard(null)} />
        )}
    </>
  )
}

// ---------- Call talk time ----------
// Under Caller insights on the Sales Board (the user's call, 2026-11-16): every
// Tata call of the picked setters in the board's dates — outgoing and incoming,
// from the app or not — dated by the call (server: /caller/talk-time, fed by
// Tata's hang-up webhook). Re-read every 20 s, so each call shows soon after it
// ends. Same card look as Caller insights.
const TT_ICON = {
  phone: ICON.phone,
  users: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="9" cy="8" r="4" /><path d="M2 21c0-3.9 3.1-7 7-7s7 3.1 7 7M16 4a4 4 0 0 1 0 8M22 21c0-3-1.8-5.5-4.5-6.5" /></svg>,
  check: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1.9.4 1.8.7 2.7a2 2 0 0 1-.5 2.1L8 9.8a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.5c.9.3 1.8.6 2.7.7a2 2 0 0 1 1.7 2z" /><path d="M15 6l2 2 4-4" /></svg>,
  missed: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1.9.4 1.8.7 2.7a2 2 0 0 1-.5 2.1L8 9.8a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.5c.9.3 1.8.6 2.7.7a2 2 0 0 1 1.7 2z" /><path d="M16 3l5 5M21 3l-5 5" /></svg>,
  clock: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></svg>,
  timer: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="12" cy="13" r="8" /><path d="M12 9v4l2 2M10 2h4M12 2v3" /></svg>,
  cal: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="17" rx="2" /><path d="M3 9h18M8 2v4M16 2v4M8 14h4" /></svg>,
  gap: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 12h14M9 8l-4 4 4 4M15 8l4 4-4 4" /></svg>,
}
// 357h 25m · 3m 03s · 48s
const talkDur = (secs, { long = false } = {}) => {
  if (secs == null || !Number.isFinite(secs)) return '—'
  const t = Math.max(0, Math.round(secs))
  const h = Math.floor(t / 3600); const m = Math.floor((t % 3600) / 60); const s = t % 60
  if (h) return `${h}h ${String(m).padStart(2, '0')}m`
  if (m) return long ? `${m}m` : `${m}m ${String(s).padStart(2, '0')}s`
  return `${s}s`
}
const per = (a, b) => (b ? a / b : null)
// "Today, 5:11 pm" · "Yesterday, 4:00 pm" · "13 Nov, 2:30 pm" (IST) — an exact
// time is easier to check against a work day than "32 h ago".
const whenText = (iso) => {
  const t = new Date(iso)
  if (Number.isNaN(t.getTime())) return '—'
  const tz = { timeZone: 'Asia/Kolkata' }
  const day = (d) => d.toLocaleDateString('en-CA', tz)
  const time = t.toLocaleTimeString('en-IN', { ...tz, hour: 'numeric', minute: '2-digit', hour12: true }).toLowerCase()
  const now = new Date()
  if (day(t) === day(now)) return `Today, ${time}`
  if (day(t) === day(new Date(now.getTime() - 864e5))) return `Yesterday, ${time}`
  return `${t.toLocaleDateString('en-IN', { ...tz, day: 'numeric', month: 'short' })}, ${time}`
}
const TALK_POLL_MS = 20 * 1000
export function CallTalkTime({ api, ids = [], nameById = {}, from = '', to = '' }) {
  // Cards = the team's totals · List = one row per setter (the user's call, 2026-11-17).
  const [view, setView] = usePersistentState('sb-talk-view', 'cards')
  const [d, setD] = useState(null)
  const [err, setErr] = useState(false)
  useEffect(() => {
    let live = true
    setD(null)
    const load = () => api.callerTalkTime({ from, to, perOwner: view === 'list' })
      .then((r) => { if (live) { setD(r || {}); setErr(false) } })
      .catch(() => { if (live) setErr(true) })
    load()
    // Every 20 s while the tab is open, and straight away on coming back to it.
    const t = setInterval(() => { if (!document.hidden) load() }, TALK_POLL_MS)
    const onShow = () => { if (!document.hidden) load() }
    document.addEventListener('visibilitychange', onShow)
    return () => { live = false; clearInterval(t); document.removeEventListener('visibilitychange', onShow) }
  }, [api, from, to, view])
  const v = (x) => (d ? x : '—')
  const pct = d && d.total ? Math.round((d.connected / d.total) * 100) : 0
  const cards = d && view === 'cards' ? [
    { t: 'Total Calls', theme: 'purple', icon: TT_ICON.phone, n: NUM(d.total), sub: `${NUM(d.outgoing)} outgoing · ${NUM(d.incoming)} incoming` },
    { t: 'Connected Calls', theme: 'green', icon: TT_ICON.check, n: NUM(d.connected), sub: `${pct}% of calls answered` },
    { t: 'Missed Calls', theme: 'red', icon: TT_ICON.missed, n: NUM(d.missed),
      sub: d.missedIn ? `${NUM(d.missed - d.missedIn)} not answered · ${NUM(d.missedIn)} incoming not picked` : 'Not answered or failed' },
    { t: 'Unique Connected', theme: 'teal', icon: TT_ICON.users, n: NUM(d.uniqConnected),
      sub: d.uniqConnected ? `${(d.connected / d.uniqConnected).toFixed(1)} connected calls each` : 'No one connected yet' },
    { t: 'Calls / Setter / Day', theme: 'blue', icon: TT_ICON.cal, n: d.setterDays ? (d.total / d.setterDays).toFixed(1) : '—',
      sub: `${d.setters} setter${d.setters === 1 ? '' : 's'} · ${d.setterDays} working day${d.setterDays === 1 ? '' : 's'}` },
    { t: 'Total Talk Time', theme: 'purple', icon: TT_ICON.clock, n: talkDur(d.talkSecs, { long: true }), sub: `Across ${NUM(d.connected)} connected calls` },
    { t: 'Avg Talk / Call', theme: 'green', icon: TT_ICON.timer, n: talkDur(per(d.talkSecs, d.connected)), sub: 'Talk time ÷ connected calls' },
    { t: 'Avg Talk / Day', theme: 'amber', icon: TT_ICON.cal, n: talkDur(per(d.talkSecs, d.days), { long: true }), sub: `Across ${d.days} active day${d.days === 1 ? '' : 's'}` },
    { t: 'Talk / Setter / Day', theme: 'blue', icon: TT_ICON.users, n: talkDur(per(d.talkSecs, d.setterDays), { long: true }), sub: 'Per setter, per working day' },
    { t: 'Time Between Calls', theme: 'teal', icon: TT_ICON.gap, n: talkDur(d.medianGapSecs, { long: true }),
      sub: d.gaps ? `Typical gap · same setter, same day` : 'Not enough calls yet' },
  ] : []
  return (
    <div className="ss-talk-sec">
      <div className="ss-insights-head ss-insights-head--near">
        <h3>Call talk time <span className="ss-talk-note">(Outgoing + Incoming)</span></h3>
        <SegToggle value={view} onChange={setView} title="Call talk time view"
          options={[{ value: 'cards', label: 'Cards' }, { value: 'list', label: 'List' }]} />
      </div>
      {err && !d ? <div className="ss-insights-empty">Couldn’t load the call numbers.</div>
        : d === null ? <div className="ss-insights-empty"><Loader inline /></div>
          : d.ready === false ? <div className="ss-insights-empty">Tata calls show here once this update is live — each call is added the moment it ends.</div>
            : view === 'list' ? <TalkList d={d} ids={ids} nameById={nameById} /> : (
            <>
              <div className="sdc-grid ss-talk">
                {cards.map((c) => (
                  <div className={`sdc sdc--${c.theme}`} key={c.t}>
                    <div className="ss-talk-top"><span className="sdc-icon">{c.icon}</span><div className="sdc-title">{c.t}</div></div>
                    <div className="sdc-num">{v(c.n)}</div>
                    <div className="sdc-sub">{c.sub}</div>
                  </div>
                ))}
              </div>
              {(d.noTataId?.length > 0 || d.unlinked > 0) && (
                <div className="ss-talk-foot">
                  {d.noTataId?.length > 0 && (
                    <span className="ss-talk-warn">
                      {d.noTataId.join(', ')} {d.noTataId.length === 1 ? 'has' : 'have'} no Tata ID in All Users, so their calls can’t be counted yet.
                    </span>
                  )}
                  {d.unlinked > 0 && <span>{NUM(d.unlinked)} more Tata call{d.unlinked === 1 ? '' : 's'} in these dates belong to numbers not linked to anyone in All Users.</span>}
                </div>
              )}
            </>
          )}
    </div>
  )
}

// Call talk time → List: one row per picked setter, the same numbers as the cards.
const TALK_COLS = [
  { label: 'Total', f: (o) => NUM(o.total), sum: true, k: 'total' },
  { label: 'Outgoing', f: (o) => NUM(o.outgoing), sum: true, k: 'outgoing' },
  { label: 'Incoming', f: (o) => NUM(o.incoming), sum: true, k: 'incoming' },
  { label: 'Connected', f: (o) => NUM(o.connected), sum: true, k: 'connected' },
  { label: 'Missed', f: (o) => NUM(o.missed), sum: true, k: 'missed' },
  { label: 'Unique Connected', f: (o) => NUM(o.uniqConnected), sum: true, k: 'uniqConnected' },
  { label: 'Calls / Day', f: (o) => (o.days ? (o.total / o.days).toFixed(1) : '—') },
  { label: 'Talk Time', f: (o) => talkDur(o.talkSecs, { long: true }), sum: true, k: 'talkSecs', fmt: (n) => talkDur(n, { long: true }) },
  { label: 'Avg Talk / Call', f: (o) => talkDur(per(o.talkSecs, o.connected)) },
  { label: 'Talk / Day', f: (o) => talkDur(per(o.talkSecs, o.days), { long: true }) },
  { label: 'Time Between Calls', f: (o) => (o.gaps ? talkDur(o.medianGapSecs, { long: true }) : '—') },
  { label: 'Last Call', f: (o) => (o.lastAt ? whenText(o.lastAt) : '—') },
]
const NO_CALLS = { total: 0, outgoing: 0, incoming: 0, connected: 0, missed: 0, uniqConnected: 0, talkSecs: 0, days: 0, gaps: 0, lastAt: null }
function TalkList({ d, ids, nameById }) {
  const by = d.byOwner || {}
  // Most calls first; setters with no calls in these dates at the bottom.
  const rows = [...ids].sort((a, b) => ((by[b]?.total || 0) - (by[a]?.total || 0))
    || String(nameById[a] || '').localeCompare(String(nameById[b] || '')))
  const total = (c) => {
    if (!c.sum) return ''
    const t = rows.reduce((s, id) => s + (Number(by[id]?.[c.k]) || 0), 0)
    return c.fmt ? c.fmt(t) : NUM(t)
  }
  return (
    <div className="set-card ss-insights-card">
      <div className="set-table-wrap">
        <table className="set-table ss-insights-table">
          <thead>
            <tr><th>#</th><th>Setter</th>{TALK_COLS.map((c) => <th key={c.label}>{c.label}</th>)}</tr>
          </thead>
          <tbody>
            {rows.map((id, i) => (
              <tr key={id}>
                <td>{i + 1}</td>
                <td className="ss-insights-name">{nameById[id] || `User #${id}`}</td>
                {TALK_COLS.map((c) => <td key={c.label} className="ss-insights-num">{c.f(by[id] || NO_CALLS)}</td>)}
              </tr>
            ))}
          </tbody>
          {rows.length > 1 && (
            <tfoot>
              <tr><td /><td className="ss-insights-name">Total</td>{TALK_COLS.map((c) => <td key={c.label} className="ss-insights-num">{total(c)}</td>)}</tr>
            </tfoot>
          )}
        </table>
      </div>
      {d.noTataId?.length > 0 && (
        <div className="ss-talk-foot">
          <span className="ss-talk-warn">
            {d.noTataId.join(', ')} {d.noTataId.length === 1 ? 'has' : 'have'} no Tata ID in All Users, so their calls can’t be counted yet.
          </span>
        </div>
      )}
    </div>
  )
}

// ---------- Demographic cards ----------
// Each lead's LATEST saved call-form answer (server: /sales/setter-demographics),
// grouped into bands here. Percentages are of ALL the picked setters' leads, so
// "Not answered" is a real share too.
const PALETTE = ['violet', 'blue', 'green', 'amber', 'red', 'teal', 'purple', 'pink', 'indigo']
const lc = (s) => String(s || '').trim().toLowerCase()
export const AGE = [['<18', 'Under 18'], ['18-24', '18–24'], ['25-34', '25–34'], ['35-44', '35–44'], ['45-54', '45–54'], ['above', '55+']]
export function ageBand(raw) {
  const s = lc(raw)
  if (/^\d+$/.test(s)) {
    const v = Number(s)
    return v < 18 ? '<18' : v < 25 ? '18-24' : v < 35 ? '25-34' : v < 45 ? '35-44' : v < 55 ? '45-54' : 'above'
  }
  if (s === 'above' || s === '55+' || s.startsWith('55')) return 'above'
  return AGE.find(([k]) => k === s.replace(/\s/g, ''))?.[0] || 'other'
}
export const GENDER = [['male', 'Male'], ['female', 'Female'], ['other', 'Other']]
export const genderBand = (raw) => (lc(raw).startsWith('m') ? 'male' : lc(raw).startsWith('f') ? 'female' : 'other')
export const SUGAR = [['<160', '<160'], ['160-200', '160–200'], ['200-250', '200–250'], ['250-300', '250–300'], ['300+', '300+'], ['none', 'No sugar']]
export function sugarBand(raw) {
  const s = lc(raw).replace(/\s/g, '')
  if (s.includes('nosugar')) return 'none'
  if (s.startsWith('<160') || s === '<160') return '<160'
  if (s.includes('160-200')) return '160-200'
  if (s.includes('200-250')) return '200-250'
  if (s.includes('250-300')) return '250-300'
  if (s.includes('300')) return '300+'
  return 'other'
}
export const JOB = [['private', 'Private employee'], ['govt', 'Government employee'], ['business', 'Self-employed or business owner'],
  ['daily', 'Daily wages'], ['retired', 'Retired'], ['home', 'Homemaker'], ['unemployed', 'Unemployed'], ['student', 'Student'], ['other', 'Other']]
export function jobBand(raw) {
  const s = lc(raw)
  if (s.includes('private')) return 'private'
  if (s.includes('govern') || s.includes('govt') || s.includes('civil')) return 'govt'
  if (s.includes('business') || s.includes('self')) return 'business'
  if (s.includes('daily') || s.includes('wage') || s.includes('waiger')) return 'daily'
  if (s.includes('retire')) return 'retired'
  if (s.includes('house') || s.includes('home')) return 'home'
  if (s.replace(/\s/g, '').includes('unemploy')) return 'unemployed'
  if (s.includes('student')) return 'student'
  return 'other'
}
const HBA1C = [['lt57', '<5.7%'], ['57', '5.7–<6.5%'], ['65', '6.5–7.0%'], ['7', '>7–8%'], ['8', '>8–9%'], ['9', '>9–10%'], ['10', '>10%']]
function hba1cBand(raw) {
  const v = Number.parseFloat(String(raw || '').replace(/[^\d.]/g, ''))
  if (!Number.isFinite(v)) return 'other'
  return v < 5.7 ? 'lt57' : v < 6.5 ? '57' : v <= 7 ? '65' : v <= 8 ? '7' : v <= 9 ? '8' : v <= 10 ? '9' : '10'
}
// State from the saved location: any Tamil Nadu district / Chennai area → Tamil Nadu;
// a few other states' cities and names as typed in the call form.
const STATE_HINTS = [
  [/bangal|bengal|karnataka|mysore|mysuru/, 'Karnataka'], [/kerala|kochi|cochin|trivandrum|thiruvananthapuram|palakkad/, 'Kerala'],
  [/pondi|puduch/, 'Puducherry'], [/hyderabad|telangana/, 'Telangana'], [/andhra|tirupati|chittoor|nellore|vijayawada/, 'Andhra Pradesh'],
  [/mumbai|maharas|pune/, 'Maharashtra'], [/delhi/, 'Delhi'], [/andaman/, 'Andaman & Nicobar'],
]
function stateOf(raw) {
  if (classifyLocation(raw).district !== 'Others') return 'Tamil Nadu'
  const s = lc(raw)
  return STATE_HINTS.find(([rx]) => rx.test(s))?.[1] || 'Not clear'
}
// raw [[value, n]] → bands [{ key, label, n, values }] in `order` (empty bands kept
// for fixed scales, dropped for open lists).
function group(pairs, bandOf, order, { keepEmpty = true } = {}) {
  const m = new Map((order || []).map(([k, label]) => [k, { key: k, label, n: 0, values: [] }]))
  for (const [raw, n] of pairs || []) {
    const k = bandOf(raw)
    if (!m.has(k)) m.set(k, { key: k, label: k === 'other' ? 'Other' : k, n: 0, values: [] })
    const b = m.get(k); b.n += n; b.values.push(raw)
  }
  const out = [...m.values()]
  return keepEmpty ? out.filter((b) => b.n > 0 || b.key !== 'other') : out.filter((b) => b.n > 0)
}
function buildCards(data) {
  const total = data?.total || 0
  const f = data?.fields || {}
  const sum = (bands) => bands.reduce((a, b) => a + b.n, 0)
  const card = (o) => { const answered = sum(o.bands); return { total, answered, missing: Math.max(0, (o.base ?? total) - answered), ...o } }
  const loc = f.location || []
  const districts = group(loc.filter(([raw]) => classifyLocation(raw).district !== 'Others'), (raw) => classifyLocation(raw).district, null, { keepEmpty: false })
    .map((b) => ({ ...b, label: b.key })).sort((a, b) => b.n - a.n)
  const states = group(loc, stateOf, null, { keepEmpty: false }).map((b) => ({ ...b, label: b.key }))
    .sort((a, b) => (a.key === 'Not clear') - (b.key === 'Not clear') || b.n - a.n)
  const tn = states.find((s) => s.key === 'Tamil Nadu')?.n || 0
  const g = group(f.gender, genderBand, GENDER)
  const male = g.find((b) => b.key === 'male')?.n || 0
  const gAns = sum(g)
  return [
    card({ id: 'age', field: 'age', title: 'Age', sub: 'Years of age', kind: 'cols', bands: group(f.age, ageBand, AGE) }),
    card({ id: 'gender', field: 'gender', title: 'Gender', sub: 'Reported gender', kind: 'gender', bands: g,
      note: gAns ? `${PCT(male, gAns)} male among ${NUM(gAns)} who answered.` : '' }),
    card({ id: 'job', field: 'profession', title: 'Occupation', sub: 'Reported work status', kind: 'rows', bands: group(f.profession, jobBand, JOB) }),
    card({ id: 'sugar', field: 'sugar', title: 'Blood Sugar', sub: 'Reading bands · mg/dL', kind: 'cols', bands: group(f.sugar, sugarBand, SUGAR) }),
    card({ id: 'hba1c', field: 'hba1c', title: 'HbA1c', sub: 'Recorded value bands', kind: 'rows', bands: group(f.hba1c, hba1cBand, HBA1C),
      empty: 'No HbA1c recorded yet — the cards fill in once setters save it on the call form.' }),
    card({ id: 'districts', field: 'location', title: 'Tamil Nadu Districts', sub: 'Tamil Nadu records only · Chennai areas count as Chennai',
      kind: 'rows', bands: districts, base: tn, top: 6, noMissingRow: true }),
    card({ id: 'states', field: 'location', title: 'States', sub: 'From the saved location', kind: 'rows', bands: states, top: 6 }),
  ]
}

// Audience insights: which leads the cards describe — all, or one card's bucket.
const AUDIENCE = [
  { value: '', label: 'All' }, { value: 'notbooked', label: 'Not Booked' }, { value: 'booked', label: 'Booked' },
  { value: 'showed', label: 'Show Up' }, { value: 'no_show', label: 'Not Show Up' },
]
// Sales → Health Coach reuses these cards for its coaches (kind="hc").
export const HC_AUDIENCE = [
  { value: '', label: 'All' }, { value: 'converted', label: 'Converted' },
  { value: 'not_converted', label: 'Not Converted' }, { value: 'follow_up', label: 'Follow up' },
]
// Sales Board: the setter options plus Converted / Not Converted (2026-11-15).
export const BOARD_AUDIENCE = [
  ...AUDIENCE, { value: 'converted', label: 'Converted' }, { value: 'not_converted', label: 'Not Converted' },
]
export function Demographics({ ids, from = '', to = '', kind = '', options = null, storageKey = '', board = null }) {
  const hc = kind === 'hc'
  const audience = options || (hc ? HC_AUDIENCE : AUDIENCE)
  const [status, setStatus] = usePersistentState(storageKey || (hc ? 'sc-audience' : 'ss-audience'), '')
  const [data, setData] = useState(null)
  const [err, setErr] = useState('')
  const [detail, setDetail] = useState(null)   // { card, band }
  const key = ids.join(',')
  // Sales Board: the cards follow the Board's own date rules and picks (2026-11-20).
  const boardKey = board ? JSON.stringify(board) : ''
  const boardObj = useMemo(() => (boardKey ? JSON.parse(boardKey) : null), [boardKey])
  useEffect(() => {
    let live = true
    setData(null); setErr('')
    adminApi.setterDemographics(key, status, { from, to, kind, board: boardObj })
      .then((d) => { if (live) setData(d) })
      .catch((e) => { if (live) { setData({ total: 0, fields: {} }); setErr(e.message || 'Could not load.') } })
    return () => { live = false }
  }, [key, status, from, to, kind, boardObj])
  const cards = useMemo(() => (data ? buildCards(data) : []), [data])
  return (
    <div className="ssd">
      <div className="ss-insights-head">
        <h3>Audience insights</h3>
        <SegToggle value={audience.some((a) => a.value === status) ? status : ''} onChange={setStatus} title="Which leads" options={audience} />
      </div>
      {err && <p className="reg-error">{err}</p>}
      {!data ? <div className="ssd-loading"><Loader inline /></div> : (
        <div className="ssd-grid">
          {cards.map((c) => <DemoCard key={c.id} card={c} onDetails={(band) => setDetail({ card: c, band })} />)}
        </div>
      )}
      {detail && <DemoDetails ids={key} status={status} from={from} to={to} kind={kind} board={boardObj} card={detail.card} band={detail.band} onClose={() => setDetail(null)} />}
    </div>
  )
}

function DemoCard({ card, onDetails }) {
  const [all, setAll] = useState(false)
  const { bands, total, answered, missing } = card
  const base = card.base ?? total
  const colored = bands.map((b, i) => ({ ...b, tone: PALETTE[i % PALETTE.length] }))
  const showMissing = !card.noMissingRow && missing > 0
  const rows = [...colored, ...(showMissing ? [{ key: '__missing', label: 'Not answered', n: missing, tone: 'none', missing: true }] : [])]
  const long = card.top && colored.length > card.top
  const visible = long && !all ? [...colored.slice(0, card.top), ...(showMissing ? [rows[rows.length - 1]] : [])] : rows
  const max = Math.max(1, ...rows.map((r) => r.n))
  const pick = (b) => onDetails(b.missing ? { key: '__missing', label: 'Not answered', missing: true } : b)
  return (
    <article className={`ssd-card ssd-card--${card.kind}`}>
      <header className="ssd-head">
        <div>
          <h3>{card.title}</h3>
          <p>{card.sub}</p>
        </div>
        <button type="button" className="ssd-link" onClick={() => onDetails(null)}>Details <span aria-hidden="true">↗</span></button>
      </header>
      {!answered && card.empty ? <div className="ssd-empty">{card.empty}</div>
        : card.kind === 'cols' ? (
          <div className="ssd-cols" style={{ '--n': rows.length }}>
            {rows.map((b) => (
              <button type="button" key={b.key} className={`ssd-col is-${b.tone}`} onClick={() => pick(b)} title={`${b.label}: ${NUM(b.n)} — show the leads`}>
                <span className="ssd-col-track">
                  <span className="ssd-col-val">{NUM(b.n)}</span>
                  <i style={{ height: `${Math.max(b.n ? 4 : 1.5, (b.n / max) * 82)}%` }} />
                </span>
                <span className="ssd-col-lab">{b.label}</span>
                <span className="ssd-col-pct">{PCT(b.n, base)}</span>
              </button>
            ))}
          </div>
        ) : card.kind === 'gender' ? (
          <div className="ssd-gender">
            <div className="ssd-stack" aria-hidden="true">
              {rows.filter((b) => b.n).map((b) => <i key={b.key} className={`is-${b.key === '__missing' ? 'none' : b.key}`} style={{ flexGrow: b.n }} />)}
            </div>
            <ul className="ssd-legend">
              {rows.map((b) => (
                <li key={b.key}>
                  <button type="button" onClick={() => pick(b)}>
                    <i className={`is-${b.key === '__missing' ? 'none' : b.key}`} /><span>{b.label}</span>
                    <b>{NUM(b.n)}</b><em>{PCT(b.n, base)}</em>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ) : (
          <div className="ssd-rows">
            {visible.map((b) => (
              <button type="button" key={b.key} className={`ssd-row is-${b.tone}`} onClick={() => pick(b)} title={`${b.label} — show the leads`}>
                <span className="ssd-row-lab">{b.label}</span>
                <span className="ssd-row-track"><i style={{ width: `${b.n ? Math.max(1.5, (b.n / max) * 100) : 0}%` }} /></span>
                <b>{NUM(b.n)}</b><em>{PCT(b.n, base)}</em>
              </button>
            ))}
            {!rows.length && <div className="ssd-empty">No answers yet.</div>}
          </div>
        )}
      <footer className="ssd-foot">
        <span>{NUM(answered)} of {NUM(base)} answered</span>
        {!card.noMissingRow && <span>Not answered <b>{NUM(missing)}</b></span>}
        {long && <button type="button" className="ssd-link ssd-more" onClick={() => setAll((v) => !v)}>{all ? 'Show less' : 'Show all'}</button>}
      </footer>
      {card.note && <p className="ssd-note">{card.note}</p>}
    </article>
  )
}

// Details ↗ / a click on a band: every band of the card on the left, the leads
// behind the picked one on the right (name, phone, setter, saved answer).
function DemoDetails({ ids, status = '', from = '', to = '', kind = '', board = null, card, band, onClose }) {
  const max = Math.max(0, ...card.bands.map((b) => b.n))
  const opts = [
    ...card.bands.filter((b) => b.n > 0),
    ...(!card.noMissingRow && card.missing > 0 ? [{ key: '__missing', label: 'Not answered', n: card.missing, missing: true }] : []),
  ]
  const [cur, setCur] = useState(() => (band && opts.find((o) => o.key === band.key)) || opts.find((o) => o.n === max) || opts[0] || null)
  const [res, setRes] = useState(null)
  const [more, setMore] = useState(false)
  const fetchPage = useCallback((offset) => adminApi.setterDemographicLeads(ids, card.field,
    cur?.missing ? { missing: true, offset, status, from, to, kind, board } : { values: cur?.values || [], offset, status, from, to, kind, board }), [ids, card.field, cur, status, from, to, kind, board])
  useEffect(() => {
    if (!cur) return undefined
    let live = true
    setRes(null)
    fetchPage(0).then((d) => { if (live) setRes(d) }).catch(() => { if (live) setRes({ total: 0, rows: [] }) })
    return () => { live = false }
  }, [cur, fetchPage])
  useEffect(() => {
    const k = (e) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [onClose])
  const loadMore = async () => {
    setMore(true)
    try { const d = await fetchPage(res.rows.length); setRes((r) => ({ ...r, rows: [...r.rows, ...(d.rows || [])] })) } catch { /* keep what we have */ }
    setMore(false)
  }
  return createPortal((
    <div className="adm-overlay ssd-modal-back" onClick={onClose}>
      <div className="ssd-modal" role="dialog" aria-label={`${card.title} details`} onClick={(e) => e.stopPropagation()}>
        <header className="ssd-modal-head">
          <div><h3>{card.title}</h3><p>{NUM(card.answered)} of {NUM(card.base ?? card.total)} answered</p></div>
          <button type="button" className="vx-calpop-x" aria-label="Close" onClick={onClose}>
            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12" /></svg>
          </button>
        </header>
        <div className="ssd-modal-body">
          <nav className="ssd-bands" aria-label="Bands">
            {opts.map((o) => (
              <button type="button" key={o.key} className={cur?.key === o.key ? 'is-on' : ''} onClick={() => setCur(o)}>
                <span>{o.label}</span><b>{NUM(o.n)}</b>
              </button>
            ))}
            {!opts.length && <p className="ssd-empty">No answers yet.</p>}
          </nav>
          <div className="ssd-leads">
            {!cur ? null : res === null ? <div className="ssd-loading"><Loader inline /></div> : (
              <>
                <div className="ssd-leads-cap">{cur.label} · {NUM(res.total)} lead{res.total === 1 ? '' : 's'}</div>
                <div className="set-table-wrap">
                  <table className="set-table ssd-table">
                    <thead><tr><th>#</th><th>Name</th><th>Phone</th><th>{kind === 'hc' ? 'Health Coach' : 'Setter'}</th>{!cur.missing && <th>Saved answer</th>}<th>Registered</th></tr></thead>
                    <tbody>
                      {res.rows.map((r, i) => (
                        <tr key={r.phone}>
                          <td className="set-num">{i + 1}</td><td><b>{r.name || '—'}</b></td><td>{r.phone}</td>
                          <td>{r.setter_name || '—'}</td>{!cur.missing && <td>{r.value || '—'}</td>}<td className="set-reg">{setDT(r.registered_at)}</td>
                        </tr>
                      ))}
                      {!res.rows.length && <tr><td colSpan={6} className="adm-empty">No leads.</td></tr>}
                    </tbody>
                  </table>
                </div>
                {res.rows.length < res.total && (
                  <button type="button" className="adm-btn adm-btn-ghost ssd-loadmore" disabled={more} onClick={loadMore}>
                    {more ? 'Loading…' : `Load more (${NUM(res.total - res.rows.length)} left)`}
                  </button>
                )}
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  ), document.body)
}
