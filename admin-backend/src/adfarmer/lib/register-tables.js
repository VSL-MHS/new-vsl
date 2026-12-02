// ============================================================
// Ad Farmer register ⇄ adf_* tables (rebuild phase 1, 2026-11-26).
//
// docToRows(library, funnelId) splits one register document into table rows;
// rowsToDoc(rows) puts them back together. One field map (SPECS) drives both
// directions, so they cannot drift. Exactness rules:
//   · a column left NULL = the field was absent from the record;
//   · `nulls` lists fields that were present but null;
//   · `extra` keeps any field the map does not know (nothing is ever dropped);
//   · `ord` keeps every list in its original order;
//   · any top-level key not handled here goes to adf_config as-is.
// scripts/adfarmer-import.mjs checks that rowsToDoc(docToRows(x)) equals x.
// Pure functions — no database access here.
// ============================================================

// [jsonKey, column] — the column's SQL type is in migrations/0001_adfarmer_register.sql.
const CAMPAIGN = [['id', 'id'], ['number', 'number'], ['name', 'name'], ['type', 'type'], ['createdAt', 'created_at']]
const ADSET = [['id', 'id'], ['campaignId', 'campaign_id'], ['number', 'number'], ['name', 'name'], ['type', 'type'],
  ['createdAt', 'created_at'], ['historicalAdRange', 'historical_ad_range']]
const AD = [['id', 'id'], ['number', 'number'], ['adName', 'ad_name'], ['status', 'status'], ['campaignId', 'campaign_id'],
  ['adsetId', 'adset_id'], ['format', 'format'], ['mediaType', 'media_type'], ['concept', 'concept'], ['persona', 'persona'],
  ['avatar', 'avatar'], ['editor', 'editor'], ['agency', 'agency'], ['title', 'title'], ['headline', 'headline'],
  ['primaryText', 'primary_text'], ['description', 'description'], ['notes', 'notes'], ['utmUrl', 'utm_url'],
  ['utmContent', 'utm_content'], ['splitCode', 'split_code'], ['creativeId', 'creative_id'], ['creativeNo', 'creative_no'],
  ['creativeLink', 'creative_link'], ['rawFile', 'raw_file'], ['sourceAdId', 'source_ad_id'], ['duplicateOf', 'duplicate_of'],
  ['backfilled', 'backfilled'], ['isTestimonial', 'is_testimonial'], ['testimonialVersion', 'testimonial_version'],
  ['isPost', 'is_post'], ['postVersion', 'post_version'], ['isReels', 'is_reels'], ['reelsVersion', 'reels_version'],
  ['isCarousel', 'is_carousel'], ['carouselVersion', 'carousel_version'], ['scriptHook', 'script_hook'],
  ['scriptBody', 'script_body'], ['scriptFooter', 'script_footer'], ['createdAt', 'created_at']]
const LOOKUP = [['code', 'code'], ['label', 'label'], ['name', 'name'], ['isCustom', 'is_custom']]
const PAGE_TEST = [['id', 'id'], ['code', 'code'], ['name', 'name'], ['notes', 'notes'], ['pages', 'pages'],
  ['active', 'active'], ['created', 'created']]
// Columns stored as JSONB (pg returns them parsed; they are sent as JSON text).
export const JSON_COLS = new Set(['historical_ad_range', 'duplicate_of', 'pages', 'extra', 'item', 'value'])

export const LOOKUP_KINDS = ['editors', 'agencies', 'formats', 'concepts', 'personas']
const LIST_KEYS = new Set(['campaigns', 'adsets', 'ads', 'splits', 'ideas', 'decisions', 'ladderSets', 'nameGenders', ...LOOKUP_KINDS])

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)

// One record → { column: value, nulls, extra }.
function recordToRow(rec, spec) {
  const row = { nulls: [], extra: {} }
  const known = new Set(spec.map(([k]) => k))
  for (const [k, col] of spec) {
    if (!Object.hasOwn(rec, k)) { row[col] = null; continue }
    if (rec[k] === null) { row[col] = null; row.nulls.push(k); continue }
    row[col] = rec[k]
  }
  for (const [k, v] of Object.entries(rec)) if (!known.has(k)) row.extra[k] = v
  return row
}
// …and back.
function rowToRecord(row, spec) {
  const rec = {}
  const nulls = new Set(row.nulls || [])
  for (const [k, col] of spec) {
    const v = row[col]
    if (v !== null && v !== undefined) rec[k] = v
    else if (nulls.has(k)) rec[k] = null
  }
  return { ...rec, ...(isObj(row.extra) ? row.extra : {}) }
}

