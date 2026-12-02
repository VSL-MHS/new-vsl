import { useEffect, useRef, useState } from 'react'
import { api } from '../lib/api.js'
import { getLead } from '../lib/session.js'
import { openBooking } from '../lib/booking.js'
import { trackVideo15Min } from '../lib/tracking.js'

const ENV_SRC = import.meta.env.VITE_VSL_SRC || '' // optional fallback
const API_BASE = import.meta.env.VITE_API_URL || '' // prefix for /uploads in prod
const abs = (path) => (path ? `${API_BASE}${path}` : '')

// Permanent VSL video (hosted on Vimeo). Always used unless an admin Vimeo
// link explicitly overrides it — so the page never streams video from the DB.
const DEFAULT_VIMEO_ID = '1202029839'

// iPhone / iPad (every iOS browser is WebKit, incl. the Instagram/Facebook
// in-app browsers). WebKit only lets a video play WITH SOUND or go fullscreen
// when the tap lands INSIDE the Vimeo iframe — taps on our own buttons (in the
// parent page) don't count, so on iOS we hand control to Vimeo's own player.
// (iPadOS reports itself as a Mac — "Macintosh" UA + touch points. A real Mac
// has 0 touch points; an emulated Android phone has an Android UA.)
const IS_IOS = typeof navigator !== 'undefined' && (
  /iP(hone|ad|od)/.test(navigator.userAgent)
  || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1)
)

// Permanent video poster/thumbnail. Served as a static asset from /public, so
// it is fixed in code and the admin panel / DB can never change it.
const PERMANENT_POSTER = '/thumbnail.jpeg'

function unlockBooking(ref) {
  if (ref.current) return
  ref.current = true
  window.dispatchEvent(new CustomEvent('booking-unlock'))
}

// Load the Vimeo Player SDK once (from Vimeo's CDN — no build dependency).
function loadVimeo() {
  return new Promise((resolve) => {
    if (window.Vimeo) return resolve(window.Vimeo)
    const s = document.createElement('script')
    s.src = 'https://player.vimeo.com/api/player.js'
    s.onload = () => resolve(window.Vimeo)
    s.onerror = () => resolve(null)
    document.body.appendChild(s)
  })
}

// True watch percent: sum of the ranges the viewer actually played, relative
// to the video's real duration — works the same for a 2-min or 15-min video
// and isn't inflated by dragging the scrubber forward.
function playedPercent(v) {
  if (!v.duration) return 0
  let secs = 0
  for (let i = 0; i < v.played.length; i++) secs += v.played.end(i) - v.played.start(i)
  return Math.min(100, (secs / v.duration) * 100)
}

