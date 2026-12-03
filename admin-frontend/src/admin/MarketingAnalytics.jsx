// ============================================================
// Marketing Analytics — "Violet Glass & Press" analytics dashboard.
// Self-contained page: pill tabs, 6-col filter bar, performance funnel +
// KPI rail, bar+line chart, searchable/sortable campaign table.
// Wired to /marketing-dashboard (funnel + KPIs + daily chart) and
// /meta-best-ads (per-ad rows). Metrics the backend doesn't expose yet
// (impressions/clicks/CTR/CPM/hook/hold per AD, online/offline splits)
// render as an em dash — never 0 or null.
// ============================================================
import { useState, useEffect, useRef, useMemo, useCallback, Fragment } from 'react'
import { createPortal } from 'react-dom'
import { adminApi } from './adminApi.js'
import PerformanceFunnel, { FunnelIcons } from './PerformanceFunnel.jsx'
import TimeRangePicker from './TimeRangePicker.jsx'
import AudienceSection, { LeadSnapshot, useAudience } from './AudienceSection.jsx'
import PhoneFilterDrawer from './PhoneFilterDrawer.jsx'
import { AdDetailModal, LeadsModal, useFunnelOpts, FunnelBasisToggle, useFunnelBasis } from './Admin.jsx'
import './MarketingAnalytics.css'

// Per-card pastel hue for the business-metrics stat cards (cycled by position).
const BIZ_HUES = ['violet', 'blue', 'orange', 'green', 'pink', 'indigo', 'teal', 'amber', 'sky']
// The selectable funnels come from the app-wide funnel list (useFunnelOpts) —
// NOT a static array here — so newly-added / custom funnels appear automatically
// and this never drifts out of sync with the rest of the CRM. See the component
// body, where the "all" pseudo-option is stripped for this multi-select.
const DASH = '—'
// Short labels so dates · funnels · level fit one row; the hover title spells them out.
const LEVEL_OPTS = [{ value: '', label: 'All', title: 'All levels' }, { value: 'level1', label: 'L1', title: 'Level 1' }, { value: 'level2', label: 'L2', title: 'Level 2' },
  { value: 'level12', label: 'L1 & L2', title: 'L1 & L2' }]   // L1 & L2 = its own group (2026-11-19)
// The phone Filter drawer has room, so it spells the levels out (All levels / Level 1 / Level 2) — 2026-11-16.
const LEVEL_OPTS_FULL = LEVEL_OPTS.map((o) => ({ ...o, label: o.title }))
// Ad-name link style — matches the clickable ad names in Best running ads.
const MA_LINK = { background: 'none', border: 0, padding: 0, font: 'inherit', color: '#6d28d9', fontWeight: 600, cursor: 'pointer', textAlign: 'left', textDecoration: 'underline', textUnderlineOffset: 2, textDecorationColor: 'rgba(109,40,217,.35)' }
const isNil = (v) => v == null || v === '' || Number.isNaN(Number(v))
const INR = (v) => (isNil(v) ? DASH : `₹${Number(v).toLocaleString('en-IN', { maximumFractionDigits: 0 })}`)
const INR2 = (v) => (isNil(v) ? DASH : `₹${Number(v).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`)
const PCT = (v) => (isNil(v) ? DASH : `${Number(v).toFixed(2)}%`)
const NUM = (v) => (isNil(v) ? DASH : Number(v).toLocaleString('en-IN'))
// ROAS = programme revenue / (ad spend - tripwire revenue). Higher is better; 1.00 = the programme sales paid back the ad cost.
const ROASstd = (v) => (isNil(v) ? DASH : Number(v).toFixed(2))

// ---- line icons (currentColor, stroke 2, round) ----
const Ico = {
  search: <path d="M11 4a7 7 0 1 0 4.95 11.95L20 20M11 4a7 7 0 0 1 4.95 11.95" />,
  refresh: <><path d="M20 11a8 8 0 1 0-2.3 5.6" /><path d="M20 4v6h-6" /></>,
  chevron: <path d="M6 9l6 6 6-6" />,
  chevronR: <path d="M9 6l6 6-6 6" />,
  check: <path d="M20 6L9 17l-5-5" />,
  calendar: <><rect x="3" y="4.5" width="18" height="16" rx="2.5" /><path d="M3 9h18M8 2.5v4M16 2.5v4" /></>,
  close: <path d="M18 6L6 18M6 6l12 12" />,
  bar: <path d="M5 21V10M12 21V4M19 21v-7M3 21h18" />,
  phone: <path d="M22 16.9v2.9a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2 4.1 2 2 0 0 1 4 2h2.9a2 2 0 0 1 2 1.7c.1.9.3 1.8.6 2.6a2 2 0 0 1-.5 2.1L7.6 9.8a16 16 0 0 0 6 6l1.4-1.4a2 2 0 0 1 2.1-.5c.8.3 1.7.5 2.6.6a2 2 0 0 1 1.7 2z" />,
  heart: <path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1-1.1a5.5 5.5 0 0 0-7.8 7.8l1 1L12 21l7.8-7.6 1-1a5.5 5.5 0 0 0 0-7.8z" />,
  spark: <path d="M12 2v6m0 8v6M4.9 4.9l4.2 4.2m5.8 5.8l4.2 4.2M2 12h6m8 0h6M4.9 19.1l4.2-4.2m5.8-5.8l4.2-4.2" />,
  alert: <><path d="M12 9v4M12 17h.01" /><path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z" /></>,
  bulb: <><path d="M9 18h6M10 22h4" /><path d="M12 2a7 7 0 0 0-4 12.7c.6.5 1 1.3 1 2.1V17h6v-.2c0-.8.4-1.6 1-2.1A7 7 0 0 0 12 2z" /></>,
  trend: <><path d="M3 17l6-6 4 4 8-8" /><path d="M21 7v6h-6" /></>,
}
const Svg = ({ d, size = 16 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{d}</svg>
)

// ---- custom dropdown (portaled, keyboard, flips up) ----
// Multi-key sort: walk the sort list in priority order, first non-tie wins. A row with no value for a column always
// goes last, whichever way the column is sorted. Shared by the table and by the ads inside an expanded campaign / ad set.
const bySorts = (sorts) => (a, b) => {
  for (const s of sorts) {
    const dir = s.dir === 'asc' ? 1 : -1
    const av = a[s.k], bv = b[s.k]
    let cmp
    if (isNil(av) && isNil(bv)) cmp = 0
    else if (isNil(av)) cmp = 1
    else if (isNil(bv)) cmp = -1
    else if (typeof av === 'number' || typeof bv === 'number') cmp = (Number(av) - Number(bv)) * dir
    else cmp = String(av).localeCompare(String(bv)) * dir
    if (cmp !== 0) return cmp
  }
  return 0
}
function AnSelect({ value, onChange, options, placeholder = 'Select…' }) {
  const [open, setOpen] = useState(false)
  const [pos, setPos] = useState(null)
  const [hi, setHi] = useState(-1)
  const btnRef = useRef(null)
  const menuRef = useRef(null)
  const cur = options.find((o) => o.value === value)
  const place = useCallback(() => {
    const r = btnRef.current?.getBoundingClientRect()
    if (!r) return
    const h = Math.min(280, options.length * 40 + 12)
    const below = window.innerHeight - r.bottom
    const up = below < h + 12 && r.top > below
    setPos({ left: r.left, width: r.width, top: up ? r.top - h - 6 : r.bottom + 6, up })
  }, [options.length])
  useEffect(() => {
    if (!open) return undefined
    place()
    const close = (e) => { if (!btnRef.current?.contains(e.target) && !menuRef.current?.contains(e.target)) setOpen(false) }
    const rip = () => place()
    document.addEventListener('mousedown', close)
    window.addEventListener('resize', rip); window.addEventListener('scroll', rip, true)
    return () => { document.removeEventListener('mousedown', close); window.removeEventListener('resize', rip); window.removeEventListener('scroll', rip, true) }
  }, [open, place])
  const key = (e) => {
    if (!open && (e.key === 'Enter' || e.key === 'ArrowDown' || e.key === ' ')) { e.preventDefault(); setOpen(true); setHi(options.findIndex((o) => o.value === value)); return }
    if (!open) return
    if (e.key === 'Escape') { setOpen(false); btnRef.current?.focus() }
    else if (e.key === 'ArrowDown') { e.preventDefault(); setHi((i) => Math.min(options.length - 1, i + 1)) }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setHi((i) => Math.max(0, i - 1)) }
    else if (e.key === 'Enter') { e.preventDefault(); const o = options[hi]; if (o) { onChange(o.value); setOpen(false); btnRef.current?.focus() } }
  }
  return (
    <div className="ma-select">
      <button type="button" ref={btnRef} className={`ma-trigger ${open ? 'is-open' : ''}`}
        onClick={() => setOpen((o) => !o)} onKeyDown={key} aria-haspopup="listbox" aria-expanded={open}>
        <span className="ma-trigger-txt">{cur ? cur.label : placeholder}</span>
        <span className={`ma-caret ${open ? 'is-up' : ''}`}><Svg d={Ico.chevron} size={16} /></span>
      </button>
      {open && pos && createPortal(
        <ul className="ma-menu" role="listbox" ref={menuRef}
          style={{ position: 'fixed', left: pos.left, top: pos.top, width: pos.width }}>
          {options.map((o, i) => (
            <li key={o.value} role="option" aria-selected={o.value === value}
              className={`ma-opt ${o.value === value ? 'is-sel' : ''} ${i === hi ? 'is-hi' : ''}`}
              onMouseEnter={() => setHi(i)}
              onClick={() => { onChange(o.value); setOpen(false); btnRef.current?.focus() }}>
              <span className="ma-opt-txt">{o.label}</span>
              {o.value === value && <span className="ma-opt-check"><Svg d={Ico.check} size={15} /></span>}
            </li>
          ))}
        </ul>, document.body)}
    </div>
  )
}

// One option per value: ads/campaigns can repeat a code in the report, and duplicate
// values made one click tick two rows and broke the "everything selected" check.
const uniqOpts = (list) => { const seen = new Set(); return list.filter((o) => (seen.has(o.value) ? false : (seen.add(o.value), true))) }

