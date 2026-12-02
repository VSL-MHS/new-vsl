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
    const cached = localStorage.getItem('vsl_traffic')
    if (cached) return JSON.parse(cached)
    const p = new URLSearchParams(window.location.search)
    const g = (k) => (p.get(k) || '').trim()
    const dec = (s) => (s ? decodeURIComponent(String(s).replace(/\+/g, ' ')).trim() : '')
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
    return req('/api/leads', {
      method: 'POST',
      body: JSON.stringify({
        name, phone, source: t.source, sourceDetail: t.detail, funnel: FUNNEL,
        utm_source: t.utm_source, utm_medium: t.utm_medium, utm_campaign: t.utm_campaign,
        utm_content: t.utm_content, utm_term: t.utm_term,
        fbclid: t.fbclid, gclid: t.gclid, landing_page_url: t.landing_page_url,
      }),
    })
  },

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
