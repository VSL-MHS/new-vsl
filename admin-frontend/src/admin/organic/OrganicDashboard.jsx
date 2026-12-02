// Sales → Organic (the user's call, 2026-11-18): the ORGANIC dashboard — Lead
// Generation + Conversion from the ORGANIC Google Sheet — brought in from
// organic-dashboard.zip. The dashboard is its own page (organic.html: its own
// CSS + charts), so it runs in a frame: no style or script clash with the app.
//
// Data: GET /organic (admin server, lib/organic.js reads the sheet). The page
// HTML gets the data written into it and is opened as a blob: URL — same origin
// as the app, so this component can switch its theme and read its filters.
// Every 2 minutes (and when the tab comes back) it asks again with the version it
// shows; only a real sheet change swaps in a new page, with the filters, view and
// scroll put back as they were.
//
// Theme: dark mode = the dashboard's own black look; light mode = the app's own
// light theme ("light app" classes, see the admin-app block in organic.html).
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { adminApi } from '../adminApi.js'
import Loader from '../Loader.jsx'
import TimeRangePicker from '../TimeRangePicker.jsx'
import './organic.css'

const POLL_MS = 2 * 60 * 1000
const isDark = () => document.documentElement.getAttribute('data-theme') === 'dark'
// JSON that is safe inside <script>…</script>
const js = (v) => JSON.stringify(v ?? null).replace(/</g, '\\u003c')
let tpl = null
const loadTpl = () => (tpl ||= import('./organic.html?raw').then((m) => m.default))
const savedView = () => { try { return localStorage.getItem('org-view') === 'conversion' ? 'conversion' : 'lead' } catch { return 'lead' } }
const hhmm = (ms) => (ms ? new Date(ms).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' }) : '')

export default function OrganicDashboard() {
  const [url, setUrl] = useState('')
  const [status, setStatus] = useState(null) // { ok, updatedAt } of the last answer
  const [err, setErr] = useState('')
  const [h, setH] = useState(600)
  const frameRef = useRef(null)
  const wrapRef = useRef(null)
  const verRef = useRef('')
  // ONE date filter for every page in here (the user's call, 2026-12-01): the app's own picker above the
  // frame replaces the dashboard's month pickers. The frame gets it at boot (__ORG_RANGE), on load and on
  // every change (__orgRange). '' / '' = Max (all time).
  const [range, setRange] = useState({ f: '', t: '' })
  // Lead Generation / Conversion: drawn here, in ONE row with the date filter (2026-12-01); the frame's own
  // tab row is hidden (html.ext-tabs) and follows __orgView + its 'orgview' event.
  const [view, setView] = useState(savedView)
  const pickView = useCallback((v) => {
    setView(v)
    try { localStorage.setItem('org-view', v) } catch { /* private mode */ }
    const w = frameRef.current?.contentWindow
    if (w && w.__orgView !== v) { w.__orgView = v; w.dispatchEvent(new Event('orgview')) }
  }, [])
  const rangeRef = useRef(range)
  const pickRange = useCallback((f, t) => {
    const r = { f: f || '', t: t || '' }
    rangeRef.current = r
    setRange(r)
    frameRef.current?.contentWindow?.__orgRange?.(r.f, r.t)
  }, [])

  const applyTheme = useCallback(() => {
    const cl = frameRef.current?.contentDocument?.documentElement?.classList
    if (!cl) return
    const light = !isDark()
    cl.toggle('light', light); cl.toggle('app', light)
  }, [])
  // The open tab (Lead Generation / Conversion) is remembered here, in the app's
  // storage — the frame itself never writes any.
  const onFrameLoad = useCallback(() => {
    applyTheme()
    const w = frameRef.current?.contentWindow
    w?.__orgRange?.(rangeRef.current.f, rangeRef.current.t)
    w?.addEventListener('orgview', () => { try { localStorage.setItem('org-view', w.__orgView === 'conversion' ? 'conversion' : 'lead') } catch { /* private mode */ } })
  }, [applyTheme])

  useEffect(() => {
    let alive = true
    // the shown page's blob: URL — replaced (and the old one freed) on every swap
    let shown = ''
    const show = (d, carry, html) => {
      const org = { ...(carry || {}), view: carry?.view || savedView() }
      setView(org.view)
      const light = !isDark()
      const boot = `<script>window.LEADS=${js(d.LEADS)};window.PAID=${js(d.PAID)};window.SALARY=${js(d.SALARY)};`
        + `window.__ORG=${js(org)};window.__orgView=${js(org.view)};window.__ORG_RANGE=${js(rangeRef.current)};`
        + `document.documentElement.classList.add('ext-tabs');document.documentElement.classList.toggle('light',${light});document.documentElement.classList.toggle('app',${light});</script>`
      const next = URL.createObjectURL(new Blob([html.replace('<!--ORGANIC:BOOT-->', () => boot)], { type: 'text/html' }))
      if (shown) URL.revokeObjectURL(shown)
      shown = next
      setUrl(next)
    }
    const load = async () => {
      if (document.hidden && verRef.current) return
      try {
        const d = await adminApi.organic(verRef.current)
        if (!alive) return
        setStatus({ ok: d.ok !== false, updatedAt: d.updatedAt }); setErr('')
        if (d.same) return
        // a sheet change while the page is open: keep what the person was looking at
        const carry = verRef.current ? frameRef.current?.contentWindow?.__orgSave?.() : null
        const html = await loadTpl()
        if (!alive) return
        verRef.current = d.ver
        show(d, carry, html)
      } catch (e) {
        if (!alive || verRef.current) return // keep showing the last good data
        setErr(e?.status === 403 ? 'You don’t have access to Organic.' : (e?.message || 'Could not load Organic.'))
      }
    }
    load()
    const t = setInterval(load, POLL_MS)
    const onVis = () => { if (!document.hidden) load() }
    document.addEventListener('visibilitychange', onVis)
    return () => {
      alive = false; clearInterval(t); document.removeEventListener('visibilitychange', onVis)
      // The page and the version it showed go together, so a remount (or a hot
      // reload in dev) starts clean instead of waiting on a version it no longer shows.
      if (shown) URL.revokeObjectURL(shown)
      verRef.current = ''
      setUrl('')
    }
  }, [])

  // The app's light / dark switch → the open dashboard, without reloading it.
  useEffect(() => {
    const mo = new MutationObserver(applyTheme)
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
    return () => mo.disconnect()
  }, [applyTheme])

  // The frame fills the screen below the app's top bar (the dashboard scrolls
  // inside it, so its sticky header and pop-ups behave as they did standalone).
  // On phones it stops above the bottom tab bar.
  useLayoutEffect(() => {
    const fit = () => {
      const el = wrapRef.current
      if (!el) return
      const bar = document.querySelector('.mh-bnav')
      const barH = bar && getComputedStyle(bar).display !== 'none' ? bar.getBoundingClientRect().height : 0
      setH(Math.max(420, Math.round(window.innerHeight - el.getBoundingClientRect().top - barH - 12)))
    }
    fit()
    window.addEventListener('resize', fit)
    return () => window.removeEventListener('resize', fit)
  }, [url])

  if (err) return <div className="org-msg" role="alert">{err}</div>
  if (!url) return <Loader label="Loading Organic…" />
  return (
    <div className="org-page">
      {status && !status.ok && (
        <div className="org-msg">Couldn’t reach the Organic sheet just now — showing the data from {hhmm(status.updatedAt)}.</div>
      )}
      <div className="org-bar">
        <div className="mkt-tabs mkt-tabs--settings org-tabs" role="tablist" aria-label="Organic dashboards">
          {[['lead', 'Lead Generation'], ['conversion', 'Conversion']].map(([v, l]) => (
            <button key={v} type="button" role="tab" aria-selected={view === v}
              className={`mkt-tab ${view === v ? 'is-active' : ''}`} onClick={() => pickView(v)}>{l}</button>
          ))}
        </div>
        <TimeRangePicker quick from={range.f} to={range.t} defaultPreset="thismonth" storageKey="org-range" onChange={pickRange} />
      </div>
      <div ref={wrapRef} className="org-frame-wrap" style={{ height: h }}>
        <iframe ref={frameRef} src={url} title="Organic dashboard" className="org-frame" onLoad={onFrameLoad} />
      </div>
    </div>
  )
}