// Multi-select dropdown (checkboxes + Select-all/Clear header). `selected` is an
// array of values; `onChange` gets the new array. Portaled + flips up like AnSelect.
function AnMultiSelect({ options, selected, onChange, allLabel = 'All', countLabel = 'selected', loading = false }) {
  const [open, setOpen] = useState(false)
  const [pos, setPos] = useState(null)
  const btnRef = useRef(null)
  const menuRef = useRef(null)
  // [] means "no scope" (= everything). Picking every option is stored as [] too,
  // so the report reload (which briefly empties options) can never change the
  // request again and loop.
  const allVals = options.map((o) => o.value)
  const sel = selected
  const allOn = allVals.length > 0 && sel.length === allVals.length
  const emit = (arr) => onChange(arr)
  const place = useCallback(() => {
    const r = btnRef.current?.getBoundingClientRect()
    if (!r) return
    const h = Math.min(340, options.length * 40 + 60)
    const below = window.innerHeight - r.bottom
    const up = below < h + 12 && r.top > below
    setPos({ left: r.left, width: r.width, top: up ? r.top - h - 6 : r.bottom + 6 })
  }, [options.length])
  useEffect(() => {
    if (!open) return undefined
    place()
    const close = (e) => { if (!btnRef.current?.contains(e.target) && !menuRef.current?.contains(e.target)) setOpen(false) }
    const rip = () => place()
    document.addEventListener('mousedown', close)
    window.addEventListener('resize', rip); window.addEventListener('scroll', rip, true)
    return () => { document.removeEventListener('mousedown', close); window.removeEventListener('resize', rip); window.removeEventListener('scroll', rip, true) }
  }, [open, place])
  const toggle = (v) => emit(sel.includes(v) ? sel.filter((x) => x !== v) : [...sel, v])
  // Empty OR all selected → everything (backend gets no scope), so both read as allLabel.
  const label = (selected.length === 0 || allOn) ? allLabel
    : selected.length === 1 ? (options.find((o) => o.value === selected[0])?.label || `1 ${countLabel}`)
      : `${selected.length} ${countLabel}`
  return (
    <div className="ma-select">
      <button type="button" ref={btnRef} className={`ma-trigger ${open ? 'is-open' : ''}`}
        onClick={() => setOpen((o) => !o)} aria-haspopup="listbox" aria-expanded={open}>
        <span className="ma-trigger-txt">{label}</span>
        <span className={`ma-caret ${open ? 'is-up' : ''}`}><Svg d={Ico.chevron} size={16} /></span>
      </button>
      {open && pos && createPortal(
        <div className="ma-menu ma-menu--multi" ref={menuRef}
          style={{ position: 'fixed', left: pos.left, top: pos.top, width: pos.width }}>
          {options.length > 0 && <div className="ma-menu-head">
            <button type="button" className="ma-menu-act"
              onClick={() => onChange(allVals)} disabled={allOn}>
              Select all
            </button>
            <button type="button" className="ma-menu-act ma-menu-act--ghost"
              onClick={() => { if (selected.length) onChange([]) }} disabled={!selected.length}>Clear</button>
          </div>}
          <ul className="ma-menu-list" role="listbox" aria-multiselectable="true">
            {!options.length && <li className="ma-menu-empty">{loading ? "Loading…" : "Nothing to show"}</li>}
            {options.map((o) => {
              const on = sel.includes(o.value)
              return (
                <li key={o.value} role="option" aria-selected={on}
                  className={`ma-opt ${on ? 'is-sel' : ''}`} onClick={() => toggle(o.value)}>
                  <span className={`ma-check ${on ? 'is-on' : ''}`}>{on && <Svg d={Ico.check} size={12} />}</span>
                  <span className="ma-opt-txt">{o.label}</span>
                </li>
              )
            })}
          </ul>
        </div>, document.body)}
    </div>
  )
}

// Small "i" affordance — reveals a metric's sub-heading on hover or click,
// so the card shows only its number until asked.
function InfoTip({ text }) {
  const [pin, setPin] = useState(false)
  return (
    <span className={`ma-info ${pin ? 'is-pin' : ''}`}
      onMouseLeave={() => setPin(false)}>
      <button type="button" className="ma-info-btn" aria-label={text} aria-expanded={pin}
        onClick={(e) => { e.stopPropagation(); setPin((p) => !p) }}>i</button>
      <span className="ma-info-pop" role="tooltip">{text}</span>
    </span>
  )
}

// ---- table column definitions (ads view) ----
// Order mirrors the Best-running-ads header exactly, then the balance of the
// analytics-only columns follow.
const AD_COLS = [
  // Ranking position = the row's place in the current sort order (1 = top row),
  // continuing across pages. Follows whatever column the table is sorted by.
  { k: 'rank', label: 'Rank', kind: 'rank', w: 64 },
  // Share of total leads for the CURRENT view (ad / adset / campaign). Recomputes
  // automatically because it divides each row's leads by the view's grand total.
  { k: 'portion', label: 'Portion', kind: 'portion', w: 120 },
  { k: 'name', label: 'Campaign', kind: 'text', w: 220 },
  // ---- exact Best-running-ads columns ----
  { k: 'leads', label: 'Leads', kind: 'num' },
  { k: 'paid', label: 'Paid Leads', kind: 'num' },
  { k: 'consultation', label: 'Consult', kind: 'num' },
  { k: 'conversion', label: 'Conv', kind: 'num' },
  { k: 'consToConv', label: 'Cons→Conv', kind: 'ratio' },
  { k: 'paySuccessToConv', label: 'Pay→Conv', kind: 'ratio' },
  { k: 'leadToCons', label: 'Lead→Cons', kind: 'ratio' },
  { k: 'cpl', label: 'CPL', kind: 'inr' },
  { k: 'roas', label: 'ROAS', kind: 'roas' },
  { k: 'spend', label: 'Spend', kind: 'inr' },
  { k: 'diagnostic', label: 'Diagnostic', kind: 'diag' },
  // ---- balance of the analytics columns ----
  { k: 'status', label: 'Ad status', kind: 'status' },
  { k: 'campaignName', label: 'Campaign name', kind: 'text', w: 180 },
  { k: 'offlineConv', label: 'Offline Paid', kind: 'num' },
  { k: 'showup', label: '1:1 Show Up', kind: 'num' },
  { k: 'convRate', label: 'Conversion Rate', kind: 'pct' },
  { k: 'ctr', label: 'CTR', kind: 'pct' },
  { k: 'cpm', label: 'CPM', kind: 'inr' },
  { k: 'hook', label: 'Hook Rate', kind: 'pct' },
  { k: 'hold', label: 'Hold Rate', kind: 'pct' },
]
// The "View" dropdown shows a focused column subset (in this exact order). 'all'
// keeps every AD_COLS column. Marketing = ad-delivery/spend metrics; Sales =
// the funnel (show-up → consultation → conversion).
const VIEW_OPTS = [
  { value: 'all', label: 'All columns' },
  { value: 'marketing', label: 'Marketing' },
  { value: 'sales', label: 'Sales' },
]
const VIEW_COLS = {
  marketing: ['rank', 'portion', 'name', 'campaignName', 'spend', 'leads', 'paid',
    'ctr', 'cpl', 'cpm', 'roas', 'hook', 'hold', 'diagnostic', 'status'],
  sales: ['rank', 'portion', 'name', 'campaignName', 'leads', 'paid', 'offlineConv',
    'showup', 'consultation', 'conversion', 'consToConv', 'paySuccessToConv', 'leadToCons',
    'diagnostic', 'status'],
}
// fraction (0–1) → whole-percent, matching the Best-running-ads ratio columns.
const RATIO = (v) => (isNil(v) ? DASH : `${Math.round(Number(v) * 100)}%`)
// diagnostic label → colour class (same buckets as Best running ads).
const diagClass = (d) => {
  const s = String(d || '').toLowerCase()
  if (s.includes('healthy') || s.includes('strong')) return 'ok'
  if (s.includes('decent')) return 'warn'
  if (s.includes('too new') || s.includes('no conversions')) return 'wait'
  return 'low'
}
const fmtCell = (kind, v) => {
  if (kind === 'inr') return INR(v)
  if (kind === 'pct') return PCT(v)
  if (kind === 'ratio') return RATIO(v)
  if (kind === 'roas') return ROASstd(v)
  if (kind === 'num') return NUM(v)
  return v == null || v === '' ? DASH : v
}

function StatusPill({ status }) {
  const s = String(status || '').toUpperCase()
  const cls = s === 'ACTIVE' ? 'ok' : s === 'PAUSED' ? 'warn' : 'off'
  return <span className={`ma-status ma-status--${cls}`}>{s ? s.toLowerCase() : DASH}</span>
}

// Always-visible custom horizontal scrollbar for the wide table. Native bars can
// be hidden by the OS/browser "overlay scrollbar" setting, so we draw our own
// draggable thumb (synced to the table wrap's scrollLeft) that is always shown.
function MaScrollBar({ targetRef, deps = [] }) {
  const trackRef = useRef(null)
  const [thumb, setThumb] = useState({ w: 0, left: 0, show: false })
  const sync = useCallback(() => {
    const el = targetRef.current, track = trackRef.current
    if (!el || !track) return
    const { scrollWidth, clientWidth, scrollLeft } = el
    const show = scrollWidth > clientWidth + 1
    const trackW = track.clientWidth
    const w = show ? Math.max(48, (clientWidth / scrollWidth) * trackW) : 0
    const maxS = scrollWidth - clientWidth
    const left = maxS > 0 ? (scrollLeft / maxS) * (trackW - w) : 0
    setThumb({ w, left, show })
  }, [targetRef])
  useEffect(() => {
    const el = targetRef.current
    if (!el) return
    const t = setTimeout(sync, 0)
    el.addEventListener('scroll', sync, { passive: true })
    const ro = new ResizeObserver(sync)
    ro.observe(el)
    const tbl = el.firstElementChild; if (tbl) ro.observe(tbl)
    window.addEventListener('resize', sync)
    return () => { clearTimeout(t); el.removeEventListener('scroll', sync); ro.disconnect(); window.removeEventListener('resize', sync) }
  }, [sync, targetRef])
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { const t = setTimeout(sync, 0); return () => clearTimeout(t) }, deps)
  const scrollTo = (clientX, fromThumb, startX, startLeft) => {
    const el = targetRef.current, track = trackRef.current
    if (!el || !track) return
    const trackW = track.clientWidth, maxS = el.scrollWidth - el.clientWidth
    const span = trackW - thumb.w
    let newLeft
    if (fromThumb) newLeft = startLeft + (clientX - startX)
    else { const rect = track.getBoundingClientRect(); newLeft = clientX - rect.left - thumb.w / 2 }
    newLeft = Math.min(Math.max(0, newLeft), span)
    el.scrollLeft = span > 0 ? (newLeft / span) * maxS : 0
  }
  const onThumbDown = (e) => {
    e.preventDefault(); e.stopPropagation()
    const startX = e.clientX, startLeft = thumb.left
    const move = (ev) => scrollTo(ev.clientX, true, startX, startLeft)
    const up = () => { window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up) }
    window.addEventListener('mousemove', move); window.addEventListener('mouseup', up)
  }
  // Always mount the track (so it can be measured); only hide it when the table
  // doesn't overflow. Returning null here would leave trackRef null forever.
  return (
    <div className="ma-hbar" ref={trackRef}
      style={{ visibility: thumb.show ? 'visible' : 'hidden' }}
      onMouseDown={(e) => { if (thumb.show) scrollTo(e.clientX, false) }}>
      <div className="ma-hbar-thumb" style={{ width: `${thumb.w}px`, left: `${thumb.left}px` }} onMouseDown={onThumbDown} />
    </div>
  )
}

