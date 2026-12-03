// Health-coach insight block for Sales → Sales Board (SalesBoardInsights.jsx):
// HC insights (today's follow-ups, partials, appointments, conversions per
// coach). It came from the admin's Sales → Health Coach page, which was removed
// completely (the user's call, 2026-11-15); only what the board uses is kept.
import { useEffect, useMemo, useState } from 'react'
import Loader from './Loader.jsx'
import { adminApi } from './adminApi.js'
import CardLeadsDrawer from './CardLeadsDrawer.jsx'
import { SegToggle, EfficiencyList, usePersistentState, HC_LEAF_ICO, calYmd, payDateYmd } from './Admin.jsx'
import './sales-setter.css'
const NUM = (v) => Number(v || 0).toLocaleString('en-IN')
const ymdOf = (iso) => { const d = iso ? new Date(iso) : null; return d && !Number.isNaN(d.getTime()) ? calYmd(d) : '' }

// ---------- HC insights ----------
// Each card counts rows by their own date inside the board's date range.
const TODAY_THEME = { followups: 'amber', partials: 'red', appts: 'green', conversions: 'blue' }
const CARD_NAMES = [
  { key: 'followups', name: 'Follow-ups' }, { key: 'partials', name: 'Partial Payments' },
  { key: 'appts', name: 'Appointments' }, { key: 'conversions', name: 'Conversions' },
]
// One row → which card dates it carries (the coach's own dashboard rules).
function cardDays(r) {
  const done = String(r.hc_status || '').toLowerCase() === 'done'
  const paid = String(r.hc_data?.status || '').toLowerCase() === 'paid'
  return {
    followups: ymdOf(r.hc_data?.followup_date),
    partials: ymdOf(r.hc_data?.partial_followup),
    appts: done ? '' : (ymdOf(r.appt_at) || (r.slot_date ? String(r.slot_date).slice(0, 10) : '')),
    conversions: done && paid ? payDateYmd(r.hc_data?.payment_date) : '',
  }
}
const inRange = (day, from, to) => Boolean(day) && (!from || day >= from) && (!to || day <= to)

