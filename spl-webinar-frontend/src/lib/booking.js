// ============================================================
// ₹99 booking action — opens the Form 2 booking modal.
// ------------------------------------------------------------
// Both CTA buttons call openBooking(). It dispatches 'open-booking', which
// BookingModalHost listens for.
// ============================================================

export function openBooking(where = 'unknown') {
  // BookCallClick pixel event removed per request — Meta's automatic
  // 'Book 1:1_CTA' event covers the CTA click, so we don't fire a custom one.
  window.dispatchEvent(new CustomEvent('open-booking', { detail: { where } }))
}
