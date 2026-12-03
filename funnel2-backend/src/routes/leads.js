import { Router } from 'express'
import { query } from '../db.js'
import { ah } from '../lib/ah.js'
import { parseFunnel } from '../lib/funnel.js'
import { syncLeadsToSheetSafe } from '../lib/google-sheets.js'
import { watiConfigured, watiLeadAlert } from '../lib/wati.js'

export const leadsRouter = Router()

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

    await query(
      // batch_code is stamped from the batch whose ENROLMENT WINDOW covers today
      // (IST — the business day, not the server's UTC day). Windows shouldn't
      // overlap; the latest start wins if legacy ones do. An existing lead keeps
      // the batch it was first stamped with.
      `INSERT INTO leads (phone, name, source, source_detail, funnel,
              utm_source, utm_medium, utm_campaign, utm_content, utm_term, fbclid, gclid, landing_page_url,
              batch_code)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13,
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
              updated_at = now()`,
      [phone, name, source, sourceDetail, funnel,
        utmSource, utmMedium, utmCampaign, utmContent, utmTerm, fbclid, gclid, landingPage],
    )
    res.json({ ok: true, phone })
    // Per-arrival attribution: append THIS arrival's own utm/landing (append-only,
    // fire-and-forget). The `leads` row keeps first-touch utm via COALESCE, so a
    // returning lead's later funnel would otherwise be lost — this preserves each
    // visit's real source for the admin's duplicate-aware Leads view. Never blocks
    // or breaks registration (runs after the response, swallows any error incl. a
    // not-yet-migrated table).
    query(
      `INSERT INTO lead_arrivals (phone, funnel, utm_source, utm_medium, utm_campaign,
          utm_content, utm_term, fbclid, gclid, landing_page_url)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [phone, funnel, utmSource, utmMedium, utmCampaign, utmContent, utmTerm, fbclid, gclid, landingPage],
    ).catch(() => {})
    syncLeadsToSheetSafe() // keep the linked Google Sheet live (fire-and-forget)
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
