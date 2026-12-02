// ============================================================
// TimeRangePicker — rich date-range filter: presets sidebar + dual-month
// calendar + from/to, all in Kolkata (IST) time. Reports {from,to} as
// YYYY-MM-DD (or '' / '' for "Maximum" = all time). Self-contained: injects
// its own CSS once, themed via the app's --crm-* tokens.
// ============================================================
import { useState, useEffect, useRef, useCallback, Fragment } from 'react'
import { createPortal } from 'react-dom'

const STYLE_ID = 'time-range-picker-styles'
const CSS = `
.trp { position: relative; display: inline-block; }
.trp-wrap { display: inline-flex; flex-direction: column; gap: 4px; align-items: flex-start; }
.trp-label { font-size: .7rem; font-weight: 800; letter-spacing: .05em; text-transform: uppercase;
  color: var(--crm-muted-strong, #8b83a3); padding: 0 4px; }
.trp-trigger {
  display: inline-flex; align-items: center; gap: 8px; min-height: 44px;
  padding: 0 16px; background: linear-gradient(180deg, #7c3aed, #6d28d9); color: #fff; border: 0;
  border-radius: 50px; font: inherit; font-weight: 800; cursor: pointer; white-space: nowrap;
  box-shadow: 0 5px 0 #4c1d95, 0 11px 22px rgba(91,33,182,.34), inset 0 1px 0 rgba(255,255,255,.28);
  transition: transform .1s ease, box-shadow .1s ease;
}
.trp-trigger:hover { box-shadow: 0 6px 0 #4c1d95, 0 14px 28px rgba(91,33,182,.42), inset 0 1px 0 rgba(255,255,255,.28); }
.trp-trigger:active, .trp-trigger.is-open { transform: translateY(3px);
  box-shadow: 0 2px 0 #4c1d95, 0 5px 12px rgba(91,33,182,.3), inset 0 1px 0 rgba(255,255,255,.28); }
.trp-trigger svg { flex: 0 0 auto; }
.trp-caret { transition: transform .18s; }
.trp-trigger.is-open .trp-caret { transform: rotate(180deg); }

.trp-pop {
  position: fixed; z-index: 13000; width: min(780px, 95vw);
  /* Belt-and-braces for a viewport too short for the popover even after
     place() flips it above the trigger — scroll instead of silently
     clipping the footer (FROM/TO + Apply) like an unbounded height did. */
  max-height: calc(100vh - 16px); overflow-y: auto;
  background: #ffffff; color: var(--crm-deep, #1e293b);
  border: 1px solid rgba(196, 181, 253, .55); border-radius: 20px;
  box-shadow: 0 8px 0 rgba(124,58,237,.10), 0 34px 70px rgba(46,16,101,.34);
  display: grid; grid-template-columns: 216px 1fr;
}
@media (max-width: 680px) { .trp-pop { grid-template-columns: 1fr; width: 94vw; } }

.trp-side { border-right: 1px solid var(--crm-line, #e6e1f5); padding: 16px 12px;
  max-height: 500px; overflow-y: auto; background: #fbfaff;
  scrollbar-width: none; -ms-overflow-style: none; }
.trp-side::-webkit-scrollbar { width: 0; height: 0; display: none; }
.trp-side-h { font-size: .66rem; font-weight: 800; letter-spacing: .08em; text-transform: uppercase;
  color: var(--crm-muted, #94a3b8); padding: 2px 8px 12px; }
.trp-opt { display: flex; align-items: center; gap: 11px; width: 100%; border: 0; background: none;
  font: inherit; font-weight: 600; font-size: .85rem; color: var(--crm-deep, #1e293b); padding: 9px 11px; border-radius: 11px;
  cursor: pointer; text-align: left; transition: transform .08s ease, box-shadow .08s ease, background .1s ease; }
.trp-opt:hover { background: rgba(124,58,237,.08); }
.trp-opt.is-on { background: linear-gradient(180deg, #f1ebfe, #e7dcfb); color: var(--crm-primary, #5B21B6); font-weight: 800;
  box-shadow: 0 3px 0 #d3c4f4, inset 0 1px 0 rgba(255,255,255,.7); }
.trp-opt.is-on:active { transform: translateY(2px); box-shadow: 0 1px 0 #d3c4f4, inset 0 1px 0 rgba(255,255,255,.7); }
.trp-opt-ico { flex: 0 0 auto; width: 18px; height: 18px; color: var(--crm-muted-strong, #8b83a3);
  display: inline-flex; align-items: center; justify-content: center; }
.trp-opt.is-on .trp-opt-ico { color: var(--crm-primary, #5B21B6); }
.trp-opt-lab { flex: 1 1 auto; min-width: 0; }
.trp-opt-dot { flex: 0 0 auto; width: 8px; height: 8px; border-radius: 50%; background: var(--crm-primary, #5B21B6); }
.trp-sep { height: 1px; background: var(--crm-line, #ece5f6); margin: 8px 10px; }

.trp-main { padding: 18px 20px; display: flex; flex-direction: column; min-width: 0; }
.trp-cals { display: flex; gap: 26px; }
@media (max-width: 560px) { .trp-cals { flex-direction: column; gap: 12px; } }
.trp-cal { flex: 1; min-width: 0; }
.trp-cal-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 10px; }
.trp-cal-title { font-weight: 800; font-size: .95rem; color: var(--crm-deep, #1e293b); }
.trp-nav { border: 0; background: linear-gradient(180deg, #ffffff, #f4f0fb); cursor: pointer; color: var(--crm-primary, #6d28d9);
  display: inline-flex; padding: 8px; border-radius: 11px;
  box-shadow: 0 3px 0 #e2d9f6, 0 6px 12px rgba(91,33,182,.12); transition: transform .09s ease, box-shadow .09s ease; }
.trp-nav:hover { box-shadow: 0 4px 0 #e2d9f6, 0 8px 16px rgba(91,33,182,.18); }
.trp-nav:active { transform: translateY(2px); box-shadow: 0 1px 0 #e2d9f6, 0 2px 6px rgba(91,33,182,.12); }
.trp-nav:disabled { opacity: .3; cursor: default; box-shadow: none; }
.trp-grid { display: grid; grid-template-columns: repeat(7, 1fr); gap: 3px; }
.trp-dow { text-align: center; font-size: .68rem; font-weight: 700; color: var(--crm-muted, #94a3b8);
  padding: 4px 0 8px; }
.trp-day { aspect-ratio: 1; border: 0; background: none; font: inherit; font-size: .85rem; font-weight: 600;
  color: var(--crm-deep, #1e293b); cursor: pointer; border-radius: 10px; display: flex; align-items: center; justify-content: center; }
.trp-day:hover:not(:disabled):not(.is-end) { background: rgba(124,58,237,.10); }
.trp-day.is-out { visibility: hidden; }
.trp-day:disabled { color: var(--crm-muted, #cbd5e1); cursor: default; }
.trp-day.in-range { background: rgba(124,58,237,.13); border-radius: 0; color: var(--crm-primary, #5B21B6); }
.trp-day.is-start { border-top-left-radius: 10px; border-bottom-left-radius: 10px; }
.trp-day.is-finish { border-top-right-radius: 10px; border-bottom-right-radius: 10px; }
.trp-day.is-end { background: linear-gradient(180deg, #7c3aed, #6d28d9); color: #fff; border-radius: 11px;
  box-shadow: 0 4px 0 #4c1d95, 0 8px 15px rgba(91,33,182,.36), inset 0 1px 0 rgba(255,255,255,.3); }

.trp-foot { margin-top: 18px; padding-top: 16px; border-top: 1px solid var(--crm-line, #f0ebfa); }
.trp-sel-label { font-size: .8rem; font-weight: 600; color: var(--crm-muted-strong, #8b83a3); margin-bottom: 9px; }
.trp-sel-row { display: flex; align-items: flex-end; gap: 12px; flex-wrap: wrap; }
.trp-sel-field { display: flex; flex-direction: column; gap: 6px; }
.trp-sel-flab { font-size: .7rem; font-weight: 800; letter-spacing: .05em; text-transform: uppercase;
  color: var(--crm-muted-strong, #8b83a3); }
.trp-pill { display: inline-flex; align-items: center; gap: 9px; border: 1px solid var(--crm-line, #e6e1f5);
  border-radius: 13px; padding: 11px 16px; font-weight: 800; font-size: .88rem; color: var(--crm-deep, #3B0764);
  background: linear-gradient(180deg, #ffffff, #faf8ff);
  box-shadow: 0 4px 0 #ece5f6, 0 7px 14px rgba(91,33,182,.08), inset 0 1px 0 rgba(255,255,255,.9); }
.trp-pill svg { color: var(--crm-primary, #8b5cf6); flex: 0 0 auto; }
.trp-arrow { color: var(--crm-muted, #b3a3e0); display: inline-flex; }
.trp-actions { margin-left: auto; display: flex; gap: 10px; }
.trp-btn { border: 0; border-radius: 50px; font: inherit; font-weight: 800; padding: 11px 28px; cursor: pointer; font-size: .88rem;
  transition: transform .1s ease, box-shadow .1s ease; }
.trp-btn--ghost { background: linear-gradient(180deg, #ffffff, #f7f4fd); color: var(--crm-muted-strong, #64748b);
  box-shadow: 0 4px 0 #ece5f6, 0 7px 14px rgba(91,33,182,.10), inset 0 1px 0 rgba(255,255,255,.9); }
.trp-btn--ghost:hover { color: var(--crm-primary, #5B21B6); box-shadow: 0 5px 0 #e2d9f6, 0 9px 18px rgba(91,33,182,.14), inset 0 1px 0 rgba(255,255,255,.9); }
.trp-btn--ghost:active { transform: translateY(3px); box-shadow: 0 1px 0 #ece5f6, 0 3px 8px rgba(91,33,182,.1), inset 0 1px 0 rgba(255,255,255,.9); }
.trp-btn--go { background: linear-gradient(180deg, #7c3aed, #6d28d9); color: #fff;
  box-shadow: 0 5px 0 #4c1d95, 0 11px 22px rgba(91,33,182,.34), inset 0 1px 0 rgba(255,255,255,.28); }
.trp-btn--go:hover:not(:disabled) { box-shadow: 0 6px 0 #4c1d95, 0 14px 28px rgba(91,33,182,.42), inset 0 1px 0 rgba(255,255,255,.28); }
.trp-btn--go:active:not(:disabled) { transform: translateY(3px); box-shadow: 0 2px 0 #4c1d95, 0 5px 12px rgba(91,33,182,.3), inset 0 1px 0 rgba(255,255,255,.28); }
.trp-btn--go:disabled { opacity: .5; cursor: default; box-shadow: none; }
.trp-tz { display: inline-flex; align-items: center; gap: 7px; font-size: .78rem; color: var(--crm-muted, #a99fc5); margin-top: 14px; }
/* Desktop: the mobile-only bottom-sheet chrome is hidden. */
.trp-back { display: none; }
.trp-sheet-head { display: none; }
.trp-nav--mob { display: none !important; }
/* Mobile: render as a full-width bottom sheet — quick-range pills + one full-width
   month + Cancel/Update, over a dimmed backdrop. */
@media (max-width: 680px) {
  .trp-back { display: block; position: fixed; inset: 0; background: rgba(30, 18, 60, .42); z-index: 998; }
  .trp-pop {
    position: fixed !important; left: 0 !important; right: 0 !important; top: auto !important; bottom: 0 !important;
    width: 100% !important; max-width: 100% !important; max-height: 92vh; overflow-y: auto;
    display: flex; flex-direction: column; border-radius: 22px 22px 0 0; z-index: 999;
    box-shadow: 0 -18px 50px rgba(30, 18, 60, .28); }
  .trp-pop::before { content: ''; display: block; width: 42px; height: 5px; border-radius: 999px; background: #d8d0ec; margin: 10px auto 2px; }
  .trp-sheet-head { display: flex; align-items: center; justify-content: space-between; padding: 6px 20px 4px; }
  .trp-sheet-head b { font-size: 1.25rem; font-weight: 800; color: #241b3d; }
  .trp-sheet-close { border: 0; background: none; color: #6d28d9; font-weight: 700; font-size: .95rem; cursor: pointer; padding: 6px; }
  .trp-side { border-right: 0; display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; padding: 12px 16px; overflow: visible; }
  .trp-side-h, .trp-sep { display: none; }
  .trp-opt { width: auto; justify-content: center; text-align: center; border: 1.5px solid #e2dbf1; border-radius: 999px; padding: 10px 8px; font-size: .8rem; box-shadow: none; }
  .trp-opt-lab { flex: 0 1 auto; }
  .trp-opt-ico, .trp-opt-dot { display: none; }
  .trp-opt.is-on { border-color: #6d28d9; background: linear-gradient(180deg, #f1ebfe, #e7dcfb); box-shadow: none; }
  .trp-main { padding: 4px 16px 0; }
  .trp-cals { flex-direction: column; gap: 0; }
  .trp-cals .trp-cal + .trp-cal { display: none; }
  .trp-nav--mob { display: inline-flex !important; }
  .trp-day { font-size: .95rem; }
  .trp-foot { position: sticky; bottom: 0; background: #fff; margin-top: 12px; padding: 14px 0 16px; }
  .trp-actions { margin-left: 0; width: 100%; }
  .trp-actions .trp-btn { flex: 1 1 0; padding: 13px 0; }
  .trp-tz { display: none; }
}

/* Inline mode — calendar rendered directly in place (no trigger, no popover). */
.trp-inline { display: block; width: 100%; }
.trp-pop--inline {
  position: static; z-index: auto; width: 100%;
  box-shadow: none; border: 1px solid var(--crm-line, #e6e1f5); border-radius: 14px;
}
.trp-pop--inline { grid-template-columns: 190px 1fr; }
.trp-pop--inline .trp-main { padding: 14px 16px; }
.trp-pop--inline .trp-side { padding: 14px 12px; }
/* Inline lives in a narrow drawer, so show a single month (both nav arrows). */
.trp-pop--inline .trp-cals { flex-direction: column; gap: 0; }
.trp-pop--inline .trp-cals .trp-cal + .trp-cal { display: none; }
.trp-pop--inline .trp-nav--mob { display: inline-flex !important; }
/* Inline + dual — a wide host (e.g. the Fixed Appointments options card) shows
   BOTH months side by side again, with Cancel beside Update. */
.trp-pop--inline.trp-pop--dual { grid-template-columns: 216px 1fr; }
.trp-pop--inline.trp-pop--dual .trp-main { padding: 18px 22px; }
.trp-pop--inline.trp-pop--dual .trp-side { padding: 16px 12px; }
.trp-pop--inline.trp-pop--dual .trp-cals { flex-direction: row; gap: 26px; }
.trp-pop--inline.trp-pop--dual .trp-cals .trp-cal + .trp-cal { display: block; }
.trp-pop--inline.trp-pop--dual .trp-nav--mob { display: none !important; }
@media (max-width: 1240px) {
  .trp-pop--inline.trp-pop--dual .trp-cals { flex-direction: column; }
  .trp-pop--inline.trp-pop--dual .trp-cals .trp-cal + .trp-cal { display: none; }
  .trp-pop--inline.trp-pop--dual .trp-nav--mob { display: inline-flex !important; }
}
@media (max-width: 680px) {
  .trp-pop--inline { grid-template-columns: 1fr; width: 100%; }
  .trp-pop--inline .trp-side { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; border-right: 0; }
}

/* Quick mode (report filters): 1D · 7D · 15D · 30D · Custom as one segmented
   control in place of the single trigger; only Custom opens the card. */
.trp--quick { display: inline-flex; max-width: 100%; min-width: 0; }
.trp-seg { display: inline-flex; align-items: center; gap: 2px; padding: 3px; max-width: 100%; min-width: 0;
  border: 1px solid var(--crm-line, #e6e1f5); border-radius: 12px; background: #fff; }
.trp-seg-btn { border: 0; background: none; font: inherit; font-weight: 700; white-space: nowrap; cursor: pointer;
  color: var(--crm-muted-strong, #6b6684); height: 32px; padding: 0 12px; border-radius: 9px; flex: 0 0 auto;
  display: inline-flex; align-items: center; gap: 6px; transition: background .15s ease, color .15s ease; }
.trp-seg-btn:hover { color: var(--crm-primary, #6d28d9); background: rgba(124,58,237,.07); }
.trp-seg-btn.is-on, .trp-seg-btn.is-on:hover { background: var(--crm-primary, #6d28d9); color: #fff; }
.trp-seg-btn--custom { flex: 0 1 auto; min-width: 0; }
.trp-seg-btn--custom > span { overflow: hidden; text-overflow: ellipsis; }
.trp-seg-btn--custom svg { flex: 0 0 auto; }
/* Card layout without the quick-ranges column: preset row on top, then the
   calendar, then the selected range + Cancel / Update. */
.trp-pop--top { display: flex; flex-direction: column; width: min(560px, 95vw); }
.trp-pop--top .trp-seg--card { align-self: flex-start; margin: 14px 16px 0; flex-wrap: wrap; }
.trp-pop--top.trp-pop--inline { width: 100%; }
/* Slim footer: the picked range as one line, Cancel / Update on the right. */
.trp-foot--slim { display: flex; align-items: center; flex-wrap: wrap; gap: 10px 12px; margin-top: 12px; padding-top: 12px; }
.trp-range { display: inline-flex; align-items: center; gap: 7px; min-width: 0; font-weight: 700;
  color: var(--crm-deep, #1b1530); }
.trp-range svg { flex: 0 0 auto; color: var(--crm-primary, #6d28d9); }
.trp-range.is-empty { font-weight: 500; color: var(--crm-muted, #8b83a3); }
.trp-foot--slim .trp-actions { margin-left: auto; }
`
if (typeof document !== 'undefined') {
  // Update-if-exists (not create-once) so CSS edits apply on hot-reload too.
  let el = document.getElementById(STYLE_ID)
  if (!el) { el = document.createElement('style'); el.id = STYLE_ID; document.head.appendChild(el) }
  el.textContent = CSS
}

