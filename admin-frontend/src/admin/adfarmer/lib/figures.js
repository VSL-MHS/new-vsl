// ============================================================
// Ad Farmer figures, worked out away from the screen (rebuild phase 3, 2026-11-26).
// ONE copy, imported by the admin backend (admin-backend/src/adfarmer/figures.js
// re-exports it), by the guide demo's fixtures, and by anything else that needs the
// same numbers. Pure — no DOM, no network — built only from this folder's own logic.
// ============================================================
import { rehydrateConversionRows, filterConversionsByDate, aggregateConversions } from './conversions.js'
import { ignoredTally, ignoredList } from './ignored.js'
import { leadsByKind, creativeRows } from './creative.js'
import { codeRollup, testimonialRollup } from './rollup.js'
import { campaignVerdict } from './lifetime.js'
import { messagingIndex, messagingRows, messagingTotals } from './messaging.js'
import { isSourceAdset, createdOf, movePlan, moveCounts } from './moves.js'
import { planBackfill } from './backfill.js'
import { genderSplit } from './gender.js'
import { numPart, setLabel } from './model.js'
import { rehydrateRows } from './leads.js'
import { rehydrateSpendRows, statusChanges } from './spend.js'
import { channelChanges } from './messaging.js'
import { makeIgnore } from './ignored.js'
import { buildSnapshot } from './snapshot.js'
import { normalizeData as normalizeInBrowser, numberSequence, masterSheetRows, padCode, STATUSES } from './model.js'
import { filterByDate, aggregate } from './leads.js'
import { aggregateSpend, costMetrics, filterSpendByDate } from './spend.js'
import { adRows, setRows, figuresFrom, lifetimeFigures } from './adsdata.js'
import { adStanding, adVerdict, familyHistory, familyVerdict, lastSaleOf, setVerdict, wholeHistory } from './lifetime.js'
import { familyRows } from './creatives.js'
import { pageLeadsByAd, splitResults, normalizeTally, tallyWithin, clickDays, leadDays, servedFor, splitResult, codesByAd } from './splits.js'
import { scoreOf } from './score.js'
import { silenceIndex, streakIndex } from './board.js'
import { addDays } from './daterange.js'
import { dailyCost, curves, dataHealth, factorSplit, findings, movers, WEEKDAY_WEEKS, pacePoint, projectDay, budgetSteps, setAverages, setMix, setPace, splitWindows, totalsIn } from './why.js'
import { LADDER_RULES } from './ladder.js'
import { detailCoverage, metricRows, metricTotals } from './metrics.js'
import { creativeFamilies } from './creatives.js'
import { bucketsFor, withCopy } from './entities.js'
import { bumpSeries } from './bump.js'
import { LADDER_RULES as LADDER_DEFAULTS, ladderRows } from './ladder.js'
import { FUNNEL_KEYS, assignFor, ladderOf } from './ladderfunnels.js'
import { planFromMeta } from './backfill.js'
import { trackCreative } from './track.js'
import { setHistory } from './planner.js'
import { answer, capabilities, suggest } from './ask.js'
import { advise, topicOf } from './advisor.js'
import { editorRanking, leadSources, tickerBoard } from './ticker.js'
import { TICKER_DEFAULTS } from './model.js'
import { rangeOf, trackAds } from './adtracker.js'
// ============================================================
// Ad Farmer figures on the SERVER (rebuild phase 2b, 2026-11-26).
//
// Ad Farmer used to download the whole register, every opt-in and every spend
// row (megabytes) and work out each figure in the browser. The logic that does
// that — admin-frontend/src/admin/adfarmer/lib/*.js — is plain JavaScript with no
// browser parts, so the server runs THAT SAME CODE (imported, not copied) and the
// page receives only the answer. Same code → same numbers; nothing is rewritten.
//
// inputsFrom(docs) builds exactly what the browser builds from the same documents
// (App.jsx: rehydrate the rows, drop ignored ads), then each figure is one call.
// The dashboard snapshot is the first; every other tab gets its endpoint when its
// new screen is built (phase 3), checked against the old screen's numbers.
// ============================================================

// Today as the people using Ad Farmer see it (India), whatever the server's own zone.
export const todayIst = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date())

// The documents travel to the browser as JSON; going through JSON here too means the
// server reads them in exactly the form the browser does.
const asSent = (doc) => (doc == null ? doc : JSON.parse(JSON.stringify(doc)))

// docs: { data (register), leads, spend } — the same three documents /api/data,
// /api/leads and /api/spend send.
export function inputsFrom({ data, leads, spend }) {
  const reg = asSent(data)
  const L = asSent(leads) || { rows: [] }
  const S = asSent(spend) || { rows: [], ads: {} }
  const allLeads = rehydrateRows(L.rows || [], L.year)
  const allSpend = rehydrateSpendRows(S.rows || [])
  const ignore = makeIgnore(reg)
  return {
    data: reg,
    leadRows: ignore.any ? allLeads.filter(ignore.keepLead) : allLeads,
    spendRows: ignore.any ? allSpend.filter(ignore.keepSpend) : allSpend,
    adFacts: S.ads || {},
  }
}

// The Dashboard's snapshot (views/Dashboard.jsx: buildSnapshot({ data, leadRows,
// spendRows, adFacts, today, from, to })).
export function snapshotFigures(docs, { from = '', to = '', today = todayIst() } = {}) {
  const i = inputsFrom(docs)
  return buildSnapshot({ ...i, today, from: from || undefined, to: to || undefined })
}

// ---- Sheet tab (rebuild phase 3, 2026-11-26) — views/MasterSheet.jsx's figures ----
// The register as the browser holds it (its own normalizeData), then the same two
// functions the old tab calls. Each number-line cell carries only what the page draws.
export function sheetFigures(docs) {
  const data = normalizeInBrowser(asSent(docs.data))
  const seq = numberSequence(data)
  const adsetById = Object.fromEntries(data.adsets.map((a) => [a.id, a]))
  const maxNum = (list) => Math.max(...list.map((x) => Number(String(x.number || '').replace(/\D/g, '')) || 0))
  return {
    sequence: {
      logged: seq.logged, legacy: seq.legacy, gaps: seq.gaps, free: seq.free, next: seq.next,
      afterEnd: padCode('AD', seq.cells.length + 1),
      cells: seq.cells.map((c) => {
        const set = c.ad ? adsetById[c.ad.adsetId] : c.adset
        return { n: c.n, code: c.code, kind: c.kind, status: c.ad?.status || null, adName: c.ad?.adName || null, adsetNumber: set?.number || null }
      }),
    },
    campaigns: { first: data.campaigns.length ? padCode('C', 1) : null, last: data.campaigns.length ? padCode('C', maxNum(data.campaigns)) : null, distinct: new Set(data.campaigns.map((c) => c.number)).size },
    adsets: { first: data.adsets.length ? padCode('AS', 1) : null, last: data.adsets.length ? padCode('AS', maxNum(data.adsets)) : null, count: data.adsets.length },
    rows: masterSheetRows(data),
    statuses: STATUSES,
  }
}

