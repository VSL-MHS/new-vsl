/* ==========================================================================
   WHY — what changed, and which part of the machine changed it

   Every other screen in this app reports a STATE: how many leads, what they
   cost, which ad is winning. None of them answers the question that actually
   gets asked at ten in the morning — "yesterday I had more by now, what is
   wrong today" — because a state cannot answer it. That question is about a
   DIFFERENCE, and a difference needs two things this app has and has never
   put together: the clock time on every lead, and spend broken down far
   enough to say where the money went.

   THE TWO QUESTIONS, AND WHY THEY ARE DIFFERENT

   "Leads are slow" is a question about today against the shape of a normal
   day. Leads do not arrive evenly — a flat target of 24 says ten by ten in
   the morning, and the real account has never once delivered that — so today
   is compared against the same clock time on the days before it, and against
   the whole spread of those days, not their average. Nine by half ten is
   only a problem if nine is outside what the last week did by half ten.

   "CPL is up" is a question about arithmetic, and it has exactly one honest
   answer. Cost per payment is a product of four fractions:

       spend    impressions    clicks     leads
       ------ × ----------- × ------ × ------- = cost per payment
       impr        clicks      leads      paid

   Every one of them makes the cost go UP when it goes up, and their logs
   add, so a rise can be split across them exactly — no weighting to argue
   with, no residual left over. And each one points somewhere different:
   the auction, the creative, the landing page, the checkout. That is the
   difference between "CPL is up 38%" and "CPL is up 38%, and 31 of those
   38 points are people no longer clicking" — one is a fact, the other is a
   morning's work.

   NOTHING HERE GUESSES. Every figure on the page is arithmetic on rows the
   app already holds, and each finding carries the numbers it came from, so
   a conclusion can be checked rather than believed.
   ========================================================================== */

import { addDays, dateOf } from "./daterange.js";

/* -------------------------------------------------------------------------
   THE CLOCK ON A LEAD

   The sheet writes the time as "01:40:43 pm" in its own column, and some
   exports fold it into the date as a full timestamp. Both are local wall
   clock — the hour the person actually filled the form in — and neither is
   ever put through a Date, for the same reason the calendar dates are not:
   an eleven-at-night lead in Chennai is a half-five-in-the-evening lead in
   Greenwich, and the whole point here is what your own morning looked like.
   ------------------------------------------------------------------------- */

const CLOCK = /^(\d{1,2}):(\d{2})(?::\d{2})?\s*(?:([ap])\.?\s*m\.?)?$/i;

export function parseClock(value) {
  const m = String(value ?? "").trim().match(CLOCK);
  if (!m) return null;
  let hour = Number(m[1]);
  const min = Number(m[2]);
  const half = (m[3] || "").toLowerCase();
  if (half === "p" && hour < 12) hour += 12;
  if (half === "a" && hour === 12) hour = 0;
  if (hour > 23 || min > 59) return null;
  return hour * 60 + min;
}

// Minutes since midnight, or null when the row simply does not say.
export function minuteOf(row) {
  const fromColumn = parseClock(row?.time);
  if (fromColumn != null) return fromColumn;
  const stamped = String(row?.date ?? "").match(/[T ](\d{1,2}):(\d{2})/);
  if (stamped) {
    const hour = Number(stamped[1]);
    const min = Number(stamped[2]);
    if (hour <= 23 && min <= 59) return hour * 60 + min;
  }
  return null;
}

// The same am/pm the target card uses, because two clocks on one screen
// reading differently is worse than either of them being wrong.
export function clockOf(minute) {
  const m = Math.max(0, Math.min(24 * 60 - 1, Math.round(minute)));
  const hour = Math.floor(m / 60);
  const half = hour < 12 ? "am" : "pm";
  const shown = hour % 12 === 0 ? 12 : hour % 12;
  return `${shown}:${String(m % 60).padStart(2, "0")} ${half}`;
}

export const minuteNow = (now = new Date()) => now.getHours() * 60 + now.getMinutes();

/* -------------------------------------------------------------------------
   TODAY AGAINST THE DAYS BEFORE IT, AT THE SAME MINUTE
   ------------------------------------------------------------------------- */

const isLead = () => true;
const isPaid = (r) => !!r.paid;

/* WHAT COUNTS AS A LEAD ON THE CLOCK.

   A paid lead — somebody whose ₹199 arrived. The card used to count every
   row by default, which put order_created and payment_failed on the same
   line as the payments: 72 "leads" by two o'clock, a figure nobody in the
   business uses and one that moves with checkout traffic rather than with
   money. Results already defines a lead as a payment; the clock now does
   too. Every row is still available to a caller that asks for it by name,
   but nothing on the page does. */
export const COUNTS = {
  leads: { key: "leads", label: "opt-ins", pick: isLead },
  paid: { key: "paid", label: "leads", pick: isPaid },
};

const median = (list) => {
  if (!list.length) return 0;
  const s = [...list].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};

/* How many arrived on `iso` by `minute`.

   Rows with no time cannot be placed in the day and are counted separately
   rather than dropped quietly — if a fifth of the sheet has no time, every
   comparison on this page is running on four fifths of the data and the
   screen has to be able to say so. The same rule applies to every day, so
   the comparison between them stays like for like either way. */
export function countUpTo(rows, iso, minute, pick = isLead) {
  let n = 0;
  let untimed = 0;
  (rows || []).forEach((r) => {
    if (r.iso !== iso || r.convOnly || !pick(r)) return;
    const at = minuteOf(r);
    if (at == null) untimed += 1;
    else if (at <= minute) n += 1;
  });
  return { n, untimed };
}

/* WHICH DAYS TODAY IS BEING JUDGED AGAINST.

   A seven-day median mixes Sundays with Tuesdays, and for a funnel that
   books consultations those are not the same trading day. Judged against a
   week that contains two weekends, every Sunday reads as a bad day and
   every Monday as a good one, for ever, and neither reading is about the
   ads at all.

   So the baseline is the SAME WEEKDAY where there are enough of them —
   this Thursday against the last four Thursdays — and falls back to the
   plain run of days where there are not. Three is the floor: two points
   have no middle, and a median of two is the mean of two.

   Which basis was used is RETURNED, not hidden, because "usually 40 by
   now" means something different if the usually is four Thursdays rather
   than seven days, and the reader is entitled to know which. */
/* How far back the same-weekday baseline looks. Four weeks, not six: an
   account that has grown since then is judged against a smaller version of
   itself, and "usually 10 by now" stops describing the account as it is. */
export const WEEKDAY_WEEKS = 4;

export function baselineDays(rows, { today, days = 7, weeks = WEEKDAY_WEEKS, minSame = 3 } = {}) {
  const ran = (iso) => (rows || []).some((r) => r.iso === iso);

  const sameWeekday = [];
  for (let back = 1; back <= weeks; back += 1) {
    const iso = addDays(today, -7 * back);
    if (ran(iso)) sameWeekday.push(iso);
  }
  if (sameWeekday.length >= minSame) return { basis: "weekday", isos: sameWeekday };

  const run = [];
  for (let back = 1; back <= days; back += 1) {
    const iso = addDays(today, -back);
    if (ran(iso)) run.push(iso);
  }
  return { basis: "days", isos: run, wanted: sameWeekday.length };
}

/* What the baseline is, in words.

   Every sentence that says "usually 40 by now" has to be able to say what
   the usually was measured over, because four Thursdays and seven days are
   different claims and only one of them is about the day you are having. */
