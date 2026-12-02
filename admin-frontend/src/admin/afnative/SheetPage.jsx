import { useEffect, useState } from 'react'
import { afApi } from '../adminApi.js'
import Loader from '../Loader.jsx'
import './afnative.css'

/* Ad Farmer → Sheet, rebuilt as a native admin page (rebuild phase 3, 2026-11-26).
   Same three parts as the old tab (adfarmer/views/MasterSheet.jsx): the ad number
   line with its gaps, the ad-set rollup (+ CSV), and the register's daily backups
   with Restore. The figures come from the server, worked out by the SAME code the
   old tab ran (GET /af/api/figures/sheet → adfarmer/figures.js). */

const SLUG = (s) => String(s || 'Not started').replace(/\s+/g, '-')
const KIND_TEXT = {
  legacy: (c) => `${c.code} · covered by ${c.adsetNumber}'s historical range — no row logged`,
  free: (c) => `${c.code} · nobody is using this one — it goes to the next ad built here`,
  gap: (c) => `${c.code} · never logged here, and at or under the known latest ad number, so Meta may already hold it`,
  ad: (c) => `${c.code} · ${c.adsetNumber || '?'} · ${c.status}\n${c.adName}`,
}
const csvCell = (v) => { const t = String(v ?? ''); return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t }

function download(name, text) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }))
  const a = document.createElement('a'); a.href = url; a.download = name; document.body.append(a); a.click(); a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 30000)
}

function Sequence({ f }) {
  const s = f.sequence
  return (
    <section className="afn-card">
      <h3 className="afn-h3">Number sequence</h3>
      <div className="afn-seqmeta">
        <span><b>{s.logged}</b> logged here</span>
        <span><b>{s.legacy}</b> legacy range</span>
        <span><b>{s.gaps}</b> never logged</span>
        {s.free > 0 && <span><b>{s.free}</b> free to reuse</span>}
        <span>next <b className="afn-next">{s.next}</b></span>
      </div>
      <div className="afn-seq">
        {s.cells.map((c) => (
          <span key={c.n} title={KIND_TEXT[c.kind]?.(c) || c.code}
            className={`afn-cell afn-cell--${c.kind}${c.kind === 'ad' ? ` afn-cell--${SLUG(c.status)}` : ''}${c.n % 10 === 0 ? ' afn-cell--decade' : ''}`}>
            {c.n}
          </span>
        ))}
        <span className={`afn-cell ${s.free ? 'afn-cell--gap' : 'afn-cell--next'}`}
          title={s.free ? `${s.afterEnd} — not until the ${s.free} free number${s.free === 1 ? ' is' : 's are'} used` : `${s.next} is next`}>
          {s.cells.length + 1}
        </span>
      </div>
      <div className="afn-key">
        {f.statuses.map((st) => <span key={st}><i className={`afn-cell afn-cell--ad afn-cell--${SLUG(st)}`} /> {st}</span>)}
        <span><i className="afn-cell afn-cell--legacy" /> Legacy range</span>
        <span><i className="afn-cell afn-cell--gap" /> Never logged</span>
        <span><i className="afn-cell afn-cell--free" /> Free to reuse</span>
      </div>
      <div className="afn-rows">
        <div><span>Campaigns</span><b>{f.campaigns.first ? `${f.campaigns.first} → ${f.campaigns.last}` : '—'}</b><em>{f.campaigns.distinct} distinct</em></div>
        <div><span>Ad sets</span><b>{f.adsets.first ? `${f.adsets.first} → ${f.adsets.last}` : '—'}</b><em>{f.adsets.count} in the register</em></div>
      </div>
    </section>
  )
}

