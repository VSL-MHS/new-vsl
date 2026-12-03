import express from 'express'
import cors from 'cors'
import rateLimit, { ipKeyGenerator } from 'express-rate-limit'
import { config } from './config.js'
import { adminRouter, staffLogin, roundRobinAssign, getAutoAssignSetters, getAutoAssignCallerStates, getPageBlockConfig, autoBlockIdleSetters, autoBounceStaleAppointments, refreshMetaAdDaily, computeViewSnapshots, loadViewSnapshotsFromDb, checkViewSnapshotsDropped, runRepeatLeads, runFunnelSwitchJob, adfarmerAccess, metaRetargetLists } from './routes/admin.js'
import { importSheetLeads, sheetImportEnabled } from './lib/sheet-import.js'
import { importPennovateLeads, pennovateImportEnabled } from './lib/pennovate-import.js'
import { syncConvertedLeads } from './lib/converted-sync.js'
import { syncPennovateSheet } from './lib/pennovate-sheet-sync.js'
import { syncPaidSheets, paidSheetsEnabled } from './lib/paid-sheets.js'
import { syncMetaAudiences, metaAudienceSyncConfigured } from './lib/meta-audience-sync.js'
import { isConfigured as googleConfigured } from './lib/google-sheets.js'
import { ah } from './lib/ah.js'
import { serveMedia, ensureMediaSchema, s3Enabled } from './lib/storage.js'
import { defineJob, tracked } from './lib/cron-registry.js'
import { servePublicS3, ensureRecordingSchema, startS3Archiver, startMediaRetention, mediaRetentionOn, CHECKIN_PHOTO_DAYS, RECORDING_DAYS } from './lib/s3-media.js'
import { externalRouter } from './routes/external.js'
import { reportSheetRouter } from './routes/report-sheet.js'
import { convertedApiRouter } from './routes/converted-api.js'
import { mcpRouter } from './routes/mcp.js'
import { oauthRouter, mountOAuthWellKnown } from './routes/mcp-oauth.js'
import { query } from './db.js'
import { runSmsSync, runTmSync, smsConfigured, tmConfigured } from './lib/tagmango.js'
import { callerEventsHandler } from './lib/realtime.js'
import { telephonyWebhook } from './lib/telephony/webhook.js'
import { tataCallsTick } from './lib/telephony/tata-calls.js'
import { createAdfarmerApp } from './adfarmer/app.js'
import { ensureAuditSchema, auditAdfarmer, auditSystem, pruneAuditLogs, AUDIT_KEEP_DAYS } from './lib/audit.js'
import { getSetterAgent } from './lib/setter-agent.js'
import { hcAgentTick } from './lib/hc-agent.js'
import { createNadiRouter } from './routes/nadi.js'
import { startPushWatcher } from './lib/push.js'
import { meetConfigured } from './lib/google-meet.js'
import { runMeetSync } from './lib/meet-recordings.js'
import { tickQueue } from './lib/wa-retarget.js'
import { doubletickWebhook } from './routes/wa-retarget.js'

// Settings → Funnel Forms mover: the live server only (like Repeat leads).
const funnelSwitchOn = process.env.ENABLE_FUNNEL_SWITCH === 'true'
  || (process.env.ENABLE_AUTO_ASSIGN === 'true' && process.env.ENABLE_FUNNEL_SWITCH !== 'false')

// ============================================================
// ADMIN BACKEND — admin panel API only (/api/admin/*) plus the
// public staff-login and media streaming the panel needs.
// Shares the same database as the funnel backend.
// ============================================================
const app = express()
app.use(cors({ origin: config.corsOrigin }))

// Telephony provider webhook — per-leg call events. RAW body + registered BEFORE
// express.json. Smartflo posts each event to a distinct URL suffix (agent-answered
// / customer-answered / hangup / pca), which the adapter uses to type the event.
app.post(
  ['/api/telephony/webhook', '/api/telephony/webhook/:event',
    // Tata Smartflo posts to this path with its own event suffixes.
    '/api/webhooks/tata-tele', '/api/webhooks/tata-tele/:event'],
  express.raw({ type: '*/*' }), ah(telephonyWebhook))

// Ad Farmer (/af) parses its own bodies with a 32 MB limit — it saves its
// library and spend documents whole — so the default 100 KB parser skips it.
const jsonBody = express.json()
app.use((req, res, next) => (req.path.startsWith('/af/') ? next() : jsonBody(req, res, next)))

app.get('/health', (_req, res) => res.json({ ok: true, service: 'admin', ts: Date.now() }))

// DoubleTick incoming-message webhook — WhatsApp Retargeting button taps (routes/wa-retarget.js).
// Public; it checks its own Bearer token (DOUBLETICK_WEBHOOK_TOKEN) and refuses everything without one.
app.post('/api/webhooks/doubletick', ah(doubletickWebhook))

// Serve media (VSL video, thumbnail, testimonial images) by id — streamed from
// S3 (or the DB for older rows), with Range support so <video> can seek.
ensureMediaSchema()
ensureRecordingSchema()
ensureAuditSchema().catch((e) => console.error('[audit] schema:', e.message))   // eslint-disable-line no-console
app.get('/media/:id', ah(serveMedia))
// Profile photos + the dashboard's images / GIFs (/media/s3/photos/…, /media/s3/static/…).
app.get(/^\/media\/s3\/(.+)$/, ah(servePublicS3))

// nginx is the only hop in front of us and it sets X-Forwarded-For. Without
// this, req.ip is the PROXY's address for every request, so the rate limiters
// below would bucket the entire company under one key — ten fat-fingered
// passwords from ten different people would lock everybody out. Trusting one hop
// makes req.ip the real client. (express-rate-limit flags the missing setting as
// ERR_ERL_UNEXPECTED_X_FORWARDED_FOR.)
app.set('trust proxy', 1)

