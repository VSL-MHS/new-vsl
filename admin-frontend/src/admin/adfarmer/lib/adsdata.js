/* ==========================================================================
   ADS DATA — every ad on one page, ranked by whatever you are asking

   The Results table is a tree, and a tree answers "how is C004 doing" well
   and "which creative is my best" not at all: the ads are scattered across
   nine ad sets and the only way to compare two of them is to read every
   branch and hold the numbers in your head. Ranking needs one flat list.

   The measure is a toggle rather than a filter because none of these
   questions have a threshold — "show me ROAS over 2" invites you to pick 2,
   and then to believe it. Sorted, the same list answers the question without
   anyone having to name a number.

   Every row carries its ad set and campaign, so a list ordered by ROAS is
   also the answer to which SET is working: the same set's numbers arriving
   at the top three times is the finding.
   ========================================================================== */

import { costMetrics } from "./spend.js";
import { STREAK_DAYS } from "./diagnose.js";
import { BEST_SCORE } from "./score.js";

/* What the rows can be ordered by.

   `of` returns the number to rank on, or NULL where the row has no answer to
   give — and each measure decides that for itself, because they disagree.

   An ad that never ran has no ROAS and no meaningful count of anything, so
   it must not be scored zero: zero would file it below an ad that spent real
   money and returned nothing, which is a real and very different answer, and
   would fill the top of "worst" with ads nobody ever tested. But that same ad
   has a perfectly good birthday, and "what did I make this week that has not
   started yet" is exactly the question the date is there to answer. One rule
   for all of them would get one of those two wrong. */
export const MEASURES = [
  /* Ranked on the score the rest of the app already shows, so the order here
     and the badge in the last column cannot disagree. An ad the score
     refuses to judge -- too new, no opt-ins -- has no number and sorts with
     the other unanswerables rather than as a zero. */
  {
    key: "score",
    label: "Score",
    hint: "The app's own verdict out of a hundred, over the ad's whole history.",
    of: (r) => (r.verdict?.score == null ? null : r.verdict.score),
  },
  {
    key: "roas",
    label: "ROAS",
    hint: "Programme revenue ÷ (spend − tripwire) over the ad's whole life. Higher is better; 1.00 = the ad cost is paid back. Not the date range: a sale and the lead that made it fall in different weeks.",
    of: (r) => (r.life?.roas == null ? null : r.life.roas),

  },
  {
    key: "converted",
    label: "Conversions",
    hint: "Programme sales the ad is credited with.",
    of: (r) => (r.quiet ? null : r.leads.converted || 0),
  },
  {
    key: "paid",
    label: "Leads",
    hint: "Opt-ins that reached payment — the ₹199 taken.",
    of: (r) => (r.quiet ? null : r.leads.paid || 0),
  },
  {
    key: "spend",
    label: "Spend",
    hint: "What the ad cost in this range.",
    of: (r) => (r.quiet ? null : r.cost.spend || 0),
  },
  {
    key: "leads",
    label: "Opt-ins",
    hint: "Every checkout started, paid or not.",
    of: (r) => (r.quiet ? null : r.leads.leads || 0),
  },
  /* Newest first, which is what "rank by when it was made" is for: what went
     up this week, and has it started yet. Ranked as a number of days rather
     than a string so the tiebreak arithmetic below behaves. */
  {
    key: "created",
    label: "Newest",
    hint: "When Meta made the ad — not when its number was issued here.",
    of: (r) => (r.created ? Date.parse(r.created) : null),
    // "Worst newest first" is not a sentence. A date has its own two ends.
    ends: { desc: "Newest first", asc: "Oldest first" },
  },
];

export const measureOf = (key) => MEASURES.find((m) => m.key === key) || MEASURES[0];

// What the screen says it is showing you, in words that survive both ends.
export function phraseFor(key, direction = "desc") {
  const m = measureOf(key);
  if (m.ends) return m.ends[direction === "asc" ? "asc" : "desc"];
  return `${direction === "asc" ? "Worst" : "Best"} ${m.label.toLowerCase()} first`;
}

