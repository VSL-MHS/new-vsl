/* ==========================================================================
   THE METRICS, AND WHAT COUNTS AS BAD

   Nineteen figures with a red, an amber and a green band on each, taken from
   the sheet kept for this account rather than invented here. That provenance
   is the point: a threshold the app made up is a threshold nobody trusts, and
   the first argument with it is the last time anyone reads the screen.

   WHY THE BANDS LIVE IN THE APP AT ALL

   Ads Manager will give you nineteen numbers and no opinion about any of
   them. "CTR 1.21%" is a fact; "CTR 1.21%, and under 2% is where this account
   stops working" is the same fact with the decision attached, and it is the
   difference between a report and an answer.

   TWO PLACES WHERE THE TABLE HAD TO BE RESOLVED, AND HOW

   Frequency is written as good 1.5–3.2 and watch 3–4, which overlap between
   3.0 and 3.2. Green wins there: the amber band's purpose is the approach to
   4, not the top of the green one. And frequency BELOW 1.5 is not green
   either — the band is a range, and under it the audience has not seen the ad
   often enough for the number to be saying anything about fatigue yet.

   RESULTS ARE THE SHEET'S, NOT META'S. Every other screen counts a Purchase199
   from the Leads CRM, which is the record the money is reconciled against, so
   this one does too. Meta's own purchase count is carried alongside where it
   is known — the two disagreeing is worth seeing rather than worth hiding.
   ========================================================================== */

import { roasFrom } from "./roas.js";

export const BANDS = {
  bad: { key: "bad", label: "Bad", tone: "bad" },
  watch: { key: "watch", label: "Watch", tone: "watch" },
  good: { key: "good", label: "Good", tone: "good" },
  none: { key: "none", label: "—", tone: "none" },
};

/* A band rule is read in order and the first match wins, so the rules are
   written the way the table reads: worst first for a figure you want low,
   best first for one you want high. */
const lower = (bad, watch) => (v) => (v > bad ? "bad" : v >= watch ? "watch" : "good");
const higher = (good, watch) => (v) => (v > good ? "good" : v >= watch ? "watch" : "bad");

const frequency = (v) => {
  if (v > 4) return "bad";
  if (v > 3.2) return "watch";
  if (v >= 1.5) return "good";
  // Under the band. Not green — there is not enough repeat exposure yet for
  // the figure to mean anything about fatigue.
  return "watch";
};

/* A MISSING NUMERATOR IS NOT A ZERO.

   `null / 300000` is 0 in JavaScript, so a figure nobody has measured came
   out as 0.0% and banded red. That matters the moment a new field is added:
   every row pulled before it existed carries null, and on the day hook
   moved to two-second views every ad in the register would have shown a red
   0% hook until a re-sync filled them in — a screen full of alarm about
   nothing. Not measured is "—", and a real nought is still a nought,
   because a row that carries the field carries it as a number. */
const pctOf = (part, whole) => (part == null || !whole ? null : (part / whole) * 100);
const per = (spend, count) => (count ? spend / count : null);

/* n  — the row number in the account's own metrics sheet, kept so the screen
        and that sheet can be read side by side
   band — null where the sheet gives no numeric threshold ("too little data",
        "growing strongly"): a judgement that needs context the app does not
        have, and inventing a number for it would be worse than leaving it
        uncoloured. */
