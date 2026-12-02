-- 0003_funnels_and_soft_rules.sql — DB phase B, step 1 (2026-11-26).
--
-- 1. public.funnels: the funnel buckets a lead can be in (leads.funnel and the per-funnel
--    settings / slots / testimonials). Until now they were free text; the keys match
--    UPLOAD_FUNNELS[*].funnel in admin-backend/src/lib/lead-sheet-import.js.
-- 2. "Soft rules" on the status columns: a value outside the known list is still SAVED
--    (nothing can break), but it is logged in public.data_rule_breaks. After ~2 weeks with
--    an empty log for a column, a later migration turns that rule into a real CHECK / FK.
--    The test lives in each trigger's WHEN clause, so a normal save runs no function at all.
SET LOCAL lock_timeout = '5s';

CREATE TABLE public.funnels (
    key        TEXT PRIMARY KEY,
    label      TEXT NOT NULL,
    active     BOOLEAN NOT NULL DEFAULT true,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
INSERT INTO public.funnels (key, label) VALUES
    ('paid',      'Paid funnels (199 / 50 / SPL Webinar)'),
    ('pennovate', 'Pennovate'),
    ('incoming',  'Incoming'),
    ('mdc-camp',  'MDC Camp');

CREATE FUNCTION public.is_funnel(k TEXT) RETURNS BOOLEAN
    LANGUAGE sql STABLE AS $$ SELECT EXISTS (SELECT 1 FROM public.funnels WHERE key = k) $$;

-- One row per (table, column, value) that broke a rule, with how often and one example row.
CREATE TABLE public.data_rule_breaks (
    table_name  TEXT NOT NULL,
    column_name TEXT NOT NULL,
    value       TEXT NOT NULL,
    hits        BIGINT NOT NULL DEFAULT 1,
    example_key TEXT,
    first_seen  TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_seen   TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (table_name, column_name, value)
);

-- Called only when a trigger's WHEN found a value outside the list.
-- TG_ARGV[0] = the column, TG_ARGV[1] = the column that identifies the row (phone / id).
CREATE FUNCTION public.log_rule_break() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    r JSONB := to_jsonb(NEW);
BEGIN
    INSERT INTO public.data_rule_breaks AS b (table_name, column_name, value, example_key)
    VALUES (TG_TABLE_NAME, TG_ARGV[0], left(r ->> TG_ARGV[0], 200), r ->> TG_ARGV[1])
    ON CONFLICT (table_name, column_name, value)
    DO UPDATE SET hits = b.hits + 1, last_seen = now(), example_key = EXCLUDED.example_key;
    RETURN NULL;  -- AFTER trigger: the row itself is already saved, untouched
END $$;

-- ---- funnel columns -----------------------------------------------------------------
CREATE TRIGGER leads_funnel_rule AFTER INSERT OR UPDATE OF funnel ON public.leads FOR EACH ROW
    WHEN (NEW.funnel IS NOT NULL AND NOT public.is_funnel(NEW.funnel)) EXECUTE FUNCTION public.log_rule_break('funnel', 'phone');
CREATE TRIGGER leads_orig_funnel_rule AFTER INSERT OR UPDATE OF orig_funnel ON public.leads FOR EACH ROW
    WHEN (NEW.orig_funnel IS NOT NULL AND NOT public.is_funnel(NEW.orig_funnel)) EXECUTE FUNCTION public.log_rule_break('orig_funnel', 'phone');
CREATE TRIGGER lead_arrivals_funnel_rule AFTER INSERT OR UPDATE OF funnel ON public.lead_arrivals FOR EACH ROW
    WHEN (NEW.funnel IS NOT NULL AND NOT public.is_funnel(NEW.funnel)) EXECUTE FUNCTION public.log_rule_break('funnel', 'phone');
CREATE TRIGGER slots_funnel_rule AFTER INSERT OR UPDATE OF funnel ON public.slots FOR EACH ROW
    WHEN (NEW.funnel IS NOT NULL AND NOT public.is_funnel(NEW.funnel)) EXECUTE FUNCTION public.log_rule_break('funnel', 'id');
CREATE TRIGGER slot_days_funnel_rule AFTER INSERT OR UPDATE OF funnel ON public.slot_days FOR EACH ROW
    WHEN (NEW.funnel IS NOT NULL AND NOT public.is_funnel(NEW.funnel)) EXECUTE FUNCTION public.log_rule_break('funnel', 'funnel');
CREATE TRIGGER settings_funnel_rule AFTER INSERT OR UPDATE OF funnel ON public.settings FOR EACH ROW
    WHEN (NEW.funnel IS NOT NULL AND NOT public.is_funnel(NEW.funnel)) EXECUTE FUNCTION public.log_rule_break('funnel', 'key');
CREATE TRIGGER testimonials_funnel_rule AFTER INSERT OR UPDATE OF funnel ON public.testimonials FOR EACH ROW
    WHEN (NEW.funnel IS NOT NULL AND NOT public.is_funnel(NEW.funnel)) EXECUTE FUNCTION public.log_rule_break('funnel', 'id');

-- ---- leads status columns ('' is allowed for now: the code writes it as "empty") ------
CREATE TRIGGER leads_payment_status_rule AFTER INSERT OR UPDATE OF payment_status ON public.leads FOR EACH ROW
    WHEN (NEW.payment_status NOT IN ('', 'success', 'failed', 'manual', 'free')) EXECUTE FUNCTION public.log_rule_break('payment_status', 'phone');
CREATE TRIGGER leads_hc_status_rule AFTER INSERT OR UPDATE OF hc_status ON public.leads FOR EACH ROW
    WHEN (NEW.hc_status NOT IN ('', 'done')) EXECUTE FUNCTION public.log_rule_break('hc_status', 'phone');
CREATE TRIGGER leads_slot_status_rule AFTER INSERT OR UPDATE OF slot_status ON public.leads FOR EACH ROW
    WHEN (NEW.slot_status NOT IN ('', 'confirmed', 'pending')) EXECUTE FUNCTION public.log_rule_break('slot_status', 'phone');
CREATE TRIGGER leads_last_note_outcome_rule AFTER INSERT OR UPDATE OF last_note_outcome ON public.leads FOR EACH ROW
    WHEN (NEW.last_note_outcome NOT IN ('completed', 'follow_up', 'not_interested', 'not_picked', 'incomplete', 'auto_paused'))
    EXECUTE FUNCTION public.log_rule_break('last_note_outcome', 'phone');

-- ---- other tables -----------------------------------------------------------------
CREATE TRIGGER slots_status_rule AFTER INSERT OR UPDATE OF status ON public.slots FOR EACH ROW
    WHEN (NEW.status NOT IN ('available', 'confirmed', 'permanent', 'blocked', 'pending')) EXECUTE FUNCTION public.log_rule_break('status', 'id');
CREATE TRIGGER call_notes_appt_status_rule AFTER INSERT OR UPDATE OF appt_status ON public.call_notes FOR EACH ROW
    WHEN (NEW.appt_status NOT IN ('', 'cancelled', 'rescheduled')) EXECUTE FUNCTION public.log_rule_break('appt_status', 'id');
CREATE TRIGGER users_role_rule AFTER INSERT OR UPDATE OF role ON public.users FOR EACH ROW
    WHEN (NEW.role NOT IN ('admin', 'manager', 'assistant_manager', 'team_leader', 'telecaller', 'health_coach', 'rb_viewer'))
    EXECUTE FUNCTION public.log_rule_break('role', 'id');
CREATE TRIGGER lead_assignments_kind_rule AFTER INSERT OR UPDATE OF kind ON public.lead_assignments FOR EACH ROW
    WHEN (NEW.kind NOT IN ('manual', 'fresh', 'moved', 'repeat_assign', 'repeat_cleared', 'repeat_reclaim'))
    EXECUTE FUNCTION public.log_rule_break('kind', 'lead_phone');
CREATE TRIGGER staff_checkins_kind_rule AFTER INSERT OR UPDATE OF kind ON public.staff_checkins FOR EACH ROW
    WHEN (NEW.kind NOT IN ('in', 'out', 'break_start', 'break_end')) EXECUTE FUNCTION public.log_rule_break('kind', 'id');
CREATE TRIGGER queries_status_rule AFTER INSERT OR UPDATE OF status ON public.queries FOR EACH ROW
    WHEN (NEW.status NOT IN ('open', 'resolved', 'closed')) EXECUTE FUNCTION public.log_rule_break('status', 'id');
CREATE TRIGGER pay_support_requests_status_rule AFTER INSERT OR UPDATE OF status ON public.pay_support_requests FOR EACH ROW
    WHEN (NEW.status NOT IN ('pending', 'approved', 'denied')) EXECUTE FUNCTION public.log_rule_break('status', 'id');
CREATE TRIGGER pay_support_messages_kind_rule AFTER INSERT OR UPDATE OF kind ON public.pay_support_messages FOR EACH ROW
    WHEN (NEW.kind NOT IN ('msg', 'verify')) EXECUTE FUNCTION public.log_rule_break('kind', 'id');
CREATE TRIGGER pay_support_messages_v_status_rule AFTER INSERT OR UPDATE OF v_status ON public.pay_support_messages FOR EACH ROW
    WHEN (NEW.v_status NOT IN ('pending', 'approved', 'denied')) EXECUTE FUNCTION public.log_rule_break('v_status', 'id');
CREATE TRIGGER lead_claim_requests_status_rule AFTER INSERT OR UPDATE OF status ON public.lead_claim_requests FOR EACH ROW
    WHEN (NEW.status NOT IN ('pending', 'approved', 'rejected', 'denied')) EXECUTE FUNCTION public.log_rule_break('status', 'id');
CREATE TRIGGER lead_claim_requests_kind_rule AFTER INSERT OR UPDATE OF kind ON public.lead_claim_requests FOR EACH ROW
    WHEN (NEW.kind NOT IN ('form', 'mine')) EXECUTE FUNCTION public.log_rule_break('kind', 'id');
CREATE TRIGGER appt_change_requests_status_rule AFTER INSERT OR UPDATE OF status ON public.appt_change_requests FOR EACH ROW
    WHEN (NEW.status NOT IN ('pending', 'approved', 'rejected', 'used')) EXECUTE FUNCTION public.log_rule_break('status', 'id');
CREATE TRIGGER meet_recordings_status_rule AFTER INSERT OR UPDATE OF status ON public.meet_recordings FOR EACH ROW
    WHEN (NEW.status NOT IN ('unmatched', 'copied', 'ignored')) EXECUTE FUNCTION public.log_rule_break('status', 'id');
CREATE TRIGGER meet_recordings_match_kind_rule AFTER INSERT OR UPDATE OF match_kind ON public.meet_recordings FOR EACH ROW
    WHEN (NEW.match_kind NOT IN ('auto', 'link', 'manual')) EXECUTE FUNCTION public.log_rule_break('match_kind', 'id');

-- users.pages holds JSON as text; a broken value is logged too (the type change to jsonb
-- needs code changes and comes later).
CREATE TRIGGER users_pages_json_rule AFTER INSERT OR UPDATE OF pages ON public.users FOR EACH ROW
    WHEN (NEW.pages IS NOT NULL AND NEW.pages <> '' AND NOT (NEW.pages IS JSON)) EXECUTE FUNCTION public.log_rule_break('pages', 'id');
