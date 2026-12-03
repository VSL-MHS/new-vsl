-- 0015_missing_indexes.sql — index audit follow-up (2026-12-03, the user: "Yes, add them").
-- Read-only audit of production the same day: all 88 tables have a primary key and
-- indexes, but
--   • calls (7,825 rows) had 52 million full-table reads: the telephony webhook matches a
--     call by phone inside the last 30 minutes, NADI counts calls by date and the S3
--     archiver picks recent recordings — all by created_at, which nothing indexed;
--   • six foreign-key columns had no index (each parent delete / join re-reads the child);
--   • af_ads had the same index on `number` twice.
-- Every table here is small (calls 8 MB, the rest under 600 KB): a plain build takes well
-- under a second, so no CONCURRENTLY (this runner wraps each file in a transaction).
SET LOCAL lock_timeout = '5s';

CREATE INDEX IF NOT EXISTS calls_created_at_idx ON public.calls (created_at);

CREATE INDEX IF NOT EXISTS af_ads_adset_id_idx ON public.af_ads (adset_id);
CREATE INDEX IF NOT EXISTS af_ads_campaign_id_idx ON public.af_ads (campaign_id);
CREATE INDEX IF NOT EXISTS af_adsets_campaign_id_idx ON public.af_adsets (campaign_id);
CREATE INDEX IF NOT EXISTS agent_setter_log_lead_phone_idx ON public.agent_setter_log (lead_phone);
CREATE INDEX IF NOT EXISTS users_manager_id_idx ON public.users (manager_id);
CREATE INDEX IF NOT EXISTS users_assistant_manager_id_idx ON public.users (assistant_manager_id);

-- The duplicate: af_ads_number_key (UNIQUE) already covers `number`. Dropped only when that
-- unique index is really there, so a database that lacks it keeps its one index.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'af_ads_number_key'
               AND indexdef LIKE 'CREATE UNIQUE INDEX%')
     AND EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'af_ads_number_idx'
               AND indexdef NOT LIKE 'CREATE UNIQUE INDEX%') THEN
    DROP INDEX public.af_ads_number_idx;
  END IF;
END $$;