export const basisPhrase = (pace) =>
  pace?.basis === "weekday"
    ? `the last ${spell(pace.history.length)} ${pace.weekday}s`
    : `the last ${pace.history.length} days`;

const SPELL = ["no", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];
const spell = (n) => (Number.isInteger(n) && n >= 0 && n <= 10 ? SPELL[n] : String(n));

// The weekday's own name, for the sentence that says what it compared to.
const WEEKDAY = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
export const weekdayOf = (iso) => WEEKDAY[dateOf(iso).getDay()];

/* Today at this minute, against the same minute on each of the days before.

   The MEDIAN and the SPREAD, never the mean. Seven days of an ad account
   contain a Sunday, a day a card was declined all afternoon, and a day
   somebody raised the budget at noon — one of those drags a mean somewhere
   the ordinary day never goes. The spread is the part that decides whether
   today is a problem at all: below the lowest of seven days at this hour is
   a fact, below the average is a coin toss. */
export function pacePoint(rows, { today, minute, days = 7, of = "paid", weeks = WEEKDAY_WEEKS, minSame = 3 } = {}) {
  const counter = COUNTS[of] || COUNTS.paid;
  const now = countUpTo(rows, today, minute, counter.pick);

  const base = baselineDays(rows, { today, days, weeks, minSame });
  const history = base.isos.map((iso) => ({ iso, n: countUpTo(rows, iso, minute, counter.pick).n }));

  const counts = history.map((h) => h.n);
  const mid = median(counts);
  const low = counts.length ? Math.min(...counts) : 0;
  const high = counts.length ? Math.max(...counts) : 0;
  /* Yesterday is yesterday whatever the baseline is. It is the comparison
     people make out loud, and on a weekday basis it is not in the history
     at all — so it is counted on its own rather than taken from the list. */
  const yIso = addDays(today, -1);
  const yesterday = (rows || []).some((r) => r.iso === yIso) ? countUpTo(rows, yIso, minute, counter.pick).n : null;

  let verdict = "unknown";
  if (counts.length) {
    if (now.n < low) verdict = "slowest";
    else if (now.n < mid) verdict = "behind";
    else if (now.n > high) verdict = "best";
    else if (now.n > mid) verdict = "ahead";
    else verdict = "steady";
  }

  return {
    of: counter.key,
    label: counter.label,
    minute,
    today: now.n,
    untimed: now.untimed,
    yesterday,
    history,
    // "Usually 40 by now" means a different thing on four Thursdays than on
    // seven days, and the screen has to be able to say which it meant.
    basis: base.basis,
    weekday: weekdayOf(today),
    median: mid,
    low,
    high,
    gap: Math.round((mid - now.n) * 10) / 10,
    // Against yesterday specifically, because that is the comparison people
    // make out loud even when it is the noisier one.
    vsYesterday: yesterday == null ? null : now.n - yesterday,
    verdict,
  };
}

/* The whole day's shape, cumulative, for today and the days behind it.

   Cumulative rather than per-hour bars: the question is "am I behind", and
   behind is a distance between two running totals. Per-hour bars make you
   add them up in your head to answer it. */
export function curves(rows, { today, days = 7, of = "paid", step = 60, weeks = WEEKDAY_WEEKS, minSame = 3 } = {}) {
  const counter = COUNTS[of] || COUNTS.paid;
  const marks = [];
  for (let m = 0; m <= 24 * 60; m += step) marks.push(m);

  const seriesFor = (iso) => marks.map((m) => countUpTo(rows, iso, m, counter.pick).n);

  /* The SAME days the headline used. A band drawn from seven days under a
     sentence about four Thursdays is two different comparisons on one
     screen, and the eye believes the picture. */
  const base = baselineDays(rows, { today, days, weeks, minSame });
  const past = base.isos.map((iso) => ({ iso, series: seriesFor(iso) }));

  const at = (i) => past.map((p) => p.series[i]);
  /* Yesterday is the day before today, whatever the baseline is. On a
     weekday basis the first day in the list is LAST WEEK's same weekday, and
     drawing that under the name "yesterday" put a different number on the
     chart from the one in the sentence above it. */
  const yIso = addDays(today, -1);
  const ranYesterday = (rows || []).some((r) => r.iso === yIso);
  return {
    marks,
    today: seriesFor(today),
    yesterday: ranYesterday ? seriesFor(yIso) : null,
    median: marks.map((_, i) => median(at(i))),
    low: marks.map((_, i) => (past.length ? Math.min(...at(i)) : 0)),
    high: marks.map((_, i) => (past.length ? Math.max(...at(i)) : 0)),
    // Which day the best line finished on, so the chart can name it.
    best: past.reduce((b, p) => (!b || p.series[p.series.length - 1] > b.total ? { iso: p.iso, total: p.series[p.series.length - 1] } : b), null),
    yesterdayIso: ranYesterday ? yIso : null,
    days: past.length,
    basis: base.basis,
    weekday: weekdayOf(today),
  };
}

/* Where today is heading: what it has now, plus what the usual day still
   brings between this minute and midnight. The usual day's remaining shape,
   not a straight line — most leads arrive in the evening, and a straight
   line from a slow morning would call every day a disaster. Null when there
   is no baseline to borrow the shape from. */
export function projectDay(curve, pace) {
  if (!curve?.days || !pace || pace.minute == null) return null;
  const usualNow = pace.median;
  const points = curve.marks
    .map((m, i) => ({ m, v: pace.today + Math.max(0, curve.median[i] - usualNow) }))
    .filter((p) => p.m > pace.minute);
  const end = pace.today + Math.max(0, curve.median[curve.median.length - 1] - usualNow);
  return { end: Math.round(end), points };
}

/* -------------------------------------------------------------------------
   WHERE THE SHORTFALL IS

   An account-wide number tells you there is a problem and gives you nothing
   to do about it. The same comparison per ad set says which one stopped,
   which is a thing you can go and look at.
   ------------------------------------------------------------------------- */

/* A SET MUST BE RUNNING TO BE BEHIND.

   This listed every ad set the lead history had ever seen, so AS011 —
   paused in Ads Manager, nothing live in it, not a rupee spent in six
   days — sat in a pacing table marked "short by 1". A set that is off
   cannot be short of anything; it is off. Reading it as behind is worse
   than not reading it at all, because a row that says to act is a row
   somebody acts on.

   The status is Meta's own, taken from the ad set read the spend sync
   already does and kept in spend.adsets — so this is not a guess from
   the figures, it is what the account says. A set the sync has never
   seen is kept: no entry is not evidence of being off, and leaving out
   everything unknown would empty the table on an account that has never
   synced. */
