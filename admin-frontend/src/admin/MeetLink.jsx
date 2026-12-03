// Google Meet for health-coach 1:1s (the user's call, 2026-11-23) — backend in
// admin-backend/src/routes/meet.js.
//
//   <MeetSection row/>          coach's 1:1 Consult form: make the link, copy /
//                               WhatsApp / join it, and play the call's recordings
//   <MeetAccountField userId/>  All Users → Edit: the coach's @myheathschool.net account
//   <MeetUnmatchedButton/>      Sales → Appointment: recordings no lead was found for
//
// No WhatsApp template (the user's call): the coach sends the link themself —
// "Open in WhatsApp" opens their own WhatsApp with the message already typed.
import { useEffect, useState, useCallback } from 'react'
import { createPortal } from 'react-dom'
import { adminApi } from './adminApi.js'
import { Dropdown } from './Admin.jsx'
import './meet.css'

const Ico = {
  video: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="2" y="6" width="14" height="12" rx="2" /><path d="M16 10l6-3v10l-6-3z" /></svg>,
  copy: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="9" y="9" width="12" height="12" rx="2" /><path d="M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1" /></svg>,
  wa: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 0 1-13.5 7.8L3 21l1.3-4.4A9 9 0 1 1 21 12z" /></svg>,
  join: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M15 3h6v6" /><path d="M10 14L21 3" /><path d="M21 14v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5" /></svg>,
  play: <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5v14l11-7z" /></svg>,
}

const fmtWhen = (iso) => {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return d.toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true })
}
const fmtMins = (a, b) => {
  const m = a && b ? Math.round((new Date(b) - new Date(a)) / 60000) : 0
  return m > 0 ? `${m} min` : ''
}
const waNumber = (phone) => {
  const d = String(phone || '').replace(/\D/g, '')
  return d.length === 10 ? `91${d}` : d
}
const firstName = (s) => String(s || '').trim().split(/\s+/)[0] || ''

// The message the coach sends (copied, or typed into WhatsApp for them).
export function meetMessage({ leadName, coachName, when, link }) {
  const hi = firstName(leadName) ? `Hi ${firstName(leadName)}` : 'Hi'
  const with_ = coachName ? ` with ${coachName}` : ''
  const at = when ? ` is at ${when}` : ' is ready'
  return `${hi}, your health consultation${with_}${at}.\nJoin here: ${link}\n\nThis call will be recorded for quality and care.`
}

async function copyText(t) {
  try { await navigator.clipboard.writeText(t); return true } catch { /* fall back */ }
  const ta = document.createElement('textarea')
  ta.value = t; ta.style.position = 'fixed'; ta.style.opacity = '0'
  document.body.appendChild(ta); ta.select()
  let ok = false
  try { ok = document.execCommand('copy') } catch { ok = false }
  ta.remove()
  return ok
}

