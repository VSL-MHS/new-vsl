import { Router } from 'express'
import { query } from '../db.js'
import { ah } from '../lib/ah.js'
import { parseFunnel } from '../lib/funnel.js'
import { syncLeadsToSheetSafe } from '../lib/google-sheets.js'
import { watiConfigured, watiLeadAlert } from '../lib/wati.js'
import { sendCapiEvent } from '../lib/meta-capi.js'
import { isSplWebinarUrl } from '../lib/spl-webinar.js'

export const leadsRouter = Router()

// lead_arrivals.visitor_id — the id the Page Test link (guide.myhealthschool.in)
// gives a browser and the page sends back with the form. It joins the pages a
// person was shown before registering (guide_clicks) to the lead. The column is
// added by the first registration that carries one (there is no migration step);
// if writing it fails for any reason the arrival is written without it, because
// an arrival is the per-visit attribution and must never be lost for a nicety.
const VISITOR_RE = /^[A-Za-z0-9_-]{8,40}$/
const ARRIVAL_COLS = `phone, funnel, utm_source, utm_medium, utm_campaign,
          utm_content, utm_term, fbclid, gclid, landing_page_url`
let visitorColumnReady = null
export async function insertArrival(values, visitorId) {
  if (visitorId) {
    try {
      if (!visitorColumnReady) {
        visitorColumnReady = query(`ALTER TABLE lead_arrivals ADD COLUMN IF NOT EXISTS visitor_id TEXT`)
          .then(() => query(`CREATE INDEX IF NOT EXISTS lead_arrivals_visitor ON lead_arrivals (visitor_id) WHERE visitor_id IS NOT NULL`))
          .catch((e) => { visitorColumnReady = null; throw e })
      }
      await visitorColumnReady
      await query(
        `INSERT INTO lead_arrivals (${ARRIVAL_COLS}, visitor_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [...values, visitorId],
      )
      return
    } catch (err) {
      console.warn('[leads] arrival visitor id not saved, saving the arrival without it:', err.message)
    }
  }
  await query(
    `INSERT INTO lead_arrivals (${ARRIVAL_COLS})
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
    values,
  )
}

// Best-effort client IP (behind nginx/EC2 the real IP is in x-forwarded-for).
// nginx APPENDS the real peer IP rather than replacing the header, so a
// visitor can prepend any IP they like as the FIRST value — the LAST hop is
// the one nginx itself added and is the only one that can't be spoofed.
// (Not a security gate — this only affects Meta CAPI match-quality data — but
// worth getting the real IP rather than a client-forgeable one regardless.)
function clientIp(req) {
  const xff = String(req.headers['x-forwarded-for'] || '').split(',').map((s) => s.trim()).filter(Boolean)
  return (xff.length ? xff[xff.length - 1] : null) || req.socket?.remoteAddress || null
}

// FORM 1 — registration gate. Creates (or returns) the lead, keyed by phone.
leadsRouter.post(
  '/',
  ah(async (req, res) => {
    const name = String(req.body?.name || '').trim()
    const phone = normalizePhone(req.body?.phone)
    if (!name || !phone) return res.status(400).json({ error: 'name and phone required' })
    // 'meta' when the visitor arrived from a Meta/FB ad; else WhatsApp/organic.
    const source = String(req.body?.source || '') === 'meta' ? 'meta' : null
    // Which Meta ad/campaign they came from (only meaningful for meta leads).
    const sourceDetail =
      source === 'meta' ? String(req.body?.sourceDetail || '').trim().slice(0, 200) || null : null
    // Which funnel this registration belongs to ('paid' | 'free').
    const funnel = parseFunnel(req.body?.funnel)

    // First-touch ad attribution (kept once, never overwritten by a later blank).
    const s = (v, n = 200) => (v == null ? null : String(v).trim().slice(0, n) || null)
    const utmSource = s(req.body?.utm_source, 60)
    const utmMedium = s(req.body?.utm_medium, 60)
    const utmCampaign = s(req.body?.utm_campaign)
    const utmContent = s(req.body?.utm_content)
    const utmTerm = s(req.body?.utm_term)
    const fbclid = s(req.body?.fbclid, 400)
    const gclid = s(req.body?.gclid, 400)
    const landingPage = s(req.body?.landing_page_url, 500)
    // Meta CAPI browser identifiers + dedup id (tb_application event).
    const fbp = s(req.body?.fbp, 200)
    const fbc = s(req.body?.fbc, 400)
    const eventId = s(req.body?.event_id, 100)
    // The CUSTOMER's browser context. Stored on the lead because Purchase199
    // fires later from the Razorpay webhook, which has no browser request — its
    // only ip would be Razorpay's. Meta asks for these to lift match quality.
    const cIp = clientIp(req)
    const cUa = s(req.headers['user-agent'], 500)
    // Page Test journey id from the guide link (?sp_vid=…), sent by the page.
    const visitorId = VISITOR_RE.test(String(req.body?.visitor_id || '')) ? String(req.body.visitor_id) : null

    await query(
      // batch_code is stamped from the batch whose ENROLMENT WINDOW covers today
      // (IST — the business day, not the server's UTC day). Windows shouldn't
      // overlap; the latest start wins if legacy ones do. An existing lead keeps
      // the batch it was first stamped with.
      `INSERT INTO leads (phone, name, source, source_detail, funnel,
              utm_source, utm_medium, utm_campaign, utm_content, utm_term, fbclid, gclid, landing_page_url,
              fbp, fbc, application_event_id, client_ip, client_user_agent,
              batch_code)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18,
              (SELECT code FROM batches
                WHERE (now() AT TIME ZONE 'Asia/Kolkata')::date BETWEEN start_date AND end_date
                ORDER BY start_date DESC LIMIT 1))
       ON CONFLICT (phone) DO UPDATE SET name = CASE WHEN COALESCE(leads.hc_data->'onboard'->>'name', '') <> '' THEN leads.name ELSE EXCLUDED.name END,  -- onboarding Name stays (2026-12-02)
              batch_code = COALESCE(leads.batch_code, EXCLUDED.batch_code),
              source = COALESCE(leads.source, EXCLUDED.source),
              source_detail = COALESCE(leads.source_detail, EXCLUDED.source_detail),
              funnel = EXCLUDED.funnel,
              utm_source = COALESCE(leads.utm_source, EXCLUDED.utm_source),
              utm_medium = COALESCE(leads.utm_medium, EXCLUDED.utm_medium),
              utm_campaign = COALESCE(leads.utm_campaign, EXCLUDED.utm_campaign),
              utm_content = COALESCE(leads.utm_content, EXCLUDED.utm_content),
              utm_term = COALESCE(leads.utm_term, EXCLUDED.utm_term),
              fbclid = COALESCE(leads.fbclid, EXCLUDED.fbclid),
              gclid = COALESCE(leads.gclid, EXCLUDED.gclid),
              landing_page_url = COALESCE(leads.landing_page_url, EXCLUDED.landing_page_url),
              fbp = COALESCE(leads.fbp, EXCLUDED.fbp),
              fbc = COALESCE(leads.fbc, EXCLUDED.fbc),
              application_event_id = EXCLUDED.application_event_id,
              -- prefer the NEWEST browser context (closest to the purchase),
              -- but never null out a value we already have
              client_ip = COALESCE(EXCLUDED.client_ip, leads.client_ip),
              client_user_agent = COALESCE(EXCLUDED.client_user_agent, leads.client_user_agent),
              updated_at = now()`,
      [phone, name, source, sourceDetail, funnel,
        utmSource, utmMedium, utmCampaign, utmContent, utmTerm, fbclid, gclid, landingPage,
        fbp, fbc, eventId, cIp, cUa],
    )
    res.json({ ok: true, phone })
    // Per-arrival attribution: append THIS arrival's own utm/landing (append-only,
    // fire-and-forget). The `leads` row keeps first-touch utm via COALESCE, so a
    // returning lead's later funnel would otherwise be lost — this preserves each
    // visit's real source for the admin's duplicate-aware Leads view. Never blocks
    // or breaks registration (runs after the response, swallows any error incl. a
    // not-yet-migrated table).
    insertArrival(
      [phone, funnel, utmSource, utmMedium, utmCampaign, utmContent, utmTerm, fbclid, gclid, landingPage],
      visitorId,
    ).catch(() => {})
    syncLeadsToSheetSafe() // keep the linked Google Sheet live (fire-and-forget)

    // Server-side copy of the browser `PaymentStarted` event (fired when the
    // visitor clicks "Book Your Appointment"). Custom name — all standard names are
    // restricted on this health-flagged pixel — with the SAME event_id so the
    // browser and CAPI PaymentStarted deduplicate. Fire-and-forget.
    // SPL Webinar (1to1consult) sends NO Meta events — the page has no pixel.
    if (funnel !== 'free' && !isSplWebinarUrl(landingPage)) {
      sendCapiEvent({
        event_name: 'PaymentStarted',
        event_id: eventId || undefined,
        phone,
        fbc, fbp,
        client_ip: clientIp(req),
        client_user_agent: req.headers['user-agent'] || null,
        event_source_url: landingPage || undefined,
        value: null,
      }).catch(() => {})
    }
  }),
)

// Watch-time checkpoint. Called by the player at 25% / 50% / 75% / finished
// (relative to the video's actual length, so any duration works).
// hit_8min / hit_15min are the legacy column names — they now store the
// 50% / 75% milestones. Old checkpoint keys are still accepted.
leadsRouter.post(
  '/:phone/progress',
  ah(async (req, res) => {
    const phone = normalizePhone(req.params.phone)
    const percent = clampPercent(req.body?.percent)
    const checkpoint = String(req.body?.checkpoint || '')

    const cols = {
      25: 'hit_25',
      50: 'hit_8min',
      75: 'hit_15min',
      '8min': 'hit_8min',
      '15min': 'hit_15min',
      finished: 'finished',
    }
    const flag = cols[checkpoint]

    await query(
      `UPDATE leads
          SET watch_percent = GREATEST(watch_percent, $2),
              ${flag ? `${flag} = true,` : ''}
              updated_at = now()
        WHERE phone = $1`,
      [phone, percent],
    )

    // Lead finished the video (100%) → fire the internal lead_alert exactly once.
    // The guarded UPDATE (lead_alert_sent = false) makes repeat/retry pings no-ops.
    if (percent >= 100 || checkpoint === 'finished') {
      const { rows } = await query(
        `UPDATE leads SET lead_alert_sent = true
           WHERE phone = $1 AND watch_percent >= 100 AND lead_alert_sent = false
           RETURNING name, phone`,
        [phone],
      )
      if (rows.length && watiConfigured()) {
        watiLeadAlert(rows[0]).catch((e) =>
          // eslint-disable-next-line no-console
          console.error('[wati] lead_alert failed:', e.message),
        )
      }
    }

    res.json({ ok: true })
  }),
)

// Time-on-Page engagement signal (checklist event #2). DB-only, not sent to
// Meta. Stores the largest cumulative active-seconds seen for this lead.
leadsRouter.post(
  '/:phone/time',
  ah(async (req, res) => {
    const phone = normalizePhone(req.params.phone)
    const seconds = Math.max(0, Math.min(86400, Math.round(Number(req.body?.seconds) || 0)))
    if (phone && seconds > 0) {
      await query(
        `UPDATE leads SET time_on_page_seconds = GREATEST(COALESCE(time_on_page_seconds, 0), $2),
                updated_at = now()
          WHERE phone = $1`,
        [phone, seconds],
      ).catch(() => {})
    }
    res.json({ ok: true })
  }),
)

// Canonicalise to a 10-digit Indian mobile. Strips a leading 0 or 91 country
// code, then requires a real mobile: exactly 10 digits starting with 6–9.
// Returns '' for anything invalid (5-digit junk, 9999999999, etc.) so the
// caller rejects it. Storing the bare 10 digits keeps WATI's toWati() (which
// prefixes 91) and payment phone-matching consistent.
function normalizePhone(raw) {
  const digits = String(raw || '').replace(/\D/g, '')
  // Strip a leading 0/91 country code ONLY when extra digits are present —
  // never from a bare 10-digit number (e.g. 9176xxxxxx legitimately starts "91").
  const local = digits.length > 10 ? digits.replace(/^(0+|91)/, '') : digits
  if (!/^[6-9]\d{9}$/.test(local)) return '' // wrong length or bad start digit
  if (/^(\d)\1{9}$/.test(local)) return ''    // all-same-digit (9999999999)
  return local
}
function clampPercent(p) {
  const n = Number(p)
  if (!Number.isFinite(n)) return 0
  return Math.max(0, Math.min(100, Math.round(n)))
}
