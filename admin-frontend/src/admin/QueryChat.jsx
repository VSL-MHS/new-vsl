// Query — a WhatsApp-style help chat for every signed-in user, and the developer's
// ticket desk on Developer → Query.
//
//   QueryPage  — the user's own page: their queries on the left, a phone-shaped
//                chat card on the right. Typing a message creates a query (or adds
//                to their open one); developer replies and status changes appear
//                in the same chat.
//   QueryDesk  — every user's queries. The developer replies, then marks a query
//                Resolved and Closed (or reopens it).
//
// Server: admin-backend/src/routes/queries.js. Ids are BIGSERIAL, so they arrive
// as strings — compare them as strings.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { adminApi } from './adminApi.js'
import { fmtSize, shapeBars, VoicePlayer, DocCard, SendPreview, MediaViewer } from './ChatMedia.jsx'
import './query.css'

export { fmtSize }

const POLL_MS = 8000
const TZ = 'Asia/Kolkata'

const STATUS_LABEL = { open: 'Open', resolved: 'Resolved', closed: 'Closed' }
// The one status shown at the top of the user's chat (the user's call,
// 2026-11-16): an open ticket is "Ticket raised" until the developer first
// replies, then "In process".
const STAGE_LABEL = { new: 'New ticket', raised: 'Ticket raised', process: 'In process', resolved: 'Resolved', closed: 'Closed' }
const stageOf = (q, thread) => (!q ? 'new' : q.status === 'closed' ? 'closed' : q.status === 'resolved' ? 'resolved'
  : thread.some((m) => m.sender === 'developer') ? 'process' : 'raised')
const ROLE_LABEL = {
  super_admin: 'Super Admin', telecaller: 'Setter', setter: 'Setter', health_coach: 'Health Coach',
  manager: 'Manager', assistant_manager: 'Asst. Manager', team_leader: 'Team Leader',
}
export const roleLabel = (r) => ROLE_LABEL[r] || (r ? r.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()) : 'User')
export const initials = (name) => (String(name || '?').trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join('') || '?').toUpperCase()