// ---- Player + gate + watch-time tracking ----
export default function VslVideo() {
  const [cfg, setCfg] = useState(null)
  const [vPlaying, setVPlaying] = useState(false)
  const [vMuted, setVMuted] = useState(false)
  const [started, setStarted] = useState(false) // first play happened → hide poster
  const [bookReady, setBookReady] = useState(false) // booking unlocked
  const [isFs, setIsFs] = useState(false)           // player in fullscreen
  // iPhone Safari has no Fullscreen API for a <div>, so there we fake it with a
  // fixed, viewport-filling wrapper instead (see vFullscreen).
  const [fakeFs, setFakeFs] = useState(false)
  const videoRef = useRef(null)
  const vimeoWrapRef = useRef(null)
  const vimeoElRef = useRef(null)
  const vimeoPlayerRef = useRef(null)
  const fired = useRef({})
  const lastPercentSent = useRef(0)
  const latestPercent = useRef(0)
  const unlocked = useRef(false)
  // Cumulative *actual* watch time (sums continuous playback only, so pauses
  // and forward seeks aren't counted) → fires the Video15Min pixel once at 900s.
  const watchedSeconds = useRef(0)
  const lastTick = useRef(null)
  const video15Fired = useRef(false)

  // Accumulate real watch time from a timeupdate position, then fire at 900s.
  function accrueWatch(pos) {
    if (lastTick.current != null) {
      const delta = pos - lastTick.current
      if (delta > 0 && delta < 2) watchedSeconds.current += delta // continuous play only
    }
    lastTick.current = pos
    if (!video15Fired.current && watchedSeconds.current >= 900) {
      video15Fired.current = true
      trackVideo15Min()
    }
  }

  useEffect(() => {
    api.config()
      .then((c) => {
        setCfg(c)
        // a permanent Vimeo video always exists, so we never auto-unlock here
      })
      // If the config API is unavailable (e.g. no backend running locally),
      // fall back to the built-in default Vimeo video so the player still plays
      // and gates normally — instead of showing the upload placeholder.
      .catch(() => setCfg({ vimeoId: DEFAULT_VIMEO_ID }))
  }, [])

  function fire(checkpoint, percent) {
    const phone = getLead()?.phone
    if (!phone) return
    if (checkpoint && fired.current[checkpoint]) return
    if (checkpoint) fired.current[checkpoint] = true
    api.progress(phone, checkpoint, Math.round(percent)).catch(() => {})
  }

  // Push the exact current percent (used on pause / tab close so the admin
  // panel shows the precise watch time, not the last 5% step).
  function flushProgress(keepalive = false) {
    const phone = getLead()?.phone
    const pct = latestPercent.current
    if (!phone || pct - lastPercentSent.current < 0.5) return
    lastPercentSent.current = pct
    api.progress(phone, '', Math.round(pct), keepalive).catch(() => {})
  }

  useEffect(() => {
    const onHide = () => flushProgress(true)
    const onVisibility = () => { if (document.visibilityState === 'hidden') flushProgress(true) }
    window.addEventListener('pagehide', onHide)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      window.removeEventListener('pagehide', onHide)
      document.removeEventListener('visibilitychange', onVisibility)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Pause the background video the moment the booking form opens. We don't
  // auto-resume on close — the viewer presses play to continue where they left.
  useEffect(() => {
    const onBookingOpen = () => {
      try { vimeoPlayerRef.current?.pause?.() } catch { /* ignore */ }
      try { videoRef.current?.pause?.() } catch { /* ignore */ }
      flushProgress()
    }
    // Resume from the exact spot when the booking modal closes.
    const onBookingClose = () => {
      try { vimeoPlayerRef.current?.play?.()?.catch?.(() => {}) } catch { /* ignore */ }
      try { videoRef.current?.play?.()?.catch?.(() => {}) } catch { /* ignore */ }
    }
    window.addEventListener('open-booking', onBookingOpen)
    window.addEventListener('close-booking', onBookingClose)
    return () => {
      window.removeEventListener('open-booking', onBookingOpen)
      window.removeEventListener('close-booking', onBookingClose)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Track booking-unlock + fullscreen so the in-player "Book" button can show
  // (the page CTA is hidden while the player is fullscreen).
  useEffect(() => {
    const onUnlock = () => setBookReady(true)
    const onFs = () => setIsFs(Boolean(document.fullscreenElement))
    window.addEventListener('booking-unlock', onUnlock)
    document.addEventListener('fullscreenchange', onFs)
    return () => {
      window.removeEventListener('booking-unlock', onUnlock)
      document.removeEventListener('fullscreenchange', onFs)
    }
  }, [])

  // Booking from inside the player: leave fullscreen, then open the form.
  function bookFromPlayer() {
    if (document.fullscreenElement) document.exitFullscreen?.()
    setFakeFs(false)
    openBooking('player-fullscreen')
  }

  const revealSeconds = cfg?.revealSeconds ?? 900
  const src = abs(cfg?.videoUrl) || ENV_SRC
  const poster = PERMANENT_POSTER // fixed in code — admin/DB cannot override it
  // admin link overrides, else the permanent default (wait for cfg to load
  // so revealSeconds is settled and the player builds only once)
  const vimeoId = cfg ? (cfg.vimeoId || DEFAULT_VIMEO_ID) : null

  // When a Vimeo id is set, embed the player and wire the same watch-time
  // tracking (25/50/75/finished checkpoints, 5% steps, booking-unlock).
  // We build the iframe directly (reliable) and attach the SDK to it.
  useEffect(() => {
    const el = vimeoElRef.current
    if (!vimeoId || !el) return
    let player
    let alive = true
    el.innerHTML = ''
    const iframe = document.createElement('iframe')
    // controls=0 hides Vimeo's native bar — we draw our own (play/mute/full).
    // iOS keeps Vimeo's native controls: there only a tap inside the iframe can
    // start sound or open fullscreen (see IS_IOS).
    iframe.src = `https://player.vimeo.com/video/${vimeoId}?controls=${IS_IOS ? 1 : 0}&title=0&byline=0&portrait=0&dnt=1&playsinline=1`
    iframe.allow = 'autoplay; fullscreen; picture-in-picture'
    iframe.setAttribute('allowfullscreen', '')
    iframe.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;border:0;'
    el.appendChild(iframe)

    loadVimeo().then((Vimeo) => {
      if (!alive || !Vimeo) return
      player = new Vimeo.Player(iframe)
      vimeoPlayerRef.current = player
      // Keep the mute button / "Tap to unmute" prompt in sync with the player.
      // Phones may silently start the video muted, so re-read on play too.
      const syncMuted = () => Promise.all([player.getMuted(), player.getVolume()])
        .then(([m, v]) => alive && setVMuted(Boolean(m) || v === 0))
        .catch(() => {})
      syncMuted()
      player.on('volumechange', syncMuted)
      player.on('play', () => { setVPlaying(true); setStarted(true); syncMuted() })
      player.on('pause', () => { setVPlaying(false); lastTick.current = null; flushProgress() })
      player.on('timeupdate', ({ seconds, percent }) => {
        const pct = Math.min(100, (percent || 0) * 100)
        latestPercent.current = Math.max(latestPercent.current, pct)
        accrueWatch(seconds)
        if (pct >= 25) fire('25', pct)
        if (pct >= 50) fire('50', pct)
        if (pct >= 75) fire('75', pct)
        if (pct - lastPercentSent.current >= 5) { lastPercentSent.current = pct; fire('', pct) }
        if (seconds >= revealSeconds) unlockBooking(unlocked)
      })
      player.on('ended', () => {
        setVPlaying(false); lastTick.current = null; latestPercent.current = 100
        fire('finished', 100); unlockBooking(unlocked)
        // Re-cover the player with the poster so Vimeo's "More from / related
        // videos" end screen never shows. Reset so the play button reappears.
        setStarted(false)
        try { vimeoPlayerRef.current?.unload?.() } catch { /* ignore */ }
      })
    })
    return () => {
      alive = false
      try { player?.destroy?.() } catch { /* ignore */ }
      vimeoPlayerRef.current = null
      if (el) el.innerHTML = ''
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [vimeoId, revealSeconds])

  function onTimeUpdate(e) {
    const v = e.currentTarget
    accrueWatch(v.currentTime)
    if (v.duration) {
      const pct = playedPercent(v)
      latestPercent.current = Math.max(latestPercent.current, pct)
      // Milestones are relative to the video's length (work for any duration).
      if (pct >= 25) fire('25', pct)
      if (pct >= 50) fire('50', pct)
      if (pct >= 75) fire('75', pct)
      if (pct - lastPercentSent.current >= 5) { lastPercentSent.current = pct; fire('', pct) }
    }
    if (v.currentTime >= revealSeconds) unlockBooking(unlocked)
  }

  // Start playback INSIDE the tap so iOS allows sound. iOS only honours an
  // unmuted play() that runs synchronously within the user gesture — any await
  // (network) first makes it "autoplay", which iOS is forced to mute.
  // The tap is on OUR page but the video plays inside Vimeo's cross-origin
  // iframe, so iPhone may still refuse sound. If play() is rejected, start the
  // video muted instead — the "Tap to unmute" button then turns sound on (that
  // second tap works because the video is already playing).
  function playNow() {
    if (vimeoId) {
      const p = vimeoPlayerRef.current
      if (!p) return
      p.setMuted(false).catch(() => {})
      p.setVolume(1).catch(() => {})
      p.play().catch(() =>
        p.setMuted(true)
          .then(() => p.play())
          .then(() => setVMuted(true))
          .catch(() => {}),
      )
    } else {
      videoRef.current?.play?.().catch(() => {})
    }
  }

  // ---- custom Vimeo controls: play / mute / fullscreen ----
  function vTogglePlay() {
    const p = vimeoPlayerRef.current
    if (!p) return
    if (vPlaying) p.pause().catch(() => {})
    else p.play().catch(() => {})
  }
  function vToggleMute() {
    const p = vimeoPlayerRef.current
    if (!p) return
    const next = !vMuted
    // Unmuting also restores volume — a phone may have started it at volume 0.
    if (!next) p.setVolume(1).catch(() => {})
    p.setMuted(next).then(() => setVMuted(next)).catch(() => {})
  }
  function vFullscreen() {
    const el = vimeoWrapRef.current
    if (!el) return
    if (fakeFs) { setFakeFs(false); return }
    // iOS: the Fullscreen API is missing (iPhone) or would need a tap inside the
    // iframe, so always use the CSS full-viewport mode — it needs no permission.
    if (IS_IOS) { setFakeFs(true); return }
    if (document.fullscreenElement || document.webkitFullscreenElement) {
      (document.exitFullscreen || document.webkitExitFullscreen)?.call(document)
      return
    }
    const req = el.requestFullscreen || el.webkitRequestFullscreen
    if (!req) { setFakeFs(true); return } // iPhone: no Fullscreen API for a <div>
    Promise.resolve(req.call(el)).catch(() => setFakeFs(true))
  }

  return (
    <div className="video-frame">
      {vimeoId ? (
        <div className={`vsl-vimeo-wrap${fakeFs ? ' vsl-vimeo-wrap--fs' : ''}`} ref={vimeoWrapRef}>
          <div id="vsl-video" className="vsl-player vsl-vimeo" ref={vimeoElRef} />
          {/* iOS: no poster or Play pill over the iframe — the viewer must tap
              Vimeo's OWN play button (a tap elsewhere on the video doesn't
              start it), which is what lets iOS play it with sound. */}
          {!started && !IS_IOS && (
            <div className="vsl-vimeo-poster" style={{ backgroundImage: `url(${poster})` }} aria-hidden="true" />
          )}
          {!started && !IS_IOS && (
            <button type="button" className="vfx-play-center" aria-label="Play video" onClick={playNow}>
              <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5v14l11-7z" /></svg>
              <span>Play Video</span>
            </button>
          )}
          {!IS_IOS && started && vMuted && (
            <button type="button" className="vfx-unmute" onClick={vToggleMute}>
              <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M16.5 12A4.5 4.5 0 0 0 14 7.97v2.21l2.45 2.45c.03-.2.05-.41.05-.63zm2.5 0c0 .94-.2 1.82-.54 2.64l1.51 1.51A8.8 8.8 0 0 0 21 12c0-4.28-2.99-7.86-7-8.77v2.06c2.89.86 5 3.54 5 6.71zM4.27 3 3 4.27 7.73 9H3v6h4l5 5v-6.73l4.25 4.25c-.67.52-1.42.93-2.25 1.18v2.06a8.99 8.99 0 0 0 3.69-1.81L19.73 21 21 19.73l-9-9L4.27 3zM12 4 9.91 6.09 12 8.18V4z" /></svg>
              <span>Tap to unmute</span>
            </button>
          )}
          {bookReady && (isFs || fakeFs) && (
            <button type="button" className="vfx-book" onClick={bookFromPlayer}>
              Book 1:1 Consultation →
            </button>
          )}
          {/* iOS: play/pause is Vimeo's own centre button and sound is the
              phone's volume, so our bar only carries the fullscreen button. */}
          <div className={`vfx-bar${IS_IOS ? ' vfx-bar--ios' : ''}`}>
            {started && !IS_IOS && (
              <>
                <button type="button" className="vfx-btn" onClick={vTogglePlay} aria-label={vPlaying ? 'Pause' : 'Play'}>
                  {vPlaying
                    ? <svg viewBox="0 0 24 24" fill="currentColor"><path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z" /></svg>
                    : <svg viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z" /></svg>}
                </button>
                <button type="button" className="vfx-btn" onClick={vToggleMute} aria-label={vMuted ? 'Unmute' : 'Mute'}>
                  {vMuted
                    ? <svg viewBox="0 0 24 24" fill="currentColor"><path d="M16.5 12A4.5 4.5 0 0 0 14 7.97v2.21l2.45 2.45c.03-.2.05-.41.05-.63zm2.5 0c0 .94-.2 1.82-.54 2.64l1.51 1.51A8.8 8.8 0 0 0 21 12c0-4.28-2.99-7.86-7-8.77v2.06c2.89.86 5 3.54 5 6.71zM4.27 3 3 4.27 7.73 9H3v6h4l5 5v-6.73l4.25 4.25c-.67.52-1.42.93-2.25 1.18v2.06a8.99 8.99 0 0 0 3.69-1.81L19.73 21 21 19.73l-9-9L4.27 3zM12 4 9.91 6.09 12 8.18V4z" /></svg>
                    : <svg viewBox="0 0 24 24" fill="currentColor"><path d="M3 9v6h4l5 5V4L7 9H3zm13.5 3A4.5 4.5 0 0 0 14 7.97v8.05c1.48-.73 2.5-2.25 2.5-4.02zM14 3.23v2.06c2.89.86 5 3.54 5 6.71s-2.11 5.85-5 6.71v2.06c4.01-.91 7-4.49 7-8.77s-2.99-7.86-7-8.77z" /></svg>}
                </button>
              </>
            )}
            <span className="vfx-spacer" />
            <button type="button" className="vfx-btn" onClick={vFullscreen} aria-label="Fullscreen">
              <svg viewBox="0 0 24 24" fill="currentColor"><path d="M7 14H5v5h5v-2H7v-3zm-2-4h2V7h3V5H5v5zm12 7h-3v2h5v-5h-2v3zM14 5v2h3v3h2V5h-5z" /></svg>
            </button>
          </div>
        </div>
      ) : src ? (
        <video
          id="vsl-video"
          className="vsl-player"
          ref={videoRef}
          src={src}
          poster={poster}
          controls
          controlsList="nodownload noplaybackrate noremoteplayback"
          disablePictureInPicture
          playsInline
          preload="metadata"
          onTimeUpdate={onTimeUpdate}
          onPause={() => { lastTick.current = null; flushProgress() }}
          onEnded={() => { lastTick.current = null; latestPercent.current = 100; fire('finished', 100); unlockBooking(unlocked) }}
        />
      ) : (
        <div
          className="placeholder"
          id="vsl-video"
          style={poster ? { backgroundImage: `url(${poster})`, backgroundSize: 'cover', backgroundPosition: 'center' } : undefined}
        >
          <span>[VSL video — upload it in the admin panel]</span>
          {import.meta.env.DEV && (
            <div className="vsl-sim">
              <span className="vsl-sim-label">dev: simulate watch-time</span>
              <div className="vsl-sim-btns">
                <button type="button" onClick={() => fire('25', 25)}>25%</button>
                <button type="button" onClick={() => fire('50', 50)}>50%</button>
                <button type="button" onClick={() => { fire('75', 75); unlockBooking(unlocked) }}>75%</button>
                <button type="button" onClick={() => { fire('finished', 100); unlockBooking(unlocked) }}>finish</button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
