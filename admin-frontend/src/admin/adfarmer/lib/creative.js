import { CREATIVE_FIELDS, kindLabel, namesIn } from "./model.js";
import { creativeFamilies } from "./creatives.js";
import { SALES_DAYS } from "./diagnose.js";
import { ageInDays } from "./moves.js";
import { todayIso } from "./daterange.js";
import { adRows } from "./adsdata.js";
import { metricTotals } from "./metrics.js";
import { roasFrom } from "./roas.js";

/* ==========================================================================
   THE CREATIVE, AS OPPOSED TO THE AD

   An ad is a thing Meta delivered. A creative is the thing somebody made:
   an editor cut it, an agency briefed it, it argues one angle at one persona
   in one format. Those two were kept in different places — the ad in this
   register, the creative in a spreadsheet maintained by hand — and the
   spreadsheet then had five columns of performance typed into it that this
   app already knew.

   So the creative's own facts are registered once, in the Builder, with the
   ad; and everything Animus can learn afterwards attaches to it by itself.
   Nothing here is typed twice.

   WHAT BELONGS TO THE CREATIVE AND WHAT BELONGS TO THE AD. Six fields are
   the creative's: who made it, who briefed it, what it is called, what kind
   of thing it is, which file it came from and where it can be watched. The
   persona, the angle and the format were already here — they are segments of
   the ad's own name — and they are not duplicated.
   ========================================================================== */

/* The list itself belongs to the register — see THE CREATIVE'S OWN SIX in
   model.js — and is handed on from here so that everything which reasons
   about a creative has one import and not two. */
export { CREATIVE_FIELDS };

const text = (v) => String(v ?? "").trim();

/* The creative's own fields, blanks removed. An ad registered before any of
   this existed comes back as an empty object rather than six empty strings,
   so "has anybody filled this in" is one question and not six. */
export function creativeOf(ad) {
  const out = {};
  CREATIVE_FIELDS.forEach((k) => {
    const v = text(ad?.[k]);
    if (v) out[k] = v;
  });
  return out;
}

export const hasCreative = (ad) => CREATIVE_FIELDS.some((k) => text(ad?.[k]));

/* ==========================================================================
   WHEN IT WENT LIVE, WHICH IS NOT WHEN IT WAS MADE

   The tracker kept a "due week" column — the week performance was expected,
   typed in by hand and then kept in step by hand. It is not a fact anybody
   should be maintaining: an ad went live the first day Meta spent on it, and
   Meta says so.

   createdAt is the day the NUMBER was issued here, which can be a week
   before delivery and is null for everything that predates this app. It is
   the fallback and it is marked as one.
   ========================================================================== */

export function publishedOn(number, spendRows) {
  const want = String(number || "").toUpperCase();
  if (!want) return null;
  let first = null;
  (spendRows || []).forEach((r) => {
    if (String(r.adNumber || "").toUpperCase() !== want) return;
    if (!(Number(r.spend) > 0) || !r.iso) return;
    if (!first || r.iso < first) first = r.iso;
  });
  return first;
}

/* The review window is the one the score already reads sales over. Fourteen
   days is written down once, in diagnose.js, and this is the second place
   that asks the question rather than the second place that answers it. */
export const REVIEW_DAYS = SALES_DAYS;

/* Three states and nothing in between: it has not run yet; it is running and
   the window is not up; the window is up and the figures mean something.
   "Due" is the day itself, because a review that is due today and one that
   has been ready a fortnight are different news. */
export function reviewAge(published, today = todayIso(), days = REVIEW_DAYS) {
  if (!published) return { state: "unpublished", age: null, left: null, label: "not delivered yet" };
  const age = ageInDays(published, today);
  if (age == null) return { state: "unpublished", age: null, left: null, label: "not delivered yet" };
  if (age > days) return { state: "ready", age, left: 0, label: `${days}-day review ready` };
  if (age === days) return { state: "due", age, left: 0, label: "review due today" };
  const left = days - age;
  return { state: "waiting", age, left, label: `${left} day${left === 1 ? "" : "s"} to go` };
}

/* ==========================================================================
   ONE ROW PER AD, WITH BOTH HALVES ON IT
   ========================================================================== */

