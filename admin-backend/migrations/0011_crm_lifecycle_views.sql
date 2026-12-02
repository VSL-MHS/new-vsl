-- 0011_crm_lifecycle_views.sql — DB phase E (2026-11-26).
--
-- leads holds a whole life story in one row (slot_*, appt_*, hc_*, hc_data JSON,
-- appt_history JSON, last_note_*). These views pull each stage out into its own typed
-- shape — appointments, consultations, conversions, and one lead_events timeline —
-- following the app's own rules (consult date = hc_data.consult_date else appt_at;
-- converted = converted flag or coach "paid" not waiting for approval; conversion date =
-- payment date). Views only: no data copied, no save path changed. When the code moves to
-- them, the busiest ones become real tables and leads sheds those columns (contract step).
-- Every cast is guarded, so one odd value in the JSON can never make a view fail.
SET LOCAL lock_timeout = '5s';

CREATE SCHEMA IF NOT EXISTS crm;

CREATE FUNCTION public.try_bool(v TEXT) RETURNS BOOLEAN LANGUAGE sql IMMUTABLE AS $$
    SELECT CASE lower(trim(v)) WHEN 'true' THEN true WHEN 'false' THEN false END
$$;
CREATE FUNCTION public.try_int(v TEXT) RETURNS INTEGER LANGUAGE sql IMMUTABLE AS $$
    SELECT CASE WHEN trim(v) ~ '^-?[0-9]{1,9}$' THEN trim(v)::int END
$$;
-- 'level 1' / 'level 2' / 'level 1 & 2' → L1 / L2 / L1&L2 (three separate levels).
CREATE FUNCTION public.consult_level(v TEXT) RETURNS TEXT LANGUAGE sql IMMUTABLE AS $$
    SELECT CASE lower(regexp_replace(COALESCE(v, ''), '\s+', ' ', 'g'))
        WHEN 'level 1' THEN 'L1' WHEN 'level 2' THEN 'L2' WHEN 'level 1 & 2' THEN 'L1&L2' END
$$;

-- One row per 1:1 booking round: closed rounds from appt_history, plus the current one.
CREATE VIEW crm.appointments AS
SELECT l.lead_id, l.phone, public.try_int(h.v ->> 'round') AS round,
       public.parse_ist(h.v ->> 'appt_at') AS appt_at,
       public.try_int(h.v ->> 'coach_id') AS coach_id, h.v ->> 'coach_name' AS coach_name,
       nullif(h.v ->> 'outcome', '') AS outcome, public.try_bool(h.v ->> 'showup') AS showup,
       COALESCE(public.try_bool(h.v ->> 'auto'), false) AS auto_closed,
       nullif(h.v ->> 'hc_remarks', '') AS remarks,
       public.parse_ist(h.v ->> 'saved_at') AS closed_at, false AS is_current
  FROM public.leads l
 CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(l.appt_history) = 'array' THEN l.appt_history ELSE '[]'::jsonb END) AS h(v)
UNION ALL
SELECT l.lead_id, l.phone, l.appt_round, l.appt_at, l.hc_user_id, u.name,
       CASE WHEN l.hc_status = 'done' THEN nullif(l.hc_data ->> 'status', '') ELSE 'open' END,
       CASE WHEN l.hc_status = 'done' THEN public.try_bool(l.hc_data ->> 'showup') END,
       false, nullif(l.hc_data ->> 'hc_remarks', ''),
       CASE WHEN l.hc_status = 'done' THEN public.parse_ist(l.hc_data ->> 'saved_at') END, true
  FROM public.leads l LEFT JOIN public.users u ON u.id = l.hc_user_id
 WHERE l.appt_at IS NOT NULL;

-- One row per lead a health coach holds or held.
CREATE VIEW crm.consultations AS
SELECT l.lead_id, l.phone, l.hc_user_id AS coach_id, u.name AS coach_name, l.hc_assigned_at AS assigned_at,
       COALESCE(public.parse_ist(l.hc_data ->> 'consult_date'), l.appt_at) AS consult_at,
       l.hc_status = 'done' AS done,
       public.try_bool(l.hc_data ->> 'showup') AS showup,
       nullif(l.hc_data ->> 'status', '') AS status,
       public.consult_level(l.hc_data ->> 'level') AS level,
       public.parse_ist(l.hc_data ->> 'followup_date') AS follow_up_at,
       nullif(l.hc_data ->> 'hc_remarks', '') AS remarks,
       public.parse_ist(l.hc_data ->> 'consult_started_at') AS started_at,
       public.parse_ist(l.hc_data ->> 'consult_ended_at') AS ended_at,
       public.try_int(l.hc_data ->> 'consult_duration_sec') AS duration_sec,
       public.parse_ist(l.hc_data ->> 'saved_at') AS saved_at
  FROM public.leads l LEFT JOIN public.users u ON u.id = l.hc_user_id
 WHERE l.hc_user_id IS NOT NULL OR l.hc_status IS NOT NULL;

