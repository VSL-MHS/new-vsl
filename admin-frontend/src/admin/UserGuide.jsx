import React, { Suspense, lazy, useEffect, useMemo, useRef, useState } from 'react'
import { Play, Pause, RotateCcw, Check, Info, AlertTriangle } from 'lucide-react'
import './UserGuide.css'
import { LIVE_KEYS } from './guide/live/ids.js'

/* ==========================================================================
   HOW TO USE THIS APP — one short page per kind of account.

   Only "Watch & learn": a tab for every screen with a small demo that plays by itself (and a one-line
   "what it is for" above it). Each topic appears once. The words live in plain data files
   (src/admin/guide/*.json) so they can be edited without touching this code. Everything shown in a demo is
   made-up sample data. The demos stand still, everything filled in, for anyone who prefers reduced motion.
   ========================================================================== */

// Screens whose demo plays the REAL page (sample data, scripted cursor and
// captions) instead of the step cards — see guide/live/. Loaded on demand.
const LiveScreenDemo = lazy(() => import('./guide/live/LiveScreenDemo.jsx'))

const TYPE_MS = 38 // per character typed
const HOLD_MS = 1100 // how long a finished step stays before the next begins
const END_MS = 2200 // how long the finished state stays before the demo starts over

function useReducedMotion() {
  const [reduced, setReduced] = useState(() => { try { return window.matchMedia('(prefers-reduced-motion: reduce)').matches } catch { return false } })
  useEffect(() => {
    let mq
    try { mq = window.matchMedia('(prefers-reduced-motion: reduce)') } catch { return undefined }
    const on = () => setReduced(mq.matches)
    mq.addEventListener?.('change', on)
    return () => mq.removeEventListener?.('change', on)
  }, [])
  return reduced
}

// The auto-playing demo: the step being shown, how much of its value is typed, and whether the whole run is finished.
function useDemo(steps, playing, reduced) {
  const [step, setStep] = useState(0)
  const [typed, setTyped] = useState(0)
  const [done, setDone] = useState(false)
  const timer = useRef(null)
  useEffect(() => { setStep(0); setTyped(0); setDone(false) }, [steps])
  useEffect(() => {
    clearTimeout(timer.current)
    if (reduced || !playing || !steps.length) return undefined
    const cur = steps[step]
    const value = String(cur?.demo?.value ?? '')
    const later = (fn, ms) => { timer.current = setTimeout(fn, ms) }
    if (done) { later(() => { setDone(false); setStep(0); setTyped(0) }, END_MS); return () => clearTimeout(timer.current) }
    if (cur?.demo?.kind === 'input' && typed < value.length) { later(() => setTyped((n) => n + 1), TYPE_MS); return () => clearTimeout(timer.current) }
    later(() => { if (step + 1 >= steps.length) setDone(true); else { setStep((s) => s + 1); setTyped(0) } }, HOLD_MS)
    return () => clearTimeout(timer.current)
  }, [steps, step, typed, done, playing, reduced])
  const jump = (i) => { clearTimeout(timer.current); setDone(false); setStep(i); setTyped(0) }
  const restart = () => { clearTimeout(timer.current); setDone(false); setStep(0); setTyped(0) }
  return { step, typed, done, jump, restart }
}