export function creativeRows(data, { leadAgg, spendAgg, adFacts = null, whole = null, spendRows = null, standing = null, today = todayIso() } = {}) {
  const rows = adRows(data, leadAgg, spendAgg, adFacts, whole);
  /* WHICH ADS ARE ONE PIECE OF WORK — answered once, in lib/creatives.js,
     and read here rather than worked out again. This counted on the
     creativeId alone, which is three of the four links: an ad built
     straight in Ads Manager and joined by its creative number showed as
     one creative on Ads Data and as two here. */
  const familyOf = new Map();
  creativeFamilies(data).forEach((f) => {
    (f.ads || []).forEach((a) => familyOf.set(a.id, f.key));
  });
  const byNumber = new Map();
  (spendRows || []).forEach((r) => {
    const n = String(r.adNumber || "").toUpperCase();
    if (!n) return;
    if (!byNumber.has(n)) byNumber.set(n, []);
    byNumber.get(n).push(r);
  });

  return rows.map((row) => {
    const number = String(row.ad.number || "").toUpperCase();
    const mine = byNumber.get(number) || [];
    const published = publishedOn(number, mine);
    /* Hook and hold come from Meta's own counts rather than from a column
       somebody typed. Null where Meta has not sent them, never nought — an
       ad with no three-second views recorded has an unknown hook rate, not a
       hook rate of nothing. */
    const totals = metricTotals(mine, row.leads);
    return {
      ...row,
      meta: creativeOf(row.ad),
      /* The creative family, so a winner copy and the test it came from are
         one piece of work. Falls back to the ad itself for anything with no
         link of any kind, which is most of them. */
      family: familyOf.get(row.ad.id) || row.ad.creativeId || row.ad.id,
      published,
      publishedFromMeta: Boolean(published),
      review: reviewAge(published || row.created || null, today),
      hook: rate(totals.videoViews3s, totals.impressions),
      hold: rate(totals.videoThruplays, totals.videoViews3s),
      totals,
      standing: standing ? standing(row.ad) : null,
    };
  });
}

const rate = (part, whole) => (part == null || !whole ? null : (part / whole) * 100);

/* ==========================================================================
   WHICH EDITOR, WHICH ANGLE, WHICH FORMAT

   COUNTED BY CREATIVE AND NOT BY AD. One cut of film becomes three ads the
   moment it is promoted into a winner set and buried into a graveyard, and
   an editor who made one video would otherwise appear to have made three.
   The family is summed as a whole and counted once.

   Angle is the register's `concept`. The word on screen is Angle because
   that is what the people making these call it; the field keeps its own name
   because every ad name ever built carries it.
   ========================================================================== */

export const GROUPS = [
  { key: "editor", label: "Editor", from: "meta" },
  { key: "agency", label: "Agency", from: "meta" },
  /* CATEGORY IS THE KIND. It is not a field anybody fills in: a
     testimonial is a testimonial because the name says Testimonial, and
     everything else is an OG ad. Nothing can be left blank here, so this
     is the one dimension with no Not said row. */
  { key: "kind", label: "Category", from: "kind" },
  { key: "persona", label: "Persona", from: "ad", list: "personas" },
  { key: "concept", label: "Angle", from: "ad", list: "concepts" },
  { key: "format", label: "Format", from: "ad", list: "formats" },
];

export const groupOf = (key) => GROUPS.find((g) => g.key === key) || GROUPS[0];

export const valueOn = (row, key) => {
  const g = groupOf(key);
  if (g.from === "kind") return kindLabel(row.ad);
  return text(g.from === "meta" ? row.meta?.[key] : row.ad?.[key]);
};

/* The family's own facts come from its oldest ad — the original, the one
   somebody actually registered — and its figures from all of them.

   EXCEPT WHERE THE ORIGINAL IS SILENT. A tracker kept by hand names the ad
   whose number happened to be in front of somebody, which is as often the
   winner copy as the test it came from; and an editor named against one ad
   of a family made all of them, because they are one piece of film. So each
   field is taken from the lowest-numbered ad that actually says it, rather
   than from the lowest-numbered ad full stop. Nothing is invented: a field
   no ad in the family says stays unsaid. */
export function families(rows) {
  const byFamily = new Map();
  rows.forEach((row) => {
    const key = row.family;
    if (!byFamily.has(key)) byFamily.set(key, []);
    byFamily.get(key).push(row);
  });
  return [...byFamily.entries()].map(([key, kin]) => {
    const order = [...kin].sort((a, b) => String(a.ad.number).localeCompare(String(b.ad.number)));
    const meta = {};
    CREATIVE_FIELDS.forEach((k) => {
      const said = order.find((r) => r.meta?.[k]);
      if (said) meta[k] = said.meta[k];
    });
    return { key, root: { ...order[0], meta }, kin: order };
  });
}

