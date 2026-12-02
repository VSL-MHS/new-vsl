// Attendance self check-in + breaks (the user's call, 2026-11-15).
//
//   MarkAttendanceModal — opens the camera and asks for the location at once.
//     Take photo → the selfie; the location shows its accuracy. "Mark attendance"
//     fetches the location AGAIN (no cached fix) and sends both fixes with the
//     photo; the server refuses if the two are far apart.
//   BreakConfirm        — "Are you taking a break now?" → starts the break.
//   BreakOverlay        — mounted once per workspace: while a break is open it
//     covers every screen with one card and an "I'm back" button; then a short
//     positive message, and the screen is theirs again. The open break is kept in
//     localStorage (and read from the server on load), so a reload or a second tab
//     shows the same card.
import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { adminApi } from './adminApi.js'
import { Camera, Coffee, MapPin, PartyPopper } from 'lucide-react'

const BREAK_KEY = 'staff-break-since'
const BREAK_EVT = 'staff-break-change'
const readBreak = () => { try { return localStorage.getItem(BREAK_KEY) || '' } catch { return '' } }
function writeBreak(since) {
  try { if (since) localStorage.setItem(BREAK_KEY, since); else localStorage.removeItem(BREAK_KEY) } catch { /* private mode */ }
  window.dispatchEvent(new CustomEvent(BREAK_EVT))
}

const timeOf = (iso) => (iso ? new Date(iso).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true }) : '')

// One location fix. fresh = never reuse a cached position.
function getFix(fresh) {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) { reject(new Error('This browser can’t share a location.')); return }
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({ lat: p.coords.latitude, lng: p.coords.longitude, acc: Math.round(p.coords.accuracy || 0) }),
      (e) => reject(new Error(e.code === 1 ? 'Location is blocked — allow location for this site in the browser, then try again.'
        : e.code === 3 ? 'Getting the location took too long — try again.' : 'Couldn’t get the location — try again.')),
      { enableHighAccuracy: true, timeout: 20000, maximumAge: fresh ? 0 : 60000 },
    )
  })
}

