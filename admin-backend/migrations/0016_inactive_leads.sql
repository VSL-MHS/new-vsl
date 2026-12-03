-- 0016_inactive_leads.sql — Marketing → Retargeting (the user's call, 2026-12-03).
-- People uploaded on the Retargeting page are INACTIVE LEADS: kept in their own table so
-- they never show on Sales → Leads and never enter any lead count (every count reads
-- public.leads, which this does not touch). One row per phone number; uploading the same
-- number again updates that row. Not exposed by /api/v1 or MCP.
SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS public.inactive_leads (
  id               BIGSERIAL PRIMARY KEY,
  phone            TEXT NOT NULL,              -- 10-digit mobile (lib/inactive-leads.js normalises it)
  name             TEXT,
  email            TEXT,
  city             TEXT,
  note             TEXT,
  extra            JSONB,                      -- every other column of the uploaded row, header → text
  source_file      TEXT,                       -- the file it last came from
  uploaded_by      INT,
  uploaded_by_name TEXT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS inactive_leads_phone_key ON public.inactive_leads (phone);
CREATE INDEX IF NOT EXISTS inactive_leads_created_idx ON public.inactive_leads (created_at DESC);
