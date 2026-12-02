-- 0010_sales_payment_ledger.sql — DB phase D (2026-11-26).
--
-- ONE answer to "how much money came in": sales.payment_ledger, one row per payment from
-- every place money is recorded today, in one shape (amount numeric, real timestamps, a
-- lead_id). It is a VIEW over the existing tables — nothing is copied and no save path
-- changes, so it is always current and cannot break a payment. When the code later writes
-- payments in one place, this view becomes that table (contract step).
--
-- Sources (measured on the 2026-11-26 production copy):
--   razorpay            payments (registration fees; submissions + leads.rzp_* are copies of it)
--   razorpay_unmatched  unmatched_payments not in payments (captured, no lead found)
--   course              leads.hc_data paid_amount / payments[] (coach-recorded sale; the app's
--                       Conversions figures use this)
--   sms                 sms_payments (the same course sales as verified instalments — shown
--                       as a check, counted = false so money isn't doubled)
-- The user's call (2026-11-26): for course money the COACH record is the truth. Where SMS
-- disagrees, SMS is what gets checked — sales.course_sms_verification (state + action).
--   tagmango            tm_transactions (workshops / memberships — different products)
--   pennovate           pennovate_orders
-- counted = what a revenue total should add up. Test leads (batch_code TEST) and ₹1 test
-- payments are never counted.
SET LOCAL lock_timeout = '5s';

CREATE SCHEMA IF NOT EXISTS sales;

-- Text → amount: '15,000', ' 29000 ', '₹10000' → numeric; anything else → NULL.
CREATE FUNCTION public.parse_amount(v TEXT) RETURNS NUMERIC LANGUAGE sql IMMUTABLE AS $$
    SELECT CASE WHEN regexp_replace(v, '[,\s₹]', '', 'g') ~ '^[0-9]+(\.[0-9]+)?$'
                THEN regexp_replace(v, '[,\s₹]', '', 'g')::numeric END
$$;

-- Text → timestamptz for the app's date formats ('1 Oct 2026, 09:15 PM' is IST wall time,
-- ISO strings carry their own offset). Unknown formats → NULL, never an error.
CREATE FUNCTION public.parse_ist(v TEXT) RETURNS TIMESTAMPTZ LANGUAGE sql STABLE AS $$
    SELECT CASE
        WHEN v ~ '^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?([+-]\d{2}(:?\d{2})?|Z)$' THEN v::timestamptz
        WHEN v ~ '^\d{4}-\d{2}-\d{2}$' THEN v::date::timestamp AT TIME ZONE 'Asia/Kolkata'
        WHEN v ~ '^\d{1,2} [A-Z][a-z]{2} \d{4}, \d{1,2}:\d{2} [AP]M$'
            THEN to_timestamp(v, 'FMDD Mon YYYY, FMHH12:MI AM')::timestamp AT TIME ZONE 'Asia/Kolkata'
        WHEN v ~ '^\d{1,2} [A-Z][a-z]{2} \d{4}$' THEN to_date(v, 'FMDD Mon YYYY')::timestamp AT TIME ZONE 'Asia/Kolkata'
    END
$$;

