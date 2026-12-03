import { Fragment, useCallback, useEffect, useRef, useState } from 'react'
import { adminApi } from './adminApi.js'
import Select from './Select.jsx'
import PhoneFilterDrawer from './PhoneFilterDrawer.jsx'
import Pager from './Pager.jsx'

/* ==========================================================================
   AUDIT LOGS — who did what, and when. Every sign-in (and failed one), every create / update /
   delete / assign / call / upload / export, page opens and sign-outs, by everybody from the setters
   and coaches up to the managers. Shown to the super admin, and to anyone granted this page.

   Wide screens: a filter row and a table.
   Phones: a search box, a Filter button (the same drawer the other pages use) with chips for what is
   switched on, and the activity as cards grouped under Today / Yesterday / the date. A card reads
   top to bottom: who (avatar, name, role) and when, what they did (the coloured label and the page
   it was on), then the sentence. Tapping a card opens the technical details.
   ========================================================================== */

const PAGE_SIZE = 50
const IST = 'Asia/Kolkata'

const fmtWhen = (iso) => {
  try {
    return new Date(iso).toLocaleString('en-GB', {
      timeZone: IST, day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false,
    })
  } catch { return String(iso || '') }
}
const DAY_LABEL = { 1: 'Today', 5: 'Last 5 days', 7: 'Last 7 days' }
const dayKey = (iso) => { try { return new Date(iso).toLocaleDateString('en-CA', { timeZone: IST }) } catch { return '' } }
const dayLabel = (key) => {
  if (!key) return ''
  if (key === dayKey(new Date().toISOString())) return 'Today'
  if (key === dayKey(new Date(Date.now() - 86400000).toISOString())) return 'Yesterday'
  return new Date(`${key}T12:00:00+05:30`).toLocaleDateString('en-GB', { timeZone: IST, weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })
}
const timeOf = (iso) => {
  try { return new Date(iso).toLocaleTimeString('en-IN', { timeZone: IST, hour: 'numeric', minute: '2-digit', hour12: true }) } catch { return '' }
}

const ROLE_LABEL = {
  super_admin: 'Super Admin', system: 'System', manager: 'Manager', assistant_manager: 'Assistant Manager', team_leader: 'Team Leader',
  telecaller: 'Setter', payment_setter: 'Payment Setter', health_coach: 'Health Coach', employee: 'Employee',
}
const roleGroup = (role) => (
  role === 'telecaller' || role === 'payment_setter' ? 'setter'
    : role === 'health_coach' ? 'coach'
      : ['manager', 'assistant_manager', 'team_leader'].includes(role) ? 'mgr'
        : role === 'system' ? 'sys' : 'other')
const initialsOf = (name, role) => {
  if (role === 'system') return 'SY'
  const w = String(name || '').replace(/^test\s+/i, '').split(/\s+/).filter(Boolean)
  const s = `${(w[0] || '?')[0]}${(w[1] || '')[0] || ''}`
  return s.toUpperCase()
}

const Icon = {
  refresh: <path d="M21 12a9 9 0 1 1-2.64-6.36M21 4v5h-5" />,
  download: <path d="M12 3v12m0 0-4-4m4 4 4-4M5 21h14" />,
  filter: <polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3" />,
  chev: <polyline points="6 9 12 15 18 9" />,
  x: <path d="M18 6 6 18M6 6l12 12" />,
}
const Svg = ({ d, size = 16 }) => (
  <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{d}</svg>
)

function useDebounced(value, ms) {
  const [v, setV] = useState(value)
  useEffect(() => { const t = setTimeout(() => setV(value), ms); return () => clearTimeout(t) }, [value, ms])
  return v
}

