// WhatsApp-style media for the Query chat and the Team chat. Both chats use
// Composer + Attachment from QueryChat.jsx, and those use the pieces here:
//
//   VoicePlayer  ▶ + waveform + length. Tap or drag the wave to jump; 1× / 1.5× / 2×
//                while it plays. Only one plays at a time.
//   DocCard      a document inside a bubble — PDFs show their first page and how
//                many pages; every file gets a coloured type badge (PDF red, Word
//                blue, Excel green, PowerPoint orange) and a download button.
//   SendPreview  the screen that opens over the chat when files are added (picked,
//                pasted or dropped): a big preview of the picked one, a caption,
//                thumbnails of all of them (× removes, ＋ adds more), and send.
//   MediaViewer  a photo or PDF opened full size, with Download.
//
// PDF pages are drawn to pictures with PDF.js (pdfjs-dist), loaded only when the
// first PDF shows up — browsers' own PDF viewers don't work in a frame on phones.
// The waveform comes from the Web Audio API.
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import './chatmedia.css'

export const fmtSize = (n) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : n >= 1024 ? `${Math.round(n / 1024)} KB` : `${n || 0} B`)
// 0:07 — `up` rounds a total length up, so a half-second clip says 0:01, not 0:00.
const clock = (sec, up = false) => {
  const s = Number.isFinite(sec) && sec > 0 ? (up ? Math.ceil(sec - 0.25) || 1 : Math.floor(sec)) : 0
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

const ico = (d, size = 20) => (
  <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true"><path fill="currentColor" d={d} /></svg>
)
const PlayIcon = () => ico('M8 5.2v13.6a1 1 0 0 0 1.5.86l11-6.8a1 1 0 0 0 0-1.72l-11-6.8A1 1 0 0 0 8 5.2z', 22)
const PauseIcon = () => ico('M7 5h3.5v14H7zm6.5 0H17v14h-3.5z', 22)
const MicIcon = () => ico('M12 15a3.5 3.5 0 0 0 3.5-3.5v-6a3.5 3.5 0 1 0-7 0v6A3.5 3.5 0 0 0 12 15zm6-3.5a6 6 0 0 1-12 0H4a8 8 0 0 0 7 7.9V22h2v-2.6a8 8 0 0 0 7-7.9h-2z', 18)
const MusicIcon = () => ico('M12 3v10.6A4 4 0 1 0 14 17V7h4V3h-6z', 18)
const DownloadIcon = () => ico('M11 4h2v8.2l3.3-3.3 1.4 1.4L12 16l-5.7-5.7 1.4-1.4 3.3 3.3V4zM5 18h14v2H5z', 18)
const CloseIcon = () => ico('M18.3 5.7 12 12l6.3 6.3-1.4 1.4L10.6 13.4 4.3 19.7 2.9 18.3 9.2 12 2.9 5.7l1.4-1.4 6.3 6.3 6.3-6.3z', 20)
const PlusIcon = () => ico('M11 5h2v6h6v2h-6v6h-2v-6H5v-2h6z', 22)
const SendIcon = () => ico('M3.4 20.4 21 12 3.4 3.6 3.4 10l12.6 2-12.6 2z', 22)
const FileIcon = () => ico('M6 2h8l6 6v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2zm7 1.5V9h5.5L13 3.5z', 22)

// ---- what kind of file is it ----
export function fileType(name, mime = '') {
  const ext = (String(name || '').match(/\.([a-z0-9]{1,8})$/i)?.[1] || '').toLowerCase()
  const isPdf = mime === 'application/pdf' || ext === 'pdf'
  const label = isPdf ? 'PDF' : (ext || String(mime.split('/')[1] || 'file').replace(/^x-/, '').slice(0, 5)).toUpperCase()
  const tone = isPdf ? 'red'
    : /^(docx?|odt|rtf|pages)$/.test(ext) ? 'blue'
      : /^(xlsx?|xlsm|csv|ods|numbers)$/.test(ext) ? 'green'
        : /^(pptx?|odp|key)$/.test(ext) ? 'orange'
          : /^(zip|rar|7z|gz|tar)$/.test(ext) ? 'grey' : 'violet'
  return { ext, label, tone, isPdf }
}
const saveAs = (url, name) => {
  const a = document.createElement('a')
  a.href = url; a.download = name || 'file'
  document.body.appendChild(a); a.click(); a.remove()
}

// ---- PDFs, drawn to pictures with PDF.js ----
// One background worker for every PDF; each PDF is opened, drawn and closed
// again, so a chat full of PDFs doesn't keep them all in memory.
let pdfjsP = null
const loadPdfjs = () => (pdfjsP ||= Promise.all([
  import('pdfjs-dist/legacy/build/pdf.min.mjs'),
  import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url'),
]).then(([lib, workerUrl]) => {
  lib.GlobalWorkerOptions.workerSrc = workerUrl.default
  return { lib, worker: new lib.PDFWorker({ name: 'chat-pdf' }) }
}).catch((e) => { pdfjsP = null; throw e }))
async function openPdf(blob) {
  const { lib, worker } = await loadPdfjs()
  const data = new Uint8Array(await blob.arrayBuffer())
  return lib.getDocument({ data, worker, isEvalSupported: false }).promise
}
// Page n as a JPEG `width` pixels wide → { url, ratio: height ÷ width }.
async function drawPage(doc, n, width) {
  const page = await doc.getPage(n)
  const base = page.getViewport({ scale: 1 })
  const viewport = page.getViewport({ scale: width / base.width })
  const canvas = document.createElement('canvas')
  canvas.width = Math.ceil(viewport.width)
  canvas.height = Math.ceil(viewport.height)
  await page.render({ canvas, canvasContext: canvas.getContext('2d'), viewport }).promise
  const img = await new Promise((res) => canvas.toBlob(res, 'image/jpeg', 0.88))
  canvas.width = 0; canvas.height = 0   // let the browser free the pixels now
  page.cleanup()
  return { url: URL.createObjectURL(img), ratio: viewport.height / viewport.width }
}
// The first page as a picture + how many pages — worked out once per file.
const coverCache = new WeakMap()
export function pdfCover(blob) {
  if (!blob) return Promise.resolve(null)
  if (!coverCache.has(blob)) {
    coverCache.set(blob, (async () => {
      const doc = await openPdf(blob)
      try { return { ...(await drawPage(doc, 1, 640)), pages: doc.numPages } } finally { doc.destroy() }
    })().catch(() => null))
  }
  return coverCache.get(blob)
}
// { url, ratio, pages } once drawn · false if the PDF can't be read · null meanwhile.
function usePdfCover(blob, on) {
  const [v, setV] = useState(null)
  useEffect(() => {
    setV(null)
    if (!on || !blob) return undefined
    let live = true
    pdfCover(blob).then((r) => { if (live) setV(r || false) })
    return () => { live = false }
  }, [blob, on])
  return v
}
// true once the element is on (or near) the screen.
function useNear(ref) {
  const [near, setNear] = useState(false)
  useEffect(() => {
    if (near) return undefined
    const el = ref.current
    if (!el || typeof IntersectionObserver === 'undefined') { setNear(true); return undefined }
    const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) { setNear(true); io.disconnect() } }, { rootMargin: '300px' })
    io.observe(el)
    return () => io.disconnect()
  }, [near, ref])
  return near
}
const pagesText = (n) => (n ? `${n} page${n === 1 ? '' : 's'}` : '')