-- One row per sale: approved conversions, and coach "paid" ones waiting for approval.
-- The coach record is the truth; sms_check says whether SMS confirms it.
CREATE VIEW crm.conversions AS
SELECT l.lead_id, l.phone, l.hc_user_id AS coach_id, u.name AS coach_name,
       CASE WHEN l.hc_data ->> 'conv_pending' = 'true' THEN 'pending_approval' ELSE 'approved' END AS state,
       public.consult_level(l.hc_data ->> 'level') AS level,
       public.parse_amount(l.hc_data ->> 'paid_amount')::numeric(12,2) AS amount,
       public.parse_amount(l.hc_data ->> 'course_amount')::numeric(12,2) AS course_amount,
       public.parse_ist(l.hc_data ->> 'payment_date') AS paid_at,
       (public.parse_ist(l.hc_data ->> 'payment_date') AT TIME ZONE 'Asia/Kolkata')::date AS converted_on,
       nullif(l.hc_data ->> 'payment_mode', '') AS payment_mode, nullif(l.hc_data ->> 'emi_mode', '') AS emi_mode,
       nullif(l.hc_data ->> 'pay_via', '') AS pay_via,
       nullif(l.hc_data ->> 'conv_approved_by', '') AS approved_by, public.parse_ist(l.hc_data ->> 'conv_approved_at') AS approved_at,
       l.refunded_at, COALESCE(l.batch_code, '') = 'TEST' AS is_test,
       v.state AS sms_check, v.sms_amount   -- the SMS verification of this sale (0010)
  FROM public.leads l LEFT JOIN public.users u ON u.id = l.hc_user_id
  LEFT JOIN sales.course_sms_verification v ON v.phone = l.phone
 WHERE l.converted IS TRUE
    OR (l.hc_status = 'done' AND l.hc_data ->> 'status' = 'paid');

-- One timeline per lead: everything that happened to it, newest last.
CREATE VIEW crm.lead_events AS
SELECT l.lead_id, l.registered_at AS at, 'registered'::text AS event, NULL::int AS actor_id,
       concat_ws(' · ', l.funnel, l.source) AS detail, 'leads'::text AS source_table, NULL::bigint AS source_id
  FROM public.leads l WHERE l.registered_at IS NOT NULL
UNION ALL
SELECT a.lead_id, a.arrived_at, 'arrived', NULL, concat_ws(' · ', a.funnel, a.utm_source, a.utm_campaign), 'lead_arrivals', a.id
  FROM public.lead_arrivals a WHERE a.lead_id IS NOT NULL
UNION ALL
SELECT s.lead_id, s.created_at, 'assigned', s.caller_id, s.kind, 'lead_assignments', s.id
  FROM public.lead_assignments s WHERE s.lead_id IS NOT NULL
UNION ALL
SELECT c.lead_id, c.created_at, 'call', c.caller_id, concat_ws(' · ', c.status, c.duration_secs || 's'), 'calls', c.id
  FROM public.calls c WHERE c.lead_id IS NOT NULL
UNION ALL
SELECT n.lead_id, n.created_at, 'note', n.caller_id, concat_ws(' · ', n.outcome, n.call_status, n.appt_status), 'call_notes', n.id
  FROM public.call_notes n WHERE n.lead_id IS NOT NULL
UNION ALL
SELECT m.lead_id, m.created_at, CASE WHEN m.undone_at IS NULL THEN 'coach_moved' ELSE 'coach_move_undone' END, m.moved_by_id,
       concat_ws(' → ', m.from_coach_id::text, m.to_coach_id::text), 'hc_moves', m.id
  FROM public.hc_moves m WHERE m.lead_id IS NOT NULL
UNION ALL
SELECT r.lead_id, r.created_at, 'lead_claim', r.setter_id, concat_ws(' · ', r.kind, r.status), 'lead_claim_requests', r.id
  FROM public.lead_claim_requests r WHERE r.lead_id IS NOT NULL
UNION ALL
SELECT r.lead_id, r.created_at, 'appt_change_request', r.setter_id, r.status, 'appt_change_requests', r.id
  FROM public.appt_change_requests r WHERE r.lead_id IS NOT NULL
UNION ALL
SELECT a.lead_id, COALESCE(a.closed_at, a.appt_at), 'appointment_closed', a.coach_id,
       concat_ws(' · ', 'round ' || a.round, a.outcome), 'leads.appt_history', NULL
  FROM crm.appointments a WHERE NOT a.is_current AND a.lead_id IS NOT NULL
UNION ALL
SELECT p.lead_id, p.paid_at, 'payment', NULL, concat_ws(' · ', p.source, p.kind, p.status, p.amount::text), 'sales.payment_ledger', NULL
  FROM sales.payment_ledger p WHERE p.lead_id IS NOT NULL;
