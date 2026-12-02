// RB Module → VSL Funnel: the maths behind the page.
//
// The rows come LIVE from GET /rb-vsl (admin-backend/src/routes/rb-vsl.js): one
// row per ad per day, the lead cohort dated by registration day (IST). This file
// only sums them and derives every rate from the sums (never an average of
// rates), so cards, meters, the table, its totals and the CSV always agree.
// The formulas are the RB design's own; the stage rules behind the counts are
// the app's (see rb-vsl.js). The guide demo serves the same shape from
// guide/live/fixtures/rb.js.

export const SUM_KEYS = [
  'spend', 'impressions', 'clicks', 'squeeze', 'leads', 'vsl', 'paid',
  'freeEligible', 'freeBooked', 'paidBooked', 'freeAttended', 'paidAttended',
  'freeSales', 'paidSales', 'l2Collected', 'refunds', 'refundAmount', 'cancellations',
  'plays3', 'thruplays', 'vslStarts', 'vslHalf', 'vslComplete', 'bookingFees',
]
// The app doesn't track these yet: the endpoint sends null and the page shows
// "—" with a "Not tracked yet" note (the user's call, 2026-11-19).
export const NOT_TRACKED = ['vsl', 'vslStarts', 'vslHalf', 'vslComplete', 'vslHalfRate', 'vslCompleteRate', 'refunds', 'refundAmount', 'cancellations']

const num = (v) => typeof v === 'number' && Number.isFinite(v)
// ROAS rule (the user's call, 2026-11-23 — replaces the ₹32,000 ÷ spend rule of
// 2026-11-20): every L2 sale (L2 or L1 & L2) is valued at ₹29,000 — not the coach's
// Paid amount, which is often an EMI part — and the ₹199 tripwire money the paid
// leads brought in is taken off the spend first:
//   ROAS = (L2 sales × ₹29,000) ÷ (ad spend − paid leads × ₹199)
export const L2_SALE_PRICE = 29000
export const TRIPWIRE_PRICE = 199
export const fraction = (n, d) => (num(n) && num(d) && d > 0 ? n / d : null)
export const percent = (n, d) => { const v = fraction(n, d); return v === null ? null : v * 100 }
const iso = (d) => d.toISOString().slice(0, 10)
export const addDays = (date, amount) => {
  const v = new Date(`${date}T12:00:00Z`)
  v.setUTCDate(v.getUTCDate() + amount)
  return iso(v)
}
export const daysInMonth = (ym) => new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)), 0)).getUTCDate()
// Today's date in IST (the app's calendar everywhere).
export const todayIst = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date())

export function aggregate(rows) {
  const v = {}
  for (const k of SUM_KEYS) {
    let any = false; let s = 0
    for (const r of rows) if (num(r[k])) { any = true; s += r[k] }
    // A field nobody tracks stays null ("—"); a tracked one with no rows is 0.
    v[k] = !any && NOT_TRACKED.includes(k) ? null : s
  }
  v.free = v.leads - v.paid
  v.booked = v.freeBooked + v.paidBooked
  v.attended = v.freeAttended + v.paidAttended
  v.sales = v.freeSales + v.paidSales
  v.netCollected = v.l2Collected - (v.refundAmount || 0)
  v.ctr = percent(v.clicks, v.impressions)
  v.cpc = fraction(v.spend, v.clicks)
  const perImpression = fraction(v.spend, v.impressions)
  v.cpm = perImpression === null ? null : perImpression * 1000
  v.captureRate = percent(v.leads, v.squeeze)
  v.freeCpl = fraction(v.spend, v.free)
  v.paidCpl = fraction(v.spend, v.paid)
  v.totalCpl = fraction(v.spend, v.leads)
  v.freePaidRate = percent(v.paid, v.leads)
  v.bookingRate = percent(v.booked, v.freeEligible + v.paid)
  v.attendRate = percent(v.attended, v.booked)
  v.closeRate = percent(v.sales, v.attended)
  v.cac = fraction(v.spend, v.sales)
  v.roasRevenue = v.sales * L2_SALE_PRICE
  v.tripwire = (v.paid || 0) * TRIPWIRE_PRICE
  v.netSpend = num(v.spend) ? v.spend - v.tripwire : null
  // Nothing left to divide by (the ₹199s paid for all the spend) → no ROAS, not infinity.
  v.roas = fraction(v.roasRevenue, v.netSpend)
  v.hookRate = percent(v.plays3, v.impressions)
  v.holdRate = percent(v.thruplays, v.plays3)
  v.vslHalfRate = percent(v.vslHalf, v.vslStarts)
  v.vslCompleteRate = percent(v.vslComplete, v.vslStarts)
  return v
}

// Budget / L2-goal pace: expected = target × share of the month gone; 5% allowance.
export function monthlyProgress(actual, target, elapsed, kind) {
  const expected = target * elapsed
  let tone = 'green'
  let label = 'On track'
  if (kind === 'budget') {
    if (actual > target) { tone = 'red'; label = 'Over budget' }
    else if (actual > expected * 1.05) { tone = 'red'; label = 'Above planned pace' }
    else if (actual < expected * 0.95) { tone = 'amber'; label = 'Below planned pace' }
    else label = 'On planned pace'
  } else if (actual >= target) label = 'Target reached'
  else if (actual < expected * 0.95) { tone = 'amber'; label = 'Behind pace' }
  else if (actual > expected * 1.05) label = 'Ahead of pace'
  return { actual, target, expected, progress: actual / target * 100, difference: actual - expected, projection: elapsed > 0 ? actual / elapsed : 0, tone, label }
}

// The endpoint's answer → what the page reads.
export function makeDataset(resp) {
  const records = Array.isArray(resp?.records) ? resp.records : []
  const ads = Array.isArray(resp?.ads) ? resp.ads : []
  const asOf = resp?.asOf || todayIst()
  const select = (range, adId) => records.filter((r) => (!range.start || r.date >= range.start) && (!range.end || r.date <= range.end) && (!adId || r.adId === adId))
  return {
    asOf, ads, records, select,
    firstDate: records.length ? records[0].date : asOf,
    totals: (range) => aggregate(select(range)),
    adRows: (range) => ads.map((ad) => ({
      ...ad, ...aggregate(select(range, ad.id)),
      ...(ad.format !== 'Video' ? { hookRate: null, holdRate: null, plays3: null, thruplays: null } : {}),
    })),
  }
}
