-- 0008_child_lead_id.sql — DB phase C, step 2 (2026-11-26).
-- Every table that names a lead by phone gets lead_id next to it, filled now and then kept
-- filled by a trigger (from the phone the code writes), so the code needs no change yet.
-- Later the code reads lead_id and the phone columns go (contract step).
--
-- History tables (their lead is required, 0004): lead_id → leads ON DELETE CASCADE, same
-- as their phone key. Loose tables (money, arrivals, seats, pay support — a row may come
-- before its lead exists): lead_id is NULL until the lead appears (a trigger on leads
-- fills it then), ON DELETE SET NULL — never blocks a payment.
SET LOCAL lock_timeout = '5s';

-- NEW.<phone column> → the lead's id (NULL if no such lead). TG_ARGV[0] = phone column.
CREATE FUNCTION public.fill_lead_id() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    NEW.lead_id := (SELECT l.lead_id FROM public.leads l WHERE l.phone = to_jsonb(NEW) ->> TG_ARGV[0]);
    RETURN NEW;
END $$;

-- ---- history tables ----

ALTER TABLE public.call_notes ADD COLUMN lead_id BIGINT;
UPDATE public.call_notes x SET lead_id = l.lead_id FROM public.leads l WHERE l.phone = x.lead_phone;
CREATE INDEX call_notes_lead_id_idx ON public.call_notes (lead_id);
ALTER TABLE public.call_notes ADD CONSTRAINT call_notes_lead_id_fkey FOREIGN KEY (lead_id) REFERENCES public.leads (lead_id) ON DELETE CASCADE NOT VALID;
CREATE TRIGGER call_notes_fill_lead_id BEFORE INSERT OR UPDATE OF lead_phone ON public.call_notes FOR EACH ROW EXECUTE FUNCTION public.fill_lead_id('lead_phone');

ALTER TABLE public.calls ADD COLUMN lead_id BIGINT;
UPDATE public.calls x SET lead_id = l.lead_id FROM public.leads l WHERE l.phone = x.lead_phone;
CREATE INDEX calls_lead_id_idx ON public.calls (lead_id);
ALTER TABLE public.calls ADD CONSTRAINT calls_lead_id_fkey FOREIGN KEY (lead_id) REFERENCES public.leads (lead_id) ON DELETE CASCADE NOT VALID;
CREATE TRIGGER calls_fill_lead_id BEFORE INSERT OR UPDATE OF lead_phone ON public.calls FOR EACH ROW EXECUTE FUNCTION public.fill_lead_id('lead_phone');

ALTER TABLE public.lead_assignments ADD COLUMN lead_id BIGINT;
UPDATE public.lead_assignments x SET lead_id = l.lead_id FROM public.leads l WHERE l.phone = x.lead_phone;
CREATE INDEX lead_assignments_lead_id_idx ON public.lead_assignments (lead_id);
ALTER TABLE public.lead_assignments ADD CONSTRAINT lead_assignments_lead_id_fkey FOREIGN KEY (lead_id) REFERENCES public.leads (lead_id) ON DELETE CASCADE NOT VALID;
CREATE TRIGGER lead_assignments_fill_lead_id BEFORE INSERT OR UPDATE OF lead_phone ON public.lead_assignments FOR EACH ROW EXECUTE FUNCTION public.fill_lead_id('lead_phone');

ALTER TABLE public.appt_change_requests ADD COLUMN lead_id BIGINT;
UPDATE public.appt_change_requests x SET lead_id = l.lead_id FROM public.leads l WHERE l.phone = x.lead_phone;
CREATE INDEX appt_change_requests_lead_id_idx ON public.appt_change_requests (lead_id);
ALTER TABLE public.appt_change_requests ADD CONSTRAINT appt_change_requests_lead_id_fkey FOREIGN KEY (lead_id) REFERENCES public.leads (lead_id) ON DELETE CASCADE NOT VALID;
CREATE TRIGGER appt_change_requests_fill_lead_id BEFORE INSERT OR UPDATE OF lead_phone ON public.appt_change_requests FOR EACH ROW EXECUTE FUNCTION public.fill_lead_id('lead_phone');