// ---- Analytics engine panel ----
// Renders the deterministic diagnostics from /marketing-analysis: a score gauge,
// a one-line headline, then problem → solution cards ranked by severity. No AI API.
const SEV = {
  critical: { label: 'Critical', cls: 'an-crit', ico: Ico.alert },
  high: { label: 'High impact', cls: 'an-high', ico: Ico.alert },
  medium: { label: 'Optimise', cls: 'an-med', ico: Ico.trend },
  low: { label: 'Minor', cls: 'an-low', ico: Ico.trend },
  good: { label: 'Working', cls: 'an-good', ico: Ico.spark },
}
function AnalysisPanel({ analysis, loading }) {
  const [open, setOpen] = useState(true)
  if (loading && !analysis) {
    return (
      <div className="ma-card an-panel">
        <div className="an-head"><span className="an-badge"><Svg d={Ico.spark} size={15} /> AI Analysis</span></div>
        <div className="an-empty">Analysing your funnel and ads…</div>
      </div>
    )
  }
  if (!analysis || !analysis.findings) return null
  const { score, headline, findings, stats = {}, lowData } = analysis
  // Not enough data for the current selection — show a neutral note, no score.
  if (lowData || score == null) {
    return (
      <div className="ma-card an-panel">
        <div className="an-head">
          <span className="an-badge"><Svg d={Ico.spark} size={15} /> AI Analysis</span>
          {analysis.web && (
            <span className={`an-web ${analysis.web.enabled ? 'is-on' : 'is-off'}`}>
              <span className="an-web-dot" /> {analysis.web.enabled ? 'Live web benchmarks' : 'Web benchmarks off'}
            </span>
          )}
        </div>
        <div className="an-lowdata"><Svg d={Ico.alert} size={18} /> {headline}</div>
      </div>
    )
  }
  const scoreCls = score >= 70 ? 'an-s-good' : score >= 45 ? 'an-s-mid' : 'an-s-bad'
  const counts = findings.reduce((a, f) => { a[f.severity] = (a[f.severity] || 0) + 1; return a }, {})
  return (
    <div className="ma-card an-panel">
      <div className="an-head">
        <span className="an-badge"><Svg d={Ico.spark} size={15} /> AI Analysis</span>
        {analysis.web && (
          <span className={`an-web ${analysis.web.enabled ? 'is-on' : 'is-off'}`} title={analysis.web.enabled ? `Benchmarks pulled live from the web (${analysis.web.provider})` : 'Set WEB_SEARCH_API_KEY to pull live web benchmarks'}>
            <span className="an-web-dot" /> {analysis.web.enabled ? 'Live web benchmarks' : 'Web benchmarks off'}
          </span>
        )}
        <div className={`an-score ${scoreCls}`}>
          <span className="an-score-num">{score}</span>
          <span className="an-score-max">/100</span>
        </div>
        <div className="an-headline">
          <div className="an-headline-txt">{headline}</div>
          <div className="an-chips">
            {['critical', 'high', 'medium', 'low'].filter((s) => counts[s]).map((s) => (
              <span key={s} className={`an-chip ${SEV[s].cls}`}>{counts[s]} {SEV[s].label.toLowerCase()}</span>
            ))}
          </div>
        </div>
        <button type="button" className="an-toggle" onClick={() => setOpen((v) => !v)}>
          {open ? 'Hide' : 'Show'} <span className={`an-caret ${open ? 'is-open' : ''}`}><Svg d={Ico.chevron} size={15} /></span>
        </button>
      </div>
      {open && (
        <>
          {(stats.roas != null || stats.spend != null) && (
            <div className="an-stats">
              <div className="an-stat"><span>Spend</span><b>{INR(stats.spend)}</b></div>
              <div className="an-stat"><span>Revenue</span><b>{INR(stats.revenue)}</b></div>
              <div className="an-stat"><span>ROAS</span><b>{stats.roas != null ? Number(stats.roas).toFixed(2) : DASH}</b></div>
              <div className="an-stat"><span>Conversions</span><b>{stats.conv ?? DASH}</b></div>
              <div className="an-stat"><span>CPL</span><b>{INR(stats.cplLead)}</b></div>
            </div>
          )}
          <div className="an-grid">
            {findings.map((f, i) => {
              const s = SEV[f.severity] || SEV.medium
              return (
                <div className={`an-find ${s.cls}`} key={i}>
                  <div className="an-find-top">
                    <span className="an-find-ico"><Svg d={s.ico} size={15} /></span>
                    <span className="an-find-sev">{s.label}</span>
                    <span className="an-find-area">{f.area}</span>
                  </div>
                  <div className="an-find-title">{f.title}</div>
                  <div className="an-find-row"><span className="an-find-k an-k-prob">Problem</span><p>{f.problem}</p></div>
                  <div className="an-find-row"><span className="an-find-k an-k-sol"><Svg d={Ico.bulb} size={12} /> Solution</span><p>{f.solution}</p></div>
                  {f.benchmark && (f.benchmark.figure || f.benchmark.text) && (
                    <div className="an-bench">
                      <span className="an-find-k an-k-bench"><Svg d={Ico.trend} size={12} /> Industry benchmark</span>
                      <p>
                        {f.benchmark.figure && <b className="an-bench-fig">{f.benchmark.figure}</b>}
                        {f.benchmark.text}
                      </p>
                      {(f.benchmark.source || (f.sources && f.sources.length > 0)) && (
                        <div className="an-src">
                          <span>Sources:</span>
                          {[f.benchmark.source, ...(f.sources || [])].filter(Boolean).map((s, j) => (
                            <a key={j} href={s.url} target="_blank" rel="noopener noreferrer">{s.title}</a>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )
            })}
            {!findings.length && <div className="an-empty">No issues detected — the funnel looks healthy for this range.</div>}
          </div>
        </>
      )}
    </div>
  )
}

// ---- main page ----
// Draws its children only once they are about to scroll into view (then keeps
// them). The Audience cards sit at the bottom of the page; drawing them up front
// added to the freeze when Analytics opened (2026-11-22 speed audit).
function WhenNear({ children, minHeight = 400 }) {
  const ref = useRef(null)
  const [near, setNear] = useState(false)
  useEffect(() => {
    if (near || !ref.current) return undefined
    if (typeof IntersectionObserver === 'undefined') { setNear(true); return undefined }
    const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) setNear(true) }, { rootMargin: '600px 0px' })
    io.observe(ref.current)
    return () => io.disconnect()
  }, [near])
  return near ? children : <div ref={ref} style={{ minHeight }} aria-hidden="true" />
}

export default function MarketingAnalytics({ filters = { funnel: 'all', from: '', to: '' } }) {
  // Local filters (seeded from the shared filter, then owned by this page).
  // Funnel is a MULTI-select sourced from the app-wide funnel list (minus the
  // "all" pseudo-option). funnelSel === null means "all funnels" (the default),
  // so newly-loaded custom funnels are still covered until the user narrows the
  // selection. The backend value is 'all' when every (or no) funnel is picked,
  // else the comma-joined list.
  const funnelOpts = useFunnelOpts().filter((o) => o.value !== 'all')
  const allFunnelValues = funnelOpts.map((o) => o.value)
  const [funnelSel, setFunnelSel] = useState(null)
  const effFunnelSel = funnelSel ?? allFunnelValues
  const funnel = (!funnelSel || funnelSel.length === 0 || funnelSel.length === allFunnelValues.length)
    ? 'all' : funnelSel.join(',')
  const [from, setFrom] = useState(filters.from || '')
  const [to, setTo] = useState(filters.to || '')
  // Funnel buttons show only funnels with something in the picked dates — a lead,
  // an appointment or a payment (the user's call, 2026-11-24; the same rule and
  // the same server map as the Sales Board's funnel dropdown). The server sends,
  // once, every day each funnel had activity; any range is worked out here, so
  // 1D/7D/Custom switch instantly. Re-read every 5 minutes. null = not loaded yet
  // (every funnel shows meanwhile). A picked funnel that has nothing in the new
  // dates drops out of the pick.
  const [funnelDays, setFunnelDays] = useState(null) // { funnelValue: ['YYYY-MM-DD', …] }
  const funnelValuesKey = allFunnelValues.join(',')
  useEffect(() => {
    if (!funnelValuesKey) return undefined
    let alive = true
    const load = () => adminApi.salesDashboardFunnels({ funnels: funnelValuesKey })
      .then((r) => { if (alive && r?.days) setFunnelDays(r.days) })
      .catch(() => { /* keep the last map; every funnel shows if none */ })
    load()
    const t = setInterval(load, 5 * 60 * 1000)
    return () => { alive = false; clearInterval(t) }
  }, [funnelValuesKey])
  const activeFunnels = useMemo(() => {
    if (!funnelDays) return null
    const inRange = (d) => (!from || d >= from) && (!to || d <= to)
    return new Set(Object.entries(funnelDays).filter(([, ds]) => ds.some(inRange)).map(([v]) => v))
  }, [funnelDays, from, to])
  const shownFunnelOpts = activeFunnels
    ? funnelOpts.filter((o) => activeFunnels.has(String(o.value).toLowerCase()))
    : funnelOpts
  useEffect(() => {
    if (!activeFunnels || !funnelSel) return
    const kept = funnelSel.filter((v) => activeFunnels.has(String(v).toLowerCase()))
    if (kept.length !== funnelSel.length) setFunnelSel(kept.length ? kept : null)
  }, [activeFunnels]) // eslint-disable-line react-hooks/exhaustive-deps
  const [campaignSel, setCampaignSel] = useState([]) // [] = all campaigns
  const [adNameSel, setAdNameSel] = useState([])     // [] = all ads
  const [funnelPay, setFunnelPay] = useState('all') // funnel-card payment filter
  const [level, setLevel] = useState('') // '' = all levels | 'level1' | 'level2' | 'level12' (the Sales Board's Level filter)
  const [basis, setBasis] = useFunnelBasis() // shared with the Sales Board toggle
  // Mobile only: the 4-column filter bar (date range / funnel / campaign / ad)
  // collapses behind one "Filter" button instead of stacking full-width rows —
  // same treatment as the Sales Board header's mobile Filter button.
  const [maMobileFilterOpen, setMaMobileFilterOpen] = useState(false)
  // Phone: Clear beside Filter when any filter differs from how the page opened (all funnels / campaigns / ads,
  // and the date range it was seeded with - the Sales Board's).
  const [maDefaultRange] = useState(() => ({ from: filters.from || '', to: filters.to || '' }))
  const maFilterActive = funnel !== 'all' || !!level || campaignSel.length > 0 || adNameSel.length > 0
    || from !== maDefaultRange.from || to !== maDefaultRange.to
  const clearMaFilter = () => { setFunnelSel(null); setLevel(''); setCampaignSel([]); setAdNameSel([]); setFrom(maDefaultRange.from); setTo(maDefaultRange.to) }
  const [dash, setDash] = useState(null)
  const [report, setReport] = useState(null)
  const [err, setErr] = useState(null)

  const reportRef = useRef(null)
  // Campaign / Ad Name options come from the loaded ads report; picking some scopes
  // the whole page (funnel + KPIs + table) to those campaigns / ads.
  const campaignOpts = useMemo(() =>
    uniqOpts(((report?.campaigns) || []).filter((c) => c.campaignId).map((c) => ({ value: String(c.campaignId), label: c.name || c.campaignId }))),
  [report])
  const adOpts = useMemo(() =>
    uniqOpts(((report?.ads) || []).filter((a) => a.code).map((a) => ({ value: String(a.code), label: a.name || a.code }))),
  [report])
  // Backend params: empty when everything (or nothing) is picked = no scope; else
  // the comma-joined selection.
  const allCampVals = campaignOpts.map((o) => o.value)
  const allAdVals = adOpts.map((o) => o.value)
  const campaignParam = (campaignSel.length === 0 || (allCampVals.length && campaignSel.length === allCampVals.length)) ? '' : campaignSel.join(',')
  const adCodeParam = (adNameSel.length === 0 || (allAdVals.length && adNameSel.length === allAdVals.length)) ? '' : adNameSel.join(',')
  // Bumped on every load() call; a response only gets applied if it's still
  // the MOST RECENT request when it resolves. Without this, switching the
  // date range (e.g. to "Today") updates the picker's label immediately but
  // the KPI numbers kept rendering whatever the PREVIOUS range's request last
  // returned until the new one resolved — so "Today" briefly (or, since
  // Today is deliberately live-computed rather than served from the fast
  // cached snapshot, not-so-briefly) showed the old range's numbers under
  // the new range's label.
  // Stable string (not the array) so re-selecting the same set never refetches / blanks the page.
  const oneAd = adNameSel.length === 1 ? adNameSel[0] : ""
  const loadTokenRef = useRef(0)
  const load = useCallback(() => {
    setErr(null)
    // Clear stale numbers immediately so the page shows "—"/Loading… for the
    // new range instead of the previous range's figures while the fetch is
    // in flight — every KPI below already renders null as "—" for this.
    setDash(null)
    const token = ++loadTokenRef.current
    // Exactly one ad picked → pass its Meta ad id so spend/CPL read at ad level.
    const one = oneAd || null
    const selAd = one ? (reportRef.current?.ads || []).find((a) => String(a.code) === String(one)) : null
    adminApi.marketingDashboard({ funnel, from, to, pay: funnelPay, campaign: campaignParam, adCode: adCodeParam, adId: selAd?.adId || '', basis, level }).catch((e) => { setErr(e.message); return null }).then((d) => {
      if (token !== loadTokenRef.current) return // a newer request already superseded this one
      setDash(d)
    })
  }, [funnel, from, to, funnelPay, campaignParam, adCodeParam, oneAd, basis, level])
  useEffect(() => { load() }, [load])
  // The Sales Board's own numbers for the same funnel / dates / payment pick / basis, for the conversion-rate, gender and revenue tiles
  // below: they come from the same /sales-dashboard call the Sales Board reads, so they are the same figures.
  // Who the opt-ins are (Audience + the snapshot under the funnel): one load for both, plus the people list a click opens.
  const aud = useAudience({ funnel, from, to, pay: funnelPay })   // follows All / Paid / Free (2026-11-24)
  const funnelLabelKey = JSON.stringify(funnelOpts.map((o) => [o.value, o.label])) // funnelOpts is a new array every render
  const funnelLabels = useMemo(() => Object.fromEntries(JSON.parse(funnelLabelKey)), [funnelLabelKey])
  const [sbd, setSbd] = useState(null)
  useEffect(() => {
    let live = true
    setSbd(null)
    adminApi.salesDashboard({ funnel, from, to, batch: 'all', pay: funnelPay === 'all' ? '' : funnelPay, basis, level: level ? [level] : [] })
      .then((d) => { if (live) setSbd(d) }).catch(() => { if (live) setSbd(false) })
    return () => { live = false }
  }, [funnel, from, to, funnelPay, basis, level])
  // The ads report only depends on funnel + date range. It is loaded on its own so
  // picking campaigns / ads never wipes it — the Campaign / Ad dropdown lists and the
  // table are built from it and must stay put while the KPIs refetch.
  useEffect(() => {
    let live = true
    setReport(null); reportRef.current = null
    adminApi.metaAdsReport({ funnel, from, to }).catch(() => null).then((rep) => {
      if (!live) return
      setReport(rep); reportRef.current = rep
    })
    return () => { live = false }
  }, [funnel, from, to])
  // Selected campaigns/ads are invalid once the funnel/date changes the report;
  // reset to [] (= all) so we never query a code that isn't in the new scope.
  useEffect(() => { setCampaignSel([]); setAdNameSel([]) }, [funnel, from, to])

  // ---- funnel + KPI numbers from the dashboard payload ----
  const m = dash?.meta || {}
  const cards = dash?.cards || {}
  // Total leads / Payment success / Payment failed / Order created are counted
  // exactly like the Lead registry (every checkout visit, duplicates included) —
  // backend `visits`. Older backends fall back to the per-lead numbers.
  const vis = dash?.visits || null
  const leads = vis ? vis.totalLeads : dash?.leads
  const conversions = cards.conversions
  const spend = m.spend

  const consultation = cards.consultDone
  // Payment success = PAID ORDERS as the Leads registry counts them: every paid
  // checkout on the day it was paid, so a returning lead paying again counts again.
  // (cards.paySuccess = paid leads by registration — fallback for an older backend.)
  const paidLeads = vis ? vis.paySuccess : (cards.paidOrders ?? cards.paySuccess)
  const payFailedN = vis ? vis.payFailed : cards.payFailed
  const orderCreatedN = vis ? Math.max(0, vis.orderCreated - (Number(cards.manualPaid) || 0)) : cards.orderCreated
  // All / Paid / Free switch (2026-11-24): on Free the cards that divide by paid leads
  // (CPL, the funnel's Leads step, X Leads → Conversion %) use the FREE leads instead —
  // order created + payment failed, the same count as the Free Leads card.
  const onFree = funnelPay === 'freeLeads'
  const freeBaseN = (isNil(payFailedN) && isNil(orderCreatedN)) ? null : (Number(orderCreatedN) || 0) + (Number(payFailedN) || 0)
  const baseLeads = onFree ? freeBaseN : paidLeads
  const baseName = onFree ? 'free leads' : 'paid leads'
  const CONV_LABEL = onFree ? 'Free Leads → Conversion %' : 'Paid Leads → Conversion %'
  // The tiles' NAMES follow the switch too (2026-11-24): on Paid / Free every
  // "Lead" tile reads "Paid Leads → …" / "Free Leads → …" — the numbers already
  // came from those leads (the server scopes them by pay), only the names said
  // "Lead". A tile's own label stays its fixed id (layout, breakdowns, advice).
  const leadGroup = funnelPay === 'freeLeads' ? 'Free Leads' : funnelPay === 'paidLeads' ? 'Paid Leads' : ''
  const tileName = (label) => {
    if (!leadGroup) return label
    if (label === 'Cost Per Lead') return `Cost Per ${leadGroup.replace(/s$/, '')}`
    if (label.startsWith('Lead → ')) return label.replace(/^Lead → /, `${leadGroup} → `)
    if (label === 'Untouched (24H)') return `Untouched ${leadGroup} (24H)`
    return label
  }
  // CPL = spend ÷ the Payment success shown on the card (on Free: ÷ free leads).
  const cplShown = !isNil(m.spend) && baseLeads ? m.spend / baseLeads : (onFree ? null : (dash?.cpl ?? null))
  // Leads that registered in the selected window, are already 24h+ old, and
  // still have zero call activity — see the backend's own comment (search
  // "UNTOUCHED (24H)") for the exact definition.
  const untouched24h = cards.untouched24h
  // Payment Success = online paid orders + offline (manual) payments. Null only
  // while the dashboard is still loading, so it renders "—" not a premature 0.
  const offlinePaid = cards.manualPaid
  const paySuccessTotal = (isNil(paidLeads) && isNil(offlinePaid))
    ? null : (Number(paidLeads) || 0) + (Number(offlinePaid) || 0)
  // Funnel stages, widest → narrowest: Link Clicks → Landing Page Views →
  // OPT-INS (every checkout started) → Leads (payment success: paid orders, registry rule) → Conversions.
  const funnelSteps = [
    { name: 'Link Clicks', value: NUM(m.linkClicks), icon: FunnelIcons.link },
    { name: 'Landing Page Views', value: NUM(m.landingPageViews), icon: FunnelIcons.page },
    { name: 'OPT-INS', value: NUM(leads), icon: FunnelIcons.bars },
    { name: onFree ? 'Free leads' : 'Leads', value: NUM(baseLeads), icon: FunnelIcons.filter },
    { name: 'Conversions', value: NUM(conversions), icon: FunnelIcons.check },
  ]
  // Funnel-stage metrics from the live dashboard: consultation = 1:1 done,
  // conversion = converted (health-coach paid). All ratios computed from real
  // counts; null → renders as "—".
  const leadToCons = !isNil(consultation) && !isNil(leads) && leads ? (consultation / leads) * 100 : null
  const consToConv = !isNil(conversions) && !isNil(consultation) && consultation ? (conversions / consultation) * 100 : null
  const paySuccessToConv = !isNil(conversions) && !isNil(baseLeads) && baseLeads ? (conversions / baseLeads) * 100 : null
  // ROAS = programme revenue / (ad spend - tripwire revenue), the same formula as Ad Farmer's Results page. Tripwire = ₹199 ×
  // payment success; programme = the amounts the coaches recorded (the Sales Board's Revenue).
  const programmeAmt = cards.revenue != null ? Number(cards.revenue) : null
  // Tripwire orders = payment success minus Pennovate's (its own product, no ₹199 tripwire): Pennovate alone shows ₹0.
  const tripOrders = vis ? (vis.tripwireOrders ?? vis.paySuccess) : paidLeads
  // Revenue as the Sales Board shows it (the funnel's Revenue); the funnel card chip and the Revenue tile both read it.
  const sbRevenue = sbd && sbd.funnelToggle && sbd.funnelToggle.revenue != null ? Number(sbd.funnelToggle.revenue) : programmeAmt
  // ROAS = that SAME Revenue (the chip under the funnel card) ÷ (spend − tripwire) — the user's call, 2026-12-02.
  const roasAF = sbRevenue != null && !isNil(spend) && spend - (tripOrders || 0) * 199 > 0 ? sbRevenue / (spend - (tripOrders || 0) * 199) : null
  const kpiTiles = [
    { label: 'Cost Per Lead', value: INR2(cplShown), sub: onFree ? 'Spend ÷ free leads' : 'Spend ÷ payment success' },
    { label: 'Untouched (24H)', value: NUM(untouched24h), card: 'untouched24h',
      sub: 'People who registered in this window, 24h+ ago, with zero call activity — click to see them' },
    { label: 'Appointment Fixed', value: NUM(cards.apptFixed), sub: basis === 'appt' ? 'By appointment date' : 'Setter completed the booking call' },
    { label: 'Consultation', value: NUM(consultation), sub: basis === 'appt' ? '1:1s by appointment date' : '1:1s by consultation date' },
    { label: 'Lead → Consultation %', value: PCT(leadToCons), sub: 'Consultations ÷ leads' },
    { label: 'Consultation → Conversion %', value: PCT(consToConv), sub: 'Conversions ÷ consultations' },
    { label: CONV_LABEL, value: PCT(paySuccessToConv), sub: `Conversions ÷ ${baseName}` },
    // Free leads paid no ₹199, so Tripwire and ROAS mean nothing for them (2026-11-24).
    { label: 'Tripwire ₹199', value: onFree || isNil(tripOrders) ? DASH : INR(tripOrders * 199), sub: onFree ? 'Free leads pay no ₹199' : '₹199 × payment success (not Pennovate)' },
    { label: 'Total Conversion', value: NUM(conversions), sub: 'Total conversions' },
    { label: 'ROAS', value: onFree ? DASH : ROASstd(roasAF), sub: onFree ? 'Not worked out for free leads (no tripwire, spend is shared)' : 'Revenue ÷ (spend − tripwire)' },
    // ---- copied from the Sales Board (same /sales-dashboard figures) ----
    ...(() => {
      const rt = (sbd && (sbd.visitRates || sbd.rates)) || {}
      const sf = (sbd && sbd.funnel) || {}
      const ld = sbd === null ? '…' : null
      const pc = (v) => ld || (isNil(v) ? DASH : `${Math.round(Number(v) * 10) / 10}%`) // the Sales Board's format
      const g = sbd && sbd.gender
      const gx = g ? Math.max(0, (Number(sf.totalLeads) || 0) - (Number(g.male) || 0) - (Number(g.female) || 0)) : null
      const rev = sbRevenue
      return [
        { label: 'Lead → Appointment %', value: pc(rt.leadToAppt), sub: 'Same as the Sales Board' },
        { label: 'Appointment → Show-Up %', value: pc(rt.apptToShow), sub: 'Same as the Sales Board' },
        { label: 'Lead → Show-Up %', value: pc(rt.leadToShow), sub: 'Same as the Sales Board' },
        { label: 'Call Connect Rate', value: pc(rt.callConnect), sub: 'Same as the Sales Board' },
        { label: 'Appointment → Conversion %', value: pc(rt.apptToConv), sub: 'Same as the Sales Board' },
        { label: 'Showed Up → Conversion %', value: pc(rt.showToConv), sub: 'Same as the Sales Board' },
        { label: 'Male · Female · Not defined', sub: 'Gender the setters recorded, leads registered in the range (as on the Sales Board)',
          value: '', node: (
            <span className="sd-gender-num">
              <span className="sd-gender-m" title="Male">♂ {ld || (g ? NUM(g.male) : DASH)}</span>{' '}
              <span className="sd-gender-f" title="Female">♀ {ld || (g ? NUM(g.female) : DASH)}</span>{' '}
              <span className="sd-gender-x" title="Gender not recorded by the setter">— {ld || (gx != null ? NUM(gx) : DASH)}</span>
            </span>) },
        { label: 'Revenue', value: isNil(rev) ? DASH : INR(rev), sub: 'The coaches’ recorded paid amounts (Sales Board revenue)' },
      ]
    })(),
  ]
  // The tiles in the order a lead travels (2026-11-16): cost → calling → appointment →
  // consultation → conversion, ending on the revenue. Each stage keeps ONE tone, so a row
  // reads as one step (the tone used to cycle by position, which looked random and painted
  // some good numbers red). Tone classes are the rep-card tones in vsl-theme.css.
  const KPI_LAYOUT = [
    ['Cost Per Lead', 'cost'], ['Tripwire ₹199', 'cost'], ['ROAS', 'cost'],
    ['Untouched (24H)', 'call'], ['Call Connect Rate', 'call'], ['Male · Female · Not defined', 'call'],
    ['Appointment Fixed', 'appt'], ['Lead → Appointment %', 'appt'], ['Appointment → Show-Up %', 'appt'],
    ['Consultation', 'cons'], ['Lead → Consultation %', 'cons'], ['Lead → Show-Up %', 'cons'],
    ['Total Conversion', 'conv'], [CONV_LABEL, 'conv'], ['Consultation → Conversion %', 'conv'],
    ['Appointment → Conversion %', 'conv'], ['Showed Up → Conversion %', 'conv'], ['Revenue', 'conv'],
  ]
  const KPI_TONE = { cost: 'rep-cost', call: 'rep-call', appt: 'rep-accent', cons: 'rep-conv', conv: 'rep-good' }
  const kpis = [
    ...KPI_LAYOUT.map(([label, stage]) => {
      const k = kpiTiles.find((t) => t.label === label)
      return k ? { ...k, cls: k.cls || KPI_TONE[stage] } : null
    }).filter(Boolean),
    // anything not placed above (a tile added later) still shows, at the end
    ...kpiTiles.filter((t) => !KPI_LAYOUT.some(([label]) => label === t.label)),
  ]
  // Leads vs free leads — standalone cards OUTSIDE the KPI card (2026-11-16). Every opt-in
  // is one or the other: LEADS = paid the ₹199 (the Payment success count, online + offline);
  // FREE LEADS = didn't (order created + payment failed). Each card's share of all opt-ins → its pill.
  const pctLeads = (v) => (!isNil(v) && !isNil(leads) && Number(leads) > 0) ? Math.round((Number(v) / Number(leads)) * 100) : null
  const freeLeadsN = (isNil(payFailedN) && isNil(orderCreatedN)) ? null : (Number(orderCreatedN) || 0) + (Number(payFailedN) || 0)
  const payKpis = [
    { label: 'Paid leads', value: NUM(paySuccessTotal), hue: 'green',
      sub: 'Opt-ins who paid ₹199 (online + offline)',
      split: `${NUM(paidLeads)} online · ${NUM(offlinePaid)} offline`, pct: pctLeads(paySuccessTotal) },
    { label: 'Free leads', value: NUM(freeLeadsN), hue: 'orange', pct: pctLeads(freeLeadsN),
      sub: 'Opt-ins who didn’t pay (payment failed + order created)',
      parts: [
        { key: 'created', label: 'Order created', n: orderCreatedN },
        { key: 'failed', label: 'Payment failed', n: payFailedN },
      ] },
  ]

  // ---- business metrics strip (single divided bar below the funnel) ----
  // All from the live dashboard payload. Programme revenue = the Paid amounts the
  // coaches recorded; ROAS uses that alone (same as the KPI tile above). The ₹199
  // tripwire income is shown on its own card but is not part of ROAS.
  const TRIPWIRE = 199
  const orderCreated = orderCreatedN
  const payN = isNil(paidLeads) ? null : paidLeads
  const leadsN = isNil(leads) ? null : leads
  const convN = isNil(conversions) ? null : conversions
  const spendN = isNil(spend) ? null : spend
  const tripN = isNil(tripOrders) ? null : tripOrders
  const tripwireRev = tripN != null ? tripN * TRIPWIRE : null
  // Programme revenue = the amounts the coaches recorded (same as the Sales
  // Board's Revenue), not conversions × the list price.
  const programmeRev = sbRevenue  // the funnel card's Revenue — same as the ROAS tile (2026-12-02)
  const blendedRoas = programmeRev != null && spendN != null && spendN - (tripwireRev || 0) > 0 ? programmeRev / (spendN - (tripwireRev || 0)) : null
  const cplPay = spendN != null && payN ? spendN / payN : null
  const pctPaid = payN != null && leadsN ? Math.round((payN / leadsN) * 100) : null
  const notTraced = report?.untracked?.converted
  const traced = convN != null && notTraced != null ? Math.max(0, convN - notTraced) : null
  // Real share % for the pill on each stat card — only where a ratio is meaningful.
  const totalRev = (tripwireRev || 0) + (programmeRev || 0)
  const pctTripRev = (tripwireRev != null && totalRev) ? Math.round((tripwireRev / totalRev) * 100) : null
  const pctProgRev = (programmeRev != null && totalRev) ? Math.round((programmeRev / totalRev) * 100) : null
  const pctConv = (convN != null && leadsN) ? Math.round((convN / leadsN) * 100) : null
  const bizMetrics = [
    { lab: 'Spend', val: INR(spend), sub: 'total ad spend' },
    { lab: 'Total Leads', val: NUM(leads), sub: 'every checkout started' },
    { lab: 'Free Leads', val: NUM(freeLeadsN), pct: pctLeads(freeLeadsN), pctCtx: 'of leads', sub: 'payment failed + order created' },
    { lab: 'Paid Leads', val: NUM(paidLeads), good: true, pct: pctPaid, pctCtx: 'of leads', sub: pctPaid != null ? `${pctPaid}% of leads` : '' },
    { lab: 'CPL', val: INR(cplPay), sub: 'spend ÷ paid leads' },
    { lab: 'Tripwire ₹199', val: INR(tripwireRev), pct: pctTripRev, pctCtx: 'of rev', sub: tripN != null ? `${NUM(tripN)} payments` : '' },
    { lab: 'Programme', val: INR(programmeRev), good: true, pct: pctProgRev, pctCtx: 'of rev', sub: convN != null ? `${NUM(convN)} sales · amounts collected` : '' },
    { lab: 'ROAS', val: ROASstd(blendedRoas), good: true, sub: (tripwireRev != null && programmeRev != null && spendN != null) ? `${INR(programmeRev)} ÷ (${INR(spendN)} − ${INR(tripwireRev)})` : 'programme ÷ (spend − tripwire)' },
    { lab: 'Sales (all)', val: NUM(conversions), good: true, pct: pctConv, pctCtx: 'conv', sub: traced != null ? `${traced} traced to an ad · ${notTraced || 0} not` : 'programme sales' },
  ]

  // Per-KPI breakdown shown in the click-through alert card: a short formula line
  // plus the component numbers that produced the headline value. Keyed by the KPI
  // label so a clicked card looks up its own detail.
  const kpiDetails = {
    'Cost Per Lead': { formula: onFree ? 'Ad spend ÷ free leads' : 'Ad spend ÷ paid leads (paid orders)', rows: [
      ['Ad spend', INR(spend)], [onFree ? 'Free leads' : 'Paid leads', NUM(baseLeads)], ['CPL', INR2(cplShown)] ] },
    'Paid Leads (Online + Offline)': { formula: 'Online paid orders + offline (manual) payments', rows: [
      ['Online paid', NUM(paidLeads)], ['Offline (manual)', NUM(offlinePaid)],
      ['Share of leads', pctPaid != null ? `${pctPaid}%` : DASH] ] },
    'Consultation': { formula: '1:1 consultations completed', rows: [
      ['Consultations done', NUM(consultation)], ['Total leads', NUM(leads)],
      ['Lead → Consultation', PCT(leadToCons)] ] },
    'Lead → Consultation %': { formula: 'Consultations ÷ leads × 100', rows: [
      ['Consultations', NUM(consultation)], ['Leads', NUM(leads)] ] },
    'Total Conversion': { formula: 'Health-coach paid conversions', rows: [
      ['Conversions', NUM(conversions)], ['Traced to an ad', NUM(traced)], ['Not traced', NUM(notTraced)],
      [CONV_LABEL.replace(' %', ''), PCT(paySuccessToConv)], ['Consultation → Conversion', PCT(consToConv)] ] },
    'Consultation → Conversion %': { formula: 'Conversions ÷ consultations × 100', rows: [
      ['Conversions', NUM(conversions)], ['Consultations', NUM(consultation)] ] },
    [CONV_LABEL]: { formula: `Conversions ÷ ${baseName} × 100`, rows: [
      ['Conversions', NUM(conversions)], [onFree ? 'Free leads' : 'Paid leads', NUM(baseLeads)] ] },
    'ROAS': { formula: 'Revenue (funnel card) ÷ (ad spend − tripwire revenue)', rows: [
      ['Tripwire revenue (₹199 × paid leads)', INR(tripwireRev)], ['Revenue (funnel card)', INR(programmeRev)],
      ['Ad spend', INR(spend)], ['ROAS', ROASstd(blendedRoas)] ] },
    'Tripwire ₹199': { formula: '₹199 × paid leads (paid orders)', rows: [
      ['Paid leads', NUM(paidLeads)], ['Tripwire orders (Pennovate has none)', NUM(tripOrders)], ['Tripwire revenue', INR(tripwireRev)],
      ['Programme revenue', INR(programmeRev)], ['Total revenue', INR(totalRev)] ] },
  }

  // ---- table ----
  const [tableView, setTableView] = useState('ads')
  const [viewMode, setViewMode] = useState('all') // all | marketing | sales — column subset
  const [q, setQ] = useState('')
  const [adFilter, setAdFilter] = useState('all') // all | nozero | active — same as Best running ads
  // Sort is a LIST (priority order). Multi-sort toggle: ON = keep several columns'
  // sorts at once; OFF = only one at a time (a new pick replaces the previous).
  // Best performing first: ROAS is programme revenue / (spend - tripwire), so the highest figure is the best ad. Ads with no
  // ROAS (no spend, or the tripwire covers it) sit below, in the order the server sends them (biggest spend first).
  const [sorts, setSorts] = useState([{ k: 'roas', dir: 'desc' }])
  const [multiSort, setMultiSort] = useState(false)
  const applySort = (k, dir) => setSorts((prev) => {
    if (!multiSort) return [{ k, dir }]
    const i = prev.findIndex((s) => s.k === k)
    if (i >= 0) { const next = [...prev]; next[i] = { k, dir }; return next } // update in place
    return [...prev, { k, dir }] // append as the next-lower priority
  })
  // Per-ad rows — spend from the fact table, app metrics matched by ADnnn code.
  const adRows = useMemo(() => ((report?.ads) || []).map((a) => ({
    name: a.name || a.code, status: a.active === false ? 'PAUSED' : 'ACTIVE', active: a.active,
    campaignName: a.campaignName || DASH,
    code: a.code, adId: a.adId, campaignId: a.campaignId || '', adsetId: a.adsetId || '', account: DASH, spend: a.spend, leads: a.leads,
    paid: a.paid, consultation: a.consultation, conversion: a.converted,
    consToConv: a.consToConv, paySuccessToConv: a.paySuccessToConv, leadToCons: a.leadToCons, diagnostic: a.diagnostic,
    onlineConv: a.onlinePaid, offlineConv: a.offlinePaid, showup: a.showup,
    convRate: a.leads ? (a.converted / a.leads) * 100 : null,
    ctr: a.impressions ? (a.clicks / a.impressions) * 100 : null,
    cpl: a.cpl, cpm: a.impressions ? (a.spend / a.impressions) * 1000 : null, hook: a.hook, hold: a.hold,
    roas: a.roas, onlineRoas: null, offlineRoas: null, _untracked: false,
  })), [report])
  // Per-campaign rollup rows.
  const campRows = useMemo(() => ((report?.campaigns) || []).map((c) => ({
    name: c.name || c.campaignId, campaignId: c.campaignId || '', status: `${c.adCount} ads`, campaignName: DASH, account: DASH,
    spend: c.spend, leads: c.leads, paid: c.paid, consultation: c.consultation, conversion: c.converted,
    consToConv: c.consToConv, paySuccessToConv: c.paySuccessToConv, leadToCons: c.leadToCons, diagnostic: c.diagnostic,
    onlineConv: c.onlinePaid, offlineConv: c.offlinePaid,
    showup: c.showup, convRate: c.leads ? (c.converted / c.leads) * 100 : null, ctr: null,
    cpl: c.cpl, cpm: null, hook: c.hook, hold: c.hold, roas: c.roas, onlineRoas: null, offlineRoas: null, _untracked: false,
  })), [report])
  // Per-adset rollup rows (campaignName kept for context in its own column).
  const adsetRows = useMemo(() => ((report?.adsets) || []).map((c) => ({
    name: c.name || c.adsetId || '(no adset)', adsetId: c.adsetId || '', status: `${c.adCount} ads`, campaignName: c.campaignName || DASH, account: DASH,
    spend: c.spend, leads: c.leads, paid: c.paid, consultation: c.consultation, conversion: c.converted,
    consToConv: c.consToConv, paySuccessToConv: c.paySuccessToConv, leadToCons: c.leadToCons, diagnostic: c.diagnostic,
    onlineConv: c.onlinePaid, offlineConv: c.offlinePaid,
    showup: c.showup, convRate: c.leads ? (c.converted / c.leads) * 100 : null, ctr: null,
    cpl: c.cpl, cpm: null, hook: c.hook, hold: c.hold, roas: c.roas, onlineRoas: null, offlineRoas: null, _untracked: false,
  })), [report])
  // The reconciling "Untracked / Organic" row — leads not tied to a configured ad.
  const untrackedRow = useMemo(() => {
    const u = report?.untracked; if (!u) return null
    return {
      name: 'Untracked / Organic', status: 'no ad', campaignName: DASH, account: DASH,
      spend: null, leads: u.leads, paid: u.paid, consultation: u.consultation, conversion: u.converted,
      consToConv: u.consToConv, paySuccessToConv: u.paySuccessToConv, leadToCons: u.leadToCons, diagnostic: null,
      onlineConv: u.onlinePaid, offlineConv: u.offlinePaid,
      showup: u.showup, convRate: null, ctr: null, cpl: null, cpm: null, hook: null, hold: null,
      roas: null, onlineRoas: null, offlineRoas: null, _untracked: true,
    }
  }, [report])
  const filtered = useMemo(() => {
    const base = tableView === 'campaign' ? campRows : tableView === 'adset' ? adsetRows : adRows
    const s = q.trim().toLowerCase()
    let rows = base
    // Whole-page filters: picked Campaigns / Ad Names narrow the table too.
    if (campaignSel.length) rows = rows.filter((r) => campaignSel.includes(String(r.campaignId)))
    if (adNameSel.length) rows = rows.filter((r) => adNameSel.includes(String(r.code)))
    // Row filter — All (default) | No zero (hide zero-lead rows) | Active (live on Meta now).
    if (adFilter === 'nozero') rows = rows.filter((r) => (r.leads || 0) > 0)
    else if (adFilter === 'active' && tableView === 'ads') rows = rows.filter((r) => r.active === true)
    if (s) rows = rows.filter((r) => `${r.name} ${r.campaignName}`.toLowerCase().includes(s))
    const sorted = [...rows].sort(bySorts(sorts))
    if (tableView === 'ads' && untrackedRow && !s && adFilter === 'all' && !campaignSel.length && !adNameSel.length) sorted.push(untrackedRow) // pinned last
    return sorted
  }, [adRows, campRows, adsetRows, tableView, q, sorts, untrackedRow, adFilter, campaignSel, adNameSel])
  // Data-grounded "why is it like this + how to improve" for the KPI alert card.
  // Deterministic — the same spirit as the AI-analysis engine below: it reads the
  // real numbers and THIS account's own ads, so every line cites an actual figure
  // (worst/cheapest ads by name, the account CPL average) instead of guessing.
  const diagnoseKpi = (label) => {
    const PAY_LABEL = { paidLeads: 'Paid leads', freeLeads: 'Free leads' }
    // Scope the ad set to the TOP filters (same rule as the table), so the advice
    // matches what's on screen. When one ad is picked, `single` is that ad and the
    // copy speaks about it specifically instead of "your ads" in general.
    let scoped = adRows
    if (campaignSel.length) scoped = scoped.filter((r) => campaignSel.includes(String(r.campaignId)))
    if (adNameSel.length) scoped = scoped.filter((r) => adNameSel.includes(String(r.code)))
    const single = adNameSel.length === 1
      ? (scoped.find((r) => String(r.code) === String(adNameSel[0])) || scoped[0] || null)
      : (scoped.length === 1 ? scoped[0] : null)
    // Account-wide average CPL — the yardstick a single selected ad is judged by.
    const acctWithLeads = adRows.filter((a) => (a.leads || 0) > 0 && a.cpl != null)
    const avgCpl = acctWithLeads.length ? acctWithLeads.reduce((s, a) => s + a.cpl, 0) / acctWithLeads.length : null
    const withLeads = scoped.filter((a) => (a.leads || 0) > 0 && a.cpl != null)
    const dear = withLeads.filter((a) => avgCpl && a.cpl > avgCpl * 1.4 && a.leads >= 5)
      .sort((a, b) => b.cpl - a.cpl).slice(0, 3)
    const cheapWinner = withLeads.filter((a) => (a.conversion || 0) >= 1).sort((a, b) => a.cpl - b.cpl)[0]
    const burners = scoped.filter((a) => (a.spend || 0) >= 2000 && (a.leads || 0) === 0)
      .sort((a, b) => (b.spend || 0) - (a.spend || 0)).slice(0, 3)
    const orderRate = (paidLeads != null && leads) ? Math.round((paidLeads / leads) * 100) : null
    const names = (arr, fmt) => arr.map(fmt).join(', ')
    // Scope chip — makes it explicit WHAT the diagnosis is about (which ad(s) /
    // campaign(s) + which payment-status segment is active up top).
    const scopeBits = []
    if (single) scopeBits.push(single.name)
    else if (adNameSel.length) scopeBits.push(`${adNameSel.length} ads`)
    else if (campaignSel.length) scopeBits.push(`${campaignSel.length} campaign${campaignSel.length > 1 ? 's' : ''}`)
    if (funnelPay !== 'all' && PAY_LABEL[funnelPay]) scopeBits.push(PAY_LABEL[funnelPay])
    const scope = scopeBits.join(' · ') || 'All ads'
    const wrap = (d) => (d ? { ...d, scope } : null)
    const forWhom = single ? single.name : (adNameSel.length ? 'the selected ads' : campaignSel.length ? 'the selected campaign(s)' : 'all ads')

    switch (label) {
      case 'Cost Per Lead': {
        if (single) {
          const cpl = single.cpl
          const rel = (cpl != null && avgCpl) ? Math.round((cpl / avgCpl - 1) * 100) : null
          const why = [`For ${single.name}: CPL = ad spend ÷ ${onFree ? 'free leads' : 'payment success'} = ${INR(spend)} ÷ ${NUM(baseLeads)} = ${INR2(cplShown)}.`]
          if (rel != null) why.push(rel > 0
            ? `That's about ${rel}% above your ${INR(avgCpl)} account average — this ad is on the expensive side.`
            : `That's around ${Math.abs(rel)}% below your ${INR(avgCpl)} account average — this ad is efficient.`)
          if (orderRate != null) why.push(`Only ${orderRate}% of its leads become a paid order, so much of the spend buys checkouts that don't convert.`)
          const fixes = []
          if (rel == null || rel > 0) {
            fixes.push("Re-cut this ad's first 3 seconds with a stronger hook and test a fresh creative — weak CTR is the usual cause of a high CPL.")
            fixes.push('Narrow its audience to higher-intent segments; if CPL stays high after a test, pause it and move the budget to a cheaper converting ad.')
          } else {
            fixes.push('This ad is cheap — raise its budget 20–30% every few days while the CPL holds, and duplicate it into fresh audiences.')
          }
          if (orderRate != null && orderRate < 40) fixes.push('Improve the landing-page → order step (clearer offer, shorter form, checkout urgency) so the same clicks yield more paid orders.')
          return wrap({ why, fixes, benchmark: avgCpl != null ? `Account avg ${INR(avgCpl)} / lead` : null })
        }
        const why = [`CPL = ad spend ÷ ${onFree ? 'free leads' : 'payment success'} = ${INR(spend)} ÷ ${NUM(baseLeads)} = ${INR2(cplShown)} for ${forWhom}.`]
        if (avgCpl != null) why.push(`Across the ads in view the average is ${INR(avgCpl)}/lead — the blended number is pulled up by the priciest ones.`)
        if (orderRate != null) why.push(`Only ${orderRate}% of leads turn into a paid order, so you're paying for many checkouts that never convert.`)
        const fixes = []
        if (dear.length) fixes.push(`Pause or refresh your most expensive ads — ${names(dear, (a) => `${a.name} (${INR(a.cpl)}/lead)`)} — each sits well above the ${INR(avgCpl)} average.`)
        if (burners.length) fixes.push(`Kill budget-burners with spend but zero leads: ${names(burners, (a) => `${a.name} (${INR(a.spend)} spent)`)}.`)
        if (cheapWinner) fixes.push(`Move that budget to your cheapest converting ad, ${cheapWinner.name} (${INR(cheapWinner.cpl)}/lead) — scale it 20–30% while the CPL holds.`)
        fixes.push('Lift creative CTR and the first-3-second hook — cheaper clicks lower CPL directly.')
        fixes.push('Tighten targeting toward higher-intent audiences so a bigger share of clicks become leads.')
        if (orderRate != null && orderRate < 40) fixes.push('Raise landing-page → order conversion (clearer offer, shorter form, checkout urgency) so the same spend buys more paid orders.')
        return wrap({ why, fixes, benchmark: avgCpl != null ? `Account avg ${INR(avgCpl)} / lead` : null })
      }
      case 'ROAS': {
        const why = [`ROAS = revenue ÷ (ad spend − tripwire revenue) = ${INR(programmeRev)} ÷ (${INR(spend)} − ${INR(tripwireRev)}) = ${ROASstd(blendedRoas)} for ${forWhom}.`,
          `Higher is better: 1.00 means the programme sales exactly paid back the ad cost left after the ₹199s. It rises when more of the paying leads convert, the amount per sale goes up or spend per sale falls.`]
        // Break-even cost per sale = the average amount actually collected per sale.
        const avgSale = programmeRev != null && convN ? programmeRev / convN : null
        const fixes = []
        if (single) {
          fixes.push(avgSale != null
            ? `Judge ${single.name} on cost per sale: if it's above ${INR(avgSale)} (the average collected per sale) it's underwater — tighten targeting or pause it; if below, scale it.`
            : `Judge ${single.name} on cost per sale against the average amount collected per sale — tighten or pause it if it costs more than it brings in.`)
        } else {
          if (dear.length) fixes.push(`Cut spend on high-CPL ads (${names(dear, (a) => a.name)}) that rarely convert.`)
          if (cheapWinner) fixes.push(`Scale the winner ${cheapWinner.name} and duplicate its creative into fresh audiences.`)
        }
        fixes.push('Lift the consult → close rate — a small close-rate gain flows straight to ROAS.')
        fixes.push('Add order bumps / upsells to raise revenue per customer without more spend.')
        return wrap({ why, fixes, benchmark: 'Under 1.00 = ad cost paid back' })
      }
      case 'Paid Leads (Online + Offline)': {
        const why = [`${NUM(paySuccessTotal)} paid = ${NUM(paidLeads)} online + ${NUM(offlinePaid)} offline (manual) for ${forWhom}.`]
        if (pctPaid != null) why.push(`That's ${pctPaid}% of ${NUM(leads)} leads${single ? ` on ${single.name}` : ''} — the rest started a checkout but didn't complete payment.`)
        const fixes = [
          'Auto-follow-up abandoned checkouts by WhatsApp within minutes of drop-off.',
          'Reduce checkout friction: fewer fields, UPI + card + one-tap retry.',
          'Run a same-day manual-recovery follow-up on every failed payment.',
          'Offer an offline/manual payment path for buyers who struggle at the gateway.',
        ]
        return wrap({ why, fixes, benchmark: pctPaid != null ? `${pctPaid}% of leads paid` : null })
      }
      case 'Total Conversion': {
        const why = [`${NUM(conversions)} health-coach conversions from ${NUM(consultation)} consultations (${PCT(consToConv)}) and ${NUM(baseLeads)} ${onFree ? 'free leads' : 'payment successes'} (${PCT(paySuccessToConv)}) for ${forWhom}.`]
        const fixes = [
          'Coach the closers on objection handling and urgency on the 1:1 call.',
          'Book every paid lead into a consult within 24–48h — un-booked buyers go cold.',
          'Tighten qualification so consults are with buyers who fit the programme.',
        ]
        return wrap({ why, fixes, benchmark: null })
      }
      case 'Consultation':
        return wrap({ why: [`${NUM(consultation)} of ${NUM(leads)} leads completed a 1:1 (${PCT(leadToCons)}) for ${forWhom}.`],
          fixes: ['Call and WhatsApp-remind every paid lead within the hour to book the 1:1.',
            'Reschedule no-shows automatically the same day.',
            'Assign each lead to a setter immediately — unassigned leads stall.'], benchmark: null })
      case 'Lead → Consultation %':
        return wrap({ why: [`Consultations ÷ leads = ${NUM(consultation)} ÷ ${NUM(leads)} = ${PCT(leadToCons)} for ${forWhom}.`],
          fixes: ['Speed up first contact (call within the hour) and add a reminder cadence.',
            'Make booking one tap from the confirmation / WhatsApp.'], benchmark: null })
      case 'Consultation → Conversion %':
        return wrap({ why: [`Conversions ÷ consultations = ${NUM(conversions)} ÷ ${NUM(consultation)} = ${PCT(consToConv)} for ${forWhom}.`],
          fixes: ['Review 3–5 recorded consults and tighten the close and price framing.',
            'Add a limited-time incentive to lift the on-call decision.'], benchmark: null })
      case CONV_LABEL:
        return wrap({ why: [`Conversions ÷ ${baseName} = ${NUM(conversions)} ÷ ${NUM(baseLeads)} = ${PCT(paySuccessToConv)} for ${forWhom} — ${onFree ? 'of the leads who never paid the ₹199, how many still converted' : 'of everyone who paid, how many actually converted'}.`],
          fixes: ['Find the weakest stage (consult booking, show-up, or close) and fix that one first.',
            'Follow up every paid-but-unbooked lead — a payment with no consult rarely converts.'], benchmark: null })
      case 'Tripwire ₹199':
        return wrap({ why: [`₹199 × ${NUM(tripOrders)} tripwire orders = ${INR(tripwireRev)} of low-ticket revenue for ${forWhom}; programme revenue is ${INR(programmeRev)}.`],
          fixes: ['More online paid orders raise tripwire revenue and lower CPL — improve checkout conversion.',
            'Use the tripwire buyer list as a warm audience for the programme offer.'], benchmark: null })
      default:
        return null
    }
  }

  // Clicking a header opens a small Highest / Lowest menu anchored under it.
  const [sortMenu, setSortMenu] = useState(null) // { k, left, top } | null
  useEffect(() => {
    if (!sortMenu) return undefined
    const close = () => setSortMenu(null)
    window.addEventListener('scroll', close, true); window.addEventListener('resize', close)
    return () => { window.removeEventListener('scroll', close, true); window.removeEventListener('resize', close) }
  }, [sortMenu])
  const sortLabel = AD_COLS.find((c) => c.k === sorts[0]?.k)?.label || sorts[0]?.k || ''
  // Pagination — dynamic page size (10 / 25 / 50 / 100 / All).
  const [pageSize, setPageSize] = useState(25)
  const [page, setPage] = useState(1)
  const wrapRef = useRef(null) // table scroll container → drives the custom scrollbar
  const pageCount = pageSize === 'all' ? 1 : Math.max(1, Math.ceil(filtered.length / pageSize))
  const safePage = Math.min(page, pageCount)
  const paged = pageSize === 'all' ? filtered : filtered.slice((safePage - 1) * pageSize, safePage * pageSize)
  useEffect(() => { setPage(1) }, [tableView, q, adFilter, campaignSel, adNameSel, sorts, funnel, from, to, pageSize])
  // Campaign view is an accordion (like Best running ads): a campaign row expands
  // to reveal the ads inside it. Grouped by campaignId; collapsed by default.
  const adsByCampaign = useMemo(() => {
    const m = new Map()
    for (const a of adRows) { const k = a.campaignId || '_'; if (!m.has(k)) m.set(k, []); m.get(k).push(a) }
    for (const list of m.values()) list.sort(bySorts(sorts))
    return m
  }, [adRows, sorts])
  // Same, grouped by adset — powers the adset accordion. Ads carry adsetId from the report.
  const adsByAdset = useMemo(() => {
    const m = new Map()
    for (const a of adRows) { const k = a.adsetId || '_'; if (!m.has(k)) m.set(k, []); m.get(k).push(a) }
    for (const list of m.values()) list.sort(bySorts(sorts))
    return m
  }, [adRows, sorts])
  const [expanded, setExpanded] = useState(() => new Set())
  const toggleExp = (id) => setExpanded((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n })
  useEffect(() => { setExpanded(new Set()) }, [tableView, funnel, from, to])
  // Grand total of leads across the current view (ads / adsets / campaigns) →
  // each row's Portion = its leads ÷ this total. Recomputes when the view changes.
  const totalLeads = useMemo(
    () => filtered.reduce((s, r) => s + (Number(r.leads) || 0), 0), [filtered])
  // Rank only makes sense with a SINGLE sort key. Multi-sort → no ranks (the Rank
  // column is dropped from `cols` below). With one sort, rank by that metric's
  // value best-first (highest = 1), independent of the asc/desc DISPLAY order — so
  // sorting "lowest first" still shows each row's real position. Child ads in the
  // accordion aren't in `filtered`, so they show no rank (—).
  const rankOf = useMemo(() => {
    if (multiSort) return new Map()
    const key = sorts[0]?.k || 'leads'
    // Best first means the SMALLEST CPL (lower is better there) and the largest of everything else, ROAS included. A row with no
    // value for the column has no rank rather than being ranked last on a made-up zero.
    const lowerBetter = key === 'cpl'
    const ranked = filtered.filter((r) => !isNil(r[key]) && !r._untracked)
      .sort((a, b) => (lowerBetter ? Number(a[key]) - Number(b[key]) : Number(b[key]) - Number(a[key])))
    return new Map(ranked.map((r, i) => [r, i + 1]))
  }, [filtered, sorts, multiSort])
  // Visible columns = the View subset (in its own order), else every column.
  // Rank is additionally hidden whenever multi-sort is on.
  const cols = useMemo(() => {
    const base = VIEW_COLS[viewMode]
      ? VIEW_COLS[viewMode].map((k) => AD_COLS.find((c) => c.k === k)).filter(Boolean)
      : AD_COLS
    return multiSort ? base.filter((c) => c.k !== 'rank') : base
  }, [viewMode, multiSort])
  const cellContent = (r, c) => {
    if (c.kind === 'status') return <StatusPill status={r.status} />
    if (c.kind === 'rank') {
      const rk = rankOf.get(r)
      if (!rk) return DASH
      // Top 3 → gold/silver/bronze medal images; the rest keep the numbered pill.
      return rk <= 3
        ? <img className="ma-rank-medal" src={`/media/s3/static/medal-${rk}.png`} alt={`Rank ${rk}`} />
        : <span className="ma-rank">{rk}</span>
    }
    if (c.kind === 'diag') return r.diagnostic ? <b className={`ma-diag ma-diag--${diagClass(r.diagnostic)}`}>{r.diagnostic}</b> : DASH
    if (c.kind === 'portion') {
      const pct = totalLeads > 0 ? ((Number(r.leads) || 0) / totalLeads) * 100 : 0
      return (
        <span className="ma-portion" title={`${pct.toFixed(1)}% of ${totalLeads} total leads`}>
          <span className="ma-portion-track"><span className="ma-portion-fill" style={{ width: `${Math.min(100, pct)}%` }} /></span>
          <span className="ma-portion-pct">{pct.toFixed(1)}%</span>
        </span>
      )
    }
    return fmtCell(c.kind, r[c.k])
  }
  // Numeric (clickable) column kinds — text / status / diagnostic are not.
  const isNumKind = (k) => k === 'num' || k === 'inr' || k === 'pct' || k === 'ratio' || k === 'roas'

  // Click behaviour — same as Best running ads: ad NAME plays the creative,
  // NUMBER cells open the leads behind that metric.
  const [adModal, setAdModal] = useState(null)
  const [leadsModal, setLeadsModal] = useState(null)
  const [kpiModal, setKpiModal] = useState(null)   // clicked KPI card → alert-card breakdown
  const COL_METRIC = {
    paid: 'paid', consultation: 'consult', conversion: 'converted',
    consToConv: 'converted', paySuccessToConv: 'converted', leadToCons: 'consult',
    onlineConv: 'paid', offlineConv: 'offline',
  }
  const openCreative = (r) => {
    if (!r.adId) return
    setAdModal({ ad: {
      adId: r.adId, name: r.name, leads: r.leads, paid: r.onlineConv, conversion: r.conversion,
      spend: r.spend, cpl: r.cpl, roas: r.roas,
      paySuccessToConv: r.onlineConv ? r.conversion / r.onlineConv : null,
    } })
  }
  const openLeads = (title, codes, col) => {
    const metric = COL_METRIC[col?.k] || 'all'
    setLeadsModal({ title, subtitle: 'Ad', codes: (codes || []).filter(Boolean),
      metric, metricLabel: metric !== 'all' ? col.label : '' })
  }

  return (
    <div className="ma">
      {/* filter bar — desktop only; collapses behind the mobile Filter button below. */}
      <div className="ma-card ma-filters ma-filters-desktop">
        <div className="ma-filtcol">
          {/* Same rich picker as the Dashboard — presets sidebar + dual-month
              calendar, IST. Owns its own from/to and reports concrete dates up. */}
          <TimeRangePicker from={from} to={to}
            defaultPreset="last7" storageKey="ma-range"
            onChange={(f, t) => { setFrom(f); setTo(t) }} />
        </div>
        {/* Dates · funnels · level sit in ONE row (the user's call, 2026-11-14): the two
            toggle boxes are direct items of the bar, which only wraps when the screen is too narrow.
            The funnels as buttons (All funnels · 199 MHS · 199 TFS · 50 MHS · 50 Organic · Pennovate · Incoming) instead of a dropdown.
            "All funnels" clears the pick; the others toggle, so two or three can be combined. */}
          <div className="ma-seg" role="group" aria-label="Funnels">
            <button type="button" className={`ma-chip ${!funnelSel || funnelSel.length === 0 || funnelSel.length === allFunnelValues.length ? 'is-on' : ''}`}
              onClick={() => setFunnelSel(null)}>All funnels</button>
            {shownFunnelOpts.map((o) => {
              const on = !!funnelSel && funnelSel.length > 0 && funnelSel.length < allFunnelValues.length && funnelSel.includes(o.value)
              return (
                <button key={o.value} type="button" className={`ma-chip ${on ? 'is-on' : ''}`} aria-pressed={on}
                  onClick={() => {
                    const cur = funnelSel && funnelSel.length && funnelSel.length < allFunnelValues.length ? funnelSel : []
                    const next = cur.includes(o.value) ? cur.filter((v) => v !== o.value) : [...cur, o.value]
                    setFunnelSel(next.length === 0 || next.length === allFunnelValues.length ? null : next)
                  }}>{o.label}</button>
              )
            })}
          </div>
          {/* Level: All · L1 · L2 as a toggle, right after the funnels. */}
          <div className="ma-seg" role="group" aria-label="Level">
            {LEVEL_OPTS.map((o) => (
              <button key={o.value || 'all'} type="button" className={`ma-chip ${level === o.value ? 'is-on' : ''}`}
                aria-pressed={level === o.value} title={o.title} onClick={() => setLevel(o.value)}>{o.label}</button>
            ))}
          </div>
      </div>

      {/* Mobile only: same 4 controls, collapsed behind one "Filter" button. */}
      <div className="ma-mobfilter-wrap">
        <button type="button" className={`sd-mobfilter-btn ${maMobileFilterOpen ? 'is-on' : ''}`}
          onClick={() => setMaMobileFilterOpen((v) => !v)}>
          <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3" /></svg>
          Filter
        </button>
        {maFilterActive && <button type="button" className="al-clearbtn sd-mobclear" onClick={clearMaFilter} aria-label="Clear filters" title="Clear filters">×</button>}
        <PhoneFilterDrawer open={maMobileFilterOpen} onClose={() => setMaMobileFilterOpen(false)}
          topics={[
            { id: 'date', label: 'Date', kind: 'range', value: { from, to }, defaultValue: { from: maDefaultRange.from, to: maDefaultRange.to }, allLabel: 'All dates' },
            { id: 'funnel', label: 'Funnels', kind: 'multi', options: shownFunnelOpts, value: effFunnelSel, defaultValue: allFunnelValues, allLabel: 'All funnels' },
            { id: 'level', label: 'Level', kind: 'radio', options: LEVEL_OPTS_FULL, value: level, defaultValue: '', allLabel: 'All levels' },
          ]}
          onApply={(d) => {
            setFrom(d.date.from || ''); setTo(d.date.to || '')
            setFunnelSel(d.funnel.length === allFunnelValues.length ? null : d.funnel)
            setLevel(d.level || '')
          }} />
      </div>

      {err && <div className="ma-card ma-err">Couldn’t load analytics: {err}</div>}

      {/* 3) middle row: funnel + KPI rail */}
      <div className="ma-midrow">
        {/* Left column: the funnel card, then "Where the leads are now" under it. */}
        <div className="ma-leftcol">
        <div className="ma-card ma-funnel-card">
          {/* Payment-state filter (left) + Spent card (right) share one line. */}
          <div className="ma-funnel-head">
            <div className="ma-pill">
              {[['all', 'All', 'All leads'], ['paidLeads', 'Paid', 'Paid leads'], ['freeLeads', 'Free', 'Free leads']].map(([v, l, full]) => (
                <button key={v} type="button" title={full} aria-label={full} className={`ma-pill-seg ${funnelPay === v ? 'is-on' : ''}`} onClick={() => setFunnelPay(v)}>{l}</button>
              ))}
            </div>
            <div className="ma-spent-card">
              <span className="ma-spent-lab">Spent</span>
              <span className="ma-spent-val">{INR(spend)}</span>
            </div>
          </div>
          <PerformanceFunnel steps={funnelSteps} />
          <div className="ma-funnel-basis">
            <FunnelBasisToggle value={basis} onChange={setBasis} />
            <div className="ma-spent-card ma-revenue-card">
              <span className="ma-spent-lab">Revenue</span>
              <span className="ma-spent-val">{INR(sbRevenue)}</span>
            </div>
          </div>
        </div>
          {/* Where the leads are now, under the funnel (the old copy's layout, 2026-11-16). */}
          <LeadSnapshot data={aud.data} open={aud.open} />
        </div>
        {/* Right column: the KPI card, then the Leads | Free leads cards under it. */}
        <div className="ma-kpicol">
          <div className="ma-card ma-kpicard">
            <div className="ma-kpirail">
              {kpis.map((k) => {
                const name = tileName(k.label)
                const open = () => (k.card
                  ? setLeadsModal({ title: name, subtitle: 'Dashboard', card: k.card, pay: funnelPay })
                  : setKpiModal({ id: k.label, label: name, value: k.value, sub: k.sub, detail: kpiDetails[k.label] }))
                return (
                <div className={`rep-card rep-card--click ${k.cls || ''}`} key={k.label}
                  role="button" tabIndex={0} title={k.card ? 'See these leads' : 'View breakdown'}
                  onClick={open}
                  onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open() } }}
                  style={k.newRow ? { gridColumnStart: 1 } : undefined}>
                  <span className="rep-num">{k.node || k.value}</span>
                  <span className="rep-lbl">{name}{k.sub && <InfoTip text={k.sub} />}</span>
                </div>
                )
              })}
            </div>
          </div>
          {/* Leads | Free leads, under the KPI card. The free card is wider and splits
              into its two kinds (order created · payment failed) as small chips. */}
          <div className="ma-payrow">
            {payKpis.map((k) => (
              <div className={`ma-stat ma-stat--${k.hue}${k.parts ? ' ma-stat--free' : ''}`} key={k.label}>
                <div className="ma-stat-lab">
                  <span>{k.label}</span>
                  {k.sub && <InfoTip text={k.sub} />}
                </div>
                <div className="ma-stat-val">{k.value}</div>
                {k.split && <div className="ma-pay-split">{k.split}</div>}
                {k.parts && (
                  <div className="ma-free-parts">
                    {k.parts.map((p) => {
                      const pp = pctLeads(p.n)
                      return (
                        <span key={p.key} className={`ma-free-part ma-free-part--${p.key}`}
                          title={`${p.label}: ${NUM(p.n)}${pp != null ? ` · ${pp}% of opt-ins` : ''}`}>
                          <i aria-hidden="true" />
                          <span>{p.label}</span>
                          <b>{NUM(p.n)}</b>
                          {pp != null && <em>· {pp}%</em>}
                        </span>
                      )
                    })}
                  </div>
                )}
                {k.pct != null && <span className="ma-stat-pill">{k.pct}% of opt-ins</span>}
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Audience — the old copy's design (the user's call, 2026-11-16), same
          funnel(s) and dates as the rest of the page. */}
      <WhenNear minHeight={600}>
        <AudienceSection data={aud.data} open={aud.open} funnelLabels={funnelLabels} />
      </WhenNear>
      {aud.modal}

      {/* Header sort menu — Highest / Lowest for the clicked column. */}
      {sortMenu && createPortal(
        <>
          <div className="ma-sortmenu-back" onMouseDown={() => setSortMenu(null)} />
          <div className="ma-sortmenu" style={{ position: 'fixed', left: sortMenu.left, top: sortMenu.top }}>
            <button type="button" className={`ma-sortmenu-opt ${sorts.some((s) => s.k === sortMenu.k && s.dir === 'desc') ? 'is-on' : ''}`}
              onClick={() => { applySort(sortMenu.k, 'desc'); setSortMenu(null) }}>↑ Highest</button>
            <button type="button" className={`ma-sortmenu-opt ${sorts.some((s) => s.k === sortMenu.k && s.dir === 'asc') ? 'is-on' : ''}`}
              onClick={() => { applySort(sortMenu.k, 'asc'); setSortMenu(null) }}>↓ Lowest</button>
          </div>
        </>, document.body)}

      {/* KPI card click → alert-card style breakdown (formula + component metrics). */}
      {kpiModal && createPortal(
        <div className="ma-kpimodal-overlay" onClick={() => setKpiModal(null)}>
          <div className="ma-kpimodal" role="dialog" aria-modal="true" aria-label={kpiModal.label}
            onClick={(e) => e.stopPropagation()}>
            <button type="button" className="ma-kpimodal-x" aria-label="Close" onClick={() => setKpiModal(null)}>×</button>
            <div className="ma-kpimodal-head">
              <span className="ma-kpimodal-val">{kpiModal.value}</span>
              <span className="ma-kpimodal-lab">{kpiModal.label}</span>
              {kpiModal.detail?.formula && <span className="ma-kpimodal-formula">{kpiModal.detail.formula}</span>}
            </div>
            {kpiModal.detail?.rows?.length ? (
              <div className="ma-kpimodal-rows">
                {kpiModal.detail.rows.map(([lab, val]) => (
                  <div className="ma-kpimodal-row" key={lab}>
                    <span>{lab}</span><b>{val}</b>
                  </div>
                ))}
              </div>
            ) : (
              <p className="ma-kpimodal-empty">{kpiModal.sub || 'No breakdown available.'}</p>
            )}
            {(() => {
              const diag = diagnoseKpi(kpiModal.id || kpiModal.label)
              if (!diag) return null
              return (
                <div className="ma-kpimodal-diag">
                  <div className="ma-kpimodal-diag-head">
                    <span className="ma-diag-badge"><Svg d={Ico.spark} size={13} /> Diagnosis</span>
                    {diag.scope && <span className="ma-diag-scope" title="Matches the filters up top">{diag.scope}</span>}
                    {diag.benchmark && <span className="ma-diag-bench">{diag.benchmark}</span>}
                  </div>
                  <div className="ma-diag-sec">
                    <span className="ma-diag-k ma-diag-k--why">Why it's like this</span>
                    {diag.why.map((t, i) => <p key={i}>{t}</p>)}
                  </div>
                  <div className="ma-diag-sec">
                    <span className="ma-diag-k ma-diag-k--fix"><Svg d={Ico.bulb} size={12} /> How to improve</span>
                    <ul>{diag.fixes.map((t, i) => <li key={i}>{t}</li>)}</ul>
                  </div>
                </div>
              )
            })()}
          </div>
        </div>, document.body)}

      {adModal && <AdDetailModal ad={adModal.ad} onClose={() => setAdModal(null)} />}
      {leadsModal && (
        <LeadsModal
          title={leadsModal.title}
          subtitle={leadsModal.subtitle}
          metricLabel={leadsModal.metricLabel}
          barGroupBy={leadsModal.card === 'untouched24h' ? 'setter' : 'hc'}
          fetchLeads={() => (leadsModal.card
            ? adminApi.dashboardLeads({ funnel, from, to, card: leadsModal.card, basis, pay: leadsModal.pay })
            : adminApi.adLeads({ funnel, from, to, metric: leadsModal.metric, codes: leadsModal.codes.join(',') }))}
          onClose={() => setLeadsModal(null)}
        />
      )}
    </div>
  )
}