export function setPace(rows, data, { today, minute, days = 7, of = "paid", weeks = WEEKDAY_WEEKS, minSame = 3, budgets = null } = {}) {
  const counter = COUNTS[of] || COUNTS.paid;
  const adByNumber = new Map((data?.ads || []).map((a) => [String(a.number).toUpperCase(), a]));
  const setById = new Map((data?.adsets || []).map((s) => [s.id, s]));

  const keyOf = (r) => {
    const ad = r.adNumber ? adByNumber.get(String(r.adNumber).toUpperCase()) : null;
    return ad?.adsetId || "__none__";
  };

  const bucket = new Map();
  const touch = (key) => {
    if (!bucket.has(key)) bucket.set(key, { key, set: setById.get(key) || null, today: 0, history: [] });
    return bucket.get(key);
  };

  (rows || []).forEach((r) => {
    if (r.convOnly || !counter.pick(r)) return;
    const at = minuteOf(r);
    if (at == null || at > minute) return;
    if (r.iso === today) touch(keyOf(r)).today += 1;
  });

  const base = baselineDays(rows, { today, days, weeks, minSame });
  for (const iso of base.isos) {
    const perSet = new Map();
    (rows || []).forEach((r) => {
      if (r.iso !== iso || r.convOnly || !counter.pick(r)) return;
      const at = minuteOf(r);
      if (at == null || at > minute) return;
      perSet.set(keyOf(r), (perSet.get(keyOf(r)) || 0) + 1);
    });
    // Every set that ran on that day, including the ones that brought
    // nothing: a zero is evidence, and leaving it out would quietly lift the
    // median of a set that only works some days.
    new Set([...perSet.keys(), ...bucket.keys()]).forEach((key) => {
      touch(key).history.push(perSet.get(key) || 0);
    });
  }

  /* Meta's own word for it. ACTIVE is running; PAUSED, CAMPAIGN_PAUSED,
     ADSET_PAUSED, ARCHIVED and the rest are not. */
  const off = (set) => {
    if (!budgets || !set) return false;
    const said = budgets[String(set.number || "").toUpperCase()]?.status;
    return Boolean(said) && said !== "ACTIVE";
  };

  return [...bucket.values()]
    .filter((b) => !off(b.set))
    .map((b) => {
      const mid = median(b.history);
      return { ...b, median: mid, gap: Math.round((mid - b.today) * 10) / 10 };
    })
    .sort((a, b) => b.gap - a.gap || b.median - a.median);
}

/* -------------------------------------------------------------------------
   THE TWO WINDOWS

   Today is deliberately left out of both. It is a part-day, and a part-day
   next to whole ones drags every rate it touches — and the spend for it has
   usually not finished arriving from Meta either.
   ------------------------------------------------------------------------- */

export function splitWindows(today, { recent = 3, prior = 7, includeToday = false } = {}) {
  const to = includeToday ? today : addDays(today, -1);
  const recentFrom = addDays(to, -(Math.max(1, recent) - 1));
  const priorTo = addDays(recentFrom, -1);
  const priorFrom = addDays(priorTo, -(Math.max(1, prior) - 1));
  return {
    recent: { from: recentFrom, to, days: Math.max(1, recent) },
    prior: { from: priorFrom, to: priorTo, days: Math.max(1, prior) },
  };
}

const within = (iso, win) => !!iso && iso >= win.from && iso <= win.to;

export function totalsIn(leadRows, spendRows, win) {
  const t = {
    leads: 0,
    paid: 0,
    revenue: 0,
    converted: 0,
    hcRevenue: 0,
    hcMissing: 0,
    spend: 0,
    impressions: 0,
    clicks: 0,
    reach: 0,
    days: 0,
    /* Null, not nought, until a row is found that carries them. Rows synced
       before these fields existed have no landing page views — which is a
       different fact from having none, and only one of them belongs in a
       denominator. */
    linkClicks: null,
    lpViews: null,
    videoPlays: null,
    videoThruplays: null,
  };
  const days = new Set();

  (leadRows || []).forEach((r) => {
    if (r.convOnly || !within(r.iso, win)) return;
    t.leads += 1;
    if (r.paid) {
      t.paid += 1;
      t.revenue += Number(r.amount) || 0;
    }
    if (r.converted) {
      t.converted += 1;
      const amt = Number(r.paidAmount) || 0;
      if (amt) t.hcRevenue += amt;
      else t.hcMissing += 1;
    }
  });

  (spendRows || []).forEach((r) => {
    if (!within(r.iso, win)) return;
    t.spend += Number(r.spend) || 0;
    t.impressions += Number(r.impressions) || 0;
    t.clicks += Number(r.clicks) || 0;
    t.reach += Number(r.reach) || 0;
    const add = (key, v) => {
      if (v == null) return;
      t[key] = (t[key] || 0) + (Number(v) || 0);
    };
    add("linkClicks", r.linkClicks);
    add("lpViews", r.lpViews);
    add("videoPlays", r.videoPlays);
    add("videoThruplays", r.videoThruplays);
    days.add(r.iso);
  });

  t.days = days.size;
  /* The programme value — the Paid amounts coaches recorded on the sales —
     exactly as aggregate() prices them, so ROAS here and ROAS on Results are
     the same number. The 199s (t.revenue) are not added in. */
  t.value = t.hcRevenue;
  /* CTR and CPC are measured on LINK clicks where Meta has reported them,
     because `clicks` also counts likes, comments and profile taps — the two
     differ by enough to move a click rate across a threshold. Where they
     were never pulled the chain falls back to all clicks and says so. */
  t.clicksUsed = t.linkClicks == null ? t.clicks : t.linkClicks;
  t.clicksAreLinks = t.linkClicks != null;
  t.cpl = t.leads ? t.spend / t.leads : null;
  t.cpp = t.paid ? t.spend / t.paid : null;
  t.payRate = t.leads ? t.paid / t.leads : null;
  t.cpm = t.impressions ? (t.spend / t.impressions) * 1000 : null;
  t.ctr = t.impressions ? t.clicks / t.impressions : null;
  t.frequency = t.reach ? t.impressions / t.reach : null;
  return t;
}

/* -------------------------------------------------------------------------
   THE SPLIT

   Cost per payment is a chain of fractions between five quantities: money,
   views, clicks, leads, payments. Each link is "how much of the thing above
   it takes to buy one of the thing below", so every link pushes the cost UP
   when it rises, and the product of the chain IS the cost per payment.

   Because they multiply, their logarithms add — which is what makes the
   split exact instead of a weighting somebody chose. Share of the rise is
   share of the log movement, and the shares come to one.

   A link with nothing in it drops out and the chain closes over the gap: an
   account with no impressions figures still gets "cost per lead × payment
   rate", which is a smaller answer but not a wrong one.
   ------------------------------------------------------------------------- */

/* THE CHAIN, RUNG BY RUNG.

   Landing page views are the rung that earns its place. Without them
   "clicks that became leads" is one number covering two completely
   different failures — a page that did not LOAD and a page that did not
   CONVINCE — and they are fixed by different people. With them the split
   separates LP load rate from opt-in rate, which are metrics 14 and 15 of
   the account's own sheet. */
const STAGES = ["spend", "impressions", "clicksUsed", "lpViews", "leads", "paid"];

