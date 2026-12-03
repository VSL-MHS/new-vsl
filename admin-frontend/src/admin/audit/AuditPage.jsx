// Sales → Audit (the user's call, 2026-11-25).
//
//   Setter        every setter call with a recording → "Call audit" opens the call:
//                 a WhatsApp-style voice note on top, Transcript / Audit result tabs
//                 under it, and the lead's history (what the setter and the coach
//                 picked in their forms) on the right.
//   Health Coach  every coach 1:1 video → opens a YouTube-style view: the video top
//                 left, Transcript / Audit tabs under it, the same history on the right.
//
// The Audit tabs are blank on purpose — the user will say what goes there.
// Server: routes/call-audit.js (read-only).
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { adminApi } from '../adminApi.js'
import { RecPlay } from '../Admin.jsx'
import Pager from '../Pager.jsx'
import './audit.css'

const fmtWhen = (v) => {
  if (!v) return '—'
  const d = new Date(v)
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })
}
const fmtDay = (v) => {
  if (!v) return ''
  const d = new Date(v)
  return Number.isNaN(d.getTime()) ? String(v) : d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })
}
const clock = (sec) => {
  const s = Math.max(0, Math.round(Number(sec) || 0))
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60
  return `${h ? `${h}:${String(m).padStart(2, '0')}` : m}:${String(r).padStart(2, '0')}`
}
const words = (k) => String(k).replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())
const TAG_CLS = { Converted: 'is-ok', 'Not converted': 'is-no', 'Follow up': 'is-wait', 'No show': 'is-no' }

// ---------------------------------------------------------------- list views
const AUD_PAGE = 50
// Numbered pages (Pager, the user's call, 2026-12-02 — was "Show more"): each page is
// its own request of AUD_PAGE rows; a new search goes back to page 1.
function useList(load) {
  const [q, setQ] = useState('')
  const [page, setPage] = useState(1)
  const [rows, setRows] = useState(null)
  const [total, setTotal] = useState(0)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  useEffect(() => { setPage(1) }, [q])
  useEffect(() => {
    let live = true
    setErr(''); setBusy(true)
    if (page === 1) setRows(null)
    const t = setTimeout(() => {
      load({ q: q.trim(), offset: (page - 1) * AUD_PAGE, limit: AUD_PAGE })
        .then((d) => { if (live) { setRows(d?.rows || []); setTotal(Number(d?.total) || 0) } })
        .catch((e) => { if (live) { setRows([]); setErr(e.message || 'Could not load.') } })
        .finally(() => { if (live) setBusy(false) })
    }, q && page === 1 ? 300 : 0)
    return () => { live = false; clearTimeout(t) }
  }, [q, page, load])
  return { q, setQ, rows, total, busy, err, page, setPage }
}

function ListShell({ list, placeholder, head, children, empty, noun = ['recording', 'recordings'] }) {
  const { q, setQ, rows, total, busy, err, page, setPage } = list
  return (
    // Same pieces as Call Records (cc-search-row / cc-table) so it looks like the app.
    <div className="aud-list">
      <div className="cc-search-row">
        <input type="search" className="cc-search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={placeholder} />
        <span className="cc-count">{rows ? `${total.toLocaleString('en-IN')} ${total === 1 ? noun[0] : noun[1]}` : 'Loading…'}</span>
      </div>
      {err && <p className="reg-error">{err}</p>}
      <div className="cc-table-wrap">
        <table className="cc-table aud-table">
          <thead><tr>{head.map((h, i) => <th key={i}>{h}</th>)}</tr></thead>
          <tbody>
            {rows === null ? <tr><td colSpan={head.length} className="adm-empty">Loading…</td></tr>
              : rows.length === 0 ? <tr><td colSpan={head.length} className="adm-empty">{empty}</td></tr>
                : children}
          </tbody>
        </table>
      </div>
      {rows && total > AUD_PAGE && (
        <Pager page={page} pages={Math.ceil(total / AUD_PAGE)} busy={busy} onPage={(n) => { setPage(n); window.scrollTo({ top: 0 }) }}
          info={<>{((page - 1) * AUD_PAGE + 1).toLocaleString('en-IN')}–{Math.min(page * AUD_PAGE, total).toLocaleString('en-IN')} of {total.toLocaleString('en-IN')}</>} />
      )}
    </div>
  )
}

