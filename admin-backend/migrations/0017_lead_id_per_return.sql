-- 0017_lead_id_per_return.sql — a NEW Lead ID every time a person comes back (2026-12-03).
--
-- The user's call ("if the person came back he needs to have new id"): every registration
-- is its own Lead ID. Until now a return (a form more than an hour after the last one, or an
-- upload answered "yes, re-register" — both write a lead_repeats row) stayed on the SAME
-- lead_id.
--
-- Additive, and no dashboard moves: they all count by phone, and leads stays ONE row per phone.
--   lead_ids       every Lead ID ever given — phone, person, opened / closed, and why.
--   leads.lead_id  the person's CURRENT (open) Lead ID. On a return it becomes the next number
--                  of the same sequence (numbers never clash); the old one is closed.
--   history rows   (calls, notes, payments, arrivals …) keep the Lead ID they were written
--                  under, so each entry keeps its own history. Their lead_id keys now point at
--                  lead_ids — the old key to leads would refuse a closed number.
--   on a return    what came in from the return form on (the form, the decision row, a ₹199
--                  payment in the minutes before the agent decides, a call) and a 1:1 still to
--                  come move to the new Lead ID.
-- The Repeat Lead Agent's code is unchanged: a trigger on lead_repeats opens the new ID inside
-- the agent's (or the upload's) own transaction, so a rolled-back decision opens nothing.
SET LOCAL lock_timeout = '5s';

-- ---- every Lead ID ever given -----------------------------------------------------------
CREATE TABLE public.lead_ids (
    lead_id      BIGINT PRIMARY KEY,
    phone        TEXT NOT NULL REFERENCES public.leads (phone) ON UPDATE CASCADE ON DELETE CASCADE,
    person_id    BIGINT,
    opened_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    closed_at    TIMESTAMPTZ,
    opened_by    TEXT NOT NULL DEFAULT 'registered',  -- 'registered' | 'returned'
    repeat_id    BIGINT,                              -- the lead_repeats row that opened it
    prev_lead_id BIGINT                               -- the Lead ID it replaced
);
CREATE INDEX lead_ids_phone_idx ON public.lead_ids (phone, opened_at DESC);
CREATE INDEX lead_ids_person_idx ON public.lead_ids (person_id);
CREATE UNIQUE INDEX lead_ids_one_open ON public.lead_ids (phone) WHERE closed_at IS NULL;
CREATE UNIQUE INDEX lead_ids_repeat_idx ON public.lead_ids (repeat_id) WHERE repeat_id IS NOT NULL;

INSERT INTO public.lead_ids (lead_id, phone, person_id, opened_at)
SELECT lead_id, phone, person_id, COALESCE(registered_at, now()) FROM public.leads;

-- A new lead registers its first Lead ID. "leads_a_…" so it fires before
-- leads_claim_loose_rows (same event, triggers fire by name), whose rows need the ID to exist.
CREATE FUNCTION public.leads_register_id() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    INSERT INTO public.lead_ids (lead_id, phone, person_id, opened_at)
    VALUES (NEW.lead_id, NEW.phone, NEW.person_id, COALESCE(NEW.registered_at, now()))
    ON CONFLICT (lead_id) DO NOTHING;
    RETURN NULL;
END $$;
CREATE TRIGGER leads_a_register_id AFTER INSERT ON public.leads
    FOR EACH ROW EXECUTE FUNCTION public.leads_register_id();