ALTER TABLE public.hc_moves ADD COLUMN lead_id BIGINT;
UPDATE public.hc_moves x SET lead_id = l.lead_id FROM public.leads l WHERE l.phone = x.lead_phone;
CREATE INDEX hc_moves_lead_id_idx ON public.hc_moves (lead_id);
ALTER TABLE public.hc_moves ADD CONSTRAINT hc_moves_lead_id_fkey FOREIGN KEY (lead_id) REFERENCES public.leads (lead_id) ON DELETE CASCADE NOT VALID;
CREATE TRIGGER hc_moves_fill_lead_id BEFORE INSERT OR UPDATE OF lead_phone ON public.hc_moves FOR EACH ROW EXECUTE FUNCTION public.fill_lead_id('lead_phone');

ALTER TABLE public.hc_sends ADD COLUMN lead_id BIGINT;
UPDATE public.hc_sends x SET lead_id = l.lead_id FROM public.leads l WHERE l.phone = x.lead_phone;
CREATE INDEX hc_sends_lead_id_idx ON public.hc_sends (lead_id);
ALTER TABLE public.hc_sends ADD CONSTRAINT hc_sends_lead_id_fkey FOREIGN KEY (lead_id) REFERENCES public.leads (lead_id) ON DELETE CASCADE NOT VALID;
CREATE TRIGGER hc_sends_fill_lead_id BEFORE INSERT OR UPDATE OF lead_phone ON public.hc_sends FOR EACH ROW EXECUTE FUNCTION public.fill_lead_id('lead_phone');

ALTER TABLE public.lead_claim_requests ADD COLUMN lead_id BIGINT;
UPDATE public.lead_claim_requests x SET lead_id = l.lead_id FROM public.leads l WHERE l.phone = x.lead_phone;
CREATE INDEX lead_claim_requests_lead_id_idx ON public.lead_claim_requests (lead_id);
ALTER TABLE public.lead_claim_requests ADD CONSTRAINT lead_claim_requests_lead_id_fkey FOREIGN KEY (lead_id) REFERENCES public.leads (lead_id) ON DELETE CASCADE NOT VALID;
CREATE TRIGGER lead_claim_requests_fill_lead_id BEFORE INSERT OR UPDATE OF lead_phone ON public.lead_claim_requests FOR EACH ROW EXECUTE FUNCTION public.fill_lead_id('lead_phone');

ALTER TABLE public.lead_repeats ADD COLUMN lead_id BIGINT;
UPDATE public.lead_repeats x SET lead_id = l.lead_id FROM public.leads l WHERE l.phone = x.phone;
CREATE INDEX lead_repeats_lead_id_idx ON public.lead_repeats (lead_id);
ALTER TABLE public.lead_repeats ADD CONSTRAINT lead_repeats_lead_id_fkey FOREIGN KEY (lead_id) REFERENCES public.leads (lead_id) ON DELETE CASCADE NOT VALID;
CREATE TRIGGER lead_repeats_fill_lead_id BEFORE INSERT OR UPDATE OF phone ON public.lead_repeats FOR EACH ROW EXECUTE FUNCTION public.fill_lead_id('phone');

ALTER TABLE public.meet_links ADD COLUMN lead_id BIGINT;
UPDATE public.meet_links x SET lead_id = l.lead_id FROM public.leads l WHERE l.phone = x.lead_phone;
CREATE INDEX meet_links_lead_id_idx ON public.meet_links (lead_id);
ALTER TABLE public.meet_links ADD CONSTRAINT meet_links_lead_id_fkey FOREIGN KEY (lead_id) REFERENCES public.leads (lead_id) ON DELETE CASCADE NOT VALID;
CREATE TRIGGER meet_links_fill_lead_id BEFORE INSERT OR UPDATE OF lead_phone ON public.meet_links FOR EACH ROW EXECUTE FUNCTION public.fill_lead_id('lead_phone');

