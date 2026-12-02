// Guide demo: RB Module → VSL Funnel (GET /rb-vsl). Made-up numbers in the exact
// shape of the live endpoint (admin-backend/src/routes/rb-vsl.js): one row per ad
// per day. This is the RB design's own sample generator (16 ads; month-to-date
// ₹10L spend, 5,000 leads = 3,000 free + 2,000 paid), dated to today so it
// never goes stale. Fields the app doesn't track come back null, like live.
// [name, angle, creator, format, booking fee, month spend, month leads, month paid, cpm/5, click rate, close rate]
const SPECS = [
  ['Morning sugar explained', 'Dr Prabha', 'Arun', 'Video', 199, 100000, 600, 300, 175, 0.028, 0.38],
  ['A student’s everyday routine', 'Student story', 'Meena', 'Video', 199, 100000, 500, 250, 185, 0.025, 0.36],
  ['Build a balanced plate', 'Dr Prabha', 'Kavin', 'Video', 199, 100000, 500, 250, 160, 0.031, 0.31],
  ['Make your next meal simpler', 'Food education', 'Arun', 'Image', 50, 75000, 450, 200, 145, 0.034, 0.24],
  ['The afternoon energy dip', 'Reel', 'Meena', 'Video', 199, 75000, 400, 150, 180, 0.025, 0.29],
  ['A routine that fits work', 'Student story', 'Kavin', 'Video', 199, 75000, 350, 150, 200, 0.023, 0.33],
  ['Five minutes after a meal', 'Dr Prabha', 'Arun', 'Video', 199, 75000, 350, 150, 165, 0.029, 0.30],
  ['What is in your lunch box?', 'Food education', 'Meena', 'Image', 50, 50000, 300, 100, 140, 0.037, 0.18],
  ['Meet your consultation team', 'Team introduction', 'Kavin', 'Video', 199, 50000, 250, 100, 195, 0.019, 0.26],
  ['Small changes, daily practice', 'Reel', 'Arun', 'Video', 50, 50000, 250, 75, 155, 0.033, 0.21],
  ['Your questions about food', 'Dr Prabha', 'Meena', 'Video', 199, 50000, 250, 75, 170, 0.027, 0.34],
  ['Understand the next step', 'Consultation invitation', 'Kavin', 'Image', 199, 50000, 250, 50, 215, 0.016, 0.10],
  ['A simple weekly meal plan', 'Food education', 'Arun', 'Video', 199, 50000, 200, 50, 175, 0.026, 0.28],
  ['A student’s family support', 'Student story', 'Meena', 'Video', 199, 50000, 150, 50, 205, 0.022, 0.30],
  ['Quick food quiz', 'Reel', 'Kavin', 'Video', 50, 25000, 100, 25, 130, 0.041, 0.035],
  ['Consultation poster test', 'Consultation invitation', 'Meena', 'Image', 199, 25000, 100, 25, 230, 0.012, 0],
]
const HOOKS = [
  'What does your everyday food routine look like?',
  'One student shares how they built a daily routine.',
  'Can a simple plate help you plan your next meal?',
  'Here is a food question we hear every week.',
]

const ADS = SPECS.map((s, i) => ({
  id: String(82001 + i), name: s[0], angle: s[1], creator: s[2], format: s[3], fee: s[4],
  monthSpend: s[5], monthLeads: s[6], monthPaid: s[7], cpm: s[8] * 5, clickRate: s[9], close: s[10],
  campaign: 'Diabetes VSL · Demo', adSet: ['VSL · Education', 'VSL · Student Stories', 'VSL · Reels'][i % 3],
  duration: s[3] === 'Video' ? [32, 47, 25, 54, 38][i % 5] : null,
  hook: HOOKS[i % 4],
}))

