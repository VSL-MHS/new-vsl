import { useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import TimeRangePicker from './TimeRangePicker.jsx'
import useScrollLock from './useScrollLock.js'
import { usePhoneFilterExtra, useRegisterFilterHost } from './phoneFilterExtra.js'

/* ==========================================================================
   The phone filter, as the same two-step drawer the Leads and Fixed Appointments pages use:
   a list of topics (each showing what it is set to), tapping one opens its options over the list with a
   "Back to filters" button, and Apply / Clear all sit at the foot. Nothing reaches the page until Apply.

   topics: [{ id, label, kind: 'radio' | 'multi' | 'range', value, defaultValue, ... }]
     radio  - options [{value,label}], value is one option's value
     multi  - options [{value,label}], value is an array; none or every option ticked reads as `allLabel`
     range  - value { from, to }; the calendar is shown right in the card
   onApply(draft) receives { [topic.id]: value } for every topic.
   ========================================================================== */

const initial = (topics) => Object.fromEntries(topics.map((t) => [t.id, t.value]))
const defaults = (topics) => Object.fromEntries(topics.map((t) => [t.id, t.defaultValue !== undefined ? t.defaultValue : t.value]))

function summaryOf(t, v) {
  if (t.kind === 'radio') return (t.options.find((o) => o.value === v) || {}).label || t.allLabel || ''
  if (t.kind === 'range') return v && (v.from || v.to) ? `${v.from || '…'} → ${v.to || '…'}` : t.allLabel || 'All dates'
  const n = (v || []).length
  if (n === 0 || n === t.options.length) return t.allLabel || 'All'
  if (n === 1) return (t.options.find((o) => o.value === v[0]) || {}).label || '1 selected'
  return `${n} selected`
}

export default function PhoneFilterDrawer({ open, topics, onApply, onClose, extra = null }) {
  const [draft, setDraft] = useState(null)
  const [topic, setTopic] = useState(null)
  const [q, setQ] = useState('')
  useScrollLock(open)
  // The page frame's own controls (Ad Farmer's numbers / Show band / pages) join this drawer on
  // a phone — phoneFilterExtra.js (2026-12-03).
  useRegisterFilterHost()
  const frameExtra = usePhoneFilterExtra()

  useEffect(() => {
    if (open) { setDraft(initial(topics)); setTopic(null); setQ('') }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])
  useEffect(() => { setQ('') }, [topic])
  useEffect(() => {
    if (!open) return undefined
    const onKey = (e) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose])

  const active = useMemo(() => topics.find((t) => t.id === topic) || null, [topics, topic])
  if (!open || !draft) return null
  const set = (id, value) => setDraft((d) => ({ ...d, [id]: value }))

  const body = () => {
    if (!active) return null
    const v = draft[active.id]
    if (active.kind === 'radio') {
      return (
        <div className="afdrawer-opts">
          {active.options.map((o) => (
            <button type="button" key={o.value || 'all'} className={`afdrawer-opt ${v === o.value ? 'is-on' : ''}`}
              onClick={() => { set(active.id, o.value); setTopic(null) }}>
              <span className="afdrawer-opt-lab">{o.label}</span>
              <span className="afdrawer-opt-tick">{v === o.value ? '✓' : ''}</span>
            </button>
          ))}
        </div>
      )
    }
    if (active.kind === 'range') {
      return (
        <TimeRangePicker inline dual persist={false} from={v?.from || ''} to={v?.to || ''} defaultPreset="max"
          storageKey={`pfd-${active.id}`}
          onChange={(f, t) => set(active.id, { from: f || '', to: t || '' })} onDone={() => setTopic(null)} />
      )
    }
    // multi
    const sel = v || []
    const qq = q.trim().toLowerCase()
    const shown = active.options.filter((o) => !qq || String(o.label).toLowerCase().includes(qq))
    const allOn = active.options.length > 0 && active.options.every((o) => sel.includes(o.value))
    // autoBack: a tap on anything in the list ends the visit and the main filter list is shown again (like a
    // single-choice filter) - the tick itself still toggles, so a second one is one more visit.
    const done = () => { if (active.autoBack) setTopic(null) }
    const choose = (value) => { set(active.id, value); done() }
    const toggle = (val) => choose(sel.includes(val) ? sel.filter((x) => x !== val) : [...sel, val])
    return (
      <>
        {active.searchable !== false && (
          <div className="afdrawer-search">
            <input className="afdrawer-searchbox" placeholder={`Search ${String(active.label).toLowerCase()}…`} value={q}
              onChange={(e) => setQ(e.target.value)} />
            {q && <button type="button" className="afdrawer-search-x" onClick={() => setQ('')} aria-label="Clear search">✕</button>}
          </div>
        )}
        <div className="afdrawer-selrow">
          <button type="button" className={`afdrawer-opt afdrawer-opt--cb ${allOn ? 'is-on' : ''}`}
            onClick={() => choose(allOn ? [] : active.options.map((o) => o.value))}>
            <span className="afdrawer-opt-box">{allOn ? '✓' : ''}</span>
            <span className="afdrawer-opt-lab">Select all</span>
          </button>
          <button type="button" className="afdrawer-clear-sel" disabled={sel.length === 0} onClick={() => choose([])}>Clear</button>
        </div>
        <div className="afdrawer-opts">
          {active.options.length === 0 && <div className="afdrawer-noopt">{active.emptyText || 'Nothing to pick yet.'}</div>}
          {shown.map((o) => {
            const on = sel.includes(o.value)
            return (
              <button type="button" key={o.value} className={`afdrawer-opt afdrawer-opt--cb ${on ? 'is-on' : ''}`} onClick={() => toggle(o.value)}>
                <span className="afdrawer-opt-box">{on ? '✓' : ''}</span>
                <span className="afdrawer-opt-lab">{o.label}</span>
              </button>
            )
          })}
          {qq && active.options.length > 0 && shown.length === 0 && <div className="afdrawer-noopt">No match for “{q}”.</div>}
        </div>
      </>
    )
  }

  return createPortal((
    <div className="afdrawer-back fap-back" onMouseDown={onClose}>
      {active && (
        <div className="fap-optwrap" key={active.id} onMouseDown={(e) => e.stopPropagation()}>
          <section className="fap-optcard">
            <button type="button" className="fap-optback" onClick={() => setTopic(null)}>
              <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><polyline points="15 18 9 12 15 6" /></svg>
              Back to filters
            </button>
            <div className={`afdrawer-detail ${active.kind === 'range' ? 'afdrawer-detail--cal' : ''}`}>{body()}</div>
          </section>
        </div>
      )}
      <aside className="afdrawer fap-fdrawer" onMouseDown={(e) => e.stopPropagation()}>
        <div className="afdrawer-body">
          <div className="afdrawer-topics">
            {topics.map((t) => (
              <button key={t.id} type="button" className={`afdrawer-topic ${topic === t.id ? 'is-active' : ''}`} onClick={() => setTopic(topic === t.id ? null : t.id)}>
                <span className="afdrawer-topic-lab">{t.label}</span>
                <span className="afdrawer-topic-val">{summaryOf(t, draft[t.id])}</span>
              </button>
            ))}
            {extra}
            {frameExtra}
          </div>
        </div>
        <div className="afdrawer-foot">
          <button type="button" className="adm-btn adm-btn-primary" onClick={() => { onApply(draft); onClose() }}>Apply</button>
          <button type="button" className="adm-btn adm-btn-ghost" onClick={() => setDraft(defaults(topics))}>Clear all</button>
        </div>
      </aside>
    </div>
  ), document.body)
}
