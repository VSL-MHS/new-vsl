import { useEffect, useRef, useState } from 'react'
import { adminApi } from '../adminApi.js'
import Loader from '../Loader.jsx'
import Pager from '../Pager.jsx'
import './afnative.css'
import './metaretarget.css'
import './inactiveleads.css'

/* Marketing → Retargeting (the user's call, 2026-12-03).
   Upload a file of INACTIVE LEADS. They are kept in their own table (inactive_leads), so they
   never show on Sales → Leads and never enter any lead count anywhere in the app.
   One row per phone number: uploading a number again updates it. "Also a lead" marks a number
   that is ALSO a real lead in the CRM — shown only, nothing is linked or moved. */

const SIZE = 50
const csvCell = (v) => { const t = String(v ?? ''); return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t }
const ymdIST = (v) => (v ? new Date(v).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }) : '')
const fmtDay = (v) => (v ? new Date(v).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' }) : '—')
const extraText = (x) => (x && typeof x === 'object' ? Object.entries(x).map(([k, v]) => `${k}: ${v}`).join(' · ') : '')
const n = (v) => Number(v || 0).toLocaleString('en-IN')

function download(name, text) {
  const url = URL.createObjectURL(new Blob([`﻿${text}`], { type: 'text/csv;charset=utf-8' }))
  const a = document.createElement('a')
  a.href = url; a.download = name
  document.body.append(a); a.click(); a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 30000)
}

