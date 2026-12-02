-- 0004_lead_foreign_keys.sql — DB phase B, step 2 (2026-11-26).
-- Each lead's own history now points at its lead (leads.phone) with a real FOREIGN KEY.
-- The user's call (2026-11-26): deleting a lead deletes its history too (ON DELETE CASCADE);
-- a Meet recording only loses the link (SET NULL). slots.lead_phone is NOT tied: the
-- funnels' payment handlers confirm a seat for the paying phone, and a refused seat there
-- would fail a captured payment. If a phone is ever corrected,
-- the history follows it (ON UPDATE CASCADE). Money tables (payments, submissions,
-- pennovate_orders, pay_support_requests) and lead_arrivals are deliberately NOT tied.
--
-- Added NOT VALID here (a short lock, new rows checked at once); 0005 then checks the
-- existing rows (VALIDATE), which does not block saves. Production copy: 0 orphans.
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.call_notes ADD CONSTRAINT call_notes_lead_phone_fkey FOREIGN KEY (lead_phone) REFERENCES public.leads (phone) ON UPDATE CASCADE ON DELETE CASCADE NOT VALID;
ALTER TABLE public.calls ADD CONSTRAINT calls_lead_phone_fkey FOREIGN KEY (lead_phone) REFERENCES public.leads (phone) ON UPDATE CASCADE ON DELETE CASCADE NOT VALID;
ALTER TABLE public.lead_assignments ADD CONSTRAINT lead_assignments_lead_phone_fkey FOREIGN KEY (lead_phone) REFERENCES public.leads (phone) ON UPDATE CASCADE ON DELETE CASCADE NOT VALID;
ALTER TABLE public.appt_change_requests ADD CONSTRAINT appt_change_requests_lead_phone_fkey FOREIGN KEY (lead_phone) REFERENCES public.leads (phone) ON UPDATE CASCADE ON DELETE CASCADE NOT VALID;
ALTER TABLE public.hc_moves ADD CONSTRAINT hc_moves_lead_phone_fkey FOREIGN KEY (lead_phone) REFERENCES public.leads (phone) ON UPDATE CASCADE ON DELETE CASCADE NOT VALID;
ALTER TABLE public.hc_sends ADD CONSTRAINT hc_sends_lead_phone_fkey FOREIGN KEY (lead_phone) REFERENCES public.leads (phone) ON UPDATE CASCADE ON DELETE CASCADE NOT VALID;
ALTER TABLE public.lead_claim_requests ADD CONSTRAINT lead_claim_requests_lead_phone_fkey FOREIGN KEY (lead_phone) REFERENCES public.leads (phone) ON UPDATE CASCADE ON DELETE CASCADE NOT VALID;
ALTER TABLE public.lead_repeats ADD CONSTRAINT lead_repeats_phone_fkey FOREIGN KEY (phone) REFERENCES public.leads (phone) ON UPDATE CASCADE ON DELETE CASCADE NOT VALID;
ALTER TABLE public.meet_links ADD CONSTRAINT meet_links_lead_phone_fkey FOREIGN KEY (lead_phone) REFERENCES public.leads (phone) ON UPDATE CASCADE ON DELETE CASCADE NOT VALID;
ALTER TABLE public.agent_hc_log ADD CONSTRAINT agent_hc_log_lead_phone_fkey FOREIGN KEY (lead_phone) REFERENCES public.leads (phone) ON UPDATE CASCADE ON DELETE CASCADE NOT VALID;
ALTER TABLE public.agent_setter_log ADD CONSTRAINT agent_setter_log_lead_phone_fkey FOREIGN KEY (lead_phone) REFERENCES public.leads (phone) ON UPDATE CASCADE ON DELETE CASCADE NOT VALID;
ALTER TABLE public.meet_recordings ADD CONSTRAINT meet_recordings_lead_phone_fkey FOREIGN KEY (lead_phone) REFERENCES public.leads (phone) ON UPDATE CASCADE ON DELETE SET NULL NOT VALID;