// ---- Ads Data tab (rebuild phase 3, 2026-11-26) — views/AdsData.jsx's figures ----
// Everything that depends on the dates and on 13k lead rows is worked out here, in
// the view's own order with its own functions. What is left to the page is cheap
// list work on these rows (rank by, Show/Score/Run filters, search, fold) — which
// it does with the same lib/adsdata.js functions, so behaviour cannot drift.

const EMPTY_BUCKET = { leads: 0, created: 0, failed: 0, paid: 0, converted: 0, revenue: 0, backend: 0, value: 0 }

export function adsDataFigures(docs, { from = '', to = '', today = todayIst() } = {}) {
  const inp = inputsFrom(docs)
  const data = normalizeInBrowser(inp.data)
  const { leadRows, spendRows, adFacts } = inp
  const ignore = makeIgnore(data)
  const datedLeads = (() => { const { rows } = filterByDate(leadRows, from, to); return ignore.any ? rows.filter(ignore.keepLead) : rows })()
  const agg = aggregate(datedLeads, data)
  const pageLeads = pageLeadsByAd(datedLeads)
  const spendAgg = (() => { const rows = filterSpendByDate(spendRows, from, to); return aggregateSpend(ignore.any ? rows.filter(ignore.keepSpend) : rows, data) })()
  let dataDay = ''
  for (const r of [...leadRows, ...spendRows]) { const d = r.iso ? String(r.iso).slice(0, 10) : ''; if (d > dataDay && d <= today) dataDay = d }
  dataDay = dataDay || today
  const whole = wholeHistory(leadRows, spendRows, data, ignore, dataDay)
  const before = (() => {
    if (!from || !to) return null
    const asOf = addDays(from, -1)
    const leads = leadRows.filter((r) => r.iso && String(r.iso).slice(0, 10) <= asOf)
    const spend = spendRows.filter((r) => r.iso && String(r.iso).slice(0, 10) <= asOf)
    if (!leads.length) return null
    return wholeHistory(leads, spend, data, ignore, asOf)
  })()
  const hot = streakIndex(leadRows, data, dataDay)
  const quiet = silenceIndex(leadRows, data, dataDay)
  const scoreAd = (r) => (r.copies > 0 ? familyVerdict(r.family, whole) : adVerdict(r.ad, whole))
  const wasAd = (r) => { if (!before) return null; const s = scoreOf(r.copies > 0 ? familyVerdict(r.family, before) : adVerdict(r.ad, before)); return s ? s.score : null }
  const wasSet = (r) => { if (!before || !r?.adset) return null; const s = scoreOf(setVerdict(r.adset, before)); return s ? s.score : null }
  const saleOf = (r) => (!r?.copies ? (r?.ad ? lastSaleOf(whole, r.ad.id) : null)
    : (r.family?.ads || []).map((a) => lastSaleOf(whole, a.id)).filter(Boolean).sort((a, b) => (a.iso < b.iso ? 1 : -1))[0] || null)
  const lifeOf = (r) => { if (!r.copies) return r.life; const { leads, spend } = familyHistory(r.family, whole); return figuresFrom(leads, spend) }
  const streakOf = (ad) => (ad ? { hot: hot(ad.id), quiet: quiet(ad.id) } : null)
  // The row as the page reads it: the lib's own row + what the view worked out beside it.
  const dressAd = (r) => ({
    ...r, verdict: scoreAd(r), score: scoreOf(scoreAd(r)), was: wasAd(r), sale: saleOf(r), lifeShown: lifeOf(r), streak: r.copies ? null : streakOf(r.ad),
    members: r.copies > 0 ? (r.family?.ads || []).map((m) => {
      const leads = agg.byAd.get(m.id) || EMPTY_BUCKET
      const cost = costMetrics(spendAgg.byAd.get(m.id), leads)
      return { id: m.id, adName: m.adName, status: m.status, adsetNumber: data.adsets.find((x) => x.id === m.adsetId)?.number || null,
        cost, leads, life: lifetimeFigures(whole, 'byAd', m.id, cost), sale: lastSaleOf(whole, m.id) }
    }) : undefined,
  })
  // Only what the page reads (rows are sent to the browser): the ad / set / campaign
  // fields the table, search and filters use; a family's key (its members come apart).
  const slimAd = (a) => (a ? { id: a.id, number: a.number, adName: a.adName, status: a.status, concept: a.concept, format: a.format, splitCode: a.splitCode, adsetId: a.adsetId, campaignId: a.campaignId } : a)
  const slimSet = (x) => (x ? { id: x.id, number: x.number, name: x.name, type: x.type, campaignId: x.campaignId } : x)
  const slimCamp = (x) => (x ? { id: x.id, number: x.number, name: x.name } : x)
  const slim = (r) => {
    const { life, lifeShown, family, ...rest } = r
    return { ...rest, ad: slimAd(r.ad), adset: slimSet(r.adset), campaign: slimCamp(r.campaign), sets: r.sets ? r.sets.map(slimSet) : r.sets,
      life: lifeShown, family: family ? { key: family.key } : undefined }
  }
  const single = adRows(data, agg, spendAgg, adFacts, whole).map(dressAd).map(slim)
  const families = familyRows(data, agg, spendAgg, adFacts, costMetrics).map(dressAd).map(slim)
  const sets = setRows(data, agg, spendAgg, whole).map((r) => ({ ...r, adset: slimSet(r.adset), campaign: slimCamp(r.campaign), verdict: setVerdict(r.adset, whole), score: scoreOf(setVerdict(r.adset, whole)), was: wasSet(r) }))
  // pageLeadsByAd may be a Map; send it as a plain object.
  const pages = pageLeads instanceof Map ? Object.fromEntries([...pageLeads].map(([k, v]) => [k, v instanceof Map ? Object.fromEntries(v) : v])) : pageLeads
  return { from, to, dataDay, single, families, sets, pageLeads: pages, splits: data.splits || [], adsCount: data.ads.length }
}