// ---- the 1:1 Consult form section --------------------------------------------------
export function MeetSection({ row }) {
  const [d, setD] = useState(undefined)          // undefined = loading, null = failed
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [copied, setCopied] = useState(false)
  const [playing, setPlaying] = useState(null)   // recording id open in the player
  const [ownOpen, setOwnOpen] = useState(false)  // "Use my own link" box shown
  const [ownUrl, setOwnUrl] = useState('')

  const load = useCallback(() => adminApi.meetLead(row.phone).then(setD).catch(() => setD(null)), [row.phone])
  useEffect(() => { load() }, [load])
  // While a recording is still being made ready, look again every minute.
  const waiting = (d?.recordings || []).some((r) => r.status === 'processing' || r.status === 'copying')
  useEffect(() => {
    if (!waiting) return undefined
    const t = setInterval(load, 60000)
    return () => clearInterval(t)
  }, [waiting, load])

  if (d === undefined || d === null || !d.configured) return null   // Meet not set up here → no section at all

  const when = row.apptDate
    ? `${new Date(`${row.apptDate}T00:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}${row.apptTime ? `, ${String(row.apptTime).toUpperCase()}` : ''}`
    : ''
  const link = d.link?.meeting_uri || ''
  const msg = link ? meetMessage({ leadName: row.name, coachName: d.coachName, when, link }) : ''
  // ?authuser= opens Meet in the coach's Workspace account even if Chrome is also
  // signed in to a personal Gmail (otherwise they'd knock on their own meeting).
  const joinUrl = link && d.coachEmail ? `${link}?authuser=${encodeURIComponent(d.coachEmail)}` : link

  async function make() {
    setBusy(true); setErr('')
    try { const r = await adminApi.meetMakeLink(row.phone); setD((x) => ({ ...x, link: r.link })) } catch (e) { setErr(e.message) }
    setBusy(false)
  }
  // The coach's own Meet link (made in Meet / Calendar) — tied to this lead so its
  // recording is matched by the link, never by the names people join with.
  async function saveOwn(e) {
    e?.preventDefault()
    setBusy(true); setErr('')
    try {
      const r = await adminApi.meetOwnLink(row.phone, ownUrl)
      setD((x) => ({ ...x, link: r.link })); setOwnOpen(false); setOwnUrl('')
    } catch (e2) { setErr(e2.message) }
    setBusy(false)
  }
  const ownBox = ownOpen && (
    <form className="meet-own" onSubmit={saveOwn}>
      <input className="reg-input" placeholder="Paste your Meet link — meet.google.com/abc-defg-hij" value={ownUrl}
        onChange={(e) => { setOwnUrl(e.target.value); setErr('') }} aria-label="Your own Google Meet link" autoFocus />
      <button type="submit" className="meet-btn meet-btn--primary" disabled={!ownUrl.trim() || busy}>{busy ? 'Checking…' : 'Save link'}</button>
      <button type="button" className="meet-btn" onClick={() => { setOwnOpen(false); setOwnUrl(''); setErr('') }}>Cancel</button>
      <span className="meet-hint meet-own-hint">Make it while signed in to {d.coachEmail}. The recording is then filed under this lead by the link — whatever name the lead joins with.</span>
    </form>
  )

  async function copy() {
    if (await copyText(msg)) { setCopied(true); setTimeout(() => setCopied(false), 1800) } else setErr('Could not copy — select the link and copy it by hand.')
  }

  return (
    <section className="hcm-sec meet-sec">
      <h4 className="hcm-sec-title">Google Meet <span>video consult</span></h4>

      {!d.hasAccount ? (
        <p className="meet-note">{d.coachName || 'This coach'} has no Google Meet account yet — ask an admin to add it in Settings → All Users.</p>
      ) : !link ? (
        <>
          {!ownOpen && (
            <div className="meet-make-row">
              <button type="button" className="meet-btn meet-btn--primary" onClick={make} disabled={busy}>
                {Ico.video}{busy ? 'Creating…' : 'Create Meet link'}
              </button>
              <button type="button" className="meet-textbtn" onClick={() => setOwnOpen(true)}>or use my own link</button>
              <span className="meet-hint">The link is made in {d.coachEmail}; send it to the lead on WhatsApp.</span>
            </div>
          )}
          {ownBox}
        </>
      ) : (
        <div className="meet-card">
          <div className="meet-link-row">
            <a className="meet-link" href={joinUrl} target="_blank" rel="noreferrer">{link.replace(/^https?:\/\//, '')}</a>
            {d.link.own && <span className="meet-tag" title="A link you made in Google Meet and saved here">your own link</span>}
            {!ownOpen && <button type="button" className="meet-textbtn meet-textbtn--end" onClick={() => setOwnOpen(true)}>Use a different link</button>}
          </div>
          {ownBox}
          <div className="meet-actions">
            <button type="button" className="meet-btn" onClick={copy}>{Ico.copy}{copied ? 'Copied ✓' : 'Copy message'}</button>
            <a className="meet-btn" href={`https://wa.me/${waNumber(row.phone)}?text=${encodeURIComponent(msg)}`} target="_blank" rel="noreferrer">{Ico.wa}Open in WhatsApp</a>
            <a className="meet-btn meet-btn--primary" href={joinUrl} target="_blank" rel="noreferrer">{Ico.join}Join</a>
          </div>
          <span className="meet-hint">
            {d.link.auto_record ? 'Recording starts by itself when the call begins.' : 'Press Record in Meet when the call starts.'}
            {' '}Join with {d.coachEmail}.
            {/* Only the app-made link files a video by itself (the user's rule, 2026-11-27). */}
            {d.link.own && ' Videos from your own link are not filed here by themselves — an admin assigns them.'}
          </span>
        </div>
      )}
      {err && <p className="meet-err">{err}</p>}

      {(d.recordings || []).length > 0 && (
        <ul className="meet-recs">
          {d.recordings.map((r) => (
            <li key={r.id} className="meet-rec">
              <div className="meet-rec-row">
                <span className="meet-rec-when">{fmtWhen(r.start_at)}{fmtMins(r.start_at, r.end_at) ? ` · ${fmtMins(r.start_at, r.end_at)}` : ''}</span>
                {r.coach_name && <span className="meet-rec-who">{r.coach_name}</span>}
                {r.match_kind === 'auto' && <span className="meet-tag" title="Matched by coach, time and name — the meeting was not made in the app">auto-matched</span>}
                <span className="meet-rec-end">
                  {r.status === 'copied' && r.url ? (
                    <button type="button" className="meet-btn meet-btn--sm" onClick={() => setPlaying((p) => (p === r.id ? null : r.id))}>
                      {Ico.play}{playing === r.id ? 'Hide' : 'Play'}
                    </button>
                  ) : r.status === 'failed' ? <span className="meet-state meet-state--bad" title={r.error || ''}>Copy failed — retrying</span>
                    : r.status === 'expired' ? <span className="meet-state" title="Consult recordings are kept 90 days">Removed after 90 days</span>
                    : <span className="meet-state">⏳ Recording processing…</span>}
                </span>
              </div>
              {playing === r.id && r.url && (
                // eslint-disable-next-line jsx-a11y/media-has-caption
                <video className="meet-player" src={r.url} controls autoPlay preload="metadata" />
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

// ---- All Users → Edit: the coach's Google account ----------------------------------
export function MeetAccountField({ userId }) {
  const [st, setSt] = useState(undefined)       // { configured, domain, account }
  const [email, setEmail] = useState('')
  const [busy, setBusy] = useState('')
  const [msg, setMsg] = useState(null)          // { kind: 'ok'|'err', text }

  useEffect(() => {
    let live = true
    adminApi.meetAccount(userId).then((r) => { if (!live) return; setSt(r); setEmail(r.account?.google_email || '') }).catch(() => { if (live) setSt(null) })
    return () => { live = false }
  }, [userId])
  if (!st || !st.configured) return null

  const saved = st.account?.google_email || ''
  const dirty = email.trim().toLowerCase() !== saved
  async function test() {
    setBusy('test'); setMsg(null)
    try { await adminApi.meetAccountTest(userId, email); setMsg({ kind: 'ok', text: 'Connected — the app can make meetings in this account.' }) } catch (e) { setMsg({ kind: 'err', text: e.message }) }
    setBusy('')
  }
  async function save() {
    setBusy('save'); setMsg(null)
    try {
      const r = await adminApi.meetAccountSave(userId, email)
      setSt((s) => ({ ...s, account: r.account })); setEmail(r.account?.google_email || '')
      setMsg({ kind: 'ok', text: r.account ? 'Saved — this coach can now make Meet links, and their recordings are collected.' : 'Unlinked.' })
    } catch (e) { setMsg({ kind: 'err', text: e.message }) }
    setBusy('')
  }

  return (
    <div className="usr-section meet-acc">
      <div className="usr-section-title">Google Meet</div>
      <div className="meet-acc-row">
        <input className="reg-input" type="email" placeholder={`name@${st.domain}`} value={email}
          onChange={(e) => { setEmail(e.target.value); setMsg(null) }} aria-label="Google Meet account" />
        <button type="button" className="meet-btn" onClick={test} disabled={!email.trim() || !!busy}>{busy === 'test' ? 'Testing…' : 'Test'}</button>
        <button type="button" className="meet-btn meet-btn--primary" onClick={save} disabled={!dirty || !!busy}>
          {busy === 'save' ? 'Saving…' : !email.trim() && saved ? 'Unlink' : 'Save'}
        </button>
      </div>
      <span className={`meet-acc-msg ${msg ? `is-${msg.kind}` : ''}`}>
        {msg ? msg.text : saved ? `Linked${st.account.updated_by ? ` by ${st.account.updated_by}` : ''}.` : `Their @${st.domain} account — saves separately from the form.`}
      </span>
    </div>
  )
}

// ---- Sales → Appointment: recordings waiting for a lead ------------------------------
export function MeetUnmatchedButton() {
  const [rows, setRows] = useState(null)
  const [open, setOpen] = useState(false)
  const load = useCallback(() => adminApi.meetUnmatched().then((r) => setRows(r.rows || [])).catch(() => setRows(null)), [])
  useEffect(() => { load() }, [load])
  if (!rows || !rows.length) return null
  // A bar under the Appointment toolbar (that row is full) — amber = needs a look.
  return (
    <>
      <div className="meet-unm-bar" role="status">
        {Ico.video}
        <span><b>{rows.length}</b> Google Meet recording{rows.length === 1 ? ' is' : 's are'} waiting for a lead.</span>
        <button type="button" className="meet-btn meet-btn--sm" onClick={() => setOpen(true)}>Review</button>
      </div>
      {open && <MeetUnmatchedModal rows={rows} onClose={() => setOpen(false)} onChanged={load} />}
    </>
  )
}

function MeetUnmatchedModal({ rows, onClose, onChanged }) {
  const [pick, setPick] = useState({})
  const [busy, setBusy] = useState(null)
  const [err, setErr] = useState('')
  useEffect(() => {
    const k = (e) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [onClose])
  async function act(id, fn) {
    setBusy(id); setErr('')
    try { await fn(); await onChanged() } catch (e) { setErr(e.message) }
    setBusy(null)
  }
  return createPortal((
    <div className="adm-overlay" onClick={onClose}>
      <div className="adm-dialog meet-unm" onClick={(e) => e.stopPropagation()}>
        <div className="meet-unm-head">
          <div>
            <h3>Unmatched recordings</h3>
            <p>Meetings a coach started in Google Meet that the app couldn’t tie to one lead for sure. Pick the lead to file it — it’s then copied to S3.</p>
          </div>
          <button type="button" className="meet-x" onClick={onClose} aria-label="Close">✕</button>
        </div>
        {err && <p className="meet-err">{err}</p>}
        <ul className="meet-unm-list">
          {rows.map((r) => {
            const opts = (r.nearby || []).map((l) => ({ value: l.phone, label: `${l.name || l.phone} · ${fmtWhen(l.appt_at)}` }))
            const people = (r.participants || []).filter(Boolean)
            return (
              <li key={r.id} className="meet-unm-row">
                <div className="meet-unm-info">
                  <b>{fmtWhen(r.start_at)}{fmtMins(r.start_at, r.end_at) ? ` · ${fmtMins(r.start_at, r.end_at)}` : ''}</b>
                  <span>{r.coach_name || 'Coach'}{people.length ? ` · joined: ${people.join(', ')}` : ''}</span>
                </div>
                <div className="meet-unm-acts">
                  {opts.length ? (
                    <span className="meet-unm-dd"><Dropdown value={pick[r.id] || ''} onChange={(v) => setPick((p) => ({ ...p, [r.id]: v }))}
                      options={[{ value: '', label: 'Pick the lead…' }, ...opts]} /></span>
                  ) : <span className="meet-hint">No 1:1 of this coach near that time</span>}
                  {opts.length > 0 && (
                    <button type="button" className="meet-btn meet-btn--primary" disabled={!pick[r.id] || busy === r.id}
                      onClick={() => act(r.id, () => adminApi.meetAssign(r.id, pick[r.id]))}>File it</button>
                  )}
                  <button type="button" className="meet-btn" disabled={busy === r.id}
                    onClick={() => act(r.id, () => adminApi.meetIgnore(r.id))} title="Not a consultation (team meeting etc.) — hide it">Not a consult</button>
                </div>
              </li>
            )
          })}
        </ul>
      </div>
    </div>
  ), document.body)
}

// ---- Sales → Appointment table: G Meet + Recording columns (the user's call, 2026-12-02) ----
// The row carries meetUri / recStatus / recCount from /appointments-page (server reads only).
// Recording opens the lead's recordings in a SIDE card (no floating cards — 2026-12-02);
// the video link is a signed S3 URL fetched on open through /meet/lead/:phone.
export function MeetLinkCell({ uri }) {
  if (!uri) return <span className="meet-state">Not created</span>
  return (
    <a className="meet-btn meet-btn--sm" href={uri} target="_blank" rel="noopener noreferrer"
      title={uri} onClick={(e) => e.stopPropagation()}>{Ico.video}Link</a>
  )
}
export const meetRecText = (status, count) => (status === 'copied' ? `Recorded${count > 1 ? ` (${count})` : ''}`
  : status === 'processing' || status === 'copying' ? 'Processing'
    : status === 'failed' ? 'Copy failed' : status === 'expired' ? 'Removed after 90 days' : 'No recording')
export function MeetRecordingCell({ row }) {
  const [open, setOpen] = useState(false)
  const st = row.recStatus
  if (st !== 'copied') return <span className={`meet-state${st === 'failed' ? ' meet-state--bad' : ''}`}>{st === 'processing' || st === 'copying' ? '⏳ ' : ''}{meetRecText(st, 0)}</span>
  return (
    <>
      <button type="button" className="meet-btn meet-btn--sm" onClick={(e) => { e.stopPropagation(); setOpen(true) }}>
        {Ico.play}Watch{row.recCount > 1 ? ` (${row.recCount})` : ''}
      </button>
      {open && <MeetRecordingsSide phone={row.phone} name={row.name} onClose={() => setOpen(false)} />}
    </>
  )
}
function MeetRecordingsSide({ phone, name, onClose }) {
  const [d, setD] = useState(null)
  const [err, setErr] = useState('')
  const [playing, setPlaying] = useState(null)
  useEffect(() => {
    adminApi.meetLead(phone).then((x) => {
      setD(x)
      const first = (x?.recordings || []).find((r) => r.status === 'copied' && r.url)
      if (first) setPlaying(first.id)
    }).catch((e) => setErr(e.message || 'Could not load the recordings.'))
    const k = (e) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [phone, onClose])
  const recs = d?.recordings || []
  return createPortal((
    <div className="cld-back" onMouseDown={onClose}>
      <aside className="cld cld--purple meet-side" role="dialog" aria-label="Recordings" onMouseDown={(e) => e.stopPropagation()}>
        <header className="cld-head">
          <div><h2>Recordings · {name || phone}</h2><span>{phone}{d?.coachName ? ` · ${d.coachName}` : ''}</span></div>
          <button type="button" className="cld-x" onClick={onClose} aria-label="Close">✕</button>
        </header>
        <div className="cld-body meet-side-body">
          {err ? <p className="meet-state meet-state--bad">{err}</p>
            : !d ? <p className="meet-state">Loading…</p>
              : !recs.length ? <p className="meet-state">No recording for this lead.</p> : (
                <ul className="meet-recs">
                  {recs.map((r) => (
                    <li key={r.id} className="meet-rec">
                      <div className="meet-rec-row">
                        <span className="meet-rec-when">{fmtWhen(r.start_at)}{fmtMins(r.start_at, r.end_at) ? ` · ${fmtMins(r.start_at, r.end_at)}` : ''}</span>
                        {r.coach_name && <span className="meet-rec-who">{r.coach_name}</span>}
                        <span className="meet-rec-end">
                          {r.status === 'copied' && r.url ? (
                            <button type="button" className="meet-btn meet-btn--sm" onClick={() => setPlaying((p) => (p === r.id ? null : r.id))}>
                              {Ico.play}{playing === r.id ? 'Hide' : 'Play'}
                            </button>
                          ) : r.noPlay ? (
                            <span className="meet-state meet-state--bad" title={r.noPlay === 'no_storage'
                              ? 'The video is kept in the live site’s storage, which this copy of the app cannot reach'
                              : 'The video file is missing from storage'}>
                              {r.noPlay === 'no_storage' ? 'Can’t play here — open it on the live site' : 'Video file missing'}
                            </span>
                          ) : <span className="meet-state">{meetRecText(r.status, 0)}</span>}
                        </span>
                      </div>
                      {playing === r.id && r.url && (
                        // eslint-disable-next-line jsx-a11y/media-has-caption
                        <video className="meet-player" src={r.url} controls autoPlay preload="metadata" />
                      )}
                    </li>
                  ))}
                </ul>
              )}
        </div>
      </aside>
    </div>
  ), document.body)
}