function SetterList({ onOpen }) {
  const load = useCallback((a) => adminApi.auditSetterCalls(a), [])
  const list = useList(load)
  return (
    <ListShell list={list} placeholder="Search setter, lead or phone" empty="No call recordings found."
      head={['Setter', 'Lead', 'Phone', 'Call recording', '']}>
      {(list.rows || []).map((r) => (
        <tr key={r.id}>
          <td><b>{r.setter_name || '—'}</b><div className="aud-muted">{fmtWhen(r.at)} · {r.direction === 'in' ? 'Incoming' : 'Outgoing'}</div></td>
          <td>{r.lead_name || <span className="aud-muted">Not a lead</span>}</td>
          <td className="aud-ph">{r.phone}</td>
          <td className="aud-rec">{r.url ? <RecPlay url={r.url} knownDur={Number(r.secs) || 0} /> : <span className="adm-dash">—</span>}</td>
          <td className="aud-act"><button type="button" className="adm-btn adm-btn-ghost" onClick={() => onOpen(r.id)}>Call audit</button></td>
        </tr>
      ))}
    </ListShell>
  )
}
function HcList({ onOpen }) {
  const load = useCallback((a) => adminApi.auditHcVideos(a), [])
  const list = useList(load)
  return (
    <ListShell list={list} placeholder="Search lead, coach or phone" empty="No consultation videos yet." noun={['video', 'videos']}
      head={['Lead', 'Phone', 'Result', 'Consultation video']}>
      {(list.rows || []).map((r) => (
        <tr key={r.id}>
          <td><b>{r.lead_name || '—'}</b></td>
          <td className="aud-ph">{r.phone}</td>
          <td>{r.tag ? <span className={`aud-tag ${TAG_CLS[r.tag] || ''}`}>{r.tag}</span> : <span className="aud-muted">No result yet</span>}</td>
          <td>
            <button type="button" className="aud-video-btn" onClick={() => onOpen(r.id)}>
              <span className="aud-thumb"><PlayIcon /></span>
              <span><b>{r.coach_name || 'Coach'}</b><span className="aud-muted">{fmtWhen(r.at)}{r.end_at && r.at ? ` · ${clock((new Date(r.end_at) - new Date(r.at)) / 1000)}` : ''}</span></span>
            </button>
          </td>
        </tr>
      ))}
    </ListShell>
  )
}

// ---------------------------------------------------------------- the players
const PlayIcon = () => <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path fill="currentColor" d="M8 5.5v13l11-6.5z" /></svg>
const PauseIcon = () => <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path fill="currentColor" d="M7 5h4v14H7zm6 0h4v14h-4z" /></svg>

// A WhatsApp-style voice note: round play button, waveform that fills as it plays
// (tap it to jump), the time, and a speed chip. The bars are drawn, not measured —
// Tata's links don't allow the page to read the audio itself.
function VoiceNote({ url, seed, mediaRef }) {
  const audio = useRef(null)
  const [on, setOn] = useState(false)
  const [t, setT] = useState(0)
  const [dur, setDur] = useState(0)
  const [rate, setRate] = useState(1)
  const bars = useMemo(() => {
    let x = [...String(seed)].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7)
    return Array.from({ length: 56 }, () => { x = (x * 1103515245 + 12345) >>> 0; return 0.25 + ((x >>> 16) % 1000) / 1333 })
  }, [seed])
  useEffect(() => { if (mediaRef) mediaRef.current = audio.current })
  const toggle = () => { const a = audio.current; if (!a) return; if (a.paused) a.play().catch(() => {}); else a.pause() }
  const seek = (e) => {
    const a = audio.current; if (!a || !dur) return
    const r = e.currentTarget.getBoundingClientRect()
    a.currentTime = Math.min(dur, Math.max(0, ((e.clientX - r.left) / r.width) * dur))
  }
  const nextRate = () => { const n = rate === 1 ? 1.5 : rate === 1.5 ? 2 : 1; setRate(n); if (audio.current) audio.current.playbackRate = n }
  const pct = dur ? t / dur : 0
  return (
    <div className="aud-voice">
      <audio ref={audio} src={url} preload="metadata"
        onPlay={() => setOn(true)} onPause={() => setOn(false)} onEnded={() => setOn(false)}
        onTimeUpdate={(e) => setT(e.currentTarget.currentTime)} onLoadedMetadata={(e) => setDur(e.currentTarget.duration || 0)} />
      <button type="button" className="aud-voice-play" onClick={toggle} aria-label={on ? 'Pause' : 'Play'}>{on ? <PauseIcon /> : <PlayIcon />}</button>
      <div className="aud-voice-mid">
        <div className="aud-wave" onClick={seek} role="slider" aria-label="Recording position" aria-valuemin={0} aria-valuemax={Math.round(dur)} aria-valuenow={Math.round(t)}>
          {bars.map((h, i) => <i key={i} className={i / bars.length < pct ? 'is-done' : ''} style={{ height: `${Math.round(h * 100)}%` }} />)}
        </div>
        <div className="aud-voice-time"><span>{clock(on || t ? t : dur)}</span>
          <button type="button" className="aud-rate" onClick={nextRate}>{rate}×</button></div>
      </div>
    </div>
  )
}

