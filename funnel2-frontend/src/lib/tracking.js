// ============================================================
// Tracking DISABLED for funnel 2.
// The Meta Pixel (base code in index.html + these helpers) has been removed
// for this funnel. Every export below is a no-op stub, kept only so existing
// imports across the components keep resolving without edits. No pixel loads
// and nothing is sent to Meta.
// ============================================================

export function setPixelUserData() { /* pixel removed — no-op */ }

export const trackRegistered = () => {}
export const trackVideo15Min = () => {}
export const trackAppointmentInterested = () => {}
export const trackAppointmentBooked = () => {}
export const trackPurchase = () => {}

// Back-compat shims (kept so existing imports don't break)
export function track() { /* pixel removed — no-op */ }
export const trackViewContent = () => {}
export const trackBookingClick = () => {}