// One page of an open PDF, drawn when it scrolls near the screen at the width it
// is shown (sharp on retina screens).
function PdfPage({ doc, n }) {
  const ref = useRef(null)
  const near = useNear(ref)
  const [img, setImg] = useState(null)   // { url, ratio } · false = could not draw
  useEffect(() => {
    if (!near) return undefined
    let live = true
    let url = null
    const w = Math.min(1800, Math.round((ref.current?.clientWidth || 800) * (window.devicePixelRatio || 1)))
    drawPage(doc, n, w).then((r) => { url = r.url; if (live) setImg(r); else URL.revokeObjectURL(r.url) }).catch(() => { if (live) setImg(false) })
    return () => { live = false; if (url) URL.revokeObjectURL(url) }
  }, [near, doc, n])
  return (
    <div ref={ref} className="qcm-page" style={{ aspectRatio: `1 / ${img ? img.ratio : 1.414}` }}>
      {img ? <img src={img.url} alt={`Page ${n}`} />
        : img === false ? <span className="qcm-page-msg">Page {n} could not be shown</span>
          : <span className="qcm-spin qcm-spin--dark" />}
    </div>
  )
}
// Every page of a PDF, one under the other (the viewer and the send preview).
function PdfPages({ blob }) {
  const [doc, setDoc] = useState(null)   // null = opening · false = can't read it
  useEffect(() => {
    setDoc(null)
    if (!blob) return undefined
    let live = true
    let opened = null
    openPdf(blob).then((d) => { opened = d; if (live) setDoc(d); else d.destroy() }, () => { if (live) setDoc(false) })
    return () => { live = false; opened?.destroy() }
  }, [blob])
  if (doc === false) return <div className="qcm-pages-msg">This PDF can’t be shown here — use Download to open it.</div>
  if (!doc) return <div className="qcm-pages-msg"><span className="qcm-spin qcm-spin--dark" /></div>
  return <div className="qcm-pages">{Array.from({ length: doc.numPages }, (_, i) => <PdfPage key={i} doc={doc} n={i + 1} />)}</div>
}