// library document → { table: [rows] } for one funnel.
export function docToRows(lib, funnelId = 'main') {
  const f = funnelId
  const out = { adf_campaigns: [], adf_adsets: [], adf_ads: [], adf_lookups: [], adf_ideas: [], adf_page_tests: [],
    adf_decisions: [], adf_ladder_sets: [], adf_name_genders: [], adf_config: [] }
  const doc = isObj(lib) ? lib : {}
  const list = (k) => (Array.isArray(doc[k]) ? doc[k] : [])
  list('campaigns').forEach((r, i) => out.adf_campaigns.push({ funnel_id: f, ord: i, ...recordToRow(r, CAMPAIGN) }))
  list('adsets').forEach((r, i) => out.adf_adsets.push({ funnel_id: f, ord: i, ...recordToRow(r, ADSET) }))
  list('ads').forEach((r, i) => out.adf_ads.push({ funnel_id: f, ord: i, ...recordToRow(r, AD) }))
  list('splits').forEach((r, i) => out.adf_page_tests.push({ funnel_id: f, ord: i, ...recordToRow(r, PAGE_TEST) }))
  list('ideas').forEach((r, i) => out.adf_ideas.push({ funnel_id: f, ord: i, item: r }))
  for (const kind of LOOKUP_KINDS) {
    if (!Object.hasOwn(doc, kind)) continue
    // A list that is present but EMPTY still needs a marker so it reads back as [] (not absent).
    if (!Array.isArray(doc[kind])) { out.adf_config.push({ funnel_id: f, key: kind, value: doc[kind] }); continue }
    if (!doc[kind].length) out.adf_config.push({ funnel_id: f, key: `__empty:${kind}`, value: true })
    doc[kind].forEach((r, i) => {
      if (isObj(r)) out.adf_lookups.push({ funnel_id: f, kind, ord: i, ...recordToRow(r, LOOKUP) })
      else out.adf_lookups.push({ funnel_id: f, kind, ord: i, code: null, label: null, name: null, is_custom: null, nulls: [], extra: { __raw: r } })
    })
  }
  for (const k of ['campaigns', 'adsets', 'ads', 'splits', 'ideas']) {
    if (Object.hasOwn(doc, k) && Array.isArray(doc[k]) && !doc[k].length) out.adf_config.push({ funnel_id: f, key: `__empty:${k}`, value: true })
    if (Object.hasOwn(doc, k) && !Array.isArray(doc[k])) out.adf_config.push({ funnel_id: f, key: k, value: doc[k] })
  }
  const mapOf = (k, toRow) => {
    if (!Object.hasOwn(doc, k)) return
    if (!isObj(doc[k])) { out.adf_config.push({ funnel_id: f, key: k, value: doc[k] }); return }
    if (!Object.keys(doc[k]).length) out.adf_config.push({ funnel_id: f, key: `__empty:${k}`, value: true })
    for (const [id, v] of Object.entries(doc[k])) toRow(id, v)
  }
  // Non-object values (never seen in real data) are kept whole in extra.__raw.
  mapOf('decisions', (id, v) => {
    if (!isObj(v)) { out.adf_decisions.push({ funnel_id: f, ad_id: id, decision: null, note: null, at: null, extra: { __raw: v } }); return }
    const { decision = null, note = null, at = null, ...extra } = v
    out.adf_decisions.push({ funnel_id: f, ad_id: id, decision, note, at, extra: { ...extra, __has: Object.keys(v) } })
  })
  mapOf('ladderSets', (id, v) => {
    if (!isObj(v)) { out.adf_ladder_sets.push({ funnel_id: f, adset_id: id, rung: null, funnel: null, extra: { __raw: v } }); return }
    const { rung = null, funnel = null, ...extra } = v
    out.adf_ladder_sets.push({ funnel_id: f, adset_id: id, rung, funnel, extra: { ...extra, __has: Object.keys(v) } })
  })
  mapOf('nameGenders', (name, gender) => out.adf_name_genders.push({ funnel_id: f, name, gender }))
  // Everything else (settings, ladder, imageLadder, budgetPlan, rev, future keys) as-is.
  for (const [k, v] of Object.entries(doc)) {
    if (LIST_KEYS.has(k)) continue
    out.adf_config.push({ funnel_id: f, key: k, value: v })
  }
  return out
}