const LINKS = {
  "spend>impressions": { key: "cpm", label: "Cost per 1,000 views", kind: "cost", scale: 1000, blame: "the auction", meaning: "You are paying more to be shown at all — more competition, a smaller audience, or a budget rise that outran it." },
  "spend>clicksUsed": { key: "cpc", label: "Cost per click", kind: "cost", scale: 1, blame: "the auction and the creative together", meaning: "Each click costs more. Without impressions it cannot be split further into price and appeal." },
  "spend>lpViews": { key: "costPerLpView", label: "Cost per landing page view", kind: "cost", scale: 1, blame: "delivery", meaning: "Every visitor to the page costs more, and with no impression or click figures the reason cannot be narrowed further." },
  "spend>leads": { key: "cplDirect", label: "Cost per opt-in", kind: "cost", scale: 1, blame: "delivery", meaning: "The whole of the traffic side, in one figure — there are no impression or click numbers to break it apart." },
  "impressions>clicksUsed": { key: "ctr", label: "Click rate", kind: "rate", blame: "the creative", meaning: "Fewer of the people shown the ad clicked it. That is the creative going stale, or being shown to people it was not made for." },
  "impressions>lpViews": { key: "lpv", label: "Views that reached the page", kind: "rate", blame: "the creative and the page together", meaning: "Fewer of the people shown the ad ended up on the page, and with no click figures the ad and the page cannot be told apart." },
  "impressions>leads": { key: "lpv", label: "Opt-ins per 1,000 views", kind: "rate", blame: "the creative and the page", meaning: "Views stopped becoming opt-ins, and with no click figures the creative and the page cannot be told apart." },
  "clicksUsed>leads": { key: "lpc", label: "Clicks that became opt-ins", kind: "rate", blame: "the landing page", meaning: "People clicked and then did not fill the form. The page, the offer, the load time, or a mismatch between the ad and what it opened." },
  "clicksUsed>lpViews": { key: "lpLoadRate", label: "LP load rate", kind: "rate", blame: "the page loading, not the page selling", meaning: "People clicked and the page never finished loading for them. That is speed, a redirect, or a tracking failure — nothing to do with the offer." },
  "lpViews>leads": { key: "lpToLead", label: "Page views that became opt-ins", kind: "rate", blame: "the landing page itself", meaning: "The page loaded and did not convince anyone to start. The headline, the offer, the price, or a mismatch between what the ad promised and what the page says. (Metric 15, the opt-in rate, measures the same step through to a PAID Purchase199 rather than to a started one.)" },
  "leads>paid": { key: "ppl", label: "Lead rate", kind: "rate", blame: "the checkout", meaning: "The same number of people started and fewer finished. The checkout, the price, or opt-ins of a poorer quality." },
};

const ok = (v) => Number.isFinite(v) && v > 0;

/* The LOGARITHMIC MEAN of the two costs, which is what turns the log terms
   back into money exactly.

   The obvious way to price each link is share-of-the-total × the total, and
   it is wrong in the one case this page most needs to get right: when two
   links push hard in opposite directions the total is nearly nought, so
   every contribution comes out nearly nought too and a click rate that
   halved is priced at nothing. The account looks untouched.

   L(a,b) = (b-a) / ln(b/a) has the property that L times the sum of the log
   terms IS b-a, so the parts still come to exactly the whole — and each one
   keeps a size of its own when the whole is zero. It is the standard
   decomposition for exactly this shape of problem. */
const logMean = (a, b) => (Math.abs(a - b) < 1e-12 ? a : (b - a) / Math.log(b / a));

export function factorSplit(a, b, { through = "paid" } = {}) {
  const upto = STAGES.indexOf(through);
  const wanted = STAGES.slice(0, upto < 0 ? STAGES.length : upto + 1);

  // A stage only survives if BOTH windows have it. A link with a nought on
  // either end is a division by nothing, not a hundred per cent change.
  const live = wanted.filter((s) => ok(a?.[s]) && ok(b?.[s]));
  const first = wanted[0];
  const last = wanted[wanted.length - 1];
  if (!live.includes(first) || !live.includes(last) || live.length < 2) {
    return { ok: false, reason: "not enough of the funnel is recorded in both windows" };
  }

  const from = a[first] / a[last];
  const to = b[first] / b[last];
  const move = Math.log(to / from);

  const parts = [];
  for (let i = 0; i < live.length - 1; i += 1) {
    const up = live[i];
    const down = live[i + 1];
    const spec = LINKS[`${up}>${down}`];
    if (!spec) continue;
    const ra = a[up] / a[down];
    const rb = b[up] / b[down];
    const term = Math.log(rb / ra);
    /* A rate link is SHOWN the right way up — a click rate is clicks over
       views, not views over clicks — and the percentage has to be the change
       in the figure on the screen. Taken off the raw link instead, the page
       read "Click rate moved against you: +28%" directly above a card saying
       the click rate fell 22%: both were describing the same movement, one
       of them upside down. */
    const from = spec.kind === "cost" ? ra * (spec.scale || 1) : a[down] / a[up];
    const to = spec.kind === "cost" ? rb * (spec.scale || 1) : b[down] / b[up];
    parts.push({
      ...spec,
      from,
      to,
      // Which way it pushed the COST, which is the sign of the log term and
      // is the opposite of the shown figure's direction on a rate link.
      worse: term > 0,
      pct: from ? (to - from) / from : 0,
      term,
      share: Math.abs(move) > 1e-9 ? term / move : 0,
    });
  }

  const delta = to - from;
  const L = logMean(from, to);
  parts.forEach((p) => {
    // Exact: the sum of these is L times the sum of the log terms, which is
    // the sum of the whole movement.
    p.money = L * p.term;
  });

  /* WHEN THE PARTS ARE BIGGER THAN THE WHOLE.

     Shares are a share of the NET movement, so two links pushing hard in
     opposite directions both come out over 100% and one of them comes out
     negative — arithmetically exact and, printed as "375% of the change",
     complete nonsense to read.

     It is also the most interesting thing that can happen on this page: a
     cost that barely moved because a collapsing click rate was very nearly
     paid for by a page that got better. So it is measured rather than hidden,
     and the wording downstream changes when it is true. */
  const gross = parts.reduce((n, p) => n + Math.abs(p.money), 0);
  const cancelled = gross > Math.abs(delta) * 2.5;

  return {
    ok: true,
    through,
    from,
    to,
    delta,
    gross,
    cancelled,
    pct: from ? (to - from) / from : 0,
    parts: parts.sort((x, y) => Math.abs(y.term) - Math.abs(x.term)),
  };
}

/* -------------------------------------------------------------------------
   MIX, OR RATE

   An account's cost per lead can rise without a single ad set getting worse:
   move the budget from a set that pays at 200 to one that pays at 600 and
   the blended figure climbs while every part of it stands still. That is a
   completely different problem from fatigue, and the fix is the opposite —
   move the money back rather than make new creative.

   Leads per rupee is the spend-weighted average of each set's leads per
   rupee, which makes the split an identity rather than an approximation:
   the change in the average is the change in the WEIGHTS plus the change in
   the RATES, with nothing left over.
   ------------------------------------------------------------------------- */