// ---- Results tab (rebuild phase 3, 2026-11-26) — views/Performance.jsx's figures ----
// The view's own derivations, in its order (Performance.jsx lines 862–1189), with the
// documents it is given: leads.rows / spend.rows / conversions.rows rehydrated, NOT
// pre-filtered (Results filters the ignore list itself). The page gets the tree with
// every node's buckets and score, the header figures, the panels and the opt-in rows;
// its switches (Live only, With data, Test sets, folding) are list work on the tree.
const slimAdR = (a) => ({ id: a.id, number: a.number, adName: a.adName, status: a.status, splitCode: a.splitCode, adsetId: a.adsetId })
const mapObj = (m) => (m instanceof Map ? Object.fromEntries(m) : m || {})
export function resultsFigures(docs, { from = '', to = '', today = todayIst() } = {}) {
  const data = normalizeInBrowser(asSent(docs.data))
  const Ld = asSent(docs.leads) || { rows: [] }
  const Sd = asSent(docs.spend) || { rows: [], ads: {} }
  const Cd = asSent(docs.conversions) || { rows: [] }
  const leads = { ...Ld, rows: rehydrateRows(Ld.rows || [], Ld.year) }
  const spend = { ...Sd, rows: rehydrateSpendRows(Sd.rows || []) }
  const conversions = { ...Cd, rows: rehydrateConversionRows(Cd.rows || [], Cd.year) }

  const ignore = makeIgnore(data)
  const { rows: allDated, undated } = filterByDate(leads.rows, from, to)
  const dated = ignore.any ? allDated.filter(ignore.keepLead) : allDated
  const optIns = dated.filter((r) => !r.convOnly)
  const agg = aggregate(dated, data)
  const aggL1 = aggregate(dated.filter((r) => r.level === 'l1'), data)
  const aggL2 = aggregate(dated.filter((r) => r.level === 'l2'), data)
  const aggL12 = aggregate(dated.filter((r) => r.level === 'l12'), data)
  const allDatedSpend = filterSpendByDate(spend.rows, from, to)
  const ads199 = Array.isArray(spend.ads199) ? new Set(spend.ads199.map(String)) : null
  const spend199 = ads199 ? allDatedSpend.filter((r) => ads199.has(String(r.adId))) : allDatedSpend
  const datedSpend = ignore.any ? spend199.filter(ignore.keepSpend) : spend199
  const setAside = ignoredTally(allDated, allDatedSpend, data)
  const spendAgg = aggregateSpend(datedSpend, data)
  const byKind = leadsByKind(agg, data)
  const whole = wholeHistory(leads.rows, spend.rows, data, ignore)
  const hot = streakIndex(leads.rows, data, today)
  const quiet = silenceIndex(leads.rows, data, today)
  const pageLeads = pageLeadsByAd(dated)
  const messaging = messagingIndex(data, spend.adsets)
  const datedConv = filterConversionsByDate(conversions.rows, from, to).filter((r) => r.in199 !== false)
  const convAgg = aggregateConversions(datedConv, leads.rows)
  const backfill = planBackfill(dated, data)

  const setCounts = new Map()
  ;(data.ads || []).forEach((ad) => { const row = setCounts.get(ad.adsetId) || { all: 0, live: 0 }; row.all += 1; if (ad.status === 'Active') row.live += 1; setCounts.set(ad.adsetId, row) })

  // The whole tree, every node with its buckets and its score (the view scored only
  // what was on show; scoring all of it here lets the page's switches stay instant).
  const tree = []
  const byCampaign = new Map()
  data.campaigns.forEach((c) => byCampaign.set(c.id, { campaign: c, adsets: [] }))
  data.adsets.forEach((as) => {
    const node = byCampaign.get(as.campaignId)
    if (!node) return
    const ads = data.ads.filter((a) => a.adsetId === as.id).sort((a, b) => numPart(a.number) - numPart(b.number))
    if (ads.length) node.adsets.push({ adset: as, ads })
  })
  for (const n of byCampaign.values()) {
    if (!n.adsets.length) continue
    tree.push({
      campaign: { id: n.campaign.id, number: n.campaign.number, name: n.campaign.name },
      leads: agg.byCampaign.get(n.campaign.id) || null, spend: spendAgg.byCampaign.get(n.campaign.id) || null,
      verdict: campaignVerdict(n.campaign, whole),
      adsets: n.adsets.map(({ adset, ads }) => ({
        adset: { id: adset.id, number: adset.number, name: adset.name, type: adset.type },
        source: isSourceAdset(adset), counts: setCounts.get(adset.id) || { all: 0, live: 0 },
        leads: agg.byAdset.get(adset.id) || null, spend: spendAgg.byAdset.get(adset.id) || null,
        verdict: setVerdict(adset, whole),
        ads: ads.map((ad) => ({
          ad: slimAdR(ad), created: createdOf(ad, spend.ads),
          leads: agg.byAd.get(ad.id) || null, spend: spendAgg.byAd.get(ad.id) || null,
          verdict: adVerdict(ad, whole), streak: { hot: hot(ad.id), quiet: quiet(ad.id) },
        })),
      })),
    })
  }

  const t = agg.totals
  const totalSpend = spendAgg.totals.spend
  const untraced = conversions.rows.length ? convAgg.unattributed : 0
  const untracedValue = conversions.rows.length ? convAgg.list.reduce((n, c) => n + (c.paidAmount || 0), 0) : 0
  const legacyCount = t.converted - aggL1.totals.converted - aggL2.totals.converted - aggL12.totals.converted + untraced
  const legacyValue = t.hcRevenue - aggL1.totals.hcRevenue - aggL2.totals.hcRevenue - aggL12.totals.hcRevenue + untracedValue
  const untracedMissing = conversions.rows.length ? convAgg.list.filter((c) => !c.paidAmount).length : 0
  const legacyMissing = t.hcMissing - aggL1.totals.hcMissing - aggL2.totals.hcMissing - aggL12.totals.hcMissing + untracedMissing
  const allProgrammeValue = legacyValue + aggL1.totals.hcRevenue + aggL2.totals.hcRevenue + aggL12.totals.hcRevenue
  const allIso = [...leads.rows, ...spend.rows].map((r) => r.iso).filter(Boolean)
  const msgAds = messagingRows(data, spendAgg, messaging, { level: 'ad' })
  const msgSets = messagingRows(data, spendAgg, messaging, { level: 'adset' })
  const gsplit = genderSplit(dated, data, data.nameGenders || {})

  return {
    from, to, currency: spend.currency || 'INR', frontPrice: Number(data.settings?.frontPrice) || 199,
    docs: {
      leads: { count: leads.rows.length, importedAt: leads.importedAt || null, sheetUrl: leads.sheetUrl || '', source: leads.source || '' },
      spend: { count: spend.rows.length, importedAt: spend.importedAt || null, sheetUrl: spend.sheetUrl || '', source: spend.source || '', meta: spend.meta || null },
      conversions: { count: conversions.rows.length, source: conversions.source || '' },
    },
    t, l1: aggL1.totals, l2: aggL2.totals, l12: aggL12.totals, undated,
    totalSpend, untraced, untracedValue, legacyCount, legacyValue, legacyMissing, allProgrammeValue,
    freeLeads: (t.created || 0) + (t.failed || 0), netSpend: totalSpend - t.revenue, anyFailed: t.failed > 0,
    spendLevel: spendAgg.level, byKind, setAside,
    conv: { unattributed: convAgg.unattributed, disagrees: convAgg.disagrees, total: convAgg.list.length, list: convAgg.list.slice(0, 40) },
    dataBounds: allIso.length ? { min: allIso.reduce((a, b) => (a < b ? a : b)), max: allIso.reduce((a, b) => (a > b ? a : b)) } : {},
    unknownAds: [...new Set([...agg.unmatched.map((u) => u.key), ...spendAgg.unmatched.map((u) => u.key)])].sort(),
    ignored: ignoredList(data), backfill,
    tree, splits: data.splits || [], pageLeads: mapObj(pageLeads),
    messaging: { any: Boolean(messaging?.any), ads: msgAds.map(({ ad, ...r }) => ({ ...r, ad: ad ? slimAdR(ad) : null })), sets: msgSets.map(({ adset, ...r }) => ({ ...r, adset: adset ? { id: adset.id, number: adset.number, name: adset.name } : null })), all: messagingTotals(msgAds.length ? msgAds : msgSets) },
    gender: gsplit, nameGenders: data.nameGenders || {},
    optIns: optIns.map((r) => ({ person: r.person, adNumber: r.adNumber, amount: r.amount, converted: r.converted, name: r.name, orderStatus: r.orderStatus, page: r.page, paid: r.paid, utmContent: r.utmContent, utmTerm: r.utmTerm, date: r.date, iso: r.iso, month: r.month, time: r.time })),
    adsByNumber: Object.fromEntries((data.ads || []).map((a) => [String(a.number).toUpperCase(), slimAdR(a)])),
    adsets: (data.adsets || []).map((a) => ({ id: a.id, number: a.number, name: a.name })),
  }
}

