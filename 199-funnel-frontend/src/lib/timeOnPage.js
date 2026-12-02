// ============================================================
// Time-on-Page engagement signal (checklist event #2)
// ------------------------------------------------------------
// A simple visible-time timer — NOT a Meta event. On the page going
// hidden/unloading, the accumulated active seconds are sent to the backend and
// stored on the lead (only if we already know the visitor's phone, i.e. they
// submitted the form). No player API, no per-visitor rows for anonymous traffic.
// ============================================================

import { api } from './api.js'
import { getLead } from './session.js'
import { trackTimeOnPage } from './tracking.js'

let startTs = Date.now()
let accumulatedMs = 0
let visible = typeof document !== 'undefined' ? !document.hidden : true

const TIME_ON_PAGE_MS = 10 * 60 * 1000 // 10 minutes of active time
let timeEventFired = false
let tenMinTimer = null

function activeMs() {
  return accumulatedMs + (visible ? Date.now() - startTs : 0)
}

// Fire the Meta `TimeOnPage` pixel exactly once when the visitor reaches 10
// minutes of ACTIVE (visible) time on the page.
function checkTenMinutes() {
  if (timeEventFired) return
  if (activeMs() >= TIME_ON_PAGE_MS) {
    timeEventFired = true
    if (tenMinTimer) { clearInterval(tenMinTimer); tenMinTimer = null }
    trackTimeOnPage()
  }
}

function flush() {
  const phone = getLead()?.phone
  if (!phone) return // anonymous visitor — nothing to attribute, no storage
  const seconds = Math.round(activeMs() / 1000)
  if (seconds <= 0) return
  api.timeOnPage(phone, seconds).catch(() => {})
}

function onVisibility() {
  if (document.hidden) {
    if (visible) { accumulatedMs += Date.now() - startTs; visible = false }
    flush()
  } else {
    startTs = Date.now(); visible = true
  }
}

export function initTimeOnPage() {
  if (typeof document === 'undefined') return
  document.addEventListener('visibilitychange', onVisibility)
  window.addEventListener('pagehide', flush)
  // Poll every 15s so the 10-minute Meta pixel fires close to the mark, counting
  // only active (visible) time.
  tenMinTimer = setInterval(checkTenMinutes, 15000)
}