ALTER TABLE public.agent_hc_log ADD COLUMN lead_id BIGINT;
UPDATE public.agent_hc_log x SET lead_id = l.lead_id FROM public.leads l WHERE l.phone = x.lead_phone;
CREATE INDEX agent_hc_log_lead_id_idx ON public.agent_hc_log (lead_id);
ALTER TABLE public.agent_hc_log ADD CONSTRAINT agent_hc_log_lead_id_fkey FOREIGN KEY (lead_id) REFERENCES public.leads (lead_id) ON DELETE CASCADE NOT VALID;
CREATE TRIGGER agent_hc_log_fill_lead_id BEFORE INSERT OR UPDATE OF lead_phone ON public.agent_hc_log FOR EACH ROW EXECUTE FUNCTION public.fill_lead_id('lead_phone');

ALTER TABLE public.agent_setter_log ADD COLUMN lead_id BIGINT;
UPDATE public.agent_setter_log x SET lead_id = l.lead_id FROM public.leads l WHERE l.phone = x.lead_phone;
CREATE INDEX agent_setter_log_lead_id_idx ON public.agent_setter_log (lead_id);
ALTER TABLE public.agent_setter_log ADD CONSTRAINT agent_setter_log_lead_id_fkey FOREIGN KEY (lead_id) REFERENCES public.leads (lead_id) ON DELETE CASCADE NOT VALID;
CREATE TRIGGER agent_setter_log_fill_lead_id BEFORE INSERT OR UPDATE OF lead_phone ON public.agent_setter_log FOR EACH ROW EXECUTE FUNCTION public.fill_lead_id('lead_phone');

ALTER TABLE public.meet_recordings ADD COLUMN lead_id BIGINT;
UPDATE public.meet_recordings x SET lead_id = l.lead_id FROM public.leads l WHERE l.phone = x.lead_phone;
CREATE INDEX meet_recordings_lead_id_idx ON public.meet_recordings (lead_id);
ALTER TABLE public.meet_recordings ADD CONSTRAINT meet_recordings_lead_id_fkey FOREIGN KEY (lead_id) REFERENCES public.leads (lead_id) ON DELETE CASCADE NOT VALID;
CREATE TRIGGER meet_recordings_fill_lead_id BEFORE INSERT OR UPDATE OF lead_phone ON public.meet_recordings FOR EACH ROW EXECUTE FUNCTION public.fill_lead_id('lead_phone');

-- ---- loose tables ----

ALTER TABLE public.payments ADD COLUMN lead_id BIGINT;
UPDATE public.payments x SET lead_id = l.lead_id FROM public.leads l WHERE l.phone = x.phone;
CREATE INDEX payments_lead_id_idx ON public.payments (lead_id);
ALTER TABLE public.payments ADD CONSTRAINT payments_lead_id_fkey FOREIGN KEY (lead_id) REFERENCES public.leads (lead_id) ON DELETE SET NULL NOT VALID;
CREATE TRIGGER payments_fill_lead_id BEFORE INSERT OR UPDATE OF phone ON public.payments FOR EACH ROW EXECUTE FUNCTION public.fill_lead_id('phone');

ALTER TABLE public.submissions ADD COLUMN lead_id BIGINT;
UPDATE public.submissions x SET lead_id = l.lead_id FROM public.leads l WHERE l.phone = x.phone;
CREATE INDEX submissions_lead_id_idx ON public.submissions (lead_id);
ALTER TABLE public.submissions ADD CONSTRAINT submissions_lead_id_fkey FOREIGN KEY (lead_id) REFERENCES public.leads (lead_id) ON DELETE SET NULL NOT VALID;
CREATE TRIGGER submissions_fill_lead_id BEFORE INSERT OR UPDATE OF phone ON public.submissions FOR EACH ROW EXECUTE FUNCTION public.fill_lead_id('phone');

ALTER TABLE public.pennovate_orders ADD COLUMN lead_id BIGINT;
UPDATE public.pennovate_orders x SET lead_id = l.lead_id FROM public.leads l WHERE l.phone = x.phone;
CREATE INDEX pennovate_orders_lead_id_idx ON public.pennovate_orders (lead_id);
ALTER TABLE public.pennovate_orders ADD CONSTRAINT pennovate_orders_lead_id_fkey FOREIGN KEY (lead_id) REFERENCES public.leads (lead_id) ON DELETE SET NULL NOT VALID;
CREATE TRIGGER pennovate_orders_fill_lead_id BEFORE INSERT OR UPDATE OF phone ON public.pennovate_orders FOR EACH ROW EXECUTE FUNCTION public.fill_lead_id('phone');

