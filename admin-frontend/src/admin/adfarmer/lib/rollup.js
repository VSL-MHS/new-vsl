/* ==========================================================================
   CODE ROLLUP

   Every ad name carries a concept code and a format code. Rolling spend and
   leads up by those codes answers the question that decides what gets shot
   next: which angle earns, and which way of filming it earns.

   Ads with no concept or format are not dropped — they are grouped under
   "Testimonial" (which has neither by design) or "no code", so the totals
   always reconcile against the campaign view.
   ========================================================================== */

import { diagnose } from "./diagnose.js";
import { PLAIN_KIND, adKind, kindLabel } from "./model.js";
import { costMetrics } from "./spend.js";

export const TESTIMONIAL_KEY = "__testimonial__";
export const REELS_KEY = "__reels__";
export const CAROUSEL_KEY = "__carousel__";
export const POST_KEY = "__post__";
export const NO_CODE_KEY = "__none__";

// The bucket each ad kind rolls into, and what its row is called.
const KIND_BUCKETS = {
  isTestimonial: { key: TESTIMONIAL_KEY, label: "Testimonial ads" },
  isReels: { key: REELS_KEY, label: "Reels" },
  isCarousel: { key: CAROUSEL_KEY, label: "Carousels" },
  isPost: { key: POST_KEY, label: "Image posts" },
};

function blank(key, label) {
  return {
    key,
    code: null,
    label,
    ads: 0,
    live: 0,
    spend: 0,
    leads: 0,
    created: 0,
    consulted: 0,
    converted: 0,
    paid: 0,
    revenue: 0,
    backend: 0,
    value: 0,
  };
}

/*
  kind: "concept" | "format"
  Returns one row per code, sorted by spend then leads, with CPL / ROAS
  derived the same way the per-ad table derives them.
*/
/* THREE THINGS ABOUT A CREATIVE, NOT TWO — and the tables were two.

   Who it is talking to, what it argues, how it looks. The persona has
   been in the ad's name and in the code list since it was added, and it
   was the only one of the three with nowhere to be added up: the whole
   reason for having it is that two ads making the same argument in the
   same shape earn differently depending on who they are for. */
const ROLLUP_FIELDS = { persona: "personas", concept: "concepts", format: "formats" };

/* BY CATEGORY IS ITS OWN TABLE.

   Testimonial, Reels, Carousel and Post used to sit as extra rows at the bottom of the persona,
   angle and format tables (they carry none of those codes), which made each of the three
   half about something else. They now have a table of their own — kind "category" — and are
   left out of the other three. An ad with no kind is an OG ad, named so that it adds up
   beside the others. */
export function codeRollup(data, kind, leadAgg, spendAgg) {
  const byCategory = kind === "category";
  const byAvatar = kind === "avatar";
  const field = ROLLUP_FIELDS[kind] ? kind : "format";
  const codes = data[ROLLUP_FIELDS[field]] || [];
  const labelFor = Object.fromEntries(codes.map((c) => [c.code, c.label]));

  const rows = new Map();
  const bucketFor = (ad) => {
    /* BY AVATAR: who the ad is aimed at, as the Ad Script page names them. A
       free-text pick rather than a code list, so the row is the name itself,
       and ads with none chosen are kept in a row of their own so the table
       still adds up. */
    if (byAvatar) {
      const name = String(ad.avatar || "").trim();
      const key = name || NO_CODE_KEY;
      if (!rows.has(key)) rows.set(key, blank(key, name || "No avatar"));
      return rows.get(key);
    }
    if (byCategory) {
      const label = kindLabel(ad);
      if (!rows.has(label)) {
        const r = blank(label, label === PLAIN_KIND ? "OG ads" : label);
        r.short = label === PLAIN_KIND ? "OG" : adKind(ad)?.short || null;
        rows.set(label, r);
      }
      return rows.get(label);
    }
    if (ad[field]) {
      const code = ad[field];
      if (!rows.has(code)) {
        const r = blank(code, labelFor[code] || "—");
        r.code = code;
        rows.set(code, r);
      }
      return rows.get(code);
    }
    /* Testimonials, reels, carousels and image posts deliberately carry
       neither code — they are a kind, not an argument — so each gets a bucket
       of its own. Anything else without a code is a gap worth seeing rather
       than hiding, and letting a kind fall in there would bury it. */
    const kind = adKind(ad);
    // A testimonial, reel, carousel or post has its own table (By category) — not a row here.
    if (kind) return null;
    const bucket = kind ? KIND_BUCKETS[kind.key] : null;
    const key = bucket ? bucket.key : NO_CODE_KEY;
    if (!rows.has(key)) {
      const row = blank(key, bucket ? bucket.label : "No code on the ad");
      // The short code the tables print where a C or F code would go.
      row.short = kind ? kind.short : null;
      rows.set(key, row);
    }
    return rows.get(key);
  };

  data.ads.forEach((ad) => {
    const r = bucketFor(ad);
    if (!r) return;
    r.ads += 1;
    if (ad.status === "Active") r.live += 1;

    const l = leadAgg?.byAd?.get(ad.id);
    if (l) {
      r.leads += l.leads;
      r.created += l.created;
      r.consulted += l.consulted;
      r.converted += l.converted;
      r.paid += l.paid;
      r.revenue += l.revenue;
      r.backend += l.backend || 0;
      r.value += l.value != null ? l.value : l.revenue;
    }
    const s = spendAgg?.byAd?.get(ad.id);
    if (s) r.spend += s.spend;
  });

  return [...rows.values()]
    .map((r) => ({ ...r, ...costMetrics({ spend: r.spend }, r) }))
    .sort((a, b) => b.spend - a.spend || b.leads - a.leads || b.ads - a.ads);
}

