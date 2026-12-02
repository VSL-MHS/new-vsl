// The Lead registry's visit rows, shared by the admin routes (Analytics / Sales Board / registry) and by Ad Farmer's
// CRM leads feed, so every page counts a checkout the same way. See the comment where routes/admin.js uses it.
export const REG_VISIT_CTE = `
      WITH marked AS (
        SELECT s.phone, s.created_at, s.paid, s.paid_at, s.rzp_order_id,
          CASE WHEN LAG(s.created_at) OVER (PARTITION BY s.phone ORDER BY s.created_at) IS NULL
                OR s.created_at - LAG(s.created_at) OVER (PARTITION BY s.phone ORDER BY s.created_at) > interval '1 hour'
               THEN 1 ELSE 0 END AS is_new
        FROM submissions s ),
      numbered AS (
        SELECT *, SUM(is_new) OVER (PARTITION BY phone ORDER BY created_at ROWS UNBOUNDED PRECEDING) AS visit_no
        FROM marked ),
      checkout_visits AS (
        SELECT phone, MIN(created_at) AS visit_at, BOOL_OR(paid) AS visit_paid,
               MAX(paid_at) AS visit_paid_at,
               (ARRAY_AGG(rzp_order_id ORDER BY created_at DESC))[1] AS visit_order,
               'checkout' AS kind
        FROM numbered GROUP BY phone, visit_no ),
      -- Each Pennovate sheet row (a paid order, mirrored by pennovate-import.js)
      -- is a visit of its own — never folded into a nearby ₹199 checkout — so a
      -- ₹199 buyer who joins Pennovate, or a repeat Pennovate order, numbers in
      -- as a Duplicate exactly like any other re-registration.
      visits AS (
        SELECT *, ROW_NUMBER() OVER (PARTITION BY phone ORDER BY visit_at, kind) AS visit_no
        FROM (SELECT * FROM checkout_visits
              UNION ALL
              SELECT phone, purchased_at, TRUE, purchased_at, NULL, 'pennovate'
                FROM pennovate_orders) av ),
      -- Per-visit attribution: the arrival that DROVE this checkout = the latest
      -- lead_arrivals row at/just before the visit's first checkout. When no
      -- arrival was captured (older leads / not yet deployed) every field is NULL
      -- and the lead's first-touch utm below is used instead, so behaviour is
      -- unchanged until real per-arrival data exists.
      visit_utm AS (
        SELECT v.phone, v.visit_no, v.kind,
               a.funnel AS v_funnel, a.landing_page_url AS v_landing,
               a.utm_source AS v_utm_source, a.utm_medium AS v_utm_medium,
               a.utm_campaign AS v_utm_campaign, a.utm_content AS v_utm_content,
               a.utm_term AS v_utm_term, a.fbclid AS v_fbclid, a.gclid AS v_gclid
          FROM visits v
          LEFT JOIN LATERAL (
            SELECT * FROM lead_arrivals la
             WHERE v.kind = 'checkout'
               AND la.phone = v.phone AND la.arrived_at <= v.visit_at + interval '1 hour'
             ORDER BY la.arrived_at DESC LIMIT 1 ) a ON true ),
      per_phone AS (SELECT phone, COUNT(*) AS vc FROM visits GROUP BY phone),
      lead_rows AS (
        SELECT l.phone, l.name, l.watch_percent, l.form2_submitted, l.slot_date, l.slot_time,
               l.slot_status, l.needs_wa, l.payment_phone, l.wa_payment, l.wa_1h_sent, l.hc_status,
               l.hc_data, l.converted, l.batch_code, l.appt_at, l.appt_round, l.last_note_outcome,
               l.last_note_interested, l.assigned_user_id, l.hc_user_id, l.rzp_payment_id,
               l.source, l.source_detail,
               -- A Pennovate order is always Pennovate. A checkout with no captured
               -- arrival falls back to the lead's funnel — but a checkout is a ₹199/₹50
               -- page payment, so a lead the importer re-tagged 'pennovate' reads 'paid'.
               CASE WHEN vu.kind = 'pennovate' THEN 'pennovate'
                    ELSE COALESCE(vu.v_funnel, NULLIF(l.funnel, 'pennovate'),
                                  CASE WHEN v.phone IS NOT NULL THEN 'paid' ELSE l.funnel END)
               END                                            AS funnel,
               COALESCE(vu.v_landing,     l.landing_page_url) AS landing_page_url,
               COALESCE(vu.v_utm_source,  l.utm_source)       AS utm_source,
               COALESCE(vu.v_utm_medium,  l.utm_medium)       AS utm_medium,
               COALESCE(vu.v_utm_campaign,l.utm_campaign)     AS utm_campaign,
               COALESCE(vu.v_utm_content, l.utm_content)      AS utm_content,
               COALESCE(vu.v_utm_term,    l.utm_term)         AS utm_term,
               COALESCE(vu.v_fbclid,      l.fbclid)           AS fbclid,
               COALESCE(vu.v_gclid,       l.gclid)            AS gclid,
               COALESCE(v.visit_at, l.registered_at) AS registered_at,
               CASE WHEN v.phone IS NOT NULL THEN v.visit_paid    ELSE l.paid    END AS paid,
               CASE WHEN v.phone IS NOT NULL THEN v.visit_paid_at ELSE l.paid_at END AS paid_at,
               CASE WHEN v.phone IS NOT NULL THEN v.visit_order   ELSE l.rzp_order_id END AS rzp_order_id,
               CASE WHEN v.phone IS NOT NULL
                    THEN CASE WHEN v.visit_paid THEN 'success'
                              WHEN l.payment_status = 'failed' AND NOT l.paid THEN 'failed'
                              ELSE NULL END
                    ELSE l.payment_status END AS payment_status,
               COALESCE(v.visit_no, 0) AS visit_no,
               (COALESCE(v.visit_no, 0) > 1) AS is_duplicate,
               COALESCE(pp.vc, 0) AS visit_count
          FROM leads l
          LEFT JOIN visits v     ON v.phone = l.phone
          LEFT JOIN visit_utm vu ON vu.phone = l.phone AND vu.visit_no = v.visit_no
          LEFT JOIN per_phone pp ON pp.phone = l.phone )`
