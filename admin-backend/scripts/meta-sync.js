// ============================================================
// Meta → DB sync (scoped to the SELECTED campaigns only).
//
// Pulls ad-level DAILY insights from the Meta Marketing API for ONLY the campaigns
// mapped per funnel on the CRM's "Meta Campaigns" page (settings.meta_running_campaigns)
// and upserts them into the `meta_ads` table, tagged with their funnel — so the Pramo
// AI bot can JOIN Meta spend/impressions with the app's leads/payments and answer
// merged questions ("cost per lead by campaign", "ROAS per funnel", …).
//
// It rebuilds meta_ads each run (truncate + insert) so it contains ONLY the currently
// selected campaigns — add/remove a campaign on the Meta Campaigns page and the next
// sync follows it. Read-only against Meta; the only DB writes are to meta_ads.
//
// Run:  node scripts/meta-sync.js            (default window: last 90 days)
//       META_SYNC_PRESET=maximum node scripts/meta-sync.js   (all-time, heavier)
// ============================================================
import fs from 'node:fs'
import path from 'node:path'
import pg from 'pg'

const ROOT = path.join(import.meta.dirname, '..')

function loadEnv(p) {
  const env = {}
  try {
    for (const line of fs.readFileSync(p, 'utf8').split(/\r?\n/)) {
      const m = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line.trim())
      if (m) env[m[1]] = m[2].replace(/^"(.*)"$/, '$1').replace(/^'(.*)'$/, '$1')
    }
  } catch { /* no .env */ }
  return env
}

const env = { ...loadEnv(path.join(ROOT, '.env')), ...process.env }
const DB = env.DATABASE_URL
const TOKEN = env.META_ACCESS_TOKEN || env.META_SYSTEM_ACCESS_TOKEN
const PRESET = env.META_SYNC_PRESET || 'last_90d'
const SSL = env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : false
const V = 'v19.0'

if (!DB) { console.error('No DATABASE_URL in admin-backend/.env'); process.exit(1) }
if (!TOKEN) { console.error('Meta not configured (need META_ACCESS_TOKEN).'); process.exit(1) }

const num = (v) => (v == null || v === '' ? null : Number(v))
const int = (v) => (v == null || v === '' ? null : parseInt(v, 10))

const client = new pg.Client({ connectionString: DB, ssl: SSL })

// The campaigns the user selected per funnel on the Meta Campaigns page.
async function selectedCampaigns() {
  const { rows } = await client.query(`SELECT value FROM settings WHERE key = 'meta_running_campaigns' LIMIT 1`)
  let map = {}
  try { map = JSON.parse(rows[0]?.value || '{}') } catch { map = {} }
  // campaign_id -> funnel (first funnel wins if a campaign is mapped to several)
  const byCampaign = new Map()
  for (const funnel of Object.keys(map)) {
    for (const id of (Array.isArray(map[funnel]) ? map[funnel] : [])) {
      const cid = String(id).trim()
      if (cid && !byCampaign.has(cid)) byCampaign.set(cid, funnel)
    }
  }
  return byCampaign
}

async function ensureTable() {
  await client.query(`
    CREATE TABLE IF NOT EXISTS meta_ads (
      date          date   NOT NULL,
      funnel        text,
      account_id    text,
      campaign_id   text,
      campaign_name text,
      adset_id      text,
      adset_name    text,
      ad_id         text   NOT NULL,
      ad_name       text,
      spend         numeric,
      impressions   bigint,
      clicks        bigint,
      reach         bigint,
      ctr           numeric,
      cpm           numeric,
      updated_at    timestamptz DEFAULT now(),
      PRIMARY KEY (date, ad_id)
    )`)
  await client.query(`ALTER TABLE meta_ads ADD COLUMN IF NOT EXISTS funnel text`)
  await client.query(`CREATE INDEX IF NOT EXISTS meta_ads_campaign_idx ON meta_ads (campaign_id)`)
  await client.query(`CREATE INDEX IF NOT EXISTS meta_ads_funnel_idx ON meta_ads (funnel)`)
  await client.query(`CREATE INDEX IF NOT EXISTS meta_ads_date_idx ON meta_ads (date)`)
}

// Ad-level daily insights for ONE campaign.
async function fetchCampaign(campaignId) {
  const url = new URL(`https://graph.facebook.com/${V}/${campaignId}/insights`)
  url.searchParams.set('level', 'ad')
  url.searchParams.set('fields', 'ad_id,ad_name,campaign_id,campaign_name,adset_id,adset_name,account_id,spend,impressions,clicks,reach,ctr,cpm')
  url.searchParams.set('time_increment', '1')
  url.searchParams.set('date_preset', PRESET)
  url.searchParams.set('limit', '500')
  url.searchParams.set('access_token', TOKEN)
  const rows = []
  let next = url.toString()
  while (next) {
    const r = await fetch(next)
    const j = await r.json()
    if (j.error) throw new Error(j.error.message || JSON.stringify(j.error))
    for (const d of (j.data || [])) rows.push(d)
    next = j.paging?.next || null
  }
  return rows
}