function Backups() {
  const [list, setList] = useState(null)
  const [asking, setAsking] = useState(null)
  const [said, setSaid] = useState('')
  useEffect(() => {
    let live = true
    afApi.backups().then((r) => live && setList(r)).catch(() => live && setList({ error: true }))
    return () => { live = false }
  }, [])
  const items = list?.backups?.slice(0, 8) || []
  return (
    <section className="afn-card">
      <h3 className="afn-h3">Backups</h3>
      <p className="afn-muted">The register, opt-ins, spend and sales are snapshotted once a day (newest 30 kept). Restore puts a whole day back.</p>
      {!list ? <Loader /> : items.length ? (
        <div className="afn-backups">
          {items.map((b) => {
            const cut = b.file.lastIndexOf('-', b.file.length - 7)
            const key = cut > 0 ? b.file.slice(0, cut) : b.file
            const day = cut > 0 ? b.file.slice(cut + 1) : ''
            const canPut = /^(leads|spend|conversions|library)$/.test(key) && /^\d{4}-\d{2}-\d{2}$/.test(day)
            return (
              <div key={b.file} className="afn-backup">
                <span className="afn-mono">{b.file}</span>
                <span className="afn-muted">{(b.size / 1024).toFixed(1)} KB</span>
                {canPut && (asking === b.file ? (
                  <span className="afn-actions">
                    <button type="button" className="afn-btn afn-btn--primary" onClick={async () => {
                      setAsking(null)
                      try { const r = await afApi.restore(key, day); setSaid(`${key} put back as it was on ${day}${r.rows == null ? '' : ` — ${r.rows} rows`}. Reload to see it.`) } catch (e) { setSaid(e.message || 'Could not restore') }
                    }}>Put this back</button>
                    <button type="button" className="afn-btn" onClick={() => setAsking(null)}>Cancel</button>
                  </span>
                ) : (
                  <button type="button" className="afn-btn" onClick={() => { setSaid(''); setAsking(b.file) }}>Restore</button>
                ))}
              </div>
            )
          })}
        </div>
      ) : <p className="afn-muted">{list?.error ? "Data server unreachable — backups can't be listed." : 'No snapshots yet.'}</p>}
      {said && <p className="afn-said">{said}</p>}
    </section>
  )
}

export default function SheetPage() {
  const [f, setF] = useState(null)
  const [err, setErr] = useState('')
  useEffect(() => {
    let live = true
    afApi.figures('sheet').then((r) => live && setF(r)).catch((e) => live && setErr(e.message || 'Could not load the sheet'))
    return () => { live = false }
  }, [])
  const exportCsv = () => {
    const head = ['Campaign', 'Campaign name', 'Ad set', 'Ad set name', 'Type', 'Ads', 'Count']
    const body = f.rows.map((r) => [r.campaignNumber, r.campaignName, r.adsetNumber, r.adsetName, r.type, r.adsDisplay, r.adsCount])
    download(`animus-master-sheet-${new Date().toISOString().slice(0, 10)}.csv`, [head, ...body].map((l) => l.map(csvCell).join(',')).join('\n'))
  }
  return (
    <div className="afn">
      <header className="afn-head">
        <div>
          <h2>Master Sheet</h2>
          <p>One row per ad set, the same shape as the tracking sheet — but computed, never typed. Ranges in grey come from a legacy historical range; the rest are derived from ads logged here.</p>
        </div>
        {f && <button type="button" className="afn-btn" onClick={exportCsv}>Export CSV</button>}
      </header>
      {err && <p className="afn-err">{err}</p>}
      {!f && !err && <Loader />}
      {f && (
        <>
          <Sequence f={f} />
          <section className="afn-card">
            <h3 className="afn-h3">Ad set rollup</h3>
            {!f.rows.length ? <p className="afn-muted">No ad sets yet.</p> : (
              <div className="afn-scroll">
                <table className="adm-table afn-table">
                  <thead><tr><th>Camp</th><th>Campaign name</th><th>Set</th><th>Ad set name</th><th>Type</th><th>Ads</th><th>#</th></tr></thead>
                  <tbody>
                    {f.rows.map((r) => (
                      <tr key={r.id}>
                        <td className="afn-mono">{r.campaignNumber}</td>
                        <td>{r.campaignName}</td>
                        <td className="afn-mono">{r.adsetNumber}</td>
                        <td>{r.adsetName}</td>
                        <td className="afn-muted">{r.type}</td>
                        <td className={`afn-mono${r.isHistorical ? ' afn-hist' : ''}`}>{r.adsDisplay}</td>
                        <td className="afn-muted">{r.adsCount || ''}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
          <Backups />
        </>
      )}
    </div>
  )
}
