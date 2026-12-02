-- Runs ON THE STAGING DATABASE ONLY (vsl_staging), right after the restore.
-- Makes the copy safe: every customer phone becomes a fake 10-digit number
-- starting with 5 (no Indian mobile starts with 5), consistently across every
-- table so joins still work; names/emails/messages/IPs/recordings/keys are cleared.
\set ON_ERROR_STOP on
DO $$ BEGIN
  IF current_database() <> 'vsl_staging' THEN
    RAISE EXCEPTION 'scrub.sql must only run on vsl_staging (connected to %)', current_database();
  END IF;
END $$;

BEGIN;

CREATE TEMP TABLE phone_map (k text PRIMARY KEY, fake text NOT NULL);
CREATE TEMP SEQUENCE phone_seq;

-- Leads are mapped FIRST, keyed by their exact digits, so two leads stored in
-- different shapes (98xxxxxxxx and 9198xxxxxxxx) never collapse onto one fake
-- number (leads.phone is the primary key). Other tables then reuse a lead's fake
-- number when they hold the same digits, or the 91-prefixed / unprefixed form.
CREATE OR REPLACE FUNCTION pg_temp.fake_phone(p text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE d text; f text;
BEGIN
  IF p IS NULL THEN RETURN NULL; END IF;
  d := regexp_replace(p, '\D', '', 'g');
  IF length(d) < 10 THEN RETURN p; END IF;
  SELECT fake INTO f FROM phone_map WHERE k = p;           -- exact stored text (leads)
  IF f IS NULL THEN SELECT fake INTO f FROM phone_map WHERE k = d; END IF;
  IF f IS NULL AND length(d) = 12 AND left(d, 2) = '91' THEN SELECT fake INTO f FROM phone_map WHERE k = right(d, 10); END IF;
  IF f IS NULL AND length(d) = 10 THEN SELECT fake INTO f FROM phone_map WHERE k = '91' || d; END IF;
  IF f IS NULL THEN
    f := '5' || lpad(nextval('phone_seq')::text, 9, '0');
    INSERT INTO phone_map VALUES (d, f);
  END IF;
  -- WhatsApp ids keep their 91 prefix
  IF length(d) = 12 AND left(d, 2) = '91' AND left(f, 2) <> '91' THEN RETURN '91' || f; END IF;
  RETURN f;
END $f$;

-- Pre-map every lead phone so each lead gets its own fake number.
INSERT INTO phone_map (k, fake)
SELECT phone, '5' || lpad(nextval('phone_seq')::text, 9, '0')
FROM (SELECT DISTINCT phone FROM leads WHERE length(regexp_replace(phone, '\D', '', 'g')) >= 10) x
ON CONFLICT DO NOTHING;
-- plain-digit aliases so other tables (stored without spaces/+) find the same fake
INSERT INTO phone_map (k, fake)
SELECT DISTINCT ON (regexp_replace(k, '\D', '', 'g')) regexp_replace(k, '\D', '', 'g'), fake
FROM phone_map ORDER BY regexp_replace(k, '\D', '', 'g'), (k = regexp_replace(k, '\D', '', 'g')) DESC
ON CONFLICT DO NOTHING;

-- Leads and everything keyed by the lead's phone
UPDATE leads SET phone = pg_temp.fake_phone(phone), payment_phone = pg_temp.fake_phone(payment_phone),
  name = 'Lead ' || right(pg_temp.fake_phone(phone), 4), email = NULL,
  client_ip = NULL, client_user_agent = NULL, fbp = NULL, fbc = NULL, fbclid = NULL, gclid = NULL;
UPDATE lead_arrivals   SET phone = pg_temp.fake_phone(phone), fbclid = NULL, gclid = NULL;
UPDATE submissions     SET phone = pg_temp.fake_phone(phone), name = 'Lead ' || right(pg_temp.fake_phone(phone), 4), email = NULL;
UPDATE payments        SET phone = pg_temp.fake_phone(phone), name = 'Lead ' || right(pg_temp.fake_phone(phone), 4);
UPDATE call_notes      SET lead_phone = pg_temp.fake_phone(lead_phone);
UPDATE calls           SET lead_phone = pg_temp.fake_phone(lead_phone), recording_url = NULL;
UPDATE lead_assignments SET lead_phone = pg_temp.fake_phone(lead_phone);
UPDATE slots           SET lead_phone = pg_temp.fake_phone(lead_phone), held_by_phone = pg_temp.fake_phone(held_by_phone);
UPDATE af_ad_leads     SET phone = pg_temp.fake_phone(phone), name = 'Lead ' || right(pg_temp.fake_phone(phone), 4);
UPDATE af_conversion_rows SET phone = pg_temp.fake_phone(phone), name = 'Lead ' || right(pg_temp.fake_phone(phone), 4);
UPDATE unmatched_payments SET payer_phone = pg_temp.fake_phone(payer_phone), payer_email = NULL, notes = NULL, raw_payload = '{}'::jsonb;
UPDATE wa_messages     SET wa_id = pg_temp.fake_phone(wa_id), name = NULL, text = '[hidden on staging]';
UPDATE wa_reads        SET wa_id = pg_temp.fake_phone(wa_id);

-- Numbers typed by hand into notes ("alt no +91 98xxx xxxxx") and the coach's record.
CREATE OR REPLACE FUNCTION pg_temp.mask_numbers(t text) RETURNS text LANGUAGE sql IMMUTABLE AS
$m$ SELECT regexp_replace(t, '(\+?91[\s-]?)?[6-9][0-9]{4}[\s-]?[0-9]{5}', '[number hidden]', 'g') $m$;
UPDATE call_notes SET remarks = pg_temp.mask_numbers(remarks), decline_reason = pg_temp.mask_numbers(decline_reason),
  unreachable_reason = pg_temp.mask_numbers(unreachable_reason)
  WHERE concat(remarks, decline_reason, unreachable_reason) ~ '[6-9][0-9]{4}[\s-]?[0-9]{5}';
UPDATE leads SET hc_data = pg_temp.mask_numbers(hc_data::text)::jsonb
  WHERE hc_data::text ~ '[6-9][0-9]{4}[\s-]?[0-9]{5}';

-- AdFarmer's JSON copies of the lead/conversion sheets (they hold raw phones).
DELETE FROM adfarmer_docs WHERE key IN ('leads', 'conversions');
DELETE FROM adfarmer_backups WHERE key IN ('leads', 'conversions');

-- Uploaded lead files, webhook log, external API keys, AI chat history.
UPDATE lead_uploads SET content = ''::bytea, file_name = 'staging-' || id || '.csv';
TRUNCATE webhook_events;
DO $$ BEGIN
  IF to_regclass('public.api_keys') IS NOT NULL THEN EXECUTE 'DELETE FROM api_keys'; END IF;
  IF to_regclass('chat_memory.chat_messages') IS NOT NULL THEN EXECUTE 'TRUNCATE chat_memory.chat_messages, chat_memory.chat_summaries'; END IF;
END $$;

-- Settings that point at live outside systems (sheet links, WhatsApp numbers).
DELETE FROM settings WHERE key ILIKE ANY (ARRAY['%sheet%', '%wati%', '%whapi%', '%webhook%']);

COMMIT;

SELECT count(*) AS phones_scrambled FROM phone_map;