export const METRICS = [
  {
    n: 1, key: "spend", short: "Spend", label: "Amount spent", unit: "money", stars: 5, perDay: true,
    tells: "How much money you invested", formula: "—", use: "Budget tracking", want: "Depends on the test",
    of: (t) => t.spend, band: null,
  },
  {
    /* CALLED A LEAD, BECAUSE THAT IS WHAT EVERY OTHER SCREEN CALLS IT.
       A paid row is a Lead on screen and an Opt-in in the sheet, everywhere
       in this app. "Results" was Ads Manager's word for the same figure and
       the only place it survived, so one column had its own vocabulary. */
    n: 2, key: "results", short: "Leads", label: "Leads (Purchase199)", unit: "count", stars: 5, perDay: true,
    tells: "How many ₹199 opt-ins you generated", formula: "Counted in the Leads CRM", use: "Lead volume", want: "Higher",
    of: (t) => t.paid, band: null,
  },
  {
    n: 3, key: "costPerResult", short: "Cost/lead", label: "Cost per lead", unit: "money", stars: 5,
    tells: "How much it costs to generate one Purchase199", formula: "Spend ÷ Leads", use: "Acquisition efficiency", want: "Lower",
    /* Bad over ₹1,700, good under ₹600 — the account's own prices, the same as the
       Ladder and the score's kill line, so every screen and the assistant agree on poor. */
    of: (t) => per(t.spend, t.paid), band: lower(1700, 600),
  },
  {
    n: 4, key: "purchaseValue", short: "Value", label: "Purchase value", unit: "money", stars: 3, perDay: true,
    tells: "Programme revenue from the sales", formula: "Sum of the Paid amount coaches recorded on each sale (₹199 checkouts not included)", use: "Revenue tracking", want: "Higher",
    of: (t) => t.value, band: null,
  },
  {
    n: 5, key: "roas", short: "ROAS", label: "ROAS", unit: "ratio", stars: 4,
    tells: "How much programme revenue each ₹1 of net ad cost (spend after the ₹199s) brought", formula: "Programme revenue ÷ (Spend − Tripwire)", use: "Profitability", want: "Higher",
    // Good above 2x, watch from 1x (break-even) - ROAS_GOOD / ROAS_OK in lib/roas.js.
    of: (t) => roasFrom(t.spend, t.revenue, t.backend), band: higher(2, 1),
  },
  {
    n: 6, key: "impressions", short: "Impr.", label: "Impressions", unit: "count", stars: 3, perDay: true,
    tells: "Total number of times your ad was shown", formula: "—", use: "Ad exposure", want: "Higher",
    of: (t) => t.impressions, band: null,
  },
  {
    n: 7, key: "reach", short: "Reach", label: "Reach", unit: "count", stars: 3, perDay: true,
    tells: "Number of unique people who saw your ad", formula: "—", use: "Audience coverage", want: "Higher",
    of: (t) => t.reach, band: null,
  },
  {
    n: 8, key: "frequency", short: "Freq.", label: "Frequency", unit: "ratio", stars: 4,
    tells: "Average times each person saw your ad", formula: "Impressions ÷ Reach", use: "Creative fatigue", want: "Controlled, 1.5–3.2",
    of: (t) => (t.reach ? t.impressions / t.reach : null), band: frequency,
  },
  {
    n: 9, key: "cpm", short: "CPM", label: "CPM", unit: "money", stars: 3,
    tells: "Cost to reach 1,000 impressions", formula: "Spend ÷ Impressions × 1,000", use: "Audience / auction cost", want: "Lower",
    of: (t) => (t.impressions ? (t.spend / t.impressions) * 1000 : null), band: lower(400, 200),
  },
  {
    n: 10, key: "ctr", short: "CTR", label: "CTR (link)", unit: "pct", stars: 5,
    tells: "Share of impressions that became a link click", formula: "Link clicks ÷ Impressions × 100", use: "Creative attractiveness", want: "Higher",
    of: (t) => pctOf(t.linkClicks, t.impressions), band: higher(2, 1),
  },
  {
    n: 11, key: "linkClicks", short: "Clicks", label: "Link clicks", unit: "count", stars: 5, perDay: true,
    tells: "Number of people who clicked your ad link", formula: "—", use: "Traffic generation", want: "Higher",
    of: (t) => t.linkClicks, band: null,
  },
  {
    n: 12, key: "cpc", short: "CPC", label: "CPC (link)", unit: "money", stars: 4,
    tells: "Average cost for each link click", formula: "Spend ÷ Link clicks", use: "Traffic efficiency", want: "Lower",
    of: (t) => per(t.spend, t.linkClicks), band: lower(20, 10),
  },
  {
    n: 13, key: "lpViews", short: "LP views", label: "Landing page views", unit: "count", stars: 5, perDay: true,
    tells: "People whose landing page actually loaded", formula: "—", use: "Quality of traffic", want: "Higher",
    of: (t) => t.lpViews, band: null,
  },
  {
    n: 14, key: "lpLoadRate", short: "LP load", label: "LP load rate", unit: "pct", stars: 4,
    tells: "Share of link clicks that became real page views", formula: "LP views ÷ Link clicks × 100", use: "Page loading and traffic quality", want: "Higher",
    of: (t) => pctOf(t.lpViews, t.linkClicks), band: higher(80, 70),
  },
  {
    n: 15, key: "optIn", short: "Opt-in", label: "Opt-in rate", unit: "pct", stars: 5,
    tells: "Share of page visitors who became a Purchase199", formula: "Purchase199 ÷ LP views × 100", use: "Landing-page conversion", want: "Higher",
    of: (t) => pctOf(t.paid, t.lpViews), band: higher(2, 1),
  },
  /* HOOK AND HOLD ARE MEASURED ON THE SCROLL STOPPING, NOT ON AUTOPLAY.

     Both were built on `video plays`, which is Meta's count of a video
     STARTING — autoplay included, no minimum length, no requirement that
     it was even on screen. It runs at 96% of impressions on this account,
     so the hook rate read 96% for every ad and said nothing, and the hold
     rate, dividing by that same inflated figure, read far under what it
     should and said nothing either. The bands made it worse: they are the
     published ones, written for the three-second definition, so every ad
     scored green on hook and red on hold for ever.

     THE THREE-SECOND VIEW WAS THERE ALL ALONG, inside the actions array
     as the video_view type. The dedicated field for it — first
     video_3_sec_watched_actions, then video_continuous_2_sec_watched_
     actions — is accepted by the API and returned empty on every row of
     this account, checked against a live token: 0 of 200.

     Measured on it, hook runs 18% to 42% across the account and hold 20%
     to 49%, which are the ranges those two belong in. So the bands can be
     the published ones as written, against the definition they were
     written for: hook broken under 25, average to 35, good above it; hold
     broken under 30, average to 40, good above it. */
  {
    n: 16, key: "hook", short: "Hook", label: "Hook rate", unit: "pct", stars: 4,
    tells: "Share of people shown the ad who stopped to watch", formula: "3-second views ÷ Impressions × 100", use: "The first seconds of the creative", want: "Higher",
    of: (t) => pctOf(t.videoViews3s, t.impressions), band: higher(35, 25),
  },
  {
    n: 17, key: "hold", short: "Hold", label: "Hold rate", unit: "pct", stars: 4,
    tells: "Share of those who stopped who stayed to the ThruPlay point", formula: "ThruPlays ÷ 3-second views × 100", use: "Content retention", want: "Higher",
    of: (t) => pctOf(t.videoThruplays, t.videoViews3s), band: higher(40, 30),
  },
  {
    n: 18, key: "costPerLpView", short: "Cost/LP", label: "Cost per landing page view", unit: "money", stars: 3,
    tells: "Cost to generate one page visitor", formula: "Spend ÷ LP views", use: "Traffic efficiency", want: "Lower",
    of: (t) => per(t.spend, t.lpViews), band: lower(20, 10),
  },
  {
    n: 19, key: "costPerPurchase", short: "Cost/199", label: "Cost per Purchase199", unit: "money", stars: 5,
    tells: "Cost to acquire one ₹199 conversion", formula: "Spend ÷ Purchase199", use: "Acquisition efficiency", want: "Lower",
    of: (t) => per(t.spend, t.paid), band: lower(1000, 500),
  },
  /* THE PROGRAMME SALE, WHICH IS WHAT ANY OF THIS IS FOR.
     Every other column here stops at the ₹199 checkout. This is the one
     that pays, counted on the day the sale was made — the same rule the
     Dashboard and the run-in follow, so the three cannot disagree. Bands
     are deliberately low: over a few days most ads have none, and one is
     genuinely worth knowing about. */
  {
    n: 20, key: "sales", short: "Sales", label: "Programme sales", unit: "count", stars: 5, perDay: true,
    tells: "Programme sales traced back to this ad", formula: "Sales, by the date of the sale", use: "What the money is actually for", want: "Higher",
    of: (t) => t.converted, band: higher(2, 1),
  },
  {
    n: 21, key: "costPerSale", short: "Cost/sale", label: "Cost per programme sale", unit: "money", stars: 5,
    tells: "What one programme sale cost in ad spend", formula: "Spend ÷ Sales", use: "The figure the whole funnel answers to", want: "Lower",
    of: (t) => per(t.spend, t.converted), band: lower(15000, 8000),
  },
];

