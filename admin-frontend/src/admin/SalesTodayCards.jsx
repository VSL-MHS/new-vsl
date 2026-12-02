// Sales Board → six cards above the funnel (the user's call, 2026-11-22).
// Always TODAY (India time), whatever dates the board shows; they follow only the
// board's funnel pick.
//   Today appointments · Consultation done · Converted today — /sales-dashboard for
//     today on the activity basis, so they are the funnel's own numbers; a click
//     lists the same leads through the board's drill-down (openList from Admin.jsx).
//   Live now · Follow-up overdue · Appointments overdue — /sales-today-extras, as of
//     now; a click opens the list here. Live now refreshes every 20 s.
import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { adminApi } from './adminApi.js'
import './sales-today.css'

const NUM = (v) => (v == null ? '—' : Number(v).toLocaleString('en-IN'))
const INR = (v) => (v ? `₹${Math.round(Number(v)).toLocaleString('en-IN')}` : '')
const todayIst = () => new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10)
const ago = (ms) => {
  const m = Math.max(0, Math.round(ms / 60000))
  return m < 1 ? 'just now' : m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`
}
const late = (due, now) => {
  const h = (now - new Date(due).getTime()) / 3600000
  return h < 1 ? `${Math.max(1, Math.round(h * 60))} min` : h < 48 ? `${Math.round(h)} h` : `${Math.round(h / 24)} days`
}

const Ico = ({ d }) => (
  <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{d}</svg>
)
const ICONS = {
  appt: <Ico d={<><rect x="3" y="5" width="18" height="16" rx="2" /><path d="M16 3v4M8 3v4M3 10h18" /></>} />,
  consult: <Ico d={<><circle cx="12" cy="8" r="4" /><path d="M4 21c1.5-4 4.5-6 8-6s6.5 2 8 6" /></>} />,
  live: <Ico d={<><circle cx="12" cy="12" r="3" /><path d="M5.6 5.6a9 9 0 0 0 0 12.8M18.4 5.6a9 9 0 0 1 0 12.8" /></>} />,
  conv: <Ico d={<path d="M20 6 9 17l-5-5" />} />,
  follow: <Ico d={<><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>} />,
  overdue: <Ico d={<><path d="M12 9v4M12 17h.01" /><path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z" /></>} />,
}

// The HC insights card look (shared .sdc tinted cards — the user's call,
// 2026-11-22): icon + title on the left, the number on the right; the detail
// line moved to the tooltip.
const SDC_TONE = { violet: 'purple', teal: 'teal', green: 'green', blue: 'blue', red: 'red', amber: 'amber' }
function Card({ tone, icon, label, value, sub, onClick, live = false }) {
  return (
    <button type="button" className={`sdc sdc--${SDC_TONE[tone] || tone} sdc--click stc-sdc ${live ? 'is-live' : ''}`}
      title={sub} onClick={onClick}>
      <span className="sdc-title">
        <span className="sdc-icon">{icon}</span>
        <span>{label}</span>
        {live && <span className="stc-dot" aria-hidden="true" />}
      </span>
      <span className="sdc-num">{value}</span>
    </button>
  )
}

function ListModal({ title, sub, cols, rows, empty, onClose }) {
  useEffect(() => {
    const k = (e) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [onClose])
  return createPortal((
    <div className="adm-overlay stc-back" onClick={onClose}>
      <div className="stc-modal" role="dialog" aria-label={title} onClick={(e) => e.stopPropagation()}>
        <header className="stc-modal-head">
          <div><h3>{title}</h3>{sub && <p>{sub}</p>}</div>
          <button type="button" className="stc-x" aria-label="Close" onClick={onClose}>
            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12" /></svg>
          </button>
        </header>
        <div className="stc-modal-body">
          {rows.length ? (
            <table className="stc-table">
              <thead><tr><th>#</th>{cols.map((c) => <th key={c[0]}>{c[0]}</th>)}</tr></thead>
              <tbody>
                {rows.map((r, i) => (
                  <tr key={`${r.phone || ''}-${i}`}><td className="stc-n">{i + 1}</td>{cols.map((c) => <td key={c[0]}>{c[1](r) ?? '—'}</td>)}</tr>
                ))}
              </tbody>
            </table>
          ) : <p className="stc-empty">{empty}</p>}
        </div>
      </div>
    </div>
  ), document.body)
}

export default function SalesTodayCards({ funnel = 'all', openList }) {
  const [today, setToday] = useState(null)   // funnelToggle for today
  const [extra, setExtra] = useState(null)   // { now, live, followups, appts }
  const [open, setOpen] = useState(null)     // 'live' | 'follow' | 'overdue'
  const day = todayIst()

  useEffect(() => {
    let alive = true
    const load = () => adminApi.salesDashboard({ funnel, from: todayIst(), to: todayIst(), batch: 'all', basis: 'activity' })
      .then((d) => { if (alive) setToday(d?.funnelToggle || {}) }).catch(() => { if (alive) setToday({}) })
    load()
    const t = setInterval(load, 60000)
    return () => { alive = false; clearInterval(t) }
  }, [funnel])
  useEffect(() => {
    let alive = true
    const load = () => adminApi.salesTodayExtras({ funnel })
      .then((d) => { if (alive) setExtra(d) }).catch(() => { if (alive) setExtra((x) => x || { now: Date.now(), live: [], followups: [], appts: [] }) })
    load()
    const t = setInterval(() => { if (!document.hidden) load() }, 20000)
    return () => { alive = false; clearInterval(t) }
  }, [funnel])

  const stage = (title, card) => () => openList?.(title, () => adminApi.salesDashboardLeads({ funnel, from: day, to: day, card, basis: 'activity' }))
  const t = today || null
  const x = extra || null
  const now = x?.now || Date.now()
  const dayLabel = new Date(`${day}T00:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })

  return (
    // One card around the six (the user's call, 2026-12-02), with a note that the board's
    // date filter doesn't change them — they are always today (the funnel pick still does).
    <section className="stc-box" aria-label="Today at a glance">
    <p className="stc-note">Date filter does not apply to these cards — always today</p>
    <div className="stc">
      <Card tone="violet" icon={ICONS.appt} label="Today appointments" value={t ? NUM(t.apptFixed) : '…'}
        sub={`Fixed on ${dayLabel}`} onClick={stage('Today appointments', 'apptFixed')} />
      <Card tone="teal" icon={ICONS.consult} label="Consultation done" value={t ? NUM(t.consultDone) : '…'}
        sub={`Consulted on ${dayLabel}`} onClick={stage('Consultation done today', 'consultDone')} />
      <Card tone="green" icon={ICONS.live} label="Live now" value={x ? NUM(x.live.length) : '…'} live={Boolean(x?.live.length)}
        sub={x?.live.length ? `Coach${x.live.length === 1 ? '' : 'es'} in a 1:1 form` : 'No 1:1 form open'} onClick={() => setOpen('live')} />
      <Card tone="blue" icon={ICONS.conv} label="Converted today" value={t ? NUM(t.converted) : '…'}
        sub={t?.revenue ? `Paid on ${dayLabel} · ${INR(t.revenue)}` : `Paid on ${dayLabel}`} onClick={stage('Converted today', 'conversion')} />
      <Card tone="red" icon={ICONS.follow} label="Follow‑up overdue" value={x ? NUM(x.followups.length) : '…'}
        sub="Coach follow-ups late, still untouched" onClick={() => setOpen('follow')} />
      <Card tone="amber" icon={ICONS.overdue} label="Appointments overdue" value={x ? NUM(x.appts.length) : '…'}
        sub="Time passed, no outcome" onClick={() => setOpen('overdue')} />

      {open === 'live' && x && (
        <ListModal title={`Live now · ${x.live.length} coach${x.live.length === 1 ? '' : 'es'}`} sub="Health coaches with a lead's 1:1 form open · updates every 20 seconds"
          rows={x.live} empty="No health coach has a 1:1 form open right now." onClose={() => setOpen(null)}
          cols={[['Health coach', (r) => <b className="stc-live-name">{r.coach}</b>], ['Lead', (r) => r.name], ['Phone', (r) => r.phone],
            ['Setter', (r) => r.setter], ['Appointment', (r) => r.appt], ['Open for', (r) => ago(now - r.since)]]} />
      )}
      {open === 'follow' && x && (
        <ListModal title={`Follow-up overdue · ${NUM(x.followups.length)}`} sub="Follow-up date passed and nothing done on the lead since · newest first"
          rows={x.followups} empty="No follow-up is overdue." onClose={() => setOpen(null)}
          cols={[['Lead', (r) => <b>{r.name}</b>], ['Phone', (r) => r.phone], ['Health coach', (r) => r.coach], ['Type', (r) => r.kind],
            ['Due', (r) => r.due_label], ['Late by', (r) => late(r.due, now)]]} />
      )}
      {open === 'overdue' && x && (
        <ListModal title={`Appointments overdue · ${NUM(x.appts.length)}`} sub="Booked 1:1s whose time has passed with nothing done since · newest first"
          rows={x.appts} empty="No appointment is overdue." onClose={() => setOpen(null)}
          cols={[['Lead', (r) => <b>{r.name}</b>], ['Phone', (r) => r.phone], ['Setter', (r) => r.setter], ['Health coach', (r) => r.coach || 'No coach yet'],
            ['Appointment', (r) => r.due_label], ['Late by', (r) => late(r.due, now)]]} />
      )}
    </div>
    </section>
  )
}