export function rollupTotals(rows) {
  return rows.reduce(
    (acc, r) => ({
      ads: acc.ads + r.ads,
      spend: acc.spend + r.spend,
      leads: acc.leads + r.leads,
      paid: acc.paid + r.paid,
      revenue: acc.revenue + r.revenue,
    }),
    { ads: 0, spend: 0, leads: 0, paid: 0, revenue: 0 }
  );
}

/* ==========================================================================
   TESTIMONIALS

   A testimonial is a person, not an ad. The same story gets cut into a new ad
   whenever it is moved into a fresh set — V5 runs as AD056 in the testimonial
   set and again as AD077 in the winner set — so asking "which testimonials
   are working" means rolling up by the VERSION, not by the ad. Read per-ad,
   V5's 116 leads and its other 183 look like two middling ads instead of the
   one strong story they are.
   ========================================================================== */

export function testimonialRollup(data, leadAgg, spendAgg) {
  const rows = new Map();

  data.ads
    .filter((a) => a.isTestimonial)
    .forEach((ad) => {
      const version = (ad.testimonialVersion || "V?").toUpperCase();
      if (!rows.has(version)) {
        rows.set(version, {
          version,
          ads: [],
          live: 0,
          spend: 0,
          leads: 0,
          created: 0,
          paid: 0,
          revenue: 0,
          backend: 0,
          value: 0,
          converted: 0,
        });
      }
      const row = rows.get(version);
      row.ads.push(ad);
      if (ad.status === "Active") row.live += 1;

      const lead = leadAgg?.byAd?.get(ad.id);
      if (lead) {
        row.leads += lead.leads;
        row.created += lead.created;
        row.paid += lead.paid;
        row.revenue += lead.revenue;
        row.converted += lead.converted || 0;
        row.backend += lead.backend || 0;
        row.value += lead.value != null ? lead.value : lead.revenue;
      }
      row.spend += spendAgg?.byAd?.get(ad.id)?.spend || 0;
    });

  return [...rows.values()]
    .map((r) => ({
      ...r,
      count: r.ads.length,
      // Spend is usually recorded per ad set, so most testimonials will show
      // leads without a cost. Paid-per-lead still ranks them honestly.
      ...costMetrics({ spend: r.spend }, r),
      payRate: r.leads ? r.paid / r.leads : null,
    }))
    .sort((a, b) => b.paid - a.paid || b.leads - a.leads || a.version.localeCompare(b.version));
}

/* The bar a testimonial is measured against: how often a testimonial lead
   pays, pooled across every story with enough leads to count.

   Pooled rather than the median of the per-story rates. With nine versions
   either would do, but with two the median sits exactly between them and
   neither can ever be meaningfully above it — a comparison that cannot
   produce a verdict is not a comparison. Pooling also weights a story with
   300 leads above one with 30, which is the right way round.
*/
export const TESTIMONIAL_MIN_LEADS = 25;

export function baselinePayRate(rows) {
  const judged = rows.filter((r) => r.leads >= TESTIMONIAL_MIN_LEADS);
  const leads = judged.reduce((n, r) => n + r.leads, 0);
  return leads ? judged.reduce((n, r) => n + r.paid, 0) / leads : 0;
}

/* A story's score, on the same verdict as every ad.

   Each story against all the testimonial stories together, the way an ad
   is measured against its set — so a story reads on the same 1-100 scale,
   with the same floors and the same lines, as the ads it is made of. It
   used to have a scale of its own (cut more of this at 1.1x a pooled rate,
   retire at 0.75x), which put a fourth set of thresholds on a fourth page. */
export function storyVerdict(row, rows) {
  const pool = (rows || []).reduce(
    (t, r) => ({ leads: t.leads + (r.leads || 0), paid: t.paid + (r.paid || 0), converted: t.converted + (r.converted || 0) }),
    { leads: 0, paid: 0, converted: 0 },
  );
  // Carries the story's lead rate, so its badge is filled or outlined like every other.
  const v = diagnose(row, pool.leads ? pool : null);
  return v ? { ...v, optIns: row.leads || 0, leadRate: row.leads ? (row.paid || 0) / row.leads : null } : v;
}