const pad = (n) => String(n).padStart(2, '0')
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
const parseYmd = (s) => { const [y, m, dd] = s.split('-').map(Number); return new Date(y, m - 1, dd) }
const midnight = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate())
const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x }
const sameDay = (a, b) => a && b && ymd(a) === ymd(b)
const fmtNice = (d) => d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

const PRESETS = [
  { id: 'today', label: 'Today' },
  { id: 'yesterday', label: 'Yesterday' },
  { id: 'last7', label: 'Last 7 days' },
  { id: 'last14', label: 'Last 14 days' },
  { id: 'last15', label: 'Last 15 days' },
  { id: 'last28', label: 'Last 28 days' },
  { id: 'last30', label: 'Last 30 days' },
  { id: 'thisweek', label: 'This week' },
  { id: 'lastweek', label: 'Last week' },
  // Short names everywhere (the user's call, 2026-11-24): This mon · Last mon · Max.
  { id: 'thismonth', label: 'This mon' },
  { id: 'lastmonth', label: 'Last mon' },
  { id: 'max', label: 'Max' },
]
function presetRange(id) {
  const t = midnight(new Date())
  switch (id) {
    case 'today': return [t, t]
    case 'yesterday': return [addDays(t, -1), addDays(t, -1)]
    case 'last7': return [addDays(t, -6), t]
    case 'last14': return [addDays(t, -13), t]
    case 'last15': return [addDays(t, -14), t]
    case 'last28': return [addDays(t, -27), t]
    case 'last30': return [addDays(t, -29), t]
    case 'thisweek': return [addDays(t, -t.getDay()), t]
    case 'lastweek': { const end = addDays(t, -t.getDay() - 1); return [addDays(end, -6), end] }
    case 'thismonth': return [new Date(t.getFullYear(), t.getMonth(), 1), t]
    case 'lastmonth': return [new Date(t.getFullYear(), t.getMonth() - 1, 1), new Date(t.getFullYear(), t.getMonth(), 0)]
    case 'max': return [null, null]
    default: return [t, t]
  }
}
// Which preset (if any) matches a concrete from/to. The ones shown as buttons
// are tried first, so on Nov 14 "This month" (Nov 1–14) reads as This month,
// not as the hidden "Last 14 days" that covers the same days.
const MATCH_ORDER = ['today', 'last7', 'last15', 'last30', 'yesterday', 'thismonth', 'lastmonth']
const PRESETS_BY_MATCH = [...MATCH_ORDER.map((id) => PRESETS.find((p) => p.id === id)), ...PRESETS.filter((p) => !MATCH_ORDER.includes(p.id))]
function matchPreset(from, to, prefer = []) {
  if (!from && !to) return 'max'
  // A page's own outside buttons win a tie (e.g. on the 7th "This month" = "Last 7 days").
  const order = prefer.length ? [...prefer.map((id) => PRESETS.find((p) => p.id === id)).filter(Boolean), ...PRESETS_BY_MATCH] : PRESETS_BY_MATCH
  for (const p of order) {
    if (p.id === 'max') continue
    const [a, b] = presetRange(p.id)
    if (a && b && ymd(a) === from && ymd(b) === to) return p.id
  }
  return null
}
export function triggerLabel(from, to) {
  if (!from && !to) return 'Max'
  const pid = matchPreset(from, to)
  const a = from ? parseYmd(from) : null
  const b = to ? parseYmd(to) : null
  const lbl = pid ? (PRESETS.find((p) => p.id === pid)?.label) : null
  if (a && b && ymd(a) === ymd(b)) return `${lbl || 'Day'}: ${fmtNice(a)}`
  if (a && b) return `${lbl ? lbl + ': ' : ''}${a.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} – ${fmtNice(b)}`
  return 'Pick dates'
}