export const fmtTime = (iso) => new Intl.DateTimeFormat('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: TZ }).format(new Date(iso)).toLowerCase()
export const dayKey = (iso) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date(iso))
export function dayLabel(iso) {
  const k = dayKey(iso)
  const today = dayKey(new Date())
  const yest = dayKey(new Date(Date.now() - 86400000))
  if (k === today) return 'Today'
  if (k === yest) return 'Yesterday'
  return new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: TZ }).format(new Date(iso))
}
// List rows: time today, else a short date.
export const fmtWhen = (iso) => (dayKey(iso) === dayKey(new Date()) ? fmtTime(iso)
  : new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', timeZone: TZ }).format(new Date(iso)))

// Poll while the tab is visible; refresh at once when it becomes visible again.
function usePoll(fn, ms = POLL_MS) {
  const ref = useRef(fn)
  ref.current = fn
  useEffect(() => {
    const tick = () => { if (document.visibilityState === 'visible') ref.current() }
    const t = setInterval(tick, ms)
    document.addEventListener('visibilitychange', tick)
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', tick) }
  }, [ms])
}

const SendIcon = () => (
  <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path fill="currentColor" d="M3.4 20.4 21 12 3.4 3.6 3.4 10l12.6 2-12.6 2z" /></svg>
)
const DevIcon = () => (
  <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path fill="currentColor" d="M9.4 16.6 4.8 12l4.6-4.6L8 6l-6 6 6 6 1.4-1.4zm5.2 0 4.6-4.6-4.6-4.6L16 6l6 6-6 6-1.4-1.4z" /></svg>
)
const PlusIcon = () => (
  <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path fill="currentColor" d="M11 5h2v6h6v2h-6v6h-2v-6H5v-2h6z" /></svg>
)
const MicIcon = () => (
  <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path fill="currentColor" d="M12 15a3.5 3.5 0 0 0 3.5-3.5v-6a3.5 3.5 0 1 0-7 0v6A3.5 3.5 0 0 0 12 15zm6-3.5a6 6 0 0 1-12 0H4a8 8 0 0 0 7 7.9V22h2v-2.6a8 8 0 0 0 7-7.9h-2z" /></svg>
)
const TrashIcon = () => (
  <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path fill="currentColor" d="M9 3h6l1 2h4v2H4V5h4l1-2zm-3 6h12l-1 12H7L6 9z" /></svg>
)
const StopIcon = () => (
  <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2.5" fill="currentColor" /></svg>
)
const fmtClock = (sec) => `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, '0')}`
const kindOf = (mime) => (/^image\//.test(mime) ? 'image' : /^audio\//.test(mime) ? 'audio' : /^video\//.test(mime) ? 'video' : 'file')
const MAX_FILES = 10
const pad2 = (n) => String(n).padStart(2, '0')
// "2026-11-15 at 00.15.29" — for naming a pasted screenshot.
const stamp = (d = new Date()) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} at ${pad2(d.getHours())}.${pad2(d.getMinutes())}.${pad2(d.getSeconds())}`
const MAX_FILE_BYTES = 20 * 1024 * 1024

// A sent attachment's bytes come from the server with the login header, so each one
// is fetched once and shown from a local blob: URL (cached for the page's life).
// The Blob is kept too: it gives a voice note its waveform and a PDF its page count.
const fileCache = new Map()   // key → { url, blob }
function useAttFile(att, load = adminApi.queryFile, ns = 'q') {
  const key = `${ns}:${att.id}`
  const [got, setGot] = useState(() => fileCache.get(key) || null)
  useEffect(() => {
    if (got || att.id == null) return undefined
    let live = true
    load(att.id).then((b) => {
      // Label it with the stored type when the server didn't, so the browser's
      // PDF viewer and audio player know what they have.
      const blob = b.type && b.type !== 'application/octet-stream' ? b : new Blob([b], { type: att.mime || b.type || '' })
      const v = { url: URL.createObjectURL(blob), blob }
      fileCache.set(key, v)
      if (live) setGot(v)
    }).catch(() => {})
    return () => { live = false }
  }, [key, got]) // eslint-disable-line react-hooks/exhaustive-deps
  return got || { url: null, blob: null }
}

// One attachment inside a bubble, WhatsApp-style: a photo (opens full size), a
// voice note / audio with its waveform, a video, or a document card (a PDF shows
// its first page and opens full size; other files download).
// `load` / `ns` let the team chat reuse it with its own file address.
// onZoom({ url, name, kind: 'image' | 'pdf', blob }) opens it full size.
export function Attachment({ att, onZoom, load, ns }) {
  const { url, blob } = useAttFile(att, load, ns)
  if (att.kind === 'image') {
    return (
      <button type="button" className="qry-att-img" onClick={() => url && onZoom({ url, name: att.name, kind: 'image' })} aria-label={`Open ${att.name}`}>
        {url ? <img src={url} alt={att.name} /> : <span className="qry-att-loading" />}
      </button>
    )
  }
  if (att.kind === 'audio') return <div className="qry-att-audio">{url ? <VoicePlayer src={url} blob={blob} name={att.name} /> : <span className="qry-att-loading qry-att-loading--bar" />}</div>
  if (att.kind === 'video') return <div className="qry-att-video">{url ? <video controls preload="metadata" src={url} /> : <span className="qry-att-loading" />}</div>
  return <DocCard name={att.name} size={att.size} mime={att.mime} url={url} blob={blob} onOpen={() => onZoom({ url, name: att.name, kind: 'pdf', blob })} />
}

export const Ticks = () => (
  <svg className="qry-ticks" viewBox="0 0 16 11" width="16" height="11" aria-hidden="true">
    <path fill="currentColor" d="M11.07.65 4.98 6.74 2.4 4.16 1.34 5.22l3.64 3.64 7.15-7.15zM15.3.65 9.2 6.74l-.6-.6-1.06 1.06 1.66 1.66 7.15-7.15z" />
  </svg>
)

// The chat body: day chips, "Query #N" chips where a new query starts, bubbles,
// and the yellow system lines (resolved / closed / reopened).
// `mineSide` = which sender sits on the right in green ('user' on the user's own
// page, 'developer' on the desk).
// Exported for Pay Support (2026-11-17): `load` / `ns` = where its attachments come from.
// renderExtra(m) (Pay Support): extra content inside a bubble, under its words.
export function ChatThread({ messages, mineSide, showQueryChips = false, queriesById = {}, empty, load, ns, renderExtra }) {
  const endRef = useRef(null)
  const [zoom, setZoom] = useState(null)   // { url, name, kind } — a photo or PDF opened full size
  const lastId = messages.length ? String(messages[messages.length - 1].id) : ''
  useEffect(() => { endRef.current?.scrollIntoView({ block: 'end' }) }, [lastId])
  const items = []
  let prevDay = ''
  let prevQ = ''
  for (const m of messages) {
    const d = dayKey(m.created_at)
    if (d !== prevDay) { items.push(<div key={`d${m.id}`} className="qry-chip qry-chip--day">{dayLabel(m.created_at)}</div>); prevDay = d }
    if (showQueryChips && String(m.query_id) !== prevQ) {
      const q = queriesById[String(m.query_id)]
      items.push(
        <div key={`q${m.id}`} className="qry-chip qry-chip--query">
          Query #{m.query_id}{q ? <> · <span className={`qry-pill qry-pill--${q.status}`}>{STATUS_LABEL[q.status]}</span></> : null}
        </div>,
      )
      prevQ = String(m.query_id)
    }
    if (m.sender === 'system') {
      items.push(<div key={m.id} className="qry-chip qry-chip--sys">{m.body}</div>)
      continue
    }
    const mine = m.sender === mineSide
    items.push(
      <div key={m.id} className={`qry-row ${mine ? 'is-mine' : 'is-theirs'}`}>
        <div className="qry-bubble">
          {!mine && <div className="qry-bubble-name">{m.sender === 'developer' ? `${m.sender_name} · Developer` : m.sender_name}</div>}
          {(m.attachments || []).length > 0 && (
            <div className={`qry-atts ${(m.attachments || []).length > 1 ? 'is-many' : ''}`}>
              {m.attachments.map((a) => <Attachment key={a.id} att={a} onZoom={setZoom} load={load} ns={ns} />)}
            </div>
          )}
          {m.body && <div className="qry-bubble-text">{m.body}</div>}
          {renderExtra && renderExtra(m)}
          <div className="qry-bubble-meta">{fmtTime(m.created_at)}{mine && <Ticks />}</div>
        </div>
      </div>,
    )
  }
  return (
    <div className="qry-wa-body">
      {messages.length === 0 ? <div className="qry-wa-empty">{empty}</div> : items}
      <div ref={endRef} />
      <MediaViewer item={zoom} onClose={() => setZoom(null)} />
    </div>
  )
}

// The typing bar, WhatsApp-style:
//   ＋        pick any files (several at once)
//   paste     a copied screenshot or file, like a picked file
//   drop      drag files onto the chat
//   preview   added files open a preview screen over the chat (SendPreview in
//             ChatMedia.jsx): the picked one big — photo, video, PDF page, audio
//             player or a document card — all of them as thumbnails (× removes,
//             ＋ adds more) and a caption; the words go with them as one message
//   🎤        record a voice note: ➤ sends it at once, ■ stops so you can listen
//             first (▶, then ➤ or 🗑), 🗑 throws it away
//   Enter sends, Shift+Enter starts a new line.
// onSend(body, files) — files are File objects.
const LIVE_BARS = 44
// imagesOnly (Pay Support, 2026-11-17): only photos can be added — no other files, no voice notes.
export function Composer({ onSend, disabled, placeholder = 'Type a message', imagesOnly = false }) {
  const [text, setText] = useState('')
  const [tray, setTray] = useState([])     // [{ key, file, kind, url }] — open in the preview screen
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [rec, setRec] = useState(null)     // { secs, levels } while recording
  const [review, setReview] = useState(null) // { file, url, secs, peaks } — a recording to hear before it goes
  const [drag, setDrag] = useState(false)
  const ref = useRef(null)
  const pickRef = useRef(null)
  const recRef = useRef(null)              // { recorder, stream, chunks, timer, keep, levels, ac }
  useEffect(() => {
    const el = ref.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 120)}px`
  }, [text])
  // Free the preview URLs when the page goes away.
  const trayRef = useRef(tray)
  trayRef.current = tray
  const reviewRef = useRef(review)
  reviewRef.current = review
  useEffect(() => () => {
    trayRef.current.forEach((t) => t.url && URL.revokeObjectURL(t.url))
    if (reviewRef.current) URL.revokeObjectURL(reviewRef.current.url)
    stopRec(false)
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const addFiles = (list) => {
    let files = Array.from(list || []).filter(Boolean)
    if (imagesOnly) {
      const imgs = files.filter((f) => /^image\//.test(f.type || ''))
      if (imgs.length < files.length) setErr('Only images can be sent here.')
      files = imgs
    }
    if (!files.length) return
    const room = MAX_FILES - trayRef.current.length
    let problem = room < files.length ? `Up to ${MAX_FILES} files at a time` : ''
    const ok = []
    for (const f of files.slice(0, Math.max(0, room))) {
      if (f.size > MAX_FILE_BYTES) { problem = `${f.name || 'A file'} is bigger than ${MAX_FILE_BYTES / 1048576} MB`; continue }
      // A pasted screenshot has no useful name — give it one.
      const named = /^image\.(png|jpe?g|gif|webp)$/i.test(f.name || '') || !f.name
        ? new File([f], `Screenshot ${stamp()}.${(f.type.split('/')[1] || 'png').replace('jpeg', 'jpg')}`, { type: f.type })
        : f
      // Every kind gets a local URL: the preview shows photos, plays sound and
      // video, and draws a PDF's pages from it.
      ok.push({ key: `${Date.now()}-${Math.random()}`, file: named, kind: kindOf(named.type), url: URL.createObjectURL(named) })
    }
    if (problem || !imagesOnly) setErr(problem)
    if (ok.length) setTray((cur) => [...cur, ...ok])
  }
  const dropItem = (key) => setTray((cur) => { const t = cur.find((x) => x.key === key); if (t?.url) URL.revokeObjectURL(t.url); return cur.filter((x) => x.key !== key) })
  // × on the preview screen: none of them go (the typed words stay in the box).
  const clearTray = () => { trayRef.current.forEach((t) => t.url && URL.revokeObjectURL(t.url)); setTray([]); setErr(''); ref.current?.focus() }
  const pasteFiles = (e) => { const fs = e.clipboardData?.files; if (fs && fs.length) { e.preventDefault(); addFiles(fs) } }

  const send = async () => {
    const body = text.trim()
    if ((!body && !tray.length) || busy || disabled) return
    setBusy(true); setErr('')
    try {
      await onSend(body, tray.map((t) => t.file))
      tray.forEach((t) => t.url && URL.revokeObjectURL(t.url))
      setText(''); setTray([])
    } catch (e) { setErr(e.message || 'Could not send — try again') } finally { setBusy(false); ref.current?.focus() }
  }

  // ---- voice note ----
  const startRec = async () => {
    if (disabled || busy || rec || review) return
    setErr('')
    if (!navigator.mediaDevices?.getUserMedia || typeof window.MediaRecorder === 'undefined') { setErr('This browser cannot record voice'); return }
    let stream
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }) } catch { setErr('Allow the microphone to record a voice message'); return }
    const type = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg'].find((t) => window.MediaRecorder.isTypeSupported?.(t)) || ''
    const recorder = new window.MediaRecorder(stream, type ? { mimeType: type } : undefined)
    const r = { recorder, stream, chunks: [], keep: false, start: Date.now(), end: 0, timer: null, levels: [], ac: null }
    // Loudness ten times a second: the moving bars while recording, and the
    // waveform of the finished note (so it needn't be decoded again).
    let analyser = null
    let buf = null
    try {
      const AC = window.AudioContext || window.webkitAudioContext
      r.ac = new AC()
      analyser = r.ac.createAnalyser()
      analyser.fftSize = 1024
      r.ac.createMediaStreamSource(stream).connect(analyser)
      buf = new Uint8Array(analyser.fftSize)
    } catch { analyser = null }
    recorder.ondataavailable = (e) => { if (e.data?.size) r.chunks.push(e.data) }
    recorder.onstop = async () => {
      stream.getTracks().forEach((t) => t.stop())
      clearInterval(r.timer)
      r.ac?.close?.().catch?.(() => {})
      recRef.current = null
      setRec(null)
      if (!r.keep || !r.chunks.length) return
      const secs = ((r.end || Date.now()) - r.start) / 1000
      const mime = (recorder.mimeType || type || 'audio/webm').split(';')[0]
      const ext = mime.includes('mp4') ? 'm4a' : mime.includes('ogg') ? 'ogg' : 'webm'
      const file = new File(r.chunks, `Voice message ${fmtClock(secs).replace(':', 'm')}s.${ext}`, { type: mime })
      if (r.keep === 'review') {
        setReview({ file, url: URL.createObjectURL(file), secs, peaks: r.levels.length ? shapeBars(r.levels) : null })
        return
      }
      setBusy(true)
      try { await onSend('', [file]) } catch (e) { setErr(e.message || 'Could not send the voice message') } finally { setBusy(false) }
    }
    recorder.start(250)
    r.timer = setInterval(() => {
      if (analyser) {
        analyser.getByteTimeDomainData(buf)
        let sum = 0
        for (let i = 0; i < buf.length; i++) { const v = (buf[i] - 128) / 128; sum += v * v }
        r.levels.push(Math.min(1, Math.sqrt(sum / buf.length) * 3.2))
      }
      setRec({ secs: (Date.now() - r.start) / 1000, levels: r.levels.slice(-LIVE_BARS) })
    }, 100)
    recRef.current = r
    setRec({ secs: 0, levels: [] })
  }
  // keep: false = throw it away, 'send' = send at once, 'review' = listen first.
  function stopRec(keep) {
    const r = recRef.current
    if (!r) return
    r.keep = keep
    r.end = Date.now()
    try { r.recorder.state !== 'inactive' ? r.recorder.stop() : r.recorder.onstop?.() } catch { /* already stopped */ }
  }
  const dropReview = () => { if (review) URL.revokeObjectURL(review.url); setReview(null) }
  const sendReview = async () => {
    if (!review || busy) return
    setBusy(true); setErr('')
    try { await onSend('', [review.file]); URL.revokeObjectURL(review.url); setReview(null) } catch (e) { setErr(e.message || 'Could not send the voice message') } finally { setBusy(false) }
  }

  return (
    <div className={`qry-wa-foot ${drag ? 'is-drag' : ''}`}
      onDragOver={(e) => { if (disabled) return; if ([...(e.dataTransfer?.types || [])].includes('Files')) { e.preventDefault(); setDrag(true) } }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setDrag(false) }}
      onDrop={(e) => { if (disabled) return; e.preventDefault(); setDrag(false); addFiles(e.dataTransfer?.files) }}>
      {err && !tray.length && <div className="qry-wa-err" role="alert">{err}</div>}
      <input ref={pickRef} type="file" multiple hidden accept={imagesOnly ? 'image/*' : undefined} onChange={(e) => { addFiles(e.target.files); e.target.value = '' }} />
      {tray.length > 0 && (
        <SendPreview items={tray} max={MAX_FILES} text={text} onText={setText} onSend={send} onClose={clearTray}
          onRemove={dropItem} onAdd={() => pickRef.current?.click()} onPaste={pasteFiles} busy={busy} err={err} />
      )}
      {rec ? (
        <div className="qry-wa-inputrow qry-rec">
          <button type="button" className="qry-wa-tool qry-rec-bin" onClick={() => stopRec(false)} aria-label="Delete the recording" title="Delete"><TrashIcon /></button>
          <span className="qry-rec-live" role="status" aria-label={`Recording, ${fmtClock(rec.secs)}`}>
            <span className="qry-rec-dot" />
            <span className="qcm-rec-time">{fmtClock(rec.secs)}</span>
            <span className="qcm-live" aria-hidden="true">
              {rec.levels.map((l, i) => <span key={i} style={{ height: `${Math.max(12, Math.round(l * 100))}%` }} />)}
            </span>
          </span>
          <button type="button" className="qry-wa-tool qcm-stop" onClick={() => stopRec('review')} aria-label="Stop and listen before sending" title="Stop — listen before sending"><StopIcon /></button>
          <button type="button" className="qry-wa-send" onClick={() => stopRec('send')} aria-label="Send the voice message" title="Send now"><SendIcon /></button>
        </div>
      ) : review ? (
        <div className="qry-wa-inputrow qry-rec">
          <button type="button" className="qry-wa-tool qry-rec-bin" onClick={dropReview} disabled={busy} aria-label="Delete the recording" title="Delete"><TrashIcon /></button>
          <div className="qcm-review">
            <VoicePlayer src={review.url} blob={review.file} peaks={review.peaks} duration={review.secs} name={review.file.name} />
          </div>
          <button type="button" className="qry-wa-send" onClick={sendReview} disabled={busy} aria-label="Send the voice message" title="Send"><SendIcon /></button>
        </div>
      ) : (
        <div className="qry-wa-inputrow">
          <button type="button" className="qry-wa-tool" onClick={() => pickRef.current?.click()} disabled={disabled || busy} aria-label={imagesOnly ? 'Add images' : 'Add files'} title={imagesOnly ? 'Add images' : 'Add files'}>
            <PlusIcon />
          </button>
          <textarea ref={ref} className="qry-wa-input" rows={1} value={text} maxLength={2000} disabled={disabled}
            placeholder={placeholder} aria-label="Message"
            onChange={(e) => setText(e.target.value)}
            onPaste={pasteFiles}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send() } }} />
          {!imagesOnly && (
            <button type="button" className="qry-wa-tool qry-wa-mic" onClick={startRec} disabled={disabled || busy} aria-label="Record a voice message" title="Voice message">
              <MicIcon />
            </button>
          )}
          <button type="button" className="qry-wa-send" onClick={send} disabled={disabled || busy || (!text.trim() && !tray.length)} aria-label="Send">
            <SendIcon />
          </button>
        </div>
      )}
    </div>
  )
}