// ---------------------------------------------------------------- shared panels
function Transcript({ data, kind, onSeek }) {
  if (!data || data.source === 'none' || !data.entries?.length) {
    return (
      <div className="aud-blank">
        {kind === 'call'
          ? 'No transcript for this call yet. Phone calls need a speech-to-text service — it will show here once that is switched on.'
          : data?.source === 'error' ? `Could not read the transcript from Google Meet: ${data.error}` : 'Google Meet made no transcript for this consultation.'}
      </div>
    )
  }
  return (
    <>
      {data.source === 'meet' && (
        <p className="aud-note">Google Meet transcript. Meet writes only in English, so Tamil speech may read wrongly.</p>
      )}
      <ol className="aud-lines">
        {data.entries.map((e, i) => (
          <li key={i}>
            <button type="button" className="aud-ts" onClick={() => onSeek?.(e.sec)} disabled={e.sec == null}>{e.sec == null ? '—' : clock(e.sec)}</button>
            <div><b>{e.who}</b><p>{e.text}</p></div>
          </li>
        ))}
      </ol>
    </>
  )
}

function Tabs({ transcript, kind, onSeek }) {
  const [tab, setTab] = useState('transcript')
  return (
    <section className="aud-tabs-card">
      <div className="mkt-tabs mkt-tabs--settings aud-tabs" role="tablist">
        <button type="button" role="tab" aria-selected={tab === 'transcript'} className={`mkt-tab ${tab === 'transcript' ? 'is-active' : ''}`} onClick={() => setTab('transcript')}>Transcript</button>
        <button type="button" role="tab" aria-selected={tab === 'audit'} className={`mkt-tab ${tab === 'audit' ? 'is-active' : ''}`} onClick={() => setTab('audit')}>{kind === 'call' ? 'Audit result' : 'Audit'}</button>
      </div>
      <div className="aud-tab-body">
        {tab === 'transcript' ? <Transcript data={transcript} kind={kind} onSeek={onSeek} /> : <div className="aud-blank aud-blank--quiet" />}
      </div>
    </section>
  )
}

// Setter form fields worth showing, in the order the form asks them.
const NOTE_FIELDS = [
  ['call_status', 'Call status'], ['lead_tag', 'Lead tag'], ['outcome_subtag', 'Sub tag'], ['lead_type', 'Lead type'],
  ['interested', 'Interested'], ['online_booking', 'Online booking'], ['offline_booking', 'Offline booking'],
  ['sugar_level', 'Sugar level'], ['age', 'Age'], ['gender', 'Gender'], ['l1_detox', 'L1 detox'],
  ['professional', 'Professional'], ['location', 'Location'], ['appt_dt', '1:1 slot'], ['appt_status', '1:1 change'],
  ['pay_status', 'Payment'], ['decline_reason', 'Not booked because'], ['unreachable_reason', 'Unreachable because'],
  ['follow_up_at', 'Call back at'],
]
const OUTCOME = { completed: 'Completed', not_interested: 'Not booked', not_picked: 'Did not pick', call_back: 'Call back', incomplete: 'Incomplete', auto_paused: 'Auto paused' }
const showVal = (k, v) => {
  if (v == null || v === '') return null
  if (typeof v === 'boolean') return v ? 'Yes' : 'No'
  if (/(_at|_dt|date)$/.test(k) && !Number.isNaN(Date.parse(v)) && /^\d{4}-/.test(String(v))) return fmtWhen(v)
  if (Array.isArray(v)) return v.length ? v.map((x) => (typeof x === 'object' ? [x.amount && `₹${x.amount}`, x.date, x.mode].filter(Boolean).join(' · ') || JSON.stringify(x) : String(x))).join(' | ') : null
  if (typeof v === 'object') {
    const parts = Object.entries(v).filter(([, x]) => x != null && x !== '' && typeof x !== 'object').map(([kk, x]) => `${words(kk)}: ${x}`)
    return parts.length ? parts.join(' · ') : null
  }
  return String(v)
}
function KV({ items }) {
  const shown = items.map(([k, label, v]) => [k, label, showVal(k, v)]).filter(([, , v]) => v != null)
  if (!shown.length) return null
  return <dl className="aud-kv">{shown.map(([k, label, v]) => <div key={k}><dt>{label}</dt><dd>{v}</dd></div>)}</dl>
}