// ---- Creative tab (rebuild phase 3, 2026-11-26) — views/Creative.jsx + views/CreativeCodes.jsx ----
// "Who made it" / "Ads library": creativeRows over the picked dates (Creative.jsx lines 619–652, the
// view's own order and functions). "Angles & stories": the five code rollups and the testimonial
// rollup over the same dates, or the whole account when none are picked (CreativeCodes.jsx 633–654).
// Each row's ad is sent as its id only — the page holds the register (it edits it) and puts the ad
// back; families, the scoreboard, filters, search and sorting are list work it does with lib/creative.js.
export function creativeFigures(docs, { from = '', to = '', today = todayIst() } = {}) {
  const inp = inputsFrom(docs)
  const data = normalizeInBrowser(inp.data)
  const { leadRows, spendRows, adFacts } = inp
  const ignore = makeIgnore(data)
  const leadAgg = (() => { const { rows } = filterByDate(leadRows, from, to); return aggregate(ignore.any ? rows.filter(ignore.keepLead) : rows, data) })()
  const spendAgg = (() => { const rows = filterSpendByDate(spendRows, from, to); return aggregateSpend(ignore.any ? rows.filter(ignore.keepSpend) : rows, data) })()
  const whole = wholeHistory(leadRows, spendRows, data, ignore, today)
  const rows = creativeRows(data, { leadAgg, spendAgg, adFacts, whole, spendRows, standing: (ad) => adVerdict(ad, whole), today })
    .map(({ ad, adset, campaign, spend, ...r }) => ({ ...r, ad: { id: ad.id } }))
  // Angles & stories: CreativeCodes' own window (all time = the App's whole-account aggregates).
  const windowed = (() => {
    if (!from && !to) return { leads: leadRows.length ? aggregate(leadRows, data) : null, spend: spendRows.length ? aggregateSpend(spendRows, data) : null }
    const l = filterByDate(leadRows, from, to).rows
    const sp = filterSpendByDate(spendRows, from, to)
    return { leads: l.length ? aggregate(l, data) : null, spend: sp.length ? aggregateSpend(sp, data) : null }
  })()
  const rollups = Object.fromEntries(['persona', 'concept', 'format', 'category', 'avatar'].map((k) => [k, codeRollup(data, k, windowed.leads, windowed.spend)]))
  const testimonials = testimonialRollup(data, windowed.leads, windowed.spend).map(({ ads, ...r }) => r)
  const dated = leadRows.map((r) => r.iso).filter(Boolean).sort()
  // The Ads library wall reads only each ad's still (facts[number].thumb).
  const facts = {}
  for (const ad of data.ads) { const n = String(ad.number || '').toUpperCase(); const f = adFacts?.[n]; if (f?.thumb) facts[n] = { thumb: f.thumb } }
  return { from, to, rows, rollups, testimonials, leadBounds: dated.length ? { min: dated[0], max: dated[dated.length - 1] } : {}, facts }
}

// ---- Dashboard tab (rebuild phase 3, 2026-11-26) — views/Dashboard.jsx ----
// The cockpit's snapshot (the same buildSnapshot the Ask panel reads) plus the Playbook
// lanes: Moves' own plan on all time — how many ads wait in each lane and which ones, so a
// lane opens the Playbook on the ads it counted. `firstLead` lets "All time" start there.
export function dashboardFigures(docs, { from = '', to = '', today = todayIst() } = {}) {
  const inp = inputsFrom(docs)
  const { data, leadRows, spendRows, adFacts } = inp
  const snap = buildSnapshot({ ...inp, today, from: from || undefined, to: to || undefined })
  const reg = normalizeInBrowser(data)
  const leadAgg = leadRows.length ? aggregate(leadRows, reg) : null
  const whole = wholeHistory(leadRows, spendRows, reg, null, today)
  const plan = leadAgg ? movePlan(reg, leadAgg, { today, decisions: reg.decisions || {}, spendRows, adFacts, standing: (ad) => adStanding(ad, whole) }) : null
  const lanes = {}
  ;(plan || []).forEach((r) => { (lanes[r.outcome.key] = lanes[r.outcome.key] || []).push(r.ad.id) })
  const firstLead = leadRows.map((r) => r.iso).filter(Boolean).sort()[0] || null
  // The month-target ring saves into the board's cards; a never-arranged board is first made
  // real with defaultCards(data, leadAgg), which reads only each ad's opt-in count.
  const leadsByAd = {}
  if (leadAgg?.byAd) for (const [id, b] of leadAgg.byAd) if (b?.leads) leadsByAd[id] = b.leads
  return { snap, counts: plan ? moveCounts(plan) : null, lanes, hasLeads: Boolean(leadAgg), firstLead, leadsByAd }
}

