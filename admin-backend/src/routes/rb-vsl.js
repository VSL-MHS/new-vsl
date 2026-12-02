// RB Module → VSL Funnel: live data (the user's call, 2026-11-19).
//
// GET /api/admin/rb-vsl?from=YYYY-MM-DD&to=YYYY-MM-DD  (both empty = all time)
// Read-only. Returns one row per ad per day — the shape the page's own
// aggregate() sums (admin-frontend/src/admin/rbmodule/rbData.js), so every
// card, meter, table total and export is built from the same rows.
//
// Definitions (agreed with the user 2026-11-19):
// - Scope: the WHOLE APP (the user's call, 2026-11-24; was 199 - MHS only) — Meta
//   spend from every campaign saved in Meta settings; leads = every funnel
//   (199 - MHS, 199 - TFS, Pennovate, SPL Webinar, ₹50, MDC Camp, Incoming,
//   uploads), TEST left out — the Sales Board's "All funnels".
// - Cohort: leads, payments, bookings and consultations are dated by the day the
//   lead REGISTERED (IST). L2 SALES (and L2 collected) are dated by the day the
//   sale was PAID — CONV_AT, the Sales Board's conversion date (the user's call,
//   2026-11-19) — so a November sale from an October lead counts in November.
// - Paid lead = the ₹199 booking payment succeeded (LEAD_PAY_SUCCESS); Free
//   lead = every other lead. Each lead's booking / consultation / sale counts
//   in its own group.
// - Booked / Attended = the Sales Board's rule (2026-11-24): by BOOKING day,
//   whenever the lead registered — Booked once on its first booking day in the
//   dates, Attended (consulted) under its latest booking's day.
//   L2 sale = converted (approved) with consult Level 'level 2' or 'level 1 & 2'
//   (L1-only and no-Level conversions are left out), L2 collected =
//   the coach's Paid amount (revenueSql) — the app-wide rules.
// - Ad clicks = Meta link clicks (falls back to clicks); squeeze visitors =
//   Meta landing-page views.
// - Not tracked by the app → null (the page shows "—"): VSL page visits / watch
//   %, L2 refunds and cancellations, video length. (Ad creator / angle come from
//   Ad Farmer — see adFarmerMeta.)
// Leads with no ADnnn code land on one "No ad code" row so totals match the CRM.

const AD_CODE = (p = '') => `COALESCE(NULLIF(substring(COALESCE(${p}utm_content,'') from '(?i)AD[_ ]*0*([0-9]+)'),''),
                                       substring(COALESCE(${p}utm_term,'') from '(?i)AD[_ ]*0*([0-9]+)'))`
const NO_CODE = '__untracked__'
const ymd = (s) => (/^\d{4}-\d{2}-\d{2}$/.test(String(s || '')) ? String(s) : null)
const todayIst = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date())

function canSee(req) {
  // The "Rahul Bhatnagar" role (rb_viewer) exists only to see this page.
  if (req.orgRole === 'rb_viewer' && req.userId) return true
  if (req.role !== 'admin') return false
  if (!req.userId) return true // super admin
  const p = req.pages
  if (Array.isArray(p)) return p.includes('rbmodule') || p.includes('rbmodule:vsl')
  return Boolean(p && ((p.rbmodule && p.rbmodule.view) || (p['rbmodule:vsl'] && p['rbmodule:vsl'].view)))
}

// "Created by" + "Creative angle" come from Ad Farmer's register (the user's call,
// 2026-11-19): ads[].editor (Creative → Who made it) and ads[].concept (C1…, labelled
// by the register's concepts list), keyed by the ad number's digits ("AD155" → "155"),
// the same key this page uses. A copy with no editor of its own takes the editor of
// another ad cut from the same creative. Read-only; cached a minute (the register is
// a ~250 KB JSON document); no register (staging without Ad Farmer) = blanks as before.
let _afMeta = { at: 0, map: null }
async function adFarmerMeta(query) {
  if (_afMeta.map && Date.now() - _afMeta.at < 60 * 1000) return _afMeta.map
  const map = new Map()
  try {
    const { rows: [r] } = await query(`SELECT value FROM adfarmer_docs WHERE key = 'library'`)
    const lib = typeof r?.value === 'string' ? JSON.parse(r.value) : (r?.value || {})
    const ads = Array.isArray(lib.ads) ? lib.ads : []
    const angleOf = new Map((lib.concepts || []).map((c) => [c.code, c.label]))
    const familyEditor = new Map()
    for (const a of ads) if (a?.creativeId && a.editor && !familyEditor.has(a.creativeId)) familyEditor.set(a.creativeId, a.editor)
    for (const a of ads) {
      const d = String(a?.number || '').match(/(\d+)/)
      if (!d) continue
      const creator = String(a.editor || familyEditor.get(a.creativeId) || '').trim() || null
      const angle = a.concept ? (angleOf.get(a.concept) || a.concept) : null
      if (creator || angle) map.set(String(Number(d[1])), { creator, angle })
    }
  } catch (e) {
    if (e?.code !== '42P01') console.warn('[rb-vsl] Ad Farmer register not read:', e?.message || e)   // 42P01 = no adfarmer_docs table
  }
  _afMeta = { at: Date.now(), map }
  return map
}