const EMPTY = { leads: 0, created: 0, failed: 0, paid: 0, converted: 0, revenue: 0, backend: 0, value: 0 };

/* ==========================================================================
   THE RATIOS THAT DIVIDE ONE COHORT BY ANOTHER ARE TAKEN OVER THE WHOLE LIFE

   A lead is dated on the day it ARRIVED. A programme sale is dated on the day
   it was SOLD — see filterByDate in lib/leads.js, and it is the right way to
   book revenue. But it means that inside a date range the sales and the leads
   are not the same people, and three of the columns divide one by the other:

     CONV %      sales ÷ leads       AD066 read 150% — three sales, two leads
     COST/CONV   spend ÷ sales
     ROAS        value ÷ spend       AD048 read 76.57× on ₹757 and no leads

   AD048's two sales came from leads bought weeks earlier; only that week's
   ₹757 was in the denominator. The ad did not return seventy-six times its
   money, and a column that says so on the screen somebody scales from is the
   most expensive kind of wrong.

   The counts themselves are all sound — spend, opt-ins, leads, conversions,
   value each belong to the range asked for. It is only the ratios between
   mismatched ones that break, so it is only the ratios that move to the whole
   history, where every sale sits beside the lead that made it.

   Which is the contract the SCORE has always had: it holds still while the
   date filter moves the columns beside it, because how good an ad is, is not
   a property of a week. Neither is what it returned. On All time the two
   readings are the same number.
   ========================================================================== */
export function lifetimeFigures(whole, level, id, fallback) {
  const leadBucket = whole?.leads?.[level]?.get?.(id);
  const spendBucket = whole?.spend?.[level]?.get?.(id);
  if (!leadBucket && !spendBucket) return fallback ? { ...fallback, whole: false, sales: 0, paid: 0 } : null;
  return figuresFrom(leadBucket, spendBucket);
}

/* The same shape from buckets somebody already has — a creative running as
   several ads is summed by familyHistory in lib/lifetime.js, and a merged row
   showing a windowed return beside unmerged rows showing a lifetime one would
   be the very mix this was written to end. */
export function figuresFrom(leadBucket, spendBucket) {
  const leads = leadBucket || EMPTY;
  const cost = costMetrics(spendBucket || null, leads);
  return {
    ...cost,
    whole: true,
    sales: leads.converted || 0,
    paid: leads.paid || 0,
    value: leads.value != null ? leads.value : leads.revenue || 0,
    // What ROAS is worked out from - the ₹199s and the programme money the coaches recorded (lib/roas.js).
    revenue: leads.revenue || 0,
    backend: leads.backend || 0,
    // Sales as a share of the leads that actually produced them.
    rate: leads.paid ? (leads.converted || 0) / leads.paid : null,
  };
}

/* One row per ad in the register, whether or not it did anything.

   Ads with no data are kept and marked rather than dropped, because "AD047
   spent 48 rupees and has never been given a chance" is a finding the list
   should be able to show. The `quiet` flag lets the screen offer to hide
   them without this having to decide. */