// ---- Insights tab (rebuild phase 3, 2026-11-26) — views/Why.jsx ----
// Three answers, because the page asks three questions that each move on their own:
//   insightsFigures — the page's model (Why.jsx lines 1378–1464, its own order and functions)
//     for the minute the browser is at (minuteNow is the viewer's clock, so it is sent in);
//   bumpFigures — the run-in's lines (ui/bumpchart.jsx bumpSeries);
//   railFigures — the side panel for one ad, ad set or day (ui/railpanel.jsx + ui/adpanel.jsx).
// Ads go out slim — only the fields the grid, the panel and the player read.
const COMPARES = { '3v7': { recent: 3, prior: 7 }, '7v7': { recent: 7, prior: 7 }, '7v14': { recent: 7, prior: 14 } }
const GRID_DAYS = [7, 14, 30]
// Why.jsx's own money() — findings() is handed it to write its sentences.
const whyMoney = (n, currency = 'INR') => {
  if (n == null || !Number.isFinite(n)) return '—'
  const sign = n < 0 ? '-' : ''
  const v = Math.abs(n)
  const shown = v >= 1000 ? Math.round(v).toLocaleString('en-IN') : v >= 100 ? Math.round(v) : Math.round(v * 10) / 10
  return `${sign}${currency === 'INR' ? '₹' : ''}${shown}`
}
const slimWhyAd = (a) => (a ? { id: a.id, number: a.number, adName: a.adName, status: a.status, createdAt: a.createdAt, adsetId: a.adsetId, campaignId: a.campaignId, videoId: a.videoId || null, thumb: a.thumb || null } : a)
function whyInputs(docs) {
  const inp = inputsFrom(docs)
  const raw = normalizeInBrowser(inp.data)
  const S = asSent(docs.spend) || {}
  return { ...inp, raw, data: withCopy(raw, inp.adFacts), budgets: S.adsets, currency: S.currency || 'INR' }
}

// `parts: 'model'` leaves out what does not move minute to minute (the ads, their stills,
// the creative families) — the page asks for those once and the model every minute.
export function insightsFigures(docs, { today = todayIst(), minute = 0, against = 'weekday', compare = '3v7', liveOnly = true, gridSpan = 14, parts = 'all' } = {}) {
  const { data, leadRows, spendRows, adFacts, budgets, currency } = whyInputs(docs)
  let fixed = {}
  if (parts !== 'model') {
    const reg = { ads: data.ads.map(slimWhyAd), adsets: data.adsets, campaigns: data.campaigns }
    const facts = {}
    for (const a of data.ads) { const n = String(a.number || '').toUpperCase(); const f = adFacts?.[n]; if (f && (f.created || f.thumb)) facts[n] = { created: f.created || null, thumb: f.thumb || null } }
    fixed = { reg, facts, families: creativeFamilies(data).map((f) => ({ numbers: f.numbers })) }
  }
  if (!leadRows.length) return { model: null, ...fixed, currency }
  const of = 'paid'
  const days = against === '14' ? 14 : 7
  const weeks = against === 'weekday' ? WEEKDAY_WEEKS : 0
  const chosen = COMPARES[compare] || COMPARES['3v7']
  const pace = pacePoint(leadRows, { today, minute, days, of, weeks })
  const curve = curves(leadRows, { today, days, of, weeks })
  const sets = setPace(leadRows, data, { today, minute, days, of, weeks, budgets })
  const health = dataHealth(leadRows, spendRows, today)
  const cost = dailyCost(leadRows, spendRows, { today, days: 14 })
  const perDay = budgetSteps(setAverages(leadRows, spendRows, data, { today, days: 7 }), LADDER_RULES)
  const wins = splitWindows(today, { recent: chosen.recent, prior: chosen.prior })
  const prior = totalsIn(leadRows, spendRows, wins.prior)
  const recent = totalsIn(leadRows, spendRows, wins.recent)
  const inWindow = (w) => (spendRows || []).filter((r) => r.iso >= w.from && r.iso <= w.to)
  const metrics = metricRows(metricTotals(inWindow(wins.recent), recent), metricTotals(inWindow(wins.prior), prior), { days: wins.recent.days, wasDays: wins.prior.days })
  const coverage = detailCoverage(inWindow(wins.recent))
  const gridDays = GRID_DAYS.includes(Number(gridSpan)) ? Number(gridSpan) : 14
  const gridTo = wins.recent.to
  const gridWin = { from: addDays(gridTo, -(gridDays - 1)), to: gridTo, days: gridDays }
  const live = liveOnly ? (a) => String(a.status || '') === 'Active' : null
  const grid = bucketsFor('ad', { data, leadRows, spendRows, win: gridWin, only: live }).rows.sort((a, b) => b.totals.spend - a.totals.spend)
  const gridAll = liveOnly ? bucketsFor('ad', { data, leadRows, spendRows, win: gridWin }).rows : null
  const splitPaid = factorSplit(prior, recent, { through: 'paid' })
  const mix = setMix(leadRows, spendRows, data, wins.prior, wins.recent)
  const moved = movers(leadRows, spendRows, data, wins.prior, wins.recent)
  const list = findings({
    pace, sets, split: splitPaid.ok ? splitPaid : null, mix, freq: { before: prior.frequency, now: recent.frequency }, health, moved,
    totals: { recent, prior }, bands: metrics, setLabelOf: (x) => (x ? setLabel(x) : 'Leads with no ad'), fmt: (n) => whyMoney(n, currency),
  })
  const proj = projectDay(curve, pace)
  const slimRow = (r) => ({ ...r, ad: slimWhyAd(r.ad) })
  return {
    model: { pace, curve, proj, cost, sets, perDay, health, wins, prior, recent, list, metrics, coverage, grid: grid.map(slimRow), gridAll: gridAll ? gridAll.map(slimRow) : null, gridWin, gridDays },
    ...fixed, currency,
  }
}

export function bumpFigures(docs, { today = todayIst(), days = 14, level = 'ad', measure = 'paid', end = 'top', liveOnly = true } = {}) {
  const { data, leadRows, spendRows } = whyInputs(docs)
  return bumpSeries(leadRows, spendRows, data, { today, days: Number(days) || 14, level, measure, end, only: liveOnly ? (a) => String(a.status || '') === 'Active' : null, top: 10 })
}

