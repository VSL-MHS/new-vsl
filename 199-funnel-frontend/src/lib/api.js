// Thin API client. In dev, calls go to /api and Vite proxies them to the
// backend (see vite.config.js). In prod set VITE_API_URL to the API origin.
import { getFunnel } from './funnel.js'

const BASE = import.meta.env.VITE_API_URL || ''
const FUNNEL = getFunnel() // 'paid' | 'free' — tags every funnel-scoped call

// Traffic source + (for Meta ads) which campaign/ad the visitor came from.
// source is 'meta' when they arrived from a Meta/Facebook ad (fbclid or a
// facebook/instagram utm_source), else 'whatsapp'. detail is the readable
// "Campaign › Ad" name pulled from the ad's URL parameters — set these up on
// the Meta ad as  utm_campaign={{campaign.name}}&utm_content={{ad.name}}
// (Meta auto-fills those macros). Captured first-touch so it survives
// in-session navigation.
function getTrafficInfo() {
  try {
    const p = new URLSearchParams(window.location.search)
    const g = (k) => (p.get(k) || '').trim()
    const dec = (s) => (s ? decodeURIComponent(String(s).replace(/\+/g, ' ')).trim() : '')
    const cached = localStorage.getItem('vsl_traffic')
    if (cached) {
      // Exception to first-touch: an arrival through a Page Test link
      // (guide.myhealthschool.in/go/…) carries a page marker on utm_content
      // (…_PAGEA). When that differs from what is stored, this arrival wins —
      // otherwise a returning visitor's lead keeps an old ad and loses the
      // page it was sent to. Same rule as the squeeze pages. The same marker
      // arriving again (squeeze page → /watch passes its UTMs on) keeps the
      // stored first touch, landing page included.
      let stored = null
      try { stored = JSON.parse(cached) } catch { stored = null }
      const urlContent = dec(g('utm_content') || g('ad') || g('ad_name'))
      const pageTestClick = /(^|_)PAGE[A-Z](_|$)/i.test(urlContent)
      if (stored && !(pageTestClick && stored.utm_content !== urlContent)) return stored
    }
    // Full first-touch attribution (captured once, persisted across the session).
    const utm_source = g('utm_source')
    const utm_medium = g('utm_medium')
    const utm_campaign = dec(g('utm_campaign') || g('campaign') || g('campaign_name'))
    const utm_content = dec(g('utm_content') || g('ad') || g('ad_name'))
    const utm_term = dec(g('utm_term') || g('term'))
    const fbclid = g('fbclid')
    const gclid = g('gclid')
    const landing_page_url = (window.location.origin + window.location.pathname + window.location.search).slice(0, 500)
    // Legacy fields kept for existing code: source ('meta'|'whatsapp') + detail.
    const isMeta = Boolean(fbclid) || /facebook|instagram|meta|^ig$|^fb$/.test(utm_source.toLowerCase())
      || g('source').toLowerCase() === 'meta'
    const source = isMeta ? 'meta' : 'whatsapp'
    const detail = isMeta ? ([utm_campaign, utm_content].filter(Boolean).join(' › ') || null) : null
    const info = {
      source, detail,
      utm_source, utm_medium, utm_campaign, utm_content, utm_term, fbclid, gclid, landing_page_url,
    }
    localStorage.setItem('vsl_traffic', JSON.stringify(info))
    return info
  } catch { return { source: 'whatsapp', detail: null } }
}

// The visitor id the Page Test link (guide.myhealthschool.in/go/…) hands over
// as ?sp_vid=. It is how the admin joins the pages someone was shown BEFORE
// they filled a form to the lead they become. Kept in localStorage because the
// form may be filled after in-app navigation drops the query — and the squeeze
// pages (same domain as /watch) write the same key. The latest one seen wins.
const VISITOR_KEY = 'vsl_visitor'
const VISITOR_RE = /^[A-Za-z0-9_-]{8,40}$/
function getVisitorId() {
  try {
    const fromUrl = (new URLSearchParams(window.location.search).get('sp_vid') || '').trim()
    if (VISITOR_RE.test(fromUrl)) {
      localStorage.setItem(VISITOR_KEY, fromUrl)
      return fromUrl
    }
    const stored = localStorage.getItem(VISITOR_KEY) || ''
    return VISITOR_RE.test(stored) ? stored : ''
  } catch { return '' }
}
getVisitorId() // capture it on arrival, before anything can change the url

// Read a browser cookie (used for Meta's _fbp / _fbc first-party cookies).
function readCookie(name) {
  try {
    const m = document.cookie.match(new RegExp('(?:^|; )' + name + '=([^;]*)'))
    return m ? decodeURIComponent(m[1]) : ''
  } catch { return '' }
}

// The fbclid on the CURRENT url. getTrafficInfo() returns its localStorage
// cache before it ever looks at the url, so a visitor whose FIRST landing had
// no fbclid keeps that empty value forever — every later ad click then
// registers with no fbc at all. Read the live url first for this reason.
function currentFbclid() {
  try { return (new URLSearchParams(window.location.search).get('fbclid') || '').trim() }
  catch { return '' }
}

// `_fbp` is normally written by the Pixel script. When the pixel is blocked, or
// simply hasn't loaded by the time the visitor registers, the cookie is missing
// and the lead reaches Meta with no browser identifier to match on. Meta allows
// generating it in the pixel's own `fb.1.<createdAt>.<random>` format — persist
// it so the same browser keeps ONE stable id.
const FBP_KEY = 'vsl_fbp'
function ensureFbp() {
  const fromCookie = readCookie('_fbp')
  if (fromCookie) return fromCookie
  try {
    const saved = localStorage.getItem(FBP_KEY)
    if (saved) return saved
    const v = `fb.1.${Date.now()}.${Math.floor(Math.random() * 1e10)}`
    localStorage.setItem(FBP_KEY, v)
    return v
  } catch { return '' }
}

