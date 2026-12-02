// Sample data for one batch of admin sub-page demos (see admin.js). Made-up data only:
// every name, phone, ad and number below is invented.
//
// Screens: the Marketing sub-pages Ad Script, Meta Campaigns, Comparing and
// Analytics. Some endpoints (/marketing-dashboard, /meta-campaigns …) are shared
// with other screens, and this table is checked first — so it only answers while
// one of ITS screens is playing (the demo frame's ?screen=).
const MY_SCREENS = ['marketing-ad-script', 'marketing-meta-campaigns', 'marketing-comparing', 'marketing-analytics']
const SCREEN = (() => { try { return new URLSearchParams(location.search).get('screen') || '' } catch { return '' } })()

// ---- dates -----------------------------------------------------------------
const minsAgo = (n) => new Date(Date.now() - n * 60000).toISOString()
// Days covered by a from/to query (no range = a 30-day month).
function spanDays(query) {
  const a = new Date(`${query?.from || ''}T00:00:00`); const b = new Date(`${query?.to || ''}T00:00:00`)
  if (Number.isNaN(a.getTime()) || Number.isNaN(b.getTime()) || b < a) return 30
  return Math.round((b - a) / 864e5) + 1
}
const csv = (v) => String(v || '').split(',').map((s) => s.trim()).filter(Boolean)

// ---- Meta: pages, campaigns, adsets, ads ----------------------------------
const PAGES = [{ id: 'pg1', name: 'Demo Health Page' }, { id: 'pg2', name: 'Demo Wellness Page' }]
const CAMPAIGNS = [
  { id: 'c101', name: 'Demo | 199 | Sugar control', status: 'ACTIVE' },
  { id: 'c102', name: 'Demo | 199 | Weight loss', status: 'ACTIVE' },
  { id: 'c103', name: 'Demo | TFS | Thyroid care', status: 'ACTIVE' },
  { id: 'c104', name: 'Demo | 50 | Free webinar', status: 'PAUSED' },
  { id: 'c105', name: 'Demo | Pennovate | Retarget', status: 'ACTIVE' },
  { id: 'c106', name: 'Demo | 199 | Joint pain test', status: 'PAUSED' },
]
const ADSETS = {
  c101: [{ id: 's201', name: 'Demo adset – India 35+' }, { id: 's202', name: 'Demo adset – Lookalike 2%' }],
  c102: [{ id: 's203', name: 'Demo adset – Women 30+' }],
  c103: [{ id: 's204', name: 'Demo adset – South India' }],
  c104: [{ id: 's205', name: 'Demo adset – Broad' }],
  c105: [{ id: 's206', name: 'Demo adset – Site visitors' }],
  c106: [{ id: 's207', name: 'Demo adset – 45+' }],
}
const META_ADS = {
  s201: [{ id: 'a201', name: 'AD201 Demo hook' }, { id: 'a202', name: 'AD202 Demo doctor talk' }],
  s202: [{ id: 'a203', name: 'AD203 Demo testimonial' }],
  s203: [{ id: 'a204', name: 'AD204 Demo before-after' }],
  s204: [{ id: 'a205', name: 'AD205 Demo thyroid story' }],
  s205: [{ id: 'a206', name: 'AD206 Demo webinar invite' }],
  s206: [{ id: 'a207', name: 'AD207 Demo reminder' }],
  s207: [{ id: 'a208', name: 'AD208 Demo knee pain' }],
}