export function railFigures(docs, { today = todayIst(), kind = 'ad', code = '', iso = '', days = 14 } = {}) {
  const { raw, data, leadRows, spendRows } = whyInputs(docs)
  days = Number(days) || 14
  const want = String(code || '').toUpperCase()
  if (kind === 'day') {
    const leadAgg = aggregate(filterByDate(leadRows, iso, iso).rows, data)
    const spendAgg = aggregateSpend(filterSpendByDate(spendRows, iso, iso), data)
    const ads = (data.ads || []).map((ad) => ({ ad: slimWhyAd(ad), leads: leadAgg.byAd.get(ad.id) || {}, cost: costMetrics(spendAgg.byAd.get(ad.id), leadAgg.byAd.get(ad.id) || {}) }))
      .filter((r) => r.cost.spend || r.leads.leads)
      .sort((a, b) => (b.leads.paid || 0) - (a.leads.paid || 0) || (b.cost.spend || 0) - (a.cost.spend || 0))
    return { kind, iso, read: { leads: leadAgg.totals, cost: costMetrics(spendAgg.totals, leadAgg.totals), ads } }
  }
  if (kind === 'adset') {
    const adset = (data.adsets || []).find((x) => String(x.number).toUpperCase() === want) || null
    if (!adset) return { kind, code: want, read: null }
    const from = addDays(today, -(days - 1))
    const leadAgg = aggregate(filterByDate(leadRows, from, today).rows, data)
    const spendAgg = aggregateSpend(filterSpendByDate(spendRows, from, today), data)
    const leads = leadAgg.byAdset.get(adset.id) || {}
    const spend = spendAgg.byAdset.get(adset.id) || {}
    const ads = (data.ads || []).filter((a) => a.adsetId === adset.id)
      .map((ad) => ({ ad: slimWhyAd(ad), leads: leadAgg.byAd.get(ad.id) || {}, cost: costMetrics(spendAgg.byAd.get(ad.id), leadAgg.byAd.get(ad.id) || {}) }))
      .filter((r) => r.cost.spend || r.leads.leads)
      .sort((a, b) => (b.leads.paid || 0) - (a.leads.paid || 0))
    const whole = wholeHistory(leadRows, spendRows, data, null, today)
    return { kind, code: want, read: { leads, cost: costMetrics(spend, leads), ads, verdict: setVerdict(adset, whole), live: (data.ads || []).filter((a) => a.adsetId === adset.id && a.status === 'Active').length } }
  }
  const ad = (data.ads || []).find((a) => String(a.number).toUpperCase() === want) || null
  if (!ad) return { kind: 'ad', code: want, read: null }
  const win = (from, to) => {
    const leads = aggregate(filterByDate(leadRows, from, to).rows, data).byAd.get(ad.id) || {}
    const spend = aggregateSpend(filterSpendByDate(spendRows, from, to), data).byAd.get(ad.id) || {}
    return { leads, cost: costMetrics(spend, leads) }
  }
  const whole = wholeHistory(leadRows, spendRows, data, null, today)
  // ui/streak.jsx useStreaks reads the register as App holds it (before withCopy); same ids.
  const streak = { hot: streakIndex(leadRows, raw, today)(ad.id), quiet: silenceIndex(leadRows, raw, today)(ad.id) }
  return {
    kind: 'ad', code: want,
    read: { window: win(addDays(today, -(days - 1)), today), week: win(addDays(today, -6), today), before: win(addDays(today, -13), addDays(today, -7)), all: win(null, null), verdict: adVerdict(ad, whole), lastDay: whole.lastDay?.get(ad.id) || null },
    streak,
  }
}

// ---- A/B Testing tab (rebuild phase 3, 2026-11-26) — views/AbTest.jsx ----
// One page test over the picked dates: splitResult, the running series per page (one point
// per day with clicks or leads), how many click days there are, and each page's served share
// (the split check). docs.clicks is the redirect's own tally (/api/splits/clicks).
// The same order and functions as AbTest.jsx lines 1137–1182.
export function abtestFigures(docs, { from = '', to = '', code = '' } = {}) {
  const inp = inputsFrom(docs)
  const data = normalizeInBrowser(inp.data)
  const splits = (data.splits || []).filter((x) => x.code)
  const split = splits.find((x) => x.code === code) || splits[0] || null
  const currency = (asSent(docs.spend) || {}).currency || 'INR'
  if (!split) return { code: '', result: null, series: [], clickDayCount: 0, served: {}, currency }
  const conversionValue = Number(data.settings?.conversionValue) || 0
  const dated = filterByDate(inp.leadRows || [], from, to).rows
  const datedSpend = filterSpendByDate(inp.spendRows || [], from, to)
  const tally = tallyWithin(normalizeTally(docs.clicks || null), from, to)
  const spendByAd = new Map()
  ;(datedSpend || []).forEach((r) => { if (!r.adNumber) return; const k = String(r.adNumber).toUpperCase(); spendByAd.set(k, (spendByAd.get(k) || 0) + (Number(r.spend) || 0)) })
  const codeByAd = codesByAd(data.ads)
  const result = splitResult(split, { leads: dated, tally, spendByAd, codeByAd, conversionValue })
  const keys = split.pages.map((p) => p.key)
  const byClick = clickDays(tally, split.code)
  const byLead = leadDays(dated, { code: split.code, codeByAd, conversionValue })
  const clickOn = new Map(byClick.map((d) => [d.iso, d]))
  const leadOn = new Map(byLead.map((d) => [d.iso, d]))
  const isos = [...new Set([...clickOn.keys(), ...leadOn.keys()])].sort()
  const run = Object.fromEntries(keys.map((k) => [k, { clicks: 0, optIns: 0, leads: 0, conversions: 0, revenue: 0 }]))
  const series = isos.map((iso) => {
    const c = clickOn.get(iso)
    const l = leadOn.get(iso)
    keys.forEach((k) => {
      const t = run[k]
      t.clicks += c?.[k] || 0
      t.optIns += l?.[k]?.optIns || 0
      t.leads += l?.[k]?.leads || 0
      t.conversions += l?.[k]?.conversions || 0
      t.revenue += l?.[k]?.revenue || 0
    })
    return { iso, tot: Object.fromEntries(keys.map((k) => [k, { ...run[k] }])) }
  })
  return { code: split.code, result, series, clickDayCount: byClick.length, served: servedFor(tally, split.code), currency }
}

