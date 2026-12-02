import Select from './Select.jsx'
import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { adminApi } from './adminApi.js'
import TimeRangePicker from './TimeRangePicker.jsx'

// User-buildable bar-chart cards on the Sales Dashboard. Each card: pick ONE
// X-axis topic (a demographic field — its subtopics become the bars) and ONE
// Y-axis subtopic FROM A DIFFERENT TOPIC (a cross-filter — e.g. X=Gender,
// Y=Profession:Business → bars are Male/Female/Others, each counting only
// leads who are ALSO in the Business profession). Scoped by the dashboard's
// own funnel/date/batch/payment/Mega-Filter context. Cards persist in
// localStorage (per browser) so they survive a reload.

// Status is ALSO a pickable X/Y topic here, on top of being the separate,
// always-available scoping dropdown on every card (see the "additional
// filter" comment on ChartCard below) — the dropdown is a quick one-value
// narrow, while picking Status here breaks the chart down by every stage.
const TOPICS = [
  { key: 'status', label: 'Status' },
  { key: 'age', label: 'Age' },
  { key: 'gender', label: 'Gender' },
  { key: 'sugar', label: 'Sugar Level' },
  { key: 'professional', label: 'Profession' },
  { key: 'location', label: 'Location' },
]
// Every bar (whatever the X topic) renders in this one flat colour — unless
// Compare mode is on, in which case each compared subtopic gets its own
// colour from this palette (used for both clustered bars and multi-lines).
const SINGLE_BAR_COLOR = '#7c3aed'
const COMPARE_COLORS = ['#7c3aed', '#0d9488', '#e11d48', '#b45309', '#4338ca', '#0e7490', '#65a30d', '#db2777']
// Status keeps its fixed funnel-progression order instead of the generic
// count-sorted order used by every other topic.
const STATUS_ORDER = ['DNP', 'JUNK', 'CALLBACK', 'CONSULT', 'CONVERTED']
const STATUS_LABELS = { DNP: 'DNP', JUNK: 'Junk', CALLBACK: 'Callback', CONSULT: 'Consult', CONVERTED: 'Converted' }
// The card header's additional scoping dropdown — same payment-state slices
// as the dashboard's own funnel filter — instead of a funnel-stage filter.
// 2026-11-19: two groups — Paid leads / Free leads (payment failed + order
// created). Charts saved earlier with one of the old three states read as the
// group it belongs to (cardPay).
const PAY_OPTS = [
  { value: 'paidLeads', label: 'Paid leads' },
  { value: 'freeLeads', label: 'Free leads' },
]
const OLD_PAY = { paySuccess: 'paidLeads', payFailed: 'freeLeads', orderCreated: 'freeLeads' }
const cardPay = (v) => OLD_PAY[v] || v || ''
// One light tint per topic, so each Y-axis group card reads as its own colour
// instead of all six looking the same.
const TOPIC_COLORS = {
  status: { bg: '#f5f0ff', border: '#ddd0fb', head: '#6d28d9' },
  age: { bg: '#effaf7', border: '#c8ece2', head: '#0d9488' },
  gender: { bg: '#fef1f4', border: '#f8cddc', head: '#be123c' },
  sugar: { bg: '#fef8ee', border: '#f6e0b8', head: '#b45309' },
  professional: { bg: '#f0f1fd', border: '#d3d6f7', head: '#4338ca' },
  location: { bg: '#eefbfc', border: '#c3ecf0', head: '#0e7490' },
}
const STORE_KEY = 'sd-custom-charts'

const loadCards = () => { try { return JSON.parse(localStorage.getItem(STORE_KEY) || '[]') } catch { return [] } }
const saveCards = (cards) => { try { localStorage.setItem(STORE_KEY, JSON.stringify(cards)) } catch { /* full/blocked */ } }