// ---- Ad Script: saved ads + option lists ----------------------------------
const TAXONOMY = {
  concept: ['Doctor explains', 'Patient story', 'Myth buster'],
  angle: ['Sugar control', 'Weight loss', 'Energy'],
  format: ['Talking head video', 'Carousel', 'Short reel'],
  avatar: ['Working adult 35+', 'Homemaker 40+', 'Retired 60+'],
}
let ADS = [
  {
    id: 'ad1', adName: 'AD201 Demo hook', adId: 'a201', campaignId: 'c101', campaignName: 'Demo | 199 | Sugar control',
    adsetId: 's201', adsetName: 'Demo adset – India 35+', page: 'pg1', pageName: 'Demo Health Page',
    concept: 'Doctor explains', angle: 'Sugar control', format: 'Talking head video', avatar: 'Working adult 35+',
    tags: ['diabetes', 'hook test'],
    scriptHook: 'Is your sugar still high even after tablets? Watch this for 60 seconds.',
    scriptBody: 'A demo doctor explains three simple food habits that help many people bring their sugar down, and how our 1:1 consult builds a plan for you.',
    scriptFooter: 'Book your ₹199 consult today — the link is below.',
    saved_at: minsAgo(60 * 26),
  },
  {
    id: 'ad2', adName: 'AD203 Demo testimonial', adId: 'a203', campaignId: 'c101', campaignName: 'Demo | 199 | Sugar control',
    adsetId: 's202', adsetName: 'Demo adset – Lookalike 2%', page: 'pg1', pageName: 'Demo Health Page',
    concept: 'Patient story', angle: 'Sugar control', format: 'Short reel', avatar: 'Homemaker 40+',
    tags: ['testimonial'],
    scriptHook: 'Asha Demo cut her sugar in 90 days. Here is how.',
    scriptBody: 'A made-up patient story: what she ate, how she walked every day and how her coach kept her on track.',
    scriptFooter: 'Start with a ₹199 consult.',
    saved_at: minsAgo(60 * 50),
  },
  {
    id: 'ad3', adName: 'AD205 Demo thyroid story', adId: 'a205', campaignId: 'c103', campaignName: 'Demo | TFS | Thyroid care',
    adsetId: 's204', adsetName: 'Demo adset – South India', page: 'pg2', pageName: 'Demo Wellness Page',
    concept: 'Myth buster', angle: 'Energy', format: 'Carousel', avatar: 'Working adult 35+',
    tags: ['thyroid'],
    scriptHook: 'Tired all day? It may not be just stress.',
    scriptBody: 'Five slides on common thyroid myths, written in plain words.',
    scriptFooter: 'Talk to a coach for ₹199.',
    saved_at: minsAgo(60 * 98),
  },
]
const saveAd = ({ body }) => {
  const b = body || {}
  ADS = [{ ...b, id: `ad${ADS.length + 1}`, saved_at: new Date().toISOString() }, ...ADS]
  return { ok: true, ads: ADS }
}

// ---- Meta Campaigns: which campaigns feed each funnel ---------------------
const RUNNING = { 199: ['c101', 'c102'], '199-mnj': ['c103'], 50: ['c104'], pennovate: ['c105'] }

// ---- Comparing: one column per funnel (a 30-day month, pro-rated) ---------
// CPL = spend ÷ online paid (payment success).
const CMP_MONTH = {
  199: { spend: 182000, onlinePaid: 410, offlinePaid: 22, leads: 640, apptFixed: 228, showedUp: 141, paid: 44 },
  '199-mnj': { spend: 64000, onlinePaid: 128, offlinePaid: 8, leads: 210, apptFixed: 72, showedUp: 43, paid: 12 },
  50: { spend: 21000, onlinePaid: 96, offlinePaid: 3, leads: 120, apptFixed: 30, showedUp: 17, paid: 5 },
  unclassified: { spend: null, onlinePaid: 6, offlinePaid: 1, leads: 9, apptFixed: 3, showedUp: 2, paid: 1 },
  '50-organic': { spend: null, onlinePaid: 14, offlinePaid: 0, leads: 21, apptFixed: 6, showedUp: 4, paid: 1 },
  pennovate: { spend: 12000, onlinePaid: 30, offlinePaid: 2, leads: 48, apptFixed: 14, showedUp: 9, paid: 2 },
}
function funnelComparison({ query }) {
  const k = spanDays(query) / 30
  const out = {}
  for (const [id, s] of Object.entries(CMP_MONTH)) {
    const r = (v) => (v == null ? null : Math.round(v * k))
    const spend = r(s.spend); const onlinePaid = r(s.onlinePaid)
    out[id] = {
      spend, onlinePaid, offlinePaid: r(s.offlinePaid), leads: r(s.leads),
      apptFixed: r(s.apptFixed), showedUp: r(s.showedUp), paid: r(s.paid),
      cpl: spend != null && onlinePaid ? spend / onlinePaid : null,
    }
  }
  return out
}