export const metricOf = (key) => METRICS.find((m) => m.key === key) || null;

/* THE ORDER THE TABLE READS IN, WHICH IS NOT THE SHEET'S.

   METRICS is kept in the account's own sheet order, numbered as that sheet
   numbers them, so the two can be read side by side. That order is a
   reference document's: it works outward from spend through every
   intermediate rate and arrives at the things that pay in the last
   columns — which on a table twenty-two wide means the two figures worth
   most are off the right-hand edge behind a scroll.

   This is the reading order, and it follows the ad rather than the
   account's sheet: money in, then whether the creative held anybody,
   then what that turned into and what it was worth. Hook and hold come
   before leads because they are the earlier question — an ad nobody
   watches cannot be fixed by anything further down the row, and reading
   them after the leads means reading the row twice.

   Then the rest, which is the diagnosis you go looking for once one of
   those is wrong. */
export const GRID_ORDER = [
  "spend",
  "hook",
  "hold",
  "results",
  "sales",
  "roas",
  "costPerResult",
  "costPerSale",
  "purchaseValue",
  "optIn",
  "lpViews",
  "lpLoadRate",
  "ctr",
  "linkClicks",
  "cpc",
  "impressions",
  "reach",
  "frequency",
  "cpm",
  "costPerLpView",
  "costPerPurchase",
];