// ---- Playbook tab (rebuild phase 3, 2026-11-26) — views/Ladder.jsx (+ ui/creativetracker, ui/adtracker) ----
// ladderFigures: both funnels through the engine over the picked dates (LadderBoard lines
// 1339–1544, its own order and functions). The prices are a dial THIS BROWSER turns
// (localStorage), so the page sends them: rules = { video, image }, each laid over the defaults.
const asRules = (r) => ({ ...LADDER_DEFAULTS, ...(r && typeof r === 'object' ? r : {}) })
export function ladderFigures(docs, { from = '', to = '', rules = {}, today = todayIst() } = {}) {
  const inp = inputsFrom(docs)
  const data = normalizeInBrowser(inp.data)
  const { leadRows, spendRows, adFacts } = inp
  const unregistered = planFromMeta(adFacts, data)
  if (!leadRows.length) return { hasLeads: false, rowsByFunnel: null, noSpendAtAll: false, unregistered }
  const ladders = Object.fromEntries(FUNNEL_KEYS.map((f) => [f, ladderOf(data, f)]))
  const assigns = Object.fromEntries(FUNNEL_KEYS.map((f) => [f, assignFor(data, f)]))
  const windowed = aggregate(filterByDate(leadRows, from, to).rows, data)
  const byNumber = new Map(data.ads.map((a) => [String(a.number).toUpperCase(), a.id]))
  const spentIn = new Map()
  const dayset = new Map()
  spendRows.forEach((r) => {
    const amount = Number(r.spend) || 0
    if (!amount || !r.adNumber) return
    if ((from || to) && (!r.iso || (from && r.iso < from) || (to && r.iso > to))) return
    const id = byNumber.get(String(r.adNumber).toUpperCase())
    if (!id) return
    spentIn.set(id, (spentIn.get(id) || 0) + amount)
    if (!dayset.has(id)) dayset.set(id, new Set())
    dayset.get(id).add(r.iso)
  })
  const spendDays = new Map([...dayset].map(([id, set]) => [id, set.size]))
  const soldIn = new Map()
  leadRows.forEach((r) => {
    if (!r.converted || !r.convIso || !r.adNumber) return
    if ((from && r.convIso < from) || (to && r.convIso > to)) return
    const id = byNumber.get(String(r.adNumber).toUpperCase())
    if (!id) return
    const seen = soldIn.get(id) || { sales: 0, value: 0 }
    seen.sales += 1
    seen.value += Number(r.amount) || 0
    soldIn.set(id, seen)
  })
  const noSpendAtAll = !spendRows.length && leadRows.length > 0
  let dataDay = ''
  for (const r of [...leadRows, ...spendRows]) { const d = r.iso ? String(r.iso).slice(0, 10) : ''; if (d > dataDay && d <= today) dataDay = d }
  dataDay = dataDay || today
  const whole = wholeHistory(leadRows, spendRows, data, makeIgnore(data), dataDay)
  const acc = costMetrics(whole.spend.totals, whole.leads.totals)
  const accountCpl = whole.leads.totals?.paid ? (whole.spend.totals?.spend || 0) / whole.leads.totals.paid : null
  const overallOf = (ad) => {
    const lead = whole.leads.byAd.get(ad.id)
    const money = whole.spend.byAd.get(ad.id)
    if (!lead && !money) return null
    const own = costMetrics(money || null, lead || {})
    return { roas: own.roas, cpl: own.cpl, accountRoas: acc.roas, accountCpl, beatsRoas: own.roas != null && acc.roas != null && own.roas >= acc.roas, beatsCpl: own.cpl != null && accountCpl != null && own.cpl <= accountCpl, sale: lastSaleOf(whole, ad.id) }
  }
  const rowsByFunnel = Object.fromEntries(FUNNEL_KEYS.map((f) => [f, ladderRows(data, {
    leadAgg: windowed, spentIn, spendDays, soldIn, rules: asRules(rules[f]), decisions: data.decisions || {}, assign: assigns[f], adFacts,
    standing: (ad) => adStanding(ad, whole),
    copyLife: (id) => ({ spent: whole.spend.byAd.get(id)?.spend || 0, paid: whole.leads.byAd.get(id)?.paid || 0, days: [...(whole.daily.get(id)?.values() || [])].filter((d) => (d.spend || 0) > 0).length }),
    ladder: ladders[f],
  }).map((r) => ({ ...r, overall: overallOf(r.ad), funnel: f }))]))
  return { hasLeads: true, rowsByFunnel, noSpendAtAll, unregistered }
}

// Creative tracker: one creative's journey (lib/track.js trackCreative on the whole history).
export function creativeTrackFigures(docs, { number = '', today = todayIst() } = {}) {
  const inp = inputsFrom(docs)
  const data = normalizeInBrowser(inp.data)
  const whole = wholeHistory(inp.leadRows, inp.spendRows, data, makeIgnore(data), today)
  return number ? trackCreative(number, { data, assign: data.ladderSets || {}, ladder: data.ladder, adFacts: inp.adFacts, whole }) : { state: 'empty' }
}

// Ad tracker: each ad's figures (and its days) over the picked range (lib/adtracker.js).
// Maps go out as plain objects; the page turns them back into Maps.
export function adTrackFigures(docs, { rangeKey = '15', today = todayIst() } = {}) {
  const { leadRows, spendRows } = inputsFrom(docs)
  const range = rangeOf(rangeKey, today, leadRows, spendRows)
  const stats = trackAds(leadRows, spendRows, range)
  const out = {}
  for (const [k, v] of stats) out[k] = { ...v, byDay: v.byDay instanceof Map ? Object.fromEntries(v.byDay) : v.byDay }
  return { range, stats: out }
}

// What Meta says about each ad, slim: the still, the copy and the day it was made — for the
// trackers' cards and panels (ui/adtracker.jsx, ui/adpanel.jsx createdOf). Asked for once.
export function factsFigures(docs) {
  const { data, adFacts } = inputsFrom(docs)
  const out = {}
  for (const a of normalizeInBrowser(data).ads) {
    const n = String(a.number || '').toUpperCase()
    const f = adFacts?.[n]
    if (f) out[n] = { thumb: f.thumb || null, title: f.title || '', body: f.body || '', created: f.created || null, videoId: f.videoId || null }
  }
  return out
}

// ---- Budget tab (rebuild phase 3, 2026-11-26) — views/Planner.jsx ----
// The planner's only reads of the raw rows: each set's recent days (setHistory, with Meta's own
// budgets and facts) and, per ad set, its score and whether it ever spent or got an opt-in
// (Planner.jsx lines 146–158, 752, 766–767). Everything else on the page is worked out from these.
export function plannerFigures(docs, { today = todayIst() } = {}) {
  const inp = inputsFrom(docs)
  const data = normalizeInBrowser(inp.data)
  const budgets = (asSent(docs.spend) || {}).adsets
  const history = setHistory(inp.leadRows, inp.spendRows, data, { today, budgets, everySet: true, adFacts: inp.adFacts })
  const whole = wholeHistory(inp.leadRows, inp.spendRows, data, null, today)
  const sets = {}
  for (const set of data.adsets || []) {
    sets[set.id] = { verdict: setVerdict(set, whole), everSpent: (whole.spend.byAdset.get(set.id)?.spend || 0) > 0, everGot: (whole.leads.byAdset.get(set.id)?.leads || 0) > 0 }
  }
  return { history, sets, hasRows: inp.leadRows.length > 0 || inp.spendRows.length > 0 }
}