function HistoryPanel({ history }) {
  if (!history) return null
  const { lead, setterNotes = [], setterExtra, coach } = history
  const coachSkip = new Set(['form_extra', 'saved_at'])
  return (
    <aside className="aud-side">
      <section className="aud-side-card">
        <h3>Lead</h3>
        {lead ? (
          <KV items={[['name', 'Name', lead.name], ['phone', 'Phone', lead.phone], ['funnel', 'Funnel', lead.funnel],
            ['registered_at', 'Registered', lead.registered_at], ['setter_name', 'Setter now', lead.setter_name],
            ['coach_name', 'Health coach', lead.coach_name], ['appt_at', '1:1 slot', lead.appt_at]]} />
        ) : <p className="aud-muted">This number is not a lead in the CRM.</p>}
      </section>

      <section className="aud-side-card">
        <h3>Setter history <span className="aud-n">{setterNotes.length}</span></h3>
        {setterNotes.length === 0 ? <p className="aud-muted">No setter form saved yet.</p> : (
          <ol className="aud-notes">
            {setterNotes.map((n) => (
              <li key={n.id}>
                <div className="aud-note-head"><b>{OUTCOME[n.outcome] || words(n.outcome || 'Saved')}</b>
                  <span className="aud-muted">{n.setter_name || '—'} · {fmtWhen(n.created_at)}</span></div>
                <KV items={NOTE_FIELDS.map(([k, label]) => [k, label, n[k]])} />
                {n.remarks && <p className="aud-remark">“{n.remarks}”</p>}
              </li>
            ))}
          </ol>
        )}
        {setterExtra && <><h4>Extra setter questions</h4><KV items={Object.entries(setterExtra).map(([k, v]) => [k, words(k), v])} /></>}
      </section>

      <section className="aud-side-card">
        <h3>Health coach form</h3>
        {coach ? (
          <>
            <p className="aud-muted">{coach.name || 'Coach'}{coach.status ? ` · ${words(coach.status)}` : ''}{coach.data?.saved_at ? ` · saved ${fmtWhen(coach.data.saved_at)}` : ''}</p>
            {/* A nested group (e.g. Onboard) opens into its own rows: "Onboard · Email". */}
            <KV items={Object.entries(coach.data || {}).filter(([k]) => !coachSkip.has(k)).flatMap(([k, v]) => (
              v && typeof v === 'object' && !Array.isArray(v)
                ? Object.entries(v).map(([kk, vv]) => [`${k}.${kk}`, `${words(k)} · ${words(kk)}`, /^\d{4}-\d\d-\d\dT/.test(String(vv)) ? fmtWhen(vv) : vv])
                : [[k, words(k), v]]))} />
            {coach.data?.form_extra?.coach && <><h4>Extra coach questions</h4>
              <KV items={Object.entries(coach.data.form_extra.coach).map(([k, v]) => [k, words(k), v])} /></>}
          </>
        ) : <p className="aud-muted">The coach hasn’t filled the form yet.</p>}
      </section>
    </aside>
  )
}

// ---------------------------------------------------------------- detail views
function useDetail(load, id) {
  const [d, setD] = useState(null)
  const [err, setErr] = useState('')
  useEffect(() => {
    let live = true
    setD(null); setErr('')
    load(id).then((x) => { if (live) setD(x) }).catch((e) => { if (live) setErr(e.message || 'Could not load.') })
    return () => { live = false }
  }, [load, id])
  return { d, err }
}