export default function InactiveLeadsPage() {
  const [q, setQ] = useState('')
  const [typed, setTyped] = useState('')
  const [page, setPage] = useState(1)
  const [data, setData] = useState(null)
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(true)
  const [reload, setReload] = useState(0)
  const [upPct, setUpPct] = useState(null)      // null = not uploading, else 0–100
  const [said, setSaid] = useState(null)         // { ok, text } after an upload / export
  const [exporting, setExporting] = useState(false)
  const fileRef = useRef(null)

  useEffect(() => {
    const t = setTimeout(() => { setQ(typed.trim()); setPage(1) }, 350)
    return () => clearTimeout(t)
  }, [typed])

  useEffect(() => {
    let live = true
    setBusy(true); setErr('')
    adminApi.inactiveLeads({ q, page, size: SIZE })
      .then((d) => { if (live) setData(d) })
      .catch((e) => { if (live) setErr(e.message || 'Could not load the inactive leads') })
      .finally(() => { if (live) setBusy(false) })
    return () => { live = false }
  }, [q, page, reload])

  const onFile = async (e) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    setSaid(null); setUpPct(0)
    try {
      const r = await adminApi.uploadInactiveLeads(file, (p) => setUpPct(Math.round(p)))
      const parts = [`${n(r.added)} added`, `${n(r.updated)} updated`]
      if (r.invalid) parts.push(`${n(r.invalid)} skipped (no valid 10-digit mobile${r.invalidRows?.length ? `, e.g. row ${r.invalidRows.slice(0, 5).map((x) => x.row).join(', ')}` : ''})`)
      if (r.repeated) parts.push(`${n(r.repeated)} repeated in the file`)
      if (r.inCrm) parts.push(`${n(r.inCrm)} are also leads in the CRM`)
      setSaid({ ok: true, text: `${file.name}: ${parts.join(' · ')}.` })
      setTyped(''); setQ(''); setPage(1); setReload((x) => x + 1)
    } catch (e2) {
      setSaid({ ok: false, text: e2.message || 'Upload failed' })
    } finally { setUpPct(null) }
  }

  const template = () => download('inactive-leads-template.csv', 'Name,Phone,Email,City,Note\n')

  const exportCsv = async () => {
    if (exporting) return
    setExporting(true); setSaid(null)
    try {
      const d = await adminApi.inactiveLeadsExport({ q })
      const head = ['Name', 'Phone', 'Phone (+91)', 'Email', 'City', 'Note', 'Other details', 'Also a lead', 'File', 'Uploaded by', 'Added', 'Updated']
      const lines = (d?.rows || []).map((r) => [r.name, r.phone, `+91${r.phone}`, r.email, r.city, r.note, extraText(r.extra),
        r.in_crm ? 'Yes' : 'No', r.source_file, r.uploaded_by_name, ymdIST(r.created_at), ymdIST(r.updated_at)].map(csvCell).join(','))
      download(`inactive-leads-${ymdIST(new Date())}.csv`, [head.join(','), ...lines].join('\n'))
    } catch (e) {
      setSaid({ ok: false, text: e.message || 'Export failed' })
    } finally { setExporting(false) }
  }

  const rows = data?.rows || []
  const total = data?.total || 0
  const pages = Math.max(1, Math.ceil(total / SIZE))
  const canUpload = data ? data.canUpload !== false : false

  return (
    <div className="afn">
      <div className="afn-head">
        <div>
          <h2>Retargeting</h2>
        </div>
        <span className="mrt-sync">Inactive leads · not on Sales → Leads and not in any lead count</span>
      </div>

      <section className="afn-card">
        <div className="mrt-bar">
          <input className="afn-search" type="search" placeholder="Search name, phone, email or city" value={typed} onChange={(e) => setTyped(e.target.value)} />
          <span className="irt-spacer" />
          <button type="button" className="afn-btn afn-btn--sm" onClick={template} title="A blank CSV with the columns the upload reads">Template</button>
          <button type="button" className="afn-btn afn-btn--sm mrt-export" disabled={exporting || !total} onClick={exportCsv}
            title="Download every inactive lead that matches the search as a CSV">
            {exporting ? 'Exporting…' : 'Export'}
          </button>
          {canUpload && (
            <>
              <input ref={fileRef} type="file" accept=".xlsx,.csv" hidden onChange={onFile} />
              <button type="button" className="afn-btn afn-btn--sm afn-btn--primary" disabled={upPct != null || data?.ready === false}
                onClick={() => fileRef.current?.click()}
                title={data?.ready === false ? 'Available once this update is released to the server' : 'Upload an Excel (.xlsx) or CSV file — needs a Phone column'}>
                {upPct != null ? `Uploading… ${upPct}%` : 'Upload inactive leads'}
              </button>
            </>
          )}
        </div>

        {data?.ready === false && <p className="afn-muted afn-said">The inactive leads list is added to the server with this release; uploads open then.</p>}
        {said && <p className={`afn-said ${said.ok ? 'irt-ok' : 'afn-err'}`}>{said.text}</p>}
        {err ? <p className="afn-err afn-said">{err}</p> : busy && !data ? <Loader /> : (
          <>
            <div className="afn-scroll mrt-scroll" style={busy ? { opacity: 0.55 } : undefined}>
              <table className="afn-table">
                <thead>
                  <tr>
                    <th>Name</th><th>Phone</th><th>Email</th><th>City</th><th>Note</th><th>Other details</th>
                    <th>Also a lead</th><th>File</th><th>Uploaded by</th><th>Updated</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.length ? rows.map((r) => {
                    const more = extraText(r.extra)
                    return (
                      <tr key={r.id}>
                        <td>{r.name || '—'}</td>
                        <td className="afn-mono">{r.phone}</td>
                        <td>{r.email || '—'}</td>
                        <td>{r.city || '—'}</td>
                        <td className="mrt-remarks" title={r.note || ''}>{r.note || '—'}</td>
                        <td className="mrt-remarks" title={more}>{more || '—'}</td>
                        <td>{r.in_crm ? <span className="irt-chip" title="This number is also a lead in the CRM">Yes</span> : '—'}</td>
                        <td className="mrt-remarks" title={r.source_file || ''}>{r.source_file || '—'}</td>
                        <td>{r.uploaded_by_name || '—'}</td>
                        <td>{fmtDay(r.updated_at)}</td>
                      </tr>
                    )
                  }) : (
                    <tr className="is-empty"><td colSpan={10}>{q ? 'No inactive lead matches this search.' : 'No inactive leads yet — upload a file to add them.'}</td></tr>
                  )}
                </tbody>
              </table>
            </div>
            <Pager page={page} pages={pages} busy={busy} onPage={setPage} always
              info={<>{n(total)} inactive leads{data?.inCrm ? ` · ${n(data.inCrm)} also leads in the CRM` : ''}</>} />
          </>
        )}
      </section>
    </div>
  )
}