// ---- UTM Library + Page Tests (rebuild phase 3, 2026-11-26) ----
// Library: each ad's all-time opt-ins and leads (App's leadAgg.byAd — the Library's chips).
export function adStatsFigures(docs) {
  const inp = inputsFrom(docs)
  const data = normalizeInBrowser(inp.data)
  const out = {}
  if (!inp.leadRows.length) return out
  for (const [id, b] of aggregate(inp.leadRows, data).byAd) out[id] = { leads: b?.leads || 0, paid: b?.paid || 0 }
  return out
}
// Page Tests: every test's result over all time (views/Splits.jsx lines 989–1009), with the
// redirect's own click tally (docs.clicks).
export function splitsFigures(docs) {
  const inp = inputsFrom(docs)
  const data = normalizeInBrowser(inp.data)
  const spendByAd = new Map()
  inp.spendRows.forEach((r) => { if (!r.adNumber) return; const k = String(r.adNumber).toUpperCase(); spendByAd.set(k, (spendByAd.get(k) || 0) + (Number(r.spend) || 0)) })
  const currency = (asSent(docs.spend) || {}).currency || 'INR'
  return { results: splitResults(data.splits || [], { leads: inp.leadRows, tally: normalizeTally(docs.clicks || null), spendByAd, codeByAd: codesByAd(data.ads), conversionValue: Number(data.settings?.conversionValue) || 0 }), currency }
}

// ---- Marketing Board (rebuild phase 3, 2026-11-26) — views/MarketingBoard.jsx ----
// Every ad over the picked dates (creativeRows + last sale + score) and every ad set's own
// totals with its verdict (lines 214–235 and 248, the view's own order and functions).
export function boardFigures(docs, { from = '', to = '', today = todayIst() } = {}) {
  const inp = inputsFrom(docs)
  const data = normalizeInBrowser(inp.data)
  const ignore = makeIgnore(data)
  const leadAgg = (() => { const { rows } = filterByDate(inp.leadRows, from, to); return aggregate(ignore.any ? rows.filter(ignore.keepLead) : rows, data) })()
  const spendAgg = (() => { const rows = filterSpendByDate(inp.spendRows, from, to); return aggregateSpend(ignore.any ? rows.filter(ignore.keepSpend) : rows, data) })()
  const whole = wholeHistory(inp.leadRows, inp.spendRows, data, ignore, today)
  const all = creativeRows(data, { leadAgg, spendAgg, adFacts: inp.adFacts, whole, spendRows: inp.spendRows, standing: (ad) => adVerdict(ad, whole), today })
    .map((r) => ({ ...r, lastSale: lastSaleOf(whole, r.ad.id), scoreNum: scoreOf(r.standing)?.score ?? null }))
  const sets = setRows(data, leadAgg, spendAgg, whole).map((x) => ({ ...x, verdict: setVerdict(x.adset, whole) }))
  return { all, sets }
}

// ---- The Ask bot (rebuild phase 3, 2026-11-26) — ui/askbot.jsx ----
// The same engine on the same ctx the panel built (data, rows, Meta facts, today, money):
// a question that wants a decision goes to the advisor on the snapshot, everything else to
// the rules, against the bot's last `understood` (askbot.jsx send()). askHello gives what the
// greeting is made of (capabilities + suggestions).
function askCtx(docs, today) {
  const inp = inputsFrom(docs)
  const currency = (asSent(docs.spend) || {}).currency || 'INR'
  return { data: normalizeInBrowser(inp.data), leadRows: inp.leadRows, spendRows: inp.spendRows, adFacts: inp.adFacts, today,
    fmt: (n) => `${currency === 'INR' ? '₹' : ''}${Math.round(Number(n) || 0).toLocaleString('en-IN')}` }
}
export function askFigures(docs, { q = '', last = null, today = todayIst() } = {}) {
  const ctx = askCtx(docs, today)
  try {
    const topic = topicOf(q)
    let reply = topic ? advise(q, buildSnapshot(ctx), { topic, ads: ctx.data?.ads || [] }) : null
    if (!reply) reply = answer(q, { ...ctx, last: last || null })
    return { reply }
  } catch (err) {
    return { reply: { kind: 'miss', headline: 'That question broke something in the engine.', detail: [err.message], understood: null } }
  }
}
export function askHelloFigures(docs, { today = todayIst() } = {}) {
  const ctx = askCtx(docs, today)
  try { return { cap: capabilities(ctx), asks: suggest(ctx, { limit: 4 }) } } catch { return { cap: null, asks: [] } }
}

// ---- The ticker strip (rebuild phase 3, 2026-11-26) — ui/ticker.jsx ----
// Only the band being shown is worked out, as before: Top and Poor (or streaks), where the
// leads came from, or the editors — with the register's own ticker settings.
export function tickerFigures(docs, { today = todayIst() } = {}) {
  const { data: raw, leadRows, spendRows } = inputsFrom(docs)
  const data = normalizeInBrowser(raw)
  const settings = { ...TICKER_DEFAULTS, ...(data?.settings?.ticker || {}) }
  const period = settings.period
  const show = settings.show
  const measure = settings.sourceMeasure === 'leads' ? 'leads' : 'paid'
  const sources = show === 'sources'
  const editors = show === 'editors'
  const onAds = !sources && !editors
  return {
    hasRows: leadRows.length > 0,
    board: onAds ? tickerBoard(leadRows, data, { period, top: settings.count, spendRows }) : null,
    origin: sources ? leadSources(leadRows, data, { period, measure }) : null,
    made: editors ? editorRanking(leadRows, spendRows, data, { period, top: settings.count }) : null,
    key: [show, period, measure, settings.count].join('|'),
  }
}

// ---- Status follow (rebuild phase 4, 2026-11-26) — what App.jsx followMetaStatuses did ----
// While Marketing is open, every quarter of an hour, each ad's status follows Ads Manager and
// each messaging ad set's ads are marked — worked out here (read-only), applied by the page
// through the register's rev-checked save. Only when the spend comes from Meta, as before.
export function statusFollowFigures(docs) {
  const S = asSent(docs.spend) || {}
  if (S.source !== 'meta') return { changes: [], channels: [] }
  const data = normalizeInBrowser(asSent(docs.data))
  const { changes } = statusChanges(rehydrateSpendRows(S.rows || []), data, S.ads || {})
  return { changes, channels: channelChanges(data, S.adsets || {}) }
}