async function insert(rows, funnel) {
  for (const d of rows) {
    await client.query(
      `INSERT INTO meta_ads
        (date, funnel, account_id, campaign_id, campaign_name, adset_id, adset_name, ad_id, ad_name,
         spend, impressions, clicks, reach, ctr, cpm, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15, now())
       ON CONFLICT (date, ad_id) DO UPDATE SET
         funnel=EXCLUDED.funnel, account_id=EXCLUDED.account_id, campaign_id=EXCLUDED.campaign_id,
         campaign_name=EXCLUDED.campaign_name, adset_id=EXCLUDED.adset_id, adset_name=EXCLUDED.adset_name,
         ad_name=EXCLUDED.ad_name, spend=EXCLUDED.spend, impressions=EXCLUDED.impressions, clicks=EXCLUDED.clicks,
         reach=EXCLUDED.reach, ctr=EXCLUDED.ctr, cpm=EXCLUDED.cpm, updated_at=now()`,
      [d.date_start, funnel, d.account_id || null, d.campaign_id || null, d.campaign_name || null,
        d.adset_id || null, d.adset_name || null, d.ad_id, d.ad_name || null,
        num(d.spend), int(d.impressions), int(d.clicks), int(d.reach), num(d.ctr), num(d.cpm)],
    )
  }
}

// ---- Ad scripts (creative brief): concept · angle · format · avatar · tags ·
// hook/body/footer — flattened from settings.ads_registry so Pramo can join them
// to meta_ads (by ad id / name) and analyse WHY an ad runs well or poorly. ----
async function ensureAdScripts() {
  await client.query(`
    CREATE TABLE IF NOT EXISTS ad_scripts (
      id            text PRIMARY KEY,
      ad_id         text,
      ad_name       text,
      adset_id      text,
      adset_name    text,
      campaign_id   text,
      campaign_name text,
      page          text,
      page_name     text,
      concept       text,
      angle         text,
      format        text,
      avatar        text,
      tags          text,
      script_hook   text,
      script_body   text,
      script_footer text,
      saved_at      timestamptz,
      updated_at    timestamptz DEFAULT now()
    )`)
  await client.query(`CREATE INDEX IF NOT EXISTS ad_scripts_ad_id_idx ON ad_scripts (ad_id)`)
  await client.query(`CREATE INDEX IF NOT EXISTS ad_scripts_angle_idx ON ad_scripts (angle)`)
}
async function syncAdScripts() {
  const { rows } = await client.query(`SELECT value FROM settings WHERE key = 'ads_registry' LIMIT 1`)
  let list = []
  try { list = JSON.parse(rows[0]?.value || '[]') } catch { list = [] }
  list = Array.isArray(list) ? list : []
  await client.query('TRUNCATE ad_scripts')
  for (const a of list) {
    await client.query(
      `INSERT INTO ad_scripts
        (id, ad_id, ad_name, adset_id, adset_name, campaign_id, campaign_name, page, page_name,
         concept, angle, format, avatar, tags, script_hook, script_body, script_footer, saved_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18, now())
       ON CONFLICT (id) DO NOTHING`,
      [String(a.id || ''), a.adId || null, a.adName || null, a.adsetId || null, a.adsetName || null,
        a.campaignId || null, a.campaignName || null, a.page || null, a.pageName || null,
        a.concept || null, a.angle || null, a.format || null, a.avatar || null,
        (Array.isArray(a.tags) ? a.tags.join(', ') : (a.tags || null)),
        a.scriptHook || null, a.scriptBody || null, a.scriptFooter || null,
        a.saved_at || null],
    )
  }
  const { rows: n } = await client.query('SELECT count(*)::int c FROM ad_scripts')
  console.log(`ad_scripts: ${n[0].c} scripts synced (angle/format/avatar/tags + hook/body/footer).`)
}

async function main() {
  await client.connect()
  await ensureTable()
  await ensureAdScripts()
  await syncAdScripts()
  const byCampaign = await selectedCampaigns()
  if (!byCampaign.size) { console.error('No campaigns selected on the Meta Campaigns page (settings.meta_running_campaigns is empty).'); await client.end(); process.exit(1) }
  // Rebuild so meta_ads holds ONLY the currently selected campaigns.
  await client.query('TRUNCATE meta_ads')
  let total = 0
  for (const [cid, funnel] of byCampaign) {
    try {
      const rows = await fetchCampaign(cid)
      await insert(rows, funnel)
      total += rows.length
      console.log(`campaign ${cid} [${funnel}]: ${rows.length} ad-day rows`)
    } catch (e) {
      console.error(`campaign ${cid} [${funnel}]: ${e.message}`)
    }
  }
  const { rows: cnt } = await client.query('SELECT count(*)::int n, count(DISTINCT campaign_id)::int c, round(sum(spend))::bigint s, min(date) a, max(date) b FROM meta_ads')
  console.log(`Done. ${total} rows across ${cnt[0].c} selected campaigns. meta_ads: ${cnt[0].n} rows, spend ${cnt[0].s}, ${String(cnt[0].a).slice(0,10)} → ${String(cnt[0].b).slice(0,10)}.`)
  await client.end()
}

main().catch((e) => { console.error('meta-sync failed:', e.message); process.exit(1) })
