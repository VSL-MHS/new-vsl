// RB Module → VSL Funnel (the user's call, 2026-11-19): "every step from the
// first ad impression to an L2 enrollment", brought in from the RB Module of the
// external Marketing Dashboard V2 design (…chatgpt.site/#rb-vsl-funnel).
//
// A native React port (not a framed copy like Sales → Organic): the source is a
// small self-contained script with its own look, so rebuilding it on the app's
// own pieces — tone stat cards, segmented toggles, underline tabs, neutral
// panels and tables — is what makes it match the rest of the app in light and
// dark, and lets the data be swapped for real numbers later in one place
// (rbData.js).
//
// LIVE DATA (the user's call, 2026-11-19): GET /rb-vsl (routes/rb-vsl.js) —
// the WHOLE APP — every funnel, = Sales Board "All funnels" (2026-11-24; was 199 - MHS only), the lead cohort dated by registration day, Free / Paid
// split by the ₹199 booking payment, L2 = approved conversions not at Level 1,
// collected = the coach's Paid amount. What the app doesn't track (VSL watch,
// L2 refunds / cancellations) shows "—" · Not tracked yet.
//
// Kept from the source: date presets + custom dates, the 12 headline cards in
// the same order (each opens its formula), the two monthly meters with the
// Settings pop-up (targets saved per month in this browser, as in the source),
// the funnel journey, the consultations table + refunds, and the ad table
// (presets, column picker, saved presets, drag-to-reorder columns, sort, search,
// paging, totals row, CSV export) with its per-ad detail pop-up.
// Left out on purpose: the source's own sidebar, theme switch, Menu button and
// "Design prompt" (a build brief for designers, not a page feature).
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import useScrollLock from '../useScrollLock.js'
import { adminApi } from '../adminApi.js'
import Loader from '../Loader.jsx'
import TimeRangePicker from '../TimeRangePicker.jsx'
import { L2_SALE_PRICE, NOT_TRACKED, TRIPWIRE_PRICE, aggregate, addDays, daysInMonth, makeDataset, monthlyProgress, percent, todayIst } from './rbData.js'
import './rb-module.css'

// ---- formatting --------------------------------------------------------------
const nf = new Intl.NumberFormat('en-IN')
const nf2 = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 })
const fin = (v) => typeof v === 'number' && Number.isFinite(v)
const count = (v) => (fin(v) ? nf.format(Math.round(v)) : '—')
const money = (v) => (fin(v) ? `₹${nf.format(Math.round(v))}` : '—')
const cost = (v) => (fin(v) ? `₹${nf2.format(v)}` : '—')
const rate = (v) => (fin(v) ? `${v.toFixed(1).replace(/\.0$/, '')}%` : '—')
const ratio = (v) => (fin(v) ? `${v.toFixed(2)}×` : '—')
const dateText = (v) => new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${v}T12:00:00Z`))
const monthText = (ym) => new Intl.DateTimeFormat('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${ym}-01T12:00:00Z`))
const display = (v, type) => (type === 'money' ? money(v) : type === 'cost' ? cost(v) : type === 'rate' ? rate(v)
  : type === 'ratio' ? ratio(v) : type === 'seconds' ? (v ? `${v} sec` : '—') : type === 'text' ? (v ?? '—') : count(v))

// ---- the ad's creative: video plays, image shows (the user's call, 2026-11-19) ----
// Only the media on a dark backdrop — no card, title or buttons (the user's call);
// a round × and Escape / backdrop click close it. The video is fetched on open
// through the existing /meta-ad-video route (a signed Meta URL, never stored);
// the still image comes with /rb-vsl and is the fallback.
function AdMediaModal({ ad, onClose }) {
  useScrollLock(true)
  const isVideo = ad.format === 'Video'
  const [st, setSt] = useState({ loading: isVideo && Boolean(ad.metaAdId), videoUrl: null, embedUrl: null, error: '' })
  const [videoBroken, setVideoBroken] = useState(false)
  const [imgBroken, setImgBroken] = useState(false)
  const videoRef = useRef(null)
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onCloseRef.current() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  useEffect(() => {
    if (!isVideo || !ad.metaAdId) return undefined
    let alive = true
    adminApi.metaAdVideo(ad.metaAdId, null)
      .then((d) => { if (alive) setSt({ loading: false, videoUrl: d.videoUrl || null, embedUrl: d.embedUrl || null, error: d.videoUrl || d.embedUrl ? '' : 'No playable video on this ad.' }) })
      .catch((e) => { if (alive) setSt({ loading: false, videoUrl: null, embedUrl: null, error: e.message || 'The video could not be loaded.' }) })
    return () => { alive = false }
  }, [isVideo, ad.metaAdId])
  // React doesn't put `muted` on the element as an attribute, so the browser's
  // autoplay rule can block the start — set it on the element and play here.
  useEffect(() => {
    const v = videoRef.current
    if (!v || !st.videoUrl) return
    v.muted = true
    const p = v.play()
    if (p && typeof p.catch === 'function') p.catch(() => {})
  }, [st.videoUrl])
  const playable = st.videoUrl && !videoBroken
  const showImage = ad.image && !imgBroken && !st.loading && !playable && !st.embedUrl
  const nothing = !st.loading && !playable && !st.embedUrl && !showImage
  return createPortal(
    <div className="adm-overlay rbm-overlay rbm-player" onClick={onClose} role="dialog" aria-modal="true" aria-label={`AD${ad.id} ${isVideo ? 'video' : 'image'}`}>
      <div className="rbm-player-box" onClick={(e) => e.stopPropagation()}>
        {st.loading && <div className="rbm-player-spin" aria-label="Loading the video" />}
        {playable && (
          // eslint-disable-next-line jsx-a11y/media-has-caption
          <video ref={videoRef} className="rbm-player-media" src={st.videoUrl} poster={ad.image || undefined}
            controls autoPlay muted playsInline onError={() => setVideoBroken(true)} />
        )}
        {!playable && st.embedUrl && (
          <iframe className="rbm-player-media rbm-player-embed" src={st.embedUrl} title={`AD${ad.id} video`} allow="autoplay; encrypted-media" allowFullScreen />
        )}
        {showImage && <img className="rbm-player-media" src={ad.image} alt={`AD${ad.id} creative`} onError={() => setImgBroken(true)} />}
        {nothing && <p className="rbm-player-msg">{st.error || (isVideo ? 'This ad’s video isn’t available.' : 'This ad’s image isn’t available.')}</p>}
        <button type="button" className="rbm-player-x" onClick={onClose} aria-label="Close"><Ico name="close" size={18} /></button>
      </div>
    </div>,
    document.body,
  )
}