export function adRows(data, leadAgg, spendAgg, adFacts = null, whole = null) {
  const setById = new Map((data?.adsets || []).map((s) => [s.id, s]));
  const campById = new Map((data?.campaigns || []).map((c) => [c.id, c]));

  return (data?.ads || []).map((ad) => {
    const leads = leadAgg?.byAd?.get(ad.id) || EMPTY;
    const spend = spendAgg?.byAd?.get(ad.id) || null;
    const cost = costMetrics(spend, leads);
    const adset = setById.get(ad.adsetId) || null;
    /* Meta's date first, because it is the only one that says when the ad
       actually started running. The register's own createdAt is the day the
       NUMBER was issued here — null for everything built before this app,
       and since then the day someone sat down to plan the ad, which can be a
       week before it went live. Falling back to it is still better than a
       dash: it puts the ad in roughly the right week. */
    const fact = adFacts?.[String(ad.number || "").toUpperCase()] || null;
    const created = fact?.created || (ad.createdAt ? String(ad.createdAt).slice(0, 10) : "");
    return {
      ad,
      adset,
      created,
      // Which of the two answers this is, so the screen can say so on hover
      // rather than presenting a plan date as a birthday.
      createdFromMeta: Boolean(fact?.created),
      campaign: campById.get(ad.campaignId) || null,
      leads,
      cost,
      // CONV %, COST/CONV and ROAS, over the ad's whole life — see lifetimeFigures.
      life: lifetimeFigures(whole, "byAd", ad.id, cost),
      /* The bucket, not only the worked-out figures. diagnoseSpender wants
         a bucket to divide by and cost.spend is a number, so passing that
         made `spend?.spend` undefined and sent every judgement quietly
         down the lead-rate path instead. Keeping the bucket on the row
         means the call site cannot make that mistake. */
      spend,
      quiet: !cost.spend && !leads.leads,
    };
  });
}

/* The same measure, one level up.

   "Which ads" and "which ad sets" are not the same question and a list of
   ads cannot answer the second one honestly: a set of twelve mediocre ads
   can put one of them near the top while the set as a whole is losing money.
   So the sets are totalled in their own right and ranked on the same
   measure, from the same buckets. */
export function setRows(data, leadAgg, spendAgg, whole = null) {
  const campById = new Map((data?.campaigns || []).map((c) => [c.id, c]));
  const liveIn = new Map();
  (data?.ads || []).forEach((a) => {
    const n = liveIn.get(a.adsetId) || { ads: 0, live: 0 };
    n.ads += 1;
    if (a.status === "Active") n.live += 1;
    liveIn.set(a.adsetId, n);
  });

  return (data?.adsets || []).map((adset) => {
    const leads = leadAgg?.byAdset?.get(adset.id) || EMPTY;
    const spend = spendAgg?.byAdset?.get(adset.id) || null;
    const cost = costMetrics(spend, leads);
    const n = liveIn.get(adset.id) || { ads: 0, live: 0 };
    return {
      adset,
      campaign: campById.get(adset.campaignId) || null,
      leads,
      cost,
      life: lifetimeFigures(whole, "byAdset", adset.id, cost),
      // See adRows: the bucket travels with the row, because that is what
      // judging on money takes.
      spend,
      ads: n.ads,
      live: n.live,
      quiet: !cost.spend && !leads.leads,
    };
  });
}

/* Ranked, with the rows that have no answer always at the bottom.

   Two things a naive sort gets wrong here.

   A row with no answer to give — see MEASURES — sinks in BOTH directions
   rather than changing ends, the same rule destinations.js uses for rows it
   will not stand behind. Otherwise asking for the worst ROAS would hand the
   top of the list to every ad nobody ever tested.

   And ties are everywhere — a dozen ads on nought conversions. Ties break on
   spend and then the ad number, and those tiebreakers do NOT flip with the
   direction: they are there to make the order deterministic, and an unstable
   sort reshuffles the list on every render, which makes it impossible to
   read twice.
*/
export function rankBy(rows, key, direction = "desc") {
  const measure = measureOf(key);
  const numberOf = (r) => String(r.ad?.number || r.adset?.number || "");
  const scoreOf = (r) => measure.of(r);
  const sign = direction === "asc" ? -1 : 1;
  const settle = (a, b) => (b.cost.spend || 0) - (a.cost.spend || 0) || numberOf(a).localeCompare(numberOf(b));

  const answered = [];
  const silent = [];
  rows.forEach((r) => (scoreOf(r) == null ? silent : answered).push(r));

  answered.sort((a, b) => (scoreOf(b) - scoreOf(a)) * sign || settle(a, b));
  silent.sort(settle);
  return [...answered, ...silent];
}