// Brute-force throttles. skipSuccessfulRequests → only FAILED attempts count, so
// normal dashboard traffic (2xx) is never limited, but repeated bad passwords /
// admin tokens (4xx) trip the limit.
//
// LOCAL DEV ONLY: disabled outright (not just relaxed) below NODE_ENV=production.
// A dev box has no real attacker to throttle, but it DOES get repeatedly hit
// with wrong test passwords/tokens while someone's actively working — and on
// localhost every client shares one IP, so those failures all land in the same
// bucket and lock out the whole machine for the rest of the window (2026-09-23).
// Production sets NODE_ENV=production explicitly (see its .env) specifically so
// this stays ON there — this flag must never be able to silently disable the
// real deployment's brute-force protection by omission.
const isProd = process.env.NODE_ENV === 'production'
const noopLimiter = (_req, _res, next) => next()
//
// Keyed by IDENTITY, not IP: this office (and any office) sits behind one shared
// public IP, so an IP-keyed bucket lumps every setter/coach/manager together —
// one person's stale token or a single buggy poller can burn the whole team's
// budget and lock everyone out at once (see the 2026-09-22 incident: a queue
// endpoint 400ing on a manager's own token tripped this for the entire office).
// Keying by WHO is failing instead means one bad token, or one person
// fat-fingering their password, only ever spends THEIR OWN budget.
//
// login: not yet authenticated, so key by the ACCOUNT being attempted (email/
// phone from the request body) — brute-forcing one person's password no longer
// also locks out everyone else trying to log in from the same office.
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, max: 10, skipSuccessfulRequests: true,
  standardHeaders: true, legacyHeaders: false,
  keyGenerator: (req) => {
    const ident = String(req.body?.email ?? req.body?.phone ?? '').trim().toLowerCase()
    // No identifier supplied (malformed request) — fall back to IP so this
    // case still counts toward SOME budget instead of skipping the limiter.
    return ident || ipKeyGenerator(req.ip)
  },
  message: { error: 'Too many login attempts — please wait a few minutes.' },
})
// already-authenticated routes: key by the token's claimed identity (the super-
// admin token, or a staff.<id> token's id). This runs BEFORE admin.js's own
// auth middleware verifies the signature, so an unsigned/forged id just buys
// the forger their own separate (still-limited) bucket — it can't be used to
// dodge the limiter or spend anyone else's budget, and the real auth check
// downstream still 401s a forged token regardless.
const identityKey = (req) => {
  const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '')
  if (token === config.adminToken) return 'admin-token'
  const m = /^staff\.(\d+)\./.exec(token)
  if (m) return `staff-${m[1]}`
  // No recognisable token — fall back to IP so a fully anonymous/garbage-token
  // flood is still bucketed, not exempted from the limiter entirely.
  return ipKeyGenerator(req.ip)
}
const adminAuthLimiter = rateLimit({
  // max was 30 — far too low for this app's real authenticated traffic. The admin
  // dashboard (Sales Board + demographic columns) fires 30-50 requests CONCURRENTLY
  // on a single load (funnels + sales-dashboard + leads + appointments-page +
  // mega-filter-counts for every topic, etc.), and the shared 'admin-token' bucket
  // (every admin keyed to one string) counts them all. express-rate-limit increments
  // on arrival and only decrements on successful completion, so a burst momentarily
  // spikes the counter to ~N-concurrent BEFORE any response finishes — with max=30 a
  // normal dashboard load sailed past 30 in-flight and 429'd ITSELF, then the
  // "try again" reload re-tripped it (2026-10-01). This is a brute-force throttle for
  // forged-token sprays, not a request-volume cap: with skipSuccessfulRequests the
  // steady-state only counts FAILURES, so 500 leaves ample headroom for legit bursts
  // (even several admins at once) while a sustained 500-failure forged-token flood
  // still trips. Real credential brute-force is covered by loginLimiter (max 10).
  windowMs: 15 * 60 * 1000, max: 500, skipSuccessfulRequests: true,
  standardHeaders: true, legacyHeaders: false,
  keyGenerator: identityKey,
  // /me is the session-check the shell fires on every load — including while
  // LOGGED OUT, where it carries no token and keys to the shared office IP. It
  // submits no credential (a logged-out hit just 401s), so it has no brute-force
  // surface worth throttling — but leaving it behind the limiter made it BOTH a
  // victim and a cause: a few logged-out tabs across one office IP tripped the
  // shared bucket, and then every /me 429'd, which blocks the login screen's own
  // boot AND the admin-login's post-token /me check → a false "Server busy" that
  // locks the whole office OUT of logging in (2026-10-01, recurring). Exempting
  // /me ends both: it can't feed the bucket and a tripped bucket can't block
  // login. /login keeps its own loginLimiter, so credential brute-force is still
  // throttled; every data/write admin route stays limited as before.
  skip: (req) => /^\/api\/admin\/me(\?|$)/.test(req.originalUrl || ''),
  message: { error: 'Too many failed requests — slow down.' },
})

// NADI dashboard module (aggregates only, own key) — see routes/nadi.js
// (live in production since bd357c8; brought back into this copy 2026-11-16)
app.use('/api/nadi/v1', createNadiRouter())

// staff login is public — registered before the admin auth router
app.post('/api/admin/login', isProd ? loginLimiter : noopLimiter, ah(staffLogin))
// SSE stream authenticates via a single-use ?ticket (EventSource can't send an
// Authorization header), so it's mounted BEFORE the Bearer-auth admin router.
app.get('/api/admin/caller/events', callerEventsHandler)
// Team-chat live voice set-up messages — same ticket scheme, its own channel (routes/chat.js).
app.get('/api/admin/chat/events', callerEventsHandler)
app.use('/api/admin', isProd ? adminAuthLimiter : noopLimiter, adminRouter)

// External read-only API for other internal apps (API-key auth, GET only) —
// see routes/external.js. Own budget per key so a sync job can't starve the CRM.
const externalLimiter = rateLimit({
  windowMs: 60 * 1000, max: 120,
  standardHeaders: true, legacyHeaders: false,
  keyGenerator: (req) => String(req.headers['x-api-key'] || req.headers.authorization || '').slice(-16) || ipKeyGenerator(req.ip),
  message: { error: 'Too many requests — max 120 per minute per API key.' },
})
app.use('/api/v1', externalLimiter, externalRouter)
// Team performance numbers for the report Google Sheet's Update button.
app.use('/api/report-sheet', externalLimiter, reportSheetRouter)
// Approved converted leads only, for another app (vsl_conv_ key) — routes/converted-api.js.
app.use('/api/converted/v1', externalLimiter, convertedApiRouter)

// MCP server — /api/mcp. Lets a Claude or ChatGPT account query the CRM in
// natural language, read-only. Claude uses the API key directly; ChatGPT uses
// OAuth (mcp-oauth.js), gated by the same key. The OAuth endpoints mount BEFORE
// the MCP router so /api/mcp/oauth/* skips the MCP key-auth, and the two
// .well-known discovery docs mount on the app root (nginx proxies them).
mountOAuthWellKnown(app)
app.use('/api/mcp/oauth', oauthRouter)
app.use('/api/mcp', mcpRouter)