export function setMix(leadRows, spendRows, data, winA, winB) {
  const adByNumber = new Map((data?.ads || []).map((a) => [String(a.number).toUpperCase(), a]));
  const setById = new Map((data?.adsets || []).map((s) => [s.id, s]));
  const setByNumber = new Map((data?.adsets || []).map((s) => [String(s.number).toUpperCase(), s]));

  const setOf = (row) => {
    const ad = row.adNumber ? adByNumber.get(String(row.adNumber).toUpperCase()) : null;
    if (ad?.adsetId) return ad.adsetId;
    const byNum = row.adsetNumber ? setByNumber.get(String(row.adsetNumber).toUpperCase()) : null;
    return byNum?.id || "__none__";
  };

  const rows = new Map();
  const touch = (key) => {
    if (!rows.has(key)) {
      rows.set(key, { key, set: setById.get(key) || null, a: { spend: 0, leads: 0 }, b: { spend: 0, leads: 0 } });
    }
    return rows.get(key);
  };

  (spendRows || []).forEach((r) => {
    const side = within(r.iso, winA) ? "a" : within(r.iso, winB) ? "b" : null;
    if (!side) return;
    touch(setOf(r))[side].spend += Number(r.spend) || 0;
  });
  (leadRows || []).forEach((r) => {
    // Paid leads only: an order that was never paid is not a lead this
    // business bought, and counting it made the mix a mix of checkouts.
    if (r.convOnly || !r.paid) return;
    const side = within(r.iso, winA) ? "a" : within(r.iso, winB) ? "b" : null;
    if (!side) return;
    touch(setOf(r))[side].leads += 1;
  });

  const all = [...rows.values()];
  const totalA = all.reduce((n, r) => n + r.a.spend, 0);
  const totalB = all.reduce((n, r) => n + r.b.spend, 0);
  if (!totalA || !totalB) return { ok: false, rows: all };

  let mix = 0;
  let rate = 0;
  all.forEach((r) => {
    r.shareA = r.a.spend / totalA;
    r.shareB = r.b.spend / totalB;
    r.yieldA = r.a.spend ? r.a.leads / r.a.spend : 0;
    r.yieldB = r.b.spend ? r.b.leads / r.b.spend : 0;
    r.cplA = r.a.leads ? r.a.spend / r.a.leads : null;
    r.cplB = r.b.leads ? r.b.spend / r.b.leads : null;
    // The symmetric decomposition: each effect measured against the average
    // of the two windows, so neither window is privileged as "the truth".
    r.mix = (r.shareB - r.shareA) * ((r.yieldA + r.yieldB) / 2);
    r.rate = ((r.shareA + r.shareB) / 2) * (r.yieldB - r.yieldA);
    mix += r.mix;
    rate += r.rate;
  });

  const yieldA = all.reduce((n, r) => n + r.shareA * r.yieldA, 0);
  const yieldB = all.reduce((n, r) => n + r.shareB * r.yieldB, 0);

  return {
    ok: true,
    yieldA,
    yieldB,
    cplA: yieldA ? 1 / yieldA : null,
    cplB: yieldB ? 1 / yieldB : null,
    mix,
    rate,
    // Which of the two did more, as a share of the movement.
    mixShare: Math.abs(mix) + Math.abs(rate) ? Math.abs(mix) / (Math.abs(mix) + Math.abs(rate)) : 0,
    rows: all.sort((x, y) => y.b.spend - x.b.spend),
  };
}

/* -------------------------------------------------------------------------
   IS THE DATA EVEN THERE

   Meta's spend arrives on a delay, and a missing day reads exactly like a
   day that cost nothing. Every cost figure on this page is wrong in the same
   direction when that happens — too cheap — so the page says it out loud
   before it says anything else.
   ------------------------------------------------------------------------- */

export function dataHealth(leadRows, spendRows, today, { window = 14 } = {}) {
  const spendDays = new Set((spendRows || []).map((r) => r.iso).filter(Boolean));
  const missing = [];
  for (let back = 1; back <= window; back += 1) {
    const iso = addDays(today, -back);
    if (!spendDays.has(iso)) missing.push(iso);
  }
  const last = [...spendDays].sort().pop() || null;

  let timed = 0;
  let untimed = 0;
  (leadRows || []).forEach((r) => {
    // Measured on the rows the clock counts, which are the paid ones.
    if (r.convOnly || !r.paid) return;
    if (minuteOf(r) == null) untimed += 1;
    else timed += 1;
  });

  return {
    lastSpendDay: last,
    todayHasSpend: spendDays.has(today),
    yesterdayHasSpend: spendDays.has(addDays(today, -1)),
    missingDays: missing,
    hasSpend: spendDays.size > 0,
    hasViews: (spendRows || []).some((r) => Number(r.impressions) > 0),
    timed,
    untimed,
    timedShare: timed + untimed ? timed / (timed + untimed) : 0,
  };
}

/* -------------------------------------------------------------------------
   WHAT CHANGED IN THE ACCOUNT ITSELF

   Half the time the answer is not a rate at all — somebody turned an ad off,
   or a new one launched and took the budget. That is knowable from the
   register and the spend rows, and it is the first thing to rule out.
   ------------------------------------------------------------------------- */

export function movers(leadRows, spendRows, data, winA, winB, { min = 100 } = {}) {
  const adByNumber = new Map((data?.ads || []).map((a) => [String(a.number).toUpperCase(), a]));
  const rows = new Map();
  const touch = (number) => {
    if (!rows.has(number)) {
      rows.set(number, { number, ad: adByNumber.get(number) || null, a: { spend: 0, leads: 0 }, b: { spend: 0, leads: 0 } });
    }
    return rows.get(number);
  };

  (spendRows || []).forEach((r) => {
    const number = String(r.adNumber || "").toUpperCase();
    if (!number) return;
    const side = within(r.iso, winA) ? "a" : within(r.iso, winB) ? "b" : null;
    if (side) touch(number)[side].spend += Number(r.spend) || 0;
  });
  (leadRows || []).forEach((r) => {
    const number = String(r.adNumber || "").toUpperCase();
    if (!number || r.convOnly || !r.paid) return;
    const side = within(r.iso, winA) ? "a" : within(r.iso, winB) ? "b" : null;
    if (side) touch(number)[side].leads += 1;
  });

  const perDay = (side, win) => side.spend / Math.max(1, win.days);
  const all = [...rows.values()].map((r) => ({
    ...r,
    cplA: r.a.leads ? r.a.spend / r.a.leads : null,
    cplB: r.b.leads ? r.b.spend / r.b.leads : null,
    dailyA: perDay(r.a, winA),
    dailyB: perDay(r.b, winB),
  }));

  return {
    started: all.filter((r) => r.a.spend < min && r.dailyB >= min).sort((x, y) => y.dailyB - x.dailyB),
    stopped: all.filter((r) => r.dailyA >= min && r.b.spend < min).sort((x, y) => y.dailyA - x.dailyA),
    grew: all
      .filter((r) => r.dailyA >= min && r.dailyB >= min && r.dailyB > r.dailyA * 1.5)
      .sort((x, y) => y.dailyB - y.dailyA - (x.dailyB - x.dailyA)),
    all,
  };
}

/* -------------------------------------------------------------------------
   THE FINDINGS

   Ranked by how much of the movement each one explains, because a list in
   no particular order is a list you read all of. Every finding carries the
   figures it was drawn from: the point is not to be believed.
   ------------------------------------------------------------------------- */

const pct = (v) => `${v > 0 ? "+" : ""}${Math.round(v * 100)}%`;
const sentence = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);

// Money is formatted by whoever knows the currency. The default keeps the
// library printable on its own in a test.
const plain = (n) => String(Math.round(n));