CREATE VIEW sales.payment_ledger AS
WITH raw AS (
    -- Razorpay: registration fees
    SELECT 'razorpay'::text AS source, p.payment_id AS source_ref, p.lead_id, p.phone,
           p.amount::numeric(12,2) AS amount, COALESCE(p.currency, 'INR') AS currency,
           'registration'::text AS kind,
           CASE WHEN p.amount <= 1 THEN 'test' ELSE 'captured' END AS status,
           p.created_at AS paid_at, p.amount > 1 AS counts
      FROM public.payments p
    UNION ALL
    -- Razorpay: captured, never matched to a lead by the webhook
    SELECT 'razorpay_unmatched', u.payment_id, l.lead_id,
           right(regexp_replace(COALESCE(u.payer_phone, ''), '\D', '', 'g'), 10),
           u.amount::numeric(12,2), COALESCE(u.currency, 'INR'), 'registration',
           CASE WHEN u.amount <= 1 THEN 'test' WHEN u.resolved THEN 'resolved' ELSE 'unmatched' END,
           u.received_at, u.amount > 1
      FROM public.unmatched_payments u
      LEFT JOIN public.leads l ON l.phone = right(regexp_replace(COALESCE(u.payer_phone, ''), '\D', '', 'g'), 10)
     WHERE NOT EXISTS (SELECT 1 FROM public.payments p WHERE p.payment_id = u.payment_id)
    UNION ALL
    -- Course sale, paid in parts ("+ Add payment" entries; their sum = paid_amount)
    SELECT 'course', l.phone || '#' || e.ord, l.lead_id, l.phone,
           public.parse_amount(e.v ->> 'amount')::numeric(12,2), 'INR', 'course_part', c.status,
           public.parse_ist(e.v ->> 'date'), c.status = 'captured'
      FROM public.leads l
      CROSS JOIN LATERAL (SELECT CASE
            WHEN l.hc_status = 'done' AND l.hc_data ->> 'status' = 'paid' AND COALESCE(l.hc_data ->> 'conv_pending', '') <> 'true' THEN 'captured'
            WHEN l.hc_data ->> 'conv_pending' = 'true' THEN 'pending_approval'
            ELSE 'not_converted' END AS status) c
      CROSS JOIN LATERAL jsonb_array_elements(l.hc_data -> 'payments') WITH ORDINALITY AS e(v, ord)
     WHERE jsonb_typeof(l.hc_data -> 'payments') = 'array'
    UNION ALL
    -- Course sale, one amount
    SELECT 'course', l.phone, l.lead_id, l.phone,
           public.parse_amount(l.hc_data ->> 'paid_amount')::numeric(12,2), 'INR', 'course', c.status,
           public.parse_ist(l.hc_data ->> 'payment_date'), c.status = 'captured'
      FROM public.leads l
      CROSS JOIN LATERAL (SELECT CASE
            WHEN l.hc_status = 'done' AND l.hc_data ->> 'status' = 'paid' AND COALESCE(l.hc_data ->> 'conv_pending', '') <> 'true' THEN 'captured'
            WHEN l.hc_data ->> 'conv_pending' = 'true' THEN 'pending_approval'
            ELSE 'not_converted' END AS status) c
     WHERE COALESCE(l.hc_data ->> 'paid_amount', '') <> ''
       -- CASE, not AND: with no payments[] the test must be false (not NULL, which would
       -- drop the row), and jsonb_array_length must never see a non-array.
       AND NOT CASE WHEN jsonb_typeof(l.hc_data -> 'payments') = 'array'
                    THEN jsonb_array_length(l.hc_data -> 'payments') > 0 ELSE false END
    UNION ALL
    -- SMS: verified course instalments (a check on the coach records, not added again)
    SELECT 'sms', s.id, l.lead_id, s.phone_tail, s.amount::numeric(12,2), 'INR', 'instalment_' || lower(s.kind),
           lower(s.status) || CASE WHEN s.refund_status IS NOT NULL THEN '/refund_' || lower(s.refund_status) ELSE '' END,
           s.payment_date::timestamp AT TIME ZONE 'Asia/Kolkata', false
      FROM public.sms_payments s LEFT JOIN public.leads l ON l.phone = s.phone_tail
    UNION ALL
    -- TagMango: workshops / memberships
    SELECT 'tagmango', t.txn_id, l.lead_id, t.phone_tail, t.amount::numeric(12,2), COALESCE(t.currency, 'INR'), 'tagmango',
           CASE WHEN t.refunded THEN 'refunded' WHEN t.status = 'completed' THEN 'captured' ELSE lower(t.status) END,
           t.occurred_at, t.status = 'completed' AND NOT t.refunded
      FROM public.tm_transactions t LEFT JOIN public.leads l ON l.phone = t.phone_tail
    UNION ALL
    -- Pennovate orders (amount is text there)
    SELECT 'pennovate', o.sheet_row::text, o.lead_id, o.phone, public.parse_amount(o.amount)::numeric(12,2), 'INR', 'pennovate_order',
           'captured', o.purchased_at, public.parse_amount(o.amount) IS NOT NULL
      FROM public.pennovate_orders o
)
SELECT r.source, r.source_ref, r.lead_id, r.phone, r.amount, r.currency, r.kind,
       CASE WHEN l.batch_code = 'TEST' THEN 'test' ELSE r.status END AS status,
       r.paid_at, (r.paid_at AT TIME ZONE 'Asia/Kolkata')::date AS paid_on,
       r.counts AND COALESCE(l.batch_code, '') <> 'TEST' AND r.amount IS NOT NULL AS counted
  FROM raw r LEFT JOIN public.leads l ON l.lead_id = r.lead_id;

