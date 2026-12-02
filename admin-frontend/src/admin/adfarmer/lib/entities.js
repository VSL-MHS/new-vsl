/* ==========================================================================
   EVERY THING THAT CAN BE MEASURED, MEASURED THE SAME WAY

   The account is not one funnel. It is forty ads inside eleven ad sets inside
   six campaigns, and the same ad copy running under four different numbers —
   and a question about it lands on one of those levels without ever saying
   which. "Is the testimonial working" is a question about a CONCEPT. "Why is
   AS009 slow" is about an ad set. "Which headline pulls" is about a piece of
   text that never had a row of its own anywhere.

   So every level is built the same shape: a bucket of spend, a bucket of
   leads, and the nineteen metrics computed over both. Nothing downstream —
   the ranking, the chat, the tables — has to know which level it is holding.

   WHY THE TEXT IS A LEVEL

   The primary text and the headline are written once and then run under a
   dozen ad numbers. Judged one number at a time, a line that has taken four
   hundred leads across five ads reads as five thin, unjudgeable rows; judged
   as itself it is the best-evidenced thing in the account. Nothing in the app
   could see that, because nothing ever added the copy up.
   ========================================================================== */

import { detailCoverage, metricRows, metricTotals } from "./metrics.js";
import { conversionIso } from "./leads.js";

const upper = (v) => String(v || "").trim().toUpperCase();
const clean = (v) => String(v || "").replace(/\s+/g, " ").trim();

/* The levels, and how a row of the register is put into a bucket at each.

   `of` returns the KEY, and `label` says how it is written on a screen.
   A key of null means the row does not belong at this level at all — an ad
   with no headline recorded is not a headline. */
export const LEVELS = {
  ad: {
    key: "ad",
    one: "ad",
    many: "ads",
    of: (ad) => ad?.id || null,
    label: (ad) => ad?.number || "—",
    sub: (ad) => ad?.adName || "",
  },
  adset: {
    key: "adset",
    one: "ad set",
    many: "ad sets",
    of: (ad) => ad?.adsetId || null,
    label: (ad, data) => nameOf(data?.adsets, ad?.adsetId),
    sub: () => "",
  },
  campaign: {
    key: "campaign",
    one: "campaign",
    many: "campaigns",
    of: (ad) => ad?.campaignId || null,
    label: (ad, data) => nameOf(data?.campaigns, ad?.campaignId),
    sub: () => "",
  },
  headline: {
    key: "headline",
    one: "headline",
    many: "headlines",
    of: (ad) => (clean(ad?.headline) ? `h:${clean(ad.headline).toLowerCase()}` : null),
    label: (ad) => clean(ad?.headline),
    sub: () => "headline",
  },
  text: {
    key: "text",
    one: "primary text",
    many: "primary texts",
    /* Keyed on the whole line, not on an opening fragment. Two ads sharing
       the first sentence and diverging after it are two different arguments,
       and merging them would put the credit on whichever one happened to be
       written first. */
    of: (ad) => (clean(ad?.primaryText) ? `t:${clean(ad.primaryText).toLowerCase()}` : null),
    label: (ad) => clean(ad?.primaryText),
    sub: () => "primary text",
  },
  /* WHO IT IS FOR — see DEFAULT_PERSONAS. Rolled up exactly as the angle
     and the format are, because the question is the same one: which of
     these is buying leads, and which is not worth making again. */
  persona: {
    key: "persona",
    one: "persona",
    many: "personas",
    of: (ad) => (ad?.persona ? `p:${upper(ad.persona)}` : null),
    label: (ad, data) => codeLabel(data?.personas, ad?.persona) || upper(ad?.persona),
    sub: () => "persona",
  },
  concept: {
    key: "concept",
    one: "concept",
    many: "concepts",
    of: (ad) => (ad?.concept ? `c:${upper(ad.concept)}` : null),
    label: (ad, data) => codeLabel(data?.concepts, ad?.concept) || upper(ad?.concept),
    sub: () => "concept",
  },
  format: {
    key: "format",
    one: "format",
    many: "formats",
    of: (ad) => (ad?.format ? `f:${upper(ad.format)}` : null),
    label: (ad, data) => codeLabel(data?.formats, ad?.format) || upper(ad?.format),
    sub: () => "format",
  },
};

/* The number, then the name — but only once.

   Meta names carry their own number ("AS006_Male_Broad_Audience"), so
   joining the two produced "AS006 AS006_Male_Broad_Audience" on every
   line of every table. */
function nameOf(list, id) {
  const hit = (list || []).find((x) => x.id === id);
  if (!hit) return "—";
  const number = String(hit.number || "");
  const name = String(hit.name || "").replace(new RegExp(`^${number}[_\\s-]*`, "i"), "");
  return [number, name].filter(Boolean).join(" ");
}

function codeLabel(list, code) {
  const hit = (list || []).find((x) => upper(x.code) === upper(code));
  return hit ? `${upper(code)} ${hit.label || hit.name || ""}`.trim() : "";
}

