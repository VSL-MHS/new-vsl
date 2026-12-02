// TEMPORARY dev-only harness for guide live demos (see guide-demo-test.html). Delete when done.
// ?role=setter&screen=dashboard plays one demo; ?sweep=role:id,role:id,... plays each in turn and
// records { key, finished, skipped, errors, secs } in window.__sweep.
import React, { useEffect, useState } from 'react'
import ReactDOM from 'react-dom/client'
import LiveScreenDemo from './admin/guide/live/LiveScreenDemo.jsx'

const q = new URLSearchParams(location.search)
const allKeys = (q.get('sweep') || '').split(',').filter(Boolean)
// Results survive the dev server's page reloads (sessionStorage), so a sweep resumes where it stopped.
const STORE = `gd-sweep:${allKeys.join(',')}`
window.__sweep = (() => { try { return JSON.parse(sessionStorage.getItem(STORE) || '[]').filter((r) => r.finished) } catch { return [] } })()
const sweep = allKeys.filter((k) => !window.__sweep.some((r) => r.key === k))
let current = null
const warn = console.warn.bind(console)
console.warn = (...a) => { if (current && String(a[0]).includes('[live demo] step skipped')) current.skipped.push(JSON.stringify(a[1]).slice(0, 120)); warn(...a) }
window.addEventListener('error', (e) => { if (current) current.errors.push(String(e.message).slice(0, 160)) })

function Sweep() {
  const [i, setI] = useState(0)
  useEffect(() => {
    if (i >= sweep.length) { window.__sweepDone = true; return undefined }
    current = { key: sweep[i], finished: false, skipped: [], errors: [], t0: Date.now() }
    const timer = setInterval(() => {
      const done = document.querySelector('.ld-end')
      const timedOut = Date.now() - current.t0 > 900000 // generous: a hidden browser pane slows timers a lot
      if (done || timedOut) {
        clearInterval(timer)
        window.__sweep.push({ key: current.key, finished: !!done, skipped: current.skipped, errors: current.errors, secs: Math.round((Date.now() - current.t0) / 1000) })
        try { sessionStorage.setItem(STORE, JSON.stringify(window.__sweep)) } catch { /* ignore */ }
        setI((n) => n + 1)
      }
    }, 500)
    return () => clearInterval(timer)
  }, [i])
  if (i >= sweep.length) return <h3>Sweep done</h3>
  const [role, id] = sweep[i].split(':')
  return <div><h3 style={{ margin: '0 0 12px' }}>{i + 1}/{sweep.length} · {role} · {id}</h3><LiveScreenDemo key={sweep[i]} role={role} id={id} title={id} /></div>
}

const role = q.get('role') || 'setter'; const id = q.get('screen') || 'dashboard'
ReactDOM.createRoot(document.getElementById('root')).render(sweep.length ? <Sweep />
  : <div><h3 style={{ margin: '0 0 12px' }}>{role} · {id}</h3><LiveScreenDemo role={role} id={id} title={id} /></div>)
