// Shared bits for the Accounts + Operations pages (TagMango data).
import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import useScrollLock from '../useScrollLock.js'
import { adminApi } from '../adminApi.js'
import './tm-pages.css'

export const inr = (v) => (v == null || v === '' || Number.isNaN(Number(v)) ? '—' : `₹${Math.round(Number(v)).toLocaleString('en-IN')}`)
const fmt = (opts) => new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', ...opts })
export const dDate = (v) => (v ? fmt({ day: '2-digit', month: 'short', year: 'numeric' }).format(new Date(v)) : '—')
export const dDateTime = (v) => (v ? fmt({ day: '2-digit', month: 'short', hour: 'numeric', minute: '2-digit' }).format(new Date(v)) : '—')
export const ago = (v) => {
  if (!v) return '—'
  const m = Math.round((Date.now() - new Date(v)) / 60000)
  if (m < 1) return 'just now'
  if (m < 60) return `${m} min ago`
  const h = Math.round(m / 60)
  if (h < 24) return `${h} h ago`
  const d = Math.round(h / 24)
  return d === 1 ? 'yesterday' : `${d} days ago`
}
export const levelLabel = (l) => ({ 'level 1': 'L1', 'level 2': 'L2', 'level 1 & 2': 'L1 & L2' }[String(l || '').toLowerCase()] || (l || '—'))
export const istDay = (d = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(d)
export const lastDays = (n, today = istDay()) => Array.from({ length: n }, (_, i) => {
  const d = new Date(`${today}T12:00:00Z`); d.setUTCDate(d.getUTCDate() - (n - 1 - i)); return d.toISOString().slice(0, 10)
})

export function Pill({ tone = 'grey', children }) { return <span className={`tmp-pill tmp-pill--${tone}`}>{children}</span> }

export function Prog({ value }) {
  if (value == null) return <span className="tmp-muted">—</span>
  const v = Math.max(0, Math.min(100, Number(value)))
  return (
    <div className="tmp-prog">
      <div className="tmp-track"><div className={`tmp-fill ${v >= 70 ? 'tmp-fill--hi' : v >= 30 ? 'tmp-fill--mid' : ''}`} style={{ width: `${v}%` }} /></div>
      <span>{Math.round(v)}%</span>
    </div>
  )
}

export function Kpi({ label, value, note, tone, on, onClick }) {
  // Tone cards like the rest of the app (vx-t-* tints): lav · mint · apr · rose · aqua · blue.
  const t = { ok: 'mint', warn: 'apr', bad: 'rose' }[tone] || tone || 'lav'
  const cls = `tmp-kpi vx-t-${t} ${on ? 'is-on' : ''}`
  const body = <><div className="tmp-kpi__l">{label}</div><div className="tmp-kpi__v">{value}</div>{note && <div className="tmp-kpi__n">{note}</div>}</>
  return onClick ? <button type="button" className={cls} onClick={onClick}>{body}</button> : <div className={cls}>{body}</div>
}

export function Drawer({ title, sub, onClose, children }) {
  useScrollLock(true)
  useEffect(() => {
    const k = (e) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [onClose])
  return createPortal(
    <div className="adm-overlay tmp-drawer-ov" onClick={onClose}>
      <aside className="tmp-drawer" role="dialog" aria-modal="true" aria-label={title} onClick={(e) => e.stopPropagation()}>
        <div className="tmp-dh"><div><h2>{title}</h2>{sub && <div className="tmp-sub">{sub}</div>}</div>
          <button type="button" className="tmp-x" onClick={onClose} aria-label="Close">✕</button></div>
        <div className="tmp-db">{children}</div>
      </aside>
    </div>, document.body)
}

// TagMango sync state + "Sync now". Calls onDone() when a running sync finishes.
export function useTmSync(onDone) {
  const [st, setSt] = useState(null)
  const was = useRef(false)
  const load = useCallback(() => adminApi.tmStatus().then((s) => {
    setSt(s)
    if (was.current && !s.running) onDone?.()
    was.current = s.running
    return s
  }).catch(() => null), [onDone])
  useEffect(() => { load() }, [load])
  useEffect(() => {
    if (!st?.running) return undefined
    const t = setInterval(load, 4000)
    return () => clearInterval(t)
  }, [st?.running, load])
  const start = async () => { try { setSt(await adminApi.tmSync()); was.current = true; setTimeout(load, 1500) } catch (e) { setSt((s) => ({ ...s, startError: e.message })) } }
  return { st, start }
}

export function SyncBar({ sync }) {
  const { st, start } = sync
  if (!st) return null
  const busy = st.running
  return (
    <div className="tmp-tools">
      <span className="tmp-sync">
        <span className={`tmp-dot ${busy ? 'is-busy' : ''}`} />
        {busy ? `${st.phase} ${st.total ? `${st.done}/${st.total}` : ''}`
          : st.last_synced ? `TagMango synced ${ago(st.last_synced)}` : 'TagMango not synced yet'}
      </span>
      {/* SMS CRM has its own 10-minute job (index.js 'sms-sync'); amber once it is 30+ min old = the job stopped. */}
      {!busy && st.sms_synced && (() => {
        const late = Date.now() - new Date(st.sms_synced).getTime() > 30 * 60 * 1000
        return (
          <span className="tmp-sync" title={late ? 'The SMS CRM sync runs every 10 minutes — it hasn’t run for a while.' : 'SMS CRM syncs every 10 minutes.'}>
            <span className={`tmp-dot ${late ? 'is-late' : ''}`} />
            SMS CRM synced {ago(st.sms_synced)}
          </span>
        )
      })()}
      <button type="button" className="tmp-btn tmp-btn--primary" disabled={busy || !st.configured} onClick={start}
        title={st.configured ? '' : 'The TagMango key is not set on this server'}>{busy ? 'Syncing…' : 'Sync now'}</button>
      {st.startError && <span className="tmp-err">{st.startError}</span>}
    </div>
  )
}
