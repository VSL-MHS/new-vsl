import { useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { adminApi } from './adminApi.js'
import './cron-jobs.css'

/* Developer → Cron Jobs (2026-11-15). Every background job the admin server runs
   on a timer (admin-backend/src/lib/cron-registry.js): what it does, how often,
   whether it is on for THIS server (some run on the live server only), and how
   its last run went. The list updates by itself every 15 seconds and the "ago"
   times tick every second — no Refresh button (the user's rule).
   Click a job (2026-11-16) → its run log: one entry per run with the time, how
   long, the result and every lead it added / changed / shared. */

const REFRESH_MS = 15_000

const every = (ms) => {
  if (!ms) return '—'
  if (ms % 3_600_000 === 0) return `Every ${ms / 3_600_000} h`
  if (ms % 60_000 === 0) return ms === 60_000 ? 'Every minute' : `Every ${ms / 60_000} min`
  return `Every ${Math.round(ms / 1000)} s`
}
const span = (ms) => {
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 60) return `${s} s`
  const m = Math.round(s / 60)
  if (m < 60) return `${m} min`
  const h = Math.floor(m / 60)
  return h < 24 ? `${h} h ${m % 60 ? `${m % 60} min` : ''}`.trim() : `${Math.floor(h / 24)} d ${h % 24} h`
}
const ago = (t, now) => (t ? (now - t < 5000 ? 'just now' : `${span(now - t)} ago`) : '—')
const took = (ms) => (ms == null ? '' : ms < 1000 ? `took ${ms} ms` : `took ${(ms / 1000).toFixed(1)} s`)

// A job's state as one pill. "Late" = switched on but no run started for over two
// of its intervals past when it was due — its timer has stopped or the server is stuck.
function stateOf(j, now) {
  if (!j.enabled) return { k: 'off', label: 'Off on this server' }
  if (j.running) return { k: 'run', label: 'Running now' }
  if (j.nextAt && now - j.nextAt > Math.max(2 * j.everyMs, 60_000)) return { k: 'late', label: 'Late' }
  if (j.lastOk === null) return { k: 'wait', label: 'Waiting for first run' }
  return j.lastOk ? { k: 'ok', label: 'OK' } : { k: 'fail', label: 'Failed' }
}