/* WHICH ADS, AS OPPOSED TO IN WHAT ORDER

   Ranking answers "which is best". These answer "best of what", and the two
   are different questions that a single control cannot serve: sorting by
   ROAS with the Graveyard mixed in tells you a retired creative was your top
   performer, which is true and useless.

   Winner and Graveyard are read off the ad SET's type, the same definition
   Moves uses for a destination, so the three screens cannot drift on what
   counts as retired.

   "Unspent" is the odd one out: it is not a place an ad lives but a thing
   that did not happen to it in the window being looked at. Widen the range
   and the list shrinks, which is correct and worth knowing — an ad unspent
   over 30 days is a different animal from one unspent since Tuesday. */
const inAnySet = (r, type) => (r.sets ? r.sets.some((s) => s.type === type) : r.adset?.type === type);

export const SCOPES = [
  { key: "all", label: "All ads", of: () => true },
  {
    key: "unspent",
    label: "Unspent",
    hint: "No spend at all in this range — whether it is switched on or not.",
    of: (r) => !r.cost.spend,
  },
  /* A merged creative lives in every set its copies do, so the question is
     answered by ANY of them: a testimonial promoted into a Winner set is a
     Winner creative even though the original still runs in its test set. */
  { key: "winner", label: "Winner", hint: "In a Winner set.", of: (r) => inAnySet(r, "Winner") },
  { key: "graveyard", label: "Graveyard", hint: "In a Graveyard set.", of: (r) => inAnySet(r, "Graveyard") },
  /* BY WHAT THE SCORE SAYS, not by which set the ad lives in.

     The two above are about an ad's address; these are about its verdict,
     and the question that needed them is a real one: "which ads did I switch
     off that the score does not think were poor". The bands are the same
     ones the badge colours and the ladder acts on -- Best to scale, under 40
     to retire -- so a filter here cannot mean something different from the
     number it filtered on. */
  { key: "best", group: "score", label: `${BEST_SCORE}+`, hint: "The score's own winner line.", of: (r) => (r.verdict?.score ?? -1) >= BEST_SCORE },
  { key: "mid", group: "score", label: `40–${BEST_SCORE - 1}`, hint: "Neither a winner nor poor.", of: (r) => { const n = r.verdict?.score; return n != null && n >= 40 && n < BEST_SCORE; } },
  { key: "poor", group: "score", label: "Under 40", hint: "The score's own retire line.", of: (r) => { const n = r.verdict?.score; return n != null && n < 40; } },
  /* The ones the score is holding its tongue on: capped, floored, or not
     judged at all. They are the ads a decision made on the number alone
     gets wrong, which is exactly why they are worth being able to list. */
  { key: "unproven", group: "score", label: "Unproven", hint: "The score will not judge these yet — held, capped, or too early.", of: (r) => r.verdict?.score == null || Boolean(r.verdict?.hold) },
  /* BY THE RUN OF DAYS, WHICH IS NEITHER AN ADDRESS NOR A VERDICT.

     The streak is 5% of the score and invisible everywhere else: an ad
     delivering every day for seven weeks and one that has spent a fortnight
     buying nothing sit a couple of points apart and look identical in a
     column. These are the two questions the number cannot answer on its own
     — which ads are actually running, and which are quietly burning budget
     — and both are worth a list rather than a hunt.

     Read off the verdict's own streak, so the chips and the 5% can never
     disagree about what a run is. A run needs STREAK_DAYS of it; anything
     shorter is not a streak and is in neither list.

     LIVE ADS ONLY. A switched-off ad is scored at the day it stopped, so it
     keeps whatever run it ended on — and Cold listed 42 ads when 19 were
     running, most of them creatives buried weeks ago that ended dry. Both
     of these questions presuppose an ad that is still going: one asks what
     is working now and the other what is burning money now, and a dead ad
     is doing neither. */
  { key: "hot", group: "run", label: "Hot streak", hint: `Still running, and ${STREAK_DAYS}+ days of it with a lead every day.`, of: (r) => !r.verdict?.off && (r.verdict?.streakDays?.good || 0) >= STREAK_DAYS },
  { key: "cold", group: "run", label: "Cold streak", hint: `Still running, and ${STREAK_DAYS}+ days spending with no lead at all.`, of: (r) => !r.verdict?.off && (r.verdict?.streakDays?.dry || 0) >= STREAK_DAYS },
];

