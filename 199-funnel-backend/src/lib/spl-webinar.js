// ============================================================
// SPL Webinar funnel — the 1to1consult.myhealthschool.in form.
// ------------------------------------------------------------
// It runs on THIS backend (nginx proxies its /api here), but it is its own
// funnel in the admin ("SPL Webinar", tier value 'spl-webinar'):
//   • its own order price (SPL_WEBINAR_PRICE_PAISE, ₹199 by default)
//   • NO Meta CAPI events (the page has no pixel either)
//   • kept out of the ₹199 consult Google Sheet
// Its host contains "consult", so every "%consult%" rule must check this first.
// ============================================================
export const SPLWEB_HOST = '1to1consult.myhealthschool.in'
export const SPLWEB_RE = /^https?:\/\/1to1consult\.myhealthschool\.in([/?#:]|$)/i
// SQL twin of SPLWEB_RE (fixed literal — injection-safe).
export const SPLWEB_SQL = (col) => `${col} ~* '^https?://1to1consult\\.myhealthschool\\.in([/?#:]|$)'`
export const isSplWebinarUrl = (url) => SPLWEB_RE.test(String(url || ''))