/* THE COPY, FROM WHICHEVER SIDE HAS IT.

   An ad built in the Builder carries its headline and primary text in the
   register. An ad built in Ads Manager — which is most of them — carries
   nothing here, and the copy levels would simply skip it: a page reporting
   "which headline works" while silently ignoring two thirds of the account
   is worse than one that does not offer the question.

   The register WINS where it has an answer. It is what somebody typed on
   purpose, against a field pulled back off a live ad that may have been
   edited since — and where the two disagree, the deliberate one is the one
   a person will recognise. */
export function withCopy(data, adFacts) {
  if (!data?.ads?.length || !adFacts) return data;
  return {
    ...data,
    ads: data.ads.map((a) => {
      const fact = adFacts[upper(a.number)];
      if (!fact) return a;
      return {
        ...a,
        headline: clean(a.headline) || clean(fact.title),
        primaryText: clean(a.primaryText) || clean(fact.body),
        videoId: a.videoId || fact.videoId || null,
        thumb: a.thumb || fact.thumb || null,
      };
    }),
  };
}

const within = (iso, win) => !!iso && (!win || (iso >= win.from && iso <= win.to));

/* One bucket per key, at whichever level was asked for.

   Both feeds are joined through the register's ad NUMBER, which is the only
   key the two sides share: the sheet writes it into utm_content and Meta
   writes it into the ad name. A row naming a number the register has never
   heard of is kept aside rather than dropped — an ad running in Ads Manager
   that nobody logged here is a real thing that has really spent money, and
   silently leaving it out of a total is how a page comes to disagree with
   Ads Manager by eleven thousand rupees. */
export function bucketsFor(level, { data, leadRows, spendRows, win, was, only } = {}) {
  const spec = LEVELS[level] || LEVELS.ad;
  /* `only` filters on the AD, before anything is bucketed. Filtering after
     the fact would be wrong at every level above the ad: an ad set's cost
     per lead is the cost of the whole set, and dropping its paused ads
     afterwards would leave their spend in the total and their leads out. */
  const kept = only ? (data?.ads || []).filter(only) : data?.ads || [];
  const adByNumber = new Map(kept.map((a) => [upper(a.number), a]));

  const buckets = new Map();
  const orphans = { spend: 0, leads: 0, numbers: new Set() };

  const touch = (key, ad) => {
    if (!buckets.has(key)) {
      buckets.set(key, {
        key,
        level: spec.key,
        label: spec.label(ad, data),
        sub: spec.sub(ad, data),
        ad: spec.key === "ad" ? ad : null,
        ads: new Set(),
        now: { spend: [], leads: { leads: 0, paid: 0, converted: 0, revenue: 0, backend: 0, hcRevenue: 0, hcMissing: 0 } },
        was: { spend: [], leads: { leads: 0, paid: 0, converted: 0, revenue: 0, backend: 0, hcRevenue: 0, hcMissing: 0 } },
      });
    }
    const b = buckets.get(key);
    if (ad?.number) b.ads.add(upper(ad.number));
    return b;
  };

  const side = (iso) => (within(iso, win) ? "now" : was && within(iso, was) ? "was" : null);

  (spendRows || []).forEach((r) => {
    const which = side(r.iso);
    if (!which) return;
    const ad = adByNumber.get(upper(r.adNumber));
    if (!ad) {
      orphans.spend += Number(r.spend) || 0;
      if (r.adNumber) orphans.numbers.add(upper(r.adNumber));
      return;
    }
    const key = spec.of(ad);
    if (!key) return;
    touch(key, ad)[which].spend.push(r);
  });

  /* A SALE BELONGS TO THE DAY IT WAS MADE.

     The register's rule, set out in lib/leads.js: opt-ins, revenue and
     spend are counted on the day they ARRIVED, conversions on the day the
     CONVERSION happened. Here those are weeks apart by design — a ₹199
     opt-in becoming a programme sale is the business.

     This dated a sale by its opt-in and dropped convOnly rows, the ones
     carrying a sale in from an earlier opt-in. The same fault the run-in
     and the Dashboard's daily chart had; this is the third place it lived,
     and it feeds the metric grid on Insights, so the Sales column there
     would have disagreed with the Sales figure on every other screen.

     Each row is placed on its own terms now: the opt-in in the window it
     arrived in, the sale in the window it landed in. */
  (leadRows || []).forEach((r) => {
    const ad = adByNumber.get(upper(r.adNumber));
    const key = ad ? spec.of(ad) : null;

    if (!r.convOnly) {
      const which = side(r.iso);
      if (which) {
        if (!ad) orphans.leads += 1;
        else if (key) {
          const bucket = touch(key, ad)[which].leads;
          bucket.leads += 1;
          if (r.paid) {
            bucket.paid += 1;
            bucket.revenue += Number(r.amount) || 0;
          }
        }
      }
    }

    // A sale with no readable conversion date rides on its opt-in's day,
    // the same fallback filterByDate makes.
    if (r.converted && ad && key) {
      const when = side(conversionIso(r) || r.iso);
      if (when) {
        const b = touch(key, ad)[when].leads;
        b.converted += 1;
        // What the coach typed as paid - the programme money, as aggregate() in lib/leads.js counts it.
        const amt = Number(r.paidAmount) || 0;
        b.backend += amt;
        if (amt) b.hcRevenue += amt;
        else b.hcMissing += 1;
      }
    }
  });

  const priced = (leads) => ({ ...leads, value: leads.revenue + leads.backend });
  const days = (w) => (w ? w.days || 1 : 1);

  return {
    level: spec,
    orphans: { ...orphans, numbers: [...orphans.numbers] },
    rows: [...buckets.values()].map((b) => {
      const nowT = metricTotals(b.now.spend, priced(b.now.leads));
      const wasT = was ? metricTotals(b.was.spend, priced(b.was.leads)) : null;
      return {
        key: b.key,
        level: b.level,
        label: b.label,
        sub: b.sub,
        ad: b.ad,
        ads: [...b.ads].sort(),
        totals: nowT,
        before: wasT,
        metrics: metricRows(nowT, wasT, { days: days(win), wasDays: days(was) }),
        coverage: detailCoverage(b.now.spend),
      };
    }),
  };
}