// `_fbc` encodes the ad click. Persisted per click id so the timestamp inside it
// stays put across page views instead of changing on every call.
const FBC_KEY = 'vsl_fbc'
function ensureFbc() {
  const fromCookie = readCookie('_fbc')
  if (fromCookie) return fromCookie
  let stored = ''
  try { stored = localStorage.getItem(FBC_KEY) || '' } catch { /* private mode */ }
  const fbclid = currentFbclid() || (getTrafficInfo().fbclid || '')
  if (!fbclid) return stored
  if (stored && stored.endsWith(`.${fbclid}`)) return stored // same click, keep its ts
  const v = `fb.1.${Date.now()}.${fbclid}`
  try { localStorage.setItem(FBC_KEY, v) } catch { /* private mode */ }
  return v
}

// Meta browser identifiers for CAPI match quality.
export function getMetaCookies() {
  return { fbp: ensureFbp(), fbc: ensureFbc() }
}

// One event_id per browser session, shared by the tb_application Pixel event and
// its server-side CAPI copy so Meta deduplicates them.
export function getAppEventId() {
  try {
    let id = sessionStorage.getItem('mhs199_event_id')
    if (!id) {
      id = (crypto?.randomUUID?.() || `evt_${Date.now()}_${Math.round(Math.random() * 1e9)}`)
      sessionStorage.setItem('mhs199_event_id', id)
    }
    return id
  } catch {
    return `evt_${Date.now()}`
  }
}

async function req(path, options = {}) {
  const res = await fetch(`${BASE}${path}`, {
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options,
  })
  if (!res.ok) {
    let msg = `request failed (${res.status})`
    try {
      const j = await res.json()
      if (j?.error) msg = j.error
    } catch {
      /* ignore */
    }
    throw new Error(msg)
  }
  return res.status === 204 ? null : res.json()
}

export const api = {
  funnel: FUNNEL,

  // public landing-page config (video, poster, booking-reveal time)
  config: () => req(`/api/config?funnel=${FUNNEL}`),

  // public proof / testimonial cards
  testimonials: () => req(`/api/testimonials?funnel=${FUNNEL}`),

  // Form 1
  register: (name, phone) => {
    const t = getTrafficInfo()
    const { fbp, fbc } = getMetaCookies()
    return req('/api/leads', {
      method: 'POST',
      body: JSON.stringify({
        name, phone, source: t.source, sourceDetail: t.detail, funnel: FUNNEL,
        utm_source: t.utm_source, utm_medium: t.utm_medium, utm_campaign: t.utm_campaign,
        utm_content: t.utm_content, utm_term: t.utm_term,
        fbclid: t.fbclid, gclid: t.gclid, landing_page_url: t.landing_page_url,
        // Meta CAPI dedup + match-quality fields (tb_application event)
        event_id: getAppEventId(), fbp, fbc,
        // Page Test journey: ties this registration to the guide-link clicks.
        visitor_id: getVisitorId() || undefined,
      }),
    })
  },

  // Store time-on-page (engagement signal, DB only — not sent to Meta).
  // Uses sendBeacon-compatible plain POST; keepalive lets it survive tab close.
  timeOnPage: (phone, seconds) =>
    req(`/api/leads/${encodeURIComponent(phone)}/time`, {
      method: 'POST',
      body: JSON.stringify({ seconds }),
      keepalive: true,
    }),

  // watch checkpoints. keepalive lets the final percent survive tab close.
  progress: (phone, checkpoint, percent, keepalive = false) =>
    req(`/api/leads/${encodeURIComponent(phone)}/progress`, {
      method: 'POST',
      body: JSON.stringify({ checkpoint, percent }),
      keepalive,
    }),

  // slots / Form 2
  slotDates: () => req(`/api/slots/dates?funnel=${FUNNEL}`),
  slotsForDate: (date) =>
    req(`/api/slots?date=${encodeURIComponent(date)}&funnel=${FUNNEL}`),
  holdSlot: (phone, name, date, time) =>
    req('/api/slots/hold', {
      method: 'POST',
      body: JSON.stringify({ phone, name, date, time, funnel: FUNNEL }),
    }),

  // free funnel — confirm the held slot directly (no payment)
  freeConfirm: (phone) =>
    req('/api/slots/free-confirm', { method: 'POST', body: JSON.stringify({ phone }) }),

  // release a held (pending) seat — on payment exit/cancel, frees it immediately
  releaseSlot: (phone) =>
    req('/api/slots/release', { method: 'POST', body: JSON.stringify({ phone }) }),

  // payment
  createOrder: (phone) =>
    req('/api/payment/order', { method: 'POST', body: JSON.stringify({ phone }) }),
  verifyPayment: (payload) =>
    req('/api/payment/verify', { method: 'POST', body: JSON.stringify(payload) }),
  paymentStatus: (phone, orderId, since) => {
    const qs = new URLSearchParams()
    if (orderId) qs.set('order', orderId)
    if (since) qs.set('since', String(since))
    const tail = qs.toString() ? `?${qs}` : ''
    return req(`/api/payment/status/${encodeURIComponent(phone)}${tail}`)
  },
}
