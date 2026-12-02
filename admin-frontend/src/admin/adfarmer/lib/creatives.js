/* ==========================================================================
   CREATIVE FAMILIES — one video, however many ad numbers it wears

   AD056 was made in AS007, promoted into AS010 as AD077, and duplicated into
   a C005 set as AD087. That is one piece of film and three rows, and every
   screen in this app reports it as three: 185 leads here, 211 there, 8 over
   there. The question "how is that testimonial doing" has never had an
   answer, because nothing added them up.

   WHY THE LINK IS TWO LINKS

   The register has been filled from two directions and each left its own
   mark. Ads copied through the Builder share a creativeId — that is what the
   Library's "2 versions" badge counts. Ads reconstructed from their Meta
   names carry only the D-marker parsed out of the name, and get a fresh
   creativeId of their own because nothing at import time knew any better.

   On the real account AD056 and AD077 share cr_testi_v5, while AD087 has a
   creativeId all its own and duplicateOf: ["AD056"]. Follow either link
   alone and the family comes back incomplete — creativeId misses AD087, the
   D-marker misses AD077, and only the union of the two is the truth.

   So this is a connected-components walk rather than a group-by. Every ad is
   a node; a shared creativeId is an edge, a sourceAdId is an edge, and every
   number in duplicateOf is an edge. Whatever ends up in one component is one
   creative, and typing ANY number in it must find the whole thing — which is
   what makes AD077 and AD087 answer to a search for AD056.
   ========================================================================== */

import { creativeNoKey, parseDupChain } from "./model.js";

const upper = (v) => String(v || "").trim().toUpperCase();

/* Union-find, because the links arrive in no particular order.

   AD087 can be read before AD056 exists in the map, and a copy of a copy
   joins two families that were separate a moment ago. Merging as the edges
   come in and resolving at the end is the only way that does not depend on
   the order the register happens to be stored in. */
function unionFind(ids) {
  const parent = new Map(ids.map((id) => [id, id]));
  const find = (id) => {
    let root = id;
    while (parent.get(root) !== root) root = parent.get(root);
    // Flatten on the way back, so a long chain of copies stays cheap.
    let walk = id;
    while (parent.get(walk) !== root) {
      const next = parent.get(walk);
      parent.set(walk, root);
      walk = next;
    }
    return root;
  };
  const union = (a, b) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent.set(ra, rb);
  };
  return { find, union };
}

/* Every ad that shares a creative with this one, including itself.

   Ads with no links at all still come back as a family of one. A creative
   used once is not a special case — it is the ordinary case, and the screen
   should be able to show it beside a family of four without asking whether
   it counts. */
export function creativeFamilies(data) {
  const ads = data?.ads || [];
  if (!ads.length) return [];

  const byId = new Map(ads.map((a) => [a.id, a]));
  const byNumber = new Map(ads.map((a) => [upper(a.number), a]));
  const { find, union } = unionFind(ads.map((a) => a.id));

  // Edge one: the Builder's own link, which the Library already counts.
  const firstWithCreative = new Map();
  ads.forEach((a) => {
    if (!a.creativeId) return;
    const seen = firstWithCreative.get(a.creativeId);
    if (seen) union(a.id, seen);
    else firstWithCreative.set(a.creativeId, a.id);
  });

  /* A SHARED NUMBER IS AN EDGE.

     The three links above all come from this app making the copy. An ad
     built straight in Ads Manager has none of them: its own creativeId,
     no source, nothing in its name — so one film running as three ads
     counted as three creatives, and the editor who cut it appeared to
     have made three.

     The creative's own number is what somebody writes down to say they
     are the same film, so it joins them. It is also the only one of the
     four that can be taken back: retype the number and the link goes
     with it, which is the right property for the one edge a person
     draws by hand. */
  const firstWithNumber = new Map();
  ads.forEach((a) => {
    const no = creativeNoKey(a.creativeNo);
    if (!no) return;
    const seen = firstWithNumber.get(no);
    if (seen) union(a.id, seen);
    else firstWithNumber.set(no, a.id);
  });

  ads.forEach((a) => {
    // Edge two: the copy knows which row it came from.
    if (a.sourceAdId && byId.has(a.sourceAdId)) union(a.id, a.sourceAdId);
    /* Edge three: the marker in the name, which is all an imported ad has.
       The whole chain is walked, not just the last hop — a copy of a copy
       reads D45|85 and belongs to the family that AD045 started. */
    const chain = a.duplicateOf?.length ? a.duplicateOf : parseDupChain(a.adName);
    (chain || []).forEach((number) => {
      const other = byNumber.get(upper(number));
      if (other) union(a.id, other.id);
    });
  });

  const groups = new Map();
  ads.forEach((a) => {
    const root = find(a.id);
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root).push(a);
  });

  return [...groups.values()].map((members) => {
    const ordered = [...members].sort((a, b) => upper(a.number).localeCompare(upper(b.number)));
    return {
      key: originalOf(ordered, byId, byNumber).id,
      root: originalOf(ordered, byId, byNumber),
      ads: ordered,
      numbers: ordered.map((a) => upper(a.number)),
      copies: ordered.length - 1,
    };
  });
}