// ---- sound: length + waveform ----
export const BARS = 36
// Bar heights 0…1 from any list of loudness levels: squeezed (or stretched) to
// `bars` bars, scaled to the loudest one, never flat on the floor.
export function shapeBars(levels, bars = BARS) {
  if (!levels || !levels.length) return Array(bars).fill(0.14)
  const out = []
  for (let b = 0; b < bars; b++) {
    const from = Math.floor((b * levels.length) / bars)
    const to = Math.max(from + 1, Math.floor(((b + 1) * levels.length) / bars))
    let m = 0
    for (let i = from; i < to && i < levels.length; i++) m = Math.max(m, levels[i])
    out.push(m)
  }
  const max = Math.max(...out) || 1
  return out.map((v) => Math.max(0.14, v / max))
}
// A recording's length and waveform, worked out once per file. Recordings made in
// the browser (WebM) carry no length in their header — a plain <audio> shows 0:00
// for them — so the length comes from decoding the sound itself.
const audioCache = new WeakMap()
export function audioInfo(blob) {
  if (!blob) return Promise.resolve(null)
  if (!audioCache.has(blob)) {
    audioCache.set(blob, (async () => {
      const OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext
      if (!OAC) return null
      const buf = await blob.arrayBuffer()
      const ctx = new OAC(1, 1, 44100)
      const audio = await new Promise((res, rej) => {
        const p = ctx.decodeAudioData(buf, res, rej)
        if (p && typeof p.then === 'function') p.then(res, rej)
      })
      const data = audio.getChannelData(0)
      const size = Math.max(1, Math.floor(data.length / BARS))
      const step = Math.max(1, Math.floor(size / 600))
      const peaks = []
      for (let b = 0; b < BARS; b++) {
        let peak = 0
        for (let i = b * size, end = Math.min(data.length, (b + 1) * size); i < end; i += step) { const v = Math.abs(data[i]); if (v > peak) peak = v }
        peaks.push(peak)
      }
      return { duration: audio.duration, peaks: shapeBars(peaks) }
    })().catch(() => null))
  }
  return audioCache.get(blob)
}

let playingNow = null   // the one <audio> playing — starting another pauses it