/* Anything not named above still appears, after the ones that are, so a
   metric added later shows up rather than silently vanishing from the
   table. */
export const gridMetrics = () => {
  const named = GRID_ORDER.map((k) => metricOf(k)).filter(Boolean);
  const rest = METRICS.filter((m) => !GRID_ORDER.includes(m.key));
  return [...named, ...rest];
};

/* The band a value falls in.

   A metric with no value is "none" and never "bad". An ad set with no landing
   page views recorded has an unknown load rate, not a load rate of nought,
   and colouring the second one red is how a screen loses an argument it
   should have won. */
export function bandOf(metric, value) {
  if (value == null || !Number.isFinite(value)) return BANDS.none;
  if (!metric?.band) return BANDS.none;
  return BANDS[metric.band(value)] || BANDS.none;
}

/* Every metric, computed and judged, for one bucket of totals.

   `was` is optional and turns each row into a comparison — the value, the
   band, and which way it moved — because a CTR of 1.2% is a different piece
   of news depending on whether it was 1.1% or 2.4% last week. */
/* VOLUMES ARE SHOWN A DAY, AND THAT IS NOT A PRESENTATION CHOICE.

   The two windows are usually different lengths — three days against the
   seven before them is the default — so comparing the TOTAL spend, or the
   total impressions, of one against the other reports a 57% collapse every
   single time, in an account where nothing whatever has happened. Every
   volume on this table is therefore a daily rate, which is also the unit
   the question is actually asked in: "am I spending more a day than I was".

   Rates and costs need none of this. A cost per lead is already per-unit
   and compares between windows of any length. */
export function metricRows(now, was = null, { days = 1, wasDays = 1 } = {}) {
  const over = (v, n) => (v == null ? null : v / Math.max(1, n));
  return METRICS.map((m) => {
    const raw = m.of(now) ?? null;
    const rawBefore = was ? (m.of(was) ?? null) : null;
    const value = m.perDay ? over(raw, days) : raw;
    const before = m.perDay ? over(rawBefore, wasDays) : rawBefore;
    const band = bandOf(m, value);
    const bandBefore = was ? bandOf(m, before) : null;
    const change = before != null && value != null && before !== 0 ? (value - before) / before : null;
    return {
      ...m,
      value,
      before,
      // The window's own total, kept beside the daily rate: one answers
      // "is this getting better" and the other "how much was it".
      total: raw,
      totalBefore: rawBefore,
      band,
      bandBefore,
      change,
      /* Which way the movement is FOR YOU, which is not the same as which way
         the number went. A cost per lead falling is good news and a negative
         number, and a screen that paints every fall red is a screen you learn
         to ignore.

         NULL where the sheet does not say. Spend wants whatever the test
         wants, and frequency wants to be inside a band rather than high or
         low — colouring a budget rise green is the app having an opinion it
         was not given. */
      better:
        change == null
          ? null
          : m.want.startsWith("Lower")
            ? change < 0
            : m.want.startsWith("Higher")
              ? change > 0
              : null,
      // A metric that changed band is the one worth a sentence: crossing a
      // threshold is a decision changing, where a movement inside one is not.
      crossed: bandBefore && bandBefore.key !== band.key && band.key !== "none" && bandBefore.key !== "none",
    };
  });
}

