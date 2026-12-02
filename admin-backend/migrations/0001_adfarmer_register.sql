-- Ad Farmer rebuild, phase 1 (2026-11-26): the ad register as real tables.
--
-- Until now the whole register (campaigns, ad sets, ads, the code lists, decisions,
-- the funnel ladder, budget plan …) lived in ONE JSON document per funnel
-- (adfarmer_docs key 'library' / 'library@<funnel>') and every edit re-saved the
-- whole thing. These tables hold the same data, one row per thing, so a change is
-- one row and two people can no longer overwrite each other's edits.
--
-- Every table carries funnel_id ('main', 'backup-funnel', 'anna-nagar' …) because
-- Ad Farmer keeps a separate register per funnel. `ord` keeps each list's order.
-- A column that is NULL means the field was absent; `nulls` lists the fields that
-- were explicitly null, and `extra` keeps any field these columns do not know, so a
-- register read back from the tables is exactly the document that went in
-- (scripts/adfarmer-import.mjs proves it with a round trip).
--
-- New names (adf_*) on purpose: the old af_* tables are Ad Farmer's one-way mirror
-- and are removed in phase 4.

CREATE TABLE IF NOT EXISTS adf_campaigns (
  funnel_id  TEXT NOT NULL DEFAULT 'main',
  id         TEXT NOT NULL,
  ord        INT  NOT NULL DEFAULT 0,
  number     TEXT,
  name       TEXT,
  type       TEXT,
  created_at TEXT,
  nulls      TEXT[] NOT NULL DEFAULT '{}',
  extra      JSONB  NOT NULL DEFAULT '{}',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (funnel_id, id)
);

CREATE TABLE IF NOT EXISTS adf_adsets (
  funnel_id    TEXT NOT NULL DEFAULT 'main',
  id           TEXT NOT NULL,
  ord          INT  NOT NULL DEFAULT 0,
  campaign_id  TEXT,
  number       TEXT,
  name         TEXT,
  type         TEXT,
  created_at   TEXT,
  historical_ad_range JSONB,
  nulls        TEXT[] NOT NULL DEFAULT '{}',
  extra        JSONB  NOT NULL DEFAULT '{}',
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (funnel_id, id)
);
CREATE INDEX IF NOT EXISTS adf_adsets_campaign ON adf_adsets (funnel_id, campaign_id);

CREATE TABLE IF NOT EXISTS adf_ads (
  funnel_id        TEXT NOT NULL DEFAULT 'main',
  id               TEXT NOT NULL,
  ord              INT  NOT NULL DEFAULT 0,
  number           TEXT,          -- ADnnn, as typed (zero-padded)
  ad_name          TEXT,
  status           TEXT,
  campaign_id      TEXT,
  adset_id         TEXT,
  format           TEXT,
  media_type       TEXT,
  concept          TEXT,
  persona          TEXT,
  avatar           TEXT,
  editor           TEXT,
  agency           TEXT,
  title            TEXT,
  headline         TEXT,
  primary_text     TEXT,
  description      TEXT,
  notes            TEXT,
  utm_url          TEXT,
  utm_content      TEXT,
  split_code       TEXT,
  creative_id      TEXT,
  creative_no      TEXT,
  creative_link    TEXT,
  raw_file         TEXT,
  source_ad_id     TEXT,
  duplicate_of     JSONB,
  backfilled       BOOLEAN,
  is_testimonial   BOOLEAN,
  testimonial_version TEXT,
  is_post          BOOLEAN,
  post_version     TEXT,
  is_reels         BOOLEAN,
  reels_version    TEXT,
  is_carousel      BOOLEAN,
  carousel_version TEXT,
  script_hook      TEXT,
  script_body      TEXT,
  script_footer    TEXT,
  created_at       TEXT,
  nulls            TEXT[] NOT NULL DEFAULT '{}',
  extra            JSONB  NOT NULL DEFAULT '{}',
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (funnel_id, id)
);
CREATE INDEX IF NOT EXISTS adf_ads_number ON adf_ads (funnel_id, number);
CREATE INDEX IF NOT EXISTS adf_ads_adset  ON adf_ads (funnel_id, adset_id);

-- The code lists: editors / agencies ({name}) and formats / concepts / personas
-- ({code, label, isCustom}).
CREATE TABLE IF NOT EXISTS adf_lookups (
  funnel_id  TEXT NOT NULL DEFAULT 'main',
  kind       TEXT NOT NULL,      -- editors | agencies | formats | concepts | personas
  ord        INT  NOT NULL,
  code       TEXT,
  label      TEXT,
  name       TEXT,
  is_custom  BOOLEAN,
  nulls      TEXT[] NOT NULL DEFAULT '{}',
  extra      JSONB  NOT NULL DEFAULT '{}',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (funnel_id, kind, ord)
);

-- Ideas board (empty today; kept as whole items because its fields are still free-form).
CREATE TABLE IF NOT EXISTS adf_ideas (
  funnel_id  TEXT NOT NULL DEFAULT 'main',
  ord        INT  NOT NULL,
  item       JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (funnel_id, ord)
);

-- Page tests (split codes and their landing-page shares). Clicks stay in guide_clicks.
CREATE TABLE IF NOT EXISTS adf_page_tests (
  funnel_id  TEXT NOT NULL DEFAULT 'main',
  id         TEXT NOT NULL,
  ord        INT  NOT NULL DEFAULT 0,
  code       TEXT,
  name       TEXT,
  notes      TEXT,
  pages      JSONB,
  active     BOOLEAN,
  created    TEXT,
  nulls      TEXT[] NOT NULL DEFAULT '{}',
  extra      JSONB  NOT NULL DEFAULT '{}',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (funnel_id, id)
);

-- Playbook decisions per ad ("Keep as is", promote, kill …).
CREATE TABLE IF NOT EXISTS adf_decisions (
  funnel_id  TEXT NOT NULL DEFAULT 'main',
  ad_id      TEXT NOT NULL,
  decision   TEXT,
  note       TEXT,
  at         TEXT,
  extra      JSONB NOT NULL DEFAULT '{}',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (funnel_id, ad_id)
);

-- Which ladder rung / funnel each ad set sits on.
CREATE TABLE IF NOT EXISTS adf_ladder_sets (
  funnel_id  TEXT NOT NULL DEFAULT 'main',
  adset_id   TEXT NOT NULL,
  rung       TEXT,
  funnel     TEXT,
  extra      JSONB NOT NULL DEFAULT '{}',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (funnel_id, adset_id)
);

-- First name → gender guesses used by the audience split.
CREATE TABLE IF NOT EXISTS adf_name_genders (
  funnel_id  TEXT NOT NULL DEFAULT 'main',
  name       TEXT NOT NULL,
  gender     TEXT,
  PRIMARY KEY (funnel_id, name)
);

-- The nested settings that are configuration, not lists: settings, ladder,
-- imageLadder, budgetPlan, rev, and any future top-level key.
CREATE TABLE IF NOT EXISTS adf_config (
  funnel_id  TEXT NOT NULL DEFAULT 'main',
  key        TEXT NOT NULL,
  value      JSONB,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (funnel_id, key)
);
