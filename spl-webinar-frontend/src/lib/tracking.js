// ============================================================
// SPL Webinar (1to1consult.myhealthschool.in) — NO tracking pixels.
// ------------------------------------------------------------
// The user asked for every pixel to be removed from this form, so there is no
// Meta Pixel in index.html and these are all no-ops. They keep the same names
// as the ₹199 funnel's tracking.js so the shared components still import them.
// (The backend also skips Meta CAPI for leads from this host.)
// ============================================================
export const setPixelUserData = () => {}
export const trackTimeOnPage = () => {}
export const trackCtaClick = () => {}
export const trackApplication = () => {}
export const trackPurchase = () => {}
export const trackInitiateCheckout = () => {}
export const trackVideo15Min = () => {}