// ---- leads behind a number (Comparing cells, Analytics drill-downs) -------
const LEAD_NAMES = ['Asha Demo', 'Ravi Demo', 'Meena Demo', 'Karan Demo', 'Divya Demo', 'Sunil Demo', 'Lata Demo', 'Imran Demo', 'Pooja Demo', 'Gopal Demo']
const COACHES = [[311, 'Dr. Priya Demo'], [312, 'Dr. Arjun Demo'], [313, 'Neha Demo']]
const demoLeads = (n, { converted = false } = {}) => Array.from({ length: n }, (_, i) => {
  const [hcId, hcName] = COACHES[i % COACHES.length]
  return {
    name: LEAD_NAMES[i % LEAD_NAMES.length], phone: `90000006${String(10 + i).padStart(2, '0')}`,
    paid: true, converted: converted || i % 3 === 0, hc_user_id: hcId, hc_name: hcName, hc_status: 'done',
    hc_data: { status: converted || i % 3 === 0 ? 'paid' : 'follow up' },
    created_at: minsAgo(60 * (6 + i * 9)), funnel: '199',
  }
})
const leadsFor = ({ query }) => {
  const card = String(query?.card || query?.metric || 'all')
  const conv = card === 'conversions' || card === 'converted'
  return { leads: demoLeads(conv ? 6 : 9, { converted: conv }) }
}

