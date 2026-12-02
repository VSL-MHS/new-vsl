// TEST FIXTURE — verbatim copy of Mhs-nadi backend/src/vsl/aggregate.js (branch staging @ 9dd0107).
// Used only by test/nadi.test.js to prove /api/nadi/v1 returns the same numbers
// as NADI's own overview(). Do not import from application code.
// -----------------------------------------------------------------------------
// VSL Production - pure aggregation over the projected table rows pulled by
// routes/vslProduction.js. Everything returned is a count, a rate or a rupee
// total: no phone, name, email or note text ever leaves this file, which is why
// the projectors below drop those columns at fetch time.
//
// Day bucketing is Asia/Kolkata throughout (same convention as vslFunnel.js).
// Definitions follow routes/vslFunnel.js: `paid` and `converted` are separate
// booleans (every converted lead is paid, not the reverse); converted revenue
// is the health-coach-entered paid amount on converted leads; payment revenue
// is the Razorpay payments table, excluding the Rs 1 card-verification pings.
// -----------------------------------------------------------------------------

const IST_MS = 5.5 * 60 * 60 * 1000;
export const istDay = (ts) => {
  if (!ts) return null;
  const t = Date.parse(ts);
  return Number.isNaN(t) ? null : new Date(t + IST_MS).toISOString().slice(0, 10);
};
const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const ratio = (a, b) => (b > 0 ? a / b : null);
const tally = (rows, keyOf) => {
  const m = {};
  for (const r of rows) { const k = keyOf(r); m[k] = (m[k] || 0) + 1; }
  return Object.entries(m).sort((a, b) => b[1] - a[1]);
};

// Row projectors: the ONLY place columns are chosen, so personal data is
// dropped before anything is cached.
export const projectLead = (r) => {
  let hc = r.hc_data;
  if (typeof hc === 'string') { try { hc = JSON.parse(hc); } catch { hc = null; } }
  return {
    day: istDay(r.registered_at),
    registeredAt: r.registered_at,
    source: r.source || 'Unknown',
    utmCampaign: r.utm_campaign || '(none)',
    isTest: r.source === 'test' || r.batch_code === 'TEST',
    hit25: !!r.hit_25, hit8: !!r.hit_8min, hit15: !!r.hit_15min, finished: !!r.finished,
    form2: !!r.form2_submitted, paid: !!r.paid, converted: !!r.converted,
    refunded: !!r.refunded_at,
    assignedTo: r.assigned_user_id == null ? null : String(r.assigned_user_id),
    convertedAmount: r.converted ? num(hc?.paid_amount) : 0,
    // Coach-recorded enrollment (CEO dashboard VSL - L2 row): the lead is
    // flagged converted OR the health coach set hc_data.status = 'paid'. Many
    // paid leads never get the `converted` flag, so the flag alone undercounts.
    enrolled: !!r.converted || String(hc?.status || '').trim().toLowerCase() === 'paid',
    enrolledAmount: moneyLoose(hc?.paid_amount),
    enrolledDay: hcDay(hc?.payment_date) || hcDay(hc?.converted_date),
  };
};

// Coach-typed amounts are free text ("29000", "₹29,168") - strip to a number.
function moneyLoose(v) { const n = Number(String(v ?? '').replace(/[^0-9.]/g, '')); return Number.isFinite(n) ? n : 0; }

// Coach-typed dates come in two shapes: ISO ("2026-06-29", "2026-06-29T00:00:00+05:30")
// and free text ("27 Aug 2026"). Returns an IST YYYY-MM-DD day or null.
const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
function hcDay(v) {
  const s = String(v ?? '').trim();
  if (!s) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  if (/^\d{4}-\d{2}-\d{2}T/.test(s)) return istDay(s);
  // "27 Aug 2026", "27 Aug 2026, 06:55 PM" (coach-typed local/IST time; the day is what counts)
  const m = s.match(/^(\d{1,2})\s*[-/ ]?\s*([A-Za-z]{3})[A-Za-z]*\.?,?\s*[-/ ]?\s*(\d{4})?(?:\s*,?\s*\d{1,2}:\d{2}.*)?$/);
  if (!m || !MONTHS[m[2].toLowerCase()]) return null;
  const year = m[3] || String(new Date().getFullYear());
  return `${year}-${String(MONTHS[m[2].toLowerCase()]).padStart(2, '0')}-${m[1].padStart(2, '0')}`;
}
export const projectPayment = (r) => ({ day: istDay(r.created_at), amount: num(r.amount) });
export const projectCall = (r) => ({
  day: istDay(r.created_at),
  caller: r.caller_id == null ? null : String(r.caller_id),
  status: r.status || 'unknown',
  answered: !!r.customer_answered_at,
  secs: num(r.duration_secs),
});
export const projectNote = (r) => ({
  day: istDay(r.created_at),
  caller: r.caller_id == null ? null : String(r.caller_id),
  outcome: r.outcome || 'unknown',
});
export const projectAd = (r) => ({
  day: istDay(r.day),
  campaign: r.campaign_name || '(unnamed)',
  spend: num(r.spend),
  impressions: num(r.impressions),
  clicks: num(r.clicks),
  lpv: num(r.landing_page_views),
});
export const projectUser = (r) => ({ id: String(r.id), name: r.name || `User ${r.id}`, role: r.role || '' });

