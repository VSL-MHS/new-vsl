import { useEffect, useState } from 'react'
import { adminApi } from '../adminApi.js'
import Loader from '../Loader.jsx'
import './afnative.css'
import './metaretarget.css'

/* Marketing → Meta Retargeting (the user's call, 2026-11-30).
   Only the leads whose 1:1 was CANCELLED or who were NOT CONVERTED (coach Not paid),
   and whose status has not changed for 15 days — the people to win back with Meta ads.
   "Where the lead is now" is the server's Analytics rule (GET /meta-retargeting), so a
   lead here reads Cancelled / Not converted on Analytics too. */

const DAYS = 15
const SIZE = 50
const KINDS = [['all', 'All'], ['cancelled', 'Cancelled'], ['notconv', 'Not converted']]
const STATE_LABEL = { cancelled: 'Cancelled', notconv: 'Not converted' }
const csvCell = (v) => { const t = String(v ?? ''); return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t }
const ymdIST = (v) => (v ? new Date(v).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }) : '')
// "Synced to Meta" line (2026-12-01): when each list last reached its Meta custom audience.
const hm = (v) => (v ? new Date(v).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' }) : '')
function MetaSyncLine({ sync }) {
  if (!sync) return null
  const parts = [['cancelled', 'Cancelled'], ['notconv', 'Not converted']].map(([k, l]) => ({ k, l, ...(sync[k] || {}) }))
  const bad = parts.filter((p) => p.ok === false)
  if (!parts.some((p) => p.ok != null)) return <span className="mrt-sync">Meta audiences: not synced yet</span>
  const last = parts.map((p) => p.checkedAt).filter(Boolean).sort().pop()
  return (
    <span className={`mrt-sync${bad.length ? ' is-bad' : ''}`} title={bad.map((p) => `${p.l}: ${p.error}`).join('\n') || 'Each list replaces its Meta audience every hour when it changes'}>
      {bad.length ? 'Meta sync failed — ' : 'Synced to Meta · '}
      {parts.map((p) => `${p.l} ${p.count != null ? Number(p.count).toLocaleString('en-IN') : '—'}`).join(' · ')}
      {last ? ` · checked ${hm(last)}` : ''}
    </span>
  )
}
const fmtDay = (v) => (v ? new Date(v).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' }) : '—')

export default function MetaRetargetingPage({ funnelLabel = (r) => r.funnel || '—' }) {
  const [kind, setKind] = useState('all')
  const [q, setQ] = useState('')
  const [typed, setTyped] = useState('')
  const [page, setPage] = useState(1)
  const [data, setData] = useState(null)
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(true)
  const [exporting, setExporting] = useState(false)
  const [exportErr, setExportErr] = useState('')

  // Export: every lead matching the switch + search (not just this page) as a CSV.
  const exportCsv = async () => {
    if (exporting) return
    setExporting(true); setExportErr('')
    try {
      const d = await adminApi.metaRetargetingExport({ kind, q, days: DAYS })
      const head = ['Name', 'Phone', 'Phone (+91)', 'Funnel', 'Status', 'Status since', 'Days unchanged', 'Setter', 'Health coach', 'Coach remarks', 'Registered']
      const lines = (d?.rows || []).map((r) => [r.name, r.phone, /^\d{10}$/.test(r.phone) ? `+91${r.phone}` : r.phone, funnelLabel(r),
        STATE_LABEL[r.st] || r.st, ymdIST(r.since), r.days, r.setter, r.coach, r.hc_remarks, ymdIST(r.registered_at)].map(csvCell).join(','))
      const url = URL.createObjectURL(new Blob([`\uFEFF${[head.join(','), ...lines].join('\n')}`], { type: 'text/csv;charset=utf-8' }))
      const a = document.createElement('a')
      a.href = url; a.download = `meta-retargeting-${kind}-${ymdIST(new Date())}.csv`
      document.body.append(a); a.click(); a.remove()
      setTimeout(() => URL.revokeObjectURL(url), 30000)
    } catch (e) {
      setExportErr(e.message || 'Export failed')
    } finally { setExporting(false) }
  }

  // Search waits until typing stops for a moment.
  useEffect(() => {
    const t = setTimeout(() => { setQ(typed.trim()); setPage(1) }, 350)
    return () => clearTimeout(t)
  }, [typed])

  useEffect(() => {
    let live = true
    setBusy(true); setErr('')
    adminApi.metaRetargeting({ kind, q, page, size: SIZE, days: DAYS })
      .then((d) => { if (live) setData(d) })
      .catch((e) => { if (live) setErr(e.message || 'Could not load the leads') })
      .finally(() => { if (live) setBusy(false) })
    return () => { live = false }
  }, [kind, q, page])

  const counts = data?.counts || { cancelled: 0, notconv: 0 }
  const countOf = (k) => (k === 'all' ? counts.cancelled + counts.notconv : counts[k])
  const pages = Math.max(1, Math.ceil((data?.total || 0) / SIZE))
  const rows = data?.rows || []

  return (
    <div className="afn">
      <div className="afn-head">
        <div>
          <h2>Meta Retargeting</h2>
        </div>
        <MetaSyncLine sync={data?.sync} />
      </div>

      <section className="afn-card">
        <div className="mrt-bar">
          <div className="afn-seg" role="tablist">
            {KINDS.map(([k, label]) => (
              <button key={k} type="button" role="tab" aria-selected={kind === k} className={kind === k ? 'is-on' : ''}
                onClick={() => { setKind(k); setPage(1) }}>
                {label} <span className="afn-muted">{data ? countOf(k).toLocaleString('en-IN') : '…'}</span>
              </button>
            ))}
          </div>
          <input className="afn-search" type="search" placeholder="Search name or phone" value={typed} onChange={(e) => setTyped(e.target.value)} />
          <button type="button" className="afn-btn afn-btn--sm mrt-export" disabled={exporting || !data?.total} onClick={exportCsv}
            title="Download every lead that matches the switch and search as a CSV">
            {exporting ? 'Exporting…' : 'Export'}
          </button>
        </div>

        {exportErr && <p className="afn-err afn-said">{exportErr}</p>}
        {err ? <p className="afn-err afn-said">{err}</p> : busy && !data ? <Loader /> : (
          <>
            <div className="afn-scroll mrt-scroll" style={busy ? { opacity: 0.55 } : undefined}>
              <table className="afn-table">
                <thead>
                  <tr>
                    <th>Name</th><th>Phone</th><th>Funnel</th><th>Status</th><th>Status since</th>
                    <th className="afn-num">Days unchanged</th><th>Setter</th><th>Health coach</th><th>Coach remarks</th><th>Registered</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.length ? rows.map((r) => (
                    <tr key={r.phone}>
                      <td>{r.name || '—'}</td>
                      <td className="afn-mono">{r.phone}</td>
                      <td>{funnelLabel(r)}</td>
                      <td>{STATE_LABEL[r.st] || r.st}</td>
                      <td>{fmtDay(r.since)}</td>
                      <td className="afn-num">{r.days}</td>
                      <td>{r.setter || '—'}</td>
                      <td>{r.coach || '—'}</td>
                      <td className="mrt-remarks" title={r.hc_remarks || ''}>{r.hc_remarks || '—'}</td>
                      <td>{fmtDay(r.registered_at)}</td>
                    </tr>
                  )) : (
                    <tr className="is-empty"><td colSpan={10}>{q ? 'No lead matches this search.' : 'No leads here right now.'}</td></tr>
                  )}
                </tbody>
              </table>
            </div>
            <div className="mrt-pager">
              <span className="afn-muted">{(data?.total || 0).toLocaleString('en-IN')} leads</span>
              <div className="afn-actions">
                <button type="button" className="afn-btn afn-btn--sm" disabled={page <= 1 || busy} onClick={() => setPage((p) => p - 1)}>Prev</button>
                <span className="afn-muted">Page {page} of {pages}</span>
                <button type="button" className="afn-btn afn-btn--sm" disabled={page >= pages || busy} onClick={() => setPage((p) => p + 1)}>Next</button>
              </div>
            </div>
          </>
        )}
      </section>
    </div>
  )
}