function CallAudit({ id, onBack }) {
  const { d, err } = useDetail(adminApi.auditSetterCall, id)
  const media = useRef(null)
  const c = d?.call
  return (
    <div className="aud-detail">
      {onBack && <button type="button" className="aud-back" onClick={onBack}>← All calls</button>}
      {err ? <p className="reg-error">{err}</p> : !d ? <p className="aud-muted">Loading…</p> : (
        <div className="aud-grid">
          <div className="aud-main">
            <section className="aud-head-card">
              <div className="aud-head">
                <div><h2>{c.lead_name || c.phone}</h2>
                  <p className="aud-muted">{c.phone} · {c.setter_name || '—'} · {c.direction === 'in' || c.direction === 'inbound' ? 'Incoming' : 'Outgoing'} · {fmtWhen(c.at)}</p></div>
              </div>
              {c.url ? <VoiceNote url={c.url} seed={c.id} mediaRef={media} /> : <p className="aud-muted">No playable recording for this call.</p>}
            </section>
            <Tabs kind="call" transcript={d.transcript}
              onSeek={(s) => { if (media.current && s != null) { media.current.currentTime = s; media.current.play().catch(() => {}) } }} />
          </div>
          <HistoryPanel history={d.history} />
        </div>
      )}
    </div>
  )
}

function HcVideo({ id, onBack }) {
  const { d, err } = useDetail(adminApi.auditHcVideo, id)
  const video = useRef(null)
  const v = d?.video
  return (
    <div className="aud-detail">
      {onBack && <button type="button" className="aud-back" onClick={onBack}>← All videos</button>}
      {err ? <p className="reg-error">{err}</p> : !d ? <p className="aud-muted">Loading…</p> : (
        <div className="aud-grid aud-grid--video">
          <div className="aud-main">
            <div className="aud-video">
              {v.url ? <video ref={video} src={v.url} controls preload="metadata" />
                : <div className="aud-video-off"><PlayIcon /><span>{v.note || 'No video.'}</span></div>}
            </div>
            <div className="aud-vtitle">
              <h2>{v.lead_name || v.phone} {v.tag && <span className={`aud-tag ${TAG_CLS[v.tag] || ''}`}>{v.tag}</span>}</h2>
              <p className="aud-muted">{v.phone} · {v.coach_name || 'Coach'} · {fmtDay(v.at)}{v.end_at && v.at ? ` · ${clock((new Date(v.end_at) - new Date(v.at)) / 1000)}` : ''}</p>
            </div>
            <Tabs kind="video" transcript={d.transcript}
              onSeek={(s) => { if (video.current && s != null) { video.current.currentTime = s; video.current.play().catch(() => {}) } }} />
          </div>
          <HistoryPanel history={d.history} />
        </div>
      )}
    </div>
  )
}

// ---------------------------------------------------------------- the page
export default function AuditPage() {
  const [tab, setTab] = useState(() => { try { return localStorage.getItem('audit-tab') || 'setter' } catch { return 'setter' } })
  const [open, setOpen] = useState(null)   // { kind, id }
  const pick = (t) => { setTab(t); setOpen(null); try { localStorage.setItem('audit-tab', t) } catch { /* private window */ } }
  useEffect(() => { if (open) window.scrollTo({ top: 0, behavior: 'smooth' }) }, [open])
  return (
    <div className="aud">
      {/* Same underline tabs as the Sales Board / Audit Logs. */}
      <div className="mkt-tabs mkt-tabs--settings" role="tablist" aria-label="Audit">
        <button type="button" role="tab" aria-selected={tab === 'setter'} className={`mkt-tab ${tab === 'setter' ? 'is-active' : ''}`} onClick={() => pick('setter')}>Setter</button>
        <button type="button" role="tab" aria-selected={tab === 'hc'} className={`mkt-tab ${tab === 'hc' ? 'is-active' : ''}`} onClick={() => pick('hc')}>Health Coach</button>
      </div>
      {/* Lists stay mounted under an open view, so Back keeps the search and scroll. */}
      <div hidden={!!open}>
        {tab === 'setter' ? <SetterList onOpen={(id) => setOpen({ kind: 'call', id })} /> : <HcList onOpen={(id) => setOpen({ kind: 'video', id })} />}
      </div>
      {open?.kind === 'call' && <CallAudit id={open.id} onBack={() => setOpen(null)} />}
      {open?.kind === 'video' && <HcVideo id={open.id} onBack={() => setOpen(null)} />}
    </div>
  )
}