// mode 'in' = Mark attendance, 'out' = Check out — the same photo + location flow.
export function MarkAttendanceModal({ onClose, onDone, mode = 'in' }) {
  const out = mode === 'out'
  const label = out ? 'Check out' : 'Mark attendance'
  const videoRef = useRef(null)
  const streamRef = useRef(null)
  const [camErr, setCamErr] = useState('')
  const [camOn, setCamOn] = useState(false)
  const [shot, setShot] = useState(null)       // { blob, url }
  const [loc, setLoc] = useState(null)         // { lat, lng, acc }
  const [locErr, setLocErr] = useState('')
  const [locBusy, setLocBusy] = useState(true)
  const [step, setStep] = useState('')         // '' | 'recheck' | 'saving'
  const [err, setErr] = useState('')

  const stopCam = useCallback(() => {
    streamRef.current?.getTracks().forEach((t) => t.stop())
    streamRef.current = null
    setCamOn(false)
  }, [])
  const startCam = useCallback(async () => {
    setCamErr('')
    try {
      const s = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: { ideal: 960 } }, audio: false })
      streamRef.current = s
      if (videoRef.current) { videoRef.current.srcObject = s; await videoRef.current.play().catch(() => {}) }
      setCamOn(true)
    } catch (e) {
      setCamErr(e?.name === 'NotAllowedError' ? 'Camera is blocked — allow the camera for this site in the browser, then try again.'
        : 'Couldn’t open the camera.')
    }
  }, [])
  const locate = useCallback(() => {
    setLocBusy(true); setLocErr('')
    getFix(false).then(setLoc).catch((e) => setLocErr(e.message)).finally(() => setLocBusy(false))
  }, [])
  // Ask for both straight away.
  useEffect(() => { startCam(); locate(); return () => stopCam() }, [startCam, locate, stopCam])
  useEffect(() => () => { if (shot?.url) URL.revokeObjectURL(shot.url) }, [shot])

  const take = () => {
    const v = videoRef.current
    if (!v || !v.videoWidth) return
    const w = Math.min(720, v.videoWidth), h = Math.round((v.videoHeight / v.videoWidth) * w)
    const c = document.createElement('canvas'); c.width = w; c.height = h
    const g = c.getContext('2d'); g.translate(w, 0); g.scale(-1, 1) // un-mirror the selfie preview
    g.drawImage(v, 0, 0, w, h)
    c.toBlob((blob) => { if (blob) { setShot({ blob, url: URL.createObjectURL(blob) }); stopCam() } }, 'image/jpeg', 0.8)
  }
  const retake = () => { setShot(null); setErr(''); startCam() }

  const mark = async () => {
    if (!shot || !loc) return
    setErr(''); setStep('recheck')
    try {
      const fresh = await getFix(true) // re-check the location at the moment of marking
      setLoc(fresh)
      setStep('saving')
      const r = await (out ? adminApi.checkOut : adminApi.checkIn)({ photo: shot.blob, lat: fresh.lat, lng: fresh.lng, acc: fresh.acc, pLat: loc.lat, pLng: loc.lng })
      if (out) writeBreak('') // an open break is closed by the check-out
      onDone?.(r?.at)
      onClose()
    } catch (e) {
      setErr(e.message || (out ? 'Couldn’t check out.' : 'Couldn’t mark attendance.')); setStep('')
    }
  }

  const ready = Boolean(shot && loc) && !step
  return createPortal(
    <div className="ms-overlay chk-overlay" onMouseDown={step ? undefined : onClose}>
      <div className="lv-modal chk-modal" onMouseDown={(e) => e.stopPropagation()}>
        <div className="lv-head">
          <h2>{label}</h2>
          <button type="button" className="lv-x" onClick={onClose} aria-label="Close" disabled={Boolean(step)}>✕</button>
        </div>
        <div className="lv-body">
          <div className="chk-cam">
            {shot ? <img src={shot.url} alt="Your photo" />
              : <video ref={videoRef} playsInline muted className={camOn ? '' : 'is-off'} />}
            {!shot && !camOn && <div className="chk-cam-msg">{camErr || 'Opening the camera…'}</div>}
          </div>
          <div className="chk-camrow">
            {shot ? <button type="button" className="adm-btn adm-btn-ghost" onClick={retake} disabled={Boolean(step)}>↺ Retake</button>
              : camErr ? <button type="button" className="adm-btn adm-btn-ghost" onClick={startCam}>Try the camera again</button>
              : <button type="button" className="adm-btn adm-btn-primary" onClick={take} disabled={!camOn}><Camera className="chk-btn-ico" aria-hidden="true" />Take photo</button>}
          </div>
          <div className={`chk-loc${loc ? ' is-ok' : locErr ? ' is-err' : ''}`}>
            <span className="chk-loc-ico"><MapPin aria-hidden="true" /></span>
            <span className="chk-loc-text">
              {step === 'recheck' ? 'Re-checking your location…'
                : loc ? <>Location found <b>±{loc.acc} m</b><small>{loc.lat.toFixed(5)}, {loc.lng.toFixed(5)}</small></>
                : locBusy ? 'Getting your location…' : locErr}
            </span>
            {!loc && !locBusy && <button type="button" className="adm-btn adm-btn-ghost chk-loc-retry" onClick={locate}>Try again</button>}
          </div>
          {err && <div className="lv-err">{err}</div>}
        </div>
        <div className="lv-foot">
          <button type="button" className="adm-btn adm-btn-ghost" onClick={onClose} disabled={Boolean(step)}>Cancel</button>
          <button type="button" className="adm-btn adm-btn-primary" onClick={mark} disabled={!ready}>
            {step === 'recheck' ? 'Checking location…' : step === 'saving' ? (out ? 'Checking out…' : 'Marking…') : label}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  )
}