/* ==========================================================================
   WHICH OF THEM IS THE ORIGINAL

   This used to be "the lowest number", on the reasoning that ad numbers are
   issued in sequence so a copy always gets a higher one than the ad it came
   from. That is a sound rule and it is not true of this register.

   AD027's name is AD027|C004|AS010|Testimonial|V20|D173 — it is the winner
   copy of AD173, carrying a number from the low twenties that was issued
   long after AD173's. Sixteen families are the same shape. So the card for
   that creative called itself AD027, printed the family's 152 leads and
   ₹5.2 lakh beside AD027's own score of 29, and badged the best testimonial
   on the account KILL.

   The links were there the whole time — AD027.sourceAdId points straight at
   AD173 — and the ordering simply preferred a heuristic to the record. So
   the record is asked first: the original is the member that is not a copy
   of another member. The number ordering stays as the tie-break, for a
   family whose links are missing or whose copies point at each other in a
   ring, which is the case the old rule was reaching for.
   ========================================================================== */
function originalOf(ordered, byId, byNumber) {
  const mine = new Set(ordered.map((a) => a.id));
  const parentOf = (a) => {
    if (a.sourceAdId && a.sourceAdId !== a.id && mine.has(a.sourceAdId)) return a.sourceAdId;
    const chain = a.duplicateOf?.length ? a.duplicateOf : parseDupChain(a.adName);
    for (const number of chain || []) {
      const other = byNumber.get(upper(number));
      if (other && other.id !== a.id && mine.has(other.id)) return other.id;
    }
    return null;
  };
  // Already in number order, so the tie-break is free.
  const roots = ordered.filter((a) => !parentOf(a));
  return roots[0] || ordered[0];
}

// Which family a given ad number belongs to. The point of the whole file:
// AD077 and AD087 both answer to AD056, and to each other.
export function familyOf(families, number) {
  const want = upper(number);
  return families.find((f) => f.numbers.includes(want)) || null;
}

const BLANK = { leads: 0, created: 0, failed: 0, paid: 0, converted: 0, merged: 0, revenue: 0, backend: 0, value: 0 };

/* The family's figures, added up.

   Spend and leads both, because the only reason to merge a creative is to
   ask what it cost and what it returned as ONE thing. Adding buckets is safe
   in a way averaging rates never is: a family's ROAS has to be computed from
   the summed value over the summed spend, not from the mean of three ROASes
   weighted by nothing. */
export function mergeStats(family, leadAgg, spendAgg) {
  const leads = { ...BLANK };
  let spend = 0;
  (family?.ads || []).forEach((ad) => {
    const b = leadAgg?.byAd?.get(ad.id);
    if (b) Object.keys(BLANK).forEach((k) => (leads[k] += b[k] || 0));
    spend += spendAgg?.byAd?.get(ad.id)?.spend || 0;
  });
  return { leads, spend };
}

/* Where the family lives now, said once.

   A creative promoted and then duplicated sits in three ad sets, and naming
   all three is the answer to "where is this running" — which is the second
   thing anyone asks after "how is it doing". */
export function setsOf(family, data) {
  const byId = new Map((data?.adsets || []).map((s) => [s.id, s]));
  const seen = new Map();
  (family?.ads || []).forEach((ad) => {
    const set = byId.get(ad.adsetId);
    if (set && !seen.has(set.id)) seen.set(set.id, set);
  });
  return [...seen.values()].sort((a, b) => upper(a.number).localeCompare(upper(b.number)));
}

// How many of the family are still switched on — a family of four with none
// running is a different thing from one with all four live.
export const liveIn = (family) => (family?.ads || []).filter((a) => a.status === "Active").length;

/* One row per creative, shaped exactly like an ad row.

   Deliberately the same shape, so the ranking, the search and the columns
   built for single ads all work on families without knowing they are looking
   at one. A merged row is not a different kind of thing — it is the same
   question asked of three ad numbers at once.

   The ROAS is computed from the summed value over the summed spend, never
   from the mean of the members' rates: averaging three ROASes weights a
   creative that spent two rupees the same as one that spent ninety thousand.
   costMetrics does that for us as long as it is handed totals. */
export function familyRows(data, leadAgg, spendAgg, adFacts = null, costMetrics) {
  const families = creativeFamilies(data);
  const byId = new Map((data?.campaigns || []).map((c) => [c.id, c]));

  return families.map((family) => {
    const { leads, spend } = mergeStats(family, leadAgg, spendAgg);
    const sets = setsOf(family, data);
    const cost = costMetrics({ spend }, leads);
    /* The EARLIEST birthday in the family, which is when the creative
       started running — not when its most recent copy was made. A
       testimonial first cut in July is a July creative however many times it
       has been duplicated since. */
    const made = family.ads
      .map((ad) => {
        const fact = adFacts?.[upper(ad.number)];
        return fact?.created || (ad.createdAt ? String(ad.createdAt).slice(0, 10) : "");
      })
      .filter(Boolean)
      .sort()[0] || "";

    return {
      family,
      // `ad` and `adset` so every helper written for a single ad still works.
      ad: family.root,
      adset: sets[0] || null,
      sets,
      campaign: byId.get(family.root.campaignId) || null,
      numbers: family.numbers,
      copies: family.copies,
      live: liveIn(family),
      leads,
      cost,
      /* A bucket, like the rows out of adsdata.js carry, because that is
         the shape diagnoseSpender divides by. Here the merged spend is
         already a plain number, so it is wrapped rather than looked up. */
      spend: { spend },
      created: made,
      createdFromMeta: Boolean(adFacts?.[upper(family.root.number)]?.created),
      quiet: !spend && !leads.leads,
    };
  });
}
