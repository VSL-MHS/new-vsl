import { useEffect, useRef, useState } from 'react'
import { getAdminStats, getBox, getToken, saveBox, setToken, splLogin } from '../lib/splApi.js'
import AvailabilityBox from './AvailabilityBox.jsx'
import '../consult-v2.css'

// ============================================================================
// /admin — SPL Webinar page settings (2026-11-21).
// Password is checked on the server (SPL_ADMIN_PASSWORD_HASH); this page only
// keeps the 12-hour login token in sessionStorage (gone when the tab closes).
// It controls the "appointments remaining + countdown" box. "Booked" is never
// typed here — the server always counts real paid SPL Webinar bookings.
// ============================================================================

// ISO ⇄ <input type="datetime-local"> (shown in the browser's own time zone).
function toLocalInput(iso) {
  if (!iso) return ''
  const d = new Date(iso)
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`
}
const fromLocalInput = (v) => (v ? new Date(v).toISOString() : '')
const fmt = (iso) => (iso ? new Date(iso).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }) : '—')

function Login({ onDone }) {
  const [pw, setPw] = useState('')
  const [show, setShow] = useState(false) // eye button: show / hide the password
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)

  async function submit(e) {
    e.preventDefault()
    setBusy(true)
    setErr('')
    try {
      const { token } = await splLogin(pw)
      setToken(token)
      onDone()
    } catch (ex) {
      setErr(ex.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="v2 adm-wrap">
      <form className="adm-card adm-login" onSubmit={submit}>
        <div className="brand">
          <span className="logo"><Logo /></span>
          <div className="brand-name">SPL Webinar · Admin</div>
        </div>
        <label htmlFor="adm-pw">Password</label>
        <div className="adm-pw">
          <input id="adm-pw" type={show ? 'text' : 'password'} autoComplete="current-password" autoFocus value={pw} onChange={(e) => { setPw(e.target.value); setErr('') }} />
          <button type="button" className="adm-eye" onClick={() => setShow((s) => !s)} aria-label={show ? 'Hide password' : 'Show password'} aria-pressed={show} title={show ? 'Hide password' : 'Show password'}>
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z" />
              <circle cx="12" cy="12" r="3" />
              {show && <path d="M4 4l16 16" />}
            </svg>
          </button>
        </div>
        {err && <p className="adm-err" role="alert">{err}</p>}
        <button type="submit" className="book-btn" disabled={busy || !pw}>{busy ? 'Checking…' : 'Log in'}</button>
      </form>
    </div>
  )
}

function Logo() {
  return <img src="/v2/mhs-logo-green.png" alt="" width="256" height="256" />
}

const int = (v) => (v === '' || v == null ? NaN : Number(v))

// Live / Paid / Not paid — refreshed every 5 s (live = visitors with the page open right now).
function StatCards() {
  const [s, setS] = useState(null)
  useEffect(() => {
    let alive = true
    const load = () => getAdminStats().then((d) => { if (alive) setS(d) }).catch(() => {})
    load()
    const t = setInterval(load, 5_000)
    return () => { alive = false; clearInterval(t) }
  }, [])
  const n = (v) => (s ? v : '–')
  return (
    <div className="adm-stat-cards">
      <div className="adm-stat live">
        <span className="adm-stat-label"><i className="adm-dot" />Live now</span>
        <strong>{n(s?.live)}</strong>
        <span className="adm-stat-sub">on the website now</span>
      </div>
      <div className="adm-stat paid">
        <span className="adm-stat-label">Paid</span>
        <strong>{n(s?.paid)}</strong>
        <span className="adm-stat-sub">Today: {n(s?.paidToday)}</span>
      </div>
      <div className="adm-stat unpaid">
        <span className="adm-stat-label">Not paid</span>
        <strong>{n(s?.notPaid)}</strong>
        <span className="adm-stat-sub">Today: {n(s?.notPaidToday)}</span>
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Settings = ONE Appointments box, MANUAL ONLY (2026-11-21, user's decision):
// type how many appointments remain (out of 100), press Update, and every open
// website page shows exactly that within a few seconds. Payments never change
// it — bookings also come from other sites, so the admin keeps it in step.
// ---------------------------------------------------------------------------
const TOTAL = 100

function Settings({ onLogout }) {
  const [box, setBox] = useState(null) // what the website shows now
  const [loaded, setLoaded] = useState(false)
  const [loadErr, setLoadErr] = useState('')
  const [rem, setRem] = useState('')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState({ kind: '', text: '' })
  const editingRef = useRef(false) // keep what's being typed during refreshes

  function apply(d) {
    setBox(d?.enabled ? d : null)
    if (editingRef.current) return
    setRem(d?.enabled ? String(d.remaining) : '')
  }

  async function load(quiet = false) {
    try {
      apply(await getBox())
      setLoaded(true)
      if (!quiet) setLoadErr('')
    } catch (ex) {
      if (ex.status === 401) { setToken(''); onLogout(); return }
      if (!quiet) setLoadErr(ex.status === 500 ? 'Could not reach the database. Try again in a minute.' : ex.message)
    }
  }
  useEffect(() => {
    load()
    const t = setInterval(() => load(true), 10_000)
    return () => clearInterval(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  async function update(e) {
    e.preventDefault()
    setBusy(true)
    setMsg({ kind: '', text: '' })
    try {
      const d = await saveBox({ remaining: int(rem), closesAt: '' }) // no end date (removed 2026-11-21)
      editingRef.current = false
      apply(d)
      setMsg({ kind: 'ok', text: 'Updated. Every open page shows this within a few seconds — no refresh needed.' })
    } catch (ex) {
      if (ex.status === 401) { setToken(''); onLogout(); return }
      setMsg({ kind: 'err', text: ex.message })
    } finally { setBusy(false) }
  }

  const edit = (setter) => (e) => { editingRef.current = true; setter(e.target.value); setMsg({ kind: '', text: '' }) }

  const r = int(rem)
  const ok = Number.isInteger(r) && r >= 0 && r <= TOTAL
  const preview = ok ? { limit: TOTAL, remaining: r, booked: TOTAL - r, full: r === 0, closed: false } : null
  const changed = !box || r !== box.remaining || Boolean(box.closesAt)

  return (
    <div className="v2 adm-wrap adm-wide">
      <header className="brand-row adm-head">
        <div className="brand">
          <span className="logo"><Logo /></span>
          <div>
            <div className="brand-name">SPL Webinar · Admin</div>
            <div className="brand-tag">1TO1CONSULT.MYHEALTHSCHOOL.IN</div>
          </div>
        </div>
        <button type="button" className="adm-ghost" onClick={() => { setToken(''); onLogout() }}>Log out</button>
      </header>

      {loaded && <StatCards />}

      {loadErr && (
        <div className="adm-card">
          <p className="adm-err">{loadErr}</p>
          <button type="button" className="adm-ghost" onClick={() => load()}>Try again</button>
        </div>
      )}
      {!loaded && !loadErr && <div className="adm-card"><p className="adm-muted">Loading…</p></div>}

      {loaded && (
        <div className="adm-single">
          <form className="adm-card" onSubmit={update}>
            <div className="adm-card-head">
              <h2>Appointments box</h2>
            </div>
            <p className="adm-status">
              Website now: <strong>{box ? `${box.remaining} of ${TOTAL} remaining` : 'box not shown yet'}</strong>
              {box?.updatedAt ? ` · last updated ${fmt(box.updatedAt)}` : ''}
            </p>

            <div className="adm-preview">
              <p className="adm-preview-label">{changed ? 'Preview — press Update to show this' : 'As shown on the website'}</p>
              {preview ? <AvailabilityBox a={preview} /> : <p className="adm-muted adm-preview-empty">Enter the number below to see the card.</p>}
            </div>

            <div className="adm-grid">
              <div>
                <label htmlFor="adm-mrem">Appointments remaining</label>
                <input id="adm-mrem" type="number" inputMode="numeric" min="0" max={TOTAL} step="1" placeholder="e.g. 40" value={rem} onChange={edit(setRem)} />
                <p className="adm-hint">Out of {TOTAL}. Payments don’t change this — only Update does.</p>
              </div>
            </div>
            <p className="adm-note">Keep the number true to your team’s real bookings across all sites.</p>

            {msg.text && <p className={msg.kind === 'ok' ? 'adm-ok' : 'adm-err'} role="status">{msg.text}</p>}
            <button type="submit" className="book-btn adm-save" disabled={busy || !ok}>{busy ? 'Updating…' : 'Update'}</button>
          </form>
        </div>
      )}
    </div>
  )
}

export default function AdminPage() {
  const [authed, setAuthed] = useState(Boolean(getToken()))

  useEffect(() => {
    document.title = 'Admin | SPL Webinar'
    document.body.classList.add('is-v2')
    // keep search engines out of /admin
    const m = document.createElement('meta')
    m.name = 'robots'
    m.content = 'noindex,nofollow'
    document.head.appendChild(m)
    return () => { document.body.classList.remove('is-v2'); m.remove() }
  }, [])

  return authed ? <Settings onLogout={() => setAuthed(false)} /> : <Login onDone={() => setAuthed(true)} />
}
