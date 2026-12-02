-- 0005_validate_lead_foreign_keys.sql — DB phase B, step 2b (2026-11-26).
-- Checks every existing row against the keys 0004 added. VALIDATE takes only a light lock
-- (saves keep running). Separate file = separate transaction, so 0004's stronger lock is
-- already released. Plus the two indexes a cascade delete needs to stay fast.
SET LOCAL lock_timeout = '5s';

CREATE INDEX IF NOT EXISTS calls_lead_phone_idx ON public.calls (lead_phone);
CREATE INDEX IF NOT EXISTS hc_moves_lead_phone_idx ON public.hc_moves (lead_phone);


-- A table that has gained an orphan since the copy was checked keeps its key NOT VALID
-- (new rows are still checked) and says so, instead of failing the whole deploy.
DO $$
DECLARE r RECORD; orphans BIGINT;
BEGIN
    FOR r IN SELECT * FROM (VALUES
        ('call_notes', 'call_notes_lead_phone_fkey', 'lead_phone'),
        ('calls', 'calls_lead_phone_fkey', 'lead_phone'),
        ('lead_assignments', 'lead_assignments_lead_phone_fkey', 'lead_phone'),
        ('appt_change_requests', 'appt_change_requests_lead_phone_fkey', 'lead_phone'),
        ('hc_moves', 'hc_moves_lead_phone_fkey', 'lead_phone'),
        ('hc_sends', 'hc_sends_lead_phone_fkey', 'lead_phone'),
        ('lead_claim_requests', 'lead_claim_requests_lead_phone_fkey', 'lead_phone'),
        ('lead_repeats', 'lead_repeats_phone_fkey', 'phone'),
        ('meet_links', 'meet_links_lead_phone_fkey', 'lead_phone'),
        ('agent_hc_log', 'agent_hc_log_lead_phone_fkey', 'lead_phone'),
        ('agent_setter_log', 'agent_setter_log_lead_phone_fkey', 'lead_phone'),
        ('meet_recordings', 'meet_recordings_lead_phone_fkey', 'lead_phone')
    ) AS x(t, c, col) LOOP
        EXECUTE format('SELECT count(*) FROM public.%I x WHERE x.%I IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.leads l WHERE l.phone = x.%I)', r.t, r.col, r.col) INTO orphans;
        IF orphans = 0 THEN
            EXECUTE format('ALTER TABLE public.%I VALIDATE CONSTRAINT %I', r.t, r.c);
        ELSE
            RAISE NOTICE '% has % row(s) whose lead is gone — % left NOT VALID', r.t, orphans, r.c;
        END IF;
    END LOOP;
END $$;