// ---- One lead's audit, from Sales → Leads / Appointment (the user's call, 2026-12-02) ----
// The Audit button on a lead's row opens THIS lead's recordings in a SIDE card (no
// floating cards), each opening the same view as the Audit page. ONE kind only (the
// user's call, 2026-12-02): `start` = 'setter' (Sales → Leads: the setter's calls —
// CallAudit, transcript + audit) or 'hc' (Appointment: the coach's 1:1 videos —
// HcVideo). No tabs. One recording → straight into it; several → a list first.
const last10 = (p) => String(p || '').replace(/\D/g, '').slice(-10)
export function LeadAuditSide({ phone, name, start = 'setter', onClose }) {
  const tab = start === 'hc' ? 'hc' : 'setter'
  const [list, setList] = useState(null)
  const [err, setErr] = useState('')
  const [open, setOpen] = useState(null)       // { kind: 'call' | 'video', id }
  useEffect(() => {
    const mine = (rows) => (rows || []).filter((r) => last10(r.phone) === last10(phone))
    const load = tab === 'hc' ? adminApi.auditHcVideos : adminApi.auditSetterCalls
    load({ q: last10(phone), limit: 200 }).then((d) => {
      const rows = mine(d?.rows)
      setList(rows)
      if (rows.length === 1) setOpen({ kind: tab === 'hc' ? 'video' : 'call', id: rows[0].id })
    }).catch((e) => { setList([]); setErr(e.message || (tab === 'hc' ? 'Could not load the videos.' : 'Could not load the calls.')) })
    const k = (e) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [phone, tab, onClose])
  return createPortal((
    <div className="cld-back" onMouseDown={onClose}>
      <aside className="cld cld--purple aud-side" role="dialog" aria-label="Audit" onMouseDown={(e) => e.stopPropagation()}>
        <header className="cld-head">
          <div><h2>{tab === 'hc' ? 'Coach 1:1 audit' : 'Setter call audit'} · {name || phone}</h2>
            <span>{phone}{list ? ` · ${list.length} ${tab === 'hc' ? `video${list.length === 1 ? '' : 's'}` : `call${list.length === 1 ? '' : 's'}`}` : ''}</span></div>
          <button type="button" className="cld-x" onClick={onClose} aria-label="Close">✕</button>
        </header>
        <div className="cld-body aud-side-body">
          {err && <p className="reg-error">{err}</p>}
          {/* "← All calls / videos" only when there are several to go back to (the user's call, 2026-12-02). */}
          {open?.kind === 'call' ? <CallAudit id={open.id} onBack={list && list.length > 1 ? () => setOpen(null) : null} />
            : open?.kind === 'video' ? <HcVideo id={open.id} onBack={list && list.length > 1 ? () => setOpen(null) : null} />
              : list === null ? <p className="aud-muted">Loading…</p>
                : !list.length ? <p className="aud-blank">{tab === 'hc' ? 'No 1:1 video recorded for this lead yet.' : 'No setter call recording for this lead yet.'}</p> : (
                  <ul className="aud-side-list">
                    {list.map((r) => (
                      <li key={r.id}>
                        <button type="button" className="aud-side-item" onClick={() => setOpen({ kind: tab === 'hc' ? 'video' : 'call', id: r.id })}>
                          <span className="aud-side-play"><PlayIcon /></span>
                          <span className="aud-side-main">
                            <b>{tab === 'hc' ? (r.coach_name || 'Coach') : (r.setter_name || 'Setter')}</b>
                            <span className="aud-muted">{fmtWhen(r.at)}{tab === 'hc'
                              ? (r.end_at && r.at ? ` · ${clock((new Date(r.end_at) - new Date(r.at)) / 1000)}` : '')
                              : `${r.secs ? ` · ${clock(r.secs)}` : ''} · ${r.direction === 'in' || r.direction === 'inbound' ? 'Incoming' : 'Outgoing'}`}</span>
                          </span>
                          {tab === 'hc' && r.tag && <span className={`aud-tag ${TAG_CLS[r.tag] || ''}`}>{r.tag}</span>}
                          <span className="aud-side-go">Audit →</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
        </div>
      </aside>
    </div>
  ), document.body)
}
