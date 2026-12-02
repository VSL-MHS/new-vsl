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
const adminToken = requireAdminToken()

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
    // Optional Razorpay-hosted payment page (rzp.io/...). When set, the booking
    // flow sends payers here instead of opening the Checkout popup — useful
    // while the site domain is still under Razorpay review.
    paymentLink: process.env.RAZORPAY_PAYMENT_LINK || '',
  },

  whapi: {
    token: process.env.WHAPI_TOKEN || '',
    baseUrl: process.env.WHAPI_BASE_URL || 'https://gate.whapi.cloud',
  },

  // DoubleTick WhatsApp API — Marketing → WhatsApp Retargeting (lib/wa-retarget.js).
  doubletick: {
    apiKey: process.env.DOUBLETICK_API_KEY || '',
    wabaNumber: process.env.DOUBLETICK_WABA_NUMBER || '', // the business number templates are sent FROM (E.164)
    // Real sends only when literally "true" — the local backend reads the LIVE database, so it stays off there.
    send: process.env.WA_RETARGET_SEND === 'true',
    // Shared secret DoubleTick sends as "Authorization: Bearer …" on our reply webhook (letters + digits).
    webhookToken: process.env.DOUBLETICK_WEBHOOK_TOKEN || '',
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

  adminToken,
  // Secret used to SIGN staff session tokens. Defaults to adminToken for backward
  // compatibility, but set STAFF_TOKEN_SECRET to a long random value to decouple
  // staff-token signing from the admin master key (recommended).
  staffTokenSecret: process.env.STAFF_TOKEN_SECRET || adminToken,

  // Telecaller auto-call engine. provider='mock' (built-in simulator, no carrier)
  // or 'smartflo' (Tata Tele click-to-call — needs the Smartflo API creds below).
  telephony: {
    provider: process.env.TELEPHONY_PROVIDER || 'mock',
    formWindowMs: Number(process.env.CALL_FORM_WINDOW_MS) || 40000, // 30–45s post-call form window
    agentRetryCap: Number(process.env.CALL_AGENT_RETRY_CAP) || 15,  // agent-miss cap → auto-pause
    smartflo: {
      apiBase: process.env.SMARTFLO_API_BASE || '',
      apiToken: process.env.SMARTFLO_API_TOKEN || '',
      webhookSecret: process.env.SMARTFLO_WEBHOOK_SECRET || '',
      callerId: process.env.SMARTFLO_CALLER_ID || '',
      // TEST ONLY: when set, every click-to-call dials this number instead of the
      // lead's real phone (so a batch of test leads all ring one test handset).
      // Leave unset in production. e.g. SMARTFLO_TEST_DESTINATION=8754689554
      testDestination: process.env.SMARTFLO_TEST_DESTINATION || '',
    },
  },
}