// ---------------- the user's own Query page ----------------
const svg = (d) => <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d={d} /></svg>
const STAT_CARDS = [
  { id: 'open', label: 'Open', theme: 'amber', icon: svg('M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm1 10.6 3.2 3.2-1.4 1.4L11 13.4V6h2v6.6z') },
  { id: 'resolved', label: 'Resolved', theme: 'green', icon: svg('M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm-2 15-5-5 1.4-1.4 3.6 3.6 7.6-7.6L19 8l-9 9z') },
  { id: 'closed', label: 'Closed', theme: 'purple', icon: svg('M17 9V7a5 5 0 0 0-10 0v2H5v13h14V9h-2zM9 7a3 3 0 0 1 6 0v2H9V7zm4 9.7V19h-2v-2.3a2 2 0 1 1 2 0z') },
]
// The page: the three counts and "My queries" on the left. Picking a query (or
// "＋ New query") opens its chat as a full-height panel filling the right side,
// edge to edge; with nothing picked there is no chat panel at all.
export function QueryPage() {
  const [data, setData] = useState(null)   // { queries, messages }
  const [err, setErr] = useState('')
  const [sel, setSel] = useState(null)     // null | query id (string) | 'new'
  const [filter, setFilter] = useState('')  // '' = all · open · resolved · closed (the three cards)
  const load = useCallback(async () => {
    try { setData(await adminApi.myQueries()); setErr('') } catch (e) { setErr(e.message || 'Could not load your queries') }
  }, [])
  useEffect(() => { load() }, [load])
  usePoll(load)
  const queries = data?.queries || []
  const byId = useMemo(() => Object.fromEntries(queries.map((q) => [String(q.id), q])), [queries])
  const counts = useMemo(() => queries.reduce((c, q) => ({ ...c, [q.status]: (c[q.status] || 0) + 1 }), {}), [queries])
  const shown = filter ? queries.filter((q) => q.status === filter) : queries
  const cur = sel && sel !== 'new' ? byId[sel] : null
  const thread = useMemo(() => (cur ? (data?.messages || []).filter((m) => String(m.query_id) === String(cur.id)) : []), [data, cur])
  const send = async (body, files) => {
    const r = await adminApi.sendQuery(body, { files, queryId: cur ? cur.id : null, newQuery: sel === 'new' })
    // Show it at once, then re-read so the list and statuses catch up.
    setData((d) => d ? { ...d, messages: [...d.messages, r.message] } : d)
    if (sel === 'new' && r.queryId) setSel(String(r.queryId))
    load()
  }
  // The page fills exactly the rest of the window (the user's call, 2026-11-16):
  // the cards stay put, only the query list and the chat's messages scroll, and
  // the typing bar never leaves the bottom. --qry-top = where the page starts.
  const pageRef = useRef(null)
  useLayoutEffect(() => {
    const el = pageRef.current
    if (!el) return undefined
    const fit = () => {
      const sc = el.closest('.adm-content')
      const top = el.getBoundingClientRect().top + (sc?.scrollTop || 0) + window.scrollY
      el.style.setProperty('--qry-top', `${Math.max(0, Math.round(top))}px`)
    }
    fit()
    window.addEventListener('resize', fit)
    return () => window.removeEventListener('resize', fit)
  }, [])
  const stage = stageOf(cur, thread)
  return (
    <section ref={pageRef} className={`qry-page qry-page--fit is-split ${sel ? 'has-sel' : ''}`}>
      <div className="qry-side">
        {/* Just the three counts, in the dashboard's own KPI-card style (.sdc). */}
        <div className="sdc-grid qry-cards">
          {STAT_CARDS.map((c) => (
            // Each card filters the list below; clicking the picked one again shows all.
            <button key={c.id} type="button" className={`sdc sdc--${c.theme} qry-card ${filter === c.id ? 'is-on' : ''} ${filter && filter !== c.id ? 'is-dim' : ''}`}
              aria-pressed={filter === c.id} title={filter === c.id ? 'Show all queries' : `Show ${c.label.toLowerCase()} queries only`}
              onClick={() => setFilter((f) => (f === c.id ? '' : c.id))}>
              <span className="sdc-icon">{c.icon}</span>
              <div className="sdc-title">{c.label}</div>
              <div className="sdc-num">{String(counts[c.id] || 0).padStart(2, '0')}</div>
            </button>
          ))}
        </div>
        <div className="qry-side-head">
          <h2 className="qry-h2">My queries{filter && <span className="qry-h2-filter"> · {STATUS_LABEL[filter]}</span>}</h2>
          <button type="button" className="qry-btn qry-btn--new" onClick={() => setSel('new')}>＋ New query</button>
        </div>
        {err && <div className="qry-err">{err}</div>}
        {data === null && !err ? <div className="qry-muted">Loading…</div>
          : queries.length === 0 ? <div className="qry-muted">No queries yet — press “New query” to ask the developer.</div>
          : shown.length === 0 ? <div className="qry-muted">No {STATUS_LABEL[filter].toLowerCase()} queries.</div> : (
            <ul className="qry-mylist">
              {shown.map((q) => (
                <li key={q.id}>
                  <button type="button" className={`qry-mylist-row ${String(q.id) === sel ? 'is-sel' : ''}`} onClick={() => setSel(String(q.id))}>
                    <span className="qry-mylist-id">#{q.id}</span>
                    <span className="qry-mylist-sub" title={q.subject}>{q.subject || '—'}</span>
                    {q.user_unread > 0 && <span className="qry-desk-unread">{q.user_unread}</span>}
                    <span className={`qry-pill qry-pill--${q.status}`}>{STATUS_LABEL[q.status]}</span>
                    <span className="qry-mylist-when">{fmtWhen(q.last_msg_at || q.created_at)}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
      </div>

      {/* The chat panel is always there; with nothing picked it says so. */}
      {!sel && (
        <div className="qry-panel qry-panel--idle" aria-label="Query chat">
          <div className="qry-idle">
            <span className="qry-idle-ico"><DevIcon /></span>
            <b>Select any query</b>
            <span>Pick a query on the left to see everything you sent and the developer’s replies — or start a New query.</span>
          </div>
        </div>
      )}
      {sel && (
        <div className="qry-panel" aria-label="Query chat">
          {/* No title bar — just the ticket's one status (back arrow on phones only). */}
          <div className="qry-stagebar">
            <button type="button" className="qry-panel-back" onClick={() => setSel(null)} aria-label="Back to my queries">‹</button>
            <span className={`qry-stage qry-stage--${stage}`} role="status">{STAGE_LABEL[stage]}</span>
          </div>
          <ChatThread messages={thread} mineSide="user" queriesById={byId}
            empty={<><b>{cur ? 'No messages yet' : 'Ask the developer anything'}</b><span>Type, paste a screenshot, add files with ＋, or record a voice message.</span></>} />
          {cur?.status === 'closed' ? (
            <div className="qry-wa-foot qry-closed">
              <span>This query is closed.</span>
              <button type="button" className="qry-btn qry-btn--new" onClick={() => setSel('new')}>＋ Start a new query</button>
            </div>
          ) : (
            <Composer key={sel} onSend={send} disabled={data === null} />
          )}
        </div>
      )}
    </section>
  )
}

// ---------------- Developer → Query ----------------
// The four filter cards (the user's page has three; the desk adds All).
const DESK_CARDS = [
  ...STAT_CARDS,
  { id: '', label: 'All', theme: 'blue', icon: svg('M4 6h16v2H4V6zm0 5h16v2H4v-2zm0 5h16v2H4v-2z') },
]

export function QueryDesk() {
  const [status, setStatus] = useState('open')
  const [q, setQ] = useState('')
  const [list, setList] = useState(null)   // { queries, counts, unread }
  const [sel, setSel] = useState(null)     // selected query id (string)
  const [thread, setThread] = useState(null) // { query, messages }
  const [busy, setBusy] = useState('')
  const [err, setErr] = useState('')
  // Phones (the user's call, 2026-11-17): an open chat fills the rest of the screen
  // above the bottom bar — header, actions and the typing bar stay put, only the
  // messages scroll. --qry-top = where the desk starts (same trick as the user's page).
  const deskRef = useRef(null)
  useLayoutEffect(() => {
    const el = deskRef.current
    if (!el) return undefined
    const fit = () => {
      const sc = el.closest('.adm-content')
      const top = el.getBoundingClientRect().top + (sc?.scrollTop || 0) + window.scrollY
      el.style.setProperty('--qry-top', `${Math.max(0, Math.round(top))}px`)
    }
    fit()
    window.addEventListener('resize', fit)
    return () => window.removeEventListener('resize', fit)
  }, [sel])
  const loadList = useCallback(async () => {
    try { setList(await adminApi.queries({ status, q: q.trim() })); setErr('') } catch (e) { setErr(e.message || 'Could not load queries') }
  }, [status, q])
  const loadThread = useCallback(async (id) => {
    if (!id) return
    try { setThread(await adminApi.queryThread(id)) } catch (e) { setErr(e.message || 'Could not open the query') }
  }, [])
  useEffect(() => { const t = setTimeout(loadList, q ? 250 : 0); return () => clearTimeout(t) }, [loadList, q])
  useEffect(() => { setThread(null); loadThread(sel) }, [sel, loadThread])
  usePoll(() => { loadList(); if (sel) loadThread(sel) })

  const reply = async (body, files) => {
    const r = await adminApi.replyQuery(sel, body, files)
    setThread((t) => t ? { ...t, messages: [...t.messages, r.message] } : t)
    loadList()
  }
  const setQueryStatus = async (s) => {
    setBusy(s)
    try { await adminApi.setQueryStatus(sel, s); await Promise.all([loadThread(sel), loadList()]) } catch (e) { setErr(e.message || 'Could not update the query') } finally { setBusy('') }
  }
  const counts = list?.counts || {}
  const cur = thread?.query
  // Same layout as the user's Query page (the user's call, 2026-11-15): four
  // colour cards that filter, a search, who asked what — and the chat panel
  // always open on the right.
  return (
    <section ref={deskRef} className={`qry-page qry-desk-v3 is-split ${sel ? 'has-sel' : ''}`}>
      <div className="qry-side">
        <div className="sdc-grid qry-cards">
          {DESK_CARDS.map((c) => (
            <button key={c.id || 'all'} type="button" aria-pressed={status === c.id}
              className={`sdc sdc--${c.theme} qry-card ${status === c.id ? 'is-on' : 'is-dim'}`} onClick={() => setStatus(c.id)}>
              <span className="sdc-icon">{c.icon}</span>
              <div className="sdc-title">{c.label}</div>
              <div className="sdc-num">{String((c.id ? counts[c.id] : counts.all) ?? 0).padStart(2, '0')}</div>
            </button>
          ))}
        </div>
        <div className="qry-side-head"><h2 className="qry-h2">Support tickets</h2></div>
        <input className="qry-desk-search qry-desk-search--v3" type="search" placeholder="Search name, words or #id…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search queries" />
        {err && <div className="qry-err">{err}</div>}
        <div className="qry-desk-rows qry-desk-rows--v3">
          {list === null ? <div className="qry-muted">Loading…</div>
            : list.queries.length === 0 ? <div className="qry-muted">No {status ? STATUS_LABEL[status].toLowerCase() : ''} queries.</div>
              : list.queries.map((r) => (
                <button key={r.id} type="button" className={`qry-desk-row ${String(r.id) === String(sel) ? 'is-sel' : ''}`} onClick={() => setSel(String(r.id))}>
                  <span className="qry-desk-av">{initials(r.author_name)}</span>
                  <span className="qry-desk-main">
                    <span className="qry-desk-top">
                      <b>{r.author_name}</b><em>{roleLabel(r.author_role)}</em>
                      <time>{fmtWhen(r.last_msg_at)}</time>
                    </span>
                    <span className="qry-desk-bottom">
                      <span className="qry-desk-id">#{r.id}</span>
                      <span className="qry-desk-last">{r.last_body || r.subject}</span>
                      {r.dev_unread > 0 && <span className="qry-desk-unread">{r.dev_unread}</span>}
                      <span className={`qry-pill qry-pill--${r.status}`}>{STATUS_LABEL[r.status]}</span>
                    </span>
                  </span>
                </button>
              ))}
        </div>
      </div>

      {!sel ? (
        <div className="qry-panel qry-panel--idle" aria-label="Query chat">
          <div className="qry-idle">
            <span className="qry-idle-ico"><DevIcon /></span>
            <b>Select any query</b>
            <span>Pick a query on the left to read the whole conversation, reply, and mark it Resolved or Closed.</span>
          </div>
        </div>
      ) : (
        <div className="qry-panel" aria-label="Query chat">
          <div className="qry-wa-head">
            <button type="button" className="qry-panel-back" onClick={() => setSel(null)} aria-label="Back to the list">‹</button>
            <span className="qry-wa-avatar qry-wa-avatar--user">{initials(cur?.author_name)}</span>
            <div className="qry-wa-who">
              <b>{cur ? `${cur.author_name} · #${cur.id}` : `Query #${sel}`}</b>
              <span>{cur ? `${roleLabel(cur.author_role)} · opened ${dayLabel(cur.created_at)}, ${fmtTime(cur.created_at)}` : 'Loading…'}</span>
            </div>
            {cur && <span className={`qry-pill qry-pill--${cur.status} qry-pill--head`}>{STATUS_LABEL[cur.status]}</span>}
            <button type="button" className="qry-panel-x" onClick={() => setSel(null)} aria-label="Close the chat">×</button>
          </div>
          {cur && (
            <div className="qry-desk-actions">
              {cur.status === 'open' && <button type="button" className="qry-btn qry-btn--resolve" disabled={!!busy} onClick={() => setQueryStatus('resolved')}>{busy === 'resolved' ? 'Saving…' : '✓ Mark resolved'}</button>}
              {cur.status !== 'closed' && <button type="button" className="qry-btn qry-btn--close" disabled={!!busy} onClick={() => setQueryStatus('closed')}>{busy === 'closed' ? 'Saving…' : 'Close ticket'}</button>}
              {cur.status !== 'open' && <button type="button" className="qry-btn qry-btn--ghost" disabled={!!busy} onClick={() => setQueryStatus('open')}>{busy === 'open' ? 'Saving…' : 'Reopen'}</button>}
              {cur.resolved_by && <span className="qry-desk-note">Resolved by {cur.resolved_by}{cur.closed_by ? ` · closed by ${cur.closed_by}` : ''}</span>}
            </div>
          )}
          <ChatThread messages={thread?.messages || []} mineSide="developer" empty={thread ? 'No messages.' : 'Loading…'} />
          <Composer onSend={reply} disabled={!cur || cur.status === 'closed'}
            placeholder={cur?.status === 'closed' ? 'Closed — reopen it to reply' : 'Reply to the user'} />
        </div>
      )}
    </section>
  )
}