const sum = (list, read) => list.reduce((t, x) => t + (Number(read(x)) || 0), 0);

/* Added only where it is known, so a group of six creatives of which two
   predate the video counts is not reported as having four-sixths the views
   it had — it is reported on the four it knows about. */
const sumKnown = (list, read) => {
  let t = null;
  list.forEach((x) => {
    const v = read(x);
    if (v == null) return;
    t = (t || 0) + (Number(v) || 0);
  });
  return t;
};

export function groupCreatives(rows, key, { labels = null } = {}) {
  const out = new Map();
  families(rows).forEach((fam) => {
    const value = valueOn(fam.root, key);
    const id = value || "";
    if (!out.has(id)) out.set(id, []);
    out.get(id).push(fam);
  });

  return [...out.entries()]
    .map(([value, fams]) => {
      const kin = fams.flatMap((f) => f.kin);
      const spend = sum(kin, (r) => r.cost?.spend);
      const leads = sum(kin, (r) => r.leads?.paid);
      const optIns = sum(kin, (r) => r.leads?.leads);
      const sales = sum(kin, (r) => r.leads?.converted);
      const value$ = sum(kin, (r) => r.leads?.value);
      const tripwire = sum(kin, (r) => r.leads?.revenue);
      const programme = sum(kin, (r) => r.leads?.backend);
      const views3s = sumKnown(kin, (r) => r.totals?.videoViews3s);
      const thru = sumKnown(kin, (r) => r.totals?.videoThruplays);
      const impressions = sum(kin, (r) => r.totals?.impressions);
      /* WEIGHTED BY WHAT EACH AD ACTUALLY SPENT.

         A plain average counts a ₹65 ad and a ₹70,000 one equally, and most
         editors have far more of the first kind — so Muthu, whose AD173
         carries nearly her whole budget at 71, came out at 40 behind three
         ads that spent a few hundred rupees each and died at 25. Kamesh,
         with one middling ad and nothing else to drag him down, led the
         table on 57 with no sales at all and a return of 0.25x.

         An editor's number should say how good the money their work is
         spending is, so each ad counts in proportion to the money behind it.
         Whole-life spend, because the score is a whole-life reading and a
         fortnight's spend against a lifetime's score is the mismatch that
         made the Creative page print 0.45x for a 0.24x creative.

         Where nothing has spent at all the plain average is kept: ads nobody
         funded are all the evidence there is, and nought weights would
         otherwise throw the number away entirely. */
      const scored = kin
        .map((r) => ({ score: r.standing?.score, spend: r.life?.spend ?? r.cost?.spend ?? 0 }))
        .filter((x) => x.score != null && Number.isFinite(x.score));
      const behind = scored.reduce((t, x) => t + (x.spend > 0 ? x.spend : 0), 0);
      const scoreOfGroup = !scored.length
        ? null
        : Math.round(
            behind > 0
              ? scored.reduce((t, x) => t + x.score * (x.spend > 0 ? x.spend : 0), 0) / behind
              : scored.reduce((t, x) => t + x.score, 0) / scored.length
          );
      return {
        key,
        value,
        label: value ? labels?.[value] || value : "Not said",
        said: Boolean(value),
        creatives: fams.length,
        ads: kin.length,
        live: kin.filter((r) => r.ad.status === "Active").length,
        spend,
        optIns,
        leads,
        sales,
        value$,
        cpl: leads ? spend / leads : null,
        roas: roasFrom(spend, tripwire, programme),
        salesPerLead: leads ? (sales / leads) * 100 : null,
        hook: rate(views3s, impressions),
        hold: rate(thru, views3s),
        score: scoreOfGroup,
        scoredAds: scored.length,
      };
    })
    .sort((a, b) => b.spend - a.spend);
}

/* ==========================================================================
   WHEN A GROUP IS TOO SMALL TO MEAN ANYTHING

   Two creatives and one sale is not evidence that an editor is good, and a
   table that ranks on it will send somebody to brief more of the wrong work.
   The figure is still printed — it is what happened — but it is marked as
   thin, and the screen says so in words rather than leaving a reader to
   notice the n.

   The same ten leads the score waits for before it will call anything best.
   ========================================================================== */

