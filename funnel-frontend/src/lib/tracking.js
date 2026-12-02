// ============================================================
// Meta Pixel event helpers — this funnel (Pixel 848384748361579).
// ------------------------------------------------------------
// Base pixel + auto PageView live in index.html. The helpers below fire the
// custom funnel events (TimeOnPage / BookCallClick / PaymentStarted / Purchase199)
// with the same event_id as their server-side CAPI twins so Meta deduplicates.
// ============================================================

const PIXEL_ID = '848384748361579'

function fbqSafe(...args) {
  // Disabled until a new PIXEL_ID is set: never call fbq while the id is blank.
  if (!PIXEL_ID) return
  if (typeof window !== 'undefined' && typeof window.fbq === 'function') {
    window.fbq(...args)
  }
}

// Console trace of pixel activity — silent while the pixel is disabled so the
// console never claims an event "fired" when nothing did. Auto-restores once a
// PIXEL_ID is set.
function pixelLog(...args) {
  if (!PIXEL_ID) return
  // eslint-disable-next-line no-console
  console.log(...args)
}

// Advanced matching — re-init the pixel with the customer's hashed contact so
// Meta can attribute more conversions. This funnel collects phone only (no
// email). The pixel SHA-256-hashes `ph` itself; we pass digits-only phone with
// the country code.
export function setPixelUserData({ phone } = {}) {
  const ud = {}
  if (phone) {
    const d = String(phone).replace(/\D/g, '')
    if (d) ud.ph = d.length === 10 ? `91${d}` : d
  }
  if (Object.keys(ud).length) {
    fbqSafe('init', PIXEL_ID, ud)
    pixelLog('PIXEL: advanced matching set', Object.keys(ud).join(','))
  }
}

// ---- The 5 funnel events (all custom names except PageView) ----

// #2 — visitor has spent 10 minutes of ACTIVE time on the page. Fired once.
export const trackTimeOnPage = () => {
  fbqSafe('trackCustom', 'TimeOnPage')
  pixelLog('PIXEL: TimeOnPage fired')
}

// #3 — the "Book 1:1 Assessment Call" CTA is clicked (opens the booking modal).
export const trackCtaClick = () => {
  fbqSafe('trackCustom', 'BookCallClick')
  pixelLog('PIXEL: BookCallClick fired')
}

// #4 — the "Book Your Appointment" button is clicked (Name + Mobile submitted;
// payment begins). Custom `PaymentStarted`. Dedup partner of the CAPI event.
export const trackApplication = (eventID) => {
  fbqSafe('trackCustom', 'PaymentStarted', {}, eventID ? { eventID } : undefined)
  pixelLog('PIXEL: PaymentStarted fired', eventID || '')
}

// #5 — ₹199 payment captured (payment-success page ONLY). Custom `Purchase199`
// (standard `Purchase` is restricted on this pixel); carries value/currency so a
// Custom Conversion can use it. Dedup partner of CAPI; eventID = `order_<id>`.
export const trackPurchase = (value = 199, currency = 'INR', { eventID } = {}) => {
  fbqSafe('trackCustom', 'Purchase199', { value, currency }, eventID ? { eventID } : undefined)
  pixelLog('PIXEL: Purchase199 fired', value, currency, eventID || '')
}

// ---- Removed steps (kept as no-ops so existing imports still resolve) ----
// Razorpay-modal-opens no longer fires its own event — PaymentStarted (#4) covers
// the "Book Your Appointment" click. Video-watch tracking is excluded.
export const trackInitiateCheckout = () => {}
export const trackVideo15Min = () => {}
