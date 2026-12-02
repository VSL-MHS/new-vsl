// ============================================================
// Meta Pixel event helpers — ₹199 funnel (Pixel MHS_Jul_199_Pixel 2086703122254094)
// ------------------------------------------------------------
// This pixel is under Meta's sensitive-health-data restriction (diabetes): ALL
// STANDARD event names (PageView excepted) are in `restrictedEventNames` and are
// silently dropped — Purchase, Lead, Schedule, InitiateCheckout, AddPaymentInfo…
// After domain verification (consult.doctorfarmer.org) the "unverified" block on
// CUSTOM events cleared, so custom names fire reliably (verified live). Every
// event below therefore uses a CUSTOM name (except PageView, which is standard
// and fires from index.html). Server CAPI mirrors these names + event_id so Meta
// deduplicates the browser and server copies.
//
// The funnel fires EXACTLY 5 Meta events:
//   1. PageView     — page load (in index.html)
//   2. TimeOnPage   — 10 minutes of active time on page   (trackTimeOnPage)
//   3. BookCallClick— "Book 1:1 Assessment Call" clicked   (trackCtaClick)
//   4. PaymentStarted—"Book Your Appointment" clicked      (trackApplication)
//   5. Purchase199  — payment success, value ₹199          (trackPurchase)
// ============================================================

const PIXEL_ID = '2086703122254094'

function fbqSafe(...args) {
  if (typeof window !== 'undefined' && typeof window.fbq === 'function') {
    window.fbq(...args)
  }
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
    // eslint-disable-next-line no-console
    console.log('PIXEL: advanced matching set', Object.keys(ud).join(','))
  }
}

// ---- The 5 funnel events (all custom names except PageView) ----

// #2 — visitor has spent 10 minutes of ACTIVE time on the page. Fired once.
export const trackTimeOnPage = () => {
  fbqSafe('trackCustom', 'TimeOnPage')
  // eslint-disable-next-line no-console
  console.log('PIXEL: TimeOnPage fired')
}

// #3 — the "Book 1:1 Assessment Call" CTA is clicked (opens the booking modal).
export const trackCtaClick = () => {
  fbqSafe('trackCustom', 'BookCallClick')
  // eslint-disable-next-line no-console
  console.log('PIXEL: BookCallClick fired')
}

// #4 — the "Book Your Appointment" button is clicked (Name + Mobile submitted;
// payment begins). Custom `PaymentStarted`. Dedup partner of the CAPI event.
export const trackApplication = (eventID) => {
  fbqSafe('trackCustom', 'PaymentStarted', {}, eventID ? { eventID } : undefined)
  // eslint-disable-next-line no-console
  console.log('PIXEL: PaymentStarted fired', eventID || '')
}

// #5 — ₹199 payment captured (payment-success page ONLY). Custom `Purchase199`
// (standard `Purchase` is restricted on this pixel); carries value/currency so a
// Custom Conversion can use it. Dedup partner of CAPI; eventID = `order_<id>`.
export const trackPurchase = (value = 199, currency = 'INR', { eventID } = {}) => {
  fbqSafe('trackCustom', 'Purchase199', { value, currency }, eventID ? { eventID } : undefined)
  // eslint-disable-next-line no-console
  console.log('PIXEL: Purchase199 fired', value, currency, eventID || '')
}

// ---- Removed steps (kept as no-ops so existing imports still resolve) ----
// Razorpay-modal-opens no longer fires its own event — PaymentStarted (#4) covers
// the "Book Your Appointment" click. Video-watch tracking is excluded.
export const trackInitiateCheckout = () => {}
export const trackVideo15Min = () => {}