const iso = (d) => d.toISOString().slice(0, 10)
const addDays = (date, amount) => {
  const v = new Date(`${date}T12:00:00Z`)
  v.setUTCDate(v.getUTCDate() + amount)
  return iso(v)
}
const daysInMonth = (ym) => new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)), 0)).getUTCDate()
// Today's date in IST (the app's calendar everywhere).
const demoPoster = (a) => `data:image/svg+xml;utf8,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="540" height="680" viewBox="0 0 540 680"><rect width="540" height="680" fill="#eef1f8"/><rect x="40" y="40" width="460" height="600" rx="28" fill="#ffffff" stroke="#d9deea"/><text x="270" y="300" font-family="Arial" font-size="40" font-weight="700" fill="#1b1530" text-anchor="middle">AD${a.id}</text><text x="270" y="360" font-family="Arial" font-size="24" fill="#6b6785" text-anchor="middle">${a.format} creative (demo)</text></svg>`)}`
const todayIst = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date())
const randomUnit = (seed, salt) => { const v = Math.sin(seed * 19.23 + salt * 73.91) * 7183.173; return v - Math.floor(v) }

function buildRecords(asOf, firstDay) {
  const records = []
  const asOfMonth = asOf.slice(0, 7)
  const asOfDay = Number(asOf.slice(8))
  for (let date = firstDay, day = 0; date <= asOf; date = addDays(date, 1), day++) {
    const dayInMonth = Number(date.slice(8))
    const periodDays = date.slice(0, 7) === asOfMonth ? asOfDay : daysInMonth(date.slice(0, 7))
    // Integer daily shares that add up exactly to each ad's month figure.
    const portion = (total) => Math.floor(total * dayInMonth / periodDays) - Math.floor(total * (dayInMonth - 1) / periodDays)
    const age = Math.round((new Date(`${asOf}T12:00:00Z`) - new Date(`${date}T12:00:00Z`)) / 86400000)
    for (const [i, ad] of ADS.entries()) {
      const seed = day * 29 + i + 3
      const spend = portion(ad.monthSpend)
      const leads = portion(ad.monthLeads)
      const paid = portion(ad.monthPaid)
      const free = leads - paid
      const impressions = Math.round(spend / ad.cpm * 1000)
      const clicks = Math.round(impressions * ad.clickRate * (0.91 + randomUnit(seed, 2) * 0.18))
      const squeeze = Math.round(clicks * (0.76 + randomUnit(seed, 3) * 0.14))
      const vsl = Math.min(leads, Math.round(leads * (0.76 + randomUnit(seed, 4) * 0.15)))
      // Recent days are still moving through the funnel.
      const bookingProgress = age === 0 ? 0.45 : age === 1 ? 0.8 : 1
      const attendanceProgress = age === 0 ? 0.12 : age === 1 ? 0.55 : age === 2 ? 0.84 : 1
      const saleProgress = Math.min(1, age / 5)
      const freeEligible = Math.round(free * 0.5)
      const freeBooked = Math.round(freeEligible * (0.31 + randomUnit(seed, 5) * 0.12) * bookingProgress)
      const paidBooked = Math.round(paid * (0.73 + randomUnit(seed, 6) * 0.12) * bookingProgress)
      const freeAttended = Math.min(freeBooked, Math.round(freeBooked * (0.58 + randomUnit(seed, 7) * 0.16) * attendanceProgress))
      const paidAttended = Math.min(paidBooked, Math.round(paidBooked * (0.70 + randomUnit(seed, 8) * 0.17) * attendanceProgress))
      const salesFactor = 0.78 + randomUnit(seed, 9) * 0.44
      const freeSales = Math.min(freeAttended, Math.round(freeAttended * ad.close * 0.86 * salesFactor * saleProgress))
      const paidSales = Math.min(paidAttended, Math.round(paidAttended * ad.close * salesFactor * saleProgress))
      const sales = freeSales + paidSales
      const refunds = age >= 10 && sales > 0 && randomUnit(seed, 10) > 0.87 ? 1 : 0
      const refundAmount = refunds * (randomUnit(seed, 11) > 0.5 ? 29000 : 14500)
      const plays3 = ad.format === 'Video' ? Math.round(impressions * (0.20 + (i % 5) * 0.05 + randomUnit(seed, 12) * 0.04)) : 0
      const vslStarts = Math.round(vsl * 0.88)
      records.push({
        adId: ad.id, date, spend, impressions, clicks, squeeze, leads, free, vsl, paid,
        freeEligible, freeBooked, paidBooked, freeAttended, paidAttended, freeSales, paidSales,
        l2Collected: sales * 29000, refunds, refundAmount, cancellations: refunds && refundAmount === 29000 ? 1 : 0,
        plays3, thruplays: Math.round(plays3 * (0.24 + (i % 4) * 0.065 + randomUnit(seed, 13) * 0.04)), vslStarts,
        vslHalf: Math.round(vslStarts * (0.39 + (i % 4) * 0.055)),
        vslComplete: Math.round(vslStarts * (0.16 + (i % 4) * 0.04)),
        bookingFees: paid * ad.fee,
        // the app does not track these, so the live endpoint sends null
        vsl: null, vslStarts: null, vslHalf: null, vslComplete: null, refunds: null, refundAmount: null, cancellations: null,
      })
    }
  }
  return records
}


export function rbSample(query = {}) {
  const asOf = todayIst()
  const month = asOf.slice(0, 7)
  const prev = addDays(`${month}-01`, -1).slice(0, 7)
  const first = [`${prev}-01`, addDays(asOf, -29)].sort()[0]
  const from = /^\d{4}-\d{2}-\d{2}$/.test(query.from || '') ? query.from : null
  const to = /^\d{4}-\d{2}-\d{2}$/.test(query.to || '') ? query.to : null
  const records = buildRecords(asOf, first)
    .filter((r) => (!from || r.date >= from) && (!to || r.date <= to))
    .map((r) => ({ ...r, freeEligible: r.leads - r.paid }))
  const ads = ADS.map((a) => ({ id: a.id, name: a.name, campaign: a.campaign, adSet: a.adSet, format: a.format, fee: a.fee,
    creator: a.creator, angle: a.angle, duration: a.duration,
    // Demo creative: a plain still image (no real video in the demo — the play
    // pop-up falls back to this image, as it does live when Meta has no source).
    metaAdId: `demo${a.id}`, image: demoPoster(a) }))
  return { asOf, from, to, ads, records }
}