// ---- Analytics: dashboard + per-ad report (a 30-day month, pro-rated) -----
const FUNNEL_SHARE = { all: 1, 199: 0.66, '199-mnj': 0.22, 50: 0.07, pennovate: 0.05 }
const shareOf = (funnel) => {
  const list = csv(funnel)
  if (!list.length || list.includes('all')) return 1
  return Math.min(1, list.reduce((s, f) => s + (FUNNEL_SHARE[f] ?? 0.02), 0))
}
// ad code → monthly figures. Revenue = the Paid amounts coaches entered.
const AD_MONTH = [
  { code: 'AD201', ad: 'a201', s: 's201', c: 'c101', spend: 78000, impr: 520000, clicks: 9800, v3: 182000, tp: 41000, leads: 270, paid: 180, off: 9, cons: 64, show: 70, conv: 24, rev: 288000, on: true },
  { code: 'AD202', ad: 'a202', s: 's201', c: 'c101', spend: 41000, impr: 300000, clicks: 4700, v3: 84000, tp: 15000, leads: 150, paid: 92, off: 5, cons: 30, show: 33, conv: 9, rev: 99000, on: true },
  { code: 'AD203', ad: 'a203', s: 's202', c: 'c101', spend: 26000, impr: 210000, clicks: 3600, v3: 71000, tp: 18000, leads: 110, paid: 70, off: 4, cons: 26, show: 28, conv: 10, rev: 125000, on: true },
  { code: 'AD204', ad: 'a204', s: 's203', c: 'c102', spend: 37000, impr: 260000, clicks: 3900, v3: 60000, tp: 9000, leads: 130, paid: 68, off: 4, cons: 21, show: 24, conv: 4, rev: 44000, on: true },
  { code: 'AD205', ad: 'a205', s: 's204', c: 'c103', spend: 52000, impr: 330000, clicks: 5200, v3: 99000, tp: 23000, leads: 190, paid: 121, off: 7, cons: 40, show: 44, conv: 12, rev: 150000, on: true },
  { code: 'AD206', ad: 'a206', s: 's205', c: 'c104', spend: 9000, impr: 90000, clicks: 1300, v3: 18000, tp: 3000, leads: 40, paid: 22, off: 1, cons: 6, show: 7, conv: 0, rev: 0, on: false },
  { code: 'AD207', ad: 'a207', s: 's206', c: 'c105', spend: 4200, impr: 50000, clicks: 700, v3: 9000, tp: 1500, leads: 22, paid: 12, off: 1, cons: 4, show: 4, conv: 1, rev: 12000, on: true },
  { code: 'AD208', ad: 'a208', s: 's207', c: 'c106', spend: 2600, impr: 21000, clicks: 240, v3: 3200, tp: 400, leads: 0, paid: 0, off: 0, cons: 0, show: 0, conv: 0, rev: 0, on: false },
]
const nameOfAd = (id) => Object.values(META_ADS).flat().find((a) => a.id === id)?.name || id
const nameOfCamp = (id) => CAMPAIGNS.find((c) => c.id === id)?.name || id
const nameOfAdset = (id) => Object.values(ADSETS).flat().find((a) => a.id === id)?.name || id
function diagnostic({ leads, consultation, conversion, spend, roas, consToConv }) {
  if ((leads || 0) < 5) return 'Watch - Low Volume'
  if (spend != null && spend > 0 && spend < 2000) return 'Too New - Wait'
  if ((conversion || 0) === 0) return 'No Conversions Yet'
  if (consToConv != null && consToConv >= 0.5 && (conversion || 0) >= 2) return 'Strong Creative'
  if (roas != null && roas >= 4) return 'Healthy'
  if (roas != null && roas >= 2) return 'Decent'
  return 'Watch'
}
const rollup = (rows, extra) => {
  const t = rows.reduce((a, r) => ({
    spend: a.spend + r.spend, impressions: a.impressions + r.impressions, v3: a.v3 + r.video3s, tp: a.tp + r.thruplay,
    leads: a.leads + r.leads, onlinePaid: a.onlinePaid + r.onlinePaid, offlinePaid: a.offlinePaid + r.offlinePaid,
    paid: a.paid + r.paid, consultation: a.consultation + r.consultation, converted: a.converted + r.converted,
    showup: a.showup + r.showup, revenue: a.revenue + r.revenue,
  }), { spend: 0, impressions: 0, v3: 0, tp: 0, leads: 0, onlinePaid: 0, offlinePaid: 0, paid: 0, consultation: 0, converted: 0, showup: 0, revenue: 0 })
  const roas = t.spend > 0 ? t.revenue / t.spend : null
  const consToConv = t.consultation ? t.converted / t.consultation : null
  return {
    ...extra, spend: t.spend, adCount: rows.length, leads: t.leads, onlinePaid: t.onlinePaid, offlinePaid: t.offlinePaid,
    paid: t.paid, consultation: t.consultation, converted: t.converted, showup: t.showup, revenue: t.revenue,
    cpl: t.paid ? t.spend / t.paid : null, roas, consToConv,
    paySuccessToConv: t.paid ? t.converted / t.paid : null, leadToCons: t.leads ? t.consultation / t.leads : null,
    diagnostic: diagnostic({ leads: t.leads, consultation: t.consultation, conversion: t.converted, spend: t.spend, roas, consToConv }),
    hook: t.impressions ? (t.v3 / t.impressions) * 100 : null, hold: t.v3 ? (t.tp / t.v3) * 100 : null,
  }
}
function adsReport({ query }) {
  const k = (spanDays(query) / 30) * shareOf(query?.funnel)
  const r = (v) => Math.round(v * k)
  const ads = AD_MONTH.map((a) => {
    const spend = r(a.spend); const leads = r(a.leads); const paid = r(a.paid)
    const consultation = r(a.cons); const converted = r(a.conv); const revenue = r(a.rev)
    const roas = spend > 0 ? revenue / spend : null
    const consToConv = consultation ? converted / consultation : null
    return {
      code: a.code, adId: a.ad, name: nameOfAd(a.ad), campaignId: a.c, campaignName: nameOfCamp(a.c),
      adsetId: a.s, adsetName: nameOfAdset(a.s), spend, impressions: r(a.impr), clicks: r(a.clicks),
      video3s: r(a.v3), thruplay: r(a.tp), leads, onlinePaid: paid, offlinePaid: r(a.off), paid,
      consultation, converted, showup: r(a.show), revenue, cpl: paid ? spend / paid : null, roas,
      consToConv, paySuccessToConv: paid ? converted / paid : null, leadToCons: leads ? consultation / leads : null,
      diagnostic: diagnostic({ leads, consultation, conversion: converted, spend, roas, consToConv }),
      hook: a.impr ? (a.v3 / a.impr) * 100 : null, hold: a.v3 ? (a.tp / a.v3) * 100 : null, active: a.on,
    }
  }).sort((x, y) => y.spend - x.spend)
  const group = (key) => {
    const m = new Map()
    for (const a of ads) { const g = a[key]; if (!m.has(g)) m.set(g, []); m.get(g).push(a) }
    return m
  }
  const campaigns = [...group('campaignId')].map(([id, rows]) => rollup(rows, { campaignId: id, name: nameOfCamp(id) })).sort((x, y) => y.spend - x.spend)
  const adsets = [...group('adsetId')].map(([id, rows]) => rollup(rows, { adsetId: id, name: nameOfAdset(id), campaignName: rows[0].campaignName })).sort((x, y) => y.spend - x.spend)
  const u = { leads: r(80), onlinePaid: r(41), offlinePaid: r(6), paid: r(41), consultation: r(12), converted: r(4), showup: r(13) }
  const untracked = { ...u, consToConv: u.consultation ? u.converted / u.consultation : null, paySuccessToConv: u.paid ? u.converted / u.paid : null, leadToCons: u.leads ? u.consultation / u.leads : null }
  return { ads, campaigns, adsets, untracked, totals: { spend: ads.reduce((s, a) => s + a.spend, 0) }, scoped: campaigns.length }
}
// The top of the Analytics page, rebuilt from the same per-ad numbers so the
// funnel, the KPI cards and the table always agree.
function marketingDashboard({ query }) {
  const rep = adsReport({ query })
  let ads = rep.ads
  const camps = csv(query?.campaign); const codes = csv(query?.adCode)
  if (camps.length) ads = ads.filter((a) => camps.includes(a.campaignId))
  if (codes.length) ads = ads.filter((a) => codes.includes(a.code))
  const scoped = camps.length || codes.length
  const sum = (f) => ads.reduce((s, a) => s + (Number(a[f]) || 0), 0)
  const u = scoped ? { leads: 0, paid: 0, offlinePaid: 0, consultation: 0, converted: 0 } : rep.untracked
  const leads = sum('leads') + u.leads
  const online = sum('paid') + u.paid
  const manual = sum('offlinePaid') + u.offlinePaid
  const conversions = sum('converted') + u.converted
  const consult = sum('consultation') + u.consultation
  const spend = sum('spend')
  const impressions = sum('impressions'); const clicks = sum('clicks')
  // Payment-state pill: the funnel card narrows to that payment state.
  const pay = query?.pay || ''
  const payFailed = Math.round(leads * 0.14); const orderCreated = Math.max(0, leads - online - payFailed)
  const k = pay === 'paySuccess' ? online / (leads || 1) : pay === 'payFailed' ? payFailed / (leads || 1) : pay === 'orderCreated' ? orderCreated / (leads || 1) : 1
  const kl = (v) => Math.round(v * k)
  return {
    leads: kl(leads), onlineOrders: online, offlineOrders: manual, cpl: online ? spend / online : null,
    meta: { spend, impressions, clicks, linkClicks: Math.round(clicks * 0.82), landingPageViews: Math.round(clicks * 0.6), reach: Math.round(impressions * 0.42), daily: [] },
    metaError: null,
    cards: {
      revenue: sum('revenue') + (scoped ? 0 : Math.round(u.converted * 11000)), conversions: pay && pay !== 'paySuccess' ? 0 : conversions,
      consultDone: kl(consult), apptFixed: kl(Math.round(consult * 1.6)),
      manualPaid: manual, paySuccess: online, paidOrders: online, payFailed, orderCreated, untouched24h: Math.round(leads * 0.02),
    },
    visits: { totalLeads: kl(leads), paySuccess: pay && pay !== 'paySuccess' ? 0 : online, payFailed: pay && pay !== 'payFailed' ? 0 : payFailed, orderCreated: pay && pay !== 'orderCreated' ? 0 : orderCreated + manual },
  }
}