// One row of the mock window, in whichever state the demo has reached for it.
function DemoRow({ s, n, state, typed, active }) {
  const d = s.demo || {}
  const value = String(d.value ?? '')
  const shown = state === 'done' ? value : state === 'now' ? (d.kind === 'input' ? value.slice(0, typed) : value) : ''
  const cls = `ug-row ug-row--${d.kind || 'input'} ${active ? 'is-now' : ''} ${state === 'done' ? 'is-done' : ''}`
  const mark = <span className="ug-mark" aria-hidden="true">{n}</span>
  if (d.kind === 'button') {
    return (
      <div className={cls}>{mark}
        <span className={`ug-btn ${state !== 'todo' ? 'is-pressed' : ''}`}>{d.label}</span>
        {state !== 'todo' && value && <span className="ug-btn-note">{value}</span>}
      </div>
    )
  }
  if (d.kind === 'toggle') {
    const on = state !== 'todo'
    return (
      <div className={cls}>{mark}
        <span className="ug-lab">{d.label}</span>
        <span className="ug-toggle-line"><i className={`ug-switch ${on ? 'is-on' : ''}`}><b /></i><em>{on ? value || 'On' : 'Off'}</em></span>
      </div>
    )
  }
  if (d.kind === 'stat') {
    return (
      <div className={cls}>{mark}
        <span className="ug-lab">{d.label}</span>
        <span className={`ug-stat ${state !== 'todo' ? 'is-in' : ''}`}>{state !== 'todo' ? value : '—'}</span>
      </div>
    )
  }
  return (
    <div className={cls}>{mark}
      <span className="ug-lab">{d.label}</span>
      <span className="ug-field">
        <span className="ug-val">{shown}</span>
        {active && d.kind === 'input' && <span className="ug-caret" aria-hidden="true" />}
        {d.kind === 'select' && <svg className="ug-chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6" /></svg>}
      </span>
    </div>
  )
}

// A screen with a live demo: the real page playing like a video, beside the steps as notes.
function LiveScreen({ screen, role }) {
  const steps = screen.steps || []
  return (
    <div className="ug-card ug-card--live">
      <div className="ug-demo">
        <Suspense fallback={<div className="ug-live-loading">Loading the demo…</div>}>
          <LiveScreenDemo role={role} id={screen.id} title={screen.label} />
        </Suspense>
      </div>
      <div className="ug-steps">
        <div className="ug-eyebrow">STEPS</div>
        <p className="ug-open"><b>How to open it:</b> {screen.open}</p>
        <ol className="ug-list">
          {steps.map((s, i) => (
            <li key={i} className="ug-step">
              <div className="ug-step-static"><span className="ug-num">{i + 1}</span><span><b>{s.title}.</b> {s.text}</span></div>
            </li>
          ))}
        </ol>
        {screen.caution && <div className="ug-note ug-note--warn"><AlertTriangle size={16} /><span><b>Careful:</b> {screen.caution}</span></div>}
        {screen.who && <div className="ug-note ug-note--info"><Info size={16} /><span><b>Who sees this:</b> {screen.who}</span></div>}
      </div>
    </div>
  )
}

function ScreenDemo({ screen, role }) {
  if (LIVE_KEYS.has(`${role}:${screen.id}`)) return <LiveScreen screen={screen} role={role} />
  return <AnimatedScreenDemo screen={screen} />
}

function AnimatedScreenDemo({ screen }) {
  const reduced = useReducedMotion()
  const [playing, setPlaying] = useState(true)
  const steps = screen.steps || []
  const { step, typed, done, jump, restart } = useDemo(steps, playing, reduced)
  const stateOf = (i) => (reduced || done || i < step ? 'done' : i === step ? 'now' : 'todo')
  return (
    <div className="ug-card">
      <div className="ug-demo">
        <div className="ug-win" aria-hidden="true">
          <div className="ug-win-bar">
            <span className="ug-dots"><i /><i /><i /></span>
            <span className="ug-win-title">{screen.label}</span>
            <span className="ug-auto">{reduced ? 'EXAMPLE' : playing ? 'AUTO DEMO' : 'PAUSED'}</span>
          </div>
          <div className="ug-win-body">
            {steps.map((s, i) => <DemoRow key={i} s={s} n={i + 1} state={stateOf(i)} typed={typed} active={!reduced && !done && i === step} />)}
            <div className={`ug-saved ${reduced || done ? 'is-in' : ''}`}><Check size={14} strokeWidth={3} /> Done — this is what you should see</div>
          </div>
        </div>
        {!reduced && (
          <div className="ug-ctl">
            <button type="button" className="ug-ctl-btn" onClick={() => setPlaying((p) => !p)}>{playing ? <Pause size={13} /> : <Play size={13} />} {playing ? 'Pause' : 'Play'}</button>
            <button type="button" className="ug-ctl-btn" onClick={restart}><RotateCcw size={13} /> Replay</button>
          </div>
        )}
      </div>
      <div className="ug-steps">
        <div className="ug-eyebrow">STEPS</div>
        {screen.purpose && <p className="ug-purpose">{firstSentence(screen.purpose)}</p>}
        <p className="ug-open"><b>How to open it:</b> {screen.open}</p>
        <ol className="ug-list">
          {steps.map((s, i) => {
            const st = stateOf(i)
            return (
              <li key={i} className={`ug-step ${st === 'now' ? 'is-now' : ''} ${st === 'done' ? 'is-done' : ''}`}>
                <button type="button" onClick={() => { setPlaying(true); jump(i) }} aria-label={`Show step ${i + 1}: ${s.title}`}>
                  <span className="ug-num">{st === 'done' && !reduced ? <Check size={13} strokeWidth={3} /> : i + 1}</span>
                  <span><b>{s.title}.</b> {s.text}</span>
                </button>
              </li>
            )
          })}
        </ol>
        {screen.caution && <div className="ug-note ug-note--warn"><AlertTriangle size={16} /><span><b>Careful:</b> {screen.caution}</span></div>}
        {screen.who && <div className="ug-note ug-note--info"><Info size={16} /><span><b>Who sees this:</b> {screen.who}</span></div>}
      </div>
    </div>
  )
}