// HC insights — the four cards (or one table row per coach) for the given
// coaches and dates. Shared with Sales Board (SalesBoardInsights.jsx).
export function HcInsights({ api, coaches = [], from = '', to = '', viewKey = 'sc-insights-view', board = null }) {
  const [view, setView] = usePersistentState(viewKey, 'cards')
  const [rows, setRows] = useState(null)
  useEffect(() => {
    let live = true
    const load = () => api.hcAppointments().then((d) => { if (live) setRows(Array.isArray(d) ? d : []) }).catch(() => { if (live) setRows((r) => r || []) })
    load()
    const t = setInterval(load, 60 * 1000)
    return () => { live = false; clearInterval(t) }
  }, [api])
  // On the Sales Board, Conversions are the Board's OWN converted list (the user's
  // call, 2026-11-20: one number everywhere) — payment date, admin-approved, and the
  // Board's Level / Paid-Free / funnel picks. null = not loaded / not on the Board,
  // then the coach rule below is used.
  const boardKey = board ? JSON.stringify(board) : ''
  const [convList, setConvList] = useState(null)
  useEffect(() => {
    if (!boardKey) { setConvList(null); return undefined }
    let live = true
    const b = JSON.parse(boardKey)
    const load = () => adminApi.salesDashboardLeads({ funnel: b.funnel || 'all', from, to, card: 'conversion', level: b.level || [], basis: b.basis || '', pay: b.pay || '' })
      .then((d) => { if (live) setConvList(Array.isArray(d?.leads) ? d.leads : null) })
      .catch(() => { if (live) setConvList(null) })
    load()
    const t = setInterval(load, 60 * 1000)
    return () => { live = false; clearInterval(t) }
  }, [boardKey, from, to])
  // The Board's converted people as coach rows (the coach's own row when it has one).
  const convRows = useMemo(() => {
    if (!convList) return null
    const byPhone = new Map((rows || []).map((r) => [r.phone, r]))
    return convList.map((l) => byPhone.get(l.phone) || { ...l, coach_name: l.hc_name || '' })
  }, [convList, rows])
  // Counts per coach name (rows carry coach_name), plus the total.
  const per = useMemo(() => {
    const out = { __all: { followups: 0, partials: 0, appts: 0, conversions: 0 } }
    for (const r of rows || []) {
      const days = cardDays(r)
      const who = r.coach_name || ''
      out[who] = out[who] || { followups: 0, partials: 0, appts: 0, conversions: 0 }
      for (const c of CARD_NAMES) {
        if (c.key === 'conversions' && convRows) continue
        if (inRange(days[c.key], from, to)) { out[who][c.key] += 1; out.__all[c.key] += 1 }
      }
    }
    for (const r of convRows || []) {
      const who = r.coach_name || ''
      out[who] = out[who] || { followups: 0, partials: 0, appts: 0, conversions: 0 }
      out[who].conversions += 1; out.__all.conversions += 1
    }
    return out
  }, [rows, convRows, from, to])
  const today = calYmd(new Date())
  const prefix = from === today && to === today ? 'Today’s ' : ''
  // A clicked card → the rows behind its number, in the side panel (no Move here).
  const [openCard, setOpenCard] = useState(null) // { key, name }
  const cardRows = useMemo(() => {
    if (!openCard) return []
    if (openCard.key === 'conversions' && convRows) return convRows
    return (rows || []).filter((r) => inRange(cardDays(r)[openCard.key], from, to))
  }, [openCard, rows, convRows, from, to])
  const loadCard = useMemo(() => () => Promise.resolve({ rows: cardRows, total: cardRows.length }), [cardRows])
  return (
    <>
        <div className="ss-insights-head ss-insights-head--near">
          <h3>HC insights</h3>
          <SegToggle value={view} onChange={setView} title="HC insights view"
            options={[{ value: 'cards', label: 'Cards' }, { value: 'list', label: 'List' }, { value: 'efficiency', label: 'Efficiency' }]} />
        </div>
        {view === 'efficiency' ? <EfficiencyList kind="hc" ids={coaches.map((c) => String(c.id))} from={from} to={to} />
          : view === 'list' ? (
          rows === null ? <div className="ss-insights-empty"><Loader inline /></div> : (
            <div className="set-card ss-insights-card">
              <div className="set-table-wrap">
                <table className="set-table ss-insights-table">
                  <thead><tr><th>#</th><th>Health Coach</th>{CARD_NAMES.map((c) => <th key={c.key}>{prefix}{c.name}</th>)}</tr></thead>
                  <tbody>
                    {coaches.map((c, i) => (
                      <tr key={c.id}>
                        <td>{i + 1}</td>
                        <td className="ss-insights-name">{c.name}</td>
                        {CARD_NAMES.map((k) => <td key={k.key} className="ss-insights-num">{NUM(per[c.name]?.[k.key])}</td>)}
                      </tr>
                    ))}
                  </tbody>
                  {coaches.length > 1 && (
                    <tfoot>
                      <tr><td /><td className="ss-insights-name">Total</td>{CARD_NAMES.map((k) => <td key={k.key} className="ss-insights-num">{NUM(per.__all[k.key])}</td>)}</tr>
                    </tfoot>
                  )}
                </table>
              </div>
            </div>
          )
        ) : (
          <div className="sdc-grid sdc-grid--4">
            {CARD_NAMES.map((c) => (
              <div className={`sdc sdc--${TODAY_THEME[c.key]} sdc--click`} key={c.key} role="button" tabIndex={0}
                onClick={() => setOpenCard(c)} onKeyDown={(e) => { if (e.key === 'Enter') setOpenCard(c) }}>
                <span className="sdc-icon">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{HC_LEAF_ICO[c.key]}</svg>
                </span>
                <div className="sdc-title">{prefix}{c.name}</div>
                <div className="sdc-num">{rows === null ? '…' : String(per.__all[c.key]).padStart(2, '0')}</div>
              </div>
            ))}
          </div>
        )}
        {openCard && (
          <CardLeadsDrawer kind="hc" title={`${prefix}${openCard.name}`} theme={TODAY_THEME[openCard.key]} load={loadCard}
            hcStatusCols={openCard.key !== 'appts'} onClose={() => setOpenCard(null)} />
        )}
    </>
  )
}