export function findings({
  pace,
  sets,
  split,
  mix,
  freq,
  health,
  moved,
  totals,
  bands,
  setLabelOf = (s) => s?.number || "elsewhere",
  fmt = plain,
} = {}) {
  /* A rate is read as a percentage and a cost as money, and the split says
     which each link is — so the evidence under a finding is printed the same
     way as the card above it rather than as a bare 0.01. */
  const show = (kind, v) => (kind === "rate" ? `${(v * 100).toFixed(v < 0.02 ? 2 : 1)}%` : fmt(v));

  /* A metric row already knows what kind of quantity it is, so the sentence
     about it is printed in the same units as the panel above it — a percent
     as a percent, money as money, a count as a count. */
  const fmtValue = (m, v = m.value) => {
    if (v == null || !Number.isFinite(v)) return "—";
    if (m.unit === "pct") return `${v.toFixed(v < 10 ? 2 : 1)}%`;
    if (m.unit === "x") return `${v.toFixed(2)}x`;
    if (m.unit === "ratio") return v.toFixed(2);
    if (m.unit === "money") return fmt(v);
    return String(Math.round(v));
  };
  const out = [];
  const add = (f) => out.push(f);

  /* The data warning outranks everything. A conclusion drawn from half a
     day's spend is not a weaker conclusion, it is a wrong one. */
  if (health && health.hasSpend && !health.yesterdayHasSpend) {
    add({
      key: "spend-lag",
      tone: "warn",
      weight: 1000,
      headline: "Yesterday's spend has not arrived yet",
      detail: `The last day with any spend on it is ${health.lastSpendDay || "unknown"}. Meta reports on a delay, and a day with no spend rows reads exactly like a day that cost nothing — so every cost figure below is too low until the sync catches up.`,
      evidence: [{ label: "last spend day", value: health.lastSpendDay || "—" }],
      action: "Run the spend sync, then read this page again.",
    });
  }
  if (health && !health.hasSpend) {
    add({
      key: "no-spend",
      tone: "warn",
      weight: 900,
      headline: "There is no spend data at all",
      detail: "Nothing here can answer a question about cost until spend is imported or the Meta sync is connected. The lead-side answers above are unaffected.",
      evidence: [],
      action: "Import the Ads Manager export, or connect the Meta sync.",
    });
  }
  if (health && health.untimed && health.timedShare < 0.9) {
    add({
      key: "untimed",
      tone: "warn",
      weight: 850,
      headline: `${health.untimed} leads have no time on them`,
      detail: `Only ${Math.round(health.timedShare * 100)}% of leads carry a clock time, and the ones without cannot be placed in the day. The hour-by-hour comparison runs on the rest — the same rule on every day, so it is still like for like, but the counts are lower than the day totals.`,
      evidence: [{ label: "timed", value: `${health.timed}` }, { label: "untimed", value: `${health.untimed}` }],
      action: "Check the Time column mapping on the leads import.",
    });
  }

  if (pace && pace.verdict !== "unknown") {
    const behind = pace.verdict === "slowest" || pace.verdict === "behind";
    add({
      key: "pace",
      tone: behind ? (pace.verdict === "slowest" ? "bad" : "warn") : "good",
      weight: behind ? 800 + Math.min(100, Math.abs(pace.gap) * 5) : 300,
      headline:
        pace.verdict === "slowest"
          ? `Slowest ${pace.label} at this hour of any of ${basisPhrase(pace)}`
          : pace.verdict === "behind"
            ? `Behind the usual ${pace.label} for this hour`
            : pace.verdict === "best"
              ? `Best ${pace.label} at this hour of any of ${basisPhrase(pace)}`
              : `Normal ${pace.label} for this hour`,
      detail:
        `${pace.today} in by ${clockOf(pace.minute)}. ${sentence(basisPhrase(pace))} brought between ${pace.low} and ${pace.high} ` +
        `by now, usually ${pace.median}. Yesterday had ${pace.yesterday ?? "—"}.` +
        (pace.basis === "weekday"
          ? ` Measured against ${pace.weekday}s, not the last seven days — a run of days that contains a weekend makes every ${pace.weekday} read the same way whatever the ads did.`
          : ""),
      evidence: [
        { label: "today", value: `${pace.today}` },
        { label: "usual by now", value: `${pace.median}` },
        { label: "range", value: `${pace.low}–${pace.high}` },
      ],
      action: behind ? "Check the ad sets below before touching anything — one of them is usually the whole of it." : null,
    });
  }

  /* An ad set is only worth naming when it is short by an amount that is
     both real and material to it: two below a median of twenty is a normal
     morning, two below a median of three is the set having stopped. The
     first version reported a set two light while the ACCOUNT was four
     ahead, and called it "200% of the whole shortfall" — a share of a
     shortfall that did not exist. */
  const accountShort = Math.max(0, pace?.gap || 0);
  (sets || []).slice(0, 3).forEach((s, i) => {
    if (!s.median || s.gap < 2 || s.gap < s.median * 0.3) return;
    const partOf = accountShort > 0 ? Math.min(100, Math.round((s.gap / accountShort) * 100)) : null;
    add({
      key: `set-${s.key}`,
      tone: s.today === 0 ? "bad" : "warn",
      weight: (accountShort > 0 ? 700 : 450) - i + Math.min(90, s.gap * 4),
      headline:
        s.today === 0
          ? `${setLabelOf(s.set)} has brought nothing today`
          : `${setLabelOf(s.set)} is ${s.gap} short of its own normal`,
      detail:
        `It usually has ${s.median} by ${clockOf(pace?.minute ?? 0)} and has ${s.today}.` +
        (partOf
          ? ` That is ${partOf}% of the account's whole shortfall.`
          : " The account overall is not behind, so this is one set moving rather than a bad day."),
      evidence: [
        { label: "today", value: `${s.today}` },
        { label: "usual by now", value: `${s.median}` },
      ],
      action: s.today === 0 ? "Check it is still delivering — off, out of budget, or in review." : null,
    });
  });

  /* TWO BIG MOVEMENTS THAT NEARLY CANCELLED is the most misleading shape a
     cost figure can take, and the one a headline percentage hides best: a
     cost per payment up 7%, with a collapsing click rate adding four times
     that and a page that got better taking nearly all of it off again. Both
     are worth a morning's work and the net says neither happened. */
  if (split?.ok && split.cancelled) {
    const up = split.parts.filter((p) => p.worse);
    const down = split.parts.filter((p) => !p.worse);
    add({
      key: "cancelled",
      tone: "warn",
      weight: 650,
      headline: "The cost barely moved, but two big things did",
      detail:
        `${fmt(up.reduce((n, x) => n + x.money, 0))} of rises and ${fmt(Math.abs(down.reduce((n, x) => n + x.money, 0)))} of falls ` +
        `nearly cancelled, leaving a net ${fmt(split.delta)}. Reading the net figure alone would say nothing had happened` +
        (up[0] && down[0] ? `, when ${up[0].label} is pushing hard against ${down[0].label}` : "") +
        ".",
      evidence: [
        { label: "net move", value: fmt(split.delta) },
        { label: "gross movement", value: fmt(split.gross) },
      ],
      action: "Read the split below rather than the headline figure.",
    });
  }

  if (split?.ok && (Math.abs(split.pct) >= 0.05 || split.cancelled)) {
    const gross = split.gross ?? split.parts.reduce((n, x) => n + Math.abs(x.money), 0);
    split.parts.forEach((p, i) => {
      /* A tenth of the GROSS movement, not of the net. With links pushing
         against each other the net can be small enough to make every share
         look enormous — the page once printed "375% of the change". */
      if (Math.abs(p.money) < gross * 0.1) return;
      add({
        key: `factor-${p.key}`,
        tone: p.worse ? "bad" : "good",
        weight: 600 - i + Math.min(100, (Math.abs(p.money) / Math.max(1e-9, gross)) * 100),
        headline: `${p.label} ${p.worse ? "went the wrong way" : "improved"}: ${show(p.kind, p.from)} → ${show(p.kind, p.to)}`,
        detail:
          `${p.meaning} On its own it ${p.worse ? "added" : "took"} ${fmt(Math.abs(p.money))} ${p.worse ? "to" : "off"} ` +
          `the cost per lead — that is ${p.blame}.` +
          (split.cancelled ? "" : ` It is ${Math.round(Math.abs(p.share) * 100)}% of the whole move.`),
        evidence: [
          { label: "before", value: show(p.kind, p.from) },
          { label: "now", value: show(p.kind, p.to) },
          { label: "change", value: pct(p.pct) },
        ],
        money: p.money,
        kind: p.kind,
        action: null,
      });
    });
  }

  if (mix?.ok && mix.mixShare > 0.35 && Math.abs(mix.mix) > 1e-9) {
    const worse = mix.mix < 0;
    add({
      key: "mix",
      tone: worse ? "warn" : "good",
      weight: 550 + mix.mixShare * 50,
      headline: worse ? "The budget moved towards dearer ad sets" : "The budget moved towards cheaper ad sets",
      detail: `${Math.round(mix.mixShare * 100)}% of the change in cost per lead is WHERE the money went, not any set getting better or worse on its own. Every set could be performing exactly as before and the blended figure would still have moved.`,
      evidence: [
        { label: "from mix", value: `${Math.round(mix.mixShare * 100)}%` },
        { label: "from performance", value: `${Math.round((1 - mix.mixShare) * 100)}%` },
      ],
      action: worse ? "Compare the shares in the table below against where you meant the budget to go." : null,
    });
  }

  if (freq && freq.before && freq.now && freq.now / freq.before > 1.15) {
    add({
      key: "frequency",
      tone: "warn",
      weight: 500,
      headline: `The same people are seeing it ${pct(freq.now / freq.before - 1)} more often`,
      detail: `Frequency is ${freq.now.toFixed(2)} against ${freq.before.toFixed(2)}. The audience is being shown the ad more times each, which is what a pool running out looks like from the inside — and it turns up as a rising cost per view before it turns up anywhere else.`,
      evidence: [
        { label: "before", value: freq.before.toFixed(2) },
        { label: "now", value: freq.now.toFixed(2) },
      ],
      action: "Widen the audience or bring new creative in — not a bid change.",
    });
  }

  /* WHICH METRIC IT IS HAPPENING BECAUSE OF.

     A number moving inside its band is a movement; a number CROSSING one is
     a decision changing, and only the second is worth a sentence. The bands
     are the account's own — the app is reporting against a line somebody
     already drew, which is why it can say "this is the problem" rather than
     "this went down a bit".

     A five-star metric sitting in red is reported even when it did not move,
     because a click rate that has been under 1% for a fortnight is not less
     of a problem for being a stable one. */
  const worse = { good: 0, watch: 1, bad: 2, none: -1 };
  // The link keys and the metric keys are deliberately the same word where
  // they are the same quantity, which is what lets these be folded together.
  const alreadySaid = new Set(out.filter((f) => f.key.startsWith("factor-")).map((f) => f.key.slice(7)));
  (bands || [])
    .filter((m) => m.band.key === "bad" || m.band.key === "watch")
    .sort((a, b) => worse[b.band.key] - worse[a.band.key] || b.stars - a.stars)
    .slice(0, 4)
    .forEach((m, i) => {
      const fell = m.crossed && worse[m.band.key] > worse[m.bandBefore.key];
      const rose = m.crossed && worse[m.band.key] < worse[m.bandBefore.key];
      if (!m.crossed && !(m.band.key === "bad" && m.stars >= 5)) return;

      /* The split has already named this one. Rather than a second card,
         the threshold is added to the sentence that is already there — the
         reader gets "it cost you ₹226, and it is now under the 1% you call
         bad" in one place. */
      const said = out.find((f) => f.key === `factor-${m.key}`);
      if (alreadySaid.has(m.key) && said) {
        said.detail += ` Against your own thresholds that is ${m.band.label.toLowerCase()}${
          m.crossed ? `, down from ${m.bandBefore.label.toLowerCase()}` : ""
        } — you want ${m.want.toLowerCase()}.`;
        said.band = m.band;
        if (m.band.key === "bad") said.tone = "bad";
        return;
      }
      add({
        key: `band-${m.key}`,
        tone: m.band.key === "bad" ? "bad" : "warn",
        weight: (m.crossed ? 620 : 520) + m.stars * 4 - i,
        headline: fell
          ? `${m.label} has dropped into ${m.band.key === "bad" ? "the red" : "the watch band"}`
          : rose
            ? `${m.label} has climbed back to ${m.band.label.toLowerCase()}`
            : `${m.label} is in the red and staying there`,
        detail:
          `${m.tells}. It is ${fmtValue(m)}${m.before != null ? `, against ${fmtValue(m, m.before)} before` : ""}, ` +
          `and your own sheet puts ${m.band.key === "bad" ? "that in the red" : "that in the watch band"} for this account. ` +
          `${m.use} — worked out as ${m.formula.toLowerCase()}.`,
        evidence: [
          { label: "now", value: fmtValue(m) },
          ...(m.before != null ? [{ label: "before", value: fmtValue(m, m.before) }] : []),
          { label: "you want", value: m.want },
        ],
        action: null,
      });
    });

  (moved?.started || []).slice(0, 2).forEach((m, i) => {
    add({
      key: `started-${m.number}`,
      tone: m.cplB && totals?.recent?.cpp && m.cplB > totals.recent.cpp * 1.3 ? "warn" : "info",
      weight: 400 - i,
      headline: `${m.number} started spending`,
      detail: `About ${fmt(m.dailyB)} a day, and ${m.b.leads} lead${m.b.leads === 1 ? "" : "s"} so far${m.cplB ? ` at ${fmt(m.cplB)} each` : " with nothing to show yet"}. New spend at a worse cost lifts the account's blended figure without anything else changing.`,
      evidence: [
        { label: "a day", value: fmt(m.dailyB) },
        { label: "leads", value: `${m.b.leads}` },
      ],
      action: null,
    });
  });

  (moved?.stopped || []).slice(0, 2).forEach((m, i) => {
    add({
      key: `stopped-${m.number}`,
      tone: "info",
      weight: 380 - i,
      headline: `${m.number} stopped spending`,
      detail: `It was taking about ${fmt(m.dailyA)} a day${m.cplA ? ` at ${fmt(m.cplA)} a lead` : ""}. If it was one of the cheaper ones, the account gets dearer the moment it goes off, with no ad getting any worse.`,
      evidence: [
        { label: "was, a day", value: fmt(m.dailyA) },
        { label: "its cost per lead", value: m.cplA ? fmt(m.cplA) : "—" },
      ],
      action: null,
    });
  });

  return out.sort((a, b) => b.weight - a.weight);
}