export function BreakConfirm({ onClose }) {
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const yes = async () => {
    setBusy(true); setErr('')
    try {
      const r = await adminApi.breakAction('start')
      writeBreak(r?.at || new Date().toISOString())
      onClose()
    } catch (e) { setErr(e.message || 'Couldn’t start the break.'); setBusy(false) }
  }
  return createPortal(
    <div className="ms-overlay chk-overlay" onMouseDown={busy ? undefined : onClose}>
      <div className="lv-modal chk-confirm" onMouseDown={(e) => e.stopPropagation()}>
        <div className="chk-confirm-ico chk-ico-tile"><Coffee aria-hidden="true" /></div>
        <h2>Are you taking a break now?</h2>
        <p>We’ll pause your screen until you’re back.</p>
        {err && <div className="lv-err">{err}</div>}
        <div className="chk-confirm-btns">
          <button type="button" className="adm-btn adm-btn-ghost" onClick={onClose} disabled={busy}>No</button>
          <button type="button" className="adm-btn adm-btn-primary" onClick={yes} disabled={busy}>{busy ? 'Starting…' : 'Yes, take a break'}</button>
        </div>
      </div>
    </div>,
    document.body,
  )
}

const BACK_MESSAGES = [
  'Welcome back! Fresh mind, fresh calls — you’ve got this.',
  'Recharged and ready! Let’s make the next hour count.',
  'Great to have you back — every call is a chance to change a life.',
  'Back in action! Small steps, big results. Keep going.',
  'Welcome back, champion! Your energy makes the team stronger.',
  'Break done, focus on — let’s help someone today.',
]

// Mounted once per workspace (setter, health coach, admin).
export function BreakOverlay() {
  const [since, setSince] = useState(readBreak)
  const [back, setBack] = useState('')        // the positive message after "I'm back"
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [, tick] = useState(0)
  useEffect(() => {
    const sync = () => setSince(readBreak())
    const onStorage = (e) => { if (e.key === BREAK_KEY) sync() }
    window.addEventListener(BREAK_EVT, sync)
    window.addEventListener('storage', onStorage)
    // The server is the truth: a break started on another device shows here too.
    adminApi.myCheckins().then((d) => {
      const s = d?.onBreak?.since || ''
      if (s !== readBreak()) writeBreak(s)
    }).catch(() => {})
    return () => { window.removeEventListener(BREAK_EVT, sync); window.removeEventListener('storage', onStorage) }
  }, [])
  useEffect(() => {
    if (!since) return undefined
    const t = setInterval(() => tick((n) => n + 1), 1000)
    return () => clearInterval(t)
  }, [since])
  useEffect(() => {
    if (!back) return undefined
    const t = setTimeout(() => setBack(''), 4500)
    return () => clearTimeout(t)
  }, [back])

  const imBack = async () => {
    setBusy(true); setErr('')
    try {
      await adminApi.breakAction('end')
      writeBreak('')
      setBack(BACK_MESSAGES[Math.floor(Math.random() * BACK_MESSAGES.length)])
    } catch (e) { setErr(e.message || 'Couldn’t end the break — try again.') }
    setBusy(false)
  }

  if (!since && !back) return null
  const secs = since ? Math.max(0, Math.floor((Date.now() - new Date(since).getTime()) / 1000)) : 0
  const clock = `${String(Math.floor(secs / 3600)).padStart(2, '0')}:${String(Math.floor((secs % 3600) / 60)).padStart(2, '0')}:${String(secs % 60).padStart(2, '0')}`
  return createPortal(
    <div className="chk-break" role="dialog" aria-modal="true" aria-label={since ? 'On a break' : 'Welcome back'}>
      {since ? (
        <div className="chk-break-card">
          <div className="chk-break-ico chk-ico-tile"><Coffee aria-hidden="true" /></div>
          <h2>You’re on a break</h2>
          <p>Since {timeOf(since)}</p>
          <div className="chk-break-clock">{clock}</div>
          {err && <div className="lv-err">{err}</div>}
          <button type="button" className="adm-btn adm-btn-primary chk-break-btn" onClick={imBack} disabled={busy}>
            {busy ? 'One moment…' : 'I’m back'}
          </button>
        </div>
      ) : (
        <div className="chk-break-card chk-break-card--back">
          <div className="chk-break-ico chk-ico-tile chk-ico-tile--good"><PartyPopper aria-hidden="true" /></div>
          <h2>{back}</h2>
          <button type="button" className="adm-btn adm-btn-primary chk-break-btn" onClick={() => setBack('')}>Let’s go</button>
        </div>
      )}
    </div>,
    document.body,
  )
}

export { timeOf as checkinTime }