// Ad Farmer — the ads register / Meta spend / playbook, mounted INSIDE this
// process at /af (its API answers /af/api/*). One server, one origin, one
// login (the admin bearer token). Data lives in the VSL database. Wrapped so
// an Ad Farmer start-up problem can never take the admin API down with it.
try {
  app.use('/af', auditAdfarmer, await createAdfarmerApp({ canUse: adfarmerAccess }))
} catch (e) {
  // eslint-disable-next-line no-console
  console.error('[admin-api] Ad Farmer failed to mount (admin API still up):', e?.message || e)
}

// eslint-disable-next-line no-unused-vars
app.use((err, _req, res, _next) => {
  // eslint-disable-next-line no-console
  console.error('[admin-api] error:', err.message)
  res.status(500).json({ error: 'server error' })
})

process.on('unhandledRejection', (e) =>
  // eslint-disable-next-line no-console
  console.error('[admin-api] unhandledRejection:', e?.message || e),
)
process.on('uncaughtException', (e) =>
  // eslint-disable-next-line no-console
  console.error('[admin-api] uncaughtException (kept alive):', e?.message || e),
)

// Export the configured app so Supertest can drive it without binding a port or
// starting the pollers / WebSocket / S3 archiver below. NODE_ENV !== 'test' in
// every normal run, so production startup is unchanged — this guard is inert there.
export { app }