// deps: the shared funnel helpers from admin.js, passed in so this file never
// writes its own definition of a stage.
// The WHOLE APP (the user's call, 2026-11-24): every funnel — 199 - MHS, 199 - TFS,
// Pennovate, SPL Webinar, ₹50, MDC Camp, Incoming, uploads — exactly the Sales
// Board's "All funnels" (TEST leads only left out). Meta spend = every saved campaign.
const WHOLE_APP = String.raw`COALESCE(batch_code,'')<>'TEST' AND COALESCE(source,'')<>'test'`

export function registerRbVsl(router, deps) {
  const { query, ah, ensureMetaAdDaily, funnelCampaignIds, LEAD_PAY_SUCCESS, LEAD_CONVERTED,
    bookedSql, showedFromBookingSql, revenueSql, TRIPWIRE_RUPEES, CONV_AT, BOOK_DAY_SQL, BOOKING_NOTE, consultedSql, latestBookDaySql } = deps

  // Leaderboard (the user's call, 2026-11-19): HEALTH COACHES only (no setters),
  // and only the coaches who GOT leads (any funnel) in the picked dates — dated by
  // the day the lead was handed to the coach (hc_assigned_at, IST). So "Today"
  // = coaches who got a lead today; "Last month" = coaches who had leads then.
  // For those leads: Consultations = the 1:1 happened (showedFromBookingSql),
  // Conversions = of those, an L2 sale (L2 or L1 & L2). Read-only.
  router.get('/rb-vsl/leaderboard', ah(async (req, res) => {
    if (!canSee(req)) return res.status(403).json({ error: 'RB Module only' })
    const from = ymd(req.query?.from)
    const to = ymd(req.query?.to)
    const consulted = showedFromBookingSql()
    const l2 = `${consulted} AND ${LEAD_CONVERTED} AND hc_data->>'level' IN ('level 2', 'level 1 & 2')`
    const w = [WHOLE_APP, 'hc_user_id IS NOT NULL']
    const p = []
    if (from && to) { p.push(from, to); w.push(`(hc_assigned_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN $1::date AND $2::date`) }
    const { rows } = await query(
      `SELECT u.id, u.name, x.leads, x.consultations, x.conversions
         FROM (SELECT hc_user_id, COUNT(*)::int AS leads,
                      COUNT(*) FILTER (WHERE ${consulted})::int AS consultations,
                      COUNT(*) FILTER (WHERE ${l2})::int AS conversions
                 FROM leads WHERE ${w.join(' AND ')} GROUP BY 1) x
         JOIN users u ON u.id = x.hc_user_id AND u.role = 'health_coach'`, p)
    res.set('Cache-Control', 'no-store')
    res.json({ from, to, coaches: rows })
  }))

  router.get('/rb-vsl', ah(async (req, res) => {
    if (!canSee(req)) return res.status(403).json({ error: 'RB Module only' })
    const from = ymd(req.query?.from)
    const to = ymd(req.query?.to)
    const hasRange = Boolean(from && to)
    await ensureMetaAdDaily()
    const FUNNEL = 'all' // the whole app (the user's call, 2026-11-24)
    const campIds = await funnelCampaignIds(FUNNEL)

    // Meta delivery per ad code per day.
    const mp = [campIds]
    const mw = ['campaign_id = ANY($1)']
    if (hasRange) { mp.push(from, to); mw.push('day >= $2::date AND day <= $3::date') }
    const metaRows = campIds.length ? (await query(
      `SELECT COALESCE(substring(ad_name from '(?i)AD[_ ]*0*([0-9]+)'), ad_id) AS code, to_char(day, 'YYYY-MM-DD') AS date,
              SUM(spend)::float AS spend, SUM(impressions)::bigint AS impressions,
              SUM(CASE WHEN COALESCE(link_clicks,0) > 0 THEN link_clicks ELSE clicks END)::bigint AS clicks,
              SUM(landing_page_views)::bigint AS lpv, SUM(video_3s)::bigint AS v3, SUM(video_thruplay)::bigint AS tp
         FROM meta_ad_daily WHERE ${mw.join(' AND ')} GROUP BY 1, 2`, mp)).rows : []
    const adInfo = campIds.length ? (await query(
      `SELECT COALESCE(substring(ad_name from '(?i)AD[_ ]*0*([0-9]+)'), ad_id) AS code,
              max(ad_name) AS name, max(campaign_name) AS campaign, max(adset_name) AS adset, SUM(video_3s)::bigint AS v3
         FROM meta_ad_daily WHERE campaign_id = ANY($1) GROUP BY 1`, [campIds])).rows : []
    // The ad's creative for the play button (the user's call, 2026-11-19): per code,
    // the Meta ad id that spent most (preferring one whose creative Meta sync has
    // stored in meta_ads) + its still image. The video itself is streamed on click
    // by the existing /meta-ad-video route, so no signed video URL goes stale here.
    const media = new Map()
    if (campIds.length) {
      try {
        const mRows = (await query(
          `SELECT DISTINCT ON (d.code) d.code, d.ad_id, m.data->'creative' AS cr
             FROM (SELECT COALESCE(substring(ad_name from '(?i)AD[_ ]*0*([0-9]+)'), ad_id) AS code, ad_id, SUM(spend) AS sp
                     FROM meta_ad_daily WHERE campaign_id = ANY($1) GROUP BY 1, 2) d
             LEFT JOIN meta_ads m ON m.ad_id = d.ad_id
            ORDER BY d.code, (m.ad_id IS NOT NULL) DESC, d.sp DESC NULLS LAST`, [campIds])).rows
        for (const m of mRows) {
          const cr = m.cr || {}
          const oss = cr.object_story_spec || {}
          media.set(m.code, {
            metaAdId: m.ad_id || null,
            hasVideo: Boolean(cr.video_id || oss.video_data?.video_id),
            image: oss.video_data?.image_url || cr.image_url || oss.link_data?.picture || cr.thumbnail_url || null,
          })
        }
      } catch { /* no creative data yet — the play button falls back to Meta */ }
    }

    // The lead cohort per ad code per registration day, split Free / Paid.
    const paid = LEAD_PAY_SUCCESS
    // Sale = L2 or L1 & L2 only (the user's call, 2026-11-19): L1-only and no-Level conversions never count.
    const l2 = `${LEAD_CONVERTED} AND hc_data->>'level' IN ('level 2', 'level 1 & 2')`
    const lw = [WHOLE_APP]
    const lp = []
    if (hasRange) {
      lp.push(from, to)
      lw.push(`(registered_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN $1::date AND $2::date`)
    }
    const leadRows = (await query(
      `SELECT ${AD_CODE()} AS code, to_char((registered_at AT TIME ZONE 'Asia/Kolkata')::date, 'YYYY-MM-DD') AS date,
              COUNT(*)::int AS leads,
              COUNT(*) FILTER (WHERE ${paid})::int AS paid,
              0 AS free_booked, 0 AS paid_booked, 0 AS free_att, 0 AS paid_att,
              0 AS free_sales, 0 AS paid_sales, 0 AS collected
         FROM leads WHERE ${lw.join(' AND ')} AND registered_at IS NOT NULL GROUP BY 1, 2`, lp)).rows

    // Booked + Attended the SALES BOARD way (the user's call, 2026-11-24 "match Board"):
    // by the BOOKING day, whenever the lead registered (funnelStageSql 'activity').
    //   Booked   = a booking call in the dates — each lead once, on its first booking day there.
    //   Attended = showed up, under its latest booking's day (so never more than Booked).
    const inR = (col) => (hasRange ? `${col} BETWEEN $1::date AND $2::date` : `${col} IS NOT NULL`)
    const bw = [WHOLE_APP, bookedSql()]
    const bookRows = (await query(
      `WITH b AS (
         SELECT ${AD_CODE()} AS code, (${paid}) AS is_paid,
                (SELECT min(${BOOK_DAY_SQL('bk')}) FROM call_notes bk
                  WHERE bk.lead_phone = leads.phone AND ${BOOKING_NOTE('bk')} AND ${inR(BOOK_DAY_SQL('bk'))}) AS bday,
                CASE WHEN ${consultedSql()} THEN ${latestBookDaySql()} END AS cday
           FROM leads WHERE ${bw.join(' AND ')})
       SELECT code, to_char(bday, 'YYYY-MM-DD') AS date, 0 AS leads, 0 AS paid,
              COUNT(*) FILTER (WHERE NOT is_paid)::int AS free_booked, COUNT(*) FILTER (WHERE is_paid)::int AS paid_booked,
              0 AS free_att, 0 AS paid_att, 0 AS free_sales, 0 AS paid_sales, 0 AS collected
         FROM b WHERE bday IS NOT NULL GROUP BY 1, 2
       UNION ALL
       SELECT code, to_char(cday, 'YYYY-MM-DD'), 0, 0, 0, 0,
              COUNT(*) FILTER (WHERE NOT is_paid)::int, COUNT(*) FILTER (WHERE is_paid)::int, 0, 0, 0
         FROM b WHERE ${inR('cday')} GROUP BY 1, 2`, hasRange ? [from, to] : [])).rows

    // L2 sales by PAYMENT date (CONV_AT, IST), whenever the lead registered — same
    // funnel / marketing scope; the Free / Paid split is still the lead's own ₹199.
    const sw = [WHOLE_APP, l2]
    const sp = []
    if (hasRange) {
      sp.push(from, to)
      sw.push(`(${CONV_AT} AT TIME ZONE 'Asia/Kolkata')::date BETWEEN $1::date AND $2::date`)
    }
    const saleRows = (await query(
      `SELECT ${AD_CODE()} AS code, to_char((${CONV_AT} AT TIME ZONE 'Asia/Kolkata')::date, 'YYYY-MM-DD') AS date,
              0 AS leads, 0 AS paid, 0 AS free_booked, 0 AS paid_booked, 0 AS free_att, 0 AS paid_att,
              COUNT(*) FILTER (WHERE NOT ${paid})::int AS free_sales,
              COUNT(*) FILTER (WHERE ${paid})::int AS paid_sales,
              COALESCE(SUM(${revenueSql()}), 0)::float AS collected
         FROM leads WHERE ${sw.join(' AND ')} GROUP BY 1, 2`, sp)).rows

    // Merge into one row per (ad, day).
    const key = (c, d) => `${c}|${d}`
    const rows = new Map()
    const row = (code, date) => {
      const k = key(code, date)
      if (!rows.has(k)) {
        rows.set(k, {
          adId: code, date, spend: 0, impressions: 0, clicks: 0, squeeze: 0, plays3: 0, thruplays: 0,
          leads: 0, paid: 0, freeBooked: 0, paidBooked: 0, freeAttended: 0, paidAttended: 0,
          freeSales: 0, paidSales: 0, l2Collected: 0, bookingFees: 0,
          // not tracked by the app
          vsl: null, vslStarts: null, vslHalf: null, vslComplete: null, refunds: null, refundAmount: null, cancellations: null,
        })
      }
      return rows.get(k)
    }
    for (const m of metaRows) {
      const r = row(m.code, m.date)
      r.spend += Number(m.spend) || 0; r.impressions += Number(m.impressions) || 0; r.clicks += Number(m.clicks) || 0
      r.squeeze += Number(m.lpv) || 0; r.plays3 += Number(m.v3) || 0; r.thruplays += Number(m.tp) || 0
    }
    const known = new Set(adInfo.map((a) => a.code))
    for (const l of [...leadRows, ...bookRows, ...saleRows]) {
      // A lead whose code isn't one of the funnel's Meta ads still counts — on the "No ad code" row.
      const r = row(l.code && known.has(l.code) ? l.code : NO_CODE, l.date)
      r.leads += l.leads; r.paid += l.paid
      r.freeBooked += l.free_booked; r.paidBooked += l.paid_booked
      r.freeAttended += l.free_att; r.paidAttended += l.paid_att
      r.freeSales += l.free_sales; r.paidSales += l.paid_sales
      r.l2Collected += Number(l.collected) || 0
      r.bookingFees += l.paid * TRIPWIRE_RUPEES
    }
    const records = [...rows.values()].map((r) => ({ ...r, freeEligible: r.leads - r.paid })).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))

    const af = await adFarmerMeta(query)
    const ads = adInfo.map((a) => ({
      id: a.code, name: a.name || a.code, campaign: a.campaign || '', adSet: a.adset || '',
      format: media.get(a.code)?.hasVideo || Number(a.v3) > 0 ? 'Video' : 'Image', fee: TRIPWIRE_RUPEES,
      creator: af.get(String(a.code))?.creator || null, angle: af.get(String(a.code))?.angle || null, duration: null,
      metaAdId: media.get(a.code)?.metaAdId || null, image: media.get(a.code)?.image || null,
    }))
    if (records.some((r) => r.adId === NO_CODE)) {
      ads.push({ id: NO_CODE, name: 'No ad code (organic / untracked)', campaign: '', adSet: '', format: 'Other', fee: TRIPWIRE_RUPEES, creator: null, angle: null, duration: null, untracked: true })
    }
    res.set('Cache-Control', 'no-store')
    res.json({ asOf: todayIst(), from, to, ads, records })
  }))
}