// ▶ + waveform + length. `blob` (the file) gives the waveform and true length;
// `peaks` / `duration`, when already known (a fresh recording), skip that work.
export function VoicePlayer({ src, blob, name = '', peaks: givenPeaks, duration: givenDur }) {
  const aRef = useRef(null)
  const waveRef = useRef(null)
  const dragging = useRef(false)
  const [info, setInfo] = useState(null)
  const [elDur, setElDur] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [t, setT] = useState(0)
  const [rate, setRate] = useState(1)
  useEffect(() => {
    if (givenPeaks && givenDur) return undefined
    let live = true
    audioInfo(blob).then((i) => { if (live) setInfo(i) })
    return () => { live = false }
  }, [blob, givenPeaks, givenDur])
  // Smooth progress while playing (timeupdate only fires a few times a second).
  useEffect(() => {
    if (!playing) return undefined
    let raf = 0
    const tick = () => { const a = aRef.current; if (a && !dragging.current) setT(a.currentTime); raf = requestAnimationFrame(tick) }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [playing])
  useEffect(() => () => { if (playingNow === aRef.current) playingNow = null }, [])

  const dur = givenDur || info?.duration || elDur || 0
  const peaks = givenPeaks || info?.peaks || shapeBars(null)
  const frac = dur ? Math.min(1, t / dur) : 0
  const voice = !name || /^voice message/i.test(name)

  const toggle = () => {
    const a = aRef.current
    if (!a) return
    if (!a.paused) { a.pause(); return }
    if (playingNow && playingNow !== a) playingNow.pause()
    playingNow = a
    a.playbackRate = rate
    a.play().catch(() => setPlaying(false))
  }
  const seekFrac = (f) => {
    const a = aRef.current
    if (!a || !dur) return
    const to = Math.min(dur, Math.max(0, f * dur))
    try { a.currentTime = to } catch { /* not seekable yet */ }
    setT(to)
  }
  const fracAt = (e) => { const r = waveRef.current.getBoundingClientRect(); return (e.clientX - r.left) / (r.width || 1) }
  const cycleRate = () => {
    const next = rate === 1 ? 1.5 : rate === 1.5 ? 2 : 1
    setRate(next)
    if (aRef.current) aRef.current.playbackRate = next
  }
  // A player that could not decode the sound still needs a length: browser
  // recordings report Infinity until the player has been to the end once.
  const onMeta = (e) => {
    const a = e.currentTarget
    if (Number.isFinite(a.duration)) { setElDur(a.duration); return }
    const fix = () => {
      if (!Number.isFinite(a.duration)) return
      a.removeEventListener('durationchange', fix)
      setElDur(a.duration)
      a.currentTime = 0
    }
    a.addEventListener('durationchange', fix)
    try { a.currentTime = 1e7 } catch { /* ignore */ }
  }

  return (
    <div className={`qcm-vn${playing ? ' is-playing' : ''}`}>
      <audio ref={aRef} src={src} preload="metadata" onLoadedMetadata={onMeta}
        onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)}
        onEnded={(e) => { setPlaying(false); setT(0); e.currentTarget.currentTime = 0 }} />
      <button type="button" className="qcm-vn-play" onClick={toggle} aria-label={playing ? 'Pause' : 'Play'}>
        {playing ? <PauseIcon /> : <PlayIcon />}
      </button>
      <div className="qcm-vn-mid">
        <div ref={waveRef} className="qcm-vn-wave" role="slider" tabIndex={0} aria-label="Play position"
          aria-valuemin={0} aria-valuemax={Math.round(dur)} aria-valuenow={Math.round(t)} aria-valuetext={clock(t)}
          onPointerDown={(e) => { if (!dur) return; dragging.current = true; e.currentTarget.setPointerCapture?.(e.pointerId); seekFrac(fracAt(e)) }}
          onPointerMove={(e) => { if (dragging.current) seekFrac(fracAt(e)) }}
          onPointerUp={() => { dragging.current = false }} onPointerCancel={() => { dragging.current = false }}
          onKeyDown={(e) => {
            if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return
            e.preventDefault()
            seekFrac((t + (e.key === 'ArrowRight' ? 5 : -5)) / (dur || 1))
          }}>
          {peaks.map((p, i) => <span key={i} className={(i + 0.5) / peaks.length <= frac ? 'is-on' : ''} style={{ height: `${Math.round(p * 100)}%` }} />)}
          <i className="qcm-vn-knob" style={{ left: `${frac * 100}%` }} />
        </div>
        <div className="qcm-vn-foot">
          <span className="qcm-vn-time">{playing || t > 0 ? clock(t) : dur ? clock(dur, true) : '0:00'}</span>
          {!voice && <span className="qcm-vn-name" title={name}>{name}</span>}
        </div>
      </div>
      {playing || t > 0
        ? <button type="button" className="qcm-vn-rate" onClick={cycleRate} aria-label={`Playback speed ${rate}×`}>{rate}×</button>
        : <span className="qcm-vn-badge" aria-hidden="true">{voice ? <MicIcon /> : <MusicIcon />}</span>}
    </div>
  )
}

