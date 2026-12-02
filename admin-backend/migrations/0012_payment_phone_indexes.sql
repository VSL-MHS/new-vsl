-- 0012_payment_phone_indexes.sql — DB phase F (2026-11-26).
-- Production, 9 days of stats (since the 17 Nov restart): payments had 124,670,610
-- sequential scans over 4,302 rows, submissions 2,425,088. The cause: the sheet syncs and
-- dashboards look up each lead's latest payment with
--   (SELECT p.amount FROM payments p WHERE p.phone = l.phone ORDER BY p.created_at DESC LIMIT 1)
-- and nothing indexes payments.phone, so every lead re-reads the whole table. These
-- indexes answer that lookup directly (also used by 0008's leads_claim_loose_rows).
-- Both tables are small (≤ 2.3 MB): a plain build takes well under a second.
SET LOCAL lock_timeout = '5s';

CREATE INDEX IF NOT EXISTS payments_phone_created_idx ON public.payments (phone, created_at DESC);
CREATE INDEX IF NOT EXISTS submissions_phone_created_idx ON public.submissions (phone, created_at DESC);
