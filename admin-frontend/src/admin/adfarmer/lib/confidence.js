/* ==========================================================================
   CONFIDENCE — whether a difference is a difference

   The engine ranked things and never once said whether the gap between two
   of them meant anything. Two guards stood in for it, and both were numbers
   somebody chose:

     an eight per cent spread, below which a list was called "close together"
     a fixed count per metric, below which a row was not ranked at all

   Both are defensible and neither is a measurement. Eight per cent between
   two ads with half a million impressions behind them is a real difference;
   eight per cent between two with two payments each is a coin landing twice.
   The threshold cannot tell them apart because it never looks at how much
   evidence there is — which is the only thing that decides the question.

   WHAT IS ACTUALLY BEING ASKED

   "Is AD056 better than AD077 on click rate" is not a question about the two
   percentages. Those are estimates, and the real question is whether they are
   far enough apart to survive the noise in the counts they came from.

   TWO SHAPES OF METRIC, TWO STANDARD ERRORS

   A RATE is a proportion — clicks out of impressions, payments out of leads —
   and the spread of a proportion is the textbook sqrt(p(1-p)/n). The gap
   between two of them is compared against the two errors added in quadrature.

   A COST is money over a count — spend over payments — and the money is not
   the uncertain part. Ten payments is what varies, and a count of arrivals
   varies like a Poisson one, so its relative error is 1/sqrt(n). Working in
   logs turns the ratio of two costs into a difference and the errors add the
   same way. That is an approximation and it is written down as one: it
   assumes the spend is steady and only the count moves, which is exactly
   what an ad set on a fixed daily budget does.

   TWO STANDARD ERRORS, NOT 1.96. The precision would be false — none of the
   assumptions above is exact, and nothing here is a clinical trial. What the
   figure buys is the difference between "these are different" and "these are
   too close to call", which is the distinction the screen never made.
   ========================================================================== */

import { metricOf } from "./metrics.js";

/* Which quantity a metric's uncertainty comes from.

   `over` is the denominator the rate is measured on; `count` is the count a
   cost is divided by. A metric in neither list — spend, impressions, a raw
   total — has no sampling error worth modelling: it is not an estimate of
   anything, it is the number. */
const RATE_OF = {
  ctr: { part: "linkClicks", over: "impressions" },
  lpLoadRate: { part: "lpViews", over: "linkClicks" },
  optIn: { part: "paid", over: "lpViews" },
  hook: { part: "videoViews3s", over: "impressions" },
  hold: { part: "videoThruplays", over: "videoViews3s" },
};

const COST_ON = {
  costPerResult: "paid",
  costPerPurchase: "paid",
  cpc: "linkClicks",
  costPerLpView: "lpViews",
  cpm: "impressions",
  roas: "paid",
};

export const CLEAR = 2;

const num = (v) => (Number.isFinite(v) ? v : null);

/* The standard error of one row's estimate, in the units the comparison is
   made in — the proportion itself for a rate, the LOG of the value for a
   cost. Returns null where the metric is not an estimate, or where there is
   nothing behind it to compute an error from. */
/* ==========================================================================
   THE TWO ERRORS, ON PLAIN COUNTS

   Taken out of the row shape on purpose. The same two calculations are now
   wanted in two places — ranking Insights rows, and judging an ad that has
   too few leads to be judged on payments — and a second copy of the
   arithmetic is a second copy that can drift. Everything below this pair is
   an adapter that finds the numbers and hands them over.
   ========================================================================== */

/* A proportion: x out of n. */
export function rateError(x, n) {
  if (!n || n <= 0 || x == null || !Number.isFinite(x)) return null;
  const p = Math.min(1, Math.max(0, x / n));
  // A proportion of exactly nought or one has no spread by this formula,
  // which is wrong rather than certain; the half-count keeps it honest.
  const safe = p === 0 || p === 1 ? Math.max(0.5 / n, 1e-9) : p * (1 - p);
  return { kind: "rate", value: p, se: Math.sqrt(safe / n), n };
}

/* Money over a count. The money is not the uncertain part — the count is. */
export function costError(value, n) {
  if (!n || n <= 0 || value == null || !Number.isFinite(value) || value <= 0) return null;
  return { kind: "cost", value, se: 1 / Math.sqrt(n), n };
}

/* Two estimates, and whether they are far enough apart to be called
   different. Rates are compared as they stand; costs in logs, which turns a
   ratio into a difference so the errors add the same way. */
export function gap(a, b) {
  if (!a || !b || a.kind !== b.kind) return null;
  const diff = a.kind === "rate" ? a.value - b.value : Math.log(a.value) - Math.log(b.value);
  const se = Math.sqrt(a.se * a.se + b.se * b.se);
  if (!se || !Number.isFinite(diff)) return null;
  const z = diff / se;
  return {
    z,
    clear: Math.abs(z) >= CLEAR,
    kind: a.kind,
    // The smaller of the two, because a comparison is only as settled as
    // its thinnest side — and that is the number worth quoting back.
    thinnest: Math.min(a.n, b.n),
  };
}

/* The standard error of one row's estimate, in the units the comparison is
   made in — the proportion itself for a rate, the LOG of the value for a
   cost. Returns null where the metric is not an estimate, or where there is
   nothing behind it to compute an error from. */
export function standardError(row, metricKey) {
  const totals = row?.totals || {};

  const rate = RATE_OF[metricKey];
  if (rate) return rateError(num(totals[rate.part]), num(totals[rate.over]));

  const on = COST_ON[metricKey];
  if (on) {
    const m = row?.metrics?.find((x) => x.key === metricKey);
    return costError(num(m?.perDay && m?.total != null ? m.total : m?.value), num(totals[on]));
  }

  return null;
}
/* Whether two rows are far enough apart on a metric to be called different.

   `null` where the question cannot be asked — a metric with no sampling
   error, or a row with nothing behind it. Null is not "no": it means the
   engine has no opinion, and the screen should say nothing rather than
   imply either answer. */
export function separation(a, b, metricKey) {
  const g = gap(standardError(a, metricKey), standardError(b, metricKey));
  if (!g) return null;
  return { ...g, on: RATE_OF[metricKey] ? RATE_OF[metricKey].over : COST_ON[metricKey] };
}
/* How much evidence a row would need before a gap of this size could be
   called. Answers the question a reader actually has next — "how long do I
   wait" — rather than leaving them with a refusal.

   Both errors scale as 1/sqrt(n), so the count needed for a given z scales
   as the square of the shortfall. */
export function needsAbout(sep) {
  if (!sep || sep.clear || !Number.isFinite(sep.z) || sep.z === 0) return null;
  const factor = (CLEAR / Math.abs(sep.z)) ** 2;
  const wanted = Math.ceil(sep.thinnest * factor);
  return Number.isFinite(wanted) && wanted > sep.thinnest ? { wanted, on: sep.on } : null;
}

// The denominator's own name, for the sentence that quotes it.
export const evidenceName = (key) =>
  ({
    impressions: "impressions",
    linkClicks: "clicks",
    lpViews: "page views",
    videoViews3s: "3-second views",
    videoPlays: "video plays",
    videoThruplays: "thruplays",
    paid: "leads",
    leads: "opt-ins",
  })[key] || key;

// Whether a metric is the kind of thing this file has an opinion about.
export const measurable = (metricKey) => !!(RATE_OF[metricKey] || COST_ON[metricKey]) && !!metricOf(metricKey);
