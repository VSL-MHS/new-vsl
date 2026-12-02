// Operations (the user's call, 2026-11-20): every converted (paid) student with
// their batch (typed by Ops — the CRM has none), health coach, level and TagMango
// course progress. "Today" = course % gained since the last earlier day's
// snapshot; the 14-day bars are the same per day; the student panel goes down to
// each video (chapter).
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { adminApi } from '../adminApi.js'
import Loader from '../Loader.jsx'
import { Drawer, Kpi, Pill, Prog, SyncBar, ago, dDate, dDateTime, inr, istDay, lastDays, levelLabel, useTmSync } from './tmShared.jsx'

const NO_BATCH = '__none__'
const PAGE = 50   // Students rows per server page
const STATUS = {
  refunded: ['bad', 'Refunded'],
  frozen: ['warn', 'Frozen'],
  today: ['ok', 'Watched today'],
  new: ['info', 'Just joined'],
  on: ['grey', 'On course'],
  behind: ['warn', 'Falling behind'],
  notstarted: ['bad', 'Not started'],
  done: ['ok', 'Completed'],
  noacc: ['bad', 'Not on TagMango'],
  waiting: ['grey', 'Not checked yet'],
}
function statusOf(r, today) {
  // SMS CRM's state comes first: a refunded or frozen student is not "behind".
  if (r.refunded) return 'refunded'
  if (r.frozen) return 'frozen'
  if (!r.tm_user_id) return r.looked_up_at ? 'noacc' : 'waiting'
  if (!r.synced_at) return 'waiting'
  if (!r.started) return Date.now() - new Date(r.conv_at) < 3 * 86400000 ? 'new' : 'notstarted'
  if (Number(r.daily?.[today]) > 0) return 'today'
  if (r.enrolled && r.completed >= r.started && r.avg_pct >= 100) return 'done'
  // Paid in the last 3 days and nothing watched since → still settling in, not behind.
  const sincePaid = Date.now() - new Date(r.conv_at)
  const watchedSincePaid = r.last_activity && new Date(r.last_activity) >= new Date(r.conv_at)
  if (sincePaid < 3 * 86400000 && !watchedSincePaid) return 'new'
  if (!r.last_activity || Date.now() - new Date(r.last_activity) > 3 * 86400000) return 'behind'
  return 'on'
}

