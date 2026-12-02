import 'dotenv/config'

// Resolve the Google service-account email + private key from either the full
// downloaded JSON (GOOGLE_SERVICE_ACCOUNT_JSON) or the split EMAIL/KEY vars.
function parseServiceAccount() {
  const raw = process.env.GOOGLE_SERVICE_ACCOUNT_JSON || ''
  if (raw.trim()) {
    try {
      const j = JSON.parse(raw)
      // JSON.parse already converts the "\n" escapes into real newlines.
      return { serviceAccountEmail: j.client_email || '', serviceAccountKey: j.private_key || '' }
    } catch {
      // eslint-disable-next-line no-console
      console.error('[config] GOOGLE_SERVICE_ACCOUNT_JSON is not valid JSON — ignoring it')
    }
  }
  return {
    serviceAccountEmail: process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL || '',
    serviceAccountKey: (process.env.GOOGLE_SERVICE_ACCOUNT_KEY || '').replace(/\\n/g, '\n'),
  }
}

// Master admin bearer token — gates the entire admin API. Must fail loudly if
// unset rather than fall back to a known default (was previously
// 'change-me-admin-token', a working bypass to anyone who reads the source).
function requireAdminToken() {
  const token = process.env.ADMIN_TOKEN
  if (!token) throw new Error('ADMIN_TOKEN must be set — refusing to start with a guessable default admin credential')
  return token
}

// Central config — all env reads happen here so the rest of the code is clean.
export const config = {
  port: Number(process.env.PORT) || 8787,
  corsOrigin: (process.env.CORS_ORIGIN || 'http://localhost:5173')
    .split(',')
    .map((s) => s.trim()),

  databaseUrl: process.env.DATABASE_URL || '',
  databaseSsl: process.env.DATABASE_SSL === 'true',

  holdWindowMinutes: Number(process.env.HOLD_WINDOW_MINUTES) || 15,

  razorpay: {
    mode: process.env.RAZORPAY_MODE || 'mock', // 'mock' | 'live'
    keyId: process.env.RAZORPAY_KEY_ID || '',
    keySecret: process.env.RAZORPAY_KEY_SECRET || '',
    webhookSecret: process.env.RAZORPAY_WEBHOOK_SECRET || '',
    pricePaise: Number(process.env.PRICE_PAISE) || 5000,
    // TEMPORARY test price for the squeeze sites (mycare / myjourney). When
    // SQUEEZE_TEST_PRICE_PAISE is set (e.g. 100 = ₹1), orders created through
    // those hosts charge it instead of PRICE_PAISE. consult.doctorfarmer.org is
    // never affected. Remove the env var (and restart) to go back to ₹199.
    squeezeTestPricePaise: Number(process.env.SQUEEZE_TEST_PRICE_PAISE) || 0,
    squeezeTestHosts: (process.env.SQUEEZE_TEST_HOSTS || 'mycare.myhealthschool.in,myjourney.myhealthschool.in')
      .split(',').map((s) => s.trim().toLowerCase()).filter(Boolean),
    // SPL Webinar (1to1consult.myhealthschool.in) has its OWN price: ₹199
    // (19900 paise) since 2026-11-21 (was ₹1 for testing). SPL_WEBINAR_PRICE_PAISE
    // in .env (and restart) overrides it.
    splWebinarPricePaise: Number(process.env.SPL_WEBINAR_PRICE_PAISE) || 19900,
    splWebinarHosts: (process.env.SPL_WEBINAR_HOSTS || '1to1consult.myhealthschool.in')
      .split(',').map((s) => s.trim().toLowerCase()).filter(Boolean),
    // Optional Razorpay-hosted payment page (rzp.io/...). When set, the booking
    // flow sends payers here instead of opening the Checkout popup — useful
    // while the site domain is still under Razorpay review.
    paymentLink: process.env.RAZORPAY_PAYMENT_LINK || '',
  },

  whapi: {
    token: process.env.WHAPI_TOKEN || '',
    baseUrl: process.env.WHAPI_BASE_URL || 'https://gate.whapi.cloud',
  },

  // WATI WhatsApp template API (utility templates).
  wati: {
    token: process.env.WATI_TOKEN || '',
    baseUrl: process.env.WATI_BASE_URL || '',
    webhookToken: process.env.WATI_WEBHOOK_TOKEN || '',
    templates: {
      // booking confirmation, sent on payment success (final_vsl_success: {{name}} var)
      paymentSuccess: process.env.WATI_TPL_PAYMENT_SUCCESS || 'final_vsl_success',
      // reminder sent 1 hour before the booked slot (date + time vars)
      oneHour: process.env.WATI_TPL_ONE_HOUR || 'one_hour_togo',
      // internal alert when a lead finishes the video (name + phone vars)
      leadAlert: process.env.WATI_TPL_LEAD_ALERT || 'lead_alert',
    },
    // internal number that receives the lead_alert template (no customer ever gets it)
    leadAlertPhone: process.env.LEAD_ALERT_PHONE || '9952711053',
  },

  // Google service account (Sheets export). Server-to-server JWT auth — no
  // per-request login, no expiring refresh token. Share the target sheet with
  // the service account's email (Editor) so it can write to it.
  // Prefer the full downloaded JSON in GOOGLE_SERVICE_ACCOUNT_JSON; fall back to
  // the split EMAIL/KEY vars. JSON.parse turns the key's "\n" into real newlines.
  google: parseServiceAccount(),

  // Dedicated Google Sheet for ₹199 leads only (separate from the shared vsl-crm
  // sheet that the ₹50 funnel uses). Share it with the service-account email.
  sheets199Url: process.env.SHEET_199_URL || '',

  adminToken: requireAdminToken(),

  // Meta Conversions API (server-side event copies for the ₹199 Pixel).
  // capiToken must be a dataset/pixel Events access token; without it, all
  // server events no-op (the browser Pixel still works).
  meta: {
    pixelId: process.env.META_PIXEL_ID || '',
    // Same fallback chain admin-backend/src/lib/meta-capi.js already uses, so a
    // platform-level META_ACCESS_TOKEN is picked up instead of silently
    // no-opping every server event. Prefer a narrow dataset-only
    // META_CAPI_TOKEN when you have one — the others are broad Marketing-API
    // credentials that happen to carry access to the pixel.
    capiToken: process.env.META_CAPI_TOKEN
      || process.env.META_SYSTEM_ACCESS_TOKEN
      || process.env.META_ACCESS_TOKEN
      || '',
    testEventCode: process.env.META_TEST_EVENT_CODE || '',
    // event_source_url for server events fired from a no-request context (webhook):
    // the page where the purchase completes. Meta requires this parameter.
    eventSourceUrl: process.env.META_EVENT_SOURCE_URL || 'https://consult.doctorfarmer.org/payment-success',
  },
}