/* -------------------------------------------------------------------------
   WHAT A PAID LEAD COST, DAY BY DAY

   Spend over paid leads for each day, on the same totals the rest of the page
   uses. Day by day because that is the grain Meta reports spend at — an
   hourly cost per lead would need hourly spend, and the register does not
   have it.

   A day with no spend or no paid lead has no figure at all, not a nought: a
   nought would draw as the cheapest day of the fortnight. The usual is the
   median of the whole days only, because today is still arriving.
   ------------------------------------------------------------------------- */

export function dailyCost(leadRows, spendRows, { today, days = 14 } = {}) {
  const out = [];
  for (let back = days - 1; back >= 0; back -= 1) {
    const iso = addDays(today, -back);
    const t = totalsIn(leadRows, spendRows, { from: iso, to: iso, days: 1 });
    out.push({
      iso,
      spend: t.spend,
      paid: t.paid,
      cpp: t.paid && t.spend ? t.spend / t.paid : null,
      today: iso === today,
    });
  }
  const whole = out.filter((d) => !d.today && d.cpp != null).map((d) => d.cpp);
  return { days: out, median: whole.length ? median(whole) : null };
}

/* -------------------------------------------------------------------------
   WHAT A DAY LOOKS LIKE, AD SET BY AD SET

   The table above this answers "is today keeping up", which is a question
   about right now and says nothing about what a normal day is worth. "This
   set brings four leads a day and costs ₹3,200 to do it" is the figure you
   budget on, and it was nowhere on the page.

   TODAY IS LEFT OUT, as it is everywhere else here: a part-day averaged in
   with whole ones drags every rate it touches, and its spend has usually not
   finished arriving from Meta either.

   THE DIVISOR IS THE DAYS THE SET ITSELF RAN, not the days in the window. A
   set switched on two days ago has not been averaging a seventh of its leads
   across the week, and dividing by seven would say it had. The count is
   returned so a row can say what it is an average OF — three days is a
   different claim from thirty, and the number alone cannot tell you which.
   ------------------------------------------------------------------------- */

