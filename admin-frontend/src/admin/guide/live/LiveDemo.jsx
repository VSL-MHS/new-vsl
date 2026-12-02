import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Play, Pause, RotateCcw } from 'lucide-react'
import './LiveDemo.css'

/* ==========================================================================
   LIVE DEMO — the real page, played like a screen recording.

   The page is the app's own component (same look, same code), rendered at a
   fixed desktop size and scaled to fit, fed made-up sample data by its demo
   (nothing reaches the real backend). A script then drives it: a cursor glides
   to an element, clicks it, types into it, while a caption explains each step
   like a video's subtitles. A cover over the frame stops the viewer clicking
   into it, so a demo can never change anything real.

   Script actions (run in order):
     { chapter: n }                       — ignored (the chapter chips under the video were removed, 2026-11-14)
     { say: 'caption' }                   — show a caption
     { click: 'selector', portal? }       — move there, click (portal: element lives under <body>)
     { type: 'selector', text }           — move there, focus, type text char by char
     { hover: 'selector', portal? }       — move there only
     { waitFor: 'selector', portal?, timeout? } — wait until it exists
     { key: 'Enter', on: 'selector', portal? } — press a key on that element
     { scroll: 'selector', to?: 'bottom' | 'top' | px } — scroll that panel (default: bottom)
   Selectors also look inside open shadow roots (Ad Farmer renders in one).
     { wait: ms }
   ========================================================================== */

const STAGE_W = 1440 // a normal laptop screen, so wide tables and tall forms fit
const STAGE_H = 900
const MOVE_MS = 650
const TYPE_MS = 45

// querySelector that also searches open shadow roots, depth-first.
function deepQuery(root, sel) {
  if (!root) return null
  const hit = root.querySelector(sel)
  if (hit) return hit
  for (const el of root.querySelectorAll('*')) {
    if (el.shadowRoot) { const inner = deepQuery(el.shadowRoot, sel); if (inner) return inner }
  }
  return null
}

// React only notices a programmatic value change through the native setter
// (taken from the element's own window — it may live inside the demo frame).
function setNativeValue(el, value) {
  const view = el.ownerDocument.defaultView || window
  const proto = el.tagName === 'TEXTAREA' ? view.HTMLTextAreaElement.prototype : view.HTMLInputElement.prototype
  Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value)
  el.dispatchEvent(new view.Event('input', { bubbles: true }))
}

// Where a framed demo loads: the app on sample data (guide-demo.html + sandbox.js).
export const guideDemoUrl = (role, screen = '') =>
  (window.__GUIDE_DEMO_FRAME_URL__ ? window.__GUIDE_DEMO_FRAME_URL__(role, screen)
    : `/guide-demo.html?role=${encodeURIComponent(role)}&screen=${encodeURIComponent(screen)}`)