// ---- documents ----
// A document inside a bubble. A PDF shows the top of its first page (drawn once
// the bubble is near the screen) and opens in the viewer — onOpen(); any other
// file downloads.
export function DocCard({ name, size, mime, url, blob, onOpen }) {
  const ft = fileType(name, mime)
  const ref = useRef(null)
  const near = useNear(ref)
  const cover = usePdfCover(blob, ft.isPdf && near)
  const meta = [pagesText(cover?.pages), ft.label, fmtSize(size)].filter(Boolean).join(' · ')
  const open = () => { if (!url) return; if (ft.isPdf && onOpen) onOpen(); else saveAs(url, name) }
  return (
    <div ref={ref} className={`qcm-doc qcm-tone--${ft.tone}`}>
      {ft.isPdf && cover !== false && (
        <button type="button" className="qcm-pdf" onClick={open} disabled={!url} aria-label={`Open ${name}`}>
          {cover ? <img src={cover.url} alt={`${name} — first page`} /> : <span className="qcm-shimmer" />}
        </button>
      )}
      <div className="qcm-doc-row">
        <button type="button" className="qcm-doc-main" onClick={open} disabled={!url} title={ft.isPdf ? `Open ${name}` : `Download ${name}`}>
          <span className="qcm-badge">{ft.label}</span>
          <span className="qcm-doc-txt"><b>{name}</b><em>{url ? meta : 'Loading…'}</em></span>
        </button>
        {url && <a className="qcm-doc-dl" href={url} download={name} aria-label={`Download ${name}`} title="Download"><DownloadIcon /></a>}
      </div>
    </div>
  )
}

// ---- the screen before sending ----
function Stage({ item }) {
  const { file, kind, url } = item
  const ft = fileType(file.name, file.type)
  if (kind === 'image') return <img className="qcm-stage-img" src={url} alt={file.name} />
  if (kind === 'video') return <video className="qcm-stage-video" src={url} controls />
  if (kind === 'audio') return <div className="qcm-stage-audio"><VoicePlayer src={url} blob={file} name={file.name} /></div>
  if (ft.isPdf) return <div className="qcm-stage-pdf"><PdfPages blob={file} /></div>
  return (
    <div className={`qcm-stage-doc qcm-tone--${ft.tone}`}>
      <span className="qcm-badge qcm-badge--big">{ft.label}</span>
      <b>{file.name}</b>
      <em>No preview available</em>
      <span>{ft.label} · {fmtSize(file.size)}</span>
    </div>
  )
}
function Thumb({ item }) {
  const ft = fileType(item.file.name, item.file.type)
  const cover = usePdfCover(item.file, ft.isPdf)
  if (item.kind === 'image') return <img src={item.url} alt="" />
  if (item.kind === 'video') return <video src={item.url} muted preload="metadata" />
  if (item.kind === 'audio') return <span className="qcm-thumb-ico"><MusicIcon /><b>AUDIO</b></span>
  if (cover) return <span className="qcm-thumb-pdf"><img src={cover.url} alt="" /><b>PDF</b></span>
  return <span className={`qcm-thumb-ico qcm-tone--${ft.tone}`}><FileIcon /><b>{ft.label}</b></span>
}