-- ---- the 18 lead_id keys now point at lead_ids (same ON DELETE as before) -------------
-- Deleting a lead still removes / clears its rows: leads → lead_ids (by phone) → rows.
DO $$
DECLARE t RECORD;
BEGIN
    FOR t IN SELECT * FROM (VALUES
        ('call_notes', 'CASCADE'), ('calls', 'CASCADE'), ('lead_assignments', 'CASCADE'),
        ('appt_change_requests', 'CASCADE'), ('hc_moves', 'CASCADE'), ('hc_sends', 'CASCADE'),
        ('lead_claim_requests', 'CASCADE'), ('lead_repeats', 'CASCADE'), ('meet_links', 'CASCADE'),
        ('agent_hc_log', 'CASCADE'), ('agent_setter_log', 'CASCADE'), ('meet_recordings', 'CASCADE'),
        ('payments', 'SET NULL'), ('submissions', 'SET NULL'), ('pennovate_orders', 'SET NULL'),
        ('lead_arrivals', 'SET NULL'), ('slots', 'SET NULL'), ('pay_support_requests', 'SET NULL')
    ) v (tbl, on_delete) LOOP
        EXECUTE format('ALTER TABLE public.%I DROP CONSTRAINT %I', t.tbl, t.tbl || '_lead_id_fkey');
        EXECUTE format('ALTER TABLE public.%I ADD CONSTRAINT %I FOREIGN KEY (lead_id) REFERENCES public.lead_ids (lead_id) ON DELETE %s NOT VALID',
                       t.tbl, t.tbl || '_lead_id_fkey', t.on_delete);
    END LOOP;
END $$;

-- ---- fill_lead_id: a row keeps its entry's Lead ID -----------------------------------
-- INSERT → the person's current Lead ID (as before).
-- UPDATE, phone not changed → the row keeps the Lead ID it has (it was the current one
--   when written; recomputing would move an old entry's row to the new entry).
-- UPDATE, phone changed → a corrected number of the SAME person (cascaded from leads) keeps
--   its Lead ID; a row moved to someone else gets that person's current one.
CREATE OR REPLACE FUNCTION public.fill_lead_id() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    ph TEXT := to_jsonb(NEW) ->> TG_ARGV[0];
BEGIN
    IF TG_OP = 'UPDATE' AND NEW.lead_id IS NOT NULL THEN
        IF ph IS NOT DISTINCT FROM (to_jsonb(OLD) ->> TG_ARGV[0]) THEN
            RETURN NEW;
        END IF;
        IF EXISTS (SELECT 1 FROM public.lead_ids i JOIN public.leads l ON l.person_id = i.person_id
                    WHERE i.lead_id = NEW.lead_id AND l.phone = ph) THEN
            RETURN NEW;
        END IF;
    END IF;
    NEW.lead_id := (SELECT l.lead_id FROM public.leads l WHERE l.phone = ph);
    RETURN NEW;
END $$;

-- ---- a return opens a new Lead ID -------------------------------------------------------
-- p_since = the return form's time: rows written from then on belong to the new entry.
-- Safe to call twice for one repeat (returns the open ID, does nothing).
CREATE FUNCTION public.lead_open_new_id(p_phone TEXT, p_since TIMESTAMPTZ DEFAULT NULL, p_repeat_id BIGINT DEFAULT NULL)
RETURNS BIGINT LANGUAGE plpgsql AS $$
DECLARE
    v_old    BIGINT;
    v_person BIGINT;
    v_new    BIGINT;
    v_since  TIMESTAMPTZ := COALESCE(p_since, now());
BEGIN
    SELECT lead_id, person_id INTO v_old, v_person FROM public.leads WHERE phone = p_phone FOR UPDATE;
    IF v_old IS NULL THEN RETURN NULL; END IF;
    IF p_repeat_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.lead_ids WHERE repeat_id = p_repeat_id) THEN
        RETURN v_old;
    END IF;

    v_new := nextval(pg_get_serial_sequence('public.leads', 'lead_id'));
    UPDATE public.lead_ids SET closed_at = now() WHERE phone = p_phone AND closed_at IS NULL;
    INSERT INTO public.lead_ids (lead_id, phone, person_id, opened_at, opened_by, repeat_id, prev_lead_id)
    VALUES (v_new, p_phone, v_person, v_since, 'returned', p_repeat_id, v_old);
    UPDATE public.leads SET lead_id = v_new WHERE phone = p_phone;

    -- From the return form on → the new entry.
    UPDATE public.lead_arrivals        SET lead_id = v_new WHERE lead_id = v_old AND arrived_at   >= v_since;
    UPDATE public.lead_repeats         SET lead_id = v_new WHERE lead_id = v_old AND (id = p_repeat_id OR created_at >= v_since);
    UPDATE public.payments             SET lead_id = v_new WHERE lead_id = v_old AND created_at   >= v_since;
    UPDATE public.submissions          SET lead_id = v_new WHERE lead_id = v_old AND created_at   >= v_since;
    UPDATE public.pennovate_orders     SET lead_id = v_new WHERE lead_id = v_old AND purchased_at >= v_since;
    UPDATE public.pay_support_requests SET lead_id = v_new WHERE lead_id = v_old AND created_at   >= v_since;
    UPDATE public.call_notes           SET lead_id = v_new WHERE lead_id = v_old AND created_at   >= v_since;
    UPDATE public.calls                SET lead_id = v_new WHERE lead_id = v_old AND created_at   >= v_since;
    UPDATE public.lead_assignments     SET lead_id = v_new WHERE lead_id = v_old AND created_at   >= v_since;
    UPDATE public.appt_change_requests SET lead_id = v_new WHERE lead_id = v_old AND created_at   >= v_since;
    UPDATE public.hc_moves             SET lead_id = v_new WHERE lead_id = v_old AND created_at   >= v_since;
    UPDATE public.hc_sends             SET lead_id = v_new WHERE lead_id = v_old AND sent_at      >= v_since;
    UPDATE public.lead_claim_requests  SET lead_id = v_new WHERE lead_id = v_old AND created_at   >= v_since;
    UPDATE public.meet_links           SET lead_id = v_new WHERE lead_id = v_old AND created_at   >= v_since;
    UPDATE public.meet_recordings      SET lead_id = v_new WHERE lead_id = v_old AND created_at   >= v_since;
    UPDATE public.agent_hc_log         SET lead_id = v_new WHERE lead_id = v_old AND created_at   >= v_since;
    UPDATE public.agent_setter_log     SET lead_id = v_new WHERE lead_id = v_old AND created_at   >= v_since;
    -- A 1:1 still to come (kept with the setter: active 1:1 / rescheduled) moves with them.
    UPDATE public.slots                SET lead_id = v_new
     WHERE lead_id = v_old AND slot_date >= (now() AT TIME ZONE 'Asia/Kolkata')::date;
    RETURN v_new;