-- Month × source totals (IST months) — the reconcile sheet.
CREATE VIEW sales.payment_ledger_monthly AS
SELECT date_trunc('month', paid_on)::date AS month, source, kind, counted,
       count(*) AS payments, sum(amount) AS total
  FROM sales.payment_ledger GROUP BY 1, 2, 3, 4;

-- SMS verification of the coach record (the user's call, 2026-11-26: "coach record is true
-- and we need to verify it with SMS"). One row per person with a coach sale or an SMS row.
-- How SMS records a sale (measured on the production copy):
--   * an L1&L2 sale is written TWICE in SMS, once per level, each row with the SAME payment
--     (L1 28318 + L2 28318 for one ₹29,000 sale) — so SMS rows are never added up;
--     sms_amount = the largest single Verified row.
--   * the SMS amount is often a little under the coach's (29000 → 28318 = 2.35%, 28849,
--     29120) — gateway / EMI charges — so "verified" allows SMS_TOLERANCE (3%) either way.
-- state:  verified        SMS has a Verified payment within 3% of the coach amount
--         sms_lower       SMS verified less (an instalment still to come, or a wrong amount)
--         sms_higher      SMS verified more than the coach recorded
--         pending_in_sms  SMS has the sale but nothing Verified yet
--         not_in_sms      coach sale with no SMS row at all
--         sms_only        SMS payment for someone with no coach sale
CREATE FUNCTION sales.sms_tolerance() RETURNS NUMERIC LANGUAGE sql IMMUTABLE AS $$ SELECT 0.03 $$;

CREATE VIEW sales.course_sms_verification AS
WITH coach AS (SELECT phone, max(lead_id) AS lead_id, sum(amount) AS coach_amount, max(paid_at) AS coach_paid_at
                 FROM sales.payment_ledger WHERE source = 'course' AND status = 'captured' GROUP BY phone),
     sms AS (SELECT phone,
                    max(amount) FILTER (WHERE status LIKE 'verified%') AS sms_amount,
                    count(*) FILTER (WHERE status LIKE 'verified%') AS verified_rows,
                    count(*) FILTER (WHERE status LIKE 'pending%') AS pending_rows,
                    string_agg(replace(kind, 'instalment_', '') || ' ' || COALESCE(amount::text, '?') || ' ' || status, ', ' ORDER BY kind, paid_at) AS sms_rows
               FROM sales.payment_ledger WHERE source = 'sms' GROUP BY phone)
SELECT COALESCE(c.phone, s.phone) AS phone, c.lead_id, c.coach_amount, c.coach_paid_at,
       s.sms_amount, s.sms_rows, v.state,
       CASE v.state
            WHEN 'verified'       THEN 'none'
            WHEN 'sms_lower'      THEN 'check SMS: verified ' || s.sms_amount || ' of ' || c.coach_amount
            WHEN 'sms_higher'     THEN 'check: SMS verified ' || s.sms_amount || ', coach recorded ' || c.coach_amount
            WHEN 'pending_in_sms' THEN 'verify the payment in SMS'
            WHEN 'not_in_sms'     THEN 'add this sale to SMS (' || c.coach_amount || ')'
            WHEN 'sms_only'       THEN 'check in CRM: SMS has a payment the coach never recorded'
       END AS action
  FROM coach c FULL JOIN sms s ON s.phone = c.phone
 CROSS JOIN LATERAL (SELECT CASE
        WHEN c.phone IS NULL THEN 'sms_only'
        WHEN s.phone IS NULL THEN 'not_in_sms'
        WHEN s.sms_amount IS NULL THEN 'pending_in_sms'
        WHEN abs(s.sms_amount - c.coach_amount) <= c.coach_amount * sales.sms_tolerance() THEN 'verified'
        WHEN s.sms_amount < c.coach_amount THEN 'sms_lower'
        ELSE 'sms_higher' END AS state) v;