const ROUTES = [
  // Ad Script
  { method: 'GET', path: /^\/ads$/, data: () => ({ ads: ADS }) },
  { method: 'POST', path: /^\/ads$/, data: saveAd },
  { method: 'DELETE', path: /^\/ads\/[^/]+$/, data: () => ({ ok: true, ads: ADS }) },
  { method: 'GET', path: /^\/ad-taxonomy$/, data: { taxonomy: TAXONOMY } },
  { method: 'POST', path: /^\/ad-taxonomy$/, data: ({ body }) => ({ ok: true, taxonomy: body?.taxonomy || TAXONOMY }) },
  { method: 'GET', path: /^\/meta-pages$/, data: { pages: PAGES } },
  { method: 'GET', path: /^\/meta-campaigns$/, data: { campaigns: CAMPAIGNS } },
  { method: 'GET', path: /^\/meta-adsets$/, data: ({ query }) => ({ adsets: ADSETS[query?.campaignId] || [] }) },
  { method: 'GET', path: /^\/meta-ads-list$/, data: ({ query }) => ({ ads: META_ADS[query?.adsetId] || [] }) },
  // Meta Campaigns
  { method: 'GET', path: /^\/running-campaigns$/, data: { campaigns: RUNNING } },
  { method: 'POST', path: /^\/running-campaigns$/, data: { ok: true } },
  // Comparing
  { method: 'GET', path: /^\/funnel-comparison$/, data: funnelComparison },
  { method: 'GET', path: /^\/dashboard-leads$/, data: leadsFor },
  // Analytics
  { method: 'GET', path: /^\/marketing-dashboard$/, data: marketingDashboard },
  { method: 'GET', path: /^\/meta-ads-report$/, data: adsReport },
  { method: 'GET', path: /^\/ad-leads$/, data: leadsFor },
  { method: 'GET', path: /^\/meta-ad-names/, data: { names: {} } },
  { method: 'GET', path: /^\/funnels$/, data: { funnels: [] } },
]

export default (!SCREEN || MY_SCREENS.includes(SCREEN)) ? ROUTES : []