END $$;

-- Every real (not dry-run) return decision opens one. A 'waiting' row re-decided later is
-- an UPDATE of the same row — no second ID. A dry-run row turned real does open one.
CREATE FUNCTION public.lead_repeats_open_id() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    PERFORM public.lead_open_new_id(NEW.phone, NEW.arrived_at, NEW.id);
    RETURN NULL;
END $$;
CREATE TRIGGER lead_repeats_open_id AFTER INSERT ON public.lead_repeats
    FOR EACH ROW WHEN (NOT NEW.dry_run) EXECUTE FUNCTION public.lead_repeats_open_id();
CREATE TRIGGER lead_repeats_open_id_live AFTER UPDATE OF dry_run ON public.lead_repeats
    FOR EACH ROW WHEN (OLD.dry_run AND NOT NEW.dry_run) EXECUTE FUNCTION public.lead_repeats_open_id();

-- ---- sales.payment_ledger: the TEST check finds the lead by ANY of its Lead IDs ---------
-- (it joined leads on lead_id, which misses a payment under a closed Lead ID). Same columns.
CREATE OR REPLACE VIEW sales.payment_ledger AS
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
  FROM raw r LEFT JOIN public.lead_ids i ON i.lead_id = r.lead_id
             LEFT JOIN public.leads l ON l.phone = i.phone;