// Two sidebar sub-pages (the user's call, 2026-11-23): `view` 'board' = the cards
// + batches, 'students' = batches + filters + the student table. One component for
// both, so the data and filters carry across; a card on the Board opens Students
// with that filter on (onView).
export default function OperationsPage({ view = 'board', onView = () => {} }) {
  const [data, setData] = useState(null)
  const [err, setErr] = useState('')
  const [batch, setBatch] = useState('all')
  const [coach, setCoach] = useState('')
  const [level, setLevel] = useState('')
  const [stat, setStat] = useState('')
  const [q, setQ] = useState('')
  const [open, setOpen] = useState(null)
  const board = view !== 'students'

  // Board: every student (the cards count them all) — loaded when the Board is opened.
  const load = useCallback(() => adminApi.operations().then((d) => { setData(d); setErr('') }).catch((e) => setErr(e.message)), [])
  useEffect(() => { if (board && !data) load() }, [board]) // eslint-disable-line react-hooks/exhaustive-deps

  // Students: one page of 50 from the server (2026-11-23). Filters, search and the
  // status rule run there; a filter change goes back to page 1; typing waits 300 ms;
  // a slow older reply never overwrites a newer one.
  const [page, setPage] = useState(1)
  const [pd, setPd] = useState(null)
  const seq = useRef(0)
  const fkey = JSON.stringify([batch, coach, level, stat, q.trim()])
  useEffect(() => { setPage(1) }, [fkey])
  const loadPage = useCallback(() => {
    const my = ++seq.current
    return adminApi.operationsPage({ limit: PAGE, offset: (page - 1) * PAGE, batch, coach, level, stat, q: q.trim() })
      .then((d) => { if (my === seq.current) { setPd(d); setErr('') } })
      .catch((e) => { if (my === seq.current) setErr(e.message) })
  }, [page, fkey]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (board) return undefined
    const t = setTimeout(loadPage, q.trim() ? 300 : 0)
    return () => clearTimeout(t)
  }, [board, loadPage]) // eslint-disable-line react-hooks/exhaustive-deps
  // After a TagMango sync, reload whatever is open (Board data is re-read next visit).
  const after = useRef(null)
  after.current = () => { if (board) load(); else { setData(null); loadPage() } }
  const onSynced = useCallback(() => after.current(), [])
  const sync = useTmSync(onSynced)

  const today = data?.today || istDay()
  const sToday = pd?.today || istDay()
  const days = useMemo(() => lastDays(14, board ? today : sToday), [board, today, sToday])
  const rows = useMemo(() => (data?.rows || []).map((r) => ({ ...r, st: statusOf(r, today), gainToday: Number(r.daily?.[today]) || 0 })), [data, today])
  const batches = useMemo(() => {
    const m = new Map()
    for (const r of rows) { const k = r.batch || NO_BATCH; const b = m.get(k) || { n: 0, sum: 0, cnt: 0, no: r.batch_number ?? -1 }; b.n++; if (r.avg_pct != null) { b.sum += r.avg_pct; b.cnt++ } m.set(k, b) }
    // Newest SMS batch first; students not in SMS yet last.
    return [...m.entries()].sort((a, b) => (a[0] === NO_BATCH) - (b[0] === NO_BATCH) || b[1].no - a[1].no || a[0].localeCompare(b[0]))
  }, [rows])
  const inBatch = useMemo(() => rows.filter((r) => batch === 'all' || (r.batch || NO_BATCH) === batch), [rows, batch])

  const k = useMemo(() => {
    const on = inBatch.filter((r) => r.tm_user_id)
    const avgs = on.map((r) => r.avg_pct).filter((v) => v != null)
    const c = (st) => inBatch.filter((r) => r.st === st).length
    const notInSms = inBatch.filter((r) => !r.in_sms).length
    return { notInSms, refunded: c('refunded'), frozen: c('frozen'), students: inBatch.length, on: on.length, today: c('today'), behind: c('behind'), notstarted: c('notstarted'),
      noacc: c('noacc'), avg: avgs.length ? Math.round(avgs.reduce((a, b) => a + b, 0) / avgs.length) : null,
      todayGain: on.length ? on.reduce((a, r) => a + r.gainToday, 0) / on.length : 0 }
  }, [inBatch])

  // On the Board a card is a shortcut: set its filter and open Students.
  // Students view reads the server's page; the Board reads the full list above.
  const sBatches = pd?.batches || []
  const sCoaches = pd?.coaches || []
  const pages = Math.max(1, Math.ceil((pd?.total || 0) / PAGE))
  const statFilter = (s) => { if (board) { setStat(s); onView('students') } else setStat((v) => (v === s ? '' : s)) }
  const allFilter = () => { setStat(''); if (board) onView('students') }
  const noSmsFilter = () => { if (board) { setBatch(NO_BATCH); onView('students') } else setBatch(batch === NO_BATCH ? 'all' : NO_BATCH) }

  return (
    <section className="adm-panel adm-panel--bare tmp-page">
      <div className="tmp-head">
        <div>
          <h1 className="adm-h1">{board ? 'Operation Board' : 'Students'}</h1>
          <div className="tmp-sub">{board ? 'Every paid student at a glance — click a card to see those students.' : 'Every paid student — SMS CRM batch and health coach, and TagMango course progress.'}</div>
        </div>
        <SyncBar sync={sync} />
      </div>

      {err && <p className="tmp-err" role="alert">{err}</p>}
      {(board ? !data : !pd) ? (!err && <Loader />) : (<>
        {board && <div className="tmp-kpis">
          <Kpi label="Students" tone="lav" value={k.students} note={`${k.on} found on TagMango`} on={!board && stat === ''} onClick={allFilter} />
          <Kpi label="Watched today" value={k.today} tone="ok" on={!board && stat === 'today'} onClick={() => statFilter('today')}
            note={k.on ? `${Math.round((k.today / k.on) * 100)}% of students on TagMango` : '—'} />
          <Kpi label="Average course %" tone="blue" value={k.avg == null ? '—' : `${k.avg}%`} note={`+${k.todayGain.toFixed(1)}% per student today`} />
          <Kpi label="Falling behind" value={k.behind} tone="warn" on={!board && stat === 'behind'} onClick={() => statFilter('behind')} note="no watching for 3+ days" />
          <Kpi label="Not started" value={k.notstarted} tone="bad" on={!board && stat === 'notstarted'} onClick={() => statFilter('notstarted')} note="on TagMango, 0% on every course" />
          <Kpi label="Not on TagMango" value={k.noacc} tone="aqua" on={!board && stat === 'noacc'} onClick={() => statFilter('noacc')} note="no account for this phone or email" />
          <Kpi label="Refunded" value={k.refunded} tone="rose" on={!board && stat === 'refunded'} onClick={() => statFilter('refunded')} note="refund recorded in SMS CRM" />
          <Kpi label="Frozen" value={k.frozen} tone="apr" on={!board && stat === 'frozen'} onClick={() => statFilter('frozen')} note="course paused in SMS CRM" />
          <Kpi label="Not in SMS CRM" value={k.notInSms} tone="lav" on={!board && batch === NO_BATCH} onClick={noSmsFilter} note="no SMS record for any of their numbers" />
        </div>}

        <div className="tmp-batches">
          <button type="button" className={`tmp-batch ${batch === 'all' ? 'is-on' : ''}`} onClick={() => setBatch('all')}><b>All batches</b><span>{board ? rows.length : (pd?.all ?? 0)} students</span></button>
          {(board ? batches.map(([b, v]) => ({ batch: b, n: v.n, avg: v.cnt ? Math.round(v.sum / v.cnt) : null })) : sBatches).map((t) => (
            <button key={t.batch} type="button" className={`tmp-batch ${batch === t.batch ? 'is-on' : ''}`} onClick={() => setBatch(t.batch)}>
              <b>{t.batch === NO_BATCH ? 'Not in SMS yet' : t.batch}</b><span>{t.n} students{t.avg != null ? ` · avg ${t.avg}%` : ''}</span>
            </button>
          ))}
        </div>

        {!board && <div className="tmp-card">
          <div className="tmp-bar">
            <div className="tmp-filters">
              <select className="tmp-select" value={coach} onChange={(e) => setCoach(e.target.value)}>
                <option value="">All coaches</option>{sCoaches.map((c) => <option key={c}>{c}</option>)}
              </select>
              <select className="tmp-select" value={level} onChange={(e) => setLevel(e.target.value)}>
                <option value="">All levels</option><option value="level 1">L1</option><option value="level 2">L2</option><option value="level 1 & 2">L1 &amp; L2</option>
              </select>
              <select className="tmp-select" value={stat} onChange={(e) => setStat(e.target.value)}>
                <option value="">All status</option>{Object.entries(STATUS).map(([id, [, l]]) => <option key={id} value={id}>{l}</option>)}
              </select>
            </div>
            <input type="search" className="tmp-input" placeholder="Search name or phone" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          <div className="tmp-tw">
            <table className="tmp-table">
              <thead><tr>
                <th>Student</th><th>Batch</th><th>Health coach</th><th>Level</th><th>Courses</th><th>Average course %</th>
                <th>Today</th><th>Last 14 days</th><th>Last watched</th><th>Status</th>
              </tr></thead>
              <tbody>
                {(pd?.rows || []).map((r) => {
                  const series = days.map((d) => Number(r.daily?.[d]) || 0)
                  const mx = Math.max(...series, 1)
                  const [tone, label] = STATUS[r.st] || STATUS.waiting
                  const gainToday = Number(r.daily?.[sToday]) || 0
                  return (
                    <tr key={r.tail} className="tmp-row" onClick={() => setOpen(r.tail)}>
                      <td><div className="tmp-name">{r.name || '—'}</div><div className="tmp-phone">{r.phone}</div></td>
                      <td>{r.batch ? <span className="tmp-chip">{r.batch}</span> : <span className="tmp-muted">—</span>}</td>
                      <td>{r.coach || <span className="tmp-muted">{r.in_sms ? 'Not assigned yet' : '—'}</span>}</td>
                      <td>{levelLabel(r.level)}</td>
                      <td>{r.enrolled ? `${r.started} of ${r.enrolled} started` : <span className="tmp-muted">—</span>}</td>
                      <td><Prog value={r.avg_pct ?? (r.tm_user_id && r.enrolled ? 0 : null)} /></td>
                      <td>{gainToday ? <span className="tmp-up">+{gainToday}%</span> : <span className="tmp-muted">0%</span>}</td>
                      <td><div className="tmp-spark" title="Course % gained each day">{series.map((v, i) => <i key={i} className={v ? '' : 'is-zero'} style={{ height: `${(v / mx) * 100}%` }} />)}</div></td>
                      <td>{r.last_activity ? ago(r.last_activity) : <span className="tmp-muted">—</span>}</td>
                      <td><Pill tone={tone}>{label}</Pill></td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
            {!pd?.total && <div className="tmp-empty">No students match.</div>}
          </div>
          <div className="tmp-foot">
            <span>{pd?.total ? `${((page - 1) * PAGE + 1).toLocaleString('en-IN')}–${Math.min(page * PAGE, pd.total).toLocaleString('en-IN')} of ${pd.total.toLocaleString('en-IN')}` : '0 students'}</span>
            {pages > 1 && (
              <span className="tmp-pager">
                <button type="button" className="tmp-btn" disabled={page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))}>← Prev</button>
                <b>Page {page} / {pages}</b>
                <button type="button" className="tmp-btn" disabled={page >= pages} onClick={() => setPage((p) => Math.min(pages, p + 1))}>Next →</button>
              </span>
            )}
            <span>Batch and health coach from SMS CRM · daily watching counts from the first sync day onwards</span>
          </div>
        </div>}
      </>)}

      {open && <StudentDrawer tail={open} today={board ? today : sToday} onClose={() => setOpen(null)} />}
    </section>
  )
}

function StudentDrawer({ tail, today, onClose }) {
  const [d, setD] = useState(null)
  const [err, setErr] = useState('')
  const [openCourse, setOpenCourse] = useState(null)
  useEffect(() => {
    adminApi.opsStudent(tail).then((x) => setD(x)).catch((e) => setErr(e.message))
  }, [tail])
  const days = useMemo(() => lastDays(14, today), [today])
  const perDay = useMemo(() => {
    const m = {}
    for (const r of d?.daily || []) m[r.day] = (m[r.day] || 0) + r.gained
    return days.map((x) => Math.round((m[x] || 0) * 10) / 10)
  }, [d, days])
  const chToday = useMemo(() => new Map((d?.chapterDays || []).filter((c) => c.day === today).map((c) => [c.chapter_id, c.gained])), [d, today])
  const l = d?.lead
  const mx = Math.max(...perDay, 1)
  const hours = (s) => (s ? `${Math.floor(s / 3600)}h ${Math.round((s % 3600) / 60)}m` : '—')
  return (
    <Drawer title={l?.name || 'Student'} sub={l ? `${l.phone} · ${levelLabel(l.level)} · paid ${dDate(l.conv_at)}` : ''} onClose={onClose}>
      {err && <p className="tmp-err">{err}</p>}
      {!d ? (!err && <Loader />) : (<>
        <StudentStatus l={l} />
        <div className="tmp-sec">
          <h3>Sale in our CRM</h3>
          <div className="tmp-kv">
            <div>Level<b>{levelLabel(l.level)}</b></div>
            <div>Paid on<b>{dDate(l.conv_at)}</b></div>
            <div>Amount paid<b>{inr(l.amount)}</b></div>
            {Number(String(l.course_amount || '').replace(/[^0-9.]/g, '')) > 0 && <div>Course amount<b>{inr(String(l.course_amount).replace(/[^0-9.]/g, ''))}</b></div>}
            <div>Payment mode<b>{l.mode || '—'}{l.emi ? ` · ${l.emi}` : ''}</b></div>
            <div>Sold by (sales coach)<b>{l.sales_coach || '—'}</b></div>
            {l.conv_pending && <div>Approval<b>Waiting for admin approval</b></div>}
          </div>
          {(d.payEntries || []).length > 1 && <div className="tmp-list">{d.payEntries.map((p, i) => (
            <div key={i} className="tmp-li"><i className="is-ok" /><div><b>Payment {i + 1} · {inr(p.amount)}</b><small>{p.date || '—'}</small></div></div>))}</div>}
        </div>
        <div className="tmp-sec">
          <h3>Payments in SMS CRM ({(d.smsPays || []).length})</h3>
          {(d.smsPays || []).length ? <div className="tmp-list">{d.smsPays.map((p, i) => (
            <div key={i} className="tmp-li"><i className={p.refund || /refund/i.test(p.status || '') ? 'is-bad' : p.status === 'Verified' ? 'is-ok' : ''} /><div>
              <b>{inr(p.amount)} · {p.kind}{p.no > 1 ? ` instalment ${p.no}` : ''} · {p.mode || 'mode not given'}</b>
              <small>{dDate(p.date)} · {p.status || '—'}{p.by ? ` by ${p.by}` : ''}{p.utr ? ` · UTR ${p.utr}` : ''}{p.refund ? ` · refund ${p.refund}` : ''}</small></div></div>))}</div>
            : <div className="tmp-note">{l.in_sms ? 'No payment recorded in SMS CRM yet.' : 'Not in SMS CRM.'}</div>}
        </div>
        <div className="tmp-sec">
          <h3>SMS CRM</h3>
          {l.in_sms ? (() => { const x = l.sms_detail || {}; const o = x.l2_onboarding; return (<>
            <div className="tmp-kv">
              <div>Batch<b>{l.batch || '—'}</b></div>
              <div>Health coach<b>{l.coach || 'Not assigned yet'}</b></div>
              <div>Team leader<b>{l.coach_tl || '—'}</b></div>
              <div>Track<b>{l.track || '—'}{l.l1_coach ? ` · L1 coach ${l.l1_coach}` : ''}</b></div>
              <div>Course<b>{l.sms_course || '—'}</b></div>
              <div>Coach assigned on<b>{dDate(l.hc_assigned_at)}</b></div>
              <div>Onboarding<b>{x.onboarding_status || '—'}</b></div>
              <div>Intro call<b>{x.intro_call || '—'}</b></div>
              <div>2nd call<b>{x.second_call || '—'}</b></div>
              <div>WhatsApp group<b>{x.whatsapp_group || '—'}{x.community ? ` · community ${x.community}` : ''}</b></div>
              {x.kit && <div>Kit<b>{x.kit}</b></div>}
              {x.l2_stage && <div>L2 stage<b>{x.l2_stage}</b></div>}
              <div>Payment (SMS)<b>{[x.payment_source, x.payment_amount && inr(String(x.payment_amount).replace(/[^0-9.]/g, '')), x.payment_date && dDate(x.payment_date)].filter(Boolean).join(' · ') || '—'}</b></div>
              {x.sales_done_by && <div>Sales done by (SMS)<b>{x.sales_done_by}</b></div>}
            </div>
            {o && <><h4 className="tmp-h4">L2 onboarding</h4><div className="tmp-kv">
              <div>Status<b>{o.status || '—'}</b></div>
              <div>L2 batch<b>{o.l2_batch || '—'}</b></div>
              <div>Payment<b>{[o.payment_type, o.payment_amount && inr(String(o.payment_amount).replace(/[^0-9.]/g, '')), o.payment_status].filter(Boolean).join(' · ') || '—'}</b></div>
              {o.caller && <div>Onboarding caller<b>{o.caller}</b></div>}
              {o.call_remark && <div>Last remark<b>{o.call_remark}</b></div>}
              {o.escalation && <div>Escalated<b>{o.escalation}</b></div>}
            </div></>}
            {l.matched_via && l.matched_via !== 'phone' && <p className="tmp-note">Found in SMS by their {l.matched_via}, not the phone in our CRM.</p>}
            <p className="tmp-note">SMS CRM read {ago(l.sms_synced_at)} (every 10 minutes).</p>
          </>) })() : <div className="tmp-note">Not found in SMS CRM under any of this student’s numbers.</div>}
        </div>
        <div className="tmp-sec">
          <h3>Course % since August (SMS CRM uploads)</h3>
          <SmsHistory rows={d.smsHistory || []} />
        </div>
        <div className="tmp-sec">
          <h3>TagMango</h3>
          <div className="tmp-kv">
            <div>TagMango<b>{l.tm_user_id ? `${l.courses_completed ?? 0} of ${l.courses_enrolled ?? 0} courses done` : 'Not found'}</b></div>
            <div>Last login<b>{dDateTime(l.last_login_at)}</b></div>
            <div>Total watch time<b>{hours(l.watch_seconds)}</b></div>
          </div>
        </div>
        <div className="tmp-sec">
          <h3>Daily watching · last 14 days (course % gained)</h3>
          <div className="tmp-days">{perDay.map((v, i) => (
            <div key={days[i]} title={`${days[i]}: +${v}%`}><i className={v ? '' : 'is-zero'} style={{ height: `${Math.max((v / mx) * 100, 3)}%` }} /><small>{Number(days[i].slice(8))}</small></div>
          ))}</div>
        </div>
        <div className="tmp-sec">
          <h3>Courses on TagMango ({d.courses.length})</h3>
          {d.courses.length ? <div className="tmp-list">{d.courses.map((c) => (
            <div key={c.course_id} className="tmp-course">
              <button type="button" onClick={() => setOpenCourse(openCourse === c.course_id ? null : c.course_id)} aria-expanded={openCourse === c.course_id}>
                <div><div className="tmp-course__t">{c.course_title}</div>
                  <div className="tmp-course__s">{c.last_activity_at ? `last watched ${ago(c.last_activity_at)}` : 'not opened'}{c.chapters.length ? ` · ${c.chapters.length} videos` : ''}</div></div>
                <Prog value={c.pct} />
              </button>
              {openCourse === c.course_id && (
                <div className="tmp-chaps">{c.chapters.map((ch) => (
                  <div key={ch.chapter_id} className="tmp-chap">
                    <div className="tmp-chap__n" title={ch.chapter_title}>{ch.chapter_title}
                      <span className="tmp-chap__m">{ch.module_title}{chToday.get(ch.chapter_id) ? ` · +${Math.round(chToday.get(ch.chapter_id))}% today` : ''}</span></div>
                    <Prog value={ch.pct} />
                  </div>))}
                {!c.chapters.length && <div className="tmp-note">No videos listed.</div>}</div>
              )}
            </div>))}</div>
            : <div className="tmp-note">{l.tm_user_id ? 'No courses yet.' : 'Not found on TagMango.'}</div>}
        </div>
        <div className="tmp-sec">
          <h3>Course access</h3>
          {d.subs.length ? <div className="tmp-list">{d.subs.map((s, i) => (
            <div key={i} className="tmp-li"><i className={s.active ? 'is-ok' : ''} /><div><b>{s.title || 'Product'}</b><small>{s.status} · since {dDate(s.since)}</small></div></div>))}</div>
            : <div className="tmp-note">None.</div>}
        </div>
        <div className="tmp-sec">
          <h3>Payments on TagMango</h3>
          {d.txns.length ? <div className="tmp-list">{d.txns.map((t, i) => (
            <div key={i} className="tmp-li"><i className={t.status === 'completed' && !t.refunded ? 'is-ok' : 'is-bad'} /><div>
              <b>₹{Math.round(t.amount || 0).toLocaleString('en-IN')} · {t.title || 'Payment'}</b><small>{dDateTime(t.at)} · {t.refunded ? 'refunded' : t.status}</small></div></div>))}</div>
            : <div className="tmp-note">None.</div>}
        </div>
      </>)}
    </Drawer>
  )
}

// Where the student stands NOW (the user's ask, 2026-11-24): a refund from either CRM
// first, then a freeze, then SMS CRM's current onboarding state — with every mark that
// led there, so nobody has to guess which SMS screen said "refund".
function StudentStatus({ l }) {
  const x = l.sms_detail || {}
  const crm = l.crm_refund || null
  const req = l.crm_refund_req || null
  let tone = 'ok', label, why = []
  if (l.refunded) {
    tone = 'bad'; label = 'Refunded'
    if (crm) why.push(`Our CRM: refund ${inr(crm.amount)} on ${dDate(crm.date)}${crm.reason ? ` — ${crm.reason}` : ''} (approved)`)
    if (l.refund_reason) why.push(`SMS CRM: ${l.refund_reason}`)
  } else if (l.frozen) {
    tone = 'warn'; label = 'Frozen'
    why.push(`SMS CRM: ${l.freeze_reason || 'frozen'}${l.freeze_date ? ` since ${dDate(l.freeze_date)}` : ''}${x.unfreeze_date ? ` · restarts ${dDate(x.unfreeze_date)}` : ''}`)
  } else if (!l.in_sms) {
    tone = 'grey'; label = 'Not in SMS CRM yet'
    why.push('Paid in our CRM, but SMS CRM has no student with any of these numbers.')
  } else {
    label = x.onboarding_status ? `Active · ${x.onboarding_status}` : 'Active'
    const bits = [x.intro_call && `intro call ${x.intro_call.toLowerCase()}`, x.second_call && `2nd call ${x.second_call.toLowerCase()}`,
      x.whatsapp_group && `WhatsApp group ${x.whatsapp_group.toLowerCase()}`, x.l2_onboarding?.status && `L2 onboarding ${x.l2_onboarding.status.toLowerCase()}`].filter(Boolean)
    if (bits.length) why.push(bits.join(' · '))
    if (x.whatsapp_group === 'Left' || x.whatsapp_group === 'Removed') { tone = 'warn'; why.push('Not in the WhatsApp group any more.') }
  }
  if (req) why.push(`Refund requested in our CRM: ${inr(req.amount)} on ${dDate(req.date)} — waiting for approval`)
  return (
    <div className="tmp-sec">
      <h3>Current status</h3>
      <div className="tmp-kv"><div>Status<b><Pill tone={tone}>{label}</Pill></b></div></div>
      {why.map((w, i) => <p key={i} className="tmp-note">{w}</p>)}
    </div>
  )
}

// SMS CRM's course-% uploads since 1 Aug: one line per course on a shared date axis.
// Uploads are not daily, so only the upload days are dots; the line joins them.
function SmsHistory({ rows }) {
  const courses = useMemo(() => {
    const m = new Map()
    for (const r of rows) (m.get(r.course) || m.set(r.course, []).get(r.course)).push(r)
    return [...m.entries()]
  }, [rows])
  if (!courses.length) return <div className="tmp-note">No course-% uploads in SMS CRM for this student.</div>
  // Axis = this student's first upload → today (a November student isn't squeezed to the edge).
  const first = rows.reduce((m, r) => (r.day < m ? r.day : m), rows[0]?.day || '2026-08-01')
  const t0 = Date.parse(first) - 86400000; const t1 = Math.max(Date.now(), t0 + 7 * 86400000)
  const x = (d) => 4 + ((Date.parse(d) - t0) / (t1 - t0)) * 292
  const y = (p) => 46 - (Math.max(0, Math.min(100, p)) / 100) * 42
  return (
    <div className="tmp-list">
      {courses.map(([course, pts]) => {
        const last = pts[pts.length - 1]
        return (
          <div key={course} className="tmp-hist">
            <div className="tmp-hist__h"><b title={course}>{course}</b>
              <span>{Math.round(pts[0].pct)}% on {dDate(pts[0].day)} → <b>{Math.round(last.pct)}%</b> on {dDate(last.day)} · {pts.length} uploads</span></div>
            <svg viewBox="0 0 300 50" className="tmp-hist__svg" role="img" aria-label={`${course}: ${Math.round(last.pct)}% on ${last.day}`}>
              <line x1="4" x2="296" y1="46" y2="46" className="tmp-hist__axis" />
              <polyline points={pts.map((p) => `${x(p.day)},${y(p.pct)}`).join(' ')} className="tmp-hist__line" />
              {pts.map((p) => <circle key={p.day} cx={x(p.day)} cy={y(p.pct)} r="1.8" className="tmp-hist__dot"><title>{`${p.day}: ${Math.round(p.pct)}%`}</title></circle>)}
            </svg>
            <div className="tmp-hist__x"><span>{dDate(first)}</span><span>Today</span></div>
          </div>
        )
      })}
    </div>
  )
}