// items: [{ key, file, kind, url }] — the files waiting to go. One caption goes
// with all of them as one message. × (or Esc) drops them all; the typed words stay.
export function SendPreview({ items, max, text, onText, onSend, onClose, onRemove, onAdd, onPaste, busy, err }) {
  const [cur, setCur] = useState(items[0]?.key)
  const count = useRef(items.length)
  // Files just added → show the first of them; the shown one removed → a neighbour.
  useEffect(() => {
    if (items.length > count.current) setCur(items[count.current].key)
    else if (!items.some((i) => i.key === cur)) setCur(items[0]?.key)
    count.current = items.length
  }, [items]) // eslint-disable-line react-hooks/exhaustive-deps
  const capRef = useRef(null)
  useEffect(() => { capRef.current?.focus() }, [])
  useEffect(() => {
    const el = capRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 110)}px`
  }, [text])
  // Esc closes this screen only — not the chat around it.
  const closeRef = useRef(onClose)
  closeRef.current = onClose
  useEffect(() => {
    const k = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeRef.current() } }
    window.addEventListener('keydown', k, true)
    return () => window.removeEventListener('keydown', k, true)
  }, [])

  const item = items.find((i) => i.key === cur) || items[0]
  const ft = item ? fileType(item.file.name, item.file.type) : null
  const pages = usePdfCover(item?.file, !!ft?.isPdf)?.pages
  if (!item) return null
  const remove = (key) => {
    const i = items.findIndex((x) => x.key === key)
    if (key === item.key) setCur((items[i + 1] || items[i - 1])?.key)
    onRemove(key)
  }
  const kindLabel = item.kind === 'image' ? 'Photo' : item.kind === 'video' ? 'Video' : item.kind === 'audio' ? 'Audio' : ft.label
  const meta = [pagesText(pages), kindLabel, fmtSize(item.file.size)].filter(Boolean).join(' · ')
  return (
    <div className="qcm-send" role="dialog" aria-label="Preview before sending">
      <header className="qcm-send-head">
        <button type="button" className="qcm-round" onClick={onClose} aria-label="Cancel — don’t send these" title="Cancel"><CloseIcon /></button>
        <div className="qcm-send-title"><b title={item.file.name}>{item.file.name}</b><em>{meta}</em></div>
      </header>
      <div className="qcm-send-stage"><Stage key={item.key} item={item} /></div>
      {err && <div className="qcm-send-err" role="alert">{err}</div>}
      <div className="qcm-send-cap">
        <textarea ref={capRef} rows={1} value={text} maxLength={2000} placeholder="Add a caption…" aria-label="Caption"
          onChange={(e) => onText(e.target.value)} onPaste={onPaste}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); onSend() } }} />
      </div>
      <footer className="qcm-send-foot">
        <div className="qcm-thumbs">
          {items.map((it) => (
            <div key={it.key} className={`qcm-thumb${it.key === item.key ? ' is-on' : ''}`} title={it.file.name}>
              <button type="button" className="qcm-thumb-pick" onClick={() => setCur(it.key)} aria-label={`Show ${it.file.name}`}><Thumb item={it} /></button>
              <button type="button" className="qcm-thumb-x" onClick={() => remove(it.key)} aria-label={`Remove ${it.file.name}`}>×</button>
            </div>
          ))}
          {items.length < max && (
            <button type="button" className="qcm-thumb qcm-thumb--add" onClick={onAdd} aria-label="Add more files" title="Add more files"><PlusIcon /></button>
          )}
        </div>
        <button type="button" className="qcm-send-btn" onClick={onSend} disabled={busy}
          aria-label={`Send ${items.length} file${items.length === 1 ? '' : 's'}`} title="Send">
          {busy ? <span className="qcm-spin" /> : <SendIcon />}
          {items.length > 1 && <span className="qcm-send-n">{items.length}</span>}
        </button>
      </footer>
    </div>
  )
}

// ---- a photo or PDF opened full size ----
// item: { url, name, kind: 'image' } or { url, name, kind: 'pdf', blob } or null.
// A PDF shows every page, scrolling; "Open" hands it to the browser's own viewer.
export function MediaViewer({ item, onClose }) {
  const closeRef = useRef(onClose)
  closeRef.current = onClose
  useEffect(() => {
    if (!item) return undefined
    const k = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeRef.current() } }
    window.addEventListener('keydown', k, true)
    return () => window.removeEventListener('keydown', k, true)
  }, [item])
  if (!item) return null
  const pdf = item.kind === 'pdf'
  return createPortal(
    <div className={`qcm-view${pdf ? ' is-pdf' : ''}`} role="dialog" aria-label={item.name} onClick={onClose}>
      <div className="qcm-view-bar" onClick={(e) => e.stopPropagation()}>
        <span title={item.name}>{item.name}</span>
        {pdf && <a href={item.url} target="_blank" rel="noopener noreferrer" title="Open in the browser’s PDF viewer">Open</a>}
        <a href={item.url} download={item.name}><DownloadIcon />Download</a>
        <button type="button" onClick={onClose} aria-label="Close"><CloseIcon /></button>
      </div>
      {pdf
        ? <div className="qcm-view-scroll" onClick={(e) => e.stopPropagation()}><PdfPages blob={item.blob} /></div>
        : <img src={item.url} alt={item.name} onClick={(e) => e.stopPropagation()} />}
    </div>,
    document.body,
  )
}