// ---- icons (the source's line icons) -------------------------------------------
const ICONS = {
  money: <><rect x="3" y="5" width="18" height="14" rx="3" /><path d="M3 9h18m-5 5h2" /></>,
  people: <><circle cx="9" cy="7" r="3" /><path d="M3 20v-3a5 5 0 0 1 10 0v3m3-15a3 3 0 0 1 0 6m3 9v-3a5 5 0 0 0-3-4" /></>,
  leaf: <><path d="M19 4C7 3 3 9 6 15s14 3 13-11Z" /><path d="m4 21 10-12" /></>,
  coin: <><circle cx="12" cy="12" r="9" /><path d="M14.5 8H11a2 2 0 0 0 0 4h2a2 2 0 0 1 0 4H9.5m2.5-10v2m0 8v2" /></>,
  cost: <path d="M5 5h14M5 9h14m-9-4c7 0 7 8 0 8H6l9 7" />,
  diamond: <path d="m3 8 4-5h10l4 5-9 13L3 8Zm0 0h18M7 3l5 18L17 3" />,
  chart: <path d="M3 3v18h18M7 15l4-5 4 3 6-8" />,
  download: <path d="M12 3v12m-4-4 4 4 4-4M4 15v5h16v-5" />,
  columns: <><rect x="3" y="5" width="18" height="14" rx="2" /><path d="M10 5v14m5-14v14" /></>,
  play: <path d="m9 5 11 7L9 19V5Z" />,
  close: <path d="M18 6 6 18M6 6l12 12" />,
  settings: <><path d="M9 3h6l.7 3.1 2.8 1 2.1 2.3-1.6 2.8.1 3-2.7 1.6-1.5 2.7-3-.1-2.8 1.6-2.3-2.1-1-2.8L3 15V9l3.1-.7 1-2.8L9 3Z" /><circle cx="12" cy="12" r="3" /></>,
  info: <><circle cx="12" cy="12" r="9" /><path d="M12 11v6m0-10v.5" /></>,
  plus: <path d="M12 5v14M5 12h14" />,
  eye: <><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z" /><circle cx="12" cy="12" r="3" /></>,
  click: <path d="m9 9 5 12 1.8-5.2L21 14 9 9Zm-2.5-6 .8 2.8M3 6.5l2.8.8M12 3.5l-2 2M3.5 12l2-2" />,
  page: <><rect x="4" y="3" width="16" height="18" rx="2" /><path d="M8 8h8M8 12h8M8 16h5" /></>,
  trash: <path d="M4 7h16M10 11v6m4-6v6M6 7l1 13h10l1-13M9 7V4h6v3" />,
}
const Ico = ({ name, size = 18 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{ICONS[name]}</svg>
)

// ---- the 12 headline cards (source order, formulas and notes) -------------------
// tone = the app's stat-card tones (vsl-theme.css §7): blue · lav · mint · aqua · apr · rose
const CARDS = [
  { key: 'spend', label: 'Total Ad Spend', type: 'money', icon: 'money', tone: 'blue', note: 'Gross media spend', formula: 'Sum of Meta ad spend for the selected dates.', source: 'Meta ad delivery (every paid-ad funnel\u2019s campaigns)', detail: 'The same Meta spend Marketing \u2192 Analytics shows for All funnels. Booking receipts are shown separately in the ad table.' },
  { key: 'leads', label: 'Total Leads', type: 'number', icon: 'people', tone: 'lav', note: 'Free leads + paid leads', formula: 'Leads who registered in the selected dates = Free leads + Paid leads.', source: 'CRM leads from every funnel — the Sales Board’s All funnels (only TEST leads left out)', detail: 'Each registration counts once, on the day it came in (IST). Leads without an ad code are kept on the \u201cNo ad code\u201d row so the total matches the CRM.' },
  { key: 'free', label: 'Free Leads', type: 'number', icon: 'leaf', tone: 'mint', note: 'Total leads \u2212 paid leads', formula: 'Free leads = Total leads \u2212 Paid leads.', source: 'CRM leads and \u20b9199 payments', detail: 'Every lead whose \u20b9199 booking payment did not succeed: payment failed, order created or no payment.' },
  { key: 'paid', label: 'Paid Leads', type: 'number', icon: 'coin', tone: 'aqua', note: 'Verified booking payments', formula: 'Leads whose \u20b9199 booking payment succeeded.', source: 'Payment success on the lead', detail: 'The Sales Board\u2019s Payment success, counted per lead in this registration group.' },
  { key: 'freeCpl', label: 'Free Lead CPL', type: 'cost', icon: 'cost', tone: 'mint', note: 'Ad spend \u00f7 free leads', formula: 'Total ad spend \u00f7 (Total leads \u2212 Paid leads).', source: 'Meta spend and CRM leads', detail: 'The same formula is used for every ad, date range, total and export.' },
  { key: 'paidCpl', label: 'Paid Lead CPL', type: 'cost', icon: 'cost', tone: 'aqua', note: 'Ad spend \u00f7 paid leads', formula: 'Total ad spend \u00f7 paid leads.', source: 'Meta spend and \u20b9199 payments', detail: 'The app\u2019s CPL. Analytics divides by paid ORDERS (a returning lead who pays again counts twice); here each lead counts once, so it can differ slightly.' },
  { key: 'totalCpl', label: 'Total CPL', type: 'cost', icon: 'cost', tone: 'lav', note: 'Ad spend \u00f7 total leads', formula: 'Total ad spend \u00f7 total leads.', source: 'Meta spend and CRM leads', detail: 'Total leads = Free leads + Paid leads.' },
  { key: 'sales', label: 'Total L2 Sales', type: 'number', icon: 'diamond', tone: 'blue', note: 'Confirmed L2 enrollments', formula: 'L2 sales from free leads + L2 sales from paid leads.', source: 'Approved conversions with consult Level L2', detail: 'A sale counts once an admin approves the conversion and the coach\u2019s Level is L2 or L1 & L2 (L1-only conversions are not counted). It counts on the day the sale was paid (the Sales Board\u2019s conversion date), whenever the lead registered.' },
  { key: 'freeSales', label: 'L2 Sales \u00b7 Free Leads', type: 'number', icon: 'diamond', tone: 'mint', note: 'Leads who didn\u2019t pay \u20b9199', formula: 'Approved L2 sales from leads without a successful \u20b9199 payment.', source: 'CRM leads and conversions', detail: 'Each sale belongs to one group, by the lead\u2019s own \u20b9199 payment.' },
  { key: 'paidSales', label: 'L2 Sales \u00b7 Paid Leads', type: 'number', icon: 'diamond', tone: 'aqua', note: 'Leads who paid \u20b9199', formula: 'Approved L2 sales from leads with a successful \u20b9199 payment.', source: 'CRM leads and conversions', detail: 'Each sale belongs to one group, by the lead\u2019s own \u20b9199 payment.' },
  { key: 'cac', label: 'Total L2 CAC', type: 'money', icon: 'cost', tone: 'apr', note: 'Spend \u00f7 combined L2 sales', formula: 'Total ad spend \u00f7 total L2 sales.', source: 'Meta spend and approved L2 conversions', detail: 'Spend for the selected dates \u00f7 L2 sales paid in those same dates. With no L2 sales yet, CAC shows \u2014.' },
  // na: the user's call (2026-11-19) — the card shows only "N/A", no number or trend line.
  { key: 'roas', label: 'Overall ROAS', type: 'ratio', icon: 'chart', tone: 'rose', note: 'L2 sales \u00d7 \u20b929,000 \u00f7 (spend \u2212 \u20b9199s)', formula: 'Overall ROAS = (L2 sales \u00d7 \u20b929,000) \u00f7 (ad spend \u2212 \u20b9199 tripwire).', source: 'Approved L2 and L1 & L2 sales on the dates picked (by payment day), the Meta ad spend for the same dates, and the paid leads\u2019 \u20b9199 payments', detail: 'Every L2 sale \u2014 L2 or L1 & L2 \u2014 is counted at \u20b929,000. The coach\u2019s Paid amount is not used here, because an EMI or part payment would make a sale look smaller than it is. The \u20b9199 the paid leads paid (paid leads \u00d7 \u20b9199) is taken off the ad spend first, because that money came back before any L2 sale. L1-only sales are left out.' },
]

// Metrics shown only as "N/A" everywhere — cards, ad table, totals, export, ad pop-up (the user's call, 2026-11-19).
const NA_KEYS = CARDS.filter((c) => c.na).map((c) => c.key)

// ---- ad-table columns + presets (source) ----------------------------------------
const COLS = {}
const addCols = (group, list) => list.forEach(([key, label, type = 'number']) => { COLS[key] = { key, label, group, type } })
addCols('Creative', [['ad', 'Ad', 'ad'], ['creator', 'Created by', 'text'], ['format', 'Format', 'text'], ['angle', 'Creative angle', 'text'], ['duration', 'Video length', 'seconds'], ['campaign', 'Campaign', 'text'], ['adSet', 'Ad set', 'text']])
addCols('Ad delivery', [['spend', 'Ad spend', 'money'], ['impressions', 'Impressions'], ['clicks', 'Ad clicks'], ['ctr', 'CTR', 'rate'], ['cpc', 'CPC', 'cost'], ['cpm', 'CPM', 'cost'], ['plays3', '3-second plays'], ['hookRate', 'Hook rate', 'rate'], ['thruplays', 'ThruPlays'], ['holdRate', 'Hold rate', 'rate']])
addCols('Squeeze page', [['squeeze', 'Squeeze visitors'], ['leads', 'Total leads'], ['free', 'Free leads'], ['captureRate', 'Page capture', 'rate'], ['freeCpl', 'Free CPL', 'cost']])
addCols('VSL / paid leads', [['vsl', 'VSL visitors'], ['vslStarts', 'VSL starts'], ['vslHalf', 'VSL 50% watched'], ['vslHalfRate', 'VSL 50% rate', 'rate'], ['vslComplete', 'VSL completed'], ['vslCompleteRate', 'VSL completion', 'rate'], ['paid', 'Paid leads'], ['freePaidRate', 'Lead → Paid', 'rate'], ['paidCpl', 'Paid CPL', 'cost'], ['totalCpl', 'Total CPL', 'cost'], ['bookingFees', 'Booking receipts', 'money']])
addCols('Consultations', [['freeEligible', 'Free-direct eligible'], ['freeBooked', 'Booked · Free'], ['paidBooked', 'Booked · Paid'], ['booked', 'Total booked'], ['bookingRate', 'Lead → Booked', 'rate'], ['freeAttended', 'Attended · Free'], ['paidAttended', 'Attended · Paid'], ['attended', 'Total attended'], ['attendRate', 'Booked → Attended', 'rate']])
addCols('L2 results', [['freeSales', 'L2 sales · Free'], ['paidSales', 'L2 sales · Paid'], ['sales', 'Total L2 sales'], ['closeRate', 'Attended → L2', 'rate'], ['cac', 'L2 CAC', 'money'], ['l2Collected', 'L2 collected', 'money'], ['netCollected', 'Net L2 collected', 'money'], ['roas', 'Overall ROAS', 'ratio']])
addCols('Refunds / cancellations', [['refunds', 'Refunds'], ['refundAmount', 'Refund amount', 'money'], ['cancellations', 'Cancellations']])
const GROUPS = [...new Set(Object.values(COLS).map((c) => c.group))]

const PRESETS = {
  Decisions: ['ad', 'creator', 'spend', 'leads', 'free', 'paid', 'freeCpl', 'paidCpl', 'totalCpl', 'booked', 'attendRate', 'sales', 'cac', 'roas'],
  'Full funnel': ['ad', 'creator', 'format', 'spend', 'impressions', 'clicks', 'ctr', 'cpc', 'hookRate', 'holdRate', 'squeeze', 'leads', 'captureRate', 'free', 'freeCpl', 'vsl', 'paid', 'freePaidRate', 'paidCpl', 'totalCpl', 'freeBooked', 'paidBooked', 'booked', 'bookingRate', 'attended', 'attendRate', 'freeSales', 'paidSales', 'sales', 'closeRate', 'cac', 'refunds', 'refundAmount', 'cancellations', 'netCollected', 'roas'],
  Creative: ['ad', 'creator', 'format', 'angle', 'duration', 'spend', 'impressions', 'clicks', 'ctr', 'cpc', 'cpm', 'plays3', 'hookRate', 'thruplays', 'holdRate', 'sales', 'cac'],
  'Lead capture': ['ad', 'spend', 'clicks', 'squeeze', 'leads', 'captureRate', 'free', 'freeCpl', 'vsl', 'vslStarts', 'vslHalf', 'vslHalfRate', 'vslComplete', 'vslCompleteRate', 'paid', 'freePaidRate', 'paidCpl', 'totalCpl'],
  Consultations: ['ad', 'spend', 'freeEligible', 'paid', 'freeBooked', 'paidBooked', 'booked', 'bookingRate', 'freeAttended', 'paidAttended', 'attended', 'attendRate', 'freeSales', 'paidSales', 'sales', 'closeRate', 'cac'],
  'L2 results': ['ad', 'spend', 'freeSales', 'paidSales', 'sales', 'closeRate', 'cac', 'refunds', 'refundAmount', 'cancellations', 'l2Collected', 'netCollected', 'roas'],
}
const VIDEO_ONLY = ['hookRate', 'holdRate', 'plays3', 'thruplays']
const PAGE_SIZE = 8
const SECTIONS = [['overview', 'Overview'], ['journey', 'Funnel journey'], ['consultations', 'Consultations'], ['performance', 'Ad performance'], ['leaderboard', 'Leaderboard']]
// Date buttons (the user's call, 2026-11-19): 1D · 7D · This month · Last month · Custom;
// the page always opens on This month (no remembered pick).
const RANGE_CHIPS = ['today', 'last7', 'thismonth', 'lastmonth']
// Leaderboard rank — health coaches, not setters (the user's call, 2026-11-19): most conversions first; a tie goes
// to the better conversion %, then to more consultations, then by name.
const convPct = (r) => (r.consultations ? (r.conversions / r.consultations) * 100 : 0)
const rankSetters = (list) => [...list].sort((a, b) => (b.conversions - a.conversions) || (convPct(b) - convPct(a))
  || (b.consultations - a.consultations) || String(a.name).localeCompare(String(b.name)))

// ---- saved view + monthly targets (this browser only, as in the source) ---------
const VIEW_KEY = 'mhs-rb-vsl-view-v1'
const GOALS_KEY = 'mhs-rb-vsl-monthly-goals-v1'
const validMonth = (v) => /^\d{4}-(0[1-9]|1[0-2])$/.test(v)
const validGoal = (v) => Number.isSafeInteger(v) && v > 0
const cleanCols = (list) => ['ad', ...new Set((list || []).filter((k) => Object.hasOwn(COLS, k) && k !== 'ad'))]
function readView() {
  try {
    const saved = JSON.parse(localStorage.getItem(VIEW_KEY) || 'null')
    const columns = {}
    if (saved?.columns && typeof saved.columns === 'object') {
      for (const [k, v] of Object.entries(saved.columns)) if (Array.isArray(v)) columns[k] = cleanCols(v)
    }
    const customPresets = Array.isArray(saved?.customPresets)
      ? saved.customPresets.filter((p) => typeof p?.id === 'string' && typeof p?.name === 'string' && Array.isArray(p.columns))
        .map((p) => ({ id: p.id, name: p.name.slice(0, 40), columns: cleanCols(p.columns) }))
      : []
    // Built-in views the user deleted (2026-11-19) — hidden, never removed from PRESETS.
    const hiddenPresets = Array.isArray(saved?.hiddenPresets) ? saved.hiddenPresets.filter((k) => Object.hasOwn(PRESETS, k)) : []
    return { columns, customPresets, hiddenPresets }
  } catch { return { columns: {}, customPresets: [], hiddenPresets: [] } }
}
function readGoals() {
  try {
    const saved = JSON.parse(localStorage.getItem(GOALS_KEY) || '{}')
    return Object.fromEntries(Object.entries(saved).filter(([m, g]) => validMonth(m) && validGoal(g?.adBudget) && validGoal(g?.l2Target)))
  } catch { return {} }
}

// ---- small pieces ------------------------------------------------------------
function Modal({ title, subtitle, onClose, wide = false, children }) {
  useScrollLock(true)
  const closeRef = useRef(null)
  // Parents pass a fresh onClose each render; keep the latest in a ref so focus
  // and the Escape listener are set up once per opening, not on every render.
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  useEffect(() => {
    const prev = document.activeElement
    closeRef.current?.focus({ preventScroll: true })
    const onKey = (e) => { if (e.key === 'Escape') onCloseRef.current() }
    window.addEventListener('keydown', onKey)
    return () => { window.removeEventListener('keydown', onKey); if (prev?.isConnected) prev.focus({ preventScroll: true }) }
  }, [])
  return createPortal(
    <div className="adm-overlay rbm-overlay" onClick={onClose}>
      <div className={`rbm-modal ${wide ? 'rbm-modal--wide' : ''}`} role="dialog" aria-modal="true" aria-label={title} onClick={(e) => e.stopPropagation()}>
        <header className="rbm-modal-head">
          <div>
            <p className="rbm-eyebrow">RB Module / VSL Funnel</p>
            <h2>{title}</h2>
            {subtitle && <p className="rbm-modal-sub">{subtitle}</p>}
          </div>
          <button ref={closeRef} type="button" className="rbm-x" onClick={onClose} aria-label="Close"><Ico name="close" size={18} /></button>
        </header>
        <div className="rbm-modal-body">{children}</div>
      </div>
    </div>,
    document.body,
  )
}

function Seg({ items, value, onPick, label, className = '' }) {
  return (
    <div className={`rbm-seg ${className}`} role="group" aria-label={label}>
      {items.map(([id, text]) => (
        <button key={id} type="button" className={`rbm-seg-btn ${value === id ? 'is-on' : ''}`} aria-pressed={value === id} onClick={() => onPick(id)}>{text}</button>
      ))}
    </div>
  )
}

function Spark({ values }) {
  const min = Math.min(...values)
  const spread = Math.max(...values) - min || 1
  const pts = values.map((v, i) => `${i * 16},${32 - ((v - min) / spread) * 24}`).join(' ')
  return <svg viewBox="0 0 100 40" className="rbm-kpi-plot" aria-hidden="true"><polyline points={pts} fill="none" stroke="currentColor" strokeWidth="2.4" /></svg>
}

// Daily CAC line (ad detail → Daily results).
function LineChart({ rows, valueKey, label, fmt, fmtDate }) {
  const w = 800; const h = 190; const left = 66; const right = 20; const top = 15; const bottom = 36
  const vals = rows.map((r) => r[valueKey]).filter(fin)
  const max = Math.max(...vals, 1) * 1.15
  const x = (i) => left + (w - left - right) * (rows.length === 1 ? 0.5 : i / (rows.length - 1))
  const y = (v) => top + (h - top - bottom) * (1 - v / max)
  let open = false; let path = ''
  rows.forEach((r, i) => { if (!fin(r[valueKey])) { open = false; return } path += `${open ? 'L' : 'M'}${x(i)} ${y(r[valueKey])} `; open = true })
  const ticks = [0, Math.floor((rows.length - 1) / 2), rows.length - 1].filter((v, i, a) => a.indexOf(v) === i)
  return (
    <svg className="rbm-chart" viewBox={`0 0 ${w} ${h}`} role="img" aria-label={`${label} by acquisition date`}>
      {[0, 0.5, 1].map((k) => (
        <g key={k}>
          <line x1={left} y1={y(max * k)} x2={w - right} y2={y(max * k)} className="rbm-chart-grid" />
          <text x={left - 9} y={y(max * k) + 4} textAnchor="end">{fmt(max * k)}</text>
        </g>
      ))}
      <path d={path} fill="none" stroke="currentColor" strokeWidth="2.5" />
      {rows.map((r, i) => (fin(r[valueKey])
        ? <circle key={r.date} cx={x(i)} cy={y(r[valueKey])} r="4" fill="currentColor"><title>{`${r.date} · ${fmt(r[valueKey])}`}</title></circle> : null))}
      {ticks.map((i) => <text key={`t${i}`} x={x(i)} y={h - 12} textAnchor="middle">{rows[i] ? fmtDate(rows[i].date) : ''}</text>)}
    </svg>
  )
}

// ---- the page ----------------------------------------------------------------
export default function RbModule() {
  // ---- live data: the picked dates (TimeRangePicker seeds them, then reports changes) ----
  const [dates, setDates] = useState(null) // { from, to }; '' / '' = Maximum (all time)
  const [D, setD] = useState(null)         // the picked range (+6 days back for the sparklines)
  const [monthD, setMonthD] = useState(null) // this month to date, for the two meters
  const [loadErr, setLoadErr] = useState('')
  const asOf = todayIst()
  const monthKey = asOf.slice(0, 7)
  const monthStart = `${monthKey}-01`
  const fetchTo = dates?.to || asOf
  const fetchFrom = dates?.from ? [dates.from, addDays(fetchTo, -6)].sort()[0] : ''
  useEffect(() => {
    if (!dates) return undefined
    let live = true
    const load = () => adminApi.rbVsl({ from: fetchFrom, to: dates.to ? fetchTo : '' })
      .then((r) => { if (live) { setD(makeDataset(r)); setLoadErr('') } })
      .catch((e) => { if (live) setLoadErr(e?.message || 'Could not load the RB numbers.') })
    load()
    const t = setInterval(load, 5 * 60 * 1000) // live: refresh quietly every 5 minutes
    return () => { live = false; clearInterval(t) }
  }, [dates, fetchFrom, fetchTo])
  // Leaderboard: exactly the picked dates (no sparkline days added).
  const [board, setBoard] = useState(null)
  useEffect(() => {
    if (!dates) return undefined
    let live = true
    const load = () => adminApi.rbVslLeaderboard({ from: dates.from, to: dates.to })
      .then((r) => { if (live) setBoard(rankSetters(r.coaches || [])) }).catch(() => { if (live) setBoard((b) => b || []) })
    load()
    const t = setInterval(load, 5 * 60 * 1000)
    return () => { live = false; clearInterval(t) }
  }, [dates])
  useEffect(() => {
    let live = true
    const load = () => adminApi.rbVsl({ from: monthStart, to: asOf }).then((r) => { if (live) setMonthD(makeDataset(r)) }).catch(() => {})
    load()
    const t = setInterval(load, 5 * 60 * 1000)
    return () => { live = false; clearInterval(t) }
  }, [monthStart, asOf])
  const year = asOf.slice(0, 4)
  const short = useCallback((v) => dateText(v).replace(` ${year}`, ''), [year])
  const rangeText = useCallback((r) => (r.start === r.end ? dateText(r.start) : `${short(r.start)} – ${dateText(r.end)}`), [short])

  // One long page (the user's call, 2026-11-19): every section shows; the tab row
  // jumps to a section and lights up the one being read.
  const [section, setSection] = useState('overview')
  const secEls = useRef({})
  const [view, setView] = useState(readView)
  const [preset, setPreset] = useState(() => {
    const v = readView(); const built = Object.keys(PRESETS).filter((k) => !v.hiddenPresets.includes(k))
    return built.includes('Decisions') ? 'Decisions' : (built[0] || v.customPresets[0]?.id || 'Decisions')
  })
  const [search, setSearch] = useState('')
  const [sort, setSort] = useState({ key: 'sales', descending: true })
  const [page, setPage] = useState(1)
  const [focused, setFocused] = useState(null)
  const [goals, setGoals] = useState(readGoals)
  const [modal, setModal] = useState(null) // { kind, ... }
  const [toast, setToast] = useState('')
  const [dragKey, setDragKey] = useState(null)
  const [dragOver, setDragOver] = useState(null)
  const tableRef = useRef(null)
  const toastTimer = useRef(null)

  // Maximum (no dates) starts at the first day that has data.
  const period = useMemo(() => ({ start: dates?.from || D?.firstDate || asOf, end: dates?.to || asOf }), [dates, D, asOf])
  const totals = useMemo(() => (D ? D.totals(period) : aggregate([])), [D, period])
  const say = useCallback((msg) => {
    setToast(msg); clearTimeout(toastTimer.current)
    toastTimer.current = setTimeout(() => setToast(''), 3800)
  }, [])
  useEffect(() => () => clearTimeout(toastTimer.current), [])
  const lockSpy = useRef(0)
  // Pinned bar (the user's call, 2026-11-19): the tab + date row stays on screen
  // while the page scrolls. CSS `sticky` can't work here — .adm-content is
  // overflow-x:hidden, which makes it the (non-scrolling) sticky box — and loosening
  // that app-wide would wake every dormant sticky rule. So: a slot keeps the row's
  // space in the page, and once the slot passes the top of the screen the row is
  // drawn `position: fixed` across the content area (same left/width).
  const slotRef = useRef(null)
  const barRef = useRef(null)
  const [pin, setPin] = useState(null) // null | { left, width, padL, padR, h }
  useEffect(() => {
    // h = the row's own height, read at the moment it pins (and again whenever it
    // changes, e.g. the Custom dates form opens), so the slot never collapses.
    const measure = () => {
      const slot = slotRef.current; const bar = barRef.current
      if (!slot || !bar) return
      const r = slot.getBoundingClientRect()
      if (r.top > 0) { setPin((p) => (p ? null : p)); return }
      const box = (slot.closest('.adm-content') || slot.parentElement).getBoundingClientRect()
      const next = { left: Math.round(box.left), width: Math.round(box.width), padL: Math.round(r.left - box.left), padR: Math.round(box.right - r.right), h: bar.offsetHeight }
      setPin((p) => (p && ['left', 'width', 'padL', 'padR', 'h'].every((k) => p[k] === next[k]) ? p : next))
    }
    measure()
    const ro = new ResizeObserver(measure)
    if (barRef.current) ro.observe(barRef.current)
    // the slot's width changes when the sidebar folds/unfolds (no window resize)
    if (slotRef.current) ro.observe(slotRef.current)
    window.addEventListener('scroll', measure, { passive: true })
    window.addEventListener('resize', measure)
    return () => { ro.disconnect(); window.removeEventListener('scroll', measure); window.removeEventListener('resize', measure) }
  }, [])
  const offset = () => (barRef.current?.offsetHeight || 96) + 14
  const pickSection = (id) => {
    setSection(id)
    lockSpy.current = Date.now() + 900   // let the smooth scroll land before the spy takes over again
    const el = secEls.current[id]
    // window.scrollTo, not scrollIntoView: .adm-content's overflow-x:hidden makes it a
    // (non-scrolling) scroll box that swallows scrollIntoView. The offset clears the pinned row.
    if (el) window.scrollTo({ top: Math.max(0, el.getBoundingClientRect().top + window.scrollY - offset()), behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })
  }
  // Scroll spy: the last section whose top has passed under the pinned row.
  useEffect(() => {
    let raf = 0
    const onScroll = () => {
      cancelAnimationFrame(raf)
      raf = requestAnimationFrame(() => {
        if (Date.now() < lockSpy.current) return
        let cur = SECTIONS[0][0]
        for (const [id] of SECTIONS) { const el = secEls.current[id]; if (el && el.getBoundingClientRect().top <= offset() + 40) cur = id }
        const atEnd = window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4
        setSection(atEnd ? SECTIONS[SECTIONS.length - 1][0] : cur)
      })
    }
    window.addEventListener('scroll', onScroll, { passive: true })
    return () => { window.removeEventListener('scroll', onScroll); cancelAnimationFrame(raf) }
  }, [])
  // Another tab saved targets → show them here too.
  useEffect(() => {
    const onStorage = (e) => { if (e.key === GOALS_KEY) setGoals(readGoals()) }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [])

  const saveView = (next) => {
    setView(next)
    try { localStorage.setItem(VIEW_KEY, JSON.stringify({ leadDefinitionVersion: 2, ...next })) } catch { say('This browser could not save the view. Your current view is still available.') }
  }
  const columns = view.columns[preset] || PRESETS[preset] || view.customPresets.find((p) => p.id === preset)?.columns || PRESETS.Decisions
  const presetName = view.customPresets.find((p) => p.id === preset)?.name || preset

  // Sparklines: the 7 days that end on the selected period's last day.
  const sparks = useMemo(() => {
    if (!D) return {}
    const days = Array.from({ length: 7 }, (_, i) => D.totals({ start: addDays(period.end, i - 6), end: addDays(period.end, i - 6) }))
    return Object.fromEntries(CARDS.map((c) => [c.key, days.map((d) => (fin(d[c.key]) ? d[c.key] : 0))]))
  }, [D, period.end])

  // Monthly meters — always the whole current month to date.
  // No target saved for this month yet → the meter shows the actual only and asks
  // for a target in Settings (live data has no built-in target).
  const meters = useMemo(() => {
    if (!monthD) return null
    const monthly = monthD.totals({ start: monthStart, end: asOf })
    const g = goals[monthKey] || null
    const elapsed = Number(asOf.slice(8)) / daysInMonth(monthKey)
    return {
      elapsed, spend: monthly.spend, sales: monthly.sales,
      budget: g ? monthlyProgress(monthly.spend, g.adBudget, elapsed, 'budget') : null,
      goal: g ? monthlyProgress(monthly.sales, g.l2Target, elapsed, 'sales') : null,
    }
  }, [monthD, goals, monthKey, monthStart, asOf])

  // ---- ad table ----
  const rows = useMemo(() => {
    const q = search.trim().toLowerCase()
    if (!D) return []
    const list = D.adRows(period).filter((ad) => !q || [ad.name, ad.id, ad.creator, ad.angle, ad.adSet, ad.campaign].some((v) => String(v || '').toLowerCase().includes(q)))
    if (sort) {
      const { key, descending } = sort
      list.sort((a, b) => {
        const av = key === 'ad' ? a.name : a[key]; const bv = key === 'ad' ? b.name : b[key]
        if (av == null) return bv == null ? 0 : 1
        if (bv == null) return -1
        const r = typeof av === 'string' ? av.localeCompare(bv) : av - bv
        return (descending ? -1 : 1) * r
      })
    }
    return list
  }, [D, period, search, sort])
  const pages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE))
  const curPage = Math.min(page, pages)
  const shown = rows.slice((curPage - 1) * PAGE_SIZE, curPage * PAGE_SIZE)
  const tableTotal = useMemo(() => {
    if (!D) return aggregate([])
    const ids = new Set(rows.map((r) => r.id))
    const inRange = D.select(period).filter((r) => ids.has(r.adId))
    const t = aggregate(inRange)
    // Hook / hold rates only make sense over video ads.
    const video = aggregate(inRange.filter((r) => D.ads.find((a) => a.id === r.adId)?.format === 'Video'))
    t.hookRate = video.hookRate; t.holdRate = video.holdRate
    return t
  }, [D, period, rows])

  const focusTable = (key) => {
    const p = ['squeeze', 'leads', 'free', 'paid', 'vsl', 'impressions', 'clicks'].includes(key) ? 'Full funnel'
      : ['refunds', 'roas', 'freeSales', 'paidSales', 'cac'].includes(key) ? 'L2 results' : 'Decisions'
    const cols = view.columns[p] || PRESETS[p]
    if (Object.hasOwn(COLS, key) && !cols.includes(key)) saveView({ ...view, columns: { ...view.columns, [p]: [...cols, key] } })
    setPreset(p); setPage(1); setFocused(key); setModal(null); pickSection('performance')
    setTimeout(() => {
      const wrap = tableRef.current
      const th = wrap?.querySelector(`[data-col="${key}"]`)
      if (wrap && th) wrap.scrollLeft = Math.max(0, th.offsetLeft - 260)
    }, 60)
  }
  const moveColumn = (key, target) => {
    if (key === 'ad' || target === 'ad' || key === target) return
    const keys = [...columns]; const from = keys.indexOf(key); const to = keys.indexOf(target)
    if (from < 1 || to < 1) return
    keys.splice(from, 1); keys.splice(to, 0, key)
    saveView({ ...view, columns: { ...view.columns, [preset]: keys } })
    say(`${COLS[key].label} column moved.`)
  }
  const sortBy = (key) => { if (NA_KEYS.includes(key)) return; setSort((s) => ({ key, descending: s?.key === key ? !s.descending : COLS[key].type !== 'text' && key !== 'ad' })); setPage(1) }

  const exportCsv = () => {
    const quote = (v) => { const t = String(v ?? ''); const safe = /^[=+\-@\t\r]/.test(t) ? `'${t}` : t; return `"${safe.replace(/"/g, '""')}"` }
    const lines = [columns.map((k) => COLS[k].label), ...rows.map((r) => columns.map((k) => (k === 'ad' ? `${r.name} (${r.id})` : NA_KEYS.includes(k) ? 'N/A' : r[k] ?? '')))]
    const url = URL.createObjectURL(new Blob([`﻿${lines.map((l) => l.map(quote).join(',')).join('\r\n')}`], { type: 'text/csv;charset=utf-8' }))
    const a = document.createElement('a'); a.href = url; a.download = `MHS_RB_VSL_Ads_${period.start}_${period.end}.csv`
    document.body.append(a); a.click(); a.remove()
    setTimeout(() => URL.revokeObjectURL(url), 30000)
    say(`Exported ${rows.length} ads with your selected columns.`)
  }

  const cell = (key, row, total = false) => {
    if (key === 'ad') {
      if (total) return <strong>Matching ads total</strong>
      // Two buttons side by side: the mark plays the video / shows the image
      // (the user's call, 2026-11-19); the name opens the ad's funnel pop-up.
      const markIcon = row.format === 'Video' ? <Ico name="play" size={16} /> : row.format === 'Image' ? 'IMG' : '—'
      return (
        <span className="rbm-ad">
          {row.untracked
            ? <span className="rbm-ad-mark">{markIcon}</span>
            : <button type="button" className="rbm-ad-mark is-btn" onClick={() => setModal({ kind: 'media', adId: row.id })}
                aria-label={`${row.format === 'Video' ? 'Play the video' : 'See the image'} of AD${row.id}`}
                title={row.format === 'Video' ? 'Play the video' : 'See the image'}>{markIcon}</button>}
          <button type="button" className="rbm-ad-text" onClick={() => setModal({ kind: 'ad', adId: row.id, tab: 'funnel' })}>
            <strong>{row.name}</strong><small>{row.untracked ? 'Leads with no ad code' : `AD${row.id} · ${row.format}`}</small>
          </button>
        </span>
      )
    }
    const col = COLS[key]
    if (total && ['text', 'seconds'].includes(col.type)) return '—'
    if (NA_KEYS.includes(key)) return 'N/A'
    if (NOT_TRACKED.includes(key) && row[key] == null) return <span className="rbm-nt" title="Not tracked yet">—</span>
    if (VIDEO_ONLY.includes(key) && !total && row.format !== 'Video') return <span title="Video metrics apply to video ads">—</span>
    if (key === 'paid') return <>{count(row.paid)}<small>{total ? '₹199 booking' : `(₹${row.fee})`}</small></>
    if (key === 'cac') return <span className={`rbm-cac ${row.cac >= 6000 ? 'is-high' : ''}`}>{money(row.cac)}</span>
    return display(row[key], col.type)
  }

  const meter = (kind, title, subtitle, r, balance, projection, actual) => {
    const isBudget = kind === 'budget'
    const fmtV = isBudget ? money : count
    if (!r) {
      return (
        <div className="rbm-meter" data-tone="none">
          <div className="rbm-meter-label"><strong>{title}</strong><span>{monthText(monthKey)} · {subtitle}</span></div>
          <div className="rbm-meter-mid">
            <div className="rbm-meter-values"><span><strong>{fmtV(actual)}</strong> so far this month</span></div>
            <div className="rbm-meter-note">No target set for {monthText(monthKey)}. Set one in Settings to see the pace.</div>
          </div>
          <button type="button" className="rbm-btn" onClick={() => setModal({ kind: 'settings' })}><Ico name="settings" />Set target</button>
        </div>
      )
    }
    return (
      <div className="rbm-meter" data-tone={r.tone}>
        <div className="rbm-meter-label"><strong>{title}</strong><span>{monthText(monthKey)} · {subtitle}</span></div>
        <div className="rbm-meter-mid">
          <div className="rbm-meter-values">
            <span>{fmtV(r.actual)} of <strong>{fmtV(r.target)}</strong></span>
            <strong>{rate(r.progress)} {isBudget ? 'used' : 'achieved'}</strong>
          </div>
          <div className="rbm-progress" role="progressbar" aria-label={title} aria-valuenow={Number(Math.min(100, r.progress).toFixed(1))} aria-valuemin={0} aria-valuemax={100}
            aria-valuetext={`${rate(r.progress)} ${isBudget ? 'used' : 'achieved'} · ${r.label}`}>
            <i style={{ width: `${Math.min(100, r.progress)}%` }} />
            <span className="rbm-pace" style={{ left: `${meters.elapsed * 100}%` }} aria-hidden="true" />
          </div>
          <div className="rbm-meter-note">Expected by {short(asOf)}: {fmtV(r.expected)} · {balance}</div>
          <div className="rbm-meter-note">Projected month-end {projection}</div>
        </div>
        <span className="rbm-meter-tag">{r.label}</span>
      </div>
    )
  }
  const bGap = meters?.budget ? meters.budget.target - meters.budget.actual : 0
  const sGap = meters?.goal ? meters.goal.target - meters.goal.actual : 0

  const routeRows = [
    ['Eligible leads', count(totals.freeEligible), count(totals.paid), count(totals.freeEligible + totals.paid)],
    ['Consultations booked', count(totals.freeBooked), count(totals.paidBooked), count(totals.booked)],
    ['Share of all bookings', rate(percent(totals.freeBooked, totals.booked)), rate(percent(totals.paidBooked, totals.booked)), totals.booked ? '100%' : '—'],
    ['Lead → Booked', rate(percent(totals.freeBooked, totals.freeEligible)), rate(percent(totals.paidBooked, totals.paid)), rate(totals.bookingRate)],
    ['Consultations attended', count(totals.freeAttended), count(totals.paidAttended), count(totals.attended)],
    ['Booked → Attended', rate(percent(totals.freeAttended, totals.freeBooked)), rate(percent(totals.paidAttended, totals.paidBooked)), rate(totals.attendRate)],
    ['L2 sales', count(totals.freeSales), count(totals.paidSales), count(totals.sales)],
    ['Attended → L2', rate(percent(totals.freeSales, totals.freeAttended)), rate(percent(totals.paidSales, totals.paidAttended)), rate(totals.closeRate)],
  ]
  // [key, label, conversion line, note, icon, tone] — the overview cards' look (the user's call, 2026-11-19)
  const stages = [
    ['impressions', 'Ad impressions', `${rate(totals.ctr)} CTR`, `CPC ${money(totals.cpc)}`, 'eye', 'blue'],
    ['clicks', 'Ad clicks', `${rate(percent(totals.squeeze, totals.clicks))} reach the page`, 'Click to squeeze visit', 'click', 'lav'],
    ['squeeze', 'Squeeze visitors', `${rate(totals.captureRate)} page capture`, 'Meta landing-page views → leads', 'page', 'apr'],
    ['leads', 'Total leads', totals.vsl == null ? `${count(totals.free)} free · ${count(totals.paid)} paid` : `${rate(percent(totals.vsl, totals.leads))} reach VSL`, `Free CPL ${cost(totals.freeCpl)}`, 'people', 'mint'],
    ['vsl', 'VSL visitors', `${rate(percent(totals.paid, totals.vsl))} pay booking`, 'VSL visit to paid lead', 'play', 'rose'],
    ['paid', 'Paid leads', `${rate(totals.freePaidRate)} lead to paid`, `Paid CPL ${cost(totals.paidCpl)}`, 'coin', 'aqua'],
  ]
  const presetItems = [...Object.keys(PRESETS).filter((k) => !(view.hiddenPresets || []).includes(k)).map((k) => [k, k]),
    ...view.customPresets.map((p) => [p.id, p.name])]
  // Any preset can be deleted (the user's call, 2026-11-19) — except the last one left.
  const canDeletePreset = presetItems.length > 1 && presetItems.some(([id]) => id === preset)

  return (
    <section className="adm-panel adm-panel--bare rbm">
      <div className="rbm-head">
        <div>
          <h1 className="adm-h1">VSL Funnel</h1>
        </div>
      </div>

      <div className="rbm-bar-slot" ref={slotRef} style={pin ? { height: pin.h } : undefined}>
      <div ref={barRef} className={`rbm-bar ${pin ? 'is-pinned' : ''}`}
        style={pin ? { left: pin.left, width: pin.width, paddingLeft: pin.padL, paddingRight: pin.padR } : undefined}>
        <div className="rbm-bar-row">
        <nav className="mkt-tabs rbm-tabs" aria-label="VSL Funnel sections">
          {SECTIONS.map(([id, label]) => (
            <button key={id} type="button" className={`mkt-tab ${section === id ? 'is-active' : ''}`} aria-current={section === id ? 'page' : undefined} onClick={() => pickSection(id)}>{label}</button>
          ))}
        </nav>
        {/* One row with the tabs (the user's call, 2026-11-19): the app's own date
            picker (1D · 7D · 15D · 30D · Custom → two-month calendar) and Settings. */}
        <div className="sd-megabar-tools rbm-bar-tools">
          <TimeRangePicker from={dates?.from || ''} to={dates?.to || ''} defaultPreset="thismonth" persist={false} quickIds={RANGE_CHIPS}
            onChange={(f, t) => { setDates({ from: f || '', to: t || '' }); setPage(1) }} />
          <button type="button" className="rbm-btn" onClick={() => setModal({ kind: 'settings' })}><Ico name="settings" />Settings</button>
        </div>
        </div>
      </div>
      </div>

      {loadErr && D && <p className="rbm-load-note" role="status">Couldn’t refresh just now ({loadErr}). Showing the last numbers; it tries again in a few minutes.</p>}
      {!D ? (loadErr ? <p className="rbm-load-err" role="alert">{loadErr}</p> : <Loader />) : (<>
      <div className="rbm-section" id="rbm-overview" ref={(el) => { secEls.current.overview = el }}>
          <div className="rbm-kpis">
            {CARDS.map((c) => (
              <button key={c.key} type="button" className={`rbm-kpi vx-t-${c.tone}`} onClick={() => setModal({ kind: 'metric', key: c.key })}>
                <span className="rbm-kpi-head"><span className="rbm-kpi-label">{c.label}</span><span className="rbm-kpi-icon"><Ico name={c.icon} size={18} /></span></span>
                <strong className="rbm-kpi-value">{c.na ? 'N/A' : display(totals[c.key], c.type)}</strong>
                <span className="rbm-kpi-note">{c.note}</span>
                {!c.na && <Spark values={sparks[c.key]} />}
              </button>
            ))}
          </div>
          {meters && meter('budget', 'Monthly ad budget', 'month-to-date spend', meters.budget,
            bGap < 0 ? `${money(-bGap)} over budget` : `${money(bGap)} remaining`, money(meters.budget?.projection), meters.spend)}
          {meters && meter('sales', 'Monthly L2 sales goal', 'free + paid leads combined', meters.goal,
            sGap < 0 ? `${count(-sGap)} above target` : `${count(sGap)} to reach target`, count(meters.goal?.projection), meters.sales)}
          <p className="rbm-note">The marker shows today’s expected progress. Green is on pace, amber flags a shortfall, and red flags excess ad spend. A 5% allowance is used around calendar pace.</p>
      </div>

      <div className="rbm-section" id="rbm-journey" ref={(el) => { secEls.current.journey = el }}>
          <div className="rbm-sec-head">
            <div><h2>Your funnel, step by step</h2></div>
            <button type="button" className="rbm-btn" onClick={() => setModal({ kind: 'definitions' })}><Ico name="info" />How to read this</button>
          </div>
          <div className="rbm-flow">
            {stages.map(([key, label, conv, note, icon, tone]) => (
              <button key={key} type="button" className={`rbm-kpi rbm-flow-step vx-t-${tone}`} onClick={() => focusTable(key)} title="See this step by ad">
                <span className="rbm-kpi-head"><span className="rbm-kpi-label">{label}</span><span className="rbm-kpi-icon"><Ico name={icon} size={18} /></span></span>
                <strong className="rbm-kpi-value">{totals[key] == null ? '—' : count(totals[key])}</strong>
                <span className="rbm-flow-rate">{totals[key] == null ? 'Not tracked yet' : conv}<small>{note}</small></span>
              </button>
            ))}
          </div>
          <p className="rbm-note">Total leads split into free leads and paid leads. Free leads = total leads − paid leads. Free CPL uses that remaining free count. Recent leads may still be moving through the funnel.</p>
      </div>

      <div className="rbm-section" id="rbm-consultations" ref={(el) => { secEls.current.consultations = el }}>
          <div className="rbm-sec-head"><div><h2>Consultations to L2</h2><p>See both routes side by side, then their combined result.</p></div></div>
          <div className="rbm-consult">
            <div className="rbm-panel rbm-scroll-x">
              <table className="rbm-route">
                <caption className="rbm-sr">Free-direct and paid-lead consultation funnel</caption>
                <thead><tr>
                  <th scope="col">Journey</th>
                  <th scope="col"><strong className="rbm-route-free">Free direct</strong><small>Assigned to consultation</small></th>
                  <th scope="col"><strong className="rbm-route-paid">Paid leads</strong><small>Verified booking payment</small></th>
                  <th scope="col">Combined</th>
                </tr></thead>
                <tbody>
                  {routeRows.map((r, i) => (
                    <tr key={r[0]} className={[1, 4, 6].includes(i) ? 'is-em' : ''}>{r.map((v, j) => <td key={j}>{v}</td>)}</tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="rbm-panel rbm-refund">
              <h3>Refunds &amp; cancellations</h3>
              {totals.refunds == null && <span className="rbm-nt-pill">Not tracked yet</span>}
              <div className="rbm-refund-top">
                <div><strong>{count(totals.refunds)}</strong><span>Refunded enrollments</span></div>
                <div><strong>{count(totals.cancellations)}</strong><span>Cancellations</span></div>
              </div>
              <div className="rbm-refund-money"><small>L2 money refunded</small><strong>{money(totals.refundAmount)}</strong></div>
              <button type="button" className="rbm-btn" onClick={() => focusTable('refunds')}>Review by ad</button>
              <p>{totals.refunds == null
                ? 'The app does not record L2 refunds or cancellations yet, so these stay. ROAS counts every L2 sale at ₹29,000, against spend minus the ₹199s.'
                : 'Refunds and cancellations can overlap. ROAS counts every L2 sale at ₹29,000, against spend minus the ₹199s. Confirmed sales remain visible in the funnel.'}</p>
            </div>
          </div>
          <p className="rbm-note">Free-direct eligibility follows the leads assigned to direct consultation. Route shares describe the booking mix. Conversion rates use that route’s eligible leads, booked or attended consultations.</p>
      </div>

      <div className="rbm-section" id="rbm-performance" ref={(el) => { secEls.current.performance = el }}>
          <div className="rbm-sec-head">
            <div><h2>Ad performance</h2></div>
          </div>
          <div className="rbm-panel rbm-table-panel">
            {/* One row (the user's call, 2026-11-19): search left · views · Columns · Save a preset · Export right. */}
            <div className="rbm-tools rbm-tools--one">
              <input className="rbm-input rbm-search" type="search" placeholder="Find an ad, ID or creator" aria-label="Find an ad or creator"
                value={search} onChange={(e) => { setSearch(e.target.value); setPage(1) }} />
              <Seg label="Table views" items={presetItems} value={preset} onPick={(id) => { setPreset(id); setFocused(null); setPage(1) }} className="rbm-seg--presets" />
              <div className="rbm-actions rbm-actions--end">
                <button type="button" className="rbm-btn" onClick={() => setModal({ kind: 'columns', create: false })}><Ico name="columns" />Edit columns</button>
                <button type="button" className="rbm-btn" onClick={() => setModal({ kind: 'columns', create: true })}><Ico name="plus" />Save a preset</button>
                {/* Deletes the selected preset — built-in or saved. Asks first; the last one left stays. */}
                {canDeletePreset && (
                  <button type="button" className="rbm-btn rbm-btn--danger" onClick={() => setModal({ kind: 'delete-preset', id: preset, name: presetName })}>
                    <Ico name="trash" />Delete preset</button>
                )}
                <button type="button" className="rbm-btn" onClick={exportCsv}><Ico name="download" />Export CSV</button>
              </div>
            </div>
            <div className="rbm-table-wrap" ref={tableRef} tabIndex={0} role="region" aria-label="Ad results table">
              {rows.length ? (
                <table className="rbm-table">
                  <caption className="rbm-sr">{presetName} ad performance for {rangeText(period)}</caption>
                  <thead><tr>
                    {columns.map((key) => {
                      const col = COLS[key]; const sorted = sort?.key === key
                      return (
                        <th key={key} scope="col" data-col={key} aria-sort={sorted ? (sort.descending ? 'descending' : 'ascending') : 'none'}
                          className={`${focused === key ? 'is-focus' : ''} ${dragOver === key && dragKey && dragKey !== key ? 'is-dragover' : ''} ${dragKey === key ? 'is-dragging' : ''}`}
                          onDragOver={(e) => { if (!dragKey || key === 'ad') return; e.preventDefault(); if (dragOver !== key) setDragOver(key) }}
                          onDrop={(e) => { if (!dragKey) return; e.preventDefault(); moveColumn(dragKey, key); setDragKey(null); setDragOver(null) }}>
                          <span className="rbm-th-top">
                            {key === 'ad' ? 'Creative' : col.group}
                            {key !== 'ad' && (
                              <button type="button" className="rbm-grip" draggable aria-label={`Move ${col.label} column. Use Alt and Left or Right arrow.`}
                                onDragStart={(e) => { setDragKey(key); try { e.dataTransfer.setData('text/plain', key); e.dataTransfer.effectAllowed = 'move' } catch { /* ignore */ } }}
                                onDragEnd={() => { setDragKey(null); setDragOver(null) }}
                                onKeyDown={(e) => {
                                  if (!e.altKey || !['ArrowLeft', 'ArrowRight'].includes(e.key)) return
                                  const i = columns.indexOf(key); const next = i + (e.key === 'ArrowRight' ? 1 : -1)
                                  if (next < 1 || next >= columns.length) return
                                  e.preventDefault(); moveColumn(key, columns[next])
                                  setTimeout(() => tableRef.current?.querySelector(`[data-col="${key}"] .rbm-grip`)?.focus(), 0)
                                }}>⠿</button>
                            )}
                          </span>
                          <button type="button" className="rbm-sort" onClick={() => sortBy(key)}>
                            {col.label}<span className="rbm-sort-ind" aria-hidden="true">{sorted ? (sort.descending ? '↓' : '↑') : '↕'}</span>
                          </button>
                        </th>
                      )
                    })}
                  </tr></thead>
                  <tbody>
                    {shown.map((row) => (
                      <tr key={row.id}>{columns.map((key) => <td key={key} className={focused === key ? 'is-focus' : ''}>{cell(key, row)}</td>)}</tr>
                    ))}
                  </tbody>
                  <tfoot><tr>{columns.map((key) => <td key={key}>{cell(key, tableTotal, true)}</td>)}</tr></tfoot>
                </table>
              ) : <p className="rbm-empty">No ads match that search. Try an ad name, ID or creator.</p>}
            </div>
            <div className="rbm-table-foot">
              <span>{rows.length ? `${(curPage - 1) * PAGE_SIZE + 1}–${Math.min(curPage * PAGE_SIZE, rows.length)} of ${rows.length} ads` : '0 ads'} · {columns.length} columns · Drag column handles to rearrange; Ad stays fixed</span>
              <div className="rbm-actions">
                <button type="button" className="rbm-btn" disabled={curPage === 1} onClick={() => setPage(curPage - 1)}>Previous</button>
                <span>Page {curPage} of {pages}</span>
                <button type="button" className="rbm-btn" disabled={curPage === pages} onClick={() => setPage(curPage + 1)}>Next</button>
              </div>
            </div>
          </div>
      </div>

      <div className="rbm-section" id="rbm-leaderboard" ref={(el) => { secEls.current.leaderboard = el }}>
          <div className="rbm-sec-head"><div><h2>Leaderboard</h2><p>Only the health coaches who got leads in these dates, ranked best first.</p></div></div>
          <div className="rbm-panel rbm-scroll-x">
            {!board ? <Loader /> : board.length ? (
              <table className="rbm-route rbm-board">
                <caption className="rbm-sr">Health coach leaderboard for {rangeText(period)}</caption>
                <thead><tr>
                  <th scope="col">Health coach</th>
                  <th scope="col">Leads</th>
                  <th scope="col">Consultations</th>
                  <th scope="col">Conversions</th>
                  <th scope="col">Conversion %</th>
                </tr></thead>
                <tbody>
                  {board.map((r, i) => (
                    <tr key={r.id}>
                      <td><span className={`rbm-rank ${i < 3 ? `is-top is-top${i + 1}` : ''}`}>{i + 1}</span>{r.name}</td>
                      <td>{count(r.leads)}</td>
                      <td>{count(r.consultations)}</td>
                      <td>{count(r.conversions)}</td>
                      <td>{r.consultations ? `${convPct(r).toFixed(1)}%` : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : <p className="rbm-empty">No health coach got a lead in these dates.</p>}
          </div>
          <p className="rbm-note">Leads = leads (every funnel) handed to the health coach in these dates. Consultations = of those, the 1:1s that happened. Conversions = those that became an L2 sale (L2 or L1 &amp; L2). Conversion % = conversions ÷ consultations.</p>
      </div>

      </>)}

      <footer className="rbm-foot"><span>My Health School · RB Module</span><span>Live data · leads by registration day, bookings + consultations by booking day, L2 sales by payment day (IST) · Click any metric for its formula</span></footer>

      {modal?.kind === 'metric' && (() => {
        const c = CARDS.find((x) => x.key === modal.key)
        return (
          <Modal title={c.label} subtitle={`${rangeText(period)} · Live data`} onClose={() => setModal(null)}>
            <div className={`rbm-def-value vx-t-${c.tone}`}>{c.na ? 'N/A' : display(totals[c.key], c.type)}</div>
            <div className="rbm-formula">{c.formula}</div>
            {c.key === 'roas' && (
              <div className="rbm-howto">
                <h4>How we calculate ROAS</h4>
                <ol>
                  <li><b>L2 sales</b> in these dates: {count(totals.sales)} (L2 + L1 &amp; L2, approved, by payment day)</li>
                  <li><b>Revenue</b> = {count(totals.sales)} × ₹{L2_SALE_PRICE.toLocaleString('en-IN')} = {money(totals.roasRevenue)}</li>
                  <li><b>Ad spend</b> = {money(totals.spend)}</li>
                  <li><b>₹199 tripwire</b> = {count(totals.paid)} paid leads × ₹{TRIPWIRE_PRICE} = {money(totals.tripwire)}</li>
                  <li><b>Spend after tripwire</b> = {money(totals.spend)} − {money(totals.tripwire)} = {money(totals.netSpend)}</li>
                  <li><b>ROAS</b> = {money(totals.roasRevenue)} ÷ {money(totals.netSpend)} = <b>{display(totals.roas, 'ratio')}</b></li>
                </ol>
                <h4>App’s revenue rule</h4>
              </div>
            )}
            <p>{c.detail}</p>
            <p className="rbm-small">Data source plan · {c.source}</p>
            <button type="button" className="rbm-btn" onClick={() => focusTable(c.key)}>See this metric by ad</button>
          </Modal>
        )
      })()}

      {modal?.kind === 'media' && (() => {
        const ad = D?.ads.find((a) => a.id === modal.adId)
        return ad ? <AdMediaModal ad={ad} onClose={() => setModal(null)} /> : null
      })()}

      {modal?.kind === 'definitions' && (
        <Modal title="Read the same lead group" subtitle="Live data · Definitions" onClose={() => setModal(null)}>
          <p>Leads and paid leads count on the day they registered (IST). Bookings and consultations count on the day the 1:1 was booked, and L2 sales on the day they were paid — whenever the lead registered, the same dates the Sales Board uses. Data up to today, {dateText(asOf)}.</p>
          <div className="rbm-formula">Free Leads = Total Leads − Paid Leads (Paid = the ₹199 booking payment succeeded).<br />Free CPL = Ad Spend ÷ Free Leads.<br />Paid CPL = Ad Spend ÷ Paid Leads.<br />Total CPL = Ad Spend ÷ Total Leads.</div>
          <p>Ad clicks are Meta link clicks; squeeze visitors are Meta landing-page views. Booked = a setter’s completed booking call; Attended = a booked lead whose consultation is done; L2 sale = an approved conversion whose consult Level is L2 or L1 &amp; L2 (L1-only is left out).</p>
          <p>VSL page visits and watch %, and L2 refunds / cancellations, aren’t tracked by the app yet — they show “—”.</p>
        </Modal>
      )}

      {modal?.kind === 'settings' && (
        <SettingsModal monthKey={monthKey} goals={goals} onClose={() => setModal(null)}
          onSave={(month, g) => {
            const next = { ...readGoals(), [month]: g }
            try { localStorage.setItem(GOALS_KEY, JSON.stringify(next)) } catch { return 'This browser could not save the settings. Please try again.' }
            setGoals(next); setModal(null)
            say(`${monthText(month)} targets saved.${month === monthKey ? ' Both monthly meters are updated.' : ` The meters show ${monthText(monthKey)}.`}`)
            return ''
          }} />
      )}

      {modal?.kind === 'delete-preset' && (
        <Modal title="Delete this preset?" subtitle={`“${modal.name}”`} onClose={() => setModal(null)}>
          <p>The “{modal.name}” table view and its column choice will be removed from this browser. This can’t be undone.</p>
          <div className="rbm-modal-actions">
            <button type="button" className="rbm-btn" onClick={() => setModal(null)}>Cancel</button>
            <button type="button" className="rbm-btn rbm-btn--danger-solid" onClick={() => {
              const { [modal.id]: _gone, ...restCols } = view.columns
              const builtIn = Object.hasOwn(PRESETS, modal.id)
              saveView({ ...view, columns: restCols,
                customPresets: view.customPresets.filter((p) => p.id !== modal.id),
                hiddenPresets: builtIn ? [...new Set([...(view.hiddenPresets || []), modal.id])] : (view.hiddenPresets || []) })
              // land on the first preset still shown
              const left = presetItems.map(([id]) => id).filter((id) => id !== modal.id)
              if (preset === modal.id) { setPreset(left[0] || 'Decisions'); setFocused(null); setPage(1) }
              setModal(null)
              say(`The “${modal.name}” preset was deleted.`)
            }}><Ico name="trash" />Delete</button>
          </div>
        </Modal>
      )}

      {modal?.kind === 'columns' && (
        <ColumnsModal create={modal.create} current={columns} preset={preset} view={view} onClose={() => setModal(null)}
          onSave={(selected, name) => {
            const ordered = ['ad', ...columns.filter((k) => selected.includes(k)), ...selected.filter((k) => !columns.includes(k))]
            if (modal.create) {
              const taken = [...Object.keys(PRESETS), ...view.customPresets.map((p) => p.name)].some((x) => x.toLowerCase() === name.toLowerCase())
              if (!name || taken) return 'Enter a unique preset name.'
              const id = `saved-${Date.now()}`
              saveView({ ...view, customPresets: [...view.customPresets, { id, name, columns: ordered }] })
              setPreset(id)
            } else saveView({ ...view, columns: { ...view.columns, [preset]: ordered } })
            if (sort && !ordered.includes(sort.key)) setSort({ key: 'ad', descending: false })
            setModal(null); setPage(1)
            say('Your table view has been saved.')
            return ''
          }} />
      )}

      {modal?.kind === 'ad' && (() => {
        const ad = D?.ads.find((a) => a.id === modal.adId)
        if (!ad) return null
        const m = aggregate(D.select(period, ad.id))
        // Same tone cards as the Overview (label · icon · value · note), not clickable here.
        const tiles = [['Ad spend', money(m.spend), 'money', 'blue', 'Meta ad spend'], ['Paid leads', count(m.paid), 'coin', 'aqua', 'Verified ₹199 payments'],
          ['L2 sales', count(m.sales), 'diamond', 'lav', 'Approved L2 enrollments'], ['L2 CAC', money(m.cac), 'cost', 'apr', 'Spend ÷ L2 sales']]
        const daily = modal.tab === 'trend' ? D.select(period, ad.id).map((r) => ({ ...aggregate([r]), date: r.date })) : []
        const rowsOf = modal.tab === 'funnel' ? [
          ['Ad impressions', count(m.impressions)], ['Ad clicks', `${count(m.clicks)} · ${rate(m.ctr)} CTR`], ['Squeeze page visitors', count(m.squeeze)],
          ['Total leads captured', `${count(m.leads)} · ${rate(m.captureRate)} capture`], ['Free leads', `${count(m.free)} · Free CPL ${cost(m.freeCpl)}`],
          ['VSL page visitors', m.vsl == null ? '— · Not tracked yet' : count(m.vsl)], ['Paid leads', `${count(m.paid)} at ₹${ad.fee} · ${rate(m.freePaidRate)} of total leads`],
          ['Paid / Total CPL', `${cost(m.paidCpl)} / ${cost(m.totalCpl)}`], ['Booked · Free / Paid', `${count(m.freeBooked)} / ${count(m.paidBooked)}`],
          ['Attended · Free / Paid', `${count(m.freeAttended)} / ${count(m.paidAttended)}`], ['Booked → Attended', rate(m.attendRate)], ['Attended → L2', rate(m.closeRate)],
          ['L2 sales · Free / Paid', `${count(m.freeSales)} / ${count(m.paidSales)}`], ['Refunds / Cancellations', m.refunds == null ? '— · Not tracked yet' : `${count(m.refunds)} / ${count(m.cancellations)}`],
          ['Net L2 collected', money(m.netCollected)], ['Overall ROAS', `${ratio(m.roas)} · ${count(m.sales)} × ₹29,000 ÷ (${money(m.spend)} − ${money(m.tripwire)})`],
        ] : modal.tab === 'creative' ? [
          ['Campaign', ad.campaign || '—'], ['Ad set', ad.adSet || '—'], ['Format', ad.format],
          ['Created by', ad.creator || '—'], ['Creative angle', ad.angle || '—'], ['Video length', ad.duration ? `${ad.duration} seconds` : '—'],
          ...(ad.format === 'Video' ? [['3-second plays', count(m.plays3)], ['Hook rate', rate(m.hookRate)], ['ThruPlays', count(m.thruplays)], ['Hold rate', rate(m.holdRate)]] : []),
          ['VSL completion', m.vslCompleteRate == null ? '— · Not tracked yet' : rate(m.vslCompleteRate)],
        ] : []
        return (
          <Modal wide title={ad.name} subtitle={`${ad.untracked ? 'Leads with no ad code' : `AD${ad.id} · ${ad.format}${ad.campaign ? ` · ${ad.campaign}` : ''}`} · ${rangeText(period)}`} onClose={() => setModal(null)}>
            <div className="rbm-kpis rbm-kpis--modal">{tiles.map(([l, v, icon, tone, note]) => (
              <div key={l} className={`rbm-kpi rbm-kpi--static vx-t-${tone}`}>
                <span className="rbm-kpi-head"><span className="rbm-kpi-label">{l}</span><span className="rbm-kpi-icon"><Ico name={icon} size={18} /></span></span>
                <strong className="rbm-kpi-value">{v}</strong>
                <span className="rbm-kpi-note">{note}</span>
              </div>
            ))}</div>
            <Seg label="Ad detail views" items={[['funnel', 'Funnel'], ['creative', 'Creative'], ['trend', 'Daily results']]} value={modal.tab}
              onPick={(tab) => setModal({ ...modal, tab })} className="rbm-seg--detail" />
            {modal.tab === 'creative' && ad.hook && <div className="rbm-formula">{ad.hook}</div>}
            {modal.tab !== 'trend' && (
              <div className="rbm-rows">{rowsOf.map(([l, v]) => <div key={l} className="rbm-row"><span>{l}</span><strong>{v}</strong></div>)}</div>
            )}
            {modal.tab === 'creative' && <p className="rbm-small rbm-mt">From Meta. Hook = 3-second plays ÷ impressions. Hold = ThruPlays ÷ 3-second plays. A ThruPlay is 15 seconds viewed, or completion of a shorter video.</p>}
            {modal.tab === 'trend' && (
              <>
                <h3 className="rbm-h3">L2 CAC by acquisition date</h3>
                <p className="rbm-small">{rangeText(period)} · Dates with zero sales have unavailable CAC.</p>
                <LineChart rows={daily} valueKey="cac" label="L2 CAC" fmt={money} fmtDate={short} />
                <div className="rbm-panel rbm-scroll-x">
                  <table className="rbm-route rbm-route--daily">
                    <thead><tr><th>Date</th><th>Spend</th><th>Paid leads</th><th>L2 sales</th><th>CAC</th></tr></thead>
                    <tbody>{daily.map((r) => <tr key={r.date}><td>{short(r.date)}</td><td>{money(r.spend)}</td><td>{count(r.paid)}</td><td>{count(r.sales)}</td><td>{money(r.cac)}</td></tr>)}</tbody>
                  </table>
                </div>
              </>
            )}
          </Modal>
        )
      })()}

      {toast && createPortal(<div className="rbm-toast" role="status">{toast}</div>, document.body)}
    </section>
  )
}

function SettingsModal({ monthKey, goals, onClose, onSave }) {
  // Live data has no built-in target: an unsaved month starts empty.
  const start = goals[monthKey] || { adBudget: '', l2Target: '' }
  const [month, setMonth] = useState(monthKey)
  const [budget, setBudget] = useState(String(start.adBudget))
  const [target, setTarget] = useState(String(start.l2Target))
  const [err, setErr] = useState('')
  const pickMonth = (m) => {
    setMonth(m); setErr('')
    if (!validMonth(m)) return
    const g = goals[m] || { adBudget: '', l2Target: '' }
    setBudget(String(g.adBudget)); setTarget(String(g.l2Target))
  }
  const submit = (e) => {
    e.preventDefault()
    const b = Number(budget); const t = Number(target)
    if (!validMonth(month) || !validGoal(b) || !validGoal(t)) { setErr('Choose a month and enter a whole number greater than zero for both targets.'); return }
    setErr(onSave(month, { adBudget: b, l2Target: t }))
  }
  return (
    <Modal title="VSL Funnel settings" subtitle="Monthly ad budget and combined L2 sales target" onClose={onClose}>
      <form className="rbm-form" onSubmit={submit} noValidate>
        <p>Set your ad budget and L2 sales target for each month. Saving the current month updates both meters immediately.</p>
        <label className="rbm-label rbm-month">Month<input className="rbm-input" type="month" value={month} required onChange={(e) => pickMonth(e.target.value)} /></label>
        <div className="rbm-fields">
          <label className="rbm-label">Monthly ad budget (₹)<input className="rbm-input" type="number" min="1" step="1" inputMode="numeric" required value={budget} onChange={(e) => setBudget(e.target.value)} /><small>Gross ad spend planned for this month.</small></label>
          <label className="rbm-label">Monthly L2 sales target<input className="rbm-input" type="number" min="1" step="1" inputMode="numeric" required value={target} onChange={(e) => setTarget(e.target.value)} /><small>Total confirmed L2 sales from free and paid leads combined.</small></label>
        </div>
        <div className="rbm-formula rbm-help">
          <strong>How the meter colours work</strong>
          <p>Expected progress follows the calendar day of the month, with a 5% allowance around pace.</p>
          <p>Ad spend is green on pace, amber below pace and red above pace or over budget. L2 sales are green on track or above target, and amber behind pace.</p>
          <p>The marker shows the expected position by today. Monthly meters use the full current month to date, even when the report is set to Today or Last 7 days.</p>
        </div>
        <p className="rbm-small">{validMonth(month) && goals[month] ? 'Saved targets' : 'No targets saved yet'} · {validMonth(month) ? monthText(month) : '—'}</p>
        <p className="rbm-small">These targets are saved in this browser only. Each month keeps its own values.</p>
        {err && <p className="rbm-error" role="alert">{err}</p>}
        <div className="rbm-actions">
          <button type="submit" className="rbm-btn rbm-btn--primary">Save settings</button>
          <button type="button" className="rbm-btn" onClick={onClose}>Cancel</button>
        </div>
      </form>
    </Modal>
  )
}

function ColumnsModal({ create, current, preset, view, onClose, onSave }) {
  const [picked, setPicked] = useState(() => new Set(current.filter((k) => k !== 'ad')))
  const [name, setName] = useState('')
  const [err, setErr] = useState('')
  const flip = (k) => setPicked((s) => { const n = new Set(s); if (n.has(k)) n.delete(k); else n.add(k); return n })
  const defaults = PRESETS[preset] || view.customPresets.find((p) => p.id === preset)?.columns || PRESETS.Decisions
  const submit = (e) => {
    e.preventDefault()
    const sel = Object.keys(COLS).filter((k) => k !== 'ad' && picked.has(k))
    if (!sel.length) { setErr('Select at least one data column.'); return }
    setErr(onSave(sel, name.trim()))
  }
  return (
    <Modal wide title={create ? 'Save a table preset' : 'Choose your columns'} subtitle="Ad stays fixed. Select the data you want to compare." onClose={onClose}>
      <form onSubmit={submit}>
        {create && <label className="rbm-label rbm-preset-name">Preset name<input className="rbm-input" maxLength={40} required placeholder="e.g. Weekly coaching review" value={name} onChange={(e) => setName(e.target.value)} /></label>}
        {GROUPS.map((g) => {
          const cols = Object.values(COLS).filter((c) => c.group === g && c.key !== 'ad')
          if (!cols.length) return null
          const on = cols.filter((c) => picked.has(c.key)).length
          // One click ticks the whole group, or clears it when every box is already ticked.
          const flipGroup = () => setPicked((s) => {
            const n = new Set(s)
            cols.forEach((c) => { if (on === cols.length) n.delete(c.key); else n.add(c.key) })
            return n
          })
          return (
            <section key={g} className="rbm-colgroup">
              <header className="rbm-colgroup-head">
                <h3>{g}</h3>
                <span className="rbm-colgroup-count">{on} of {cols.length}</span>
                <button type="button" className="rbm-colgroup-all" onClick={flipGroup}>{on === cols.length ? 'Clear' : 'Select all'}</button>
              </header>
              <div className="rbm-colgrid">
                {cols.map((c) => (
                  <label key={c.key} className={`rbm-colopt${picked.has(c.key) ? ' is-on' : ''}`}>
                    <input type="checkbox" checked={picked.has(c.key)} onChange={() => flip(c.key)} />
                    <span>{c.label}</span>
                  </label>
                ))}
              </div>
            </section>
          )
        })}
        {err && <p className="rbm-error" role="alert">{err}</p>}
        <div className="rbm-actions rbm-colfoot">
          <button type="submit" className="rbm-btn rbm-btn--primary">{create ? 'Save preset' : 'Apply columns'}</button>
          <button type="button" className="rbm-btn" onClick={() => setPicked(new Set(Object.keys(COLS).filter((k) => k !== 'ad')))}>Select all</button>
          <button type="button" className="rbm-btn" onClick={() => setPicked(new Set(defaults.filter((k) => k !== 'ad')))}>Default columns</button>
        </div>
      </form>
    </Modal>
  )
}