export function setAverages(leadRows, spendRows, data, { today, days = 7 } = {}) {
  const to = addDays(today, -1);
  const from = addDays(to, -(Math.max(1, days) - 1));
  const inWin = (iso) => !!iso && iso >= from && iso <= to;

  const adByNumber = new Map((data?.ads || []).map((a) => [String(a.number).toUpperCase(), a]));
  const setById = new Map((data?.adsets || []).map((s) => [s.id, s]));
  const setByNumber = new Map((data?.adsets || []).map((s) => [String(s.number).toUpperCase(), s]));

  /* An ad names its set; a spend row may only name the set. Both routes,
     because a set-level spend row is still that set's money. */
  const setOf = (row) => {
    const ad = row.adNumber ? adByNumber.get(String(row.adNumber).toUpperCase()) : null;
    if (ad?.adsetId) return ad.adsetId;
    const byNum = row.adsetNumber ? setByNumber.get(String(row.adsetNumber).toUpperCase()) : null;
    return byNum?.id || "__none__";
  };

  const bucket = new Map();
  const touch = (key) => {
    if (!bucket.has(key)) {
      bucket.set(key, { key, set: setById.get(key) || null, optIns: 0, leads: 0, spend: 0, ran: new Set() });
    }
    return bucket.get(key);
  };

  (leadRows || []).forEach((r) => {
    if (r.convOnly || !inWin(r.iso)) return;
    const b = touch(setOf(r));
    b.optIns += 1;
    if (isPaid(r)) b.leads += 1;
    b.ran.add(r.iso);
  });

  (spendRows || []).forEach((r) => {
    if (!inWin(r.iso)) return;
    const amount = Number(r.spend) || 0;
    const b = touch(setOf(r));
    b.spend += amount;
    // A day with a row but no money is still a day it was switched on.
    if (amount || r.impressions) b.ran.add(r.iso);
  });

  return [...bucket.values()]
    .map((b) => {
      const ran = b.ran.size || 1;
      const per = (n) => Math.round((n / ran) * 10) / 10;
      return {
        key: b.key,
        set: b.set,
        days: b.ran.size,
        optIns: b.optIns,
        leads: b.leads,
        spend: b.spend,
        leadsPerDay: per(b.leads),
        optInsPerDay: per(b.optIns),
        spendPerDay: Math.round(b.spend / ran),
        // Its own cost per lead over the window, not the account's.
        cpl: b.leads ? Math.round(b.spend / b.leads) : null,
      };
    })
    .sort((a, b) => b.leadsPerDay - a.leadsPerDay || b.spendPerDay - a.spendPerDay);
}

/* -------------------------------------------------------------------------
   WHERE THE NEXT RUPEE SHOULD GO

   The averages say what each set costs and brings. The question they raise
   and do not answer is which one to feed, and that is the whole point of
   having them.

   It is decided on the account's OWN rules — winCpl and poorCpl out of
   lib/ladder.js, the same two numbers the ladder and the score already use —
   so a set called worth-more-budget here is a set the rest of the app calls
   good. A second opinion invented in this file would be a second opinion to
   reconcile every time one of them moved.

   Against the account's own average as well as the fixed marks, because a
   set can be dearer than ₹600 and still be the cheapest thing you own, and
   that is worth knowing on a month where nothing clears the bar.

   EVIDENCE FIRST. A set with two days and three leads has a cost per lead in
   the arithmetic sense only; suggesting a budget on it is suggesting a
   budget on noise. Those are named as too early rather than ranked.

   AND THE STEP IS SMALL ON PURPOSE. Cost per lead rises as a set is pushed —
   the cheap audience is bought first — so a quarter more is a step that can
   be judged in a week, and doubling is a different ad set wearing the same
   name.
   ------------------------------------------------------------------------- */

export const BUDGET = { step: 0.25, easing: 0.15, trim: 0.2, minDays: 3, minLeads: 5, dearerBy: 1.25 };

export function budgetSteps(rows, { winCpl = 600, poorCpl = 1700, ...over } = {}) {
  const r = { ...BUDGET, ...over };
  const live = (rows || []).filter((row) => row.spend > 0 || row.leads > 0);
  const spend = live.reduce((n, x) => n + x.spend, 0);
  const leads = live.reduce((n, x) => n + x.leads, 0);
  const accountCpl = leads ? spend / leads : null;

  const out = (rows || []).map((row) => {
    const thin = row.days < r.minDays || row.leads < r.minLeads;
    const at = (pct) => Math.round(row.spendPerDay * (1 + pct));
    const say = (action, move, why) => ({
      ...row,
      accountCpl,
      action,
      move,
      nextPerDay: move === 0 ? row.spendPerDay : move === -1 ? 0 : at(move),
      /* What the change buys at the cost it manages TODAY — the honest
         ceiling, not a forecast. Pushed harder it will cost more than this. */
      extraLeads: move > 0 && row.cpl ? Math.round(((row.spendPerDay * move) / row.cpl) * 10) / 10 : null,
      why,
    });

    /* Asked BEFORE the evidence gate. Money spent with nothing to show is
       evidence, not the absence of it — a set that has had a poor lead's
       worth of budget and not bought one lead has answered the question, and
       calling that "too early" is how an empty set keeps its money. The
       same reasoning the score uses to let a thin ad fall under 40. */
    if (!row.leads && row.spend >= poorCpl) return say("stop", -1, `${money0(row.spend)} over ${row.days} day${row.days === 1 ? "" : "s"} and no lead back`);
    if (thin) return say("wait", 0, `${row.leads} lead${row.leads === 1 ? "" : "s"} over ${row.days} day${row.days === 1 ? "" : "s"} — too early to size a budget on`);
    if (row.cpl == null) return say("stop", -1, `${money0(row.spend)} and no lead back`);
    if (row.cpl >= poorCpl) return say("stop", -1, `${money0(row.cpl)} a lead, over the ${money0(poorCpl)} you call poor`);
    if (row.cpl <= winCpl) return say("more", r.step, `${money0(row.cpl)} a lead, under the ${money0(winCpl)} you call a winner`);
    if (accountCpl && row.cpl >= accountCpl * r.dearerBy) return say("trim", -r.trim, `${money0(row.cpl)} a lead against the account's ${money0(accountCpl)}`);
    if (accountCpl && row.cpl < accountCpl) return say("more", r.easing, `${money0(row.cpl)} a lead, under the account's own ${money0(accountCpl)}`);
    return say("hold", 0, `${money0(row.cpl)} a lead, about what the account does`);
  });

  const order = { more: 0, hold: 1, wait: 2, trim: 3, stop: 4 };
  return out.sort((a, b) => order[a.action] - order[b.action] || (a.cpl ?? Infinity) - (b.cpl ?? Infinity));
}

const money0 = (n) => (n == null ? "—" : `₹${Math.round(n).toLocaleString("en-IN")}`);