ALTER TABLE public.lead_arrivals ADD COLUMN lead_id BIGINT;
UPDATE public.lead_arrivals x SET lead_id = l.lead_id FROM public.leads l WHERE l.phone = x.phone;
CREATE INDEX lead_arrivals_lead_id_idx ON public.lead_arrivals (lead_id);
ALTER TABLE public.lead_arrivals ADD CONSTRAINT lead_arrivals_lead_id_fkey FOREIGN KEY (lead_id) REFERENCES public.leads (lead_id) ON DELETE SET NULL NOT VALID;
CREATE TRIGGER lead_arrivals_fill_lead_id BEFORE INSERT OR UPDATE OF phone ON public.lead_arrivals FOR EACH ROW EXECUTE FUNCTION public.fill_lead_id('phone');

ALTER TABLE public.slots ADD COLUMN lead_id BIGINT;
UPDATE public.slots x SET lead_id = l.lead_id FROM public.leads l WHERE l.phone = x.lead_phone;
CREATE INDEX slots_lead_id_idx ON public.slots (lead_id);
ALTER TABLE public.slots ADD CONSTRAINT slots_lead_id_fkey FOREIGN KEY (lead_id) REFERENCES public.leads (lead_id) ON DELETE SET NULL NOT VALID;
CREATE TRIGGER slots_fill_lead_id BEFORE INSERT OR UPDATE OF lead_phone ON public.slots FOR EACH ROW EXECUTE FUNCTION public.fill_lead_id('lead_phone');

ALTER TABLE public.pay_support_requests ADD COLUMN lead_id BIGINT;
UPDATE public.pay_support_requests x SET lead_id = l.lead_id FROM public.leads l WHERE l.phone = x.lead_phone;
CREATE INDEX pay_support_requests_lead_id_idx ON public.pay_support_requests (lead_id);
ALTER TABLE public.pay_support_requests ADD CONSTRAINT pay_support_requests_lead_id_fkey FOREIGN KEY (lead_id) REFERENCES public.leads (lead_id) ON DELETE SET NULL NOT VALID;
CREATE TRIGGER pay_support_requests_fill_lead_id BEFORE INSERT OR UPDATE OF lead_phone ON public.pay_support_requests FOR EACH ROW EXECUTE FUNCTION public.fill_lead_id('lead_phone');

-- Rows that came in before their lead (a payment, an arrival) get its id when the lead is made.
-- (payments / submissions use the phone indexes from 0012.)
CREATE INDEX slots_phone_no_lead_idx ON public.slots (lead_phone) WHERE lead_id IS NULL AND lead_phone IS NOT NULL;
CREATE INDEX pay_support_phone_no_lead_idx ON public.pay_support_requests (lead_phone) WHERE lead_id IS NULL;
CREATE FUNCTION public.leads_claim_loose_rows() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    UPDATE public.payments SET lead_id = NEW.lead_id WHERE phone = NEW.phone AND lead_id IS NULL;
    UPDATE public.submissions SET lead_id = NEW.lead_id WHERE phone = NEW.phone AND lead_id IS NULL;
    UPDATE public.pennovate_orders SET lead_id = NEW.lead_id WHERE phone = NEW.phone AND lead_id IS NULL;
    UPDATE public.lead_arrivals SET lead_id = NEW.lead_id WHERE phone = NEW.phone AND lead_id IS NULL;
    UPDATE public.slots SET lead_id = NEW.lead_id WHERE lead_phone = NEW.phone AND lead_id IS NULL;
    UPDATE public.pay_support_requests SET lead_id = NEW.lead_id WHERE lead_phone = NEW.phone AND lead_id IS NULL;
    RETURN NULL;
END $$;
CREATE TRIGGER leads_claim_loose_rows AFTER INSERT ON public.leads
    FOR EACH ROW EXECUTE FUNCTION public.leads_claim_loose_rows();