// "16 Nov, 4:12:05 pm" — IST, like the rest of the app.
const when = (t) => (t ? new Date(t).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', hour: 'numeric', minute: '2-digit', second: '2-digit', hour12: true }) : '—')
const ITEM_TONE = (what) => (/^New|Added/.test(what) ? 'new' : /^Shared/.test(what) ? 'share' : /Left/.test(what) ? 'gone' : 'upd')

// One run, opened: its counts, error and every lead it touched.
function RunDetail({ jobId, run }) {
  const [full, setFull] = useState(null)
  const [q, setQ] = useState('')
  useEffect(() => {
    let live = true
    if (!run.itemCount) { setFull({ ...run, items: [] }); return undefined }
    adminApi.cronJobRun(jobId, run.n).then((r) => { if (live) setFull(r) }).catch(() => { if (live) setFull({ ...run, items: [], lost: true }) })
    return () => { live = false }
  }, [jobId, run])
  const items = useMemo(() => {
    const list = full?.items || []
    const t = q.trim().toLowerCase()
    return t ? list.filter((i) => `${i.name} ${i.phone} ${i.what} ${i.detail}`.toLowerCase().includes(t)) : list
  }, [full, q])
  return (
    <div className="crl-detail">
      <div className="crl-meta">
        <span><i>Started</i>{when(run.startAt)}</span>
        <span><i>Ended</i>{when(run.endAt)}</span>
        <span><i>Took</i>{took(run.ms).replace('took ', '') || '—'}</span>
        {run.counts && Object.entries(run.counts).map(([k, v]) => <span key={k}><i>{k}</i>{v}</span>)}
      </div>
      {run.error && <pre className="crl-error">{run.error}</pre>}
      {!full ? <div className="crl-empty">Loading…</div>
        : full.lost ? <div className="crl-empty">This run’s lead list is no longer kept.</div>
          : !full.items?.length ? <div className="crl-empty">No lead was added or changed in this run.</div> : (
            <>
              {full.items.length > 8 && (
                <input type="search" className="crl-search" placeholder="Search name, phone or change…" value={q} onChange={(e) => setQ(e.target.value)} />
              )}
              <div className="crl-items" role="table" aria-label="Leads in this run">
                <div className="crl-item crl-item--head" role="row"><span>Lead</span><span>What happened</span><span>Details</span></div>
                {items.map((i, k) => (
                  <div className="crl-item" role="row" key={`${i.phone}-${k}`}>
                    <span className="crl-lead"><b>{i.name || 'No name'}</b><small>{i.phone}</small></span>
                    <span><span className={`crl-tag crl-tag--${ITEM_TONE(i.what)}`}>{i.what}</span></span>
                    <span className="crl-why">{i.detail || '—'}</span>
                  </div>
                ))}
                {!items.length && <div className="crl-empty">Nothing matches “{q}”.</div>}
              </div>
              {full.itemsCut > 0 && <div className="crl-note">…and {full.itemsCut} more not listed.</div>}
            </>
          )}
    </div>
  )
}

// A job's run log: one entry per run, newest first. Updates every 15 s while open.
function RunLog({ job, onClose }) {
  const [data, setData] = useState(null)
  const [err, setErr] = useState('')
  const [open, setOpen] = useState(null)        // run number shown opened
  const [onlyChanges, setOnlyChanges] = useState(false)
  // 7 days of an every-minute job is ~10,000 runs — the newest 100 show, "Show more" adds 100.
  const [limit, setLimit] = useState(100)
  useEffect(() => { setLimit(100) }, [onlyChanges])
  useEffect(() => {
    let live = true
    const load = () => adminApi.cronJobRuns(job.id, { limit, changed: onlyChanges })
      .then((d) => { if (live) { setData(d); setErr('') } })
      .catch((e) => { if (live) setErr(e?.message || 'Could not load the runs') })
    load()
    const t = setInterval(load, REFRESH_MS)
    const esc = (e) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', esc)
    return () => { live = false; clearInterval(t); window.removeEventListener('keydown', esc) }
  }, [job.id, onClose, limit, onlyChanges])
  const runs = data?.runs || []
  return createPortal(
    <div className="crl-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <aside className="crl-panel" role="dialog" aria-modal="true" aria-label={`${job.name} run log`}>
        <header className="crl-head">
          <div>
            <div className="aud-eyebrow">Run log</div>
            <h3>{job.name}</h3>
            <p>{job.description}</p>
          </div>
          <button type="button" className="crl-x" onClick={onClose} aria-label="Close">
            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12" /></svg>
          </button>
        </header>
        <div className="crl-bar">
          <span>{data ? `${(data.total ?? data.runs.length).toLocaleString('en-IN')} run${data.total === 1 ? '' : 's'}${onlyChanges ? ' that changed something or failed' : ''} in the last ${data.keepDays || 7} days${runs.length < (data.total ?? 0) ? ` · newest ${runs.length.toLocaleString('en-IN')} shown` : ''}` : ''}</span>
          <label className="crl-toggle"><input type="checkbox" checked={onlyChanges} onChange={(e) => setOnlyChanges(e.target.checked)} /> Only runs that changed something or failed</label>
        </div>
        <div className="crl-list">
          {err && <div className="aud-err">{err}</div>}
          {!data && !err && <div className="crl-empty">Loading…</div>}
          {data && !runs.length && <div className="crl-empty">{onlyChanges && data.all ? 'No run changed anything in the last 7 days.' : 'No runs in the last 7 days — the next one shows here when it finishes.'}</div>}
          {runs.map((r) => {
            const isOpen = open === r.n
            const k = r.ok === false ? 'fail' : r.ok ? 'ok' : 'run'
            return (
              <div key={r.n} className={`crl-run ${isOpen ? 'is-open' : ''}`}>
                <button type="button" className="crl-run-head" onClick={() => setOpen(isOpen ? null : r.n)} aria-expanded={isOpen}>
                  <span className="crl-run-n">#{r.n}</span>
                  <span className="crl-run-when"><b>{when(r.startAt)}</b><small>{took(r.ms)}</small></span>
                  <span className="crl-run-note">{r.ok === false ? <span className="crj-err">{r.error}</span> : (r.note || '—')}</span>
                  <span className={`crj-pill crj-pill--${k}`}>{k === 'fail' ? 'Failed' : k === 'ok' ? 'OK' : 'Running'}</span>
                  {r.itemCount > 0 && <span className="crl-run-count">{r.itemCount} lead{r.itemCount === 1 ? '' : 's'}</span>}
                  <svg className="crl-caret" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6" /></svg>
                </button>
                {isOpen && <RunDetail jobId={job.id} run={r} />}
              </div>
            )
          })}
          {data && runs.length < (data.total ?? 0) && (
            <button type="button" className="adm-btn adm-btn-ghost crl-more" onClick={() => setLimit((n) => n + 100)}>Show 100 more</button>
          )}
        </div>
      </aside>
    </div>,
    document.body,
  )
}

export default function CronJobs() {
  const [logOf, setLogOf] = useState(null)      // the job whose run log is open
  const [data, setData] = useState(null)
  const [err, setErr] = useState('')
  const [clock, setClock] = useState(Date.now())
  const closeLog = useMemo(() => () => setLogOf(null), [])

  useEffect(() => {
    let live = true
    const load = () => adminApi.cronJobs()
      .then((d) => { if (live) { setData({ ...d, offset: (d?.now || Date.now()) - Date.now() }); setErr('') } })
      .catch((e) => { if (live) setErr(e?.message || 'Could not load the jobs') })
    load()
    const poll = setInterval(load, REFRESH_MS)
    const tick = setInterval(() => setClock(Date.now()), 1000)
    return () => { live = false; clearInterval(poll); clearInterval(tick) }
  }, [])

  const now = clock + (data?.offset || 0) // the server's clock, so "ago" matches its times
  const jobs = Array.isArray(data?.jobs) ? data.jobs : []
  const others = Array.isArray(data?.otherServers) ? data.otherServers : []
  const onHere = jobs.filter((j) => j.enabled).length
  const failing = jobs.filter((j) => ['fail', 'late'].includes(stateOf(j, now).k)).length

  return (
    // `aud` = the Audit Logs page's root, so the header (eyebrow, title, line) matches it exactly.
    <div className="aud crj">
      <header className="aud-head">
        <div>
          <div className="aud-eyebrow">System administration</div>
          <h2 className="aud-title">Cron Jobs</h2>
          <p className="aud-sub">Background jobs the app runs on a timer — what each does, how often, and how its last run went. Updates by itself every 15 seconds.</p>
        </div>
      </header>

      {err && <div className="aud-err">{err}</div>}

      {data && (
        <div className="crj-summary">
          <span><b>{jobs.length}</b> jobs on the admin server</span>
          <span><b>{onHere}</b> on here</span>
          {failing > 0 ? <span className="crj-summary-bad"><b>{failing}</b> need a look</span> : <span className="crj-summary-ok">All running fine</span>}
          {data.server?.bootedAt && <span className="crj-summary-muted">Server started {ago(data.server.bootedAt, now)}</span>}
        </div>
      )}

      <div className="crj-table" role="table" aria-label="Cron jobs on the admin server">
        <div className="crj-row crj-row--head" role="row">
          <span role="columnheader">Job</span>
          <span role="columnheader">Schedule</span>
          <span role="columnheader">Status</span>
          <span role="columnheader">Last run</span>
          <span role="columnheader">Next run</span>
        </div>
        {!data && !err && <div className="crj-empty">Loading…</div>}
        {data && !jobs.length && <div className="crj-empty">No jobs reported by this server.</div>}
        {jobs.map((j) => {
          const st = stateOf(j, now)
          return (
            <div key={j.id} className={`crj-row crj-row--click ${j.enabled ? '' : 'is-off'}`} role="row" tabIndex={0}
              title="Open this job's run log" onClick={() => setLogOf(j)}
              onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setLogOf(j) } }}>
              <span className="crj-job" role="cell">
                <b>{j.name}</b>
                <small>{j.description}</small>
                {!j.enabled && j.offReason && <em className="crj-off">{j.offReason}</em>}
              </span>
              <span className="crj-every" role="cell" data-label="Schedule">{every(j.everyMs)}</span>
              <span role="cell" data-label="Status"><span className={`crj-pill crj-pill--${st.k}`}>{st.label}</span></span>
              <span className="crj-last" role="cell" data-label="Last run">
                {j.lastStartAt ? (
                  <>
                    <span>{ago(j.lastStartAt, now)} <i>{took(j.lastMs)}</i></span>
                    {j.lastError
                      ? <small className="crj-err" title={j.lastError}>{j.lastError}</small>
                      : j.lastNote ? <small>{j.lastNote}</small> : null}
                    <small className="crj-runs">{j.runs} run{j.runs === 1 ? '' : 's'}{j.failures ? ` · ${j.failures} failed` : ''} · <u>View log</u></small>
                  </>
                ) : <span className="crj-dim">—</span>}
              </span>
              <span className="crj-next" role="cell" data-label="Next run">
                {j.enabled && j.nextAt ? (j.nextAt > now ? `in ${span(j.nextAt - now)}` : (j.running ? 'now' : 'due now')) : <span className="crj-dim">—</span>}
              </span>
            </div>
          )
        })}
      </div>

      {logOf && <RunLog job={logOf} onClose={closeLog} />}

      {others.length > 0 && (
        <>
          <h3 className="crj-h3">On the other VSL servers</h3>
          <p className="crj-h3-sub">These run inside their own servers, so this page can describe them but not see their runs.</p>
          <div className="crj-table" role="table" aria-label="Jobs on the other servers">
            {others.map((o) => (
              <div key={o.id} className="crj-row crj-row--other" role="row">
                <span className="crj-job" role="cell"><b>{o.name}</b><small>{o.description}</small></span>
                <span className="crj-every" role="cell" data-label="Schedule">{every(o.everyMs)}</span>
                <span role="cell" data-label="Runs on"><span className="crj-where">{o.where}</span></span>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  )
}