// Catmull-Rom → cubic-Bézier smoothing for the line/graph view, so the curve
// eases through each point instead of joining them with straight segments.
function smoothPath(pts) {
  if (pts.length < 2) return ''
  if (pts.length === 2) return `M ${pts[0].x},${pts[0].y} L ${pts[1].x},${pts[1].y}`
  let d = `M ${pts[0].x},${pts[0].y}`
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i - 1] || pts[i]
    const p1 = pts[i]
    const p2 = pts[i + 1]
    const p3 = pts[i + 2] || p2
    const c1x = p1.x + (p2.x - p0.x) / 6
    const c1y = p1.y + (p2.y - p0.y) / 6
    const c2x = p2.x - (p3.x - p1.x) / 6
    const c2y = p2.y - (p3.y - p1.y) / 6
    d += ` C ${c1x},${c1y} ${c2x},${c2y} ${p2.x},${p2.y}`
  }
  return d
}

// The big centered picker modal — X axis (topics) on the right, Y axis
// (every subtopic of every OTHER topic, searchable) on the left. Picking an
// X topic disables that topic's own Y-axis subtopics (and vice versa), since
// filtering a topic by its own value would be meaningless.
function PickerModal({ draft, opts, onChange, onClose, onDone }) {
  const [q, setQ] = useState('')
  // Accordion: at most one topic card is maximised at a time — expanding one
  // auto-minimises whatever was open. Starts on the already-picked Y topic
  // (if any), otherwise all cards start minimised.
  const [expanded, setExpanded] = useState(draft.yTopic || null)
  // Compare mode: multi-select several subtopics of ONE Y-axis topic (e.g.
  // Gender: Female + Male + Others) instead of picking just one — X stays
  // single-select always. Starts on if the draft already carries more than
  // one value (re-opening an existing compare card to edit it).
  const [compareOn, setCompareOn] = useState(Array.isArray(draft.yValue) && draft.yValue.length > 1)
  const yTopicOfSelectedX = draft.x
  const xDisabledFor = draft.yTopic // an X topic is disabled if it equals the picked Y subtopic's topic
  const yValues = Array.isArray(draft.yValue) ? draft.yValue : (draft.yValue ? [draft.yValue] : [])

  const toggleCompare = () => {
    setCompareOn((on) => {
      const turningOn = !on
      // Turning on: wrap the current single value into a 1-item array so it
      // stays selected. Turning off: collapse back to just the first pick.
      onChange({ ...draft, yValue: turningOn ? yValues : (yValues[0] || null) })
      return turningOn
    })
  }
  // Off: exactly the old single-select swap. On: toggles a value in/out of
  // the array, locked to whichever topic already has a pick (picking in a
  // different topic starts a fresh selection there instead of mixing topics).
  const pickValue = (topicKey, value) => {
    if (!compareOn) { onChange({ ...draft, yTopic: topicKey, yValue: value }); return }
    const current = draft.yTopic === topicKey ? yValues : []
    const next = current.includes(value) ? current.filter((v) => v !== value) : [...current, value]
    onChange({ ...draft, yTopic: next.length ? topicKey : null, yValue: next })
  }

  // Grouped by topic — one card per topic instead of one long mixed list, so
  // e.g. every Status option sits together under its own "STATUS" header.
  const ySections = useMemo(() => {
    const qq = q.trim().toLowerCase()
    return TOPICS.map((t) => {
      const items = (opts[t.key] || [])
        .map((v) => ({ topic: t.key, value: v, label: t.key === 'status' ? STATUS_LABELS[v] : v }))
        .filter((it) => !qq || it.label.toLowerCase().includes(qq))
      return { topic: t, items }
    }).filter((s) => s.items.length > 0)
  }, [opts, q])

  const canDone = draft.x && draft.yTopic && (compareOn ? yValues.length > 0 : draft.yValue)

  return createPortal((
    <div className="xchart-modal-back" onClick={onClose}>
      <div className="xchart-modal" onClick={(e) => e.stopPropagation()}>
        <div className="xchart-modal-head">
          <h3>Build a chart</h3>
          <button type="button" className="afdrawer-x" onClick={onClose} aria-label="Close">✕</button>
        </div>
        <div className="xchart-modal-body">
          <div className="xchart-modal-col">
            <div className="xchart-modal-lab-row">
              <div className="xchart-modal-lab">
                {compareOn ? 'Y AXIS — compare several subtopics (one topic)' : 'Y AXIS — filter by one subtopic'}
              </div>
              <button type="button" className={`xchart-compare-btn ${compareOn ? 'is-on' : ''}`} onClick={toggleCompare}>
                <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><path d="M8 3 4 7l4 4M4 7h13M16 21l4-4-4-4M20 17H7" /></svg>
                Compare
              </button>
            </div>
            <div className="mf-searchwrap" style={{ marginBottom: 10 }}>
              <input className="afdrawer-searchbox" placeholder="Search subtopics…" value={q}
                onChange={(e) => setQ(e.target.value)} />
              {q ? (
                <button type="button" className="mf-search-x" onClick={() => setQ('')} aria-label="Clear search">✕</button>
              ) : (
                <span className="mf-search-ico" aria-hidden="true"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><circle cx="11" cy="11" r="7" /><line x1="21" y1="21" x2="16.65" y2="16.65" /></svg></span>
              )}
            </div>
            <div className="xchart-modal-groups">
              {ySections.length === 0 && <div className="afdrawer-noopt">No matches.</div>}
              {ySections.map((s) => {
                // In Compare mode, once a topic has any value picked, every
                // OTHER topic locks — comparing must stay within one topic.
                const topicLocked = compareOn && draft.yTopic && yValues.length > 0 && draft.yTopic !== s.topic.key
                const disabled = s.topic.key === yTopicOfSelectedX || topicLocked
                const colors = TOPIC_COLORS[s.topic.key]
                // While searching, expand every card with a match so results
                // stay visible instead of hiding behind a minimised header.
                const isOpen = q.trim() ? true : expanded === s.topic.key
                return (
                  <div key={s.topic.key} data-topic={s.topic.key} className={`xchart-modal-group ${disabled ? 'is-disabled' : ''} ${isOpen ? 'is-open' : ''}`}
                    style={{ background: colors.bg, borderColor: colors.border }}>
                    <div className="xchart-modal-group-head" style={{ color: colors.head }}
                      title={disabled ? `Can't filter by ${s.topic.label} while it's the X axis` : ''}>
                      <span>{s.topic.label}</span>
                      <button type="button" className="xchart-modal-group-toggle"
                        style={{ color: colors.head }}
                        aria-label={isOpen ? `Minimise ${s.topic.label}` : `Maximise ${s.topic.label}`}
                        aria-expanded={isOpen}
                        onClick={() => setExpanded((e) => (e === s.topic.key ? null : s.topic.key))}>
                        <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><polyline points="6,9 12,15 18,9" /></svg>
                      </button>
                    </div>
                    {isOpen && (
                      <div className="xchart-modal-list">
                        {s.items.map((it) => {
                          const on = compareOn
                            ? (draft.yTopic === it.topic && yValues.includes(it.value))
                            : (draft.yTopic === it.topic && draft.yValue === it.value)
                          return (
                            <button key={`${it.topic}:${it.value}`} type="button" disabled={disabled}
                              className={`xchart-modal-opt ${on ? 'is-on' : ''} ${disabled ? 'is-disabled' : ''}`}
                              onClick={() => pickValue(it.topic, it.value)}>
                              {compareOn && <span className={`xchart-modal-opt-cb ${on ? 'is-on' : ''}`} aria-hidden="true" />}
                              <span className="xchart-modal-opt-val">{it.label}</span>
                              {on && !compareOn && <span className="afdrawer-opt-tick">✓</span>}
                            </button>
                          )
                        })}
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          </div>
          <div className="xchart-modal-col xchart-modal-col--x">
            <div className="xchart-modal-lab">X AXIS — one topic</div>
            <div className="xchart-modal-list">
              {TOPICS.map((t) => {
                const disabled = t.key === xDisabledFor
                const on = draft.x === t.key
                return (
                  <button key={t.key} type="button" disabled={disabled}
                    className={`xchart-modal-opt ${on ? 'is-on' : ''} ${disabled ? 'is-disabled' : ''}`}
                    title={disabled ? `Can't chart ${t.label} while it's the Y-axis filter` : ''}
                    onClick={() => onChange({ ...draft, x: t.key })}>
                    <span className="xchart-modal-opt-val">{t.label}</span>
                    {on && <span className="afdrawer-opt-tick">✓</span>}
                  </button>
                )
              })}
            </div>
          </div>
        </div>
        <div className="xchart-modal-foot">
          <button type="button" className="adm-btn adm-btn-ghost" onClick={onClose}>Cancel</button>
          <button type="button" className="mf-apply" disabled={!canDone} onClick={onDone}>Draw chart</button>
        </div>
      </div>
    </div>
  ), document.body)
}

function ChartCard({ card, context, opts, from, to, onEdit, onDelete, onChangePayFilter, onDateChange }) {
  const [data, setData] = useState(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [view, setView] = useState('bar') // 'bar' | 'line'
  const [hoverIdx, setHoverIdx] = useState(null)
  const ctxKey = JSON.stringify(context)
  // The line view's plot and its x-axis labels are two separately-scrollable
  // rows (so swiping the plot doesn't need a taller shared scroller) — keep
  // them in lockstep so the labels never drift out of alignment with the
  // points above them.
  const linePlotRef = useRef(null)
  const lineLabsRef = useRef(null)
  const syncScroll = (from_) => (e) => {
    const other = from_ === 'plot' ? lineLabsRef.current : linePlotRef.current
    if (other && other.scrollLeft !== e.target.scrollLeft) other.scrollLeft = e.target.scrollLeft
  }

  // Compare mode: card.yValue is an array of 2+ subtopics of the SAME
  // yTopic (picked in the modal) instead of a single value — one series per
  // value, each fetched separately so they come back broken down by X on
  // their own (not merged into one count).
  const yValues = Array.isArray(card.yValue) ? card.yValue : (card.yValue ? [card.yValue] : [])
  const compareMode = yValues.length > 1
  const yValuesKey = JSON.stringify(yValues)

  useEffect(() => {
    if (!card.x || !card.yTopic || !yValues.length) { setData(null); return undefined }
    let alive = true
    setData(null)
    const baseCtx = { ...context, ...(card.pay ? { pay: cardPay(card.pay) } : {}) }
    if (!compareMode) {
      adminApi.megaFilterCounts(card.x, { ...baseCtx, [card.yTopic]: [yValues[0]] })
        .then((d) => { if (alive) setData({ single: d.counts || {} }) })
        .catch(() => { if (alive) setData({ single: {} }) })
    } else {
      Promise.all(yValues.map((v) => adminApi.megaFilterCounts(card.x, { ...baseCtx, [card.yTopic]: [v] })
        .then((d) => [v, d.counts || {}]).catch(() => [v, {}])))
        .then((pairs) => { if (alive) setData({ series: Object.fromEntries(pairs) }) })
    }
    return () => { alive = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [card.x, card.yTopic, yValuesKey, card.pay, ctxKey])

  const xLabel = TOPICS.find((t) => t.key === card.x)?.label
  const yTopicLabel = TOPICS.find((t) => t.key === card.yTopic)?.label
  const yValLabel = (v) => (card.yTopic === 'status' ? STATUS_LABELS[v] : v)
  const yValueLabel = yValues.map(yValLabel).join(', ')
  const seriesLabels = compareMode ? yValues.map(yValLabel) : []

  // Unified shape either way: entries = [ [xLabel, [v1, v2, ...]] ]. Plain
  // mode wraps its single count in a 1-item array so bar/line rendering
  // below only needs to loop over it, not branch on compare vs not.
  const xKeys = !data ? [] : compareMode
    ? [...new Set(yValues.flatMap((v) => Object.keys(data.series?.[v] || {})))]
    : (card.x === 'status' ? STATUS_ORDER.filter((k) => data.single?.[k] != null) : Object.keys(data.single || {}))
  const totalFor = (k) => (compareMode ? yValues.reduce((s, v) => s + (data.series[v]?.[k] || 0), 0) : (data.single[k] || 0))
  const sortedXKeys = card.x === 'status' ? xKeys : [...xKeys].sort((a, b) => totalFor(b) - totalFor(a))
  const entries = sortedXKeys.map((k) => [
    k, compareMode ? yValues.map((v) => data.series[v]?.[k] || 0) : [data.single[k] || 0],
  ])
  const max = Math.max(1, ...entries.flatMap(([, vals]) => vals))
  const barLabel = (label) => (card.x === 'status' ? STATUS_LABELS[label] : label)

  return (
    <div className="xchart-card">
      <div className="xchart-head">
        <div className="xchart-title">{xLabel} · {yTopicLabel}: {yValueLabel}</div>
        {onDateChange && (
          <div className="xchart-daterange">
            {/* Same date range the whole Sales Dashboard is scoped to — shown
               here so it doesn't have to be re-checked at the top, and picking
               a new one here updates the dashboard's own range too. */}
            <TimeRangePicker from={from} to={to} defaultPreset="thismonth" storageKey="sd-range" onChange={onDateChange} />
          </div>
        )}
        <div className="xchart-yselect-wrap">
          {/* An ADDITIONAL scoping filter, independent of the card's own X/Y
             axis pick — it narrows the same chart down to one payment state
             without touching what the card is actually charting. */}
          <Select className="xchart-yselect" value={cardPay(card.pay)}
            aria-label="Payment state filter" onChange={(e) => onChangePayFilter(e.target.value)}>
            <option value="">All</option>
            {PAY_OPTS.map((o) => (
              <option key={o.value} value={o.value}>{o.label}</option>
            ))}
          </Select>
          <svg className="xchart-yselect-ico" viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round"><polyline points="6,9 12,15 18,9" /></svg>
        </div>
        <div className="xchart-viewtoggle" role="group" aria-label="Chart type">
          <button type="button" className={`xchart-viewbtn ${view === 'bar' ? 'is-active' : ''}`}
            onClick={() => setView('bar')} aria-label="Bar chart" title="Bar chart">
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><line x1="6" y1="20" x2="6" y2="10" /><line x1="12" y1="20" x2="12" y2="4" /><line x1="18" y1="20" x2="18" y2="14" /></svg>
          </button>
          <button type="button" className={`xchart-viewbtn ${view === 'line' ? 'is-active' : ''}`}
            onClick={() => setView('line')} aria-label="Graph (line) chart" title="Graph chart">
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><polyline points="4,17 10,9 14,13 20,5" /><circle cx="4" cy="17" r="1.4" fill="currentColor" stroke="none" /><circle cx="10" cy="9" r="1.4" fill="currentColor" stroke="none" /><circle cx="14" cy="13" r="1.4" fill="currentColor" stroke="none" /><circle cx="20" cy="5" r="1.4" fill="currentColor" stroke="none" /></svg>
          </button>
        </div>
        <div className="xchart-menu-wrap">
          <button type="button" className="xchart-dots" onClick={() => setMenuOpen((v) => !v)} aria-label="Card options">⋮</button>
          {menuOpen && (
            <>
              <div className="xchart-menu-back" onClick={() => setMenuOpen(false)} />
              <div className="xchart-menu">
                <button type="button" onClick={() => { setMenuOpen(false); onEdit() }}>Change axes</button>
                <button type="button" onClick={() => { setMenuOpen(false); setConfirming(true) }}>Delete</button>
              </div>
            </>
          )}
        </div>
      </div>
      <div className="xchart-body">
        {data === null ? <div className="xchart-empty">Loading…</div> : entries.length === 0 ? (
          <div className="xchart-empty">No data</div>
        ) : (
          <>
            <div className="xchart-plot">
              <span className="xchart-axis-y" />
              <span className="xchart-axis-x" />
              {view === 'bar' && (
                <>
                  <span className="xchart-gridline" style={{ bottom: '33%' }} />
                  <span className="xchart-gridline" style={{ bottom: '66%' }} />
                </>
              )}
              {view === 'bar' ? (
                <div className="xchart-bars">
                  {entries.map(([label, vals]) => (
                    <div className="xchart-bar-col" key={label}>
                      {!compareMode ? (
                        <div className="xchart-bar" style={{ height: `${Math.max(2, (vals[0] / max) * 100)}%` }}>
                          <span className="xchart-bar-val">{vals[0].toLocaleString('en-IN')}</span>
                          <div className="xchart-bar-segs">
                            <div className="xchart-bar-seg" style={{ height: '100%', background: SINGLE_BAR_COLOR }} />
                          </div>
                        </div>
                      ) : (
                        <div className="xchart-bar-cluster">
                          {vals.map((v, si) => (
                            <div key={si} className="xchart-bar xchart-bar--mini"
                              style={{ height: `${Math.max(2, (v / max) * 100)}%` }}>
                              <span className="xchart-bar-val xchart-bar-val--mini">{v.toLocaleString('en-IN')}</span>
                              <div className="xchart-bar-segs">
                                <div className="xchart-bar-seg" style={{ height: '100%', background: COMPARE_COLORS[si % COMPARE_COLORS.length] }} />
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              ) : (() => {
                // Edge-to-edge: first point sits at the left axis (x=0%), last point
                // at the right edge of the card (x=100%) — not centred in evenly-
                // spaced bar-style columns, which left gaps on both sides.
                const lastI = Math.max(1, entries.length - 1)
                const xAt = (i) => (entries.length > 1 ? (i / lastI) * 100 : 50)
                // One smoothed path per series (length 1 in plain mode).
                const seriesPts = (compareMode ? yValues : [null]).map((_, si) =>
                  entries.map(([, vals], i) => ({ x: xAt(i), y: 100 - (vals[si] / max) * 100 })))
                const gid = `xchart-grad-${card.id}`
                const aid = `xchart-area-${card.id}`
                const hv = hoverIdx != null ? entries[hoverIdx] : null
                const hvTopY = hv ? 100 - (Math.max(...hv[1]) / max) * 100 : null
                // Below ~8 categories 100% width is plenty; past that, widen the
                // plot (min 70px/category) so labels stop overlapping — the
                // scroll wrapper below lets you swipe through the rest.
                const lineW = `max(100%, ${entries.length * 70}px)`
                return (
                  <div className="xchart-linescroll" ref={linePlotRef} onScroll={syncScroll('plot')}>
                    <div className="xchart-linewrap" style={{ width: lineW }} onMouseLeave={() => setHoverIdx(null)}>
                      <svg className="xchart-line-svg" viewBox="0 0 100 100" preserveAspectRatio="none">
                        {!compareMode ? (() => {
                          const linePath = smoothPath(seriesPts[0])
                          // Close the fill directly under the first/last plotted point
                          // (not the card's corners) so it doesn't taper into a stray
                          // diagonal flap past where the curve actually ends.
                          const areaPath = seriesPts[0].length
                            ? `${linePath} L ${seriesPts[0][seriesPts[0].length - 1].x},100 L ${seriesPts[0][0].x},100 Z` : ''
                          return (
                            <>
                              <defs>
                                <linearGradient id={gid} x1="0" y1="0" x2="1" y2="0">
                                  <stop offset="0%" stopColor="#ef4444" />
                                  <stop offset="50%" stopColor="#a855f7" />
                                  <stop offset="100%" stopColor="#3b82f6" />
                                </linearGradient>
                                <linearGradient id={aid} x1="0" y1="0" x2="0" y2="1">
                                  <stop offset="0%" stopColor="#a855f7" stopOpacity="0.28" />
                                  <stop offset="100%" stopColor="#a855f7" stopOpacity="0" />
                                </linearGradient>
                              </defs>
                              {areaPath && <path d={areaPath} fill={`url(#${aid})`} stroke="none" />}
                              <path d={linePath} fill="none" stroke={`url(#${gid})`} strokeWidth="2.4"
                                strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
                            </>
                          )
                        })() : seriesPts.map((pts, si) => (
                          <path key={si} d={smoothPath(pts)} fill="none" stroke={COMPARE_COLORS[si % COMPARE_COLORS.length]}
                            strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
                        ))}
                      </svg>
                      <div className="xchart-line-hits">
                        {entries.map(([label, vals], i) => (
                          <div key={label} className="xchart-line-hitcol" style={{ left: `${xAt(i)}%` }}
                            onMouseEnter={() => setHoverIdx(i)}>
                            {!compareMode ? (
                              <span className={`xchart-line-dot ${hoverIdx === i ? 'is-active' : ''}`}
                                style={{ bottom: `${(vals[0] / max) * 100}%` }} />
                            ) : vals.map((v, si) => (
                              <span key={si} className={`xchart-line-dot ${hoverIdx === i ? 'is-active' : ''}`}
                                style={{ bottom: `${(v / max) * 100}%`, background: COMPARE_COLORS[si % COMPARE_COLORS.length] }} />
                            ))}
                          </div>
                        ))}
                      </div>
                      {hv && !compareMode && (
                        <>
                          <span className="xchart-line-connector"
                            style={{ left: `${xAt(hoverIdx)}%`, bottom: `${(hv[1][0] / max) * 100}%` }} />
                          <span className="xchart-line-tip"
                            style={{ left: `${xAt(hoverIdx)}%`, bottom: `calc(${(hv[1][0] / max) * 100}% + 30px)` }}>
                            {hv[1][0].toLocaleString('en-IN')}
                          </span>
                        </>
                      )}
                      {hv && compareMode && (
                        <>
                          <span className="xchart-line-connector"
                            style={{ left: `${xAt(hoverIdx)}%`, bottom: `${100 - hvTopY}%` }} />
                          <div className="xchart-line-tip xchart-line-tip--multi"
                            style={{ left: `${xAt(hoverIdx)}%`, bottom: `calc(${100 - hvTopY}% + 30px)` }}>
                            {seriesLabels.map((lab, si) => (
                              <div className="xchart-line-tip-row" key={si}>
                                <span className="xchart-line-tip-dot" style={{ background: COMPARE_COLORS[si % COMPARE_COLORS.length] }} />
                                <span className="xchart-line-tip-lab">{lab}</span>
                                <span className="xchart-line-tip-val">{hv[1][si].toLocaleString('en-IN')}</span>
                              </div>
                            ))}
                          </div>
                        </>
                      )}
                    </div>
                  </div>
                )
              })()}
            </div>
            {view === 'bar' ? (
              <div className="xchart-barlabs">
                {entries.map(([label]) => (
                  <span className="xchart-bar-lab" key={label} title={barLabel(label)}>{barLabel(label)}</span>
                ))}
              </div>
            ) : (
              <div className="xchart-linelabs-scroll" ref={lineLabsRef} onScroll={syncScroll('labs')}>
                <div className="xchart-linelabs" style={{ width: `max(100%, ${entries.length * 70}px)` }}>
                  {entries.map(([label], i) => {
                    const lastI = Math.max(1, entries.length - 1)
                    const x = entries.length > 1 ? (i / lastI) * 100 : 50
                    // Anchor the first/last labels to the card's edges instead of
                    // centring them, but ONLY when there's no scroll buffer to
                    // grow into (few enough categories that the plot stays at
                    // 100% width) — with many categories every label is 64px
                    // wide and only ~70px apart, so a left/right-anchored edge
                    // label collides with its centred neighbour; centring all
                    // of them keeps the (tight but uniform) 6px gaps intact.
                    const fewEnoughToFitFlat = entries.length <= 8
                    const anchor = !fewEnoughToFitFlat ? 'center' : i === 0 ? 'left' : i === lastI ? 'right' : 'center'
                    const translateX = anchor === 'left' ? '0%' : anchor === 'right' ? '-100%' : '-50%'
                    return (
                      <span key={label} className={`xchart-bar-lab ${hoverIdx === i ? 'is-active' : ''}`}
                        style={{ left: `${x}%`, transform: `translateX(${translateX})`, width: 64 }}
                        title={barLabel(label)}>{barLabel(label)}</span>
                    )
                  })}
                </div>
              </div>
            )}
            {compareMode && (
              <div className="xchart-legend">
                {seriesLabels.map((lab, si) => (
                  <span className="xchart-legend-item" key={si}>
                    <span className="xchart-legend-dot" style={{ background: COMPARE_COLORS[si % COMPARE_COLORS.length] }} />
                    {lab}
                  </span>
                ))}
              </div>
            )}
          </>
        )}
      </div>

      {confirming && (
        <div className="adm-overlay" onClick={() => setConfirming(false)}>
          <div className="adm-dialog" onClick={(e) => e.stopPropagation()}>
            <h3>Please confirm</h3>
            <p className="adm-dialog-sub">Delete this chart? This can’t be undone.</p>
            <div className="adm-dialog-actions">
              <button className="adm-btn adm-btn-ghost" onClick={() => setConfirming(false)}>Cancel</button>
              <button className="adm-btn adm-btn-danger" onClick={() => { setConfirming(false); onDelete() }}>Delete</button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

export default function CustomCharts({ funnel, from, to, batch, pay, mega, onDateChange }) {
  const [cards, setCards] = useState(loadCards)
  useEffect(() => { saveCards(cards) }, [cards])

  const [opts, setOpts] = useState(null)
  const [editingId, setEditingId] = useState(null) // card being configured, or 'new'
  const [draft, setDraft] = useState({ x: null, yTopic: null, yValue: null })

  useEffect(() => {
    if (opts) return
    adminApi.mirrorFilterOptions('all')
      .then((mo) => setOpts({
        status: STATUS_ORDER, age: mo.age || [], gender: mo.gender || [], sugar: mo.sugar_level || [],
        professional: mo.professional || [], location: mo.location || [],
      }))
      .catch(() => setOpts({ status: STATUS_ORDER, age: [], gender: [], sugar: [], professional: [], location: [] }))
  }, [opts])

  const openNew = () => { setDraft({ x: null, yTopic: null, yValue: null }); setEditingId('new') }
  const openEdit = (card) => { setDraft({ x: card.x, yTopic: card.yTopic, yValue: card.yValue }); setEditingId(card.id) }
  const closeModal = () => setEditingId(null)
  const doneModal = () => {
    if (editingId === 'new') setCards((c) => [...c, { id: Date.now(), ...draft }])
    else setCards((c) => c.map((card) => (card.id === editingId ? { ...card, ...draft } : card)))
    setEditingId(null)
  }
  const deleteCard = (id) => setCards((c) => c.filter((card) => card.id !== id))
  // An additional scoping filter on top of the card's own X/Y axis — does
  // NOT touch x/yTopic/yValue, which stay exactly as picked in the modal.
  const changePayFilter = (id, pay) => setCards((c) => c.map((card) => (
    card.id === id ? { ...card, pay: pay || undefined } : card
  )))

  const context = { funnel, from, to, batch, pay, ...mega }

  return (
    <>
      {cards.length > 0 && (
        <div className="xchart-wrap">
          {cards.map((card) => (
            <ChartCard key={card.id} card={card} context={context} opts={opts} from={from} to={to}
              onEdit={() => openEdit(card)} onDelete={() => deleteCard(card.id)}
              onChangePayFilter={(v) => changePayFilter(card.id, v)} onDateChange={onDateChange} />
          ))}
        </div>
      )}
      <button type="button" className="xchart-add" onClick={openNew} aria-label="Add chart" title="Add chart">
        <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><line x1="12" y1="5" x2="12" y2="19" /><line x1="5" y1="12" x2="19" y2="12" /></svg>
      </button>

      {editingId && opts && (
        <PickerModal draft={draft} opts={opts} onChange={setDraft} onClose={closeModal} onDone={doneModal} />
      )}
    </>
  )
}