export const scopeOf = (key) => SCOPES.find((x) => x.key === key) || SCOPES[0];

/* THREE GROUPS, BECAUSE THEY ARE THREE QUESTIONS.

   Where an ad lives -- which set, whether it spent -- what it scored, and
   how it has been running. Eight chips in one row called "Show" read as one
   list of eight unrelated things and wrapped onto a second line; split and
   labelled, each group is small enough to read, and the label does the
   explaining the chips were doing. Still one choice between them all: an ad
   is filtered once, not twice. */
export const scopesIn = (group) => SCOPES.filter((s) => (s.group || "place") === group);

export const inScope = (row, key) => scopeOf(key).of(row);

/* Whether the "With data" toggle still applies.

   It hides rows with no spend and no leads, which is exactly the set the
   Unspent filter was asked for — leaving both on would answer "show me the
   ads that never spent" with an empty table. The narrower, explicit choice
   wins over the standing one. */
export const hidesQuiet = (busyOnly, scopeKey) => busyOnly && scopeKey !== "unspent";

/* Free-text over the things you actually remember about an ad.

   A merged row answers to EVERY number in its family, and to every set the
   family lives in. That is the whole point of merging: typing AD077 has to
   find the creative that AD056 started, because you do not remember which of
   the three numbers you are looking for. */
/* DIGITS ARE A NUMBER, NOT A WORD.

   Typing 30 to find AD030 returned 135 ads of 200. Every one of them was a
   real match by the rule above: the campaign is called C004_ABO_MHS_Jul30,
   and "Jul30" contains 30, so the whole campaign answered. AD030 was in
   there and invisible, which is the same as not being there.

   Nobody types bare digits looking for a date in a campaign name; they are
   looking for an ad, a set or a campaign BY NUMBER. So a term that is only
   digits is asked of the numbers alone. Thirty finds AD030 and AD130, and
   the hundred and thirty-three ads that merely live in a campaign named
   after the thirtieth of July stay out of it.

   Anything with a letter in it still searches everything, so "jul30" finds
   that campaign, "as009" its set, and "testimonial" the name. */
const NUMERIC = /^\d+$/;

export function matches(row, term) {
  const q = String(term || "").trim().toLowerCase();
  if (!q) return true;
  /* A NUMBER IN THE SEARCH BOX IS AN AD NUMBER.

     Only the ad's own number (and, on a merged creative, the numbers of the copies it adds up) is read for a
     digits-only search. The ad set and the campaign the ad lives in are not: "8" must not list every ad of AS008
     and C004 because their numbers contain an 8. The same goes for the ad set rows themselves, which carry no ad
     number and so are not matched by a number at all - on "By ad set" the sets that stay are the ones with an ad
     that matched. Anything with a letter in it (AS009, C3, jul30) still searches the sets and campaigns. */
  const adNumbers = [...(row.numbers || []), row.ad?.number];
  const numbers = [
    ...adNumbers,
    ...(row.sets || []).map((s) => s.number),
    row.adset?.number,
    row.campaign?.number,
  ];
  const words = [
    ...(row.sets || []).map((s) => s.name),
    row.ad?.adName,
    row.ad?.concept,
    row.ad?.format,
    row.adset?.name,
    row.campaign?.name,
  ];
  /* Digits are matched as a whole number, not as text inside one: 67 is AD067 (and AD67), never AD167 or AD1067.
     Leading zeros on either side do not matter. */
  if (NUMERIC.test(q)) {
    const wanted = Number(q);
    return adNumbers.filter(Boolean).some((v) => {
      const m = /(\d+)\s*$/.exec(String(v));
      return !!m && Number(m[1]) === wanted;
    });
  }
  return [...numbers, ...words].filter(Boolean).some((v) => String(v).toLowerCase().includes(q));
}