function Details({ row }) {
  const d = row.details || {}
  const body = d.body && Object.keys(d.body).length ? JSON.stringify(d.body, null, 2) : ''
  const fact = (k, v, wide) => (v === undefined || v === null || v === '' ? null : (
    <div className={`aud-fact ${wide ? 'aud-fact--wide' : ''}`} key={k}><span>{k}</span><b>{String(v)}</b></div>
  ))
  return (
    <div className="aud-details">
      <div className="aud-facts">
        {fact('When', fmtWhen(row.created_at))}
        {fact('Role', ROLE_LABEL[row.user_role] || row.user_role)}
        {fact('Request', row.method && row.path ? `${row.method} ${row.path}` : '', true)}
        {fact('Result', row.status ? `${row.ok ? 'OK' : 'Failed'} (${row.status})` : '')}
        {fact('Target', row.target)}
        {fact('IP address', row.ip)}
        {fact('Device', row.user_agent, true)}
        {fact('File', d.file || (d.files || []).join(', '), true)}
        {fact('Took', d.ms !== undefined ? `${d.ms} ms` : '')}
      </div>
      {body && <pre className="aud-body">{body}</pre>}
    </div>
  )
}

export default function AuditLogs() {
  const [q, setQ] = useState('')
  const [user, setUser] = useState('')
  const [action, setAction] = useState('')
  const [moduleF, setModuleF] = useState('')
  // Date: 1D · 5D · 7D only (the user's call, 2026-12-02) — the log keeps 7 days (older
  // entries are deleted every hour), so a longer range would only show nothing.
  // 1D = today, 5D = today and the 4 days before (IST); 7D = everything kept (no bound).
  const [days, setDays] = useState('7')
  const to = days === '7' ? '' : dayKey(new Date().toISOString())
  const from = days === '7' ? '' : dayKey(new Date(Date.now() - (Number(days) - 1) * 86400000).toISOString())
  const [hideRoutine, setHideRoutine] = useState(true)
  const [page, setPage] = useState(1)
  const [data, setData] = useState(null)
  const [facets, setFacets] = useState({ users: [], actions: [], modules: [] })
  const [err, setErr] = useState('')
  const [loading, setLoading] = useState(false)
  const [open, setOpen] = useState(null)
  const [exporting, setExporting] = useState(false)
  const [drawer, setDrawer] = useState(false)
  const dq = useDebounced(q, 350)
  const seq = useRef(0)

  const params = useCallback(() => {
    const p = {}
    if (dq.trim()) p.q = dq.trim()
    if (user) p.user = user
    if (action) p.action = action
    if (moduleF) p.module = moduleF
    if (from) p.from = from
    if (to) p.to = to
    if (hideRoutine) p.hideRoutine = '1'
    return p
  }, [dq, user, action, moduleF, from, to, hideRoutine])

  const load = useCallback(() => {
    const mine = ++seq.current
    setLoading(true)
    setErr('')
    adminApi.auditLogs({ ...params(), page: String(page), pageSize: String(PAGE_SIZE) })
      .then((d) => { if (mine === seq.current) { setData(d); setOpen(null) } })
      .catch((e) => { if (mine === seq.current) setErr(e?.status === 403 ? 'You do not have access to Audit Logs.' : 'Could not load the audit logs — try Refresh.') })
      .finally(() => { if (mine === seq.current) setLoading(false) })
  }, [params, page])

  useEffect(() => { setPage(1) }, [dq, user, action, moduleF, from, to, hideRoutine])
  useEffect(() => { load() }, [load])
  useEffect(() => { adminApi.auditFacets().then(setFacets).catch(() => {}) }, [])

  const total = data?.total || 0
  const rows = data?.rows || []
  const first = total ? (page - 1) * PAGE_SIZE + 1 : 0
  const last = Math.min(total, page * PAGE_SIZE)
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE))
  const dateOn = Boolean(from || to)
  const filterCount = [user, action, moduleF].filter(Boolean).length + (dateOn ? 1 : 0)

  const exportCsv = async () => {
    setExporting(true)
    try {
      const blob = await adminApi.auditExport(params())
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `audit-logs-${new Date().toISOString().slice(0, 10)}.csv`
      document.body.appendChild(a)
      a.click()
      a.remove()
      setTimeout(() => URL.revokeObjectURL(url), 2000)
    } catch { setErr('Could not export — try again.') }
    setExporting(false)
  }
  const clearFilters = () => { setUser(''); setAction(''); setModuleF(''); setDays('7') }

  // what is switched on, as removable chips (phones; the wide layout shows the controls themselves)
  const chips = []
  if (user) chips.push({ k: 'user', text: facets.users.find((u) => u.value === user)?.label || 'One person', off: () => setUser('') })
  if (action) chips.push({ k: 'action', text: `Action: ${action}`, off: () => setAction('') })
  if (moduleF) chips.push({ k: 'module', text: `Module: ${moduleF}`, off: () => setModuleF('') })
  if (dateOn) chips.push({ k: 'date', text: DAY_LABEL[days], off: () => setDays('7') })

  const badge = (r) => <span className={`aud-badge aud-badge--${r.ok ? r.category : 'failed'}`}>{r.action}</span>
  const toggle = (id) => setOpen((o) => (o === id ? null : id))
  let lastDay = ''

  return (
    <section className="aud">
      <header className="aud-head">
        <div className="aud-headtext">
          <div className="aud-eyebrow">System administration</div>
          <h2 className="aud-title">Audit Logs</h2>
          <p className="aud-sub">
            <span className="aud-sub-long">Who did what, and when — sign-ins, user and permission changes, calls, uploads, exports and more. Kept for the last 7 days.</span>
            <span className="aud-sub-short">Who did what, and when</span>
          </p>
        </div>
        <div className="aud-actions">
          <button type="button" className="aud-btn aud-btn--filter" onClick={() => setDrawer(true)} aria-label="Filter">
            <Svg d={Icon.filter} size={15} /><span>Filter</span>
            {filterCount > 0 && <i className="aud-count-dot">{filterCount}</i>}
          </button>
          <button type="button" className="aud-btn aud-btn--primary aud-btn--export" onClick={exportCsv} disabled={exporting || !total} aria-label="Export CSV">
            <Svg d={Icon.download} size={15} /><span>{exporting ? 'Exporting…' : 'Export CSV'}</span>
          </button>
        </div>
      </header>

      <div className="aud-filters">
        <label className="aud-field aud-field--search">
          <span>Search</span>
          <input type="search" className="aud-input" placeholder="Search a name, action or word…" value={q} onChange={(e) => setQ(e.target.value)} />
        </label>
        <div className="aud-field aud-desk">
          <span>User</span>
          <Select className="aud-input" value={user} onChange={(e) => setUser(e.target.value)}>
            <option value="">Everyone</option>
            {facets.users.map((u) => <option key={u.value} value={u.value}>{u.label}</option>)}
          </Select>
        </div>
        <div className="aud-field aud-desk">
          <span>Action</span>
          <Select className="aud-input" value={action} onChange={(e) => setAction(e.target.value)}>
            <option value="">All actions</option>
            {facets.actions.map((a) => <option key={a} value={a}>{a}</option>)}
          </Select>
        </div>
        <div className="aud-field aud-desk">
          <span>Module</span>
          <Select className="aud-input" value={moduleF} onChange={(e) => setModuleF(e.target.value)}>
            <option value="">All modules</option>
            {facets.modules.map((m) => <option key={m} value={m}>{m}</option>)}
          </Select>
        </div>
        <div className="aud-field aud-desk aud-field--date">
          <span>Date</span>
          <div className="seg-toggle aud-days" role="group" aria-label="Date">
            {['1', '5', '7'].map((d) => (
              <button key={d} type="button" className={`seg-btn${days === d ? ' is-active' : ''}`} aria-pressed={days === d}
                title={DAY_LABEL[d]} onClick={() => setDays(d)}>{d}D</button>
            ))}
          </div>
        </div>
      </div>

      {chips.length > 0 && (
        <div className="aud-chips">
          {chips.map((c) => (
            <button type="button" key={c.k} className="aud-chip" onClick={c.off} aria-label={`Remove filter ${c.text}`}>
              <span>{c.text}</span><Svg d={Icon.x} size={12} />
            </button>
          ))}
          <button type="button" className="aud-chip aud-chip--clear" onClick={clearFilters}>Clear all</button>
        </div>
      )}

      <div className="aud-meta">
        <label className="aud-check">
          <input type="checkbox" checked={hideRoutine} onChange={(e) => setHideRoutine(e.target.checked)} />
          <span className="aud-check-text">
            <b>Hide routine activity</b>
            <em>sign-ins and page opens (failed sign-ins always show)</em>
          </span>
        </label>
        {filterCount > 0 && <button type="button" className="aud-clear aud-desk" onClick={clearFilters}>Clear filters</button>}
        <button type="button" className="aud-btn aud-btn--export-m" onClick={exportCsv} disabled={exporting || !total}>
          <Svg d={Icon.download} size={14} /><span>{exporting ? 'Exporting…' : 'Export'}</span>
        </button>
        <span className="aud-count">{data ? (total ? `Showing ${first}–${last} of ${total.toLocaleString('en-IN')}` : 'Nothing to show') : 'Loading…'}</span>
      </div>

      {err && <div className="aud-err">{err}</div>}

      <div className={`aud-table ${loading ? 'is-loading' : ''}`}>
        <div className="aud-row aud-row--head" role="row">
          <span>Date/Time</span><span>User</span><span>Action</span><span>Module</span><span>Description</span>
        </div>
        {data && rows.length === 0 && !err && (
          <div className="aud-empty">
            <b>No activity found</b>
            <span>{filterCount || q ? 'Try removing a filter or searching for something else.' : 'Nothing has been recorded yet.'}</span>
          </div>
        )}
        {rows.map((r) => {
          const dk = dayKey(r.created_at)
          const head = dk !== lastDay ? <div className="aud-day" key={`day-${dk}`}>{dayLabel(dk)}</div> : null
          lastDay = dk
          const grp = roleGroup(r.user_role)
          return (
            <Fragment key={r.id}>
              {head}
              <div className={`aud-entry aud-entry--${r.ok ? r.category : 'failed'} ${open === r.id ? 'is-open' : ''} ${r.ok ? '' : 'is-failed'}`}>
                <div className="aud-row" role="row" tabIndex={0} onClick={() => toggle(r.id)}
                  onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(r.id) } }}>
                  <span className={`aud-avatar aud-av--${grp}`} aria-hidden="true">{initialsOf(r.user_name, r.user_role)}</span>
                  <span className="aud-when">{fmtWhen(r.created_at)}</span>
                  <span className="aud-user">
                    <b>{r.user_name || '—'}</b>
                    <em className="aud-role">{ROLE_LABEL[r.user_role] || ''}</em>
                  </span>
                  <span className="aud-time">{timeOf(r.created_at)}<Svg d={Icon.chev} size={13} /></span>
                  <span className="aud-act">{badge(r)}</span>
                  <span className="aud-mod">{r.module || '—'}</span>
                  <span className="aud-desc">{r.description || '—'}</span>
                </div>
                {open === r.id && <Details row={r} />}
              </div>
            </Fragment>
          )
        })}
      </div>

      {total > PAGE_SIZE && (
        <Pager page={page} pages={pages} busy={loading} onPage={(n) => { setPage(n); window.scrollTo({ top: 0 }) }}
          info={<>{((page - 1) * PAGE_SIZE + 1).toLocaleString('en-IN')}–{Math.min(page * PAGE_SIZE, total).toLocaleString('en-IN')} of {total.toLocaleString('en-IN')}</>} />
      )}

      <PhoneFilterDrawer open={drawer} onClose={() => setDrawer(false)}
        topics={[
          { id: 'user', label: 'User', kind: 'radio', value: user, defaultValue: '', allLabel: 'Everyone',
            options: [{ value: '', label: 'Everyone' }, ...facets.users.map((u) => ({ value: u.value, label: u.label }))] },
          { id: 'action', label: 'Action', kind: 'radio', value: action, defaultValue: '', allLabel: 'All actions',
            options: [{ value: '', label: 'All actions' }, ...facets.actions.map((a) => ({ value: a, label: a }))] },
          { id: 'module', label: 'Module', kind: 'radio', value: moduleF, defaultValue: '', allLabel: 'All modules',
            options: [{ value: '', label: 'All modules' }, ...facets.modules.map((m) => ({ value: m, label: m }))] },
          { id: 'date', label: 'Date', kind: 'radio', value: days, defaultValue: '7', allLabel: DAY_LABEL['7'],
            options: ['1', '5', '7'].map((d) => ({ value: d, label: DAY_LABEL[d] })) },
        ]}
        onApply={(d) => { setUser(d.user); setAction(d.action); setModuleF(d.module); setDays(d.date || '7') }} />
    </section>
  )
}