// `render` = mount a page in-place (it must use sample data itself), or
// `frame` = { role, screen } to play the whole app in the sandboxed demo frame.
export default function LiveDemo({ render, frame = null, script, title = '' }) {
  const wrapRef = useRef(null)
  const stageRef = useRef(null)
  const frameRef = useRef(null)
  const frameKey = frame ? `${frame.role}:${frame.screen || ''}` : '' // stable dep (frame is a fresh object each render)
  const [scale, setScale] = useState(0.5)
  const [runId, setRunId] = useState(0)          // remounts the page on replay
  const [playing, setPlaying] = useState(true)
  const [caption, setCaption] = useState('')
  const [cursor, setCursor] = useState({ x: STAGE_W * 0.7, y: STAGE_H * 0.8, down: false, show: false })
  const [ring, setRing] = useState(null)         // highlight box around the target
  const [finished, setFinished] = useState(false)
  const playingRef = useRef(playing)
  playingRef.current = playing

  // Fit the fixed-size stage to the available width.
  useLayoutEffect(() => {
    const el = wrapRef.current
    if (!el) return undefined
    const fit = () => setScale(Math.min(1, el.clientWidth / STAGE_W))
    fit()
    const ro = new ResizeObserver(fit); ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const run = useCallback(async (token) => {
    const sleep = (ms) => new Promise((resolve, reject) => {
      const t0 = Date.now()
      const tick = () => {
        if (token.cancelled) return reject(new Error('cancelled'))
        if (!playingRef.current) return setTimeout(tick, 120) // paused: hold here
        if (Date.now() - t0 >= ms) return resolve()
        return setTimeout(tick, Math.min(60, ms))
      }
      tick()
    })
    const root = () => stageRef.current
    const frameDoc = () => { try { return frameRef.current?.contentDocument || null } catch { return null } }
    const find = (sel, portal) => {
      if (frame) return deepQuery(frameDoc(), sel)
      return deepQuery(portal ? document.body : root(), sel)
    }
    const waitFor = async (sel, portal, timeout = 6000) => {
      const t0 = Date.now()
      for (;;) {
        const el = find(sel, portal)
        if (el) return el
        if (Date.now() - t0 > timeout) throw new Error(`demo: ${sel} not found`)
        await sleep(100)
      }
    }
    // Element position in stage (unscaled) coordinates.
    const posOf = (el) => {
      if (frame) { // frame viewport px = stage px (the frame fills the unscaled stage)
        const r = el.getBoundingClientRect()
        return { x: r.left + r.width / 2, y: r.top + r.height / 2,
          box: { left: r.left - 6, top: r.top - 6, width: r.width + 12, height: r.height + 12 } }
      }
      const s = root().getBoundingClientRect()
      const r = el.getBoundingClientRect()
      const k = s.width / STAGE_W
      return { x: (r.left - s.left + r.width / 2) / k, y: (r.top - s.top + r.height / 2) / k,
        box: { left: (r.left - s.left) / k - 6, top: (r.top - s.top) / k - 6, width: r.width / k + 12, height: r.height / k + 12 } }
    }
    const moveTo = async (el) => {
      const p = posOf(el)
      setRing(p.box)
      setCursor((c) => ({ ...c, x: p.x, y: p.y, show: true }))
      await sleep(MOVE_MS)
    }

    setFinished(false); setCaption(''); setRing(null)
    await sleep(frame ? 1500 : 700) // let the page mount and settle
    for (const a of script) {
      try {
        if (a.say != null) setCaption(a.say)
        if (a.wait) await sleep(a.wait)
        if (a.waitFor) await waitFor(a.waitFor, a.portal, a.timeout)
        if (a.hover) await moveTo(await waitFor(a.hover, a.portal))
        if (a.click) {
          const el = await waitFor(a.click, a.portal)
          await moveTo(el)
          setCursor((c) => ({ ...c, down: true }))
          await sleep(160)
          el.click()
          setCursor((c) => ({ ...c, down: false }))
          await sleep(350)
        }
        if (a.type) {
          const el = await waitFor(a.type, a.portal)
          await moveTo(el)
          el.focus({ preventScroll: true }) // never scroll the guide page
          let text = ''
          for (const ch of String(a.text || '')) { text += ch; setNativeValue(el, text); await sleep(TYPE_MS) }
          await sleep(250)
        }
        if (a.scroll) {
          const el = await waitFor(a.scroll, a.portal)
          const top = a.to === 'top' ? 0 : typeof a.to === 'number' ? a.to : el.scrollHeight
          el.scrollTo({ top, behavior: 'smooth' })
          await sleep(700)
        }
        if (a.key) {
          const el = await waitFor(a.on, a.portal)
          const view = el.ownerDocument.defaultView || window
          el.dispatchEvent(new view.KeyboardEvent('keydown', { key: a.key, bubbles: true }))
          await sleep(300)
        }
      } catch (e) {
        // A target that never appeared (e.g. the viewer scrolled and a menu
        // closed) skips this step instead of freezing the whole demo.
        if (token.cancelled) throw e
        console.warn('[live demo] step skipped:', a, e?.message) // eslint-disable-line no-console
      }
    }
    setRing(null)
    setFinished(true)
  }, [script, frameKey]) // eslint-disable-line react-hooks/exhaustive-deps

  // One run per mount of the page; replay = remount + rerun.
  useEffect(() => {
    const token = { cancelled: false }
    run(token).catch(() => {})
    return () => { token.cancelled = true }
  }, [run, runId])

  const replay = () => { setPlaying(true); setRunId((n) => n + 1) }

  return (
    <div className="ld">
      <div className="ld-frame" ref={wrapRef} style={{ height: STAGE_H * scale }}>
        <div className="ld-stage" ref={stageRef} style={{ width: STAGE_W, height: STAGE_H, transform: `scale(${scale})` }}>
          <div className="ld-page" key={runId}>
            {frame
              ? <iframe ref={frameRef} className="ld-iframe" title={`${title} demo`} src={guideDemoUrl(frame.role, frame.screen)} tabIndex={-1} />
              : render()}
          </div>
          {/* Cover: the viewer watches; only the script interacts. */}
          <div className="ld-cover" aria-hidden="true" />
          {ring && <div className="ld-ring" style={ring} aria-hidden="true" />}
          {cursor.show && (
            <svg className={`ld-cursor ${cursor.down ? 'is-down' : ''}`} style={{ left: cursor.x, top: cursor.y }}
              viewBox="0 0 24 24" width="30" height="30" aria-hidden="true">
              <path d="M4 2l16 9.5-7 1.6 4.2 7.6-3 1.6-4.2-7.7L4 19z" fill="#1e1048" stroke="#fff" strokeWidth="1.6" strokeLinejoin="round" />
            </svg>
          )}
          {cursor.down && <span className="ld-ripple" style={{ left: cursor.x, top: cursor.y }} aria-hidden="true" />}
        </div>
        {caption && <div className="ld-caption" role="status">{caption}</div>}
        {finished && <div className="ld-end"><button type="button" className="ld-endbtn" onClick={replay}><RotateCcw size={16} /> Watch again</button></div>}
      </div>
      <div className="ld-bar">
        <button type="button" className="ld-btn" onClick={() => setPlaying((p) => !p)} disabled={finished}>
          {playing ? <Pause size={14} /> : <Play size={14} />} {playing ? 'Pause' : 'Play'}
        </button>
        <button type="button" className="ld-btn" onClick={replay}><RotateCcw size={14} /> Replay</button>
      </div>
    </div>
  )
}
