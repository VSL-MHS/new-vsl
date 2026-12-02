-- 0014_paid_leads_levels.sql — Sales → Paid Leads (the user's call, 2026-11-30).
-- 0013's l1_paid becomes paid_leads: the people who already paid, from
--   · the online team's L1 CSV loaded on 2026-11-30   (level L1, source 'csv')
--   · the "L1 PAID VSL" Google Sheet                  (level L1, source 'sheet:<id>')
--   · the "L2 Paid Vsl" Google Sheet                  (level L2, source 'sheet:<id>')
-- The sheets are re-read by lib/paid-sheets.js; each sync replaces only its own source's rows.
-- Nothing outside this table is touched. Not exposed by /api/v1 or MCP.
SET LOCAL lock_timeout = '5s';

ALTER TABLE IF EXISTS public.l1_paid RENAME TO paid_leads;
ALTER INDEX IF EXISTS public.l1_paid_phone_idx RENAME TO paid_leads_phone_idx;
ALTER INDEX IF EXISTS public.l1_paid_alt_phone_idx RENAME TO paid_leads_alt_phone_idx;
ALTER INDEX IF EXISTS public.l1_paid_paid_on_idx RENAME TO paid_leads_paid_on_idx;
ALTER SEQUENCE IF EXISTS public.l1_paid_id_seq RENAME TO paid_leads_id_seq;

ALTER TABLE public.paid_leads ADD COLUMN IF NOT EXISTS level TEXT NOT NULL DEFAULT 'L1';
ALTER TABLE public.paid_leads ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'csv';
CREATE INDEX IF NOT EXISTS paid_leads_source_idx ON public.paid_leads (source);