export const ENOUGH_LEADS = 10;

/* WHAT A SEARCH ON THIS PAGE LOOKS AT.

   One list, read in one place, because the page asks this twice: once to
   filter the list, and once to work out what the filters are keeping FROM
   it. Two copies of the fields would mean a search that finds a match in
   one and not the other.

   The creative's own number is in here too, which is what makes "114"
   ambiguous — it is both AD114's ad number and AD176's creative number, and
   both answers are right. See the `held` note in views/Creative.jsx, which
   is the other place this question gets asked. */
export const SEARCHES = ["number", "adName", "creativeNo", "title", "editor", "agency", "rawFile"];

export function creativeMatches(ad, q, meta = null) {
  const term = String(q ?? "").trim().toLowerCase();
  if (!term) return true;
  if (!ad) return false;
  const m = meta || creativeOf(ad);
  return [...SEARCHES.map((k) => ad[k] ?? m[k]), kindLabel(ad)]
    .filter(Boolean)
    .some((s) => String(s).toLowerCase().includes(term));
}

export const ENOUGH_CREATIVES = 3;

export const thinness = (g) =>
  g.creatives < ENOUGH_CREATIVES || g.leads < ENOUGH_LEADS
    ? `${g.creatives} creative${g.creatives === 1 ? "" : "s"} and ${g.leads} lead${g.leads === 1 ? "" : "s"} — too little to read`
    : null;

/* EVERY NAME A PICKER SHOULD OFFER.

   The register's own list first — kept on Strategy, in the order somebody
   put them there — and then anything an ad carries that is not on it.
   That second half matters: a name recorded before the list existed, or
   added in passing through a picker, must not vanish from the control
   that is meant to be showing it.

   A field with no list of its own is all second half, which is how this
   behaved before there were lists at all. */
export function knownValues(data, key) {
  const seen = new Map();
  namesIn(data, key).forEach((v) => seen.set(v.toLowerCase(), v));
  (data?.ads || []).forEach((ad) => {
    const v = text(ad?.[key]);
    if (!v) return;
    /* The first spelling wins. Somebody typing "rahul" a month after the list
       learned "Rahul" is the same editor, and the list should not start
       shouting the typo back at them. */
    const k = v.toLowerCase();
    if (!seen.has(k)) seen.set(k, v);
  });
  return [...seen.values()];
}

/* ==========================================================================
   WHICH KIND OF AD THE WINDOW'S LEADS CAME FROM

   The tiles say how many leads arrived. They do not say what sort of film
   brought them, and that is the question asked straight afterwards: was it
   the testimonials again, or did the reels do something.

   Read off the aggregate's own per-ad buckets rather than counted again from
   the rows. Those buckets are what every figure above this is built from, so
   a strip built the same way cannot disagree with the tiles it sits under —
   and it inherits, free, the window's handling of a sale that landed inside
   it from a lead that arrived before. Counting the rows again here would
   have got that wrong in a way nobody would have spotted for weeks.

   Leads with no ad behind them are kept apart rather than dropped: they are
   real leads, they are simply not attributable, and a strip that silently
   excluded them would not add up to the tile above it. */
export function leadsByKind(agg, data) {
  const byId = new Map((data?.ads || []).map((a) => [a.id, a]));
  const out = new Map();
  const add = (row, b) => {
    row.leads += b.leads || 0;
    row.paid += b.paid || 0;
    row.converted += b.converted || 0;
  };

  (agg?.byAd || new Map()).forEach((bucket, adId) => {
    const ad = byId.get(adId);
    if (!ad) return;
    const kind = kindLabel(ad);
    if (!out.has(kind)) out.set(kind, { kind, leads: 0, paid: 0, converted: 0 });
    add(out.get(kind), bucket);
  });

  const untraced = { kind: null, leads: 0, paid: 0, converted: 0 };
  (agg?.unmatched || new Map()).forEach((bucket) => add(untraced, bucket));

  return {
    /* Most paid leads first. "Leads" means the paid ones everywhere else in
       the app, so it is what this is ranked on too. */
    list: [...out.values()].sort((a, b) => b.paid - a.paid || b.leads - a.leads || a.kind.localeCompare(b.kind)),
    untraced,
  };
}