/* The figures a bucket of totals needs, from wherever they come.

   Deliberately one shape from two sources: the counts Meta reports and the
   conversions the Leads CRM records. Nothing downstream has to know which
   half of the funnel it is reading. */
export function metricTotals(spendRows, leadTotals) {
  const t = {
    spend: 0,
    impressions: 0,
    reach: 0,
    clicks: 0,
    linkClicks: null,
    lpViews: null,
    videoViews3s: null,
    videoPlays: null,
    videoThruplays: null,
    metaPurchases: null,
    metaPurchaseValue: null,
  };

  (spendRows || []).forEach((r) => {
    t.spend += Number(r.spend) || 0;
    t.impressions += Number(r.impressions) || 0;
    t.reach += Number(r.reach) || 0;
    t.clicks += Number(r.clicks) || 0;
    /* Added only where the row actually carries it. A row synced before these
       fields existed contributes nothing rather than a nought, so a fortnight
       that is half old rows and half new does not report half the clicks it
       had — it reports the clicks it knows about, over a window the screen
       says is only partly covered. */
    const add = (key, v) => {
      if (v == null) return;
      t[key] = (t[key] || 0) + (Number(v) || 0);
    };
    add("linkClicks", r.linkClicks);
    add("lpViews", r.lpViews);
    add("videoViews3s", r.videoViews3s);
    add("videoPlays", r.videoPlays);
    add("videoThruplays", r.videoThruplays);
    add("metaPurchases", r.purchases);
    add("metaPurchaseValue", r.purchaseValue);
  });

  return {
    ...t,
    // The link click count is what CTR (link) and CPC (link) are measured on.
    // Falling back to all clicks would quietly change what the figure means,
    // so it is left unknown instead.
    leads: leadTotals?.leads || 0,
    paid: leadTotals?.paid || 0,
    converted: leadTotals?.converted || 0,
    revenue: leadTotals?.revenue || 0,
    hcRevenue: leadTotals?.hcRevenue || 0,
    hcMissing: leadTotals?.hcMissing || 0,
    // The programme money the coaches recorded; ROAS is backend / (spend - revenue) - see lib/roas.js.
    backend: leadTotals?.backend ?? leadTotals?.hcRevenue ?? 0,
    value: leadTotals?.value ?? leadTotals?.revenue ?? 0,
  };
}

/* SEVERAL ADS READ AS ONE THING.

   The only reason to merge copies of a creative is to ask what the whole
   creative cost and what it returned. Adding the totals and computing the
   rates once is the only way that is honest: a family's ROAS is the summed
   value over the summed spend, never the mean of three ROASes weighted by
   nothing, and its cost per lead is the summed spend over the summed leads,
   never an average of averages.

   The nullable fields keep their null-if-nobody-measured meaning. A family
   where no member carries landing page views has none, not nought — the
   same distinction pctOf depends on above. */
const NULLABLE = ["linkClicks", "lpViews", "videoViews3s", "videoPlays", "videoThruplays", "metaPurchases", "metaPurchaseValue"];
const PLAIN = ["spend", "impressions", "reach", "clicks", "leads", "paid", "converted", "revenue", "backend", "value"];

export function sumTotals(list) {
  const out = {};
  PLAIN.forEach((k) => (out[k] = 0));
  NULLABLE.forEach((k) => (out[k] = null));
  (list || []).forEach((t) => {
    if (!t) return;
    PLAIN.forEach((k) => (out[k] += Number(t[k]) || 0));
    NULLABLE.forEach((k) => {
      if (t[k] == null) return;
      out[k] = (out[k] || 0) + (Number(t[k]) || 0);
    });
  });
  return out;
}

/* How much of the detail actually arrived.

   The whole panel is worthless if it is quietly showing a fortnight of which
   only three days carry landing page views. Reported as a share of SPEND
   rather than of rows, because that is the share of the account the figures
   are actually describing. */
export function detailCoverage(spendRows) {
  let total = 0;
  let withDetail = 0;
  let withVideo = 0;
  (spendRows || []).forEach((r) => {
    const s = Number(r.spend) || 0;
    total += s;
    if (r.lpViews != null || r.linkClicks != null) withDetail += s;
    if (r.videoViews3s != null) withVideo += s;
  });
  return {
    spend: total,
    detail: total ? withDetail / total : 0,
    video: total ? withVideo / total : 0,
    complete: total > 0 && withDetail / total > 0.995,
  };
}