// Quick mode: the four outside buttons, and the presets kept inside the card.
// The app-wide layout (the user's pick, 2026-11-24): 1D · 7D · This month ·
// Last month · Custom. 15D / 30D moved inside the Custom card.
const QUICK_DEFAULT_IDS = ['today', 'last7', 'thismonth', 'lastmonth']
// Short outside-button labels for presets a page can pick with `quickIds`.
const QUICK_LABEL = { today: '1D', last7: '7D', last15: '15D', last30: '30D', thismonth: 'This mon', lastmonth: 'Last mon', yesterday: 'Yesterday', max: 'Max' }
const CARD_PRESETS_ALL = ['yesterday', 'last15', 'last30', 'thismonth', 'lastmonth', 'max']
const presetLabel = (id) => PRESETS.find((p) => p.id === id)?.label || ''
// A range as one short line: "Nov 1 – Nov 14, 2026" (year once when both ends
// share it), "Nov 13, 2026" for a single day.
function rangeText(a, b) {
  if (!a) return ''
  if (!b || ymd(a) === ymd(b)) return fmtNice(a)
  const sameYear = a.getFullYear() === b.getFullYear()
  const left = sameYear ? a.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : fmtNice(a)
  return `${left} – ${fmtNice(b)}`
}
// What the Custom button says when a non-quick range is applied: the dates
// themselves (Yesterday / This month / Last month / picked days) — only
// Maximum, which has no dates, is shown by name.
function customLabel(from, to, pid) {
  if (pid === 'max' || (!from && !to)) return 'Max'
  return shortRange(from ? parseYmd(from) : null, to ? parseYmd(to) : null) || 'Custom'
}
// The button's own label is kept short so a filter row stays on one line (the
// user's call, 2026-11-15): no year inside the current year, and the month once
// when both ends share it — "Nov 2 – 11", "Oct 28 – Nov 11". The full range is
// in the button's tooltip and in the card.
function shortRange(a, b) {
  if (!a) return ''
  const thisYear = new Date().getFullYear()
  const md = (d) => d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
  if (!b || ymd(a) === ymd(b)) return a.getFullYear() === thisYear ? md(a) : fmtNice(a)
  if (a.getFullYear() !== thisYear || b.getFullYear() !== thisYear) return rangeText(a, b)
  if (a.getMonth() === b.getMonth()) return `${md(a)} – ${b.getDate()}`
  return `${md(a)} – ${md(b)}`
}