const firstSentence = (t) => String(t || '').split(/(?<=[.!?])\s/)[0]

export default function UserGuide({ guide }) {
  const screens = useMemo(() => (guide?.screens || []).filter((s) => (s.steps || []).length), [guide])
  const [id, setId] = useState(() => screens[0]?.id)
  const mainRef = useRef(null)
  const listRef = useRef(null)
  useEffect(() => { if (!screens.some((s) => s.id === id)) setId(screens[0]?.id) }, [screens, id])
  // Phones: the list is a sideways row — keep the chosen screen in sight in it.
  useEffect(() => {
    const list = listRef.current
    const on = list?.querySelector('.is-on')
    if (!list || !on || list.scrollWidth <= list.clientWidth) return
    list.scrollTo({ left: list.scrollLeft + on.getBoundingClientRect().left - list.getBoundingClientRect().left - 12, behavior: 'smooth' })
  }, [id])
  const screen = screens.find((s) => s.id === id) || screens[0]
  if (!guide || !screen) return <div className="ug"><p className="ug-purpose">The guide for this account isn't available yet.</p></div>
  // Picking a screen while scrolled down to its steps: bring the new video into view.
  const pick = (sid) => {
    setId(sid)
    const el = mainRef.current
    if (el && el.getBoundingClientRect().top < 0) el.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }

  // Only the animated demos (the user's call, 2026-11-14): the welcome, big idea,
  // safety rules, first-day checklist, "stuck?" list and quiz were removed. The
  // page heading and every screen's name sit in a tall card on the RIGHT, so the
  // main area holds just the video and its steps.
  return (
    <div className="ug ug--side">
      <div className="ug-main" ref={mainRef}>
        <ScreenDemo key={screen.id} screen={screen} role={guide.role} />
      </div>
      <aside className="ug-side" aria-label="Screens">
        <div className="ug-side-in">
          <div className="ug-eyebrow">WATCH &amp; LEARN</div>
          <h2 className="ug-side-h">Every screen, with an animated demo</h2>
          <p className="ug-side-sub">Tap a screen to watch it. The data shown is made up.</p>
          <div className="ug-side-list" role="tablist" aria-orientation="vertical" ref={listRef}>
            {screens.map((s, i) => (
              <button key={s.id} type="button" role="tab" aria-selected={s.id === screen.id}
                className={`ug-side-item ${s.id === screen.id ? 'is-on' : ''}`} onClick={() => pick(s.id)}>
                <span className="ug-side-n">{i + 1}</span><span>{s.label}</span>
              </button>
            ))}
          </div>
        </div>
      </aside>
    </div>
  )
}
