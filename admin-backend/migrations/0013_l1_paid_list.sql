-- 0013_l1_paid_list.sql — Sales → L1 Paid (the user's call, 2026-11-30).
-- The online team's "Paid Leads Online verification – L1" sheet, one row per sheet row:
-- the people who already paid for L1. Sales → L1 Paid lists them, and Sales → Leads shows
-- "Already paid" + the paid date when a lead's number (or the sheet's alternate number) is here.
-- A NEW table only — no existing table, column or row is touched. Not exposed by /api/v1 or MCP.
SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS public.l1_paid (
  id               BIGSERIAL PRIMARY KEY,
  phone            TEXT,          -- normalised 10-digit Indian mobile (lead-sheet-import normalizePhone), NULL when not one
  phone_raw        TEXT,          -- the sheet's Phone Number cell as typed
  alt_phone        TEXT,          -- normalised Alternate number, NULL when not one
  name             TEXT,
  email            TEXT,
  paid_on          DATE,          -- the sheet's Paid Date (dd-Mon-yyyy), NULL when blank / #REF!
  access_batch     TEXT,
  course           TEXT,
  patient_id       TEXT,
  payment_mode     TEXT,
  conversion_mode  TEXT,          -- Online / Offline
  plan_type        TEXT,          -- the sheet's Type: L1/3999, L2/29000, Re-webinar …
  freeze_refund    TEXT,
  remarks          TEXT,
  district         TEXT,
  sheet_row        INT,           -- 1-based row in the uploaded file (header = row 1)
  source_file      TEXT,
  imported_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS l1_paid_phone_idx ON public.l1_paid (phone) WHERE phone IS NOT NULL;
CREATE INDEX IF NOT EXISTS l1_paid_alt_phone_idx ON public.l1_paid (alt_phone) WHERE alt_phone IS NOT NULL;
CREATE INDEX IF NOT EXISTS l1_paid_paid_on_idx ON public.l1_paid (paid_on DESC NULLS LAST, id);