if (process.env.NODE_ENV !== 'test') {
const server = app.listen(config.port, () => {
  // eslint-disable-next-line no-console
  console.log(`✓ ADMIN API on http://localhost:${config.port}`)
})

// Developer → Cron Jobs (lib/cron-registry.js): every background job below is
// listed here first — on or off for THIS server, with the reason — and each run
// is timed through tracked(). A job that is off here still shows on the page.
{
  const MIN = 60 * 1000
  const oneServer = (flag) => `Runs on one server only — ${flag} isn't set here, so this copy never races the live server.`
  const autoAssignOn = process.env.ENABLE_AUTO_ASSIGN === 'true'
  // Repeat leads run on the live server (the same ENABLE_AUTO_ASSIGN marker as the
  // other live-only jobs — no app switch, the user's call); ENABLE_REPEAT_LEADS
  // =true / =false overrides it either way.
  const repeatLeadsOn = process.env.ENABLE_REPEAT_LEADS === 'true' || (autoAssignOn && process.env.ENABLE_REPEAT_LEADS !== 'false')
  const metaSyncOn = process.env.ENABLE_META_SYNC === 'true'
  const tagmangoOn = tmConfigured() && process.env.ENABLE_TAGMANGO_SYNC !== 'false' && (autoAssignOn || process.env.ENABLE_TAGMANGO_SYNC === 'true')
  const noGoogle = 'Google Sheets access is not configured on this server.'
  defineJob({ id: 'sheet-import', name: '₹199 sheet lead import', everyMs: 2 * MIN,
    enabled: sheetImportEnabled(), offReason: 'No ₹199 lead sheet is configured on this server.',
    description: 'Reads the ₹199 Google Sheet and adds or updates its rows as leads.' })
  defineJob({ id: 'pennovate-import', name: 'Pennovate lead import', everyMs: 2 * MIN,
    enabled: pennovateImportEnabled(), offReason: 'The Pennovate sheet import is not configured on this server.',
    description: 'Reads the Pennovate “Paid Leads” sheet, adds its people as paid Pennovate leads and rebuilds the Pennovate order list.' })
  defineJob({ id: 'converted-sync', name: 'Converted leads sheet', everyMs: 2 * MIN,
    enabled: googleConfigured(), offReason: noGoogle,
    description: 'Adds every newly converted lead to the “vsl paid” Google Sheet (does nothing until a sheet link is saved).' })
  defineJob({ id: 'pennovate-sheet', name: 'Pennovate live sheet', everyMs: MIN,
    enabled: googleConfigured(), offReason: noGoogle,
    description: 'Mirrors every Pennovate lead, with its setter and health-coach work, into the Pennovate Google Sheet — writes only when something changed.' })
  defineJob({ id: 'paid-sheets', name: 'Paid Leads sheets (L1 + L2)', everyMs: MIN,
    enabled: paidSheetsEnabled(), offReason: noGoogle,
    description: 'Reads the L1 PAID VSL and L2 Paid Vsl Google Sheets into Sales → Paid Leads — rewrites a sheet\'s rows only when the sheet changed.' })
  defineJob({ id: 'meta-audiences', name: 'Meta Retargeting → Meta audiences', everyMs: 60 * MIN, firstDelayMs: 2 * MIN,
    enabled: metaAudienceSyncConfigured(), offReason: 'No Meta access token is set on this server.',
    description: 'Copies the Meta Retargeting page (Cancelled / Not converted, 15+ days unchanged) into the two Meta custom audiences — the whole list each time, so changed leads drop out. Skipped when the list did not change.' })
  defineJob({ id: 'auto-assign', name: 'Setter Lead Logic Agent', everyMs: 5 * MIN, firstDelayMs: 5 * MIN,
    enabled: autoAssignOn, offReason: oneServer('ENABLE_AUTO_ASSIGN'),
    description: 'While switched ON on the Agent page, shares new unassigned leads in turns across the setter pool chosen in Leads Logic, and records who got each lead and why.' })
  defineJob({ id: 'hc-agent', name: 'HC Lead Assign Agent', everyMs: 5 * MIN, firstDelayMs: 5 * MIN,
    enabled: process.env.ENABLE_HC_AGENT === 'true', offReason: oneServer('ENABLE_HC_AGENT'),
    description: 'While switched ON on the Agent page, hands each booked 1:1 that has no coach to the best-matching free health coach.' })
  defineJob({ id: 'page-block', name: 'Idle setter lock', everyMs: MIN, firstDelayMs: MIN,
    enabled: autoAssignOn, offReason: oneServer('ENABLE_AUTO_ASSIGN'),
    description: 'When switched on in settings, locks the pages of setters who have been idle too long.' })
  // Switched OFF 2026-11-19 (the user's call): appointments are handled by hand —
  // the setter books / reschedules / cancels and moves to a coach; only the coach's
  // own "Not showed up" sends a lead back. ENABLE_AUTO_NO_SHOW=true brings it back.
  defineJob({ id: 'auto-no-show', name: 'Stale appointment bounce', everyMs: 10 * MIN, firstDelayMs: 10 * MIN,
    enabled: autoAssignOn && process.env.ENABLE_AUTO_NO_SHOW === 'true',
    offReason: autoAssignOn ? 'Switched off 2026-11-19 — appointments are handled by hand (set ENABLE_AUTO_NO_SHOW=true to bring it back).' : oneServer('ENABLE_AUTO_ASSIGN'),
    description: 'Sends any appointment that is 24 hours past its time with no health-coach update back to its setter.' })
  defineJob({ id: 'meta-sync', name: 'Meta ad data sync', everyMs: 10 * MIN,
    enabled: metaSyncOn, offReason: oneServer('ENABLE_META_SYNC'),
    description: 'Pulls today’s and yesterday’s per-ad spend, clicks and views from Facebook (a 7-day catch-up at start-up).' })
  defineJob({ id: 'view-snapshots', name: 'Dashboard snapshots', everyMs: 10 * MIN,
    enabled: metaSyncOn, offReason: oneServer('ENABLE_META_SYNC'),
    description: 'Pre-computes Analytics, Sales Board, ads report and comparison numbers for the preset date ranges, so those views open instantly.' })
  defineJob({ id: 's3-archive', name: 'Recording & media archive', everyMs: 2 * MIN, firstDelayMs: 2 * MIN,
    enabled: s3Enabled(), offReason: 'No S3 bucket is configured — files stay in the database.',
    description: 'Copies call recordings and stored media into the S3 bucket.' })
  defineJob({ id: 'media-retention', name: 'Media clean-up (S3)', everyMs: 24 * 60 * MIN, firstDelayMs: 10 * MIN,
    enabled: mediaRetentionOn(), offReason: s3Enabled() ? 'Switched off — deleting is permanent, so it runs only where ENABLE_MEDIA_RETENTION=true is set.' : 'No S3 bucket is configured — nothing is cleaned up here.',
    description: `Deletes attendance selfies older than ${CHECKIN_PHOTO_DAYS} days and call recordings older than ${RECORDING_DAYS} days, and keeps chat / Query files and selfies in S3 only (drops their old database copies).` })
  // Audit Logs keep 7 days (the user's call, 2026-12-02) — live server only: a dev
  // Mac on the live DB must never delete the live history.
  defineJob({ id: 'audit-retention', name: 'Audit log clean-up', everyMs: 60 * MIN, firstDelayMs: 5 * MIN,
    enabled: autoAssignOn, offReason: oneServer('ENABLE_AUTO_ASSIGN'),
    description: `Deletes Audit Logs entries older than ${AUDIT_KEEP_DAYS} days, every hour — so the Audit Logs page and the Attendance day activity show the last ${AUDIT_KEEP_DAYS} days only.` })
  defineJob({ id: 'tata-calls', name: 'Tata call log', everyMs: 10 * MIN, firstDelayMs: MIN,
    enabled: autoAssignOn, offReason: oneServer('ENABLE_AUTO_ASSIGN'),
    description: 'Keeps the Tata call log behind the Sales Board’s Call talk time cards complete: every call already arrives the moment it ends (Tata’s webhook); this pulls Tata’s call records for the last 3 hours (and the last 31 days once), links calls to setters by their Tata IDs in All Users, and re-reads stored calls when the reading rules change.' })
  defineJob({ id: 'funnel-switch', name: 'Funnel switch (Settings → Funnel Forms)', everyMs: MIN, firstDelayMs: MIN,
    enabled: funnelSwitchOn, offReason: oneServer('ENABLE_AUTO_ASSIGN'),
    description: 'While a funnel is switched OFF in Settings → Funnel Forms, every new lead or registration visit that still arrives in it (an old page left online, a shared link) is moved to the ON funnel picked for it. Test / preview rows never move. Each moved lead keeps its original landing page and funnel.' })
  defineJob({ id: 'wa-retarget', name: 'WhatsApp Retargeting (delayed sends)', everyMs: MIN, firstDelayMs: MIN,
    description: 'Sends the WhatsApp Retargeting templates whose interval (after 1 hour … 7 days) is up, and drops any whose lead has moved on. Real sends only where WA_RETARGET_SEND=true; elsewhere each one is logged as a dry run.' })
  defineJob({ id: 'repeat-leads', name: 'Repeat leads', everyMs: MIN, firstDelayMs: MIN,
    enabled: repeatLeadsOn, offReason: oneServer('ENABLE_AUTO_ASSIGN'),
    description: 'Looks at every new registration form: when a person comes back after more than an hour it keeps the lead with its setter (active 1:1, follow up — Contact now), alerts the health coach (coach follow up / partial payment), or clears it to Unassigned for a manager to give to a different setter (Cancelled, DNP, Not Booked, Not converted, never touched).' })
  // Google Meet consult recordings (2026-11-23): one server only, like the other
  // live jobs — ENABLE_MEET_SYNC=true where the copy should run.
  const meetSyncOn = meetConfigured() && s3Enabled() && process.env.ENABLE_MEET_SYNC === 'true'
  defineJob({ id: 'meet-recordings', name: 'Meet recordings', everyMs: 10 * MIN, firstDelayMs: 3 * MIN,
    enabled: meetSyncOn,
    offReason: !meetConfigured() ? 'GOOGLE_MEET_SA_FILE / GOOGLE_MEET_SA_JSON is not set on this server.' : !s3Enabled() ? 'No S3 bucket is configured.' : oneServer('ENABLE_MEET_SYNC'),
    description: 'Looks at every health coach linked to Google Meet (All Users → Google Meet account): each finished recording — from a link the app made, or a meeting the coach started in Meet themself — is filed under its lead and copied into S3. Ones it can’t be sure about wait under Unmatched recordings.' })
  defineJob({ id: 'tagmango-sync', name: 'TagMango students sync', everyMs: 3 * 60 * MIN, firstDelayMs: 2 * MIN,
    enabled: tagmangoOn, offReason: !tmConfigured() ? 'TAGMANGO_API_KEY / TAGMANGO_HOST are not set on this server.' : oneServer('ENABLE_AUTO_ASSIGN'),
    description: 'For every converted lead: finds the student on TagMango (phone, then email) and copies their course and video (chapter) progress, memberships and TagMango payments for the Accounts and Operations pages. Keeps one progress row per day, so daily watching can be shown.' })
  // SMS CRM every 10 minutes (2026-11-24) — the same live server as the TagMango sync.
  const smsSyncOn = smsConfigured() && process.env.ENABLE_SMS_SYNC !== 'false' && (autoAssignOn || process.env.ENABLE_SMS_SYNC === 'true')
  defineJob({ id: 'sms-sync', name: 'SMS CRM students sync', everyMs: 10 * MIN, firstDelayMs: 4 * MIN,
    enabled: smsSyncOn, offReason: !smsConfigured() ? 'SMS_API_KEY / SMS_DB_URL is not set on this server.' : oneServer('ENABLE_AUTO_ASSIGN'),
    description: 'For every converted lead: reads SMS CRM — batch, health coach, every SMS payment, refund and freeze marks (from all SMS screens), onboarding, calls, WhatsApp group, kit and L2 onboarding — for the Operations and Accounts pages. Course % history is re-read only when SMS uploads new progress.' })
}

// S3 storage — copies DB-stored media, base64 photos, the dashboard images and
// call recordings into this server's bucket, then keeps new recordings in sync.
startS3Archiver()
// Daily: 45-day selfies, 90-day recordings, chat / Query / selfie bytes out of the DB.
startMediaRetention()
// Every 10 min: Meet recordings → S3 (see the 'meet-recordings' job above).
if (meetConfigured() && s3Enabled() && process.env.ENABLE_MEET_SYNC === 'true') {
  const runMeet = tracked('meet-recordings', () => runMeetSync())
  setTimeout(() => { runMeet(); setInterval(runMeet, 10 * 60 * 1000).unref() }, 3 * 60 * 1000).unref()
}

// SHEET_JOBS_OFF=true (set in a local .env, 2026-11-17) stops every Google Sheet
// job here — ₹199 sheet import, Pennovate import, Converted sheet, Pennovate live
// sheet — so a dev machine pointed at the live DB never duplicates production's
// sheet work. Production never sets it.
const SHEET_JOBS_OFF = process.env.SHEET_JOBS_OFF === 'true'
// New-lead / new-appointment desktop notifications (lib/push.js). Off where
// PUSH_WATCH_OFF=true — set on a dev Mac that shares the live database, so only
// the live server sends them.
startPushWatcher()

// Sheet lead importer — polls the external Google Sheet (SHEET_IMPORT_ID) and
// upserts its rows as leads. Idempotent, so overlapping instances are harmless.
// New sheet rows reach the CRM within ~2 minutes; the auto-assign scheduler
// then shares them to setters per Leads Logic.
if (sheetImportEnabled() && !SHEET_JOBS_OFF) {
  const SHEET_IMPORT_MS = 2 * 60 * 1000
  // tracked() logs a failure as "[sheet-import] failed: …", as this did before.
  const runImport = tracked('sheet-import', async () => {
    const r = await importSheetLeads()
    if (r && !r.skipped && r.upserted) {
      // eslint-disable-next-line no-console
      console.log(`[sheet-import] upserted ${r.upserted}/${r.people} leads (${r.rows} sheet rows)`)
      auditSystem('Leads Imported', 'Lead Uploads', `Imported ${r.upserted} lead(s) from the ₹199 sheet (${r.rows} sheet rows)`, 'create')
    }
    if (r?.skipped) return 'Skipped — the previous run was still going'
    return { note: `${r?.upserted || 0} lead(s) from ${r?.rows || 0} sheet rows · ${r?.added || 0} new, ${r?.changed || 0} updated`,
      counts: { 'Sheet rows': r?.rows || 0, People: r?.people || 0, 'New leads': r?.added || 0, Updated: r?.changed || 0, Unchanged: (r?.upserted || 0) - (r?.added || 0) - (r?.changed || 0) },
      items: r?.items }
  })
  runImport() // once at boot, then every cycle
  setInterval(runImport, SHEET_IMPORT_MS)
  // eslint-disable-next-line no-console
  console.log('✓ sheet-import poller active (every 2 min)')
}

// Pennovate lead importer — polls the Pennovate "Paid Leads" sheet every 2 min
// and upserts its rows as funnel='pennovate' payment-success leads. Independent
// of the ₹199 importer above (own sheet, own funnel), idempotent by phone.
if (pennovateImportEnabled() && !SHEET_JOBS_OFF) {
  const PENNOVATE_IMPORT_MS = 2 * 60 * 1000
  const runPennovate = tracked('pennovate-import', async () => {
    const r = await importPennovateLeads()
    if (r && !r.skipped && r.upserted) {
      // eslint-disable-next-line no-console
      console.log(`[pennovate-import] upserted ${r.upserted}/${r.people} leads (${r.rows} sheet rows)`)
      auditSystem('Leads Imported', 'Lead Uploads', `Imported ${r.upserted} Pennovate lead(s) from the sheet (${r.rows} sheet rows)`, 'create')
    }
    if (r?.skipped) return 'Skipped — the previous run was still going'
    return { note: `${r?.upserted || 0} lead(s), ${r?.orders || 0} order(s) from ${r?.rows || 0} sheet rows · ${r?.added || 0} new, ${r?.changed || 0} updated`,
      counts: { 'Sheet rows': r?.rows || 0, People: r?.people || 0, Orders: r?.orders || 0, 'New leads': r?.added || 0, Updated: r?.changed || 0, Unchanged: (r?.upserted || 0) - (r?.added || 0) - (r?.changed || 0) },
      items: r?.items }
  })
  runPennovate() // once at boot, then every cycle
  setInterval(runPennovate, PENNOVATE_IMPORT_MS)
  // eslint-disable-next-line no-console
  console.log('✓ pennovate-import poller active (every 2 min)')
}

// Converted-leads sync — every 2 min, append any newly-converted lead to the
// dedicated "Converted Leads" Google Sheet (append-only, deduped by phone). The
// sync itself no-ops until a sheet link is stored in settings.converted_sheet_url,
// so this can run before the sheet is linked without any restart needed.
// CONVERTED_SYNC_OFF=true (set in a local .env, 2026-11-17) keeps a dev machine
// that points at the live DB from rewriting the live Converted sheet; production
// never sets it, so its poller runs as before.
if (googleConfigured() && !SHEET_JOBS_OFF && process.env.CONVERTED_SYNC_OFF !== 'true') {
  const CONVERTED_SYNC_MS = 2 * 60 * 1000
  const runConverted = tracked('converted-sync', async () => {
    const r = await syncConvertedLeads()
    if (r && !r.skipped && r.appended) {
      // eslint-disable-next-line no-console
      console.log(`[converted-sync] appended ${r.appended} new converted lead(s) (${r.converted} total converted)`)
    }
    if (r?.skipped) return 'Skipped — no sheet linked yet, or the previous run was still going'
    return { note: `${r?.appended || 0} new of ${r?.converted || 0} converted`,
      counts: { Converted: r?.converted || 0, 'Added to sheet': r?.appended || 0, 'Sheet rewritten': r?.written ? 'yes' : 'no' }, items: r?.items }
  })
  runConverted() // once at boot, then every cycle
  setInterval(runConverted, CONVERTED_SYNC_MS)
  // eslint-disable-next-line no-console
  console.log('✓ converted-sync poller active (every 2 min)')
}

// Pennovate live sheet — every minute, re-mirror every Pennovate lead (order
// details + setter + health-coach work) and the Summary tab into the sheet in
// settings.pennovate_sheet_url. Writes only when something changed, so a
// setter's or coach's update shows in the sheet within about a minute.
if (googleConfigured() && !SHEET_JOBS_OFF) {
  const PENNOVATE_SHEET_MS = 60 * 1000
  const runPennovateSheet = tracked('pennovate-sheet', async () => {
    const r = await syncPennovateSheet()
    if (r && r.written) {
      // eslint-disable-next-line no-console
      console.log(`[pennovate-sheet] wrote ${r.leads} Pennovate lead(s)`)
    }
    if (r?.skipped) return 'Skipped — no sheet linked yet, or the previous run was still going'
    if (!r?.written) return { note: `No change (${r?.leads || 0} leads)`, counts: { Leads: r?.leads || 0, 'Rows changed': 0 } }
    return { note: r.first ? `Wrote ${r.leads} lead(s) — first write since the server started` : `Wrote ${r.leads} lead(s) · ${r.items.length} row(s) changed`,
      counts: { Leads: r.leads, 'Rows changed': r.first ? '—' : r.items.length }, items: r.items }
  })
  runPennovateSheet() // once at boot, then every cycle
  setInterval(runPennovateSheet, PENNOVATE_SHEET_MS)
  // eslint-disable-next-line no-console
  console.log('✓ pennovate-sheet sync active (every 1 min)')
}

// Sales → Paid Leads — every minute, re-read the L1 and L2 paid Google Sheets (lib/paid-sheets.js).
// A sheet's rows are rewritten only when its values changed, so a row added there shows within a minute.
if (paidSheetsEnabled() && !SHEET_JOBS_OFF) {
  const runPaidSheets = tracked('paid-sheets', async () => {
    const r = await syncPaidSheets()
    const changed = r.filter((x) => x.changed)
    const errs = r.filter((x) => x.error)
    if (errs.length) throw new Error(errs.map((x) => `${x.level}: ${x.error}`).join(' · '))
    return { note: changed.length ? `Updated ${changed.map((x) => `${x.level} (${x.rows} rows)`).join(', ')}` : 'No change',
      counts: Object.fromEntries(r.map((x) => [x.level, x.rows ?? 0])) }
  })
  runPaidSheets()
  setInterval(runPaidSheets, 60 * 1000).unref()
  // eslint-disable-next-line no-console
  console.log('✓ paid-sheets sync active (every 1 min)')
}

// Marketing → Meta Retargeting → the two Meta custom audiences (lib/meta-audience-sync.js) — every hour,
// production only (a dev Mac on the live DB has SHEET_JOBS_OFF=true; staging has no Meta token).
if (metaAudienceSyncConfigured() && !SHEET_JOBS_OFF && process.env.META_AUDIENCE_SYNC !== 'off') {
  const runMetaAudiences = tracked('meta-audiences', async () => {
    const r = await syncMetaAudiences(await metaRetargetLists(15))
    const errs = r.filter((x) => x.error)
    if (errs.length) throw new Error(errs.map((x) => `${x.label}: ${x.error}`).join(' · '))
    return { note: r.map((x) => `${x.label}: ${x.skipped ? `${x.skipped} (${x.hashes})` : `replaced with ${x.sent}`}`).join(' · '),
      counts: Object.fromEntries(r.map((x) => [x.kind === 'cancelled' ? 'Cancelled' : 'Not converted', x.hashes])) }
  })
  setTimeout(() => { runMetaAudiences(); setInterval(runMetaAudiences, 60 * 60 * 1000).unref() }, 2 * 60 * 1000).unref()
  // eslint-disable-next-line no-console
  console.log('✓ meta-audiences sync active (every 1 h)')
}

// HC Lead Assign Agent (Admin → Agent) — every 5 minutes, hands booked 1:1s with
// no coach to the best-matching free coach (lib/hc-agent.js). It only acts while
// the admin has switched it ON on the page; ENABLE_HC_AGENT keeps a local dev
// copy pointed at the same DB from running a second, racing agent.
// (Production's scheduler, live since c20bb62; brought back 2026-11-16 and run
// through the Cron Jobs registry like the other jobs.)
if (process.env.ENABLE_HC_AGENT === 'true') {
  setInterval(tracked('hc-agent', async () => {
    const r = await hcAgentTick({ query })
    if (r?.skipped) return r.skipped === 'agent is off' ? 'HC Lead Assign Agent is OFF (Agent page)' : `Skipped — ${r.skipped}`
    if (r.assigned || r.needsYou) console.log(`[hc-agent] assigned ${r.assigned}, waiting ${r.waiting}, needs you ${r.needsYou}`) // eslint-disable-line no-console
    return { note: r.note || `${r.assigned || 0} assigned · ${r.waiting || 0} waiting · ${r.needsYou || 0} need you`,
      counts: { Assigned: r.assigned || 0, Waiting: r.waiting || 0, 'Need you': r.needsYou || 0 } }
  }), 5 * 60 * 1000)
  console.log('✓ HC Lead Assign Agent scheduler active (every 5 min, acts only while ON)') // eslint-disable-line no-console
}

// Funnel switch (Settings → Funnel Forms, 2026-11-26) — every minute, leads that
// arrive in a funnel switched OFF move to its ON target (lib/funnel-switch.js).
// Live server only, like Repeat leads, so a local copy on the live DB never runs it.
if (funnelSwitchOn) {
  setInterval(tracked('funnel-switch', () => runFunnelSwitchJob()), 60 * 1000)
  console.log('✓ Funnel switch active (every 1 min)') // eslint-disable-line no-console
}

// WhatsApp Retargeting — every minute, the delayed sends that are due (lib/wa-retarget.js). Runs everywhere:
// the queue only holds sends this server scheduled, and without WA_RETARGET_SEND=true they are dry runs.
setInterval(tracked('wa-retarget', () => tickQueue()), 60 * 1000).unref()

// Repeat leads — every minute, a person who registers again is kept with their
// setter, alerts the coach, or is cleared to Unassigned (lib/repeat-leads.js).
// Runs on the live server only (ENABLE_AUTO_ASSIGN, or ENABLE_REPEAT_LEADS=true),
// so a local dev copy pointed at the live database never runs it.
if (process.env.ENABLE_REPEAT_LEADS === 'true' || (process.env.ENABLE_AUTO_ASSIGN === 'true' && process.env.ENABLE_REPEAT_LEADS !== 'false')) {
  setInterval(tracked('repeat-leads', async () => {
    const r = await runRepeatLeads()
    if (r?.skipped) return `Skipped — ${r.skipped}`
    return r
  }), 60 * 1000)
  console.log('✓ Repeat leads active (every 1 min)') // eslint-disable-line no-console
}

// TagMango students sync (Accounts + Operations pages, lib/tagmango.js) — every 3
// hours on the live server (or where ENABLE_TAGMANGO_SYNC=true). The pages' "Sync
// now" button runs the same thing on demand.
if (tmConfigured() && process.env.ENABLE_TAGMANGO_SYNC !== 'false' && (process.env.ENABLE_AUTO_ASSIGN === 'true' || process.env.ENABLE_TAGMANGO_SYNC === 'true')) {
  const runTm = tracked('tagmango-sync', () => runTmSync({ query }))
  setTimeout(() => { runTm(); setInterval(runTm, 3 * 60 * 60 * 1000) }, 2 * 60 * 1000)
  console.log('✓ TagMango students sync active (every 3 h)') // eslint-disable-line no-console
}

// SMS CRM students sync — every 10 minutes on the live server (2026-11-24). Never
// overlaps itself or the 3-hourly full sync (lib/tagmango.js runSmsSync).
if (smsConfigured() && process.env.ENABLE_SMS_SYNC !== 'false' && (process.env.ENABLE_AUTO_ASSIGN === 'true' || process.env.ENABLE_SMS_SYNC === 'true')) {
  const runSms = tracked('sms-sync', () => runSmsSync({ query }))
  setTimeout(() => { runSms(); setInterval(runSms, 10 * 60 * 1000) }, 4 * 60 * 1000)
  console.log('✓ SMS CRM students sync active (every 10 min)') // eslint-disable-line no-console
}

// Tata call log (Sales Board → Call talk time) — every 10 minutes on the live
// server: Tata's call records for anything the hang-up webhook missed, links to
// setters, re-reads (lib/telephony/tata-calls.js). The webhook does the rest.
if (process.env.ENABLE_AUTO_ASSIGN === 'true') {
  const runTata = tracked('tata-calls', tataCallsTick)
  setTimeout(() => { runTata(); setInterval(runTata, 10 * 60 * 1000) }, 60 * 1000)
}

// Audit Logs: drop entries older than 7 days, hourly (the 'audit-retention' job above).
if (process.env.ENABLE_AUTO_ASSIGN === 'true') {
  const runAuditPrune = tracked('audit-retention', () => pruneAuditLogs())
  setTimeout(() => { runAuditPrune(); setInterval(runAuditPrune, 60 * 60 * 1000).unref() }, 5 * 60 * 1000).unref()
}

// Auto-assign scheduler — every 5 minutes, round-robin any NEW unassigned leads
// to the active setter pool chosen via Leads Logic → Edit → Done. So new leads
// land in the assigned setters' Leads page within ~5 minutes automatically.
// Gated to ONE instance (production) via ENABLE_AUTO_ASSIGN so a local dev copy
// pointed at the same DB doesn't run a second, racing scheduler.
if (process.env.ENABLE_AUTO_ASSIGN === 'true') {
  const AUTO_ASSIGN_MS = 5 * 60 * 1000
  setInterval(tracked('auto-assign', async () => {
    // Automatic sharing IS the Setter Lead Logic Agent (Agent page, 2026-11-16):
    // it runs only while that switch is ON. No saved switch = OFF.
    if (!(await getSetterAgent()).on) return 'Setter Lead Logic Agent is OFF (Agent page)'
    // The pool is sticky — it no longer rolls (or clears) when the batch does.
    const ids = await getAutoAssignSetters()
    if (!ids || !ids.length) return 'No setter pool chosen in Leads Logic'
    // Per-caller payment-state rules — the same ones a manual Assign uses.
    const callerStates = await getAutoAssignCallerStates()
    const r = await roundRobinAssign(ids, { callerStates, log: 'agent' })
    if (r.assigned) {
      // eslint-disable-next-line no-console
      console.log(`[auto-assign] distributed ${r.assigned} new lead(s) across ${ids.length} setter(s)`)
      auditSystem('Leads Auto-Assigned', 'Calling', `Auto-assigned ${r.assigned} new lead(s) across ${ids.length} setter(s)`, 'assign')
    }
    // Run log: each lead and the setter it went to, with the rotation's reason.
    let items = []
    if (r.shares?.length) {
      const { rows: names } = await query('SELECT id, name FROM users WHERE id = ANY($1::int[])', [[...new Set(r.shares.map((x) => x.callerId))]])
      const { rows: leadNames } = await query('SELECT phone, name FROM leads WHERE phone = ANY($1::text[])', [r.shares.map((x) => x.phone)])
      const nm = new Map(names.map((u) => [u.id, u.name])); const ln = new Map(leadNames.map((l) => [l.phone, l.name]))
      items = r.shares.map((x) => ({ phone: x.phone, name: ln.get(x.phone) || '', what: `Shared to ${nm.get(x.callerId) || `setter #${x.callerId}`}`, detail: [x.state, x.why].filter(Boolean).join(' · ') }))
    }
    return { note: `${r.assigned || 0} lead(s) shared across ${ids.length} setter(s)`, counts: { Shared: r.assigned || 0, Setters: ids.length }, items }
  }), AUTO_ASSIGN_MS)
  // eslint-disable-next-line no-console
  console.log('✓ auto-assign scheduler active (every 5 min)')

  // Page-block scheduler — every minute, if enabled, lock setters idle too long.
  const BLOCK_CHECK_MS = 60 * 1000
  setInterval(tracked('page-block', async () => {
    const cfg = await getPageBlockConfig()
    if (!cfg.enabled) return 'Switched off in settings'
    const blocked = await autoBlockIdleSetters(cfg.minutes)
    if (blocked.length) {
      // eslint-disable-next-line no-console
      console.log(`[page-block] locked ${blocked.length} idle setter(s): ${blocked.map((b) => b.name).join(', ')}`)
      auditSystem('Idle Setters Locked', 'Calling', `Locked ${blocked.length} idle setter(s): ${blocked.map((b) => b.name).join(', ')}`, 'update')
    }
    return blocked.length ? `Locked ${blocked.length} idle setter(s)` : 'No idle setters'
  }), BLOCK_CHECK_MS)
  // eslint-disable-next-line no-console
  console.log('✓ page-block scheduler active (every 1 min)')

  // Auto no-show scheduler — every 10 minutes, bounce back to the setter any
  // appointment that's been sitting 24h+ past its time with no coach update at
  // all (same gating as the schedulers above: one instance only, so a local
  // dev copy pointed at the shared DB never races this against production).
  // 10 minutes is plenty of precision for a 24-HOUR threshold.
  const NO_SHOW_CHECK_MS = 10 * 60 * 1000
  // OFF since 2026-11-19 unless ENABLE_AUTO_NO_SHOW=true (see the job registry above).
  if (process.env.ENABLE_AUTO_NO_SHOW === 'true') setInterval(tracked('auto-no-show', async () => {
    const bounced = await autoBounceStaleAppointments()
    if (bounced.length) {
      // eslint-disable-next-line no-console
      console.log(`[auto-no-show] bounced ${bounced.length} stale appointment(s) back to their setter`)
      auditSystem('Appointments Bounced', 'Appointments', `Sent ${bounced.length} stale appointment(s) back to their setter (no coach update in 24h)`, 'update')
    }
    return `${bounced.length} appointment(s) sent back`
  }), NO_SHOW_CHECK_MS)
  // eslint-disable-next-line no-console
  console.log(process.env.ENABLE_AUTO_NO_SHOW === 'true' ? '✓ auto-no-show scheduler active (every 10 min)' : '· auto-no-show scheduler OFF (appointments handled by hand)')
}

// Meta ad-daily sync — every 10 minutes, pull per-ad-per-day insights for the
// configured campaigns into meta_ad_daily. Only TODAY is refreshed each cycle
// (past days are frozen), so the marketing dashboard / analytics / best-ads all
// aggregate any date range — custom included — straight from the DB with no live
// Meta round-trip. A wider backfill runs once at boot, and yesterday is re-pulled
// each cycle so its final numbers settle. Gated to ONE instance (via
// ENABLE_META_SYNC) so two backends on the same DB don't run racing syncs.
if (process.env.ENABLE_META_SYNC === 'true') {
  const META_SYNC_MS = 10 * 60 * 1000
  const runSync = tracked('meta-sync', async (sinceDays, tag) => {
    const t = Date.now()
    const r = await refreshMetaAdDaily({ sinceDays })
    // eslint-disable-next-line no-console
    console.log(`[meta-sync${tag ? ' ' + tag : ''}] ${JSON.stringify(r)} in ${Date.now() - t}ms`)
    if (r?.skipped) return `Skipped — ${r.skipped}`
    return `${tag ? 'Catch-up: ' : ''}${r?.rows ?? 0} ad-day rows from ${r?.campaigns ?? 0} campaign(s)${r?.failed ? `, ${r.failed} failed` : ''}`
  })
  // Precompute every preset dashboard + comparison view into memory so the pages
  // load with ZERO wait (no per-request DB round-trips). Runs after each Meta
  // sync so it uses fresh spend.
  const runSnapshots = tracked('view-snapshots', async () => {
    const t = Date.now()
    const r = await computeViewSnapshots()
    // eslint-disable-next-line no-console
    console.log(`[view-snapshots] built ${r.keys} views in ${Date.now() - t}ms`)
    return `Built ${r.keys} views`
  })
  // Boot: warm-load the last persisted snapshot instantly (so a restart serves
  // without waiting), backfill 120 days of ad data, then build fresh snapshots.
  // Each cycle refreshes today+yesterday's ad data and rebuilds the views.
  ;(async () => {
    const w = await loadViewSnapshotsFromDb().catch(() => ({ loaded: 0 }))
    // eslint-disable-next-line no-console
    console.log(`[view-snapshots] warm-loaded ${w.loaded} views from DB`)
    await runSync(7, 'backfill')
    await runSnapshots()
  })()
  setInterval(async () => { await runSync(2); await runSnapshots() }, META_SYNC_MS)
  // eslint-disable-next-line no-console
  console.log('✓ meta ad-daily sync + view snapshots active (every 10 min)')
} else if (process.env.LOCAL_SNAPSHOTS !== 'off') {
  // A server that doesn't build the snapshots itself (a dev Mac on the prod tunnel) READS the
  // ones production builds (settings.view_snapshots, ~1.3 MB) at boot and every 10 min, so its
  // preset Sales Board / dashboard / comparison views open instantly instead of recomputing over
  // the tunnel (2026-11-26, user OK). Read-only. Preset views then show production's figures;
  // LOCAL_SNAPSHOTS=off computes them live (e.g. while changing a dashboard's own numbers).
  const readSnapshots = async () => {
    const w = await loadViewSnapshotsFromDb().catch(() => ({ loaded: 0 }))
    // eslint-disable-next-line no-console
    console.log(`[view-snapshots] read ${w.loaded} views built by production`)
  }
  readSnapshots()
  setInterval(readSnapshots, 10 * 60 * 1000).unref()
  // A sale approved on production drops its snapshots at once; this Mac's copy follows within a
  // minute (a tiny settings read), instead of showing the old numbers for up to 20 minutes.
  setInterval(checkViewSnapshotsDropped, 60 * 1000).unref()
}
} // end NODE_ENV !== 'test' startup guard