// Per-preset leading icon (clock for Yesterday, bars for Last 7 days, an infinity
// mark for Maximum, calendar for the rest) — matches the reference rail.
function optIcon(id) {
  const s = { width: 17, height: 17, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round' }
  if (id === 'yesterday') return <svg {...s}><circle cx="12" cy="12" r="9" /><path d="M12 7.5v4.7l3 1.8" /></svg>
  if (id === 'last7') return <svg {...s}><path d="M5 20v-8M12 20V4M19 20v-5" /></svg>
  if (id === 'max') return <svg {...s}><circle cx="8" cy="12" r="3.4" /><circle cx="16" cy="12" r="3.4" /></svg>
  return <svg {...s}><rect x="3" y="4.5" width="18" height="16" rx="2.5" /><path d="M3 9h18M8 2.5v4M16 2.5v4" /></svg>
}

function MonthGrid({ view, start, end, hover, onPick, onHover, maxDate }) {
  const first = new Date(view.getFullYear(), view.getMonth(), 1)
  const lead = first.getDay()
  const days = new Date(view.getFullYear(), view.getMonth() + 1, 0).getDate()
  const cells = []
  for (let i = 0; i < lead; i++) cells.push(null)
  for (let d = 1; d <= days; d++) cells.push(new Date(view.getFullYear(), view.getMonth(), d))
  const rangeEnd = end || hover
  const inRange = (d) => start && rangeEnd && d > (start < rangeEnd ? start : rangeEnd) && d < (start < rangeEnd ? rangeEnd : start)
  return (
    <div className="trp-grid">
      {DOW.map((w) => <div key={w} className="trp-dow">{w}</div>)}
      {cells.map((d, i) => {
        if (!d) return <span key={i} className="trp-day is-out" />
        const disabled = maxDate && d > maxDate
        const isStart = sameDay(d, start)
        const isFinish = sameDay(d, end) || (start && !end && sameDay(d, hover) && hover >= start)
        const endpoint = isStart || isFinish
        return (
          <button key={i} type="button" disabled={disabled}
            className={`trp-day ${inRange(d) ? 'in-range' : ''} ${endpoint ? 'is-end' : ''} ${isStart ? 'is-start' : ''} ${isFinish ? 'is-finish' : ''}`}
            onClick={() => onPick(d)} onMouseEnter={() => onHover(d)}>
            {d.getDate()}
          </button>
        )
      })}
    </div>
  )
}

// `quick` (default for report filters; off for booking pickers that look ahead,
// e.g. leave requests) = the 1D/7D/15D/30D/Custom buttons + the slim card.
export default function TimeRangePicker({ from = '', to = '', onChange, defaultPreset = 'last7', storageKey = 'trp-preset', persist = true, inline = false, dual = false, label = '', onDone, allowFuture = false, quick = !allowFuture, quickIds = null }) {
  // `quickIds` (optional): which presets sit as outside buttons instead of 1D · 7D · This month · Last month.
  const qIds = quickIds || QUICK_DEFAULT_IDS
  const QUICK = qIds.map((id) => ({ id, label: QUICK_LABEL[id] || presetLabel(id), title: presetLabel(id) }))
  const CARD_PRESETS = CARD_PRESETS_ALL.filter((id) => !qIds.includes(id))
  // The card has the preset row on top (no quick-ranges column) in quick mode and
  // in inline mode (which has no outside buttons, so its row carries all of them).
  const topLayout = quick || inline
  const [open, setOpen] = useState(false)
  const [pos, setPos] = useState(null)
  const btnRef = useRef(null)
  const popRef = useRef(null)
  // Pending selection while the popover is open (applied on Update).
  const [start, setStart] = useState(null)
  const [end, setEnd] = useState(null)
  const [hover, setHover] = useState(null)
  const [view, setView] = useState(() => midnight(new Date()))
  // Reports can't look past today; a booking (e.g. a leave request) can (allowFuture).
  const maxDate = allowFuture ? null : midnight(new Date())
  const seeded = useRef(false)

  // Seed once from a stored preset (or the default) and report it up.
  useEffect(() => {
    if (seeded.current) return
    seeded.current = true
    if (from || to) return // parent already has a range
    let pid = defaultPreset
    if (persist) { try { pid = localStorage.getItem(storageKey) || defaultPreset } catch { /* ignore */ } }
    const [a, b] = presetRange(pid)
    onChange && onChange(a ? ymd(a) : '', b ? ymd(b) : '')
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // Inline mode: seed the pending selection from the current range so the
  // calendar always reflects what is applied (no trigger, always visible).
  useEffect(() => {
    if (!inline) return
    if (from && to) { setStart(parseYmd(from)); setEnd(parseYmd(to)); setView(midnight(parseYmd(to.length ? to : from))) }
    else if (!from && !to) { setStart(null); setEnd(null) }
  }, [inline, from, to])

  // The full (non-inline) popover's height is stable — sidebar + dual
  // calendar + footer — so this estimate lets the very FIRST placement
  // already flip above the trigger when needed, without waiting on a
  // measure-after-mount pass that's prone to a timing race with React
  // committing the state update that mounts the popover in the first place.
  const EST_POP_HEIGHT = 520

  // Placement: flip the popover ABOVE the trigger instead of below it when
  // there isn't enough room below — otherwise it used to run off the bottom
  // of the screen with no way to reach the footer (FROM/TO + Apply), since
  // .trp-pop clips its own overflow rather than growing past the viewport.
  const place = useCallback(() => {
    const r = btnRef.current?.getBoundingClientRect()
    if (!r) return
    const w = popRef.current?.getBoundingClientRect().width || Math.min(760, window.innerWidth * 0.94)
    let left = r.left
    if (left + w > window.innerWidth - 8) left = Math.max(8, window.innerWidth - w - 8)

    const popH = popRef.current?.getBoundingClientRect().height || EST_POP_HEIGHT
    const spaceBelow = window.innerHeight - r.bottom - 8
    const spaceAbove = r.top - 8
    const top = (popH > spaceBelow && spaceAbove > spaceBelow)
      ? Math.max(8, r.top - popH - 8)
      : r.bottom + 8
    setPos({ left, top })
  }, [])
  useEffect(() => {
    if (!open) return undefined
    place()
    // Re-place once more after the popover's first real render (double-rAF —
    // one frame just to let React commit the mount from the call above, a
    // second to be certain layout has happened) so the estimate above gets
    // corrected to the popover's actual measured height.
    let raf2 = 0
    const raf1 = requestAnimationFrame(() => { raf2 = requestAnimationFrame(place) })
    const close = (e) => { if (!btnRef.current?.contains(e.target) && !popRef.current?.contains(e.target)) setOpen(false) }
    const rip = () => place()
    document.addEventListener('mousedown', close)
    window.addEventListener('resize', rip); window.addEventListener('scroll', rip, true)
    return () => {
      cancelAnimationFrame(raf1); cancelAnimationFrame(raf2)
      document.removeEventListener('mousedown', close); window.removeEventListener('resize', rip); window.removeEventListener('scroll', rip, true)
    }
  }, [open, place])

  // On open, load the current from/to into the pending selection.
  const openPop = () => {
    if (from && to) { setStart(parseYmd(from)); setEnd(parseYmd(to)); setView(midnight(parseYmd(to.length ? to : from))) }
    else if (!from && !to) { setStart(null); setEnd(null) }
    setHover(null); setOpen(true)
  }

  const pick = (d) => {
    if (!start || end) { setStart(d); setEnd(null) }
    else if (d >= start) setEnd(d)
    else { setStart(d); setEnd(null) }
  }
  const applyPreset = (id) => {
    const [a, b] = presetRange(id)
    setStart(a); setEnd(b); setHover(null)
    if (a) setView(midnight(a))
    if (persist) { try { localStorage.setItem(storageKey, id) } catch { /* ignore */ } }
    // Presets apply immediately, like the reference picker's "Recently used".
    onChange && onChange(a ? ymd(a) : '', b ? ymd(b) : '')
    setOpen(false)
    onDone && onDone()   // inline: the host (a filter drawer on a phone) can close its card now
  }
  const commit = () => {
    const f = start ? ymd(start) : ''
    const t = (end || start) ? ymd(end || start) : ''
    if (persist) { try { localStorage.setItem(storageKey, matchPreset(f, t) || 'custom') } catch { /* ignore */ } }
    onChange && onChange(f, t)
    setOpen(false)
    onDone && onDone()
  }

  const activePreset = matchPreset(from, to, qIds)
  // When the quick-ranges column scrolls on its own (inline host that caps it),
  // bring the selected range into view so it is never hidden below the fold.
  useEffect(() => {
    const side = popRef.current?.querySelector('.trp-side')
    const on = side?.querySelector('.trp-opt.is-on')
    if (!side || !on || side.scrollHeight <= side.clientHeight) return
    const sR = side.getBoundingClientRect(); const oR = on.getBoundingClientRect()
    if (oR.top < sR.top || oR.bottom > sR.bottom) side.scrollTop += oR.top - sR.top - (side.clientHeight - oR.height) / 2
  }, [activePreset, open])
  const next = new Date(view.getFullYear(), view.getMonth() + 1, 1)

  const panel = (
    <>
          {!inline && (
          <div className="trp-sheet-head">
            <b>Dates</b>
            <button type="button" className="trp-sheet-close" onClick={() => setOpen(false)}>Close</button>
          </div>
          )}
          {topLayout ? (
          <div className="trp-seg trp-seg--card" role="group" aria-label="Quick ranges">
            {(inline ? [...QUICK.map((q) => q.id), ...CARD_PRESETS] : CARD_PRESETS).map((id) => (
              <button key={id} type="button" className={`trp-seg-btn ${activePreset === id ? 'is-on' : ''}`}
                title={presetLabel(id)} onClick={() => applyPreset(id)}>{QUICK.find((q) => q.id === id)?.label || presetLabel(id)}</button>
            ))}
          </div>
          ) : (
          <div className="trp-side">
            <div className="trp-side-h">Quick ranges</div>
            {PRESETS.map((p) => (
              <Fragment key={p.id}>
                {/* Section dividers: day-ranges · week/month · maximum. */}
                {(p.id === 'thisweek' || p.id === 'max') && <div className="trp-sep" />}
                <button type="button" className={`trp-opt ${activePreset === p.id ? 'is-on' : ''}`} onClick={() => applyPreset(p.id)}>
                  <span className="trp-opt-ico">{optIcon(p.id)}</span>
                  <span className="trp-opt-lab">{p.label}</span>
                  {activePreset === p.id && <span className="trp-opt-dot" />}
                </button>
              </Fragment>
            ))}
            {/* Custom = pick your own dates on the calendar. Clearing the pending
                selection lets you tap a fresh start/end, then Update. Highlighted
                whenever the current range matches no preset. */}
            <div className="trp-sep" />
            <button type="button" className={`trp-opt ${activePreset === null ? 'is-on' : ''}`}
              onClick={() => { setStart(null); setEnd(null); setHover(null) }}>
              <span className="trp-opt-ico">
                <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 20h9" /><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z" /></svg>
              </span>
              <span className="trp-opt-lab">Custom</span>
              {activePreset === null && <span className="trp-opt-dot" />}
            </button>
          </div>
          )}
          <div className="trp-main">
            <div className="trp-cals">
              {[view, next].map((mv, idx) => (
                <div className="trp-cal" key={idx}>
                  <div className="trp-cal-head">
                    {idx === 0
                      ? <button type="button" className="trp-nav" onClick={() => setView(new Date(view.getFullYear(), view.getMonth() - 1, 1))} aria-label="Previous month"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M15 18l-6-6 6-6" /></svg></button>
                      : <span style={{ width: 26 }} />}
                    <span className="trp-cal-title">{MONTHS[mv.getMonth()]} {mv.getFullYear()}</span>
                    {idx === 1
                      ? <button type="button" className="trp-nav" onClick={() => setView(new Date(view.getFullYear(), view.getMonth() + 1, 1))} aria-label="Next month"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M9 6l6 6-6 6" /></svg></button>
                      : <button type="button" className="trp-nav trp-nav--mob" onClick={() => setView(new Date(view.getFullYear(), view.getMonth() + 1, 1))} aria-label="Next month"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M9 6l6 6-6 6" /></svg></button>}
                  </div>
                  <MonthGrid view={mv} start={start} end={end} hover={hover} maxDate={maxDate}
                    onPick={pick} onHover={setHover} />
                </div>
              ))}
            </div>
            {topLayout ? (
            // Slim footer: the picked range on one line, then Cancel / Update.
            <div className="trp-foot trp-foot--slim">
              <span className={`trp-range ${start ? '' : 'is-empty'}`}>
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="4.5" width="18" height="16" rx="2.5" /><path d="M3 9h18M8 2.5v4M16 2.5v4" /></svg>
                <span>{start ? rangeText(start, end) : (activePreset === 'max' ? 'All time' : 'Pick dates on the calendar')}</span>
              </span>
              <div className="trp-actions">
                {(!inline || dual) && (
                  <button type="button" className="trp-btn trp-btn--ghost" onClick={() => {
                    if (!inline) { setOpen(false); return }
                    // Inline dual: Cancel drops the pending picks back to the applied range.
                    if (from && to) { setStart(parseYmd(from)); setEnd(parseYmd(to)); setView(midnight(parseYmd(to))) }
                    else { setStart(null); setEnd(null) }
                    setHover(null)
                    onDone && onDone()
                  }}>Cancel</button>
                )}
                <button type="button" className="trp-btn trp-btn--go" disabled={!start} onClick={commit}>Update</button>
              </div>
            </div>
            ) : (
            <div className="trp-foot">
              <div className="trp-sel-label">Selected date range</div>
              <div className="trp-sel-row">
                <div className="trp-sel-field">
                  <span className="trp-sel-flab">From</span>
                  <span className="trp-pill">
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="4.5" width="18" height="16" rx="2.5" /><path d="M3 9h18M8 2.5v4M16 2.5v4" /></svg>
                    {start ? fmtNice(start) : (activePreset === 'max' ? 'All time' : 'Pick a date')}
                  </span>
                </div>
                <div className="trp-sel-field">
                  <span className="trp-sel-flab">To</span>
                  <span className="trp-pill">
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="4.5" width="18" height="16" rx="2.5" /><path d="M3 9h18M8 2.5v4M16 2.5v4" /></svg>
                    {end ? fmtNice(end) : (start ? fmtNice(start) : (activePreset === 'max' ? 'All time' : 'Pick a date'))}
                  </span>
                </div>
                <div className="trp-actions">
                  {!inline && <button type="button" className="trp-btn trp-btn--ghost" onClick={() => setOpen(false)}>Cancel</button>}
                  {/* Inline dual: Cancel drops the pending picks back to the applied range. */}
                  {inline && dual && (
                    <button type="button" className="trp-btn trp-btn--ghost" onClick={() => {
                      if (from && to) { setStart(parseYmd(from)); setEnd(parseYmd(to)); setView(midnight(parseYmd(to))) }
                      else { setStart(null); setEnd(null) }
                      setHover(null)
                      onDone && onDone()
                    }}>Cancel</button>
                  )}
                  <button type="button" className="trp-btn trp-btn--go" disabled={!start} onClick={commit}>Update</button>
                </div>
              </div>
              <div className="trp-tz">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="9" /><path d="M12 7.5v4.7l3 1.8" /></svg>
                Dates are shown in Kolkata Time
              </div>
            </div>
            )}
          </div>
    </>
  )

  if (inline) {
    return (
      <div className="trp trp-inline">
        <div className={`trp-pop trp-pop--inline${dual ? ' trp-pop--dual' : ''}${topLayout ? ' trp-pop--top' : ''}`} ref={popRef}>{panel}</div>
      </div>
    )
  }

  const calIco = <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="4.5" width="18" height="16" rx="2.5" /><path d="M3 9h18M8 2.5v4M16 2.5v4" /></svg>
  const onQuick = QUICK.some((q) => q.id === activePreset)
  const trigger = (
    <div className={`trp${quick ? ' trp--quick' : ''}`}>
      {quick ? (
        <div className="trp-seg" role="group" aria-label={label || 'Date range'}>
          {QUICK.map((q) => (
            <button key={q.id} type="button" title={q.title}
              className={`trp-seg-btn ${activePreset === q.id && !open ? 'is-on' : ''}`}
              onClick={() => applyPreset(q.id)}>{q.label}</button>
          ))}
          <button type="button" ref={btnRef} title={onQuick ? 'Pick your own dates' : triggerLabel(from, to)}
            className={`trp-seg-btn trp-seg-btn--custom ${(!onQuick || open) ? 'is-on' : ''} ${open ? 'is-open' : ''}`}
            aria-expanded={open} onClick={() => (open ? setOpen(false) : openPop())}>
            {calIco}
            <span>{onQuick ? 'Custom' : customLabel(from, to, activePreset)}</span>
          </button>
        </div>
      ) : (
      <button type="button" ref={btnRef} className={`trp-trigger ${open ? 'is-open' : ''}`} onClick={() => (open ? setOpen(false) : openPop())}>
        {calIco}
        <span>{triggerLabel(from, to)}</span>
        <svg className="trp-caret" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><path d="M6 9l6 6 6-6" /></svg>
      </button>
      )}
      {open && pos && createPortal(
        <>
        <div className="trp-back" onClick={() => setOpen(false)} />
        <div className={`trp-pop${topLayout ? ' trp-pop--top' : ''}`} ref={popRef} style={{ left: pos.left, top: pos.top }}>
          {panel}
        </div>
        </>, document.body)}
    </div>
  )
  // `label` just names which date this trigger filters by — two of these can
  // sit side by side (Registered date, Assigned date) with no other way to
  // tell them apart, since the trigger itself only ever shows the picked range.
  if (!label) return trigger
  return (
    <div className="trp-wrap">
      <span className="trp-label">{label}</span>
      {trigger}
    </div>
  )
}
