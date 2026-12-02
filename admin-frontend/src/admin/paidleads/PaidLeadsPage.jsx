import { useEffect, useState } from 'react'
import { adminApi } from '../adminApi.js'
import Loader from '../Loader.jsx'
import './paidleads.css'

/* Sales → Paid Leads (the user's call, 2026-11-30): everyone who already paid — the L1 CSV loaded on
   2026-11-30 plus the L1 PAID VSL and L2 Paid Vsl Google Sheets (GET /paid-leads, kept in step with the
   sheets every minute). One row per person: Name · Phone · Level (L1 / L2 / L1 & L2) · Converted date
   (the latest paid date across both levels). */

const SIZE = 50
const LEVELS = [['all', 'All'], ['L1', 'L1'], ['L2', 'L2'], ['both', 'L1 & L2']]
const NUM = (n) => Number(n || 0).toLocaleString('en-IN')
const day = (v) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(v || ''))
  return m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' }) : '—'
}

export default function PaidLeadsPage() {
  const [level, setLevel] = useState('all')
  const [typed, setTyped] = useState('')
  const [q, setQ] = useState('')
  const [page, setPage] = useState(1)
  const [data, setData] = useState(null)
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(true)

  useEffect(() => {
    const t = setTimeout(() => { setQ(typed.trim()); setPage(1) }, 350)
    return () => clearTimeout(t)
  }, [typed])

  useEffect(() => {
    let live = true
    setBusy(true); setErr('')
    adminApi.paidLeads({ q, level, page, size: SIZE })
      .then((d) => { if (live) setData(d) })
      .catch((e) => { if (live) setErr(e.message || 'Could not load the paid leads') })
      .finally(() => { if (live) setBusy(false) })
    return () => { live = false }
  }, [q, level, page])

  const counts = data?.counts || {}
  const rows = data?.rows || []
  const pages = Math.max(1, Math.ceil((data?.total || 0) / SIZE))

  return (
    <div className="pl">
      <h2 className="pl-title">Paid Leads</h2>
      <section className="pl-card">
        <div className="pl-bar">
          <div className="pl-seg" role="tablist">
            {LEVELS.map(([k, label]) => (
              <button key={k} type="button" role="tab" aria-selected={level === k} className={level === k ? 'is-on' : ''}
                onClick={() => { setLevel(k); setPage(1) }}>
                {label} <span className="pl-muted">{data ? NUM(counts[k]) : '…'}</span>
              </button>
            ))}
          </div>
          <input className="pl-search" type="search" placeholder="Search name or phone" value={typed} onChange={(e) => setTyped(e.target.value)} />
        </div>

        {err ? <p className="pl-err">{err}</p> : busy && !data ? <Loader /> : (
          <>
            <div className="pl-scroll" style={busy ? { opacity: 0.55 } : undefined}>
              <table className="pl-table">
                <thead>
                  <tr><th>Name</th><th>Phone Number</th><th>Level</th><th>Converted Date</th></tr>
                </thead>
                <tbody>
                  {rows.length ? rows.map((r) => (
                    <tr key={r.phone}>
                      <td>{r.name || '—'}</td>
                      <td className="pl-mono">{r.phone || '—'}</td>
                      <td><span className="pl-level">{r.level}</span></td>
                      <td>{day(r.converted_on)}</td>
                    </tr>
                  )) : (
                    <tr className="is-empty"><td colSpan={4}>{q ? 'No one matches this search.' : 'Nothing here.'}</td></tr>
                  )}
                </tbody>
              </table>
            </div>
            <div className="pl-pager">
              <span className="pl-muted">{NUM(data?.total)} people</span>
              <div className="pl-pagebtns">
                <button type="button" className="pl-btn" disabled={page <= 1 || busy} onClick={() => setPage((p) => p - 1)}>Prev</button>
                <span className="pl-muted">Page {page} of {NUM(pages)}</span>
                <button type="button" className="pl-btn" disabled={page >= pages || busy} onClick={() => setPage((p) => p + 1)}>Next</button>
              </div>
            </div>
          </>
        )}
      </section>
    </div>
  )
}