// { table: [rows] } for one funnel → library document.
export function rowsToDoc(rows) {
  const doc = {}
  const cfg = rows.adf_config || []
  const empty = new Set(cfg.filter((r) => r.key.startsWith('__empty:')).map((r) => r.key.slice(8)))
  for (const r of cfg) if (!r.key.startsWith('__empty:')) doc[r.key] = r.value
  const byOrd = (a, b) => a.ord - b.ord
  const put = (key, list) => { if (list.length || empty.has(key)) doc[key] = list }
  put('campaigns', [...(rows.adf_campaigns || [])].sort(byOrd).map((r) => rowToRecord(r, CAMPAIGN)))
  put('adsets', [...(rows.adf_adsets || [])].sort(byOrd).map((r) => rowToRecord(r, ADSET)))
  put('ads', [...(rows.adf_ads || [])].sort(byOrd).map((r) => rowToRecord(r, AD)))
  put('splits', [...(rows.adf_page_tests || [])].sort(byOrd).map((r) => rowToRecord(r, PAGE_TEST)))
  put('ideas', [...(rows.adf_ideas || [])].sort(byOrd).map((r) => r.item))
  for (const kind of LOOKUP_KINDS) {
    put(kind, (rows.adf_lookups || []).filter((r) => r.kind === kind).sort(byOrd)
      .map((r) => (isObj(r.extra) && Object.hasOwn(r.extra, '__raw') ? r.extra.__raw : rowToRecord(r, LOOKUP))))
  }
  const map = (key, list, toVal) => {
    if (!list.length && !empty.has(key)) return
    doc[key] = Object.fromEntries(list.map(toVal))
  }
  const pick = (r, fields) => {
    if (isObj(r.extra) && Object.hasOwn(r.extra, '__raw')) return r.extra.__raw
    const has = Array.isArray(r.extra?.__has) ? r.extra.__has : fields
    const { __has, ...rest } = r.extra || {}
    const o = {}
    for (const k of fields) if (has.includes(k)) o[k] = r[k]
    return { ...o, ...rest }
  }
  map('decisions', rows.adf_decisions || [], (r) => [r.ad_id, pick(r, ['decision', 'note', 'at'])])
  map('ladderSets', rows.adf_ladder_sets || [], (r) => [r.adset_id, pick(r, ['rung', 'funnel'])])
  map('nameGenders', rows.adf_name_genders || [], (r) => [r.name, r.gender])
  return doc
}

// Key-order-free deep equality (the documents are JSON, so this is enough).
export function sameDoc(a, b) {
  const norm = (v) => (Array.isArray(v) ? v.map(norm)
    : isObj(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, norm(v[k])])) : v)
  return JSON.stringify(norm(a)) === JSON.stringify(norm(b))
}

// The columns each table is written with (in insert order), for the import script.
export const TABLE_COLUMNS = {
  adf_campaigns: ['funnel_id', 'ord', ...CAMPAIGN.map(([, c]) => c), 'nulls', 'extra'],
  adf_adsets: ['funnel_id', 'ord', ...ADSET.map(([, c]) => c), 'nulls', 'extra'],
  adf_ads: ['funnel_id', 'ord', ...AD.map(([, c]) => c), 'nulls', 'extra'],
  adf_lookups: ['funnel_id', 'kind', 'ord', ...LOOKUP.map(([, c]) => c), 'nulls', 'extra'],
  adf_ideas: ['funnel_id', 'ord', 'item'],
  adf_page_tests: ['funnel_id', 'ord', ...PAGE_TEST.map(([, c]) => c), 'nulls', 'extra'],
  adf_decisions: ['funnel_id', 'ad_id', 'decision', 'note', 'at', 'extra'],
  adf_ladder_sets: ['funnel_id', 'adset_id', 'rung', 'funnel', 'extra'],
  adf_name_genders: ['funnel_id', 'name', 'gender'],
  adf_config: ['funnel_id', 'key', 'value'],
}