// The one metric off a row, by key — the ranking and the chat both need it
// and neither should be reaching into the array itself.
/* THE WINDOW'S OWN FIGURE, not a daily rate.

   metricRows divides the volumes by the days in the window so that two
   windows of different lengths can be compared — which is exactly what the
   metrics panel needs and exactly what nothing here does. A ranking, a
   comparison and a single lookup are all inside ONE window, where dividing
   every row by the same number changes no order and only makes the figure
   disagree with the columns beside it.

   It did: "best ad on results, at 4" sat in a table whose Paid column read
   28, because one was a day and the other was the week. */
export const valueOf = (row, metricKey) => {
  const m = row?.metrics?.find((x) => x.key === metricKey);
  if (!m) return null;
  return (m.perDay && m.total != null ? m.total : m.value) ?? null;
};
export const metricAt = (row, metricKey) => row?.metrics?.find((m) => m.key === metricKey) || null;

/* HOW MUCH EVIDENCE A RATE NEEDS BEFORE IT MAY BE RANKED.

   On its own DENOMINATOR, never on spend. A flat rupee floor is the wrong
   instrument twice over: it is meaningless across accounts, and it lets an
   ad with 700 rupees and 3,000 impressions lead a click-rate table while
   excluding one with 400 rupees and half a million. It did exactly that —
   the first ranking this engine ever printed was topped by an ad with three
   leads to its name.

   A click rate is only as trustworthy as the impressions under it; a cost
   per result is only as trustworthy as the results. So each metric names
   the count it is a ratio of, and the floor is on that. */
const FLOORS = {
  ctr: { field: "impressions", min: 5000, of: "impressions" },
  cpm: { field: "impressions", min: 5000, of: "impressions" },
  frequency: { field: "impressions", min: 5000, of: "impressions" },
  hook: { field: "impressions", min: 5000, of: "impressions" },
  hold: { field: "videoPlays", min: 500, of: "video plays" },
  cpc: { field: "linkClicks", min: 100, of: "clicks" },
  lpLoadRate: { field: "linkClicks", min: 100, of: "clicks" },
  optIn: { field: "lpViews", min: 100, of: "page views" },
  costPerLpView: { field: "lpViews", min: 100, of: "page views" },
  costPerResult: { field: "paid", min: 5, of: "leads" },
  costPerPurchase: { field: "paid", min: 5, of: "leads" },
  roas: { field: "paid", min: 5, of: "leads" },
};

export const floorFor = (metricKey) => FLOORS[metricKey] || null;

/* Ranked on one metric, worst or best first.

   The rows that have not earned an opinion are RETURNED rather than dropped,
   so the screen can say "and four more too thin to judge" instead of quietly
   showing a shorter list. */
export function rank(rows, metricKey, { best = true, floor = floorFor(metricKey) } = {}) {
  const wanted = [];
  const thin = [];
  (rows || []).forEach((r) => {
    const m = metricAt(r, metricKey);
    if (!m || m.value == null || !Number.isFinite(m.value)) return thin.push({ ...r, why: "nothing recorded yet" });
    if (!r.totals.spend) return thin.push({ ...r, why: "no spend" });
    if (floor) {
      const have = r.totals[floor.field];
      if (have == null) return thin.push({ ...r, why: `no ${floor.of} recorded` });
      if (have < floor.min) return thin.push({ ...r, why: `only ${Math.round(have)} ${floor.of}` });
    }
    wanted.push(r);
  });

  const lower = (metricAt(wanted[0] || rows?.[0], metricKey)?.want || "").startsWith("Lower");
  const dir = best === !lower ? -1 : 1;
  wanted.sort((a, b) => (valueOf(a, metricKey) - valueOf(b, metricKey)) * dir);
  return { rows: wanted, thin };
}

/* Everything in one call, because every screen wants all the levels at once
   and building them separately means walking the rows seven times. */
export function measureAll(opts) {
  const out = {};
  Object.keys(LEVELS).forEach((key) => {
    out[key] = bucketsFor(key, opts);
  });
  return out;
}