export function overview({ leads, payments, calls, notes, ads, users }, { from, to } = {}) {
  const inWin = (d) => d && (!from || d >= from) && (!to || d <= to);
  const L = leads.filter((l) => !l.isTest && inWin(l.day));
  const P = payments.filter((p) => inWin(p.day) && p.amount > 1);
  const C = calls.filter((c) => inWin(c.day));
  const N = notes.filter((n) => inWin(n.day));
  const A = ads.filter((a) => inWin(a.day));

  const count = (f) => L.reduce((n, l) => n + (f(l) ? 1 : 0), 0);
  const sum = (rows, f) => rows.reduce((s, r) => s + f(r), 0);
  const metaLeads = count((l) => l.source === 'meta');
  const spend = sum(A, (a) => a.spend);
  const paid = count((l) => l.paid);
  // Converted / revenue = leads the health coach recorded as paid (converted flag
  // OR hc_data.status = 'paid', with an amount > 0), by the coach's payment day -
  // the same rule as the CEO dashboard (vsl/live.js vslMatrixTotals).
  const E = leads.filter((l) => !l.isTest && l.enrolled && l.enrolledAmount > 0 && inWin(l.enrolledDay));
  const converted = E.length;
  const convertedRevenue = sum(E, (l) => l.enrolledAmount);
  const paymentRevenue = sum(P, (p) => p.amount);

  const totals = {
    leads: L.length, metaLeads, paid, converted,
    refunded: count((l) => l.refunded), finished: count((l) => l.finished), form2: count((l) => l.form2),
    paidRate: ratio(paid, L.length), convertedRate: ratio(converted, L.length), paidToConverted: ratio(converted, paid),
    paymentCount: P.length, paymentRevenue, convertedRevenue,
    spend, impressions: sum(A, (a) => a.impressions), clicks: sum(A, (a) => a.clicks),
    cpl: ratio(spend, metaLeads), costPerPaid: ratio(spend, paid), costPerConversion: ratio(spend, converted),
    roas: ratio(convertedRevenue, spend),
  };

  const funnel = [
    { stage: 'Registered', count: L.length },
    { stage: 'Watched 25%', count: count((l) => l.hit25) },
    { stage: 'Watched 8 min', count: count((l) => l.hit8) },
    { stage: 'Watched 15 min', count: count((l) => l.hit15) },
    { stage: 'Finished video', count: count((l) => l.finished) },
    { stage: 'Paid', count: paid },
    { stage: 'Converted', count: converted },
  ];

  const days = new Map();
  const dayRow = (d) => {
    if (!days.has(d)) days.set(d, { day: d, leads: 0, paid: 0, converted: 0, spend: 0, paymentRevenue: 0 });
    return days.get(d);
  };
  for (const l of L) { const r = dayRow(l.day); r.leads += 1; if (l.paid) r.paid += 1; }
  for (const l of E) dayRow(l.enrolledDay).converted += 1;
  for (const a of A) dayRow(a.day).spend += a.spend;
  for (const p of P) dayRow(p.day).paymentRevenue += p.amount;
  const daily = [...days.values()].sort((a, b) => (a.day < b.day ? -1 : 1));

  const groupLeads = (keyOf, label) => {
    const m = new Map();
    const entry = (k) => {
      if (!m.has(k)) m.set(k, { [label]: k, leads: 0, paid: 0, converted: 0 });
      return m.get(k);
    };
    for (const l of L) { const e = entry(keyOf(l)); e.leads += 1; if (l.paid) e.paid += 1; }
    for (const l of E) entry(keyOf(l)).converted += 1;
    return [...m.values()].sort((a, b) => b.leads - a.leads || b.converted - a.converted);
  };
  const bySource = groupLeads((l) => l.source, 'source');
  const byUtmCampaign = groupLeads((l) => l.utmCampaign, 'campaign').slice(0, 15);

  const camp = new Map();
  for (const a of A) {
    if (!camp.has(a.campaign)) camp.set(a.campaign, { campaign: a.campaign, spend: 0, impressions: 0, clicks: 0, landingPageViews: 0 });
    const e = camp.get(a.campaign);
    e.spend += a.spend; e.impressions += a.impressions; e.clicks += a.clicks; e.landingPageViews += a.lpv;
  }
  const adCampaigns = [...camp.values()].sort((a, b) => b.spend - a.spend).slice(0, 20)
    .map((e) => ({ ...e, ctr: ratio(e.clicks, e.impressions) }));

  const answered = C.filter((c) => c.answered).length;
  const callStats = {
    total: C.length, answered, answerRate: ratio(answered, C.length),
    talkMinutes: sum(C, (c) => c.secs) / 60,
    byStatus: tally(C, (c) => c.status).map(([status, n]) => ({ status, count: n })),
    notesByOutcome: tally(N, (n) => n.outcome).map(([outcome, n]) => ({ outcome, count: n })),
  };

  const callers = users.map((u) => {
    const mine = C.filter((c) => c.caller === u.id);
    const assigned = L.filter((l) => l.assignedTo === u.id);
    return {
      name: u.name, role: u.role,
      calls: mine.length, answered: mine.filter((c) => c.answered).length,
      talkMinutes: sum(mine, (c) => c.secs) / 60,
      notes: N.filter((n) => n.caller === u.id).length,
      assignedLeads: assigned.length, converted: E.filter((l) => l.assignedTo === u.id).length,
    };
  }).filter((r) => r.calls || r.notes || r.assignedLeads).sort((a, b) => b.calls - a.calls);

  const latestLeadAt = leads.reduce((m, l) => (l.registeredAt && l.registeredAt > m ? l.registeredAt : m), '');
  return {
    window: { from: from || null, to: to || null },
    totals, funnel, daily, bySource, byUtmCampaign, adCampaigns, calls: callStats, callers,
    latestLeadAt: latestLeadAt || null,
  };
}
