-- 0018_validate_lead_ids_keys.sql — checks the existing rows against 0017's keys to lead_ids
-- (light lock, saves keep running). lead_ids was filled from leads in 0017 and every row's
-- lead_id was a leads.lead_id, so these hold by construction.
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.call_notes VALIDATE CONSTRAINT call_notes_lead_id_fkey;
ALTER TABLE public.calls VALIDATE CONSTRAINT calls_lead_id_fkey;
ALTER TABLE public.lead_assignments VALIDATE CONSTRAINT lead_assignments_lead_id_fkey;
ALTER TABLE public.appt_change_requests VALIDATE CONSTRAINT appt_change_requests_lead_id_fkey;
ALTER TABLE public.hc_moves VALIDATE CONSTRAINT hc_moves_lead_id_fkey;
ALTER TABLE public.hc_sends VALIDATE CONSTRAINT hc_sends_lead_id_fkey;
ALTER TABLE public.lead_claim_requests VALIDATE CONSTRAINT lead_claim_requests_lead_id_fkey;
ALTER TABLE public.lead_repeats VALIDATE CONSTRAINT lead_repeats_lead_id_fkey;
ALTER TABLE public.meet_links VALIDATE CONSTRAINT meet_links_lead_id_fkey;
ALTER TABLE public.agent_hc_log VALIDATE CONSTRAINT agent_hc_log_lead_id_fkey;
ALTER TABLE public.agent_setter_log VALIDATE CONSTRAINT agent_setter_log_lead_id_fkey;
ALTER TABLE public.meet_recordings VALIDATE CONSTRAINT meet_recordings_lead_id_fkey;
ALTER TABLE public.payments VALIDATE CONSTRAINT payments_lead_id_fkey;
ALTER TABLE public.submissions VALIDATE CONSTRAINT submissions_lead_id_fkey;
ALTER TABLE public.pennovate_orders VALIDATE CONSTRAINT pennovate_orders_lead_id_fkey;
ALTER TABLE public.lead_arrivals VALIDATE CONSTRAINT lead_arrivals_lead_id_fkey;
ALTER TABLE public.slots VALIDATE CONSTRAINT slots_lead_id_fkey;
ALTER TABLE public.pay_support_requests VALIDATE CONSTRAINT pay_support_requests_lead_id_fkey;
