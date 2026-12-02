/* ==========================================================================
   THE SCORE — ONE AD AGAINST ITS OWN SET, ON WHAT THE ACCOUNT DECIDES ON

   The score is where decisions are made, so it has to be earned. The version
   before this one judged an ad on ONE rate — payments, or programme sales
   once the set had three — and on a single sale it could print 100: AD048 at
   100 on one conversion, AD108 before it. Under twelve opt-ins it guessed
   from clicks, and put a 1 on an ad that had just sold the programme.

   The account set the rule, and it is four things, each measured against the
   REST OF THE ACCOUNT — every other ad, without this one — over the ad's whole
   history. Against its own set it could not work: AD067 was 94% of AS009, so
   its "set average" was itself and it could only ever score about 66.

     30%  LEAD RATE   leads out of opt-ins
     30%  CPL         spend over leads — lower is better. Read as leads per
                      rupee, so an ad that spent and bought nothing counts as
                      a real zero instead of dividing by one
     20%  SALES       programme sales per lead, counted from the FIRST sale.
                      It used to be neutral until three, and neutral meant a
                      ₹29,000 sale counted as nothing at all — the proof is
                      asked for at the top of the scale now instead, below
     20%  VOLUME      its leads against the average ad's, so an ad carrying
                      the account gets credit for carrying it

   AND A SALE THAT NEVER CAME COSTS

     An ad whose leads owed more sales than it made keeps SALES_SHORTFALL_KEEP
     of its score for each HALVING of the rate it owed: half costs 20%, a
     quarter 36%, an eighth 51%. Owed is the account's own leads-per-sale, so
     it re-calibrates itself and an ad too small to have earned one yet is
     left alone. Counted in leads rather than days because this account is
     about ten weeks of an average ad's leads from its next sale, and a
     five-day rule would halve the whole board every fortnight.

     Worked out fresh from the current figures on every render — there is no
     stored cycle and nothing accumulates, so a score cannot drift downwards
     just by being looked at.

   A part with nothing to compare against — no spend recorded per ad on a
   sheet-fed funnel, a set with no leads at all — steps out and the others
   carry its weight. Parts are combined in logs, so twice as good on one and
   half as good on another comes back to the set's own level.

   PROOF BEFORE THE ENDS OF THE SCALE

     no number     under MIN_LEADS (12) opt-ins AND under a week running
     80 and over   needs 10 leads, 3 sales, and a CPL at or under the peer's;
                   under any of those the score stops at 79
     90 and over   needs 25 leads; under that it stops at 89
     scored thin   under 12 opt-ins it may fall, but never read above 59
     under 40      needs 10 leads, or spend of three times the set's CPL with
                   that little to show; otherwise it stops at 40, and an ad
                   still buying leads under the peer's CPL holds there too

   So Best on Moves (80+) cannot happen on fewer than ten leads, and a
   creative is not condemned on a thin week either.
   ========================================================================== */

import { BEST_CAP, BEST_SCORE, MIN_OPTINS, ratioScore } from "./score.js";
import { ROAS_NONE, showRoas } from "./roas.js";

// Re-exported under its old name: every screen and test that counts to twelve reads it from here.
export const MIN_LEADS = MIN_OPTINS;

export const WEIGHTS = { rate: 0.3, cpl: 0.3, sales: 0.2, volume: 0.2 };

/* ==========================================================================
   SCORE V2 — WHAT THIS AD IS DOING NOW, NOT WHAT IT HAS EVER DONE

   The score answered "how good has this ad been", weighted so that recent
   days counted for more. That is a steady number and a slow one: an ad that
   stopped producing a fortnight ago still read well, because a good quarter
   was still inside the window carrying weight.

   So the question changes. The score is what the ad is doing NOW, and its
   history is a footnote rather than the substance:

     90%  CURRENT   the rolling seven days (sales per lead over fourteen)
      5%  HISTORY   its whole life, weighted, exactly as the score used to be
      5%  STREAK    the run of days delivering, or dry, as a 0-100 reading

   A weighted average, not a sum of three pieces — see blendScore. Summed, a
   perfect week could only ever contribute 90 of the 100, every score on the
   board fell by about nineteen points, and 80 stopped meaning what the rest
   of the app says it means.

   VOLUME DROPS FROM A FIFTH TO A TENTH. It compares an ad's leads against
   the average ad's, and on this account the average sits above three
   quarters of the board — so it was marking most ads down for being smaller
   than a mean that a handful of giants had dragged upwards. At a tenth it
   still says which ads carry the account without that being most of the
   verdict.
   ========================================================================== */
export const CURRENT_WEIGHTS = { rate: 25, cpl: 30, sales: 25, volume: 10 };
export const BLEND = { current: 0.9, history: 0.05, streak: 0.05 };
// The rolling windows. Sales get the longer one; see the sales part below.
export const CURRENT_DAYS = 7;
export const SALES_DAYS = 14;

/* The evidence the gates below and the lifetime gates further down both ask
   for. Declared here rather than beside their neighbours lower in the file
   because CURRENT_GATES reads them, and a const read before its own line is
   a crash at import rather than a warning. */
/* Leads an ad needs before it can be called Best, and before it can score 90
   or more. The first is named for the line rather than for a number, because
   the line moves and the name was LEADS_FOR_80 on the day it stopped being
   80. The second is named for 90 because 90 is a fixed point on the scale
   and not a decision anybody takes. */
export const LEADS_FOR_BEST = 10;
export const LEADS_FOR_90 = 25;
/* The most a score worked out on fewer than MIN_LEADS opt-ins may read: one
   under 60, so a thin ad can be called Weak or Watch but never Steady. */
export const THIN_SCORE_CAP = 59;

/* THE EVIDENCE A ROLLING WEEK HAS TO SHOW.

   Not the lifetime gates. Those ask for 25 leads before 90 and three sales
   before Best, and over seven days almost nothing on this account clears
   either — the whole board would sit on the cap and the scale would stop
   saying anything.

   These two are what a week can actually prove, and they are the only thing
   standing between a ranking and its noise: over a rolling week AD095 took
   one lead from one opt-in and scored 100 on it, three parts of four maxed
   out by a sample of one, which put it twenty-one points above AD067 on
   forty-three leads and eighteen sales. */
export const CURRENT_GATES = [
  { optIns: 12, cap: THIN_SCORE_CAP, why: "opt-ins" },
  /* One under Best, taken from the line rather than written out: as the
     literal 79 it was a gate that stopped gating the moment Best moved to
     75, because a score capped at 79 is already past a line at 75. The ten
     leads would have gone on being asked for and nothing would have been
     held back for want of them. */
  { leads: LEADS_FOR_BEST, cap: BEST_CAP, why: "leads" },
];
// Programme sales an ad needs before its score may reach Best. Below it the sale still counts.
export const SALES_COUNT_FROM = 3;
/* WHAT A SALE THAT NEVER CAME COSTS.

   An ad that has taken an account's-worth of leads and sold nothing has not
   simply failed to be crowned — it has been given its chance and missed it,
   and the score has to fall or it is not a decision. So for every whole
   expected sale an ad is short, it keeps SALES_SHORTFALL_KEEP of its score,
   again and again: one missed, 80%; two, 64%; three, 51%.

   MEASURED IN LEADS, NOT IN DAYS. The rule asked for was five days without a
   sale, and on this account that fires on nearly every ad nearly always: 257
   leads and a handful of sales a week across 58 ads means the average ad is
   about ten weeks of leads away from its next sale. A five-day rule would
   halve the whole board every fortnight, best ad included, and a score that
   falls at the same speed for everybody has stopped ranking anything.

   One expected sale's worth of leads is the account's own leads-per-sale, so
   the rule tightens by itself as the funnel improves and never has to be
   retuned by hand. An ad too small to have earned a sale yet is untouched,
   which is the whole point of counting in leads. */
export const SALES_SHORTFALL_KEEP = 0.8;
/* Not selling, but still buying leads at or under what the account pays, is a
   reason to stop scaling it — not a reason to switch it off. It still feeds
   the funnel more cheaply than the average rupee does. */
/* THE LAST SEVEN DAYS, ASKED SHARPLY.

   Everything else in this file is weighted over an ad's whole life, which
   is what makes the score steady and what stops it reacting to a week. So
   the week gets asked about on its own terms: did it sell twice, and did
   the money come back?

   MEASURED AGAINST THE ACCOUNT AS IT STANDS. Of 57 live ads spending in
   the last seven days, 13 clear the floor and they carry 82% of the spend;
   the 44 that fail carry 18%. So this separates the money from the tail
   rather than halving the board, which is what the five-days-without-a-sale
   rule would have done.

   THE BEST BAND IS A FLOOR, NOT A RANGE. Written first as 5x to 10x, which
   put AD080 at 11.9x and AD120 at 16.8x outside it — a better return
   counting as not-best. Above five is above five.

   EVERY FAILING AD IS PENALISED, new or not. A deliberate choice: an ad
   that has not earned two sales in a week has not earned its place, and a
   new ad starts low and climbs rather than starting level and falling. */
/* ROAS IS programme revenue / (spend - tripwire), so HIGHER IS BETTER and the roas figures below are floors: the old
   2.5x / 5x / 8x / 12x (money back per rupee of spend) are written as 2.9 / 5.9 / 10 / 14 at the account's usual ~18%
   tripwire share of spend (new = 1 / (1.0 - 0.18 ... i.e. (old - 0.18) / 0.82). 1.00 is break-even. */
export const RECENT_FLOOR = { sales: 2, roas: 2.9 };
export const RECENT_BEST = { sales: 4, roas: 5.9 };
/* THE TOP OF THE SCALE HAS TO BE EARNED IN THE LAST WEEK, NOT BANKED.

   AD067 reached 100 by compounding both bonuses onto an 82 — a lifetime
   record plus a good streak, with no requirement that it be selling now.
   A hundred that can be reached that way is not a ceiling.

   So the top two bands ask for a week, and the numbers come from what this
   account has actually done. Best seven-day blocks in ninety days: 13 ads
   have managed 4 sales at 5x, five have managed 6 at 8x, two 8 at 10x, one
   10 at 12x, and none 12 at 15x. Ninety needs the six, which is rare and
   reachable; a hundred needs the ten, which AD046 did once — provably
   possible, and about as often as it should be. */
/* WHERE THE SCALE NARROWS WITHOUT THE WEEK.

   Not a clamp, and not a threshold. Everything above NINETY_KNEE is squashed
   into NINETY_KNEE..NINETY_TOP — the top sixth of the scale compressed into
   the five points under 90 — so the week buys the last five points and
   nothing else can. See the gate for why it has to be a squash. */
export const NINETY_TOP = 89;
export const NINETY_KNEE = 84;
export const NINETY_NEEDS = { sales: 6, roas: 10 };
export const HUNDRED_NEEDS = { sales: 10, roas: 14 };
// What clearing the best band is worth, and what failing the floor costs.
export const RECENT_LIFT = 1.1;
export const RECENT_KEEP = 0.85;

/* A RUN OF DAYS DELIVERING, OR A RUN OF DAYS DRY.

   Five per cent a week, up or down, on the unbroken run of days the ad has
   been bringing leads — or the run it has been spending and bringing none.
   Capped at three weeks: past that the lifetime score already holds the
   evidence, and an uncapped streak would swamp the four parts it sits on
   top of. AD067 has been delivering for 49 days straight and reaches the
   cap; nothing beyond it is worth more.

   MEASURED ON LEADS, NOT SALES. A selling streak cannot be earned here: in
   three months exactly two of 57 ads managed seven consecutive selling
   days, while 35 had seven consecutive days under 2.5x. A rule almost
   nobody can pass and most ads fail is not a streak, it is a tax. Lead
   runs are real on both sides — today 2 ads are 7 days or more into a good
   run, and 9 are 7 days or more into a dry one while still spending. */
export const STREAK_STEP = 0.05;
export const STREAK_DAYS = 7;
export const STREAK_CAP = 3;

export const CHEAP_LEAD_FLOOR = 40;
// LEADS_FOR_BEST and LEADS_FOR_90 are declared above, beside CURRENT_GATES.
/* The most credit volume can give: three times the average ad. Uncapped,
   AD046 — 96 leads at ₹1,161 against the account's ~₹750 — scored 82 on
   volume alone while the strip called its week Poor. Volume rewards an ad for
   carrying the account; it must not buy back an expensive CPL. */
export const VOLUME_CAP = 3;
/* Days an ad runs before it is scored at all. The same week moves.js gives a
   new creative to be experimented with — one number, so "too new to judge" on
   one screen and "too early to score" on another can never disagree. */
export const SCORE_AFTER_DAYS = 7;
// THIN_SCORE_CAP is declared above, beside CURRENT_GATES.
// Leads, or multiples of the set's CPL in spend, before a score can fall under 40.
export const LEADS_FOR_UNDER_40 = 10;
export const SPEND_CPLS_FOR_UNDER_40 = 3;

/* THE KILL LINE — the account's own rule for switching an ad off.

   An ad is turned off when its CPL goes over ₹1,700, or its score falls under
   40. Two rules read in two places is how an ad scoring 74 gets kept at ₹2,100
   a lead, so the first is folded into the second: over its last KILL_WINDOW_DAYS
   of running, spending at least one kill line's worth at a CPL over KILL_CPL —
   or with no lead at all — holds the score at 39. One number to decide on. */
/* THE HIGHEST A KILLED AD MAY READ.

   Named because two places have to agree on it now: the kill line inside a
   single reading, and the override that lands on the blended score after it.
   A literal in both was a defect waiting to happen, and the defect happened
   the other way round first — see blendScore. */
export const KILL_CEILING = 39;
export const KILL_CPL = 1700;
export const KILL_WINDOW_DAYS = 14;

export const VERDICTS = {
  none: { key: "none", tone: "idle", label: "No data yet" },
  new: { key: "new", tone: "idle", label: "Too new — wait" },
  thin: { key: "thin", tone: "idle", label: "Too early" },
  weak: { key: "weak", tone: "bad", label: "Weak" },
  watch: { key: "watch", tone: "watch", label: "Watch" },
  steady: { key: "steady", tone: "ok", label: "Steady" },
  strong: { key: "strong", tone: "good", label: "Strong" },
};

// The word follows the number, on the same edges the badge's colours use.
/* ==========================================================================
   ANIMUS SCORE V2.1 — FOUR THINGS, NOT SEVEN

   V2 answered "how is this ad doing now" with four ratios, a record and a
   streak, blended 90/5/5. It worked, and it could not tell a cheap lead
   generator from a reliable sales generator: AD173 read 73 on 62 leads and
   4 sales, AD067 read 68 on 43 leads and 18 sales. The account is paid by
   the second kind of ad.

     LEAD EFFICIENCY      30%   lead rate and CPL, over 7 days
     SALES PERFORMANCE    35%   sales per lead, over 14 days
     SALES CONSISTENCY    10%   days with a sale, over 14 days
     VOLUME & RELIABILITY 25%   volume, lead consistency, its own record

   A WEIGHTED AVERAGE OF FOUR SUB-SCORES, not a geometric blend of ratios.
   Consistency is measured on a fixed scale rather than against the account,
   so it has no ratio to blend — and against the account it was a monster:
   this account sells on 11% of its running days, so an ad selling on half
   of its own scored 4.5x and AD067 scored 6.4x. A 20% part swinging 0.1x to
   6.4x is not a part, it is the score. Measured absolutely and weighted at
   a tenth, it says what it is for and nothing more.

   The simulation that settled these weights is in the commit; the one
   number that decided them is this: for AD067 to place above AD173 the
   sales weight has to exceed 0.89 of the efficiency weight. At 30/35 it did
   not and they tied on 74. At 35/30 they separate, 74 to 66.
   ========================================================================== */
export const V21_WEIGHTS = { efficiency: 30, sales: 35, consistency: 10, volume: 25 };

/* THE WINDOW IS THE DENOMINATOR, NOT THE DAYS IT HAPPENED TO RUN.

   Sale-days over days-it-ran gave AD173 full marks for three sale-days out
   of the six days it had existed, the same score as AD067's ten out of
   fourteen — and a one-day-old ad that sold on its only day would have read
   as perfectly consistent. The window is what "consistent" is measured
   over, so the window is what it divides by. */
export const CONSISTENCY_DAYS = 14;
// Sales on two days in five is as consistent as this account needs.
export const CONSISTENCY_FULL = 0.4;

export function consistencyScore(saleDays, ranDays) {
  const share = (saleDays || 0) / Math.max(CONSISTENCY_DAYS, ranDays || 0);
  return Math.max(0, Math.min(100, Math.round((share / CONSISTENCY_FULL) * 100)));
}

/* A DEAD WEEK CANNOT BE DRESSED UP BY A GOOD FORTNIGHT.

   Sales are read over 14 days and leads over 7, so an ad that stopped
   producing on Monday keeps a fortnight of sales credit — AD111 spent
   ₹6,229 and took no lead at all, and came out at 52 on its old sales.
   Spending and taking nothing is the plainest bad week there is. */
export const DEAD_WEEK_CAP = 39;

const wordAt = (score) =>
  score >= BEST_SCORE ? VERDICTS.strong : score >= 60 ? VERDICTS.steady : score >= 40 ? VERDICTS.watch : VERDICTS.weak;

const pct = (n) => `${(n * 100).toFixed(n < 0.1 ? 1 : 0)}%`;
const money = (n) => `₹${Math.round(n).toLocaleString("en-IN")}`;
// A ratio of nought or of a hundred is not ten times more informative than one of ten.
const bounded = (r) => Math.min(10, Math.max(0.1, r));

/*
  stats      this ad's own bucket: leads (opt-ins), paid (leads), converted (sales)
  peer       the bucket it is measured against — its set, or the account
  spend      its own spend bucket, and peerSpend the peer's, when known
  avgLeads   the average leads of the others it is measured against — an ad,
             an ad set, a campaign — for the volume part; left out without it
  against    what the peer is called in the notes: "set", "account"
  unit       what one of the others is called: "ad", "ad set", "campaign"
  evidence   the REAL counts behind stats, when stats are weighted towards recent
             days (lib/lifetime.js). The gates and holds — twelve opt-ins, ten
             and twenty-five leads, three sales — are counted on these, because
             a weighted count is not a number of people. evidenceSpend likewise.
*/
/* THE FOUR COMPONENTS, AND THE NUMBER THEY MAKE — see V21_WEIGHTS.

   Everything it needs is handed in, already windowed: lifetime.js knows how
   to read a register and this knows how to score one ad. Keeping the
   arithmetic here means it can be tested on figures rather than on a
   fixture of a fortnight of rows.

     now        this ad over CURRENT_DAYS   { optIns, leads, spend }
     nowPeer    everyone else, same days    { optIns, leads, spend }
     over       this ad over SALES_DAYS     { leads, sales, saleDays, spendDays, leadDays }
     overPeer   everyone else, same days    { leads, sales, spendDays, leadDays }
     avgLeads   the average ad's leads over CURRENT_DAYS, this ad left out
     record     what its whole history is worth, 0-100, or null
     leadsPerSale  the account's own, so "too small to have sold yet" tunes itself
*/
export function diagnoseNow({
  now,
  nowPeer,
  over,
  overPeer,
  avgLeads = null,
  record = null,
  leadsPerSale = null,
  killLine = null,
  ranDays = null,
  minLeads = MIN_LEADS,
  against = "account",
  unit = "ad",
} = {}) {
  const their = `the ${against}'s`;
  const optIns = now?.optIns || 0;
  const leads = now?.leads || 0;
  const spent = now?.spend || 0;
  if (!optIns && !spent) return { ...VERDICTS.none, note: "nothing in the window" };
  /* Too early is still too early: an ad under a week old has not had time to
     be good or poor, and neither has one with almost no opt-ins. */
  if (optIns < minLeads && (ranDays == null || ranDays < SCORE_AFTER_DAYS)) {
    const waited = ranDays == null ? "" : ` in ${ranDays} day${ranDays === 1 ? "" : "s"}`;
    return { ...VERDICTS.thin, note: `${optIns} of ${minLeads} opt-ins${waited} — too early to score` };
  }

  const parts = [];
  /* THE COUNTS BEHIND A COMPONENT, where it has any worth carrying.

     Nothing here is scored on them and nothing about the component changes:
     they are the same numbers its own note already prints, given as numbers
     so a reader that needs the COUNT does not have to parse an English
     sentence to get it. The ladder's proven-seller route asks for ten sales
     in the fortnight, and it has to ask the scoring system for that figure
     rather than count them again — two counts of the same thing drift, and
     a ladder that disagreed with the score about how many sales an ad made
     would be worse than no route at all. */
  const add = (key, weight, score, label, mine, theirs, note, counts = null) => {
    if (score == null || !Number.isFinite(score)) return;
    parts.push({ key, weight, score: Math.round(score), label, mine, theirs, note, ...(counts || {}) });
  };

  /* 1 — LEAD EFFICIENCY. Two questions with one answer: are people becoming
     leads, and what is a lead costing? Their geometric mean, so a cheap ad
     nobody converts and a converting ad nobody can afford both come out in
     the middle rather than at the top. */
  const pOpt = nowPeer?.optIns || 0;
  const pLead = nowPeer?.leads || 0;
  const pSpend = nowPeer?.spend || 0;
  const myRate = optIns ? leads / optIns : null;
  const theirRate = pOpt && pLead ? pLead / pOpt : null;
  const rate = myRate != null && theirRate ? myRate / theirRate : null;
  const peerCpl = pLead && pSpend ? pSpend / pLead : null;
  const myCpl = leads ? spent / leads : null;
  // Read as leads per rupee, so spending and buying nothing is a real zero.
  const cpl = spent > 0 && peerCpl ? (leads ? peerCpl / myCpl : 0) : null;
  const effRatio = rate != null && cpl != null ? Math.sqrt(bounded(rate) * bounded(cpl)) : rate ?? cpl;
  add(
    "efficiency", V21_WEIGHTS.efficiency, effRatio != null ? ratioScore(effRatio) : null,
    "Lead efficiency",
    myCpl != null ? `${pct(myRate)} at ${money(myCpl)}` : `nothing on ${money(spent)}`,
    theirRate != null ? `${against} ${pct(theirRate)} at ${money(peerCpl)}` : "—",
    myCpl != null
      ? `lead rate ${pct(myRate)} against ${their} ${pct(theirRate)}, CPL ${money(myCpl)} against ${money(peerCpl)}`
      : `no lead on ${money(spent)}`
  );

  /* 2 — SALES PERFORMANCE, over the longer window. An ad with fewer leads
     than the account needs for one sale has not had its chance yet, so its
     nought is not evidence and is counted level. */
  const oLeads = over?.leads || 0;
  const oSales = over?.sales || 0;
  const pOLeads = overPeer?.leads || 0;
  const pOSales = overPeer?.sales || 0;
  const theirSale = pOLeads ? pOSales / pOLeads : null;
  const hadItsChance = leadsPerSale != null && oLeads >= leadsPerSale;
  const mySale = oLeads ? oSales / oLeads : null;
  const salesRatio = theirSale && oLeads ? (oSales > 0 || hadItsChance ? mySale / theirSale : 1) : 1;
  add(
    "sales", V21_WEIGHTS.sales, ratioScore(salesRatio),
    "Sales per lead",
    oSales > 0 || hadItsChance ? pct(mySale || 0) : "none yet",
    theirSale != null ? `${against} ${pct(theirSale)}` : "—",
    oSales > 0 || hadItsChance
      ? `${oSales} sale${oSales === 1 ? "" : "s"} from ${oLeads} leads, ${pct(mySale || 0)} against ${their} ${pct(theirSale || 0)}`
      : `${oLeads} leads is fewer than ${their} one sale takes, so no sale yet is counted level`,
    // The fortnight's own counts — SALES_DAYS, by the day the money landed.
    { sales: oSales, leads: oLeads }
  );

  /* 3 — SALES CONSISTENCY, on its own fixed scale — see consistencyScore. */
  const saleDays = over?.saleDays || 0;
  const ranIn = over?.spendDays || 0;
  const consis = ranIn ? consistencyScore(saleDays, ranIn) : null;
  add(
    "consistency", V21_WEIGHTS.consistency, consis,
    "Sales consistency",
    `${saleDays} of ${Math.max(CONSISTENCY_DAYS, ranIn)} days`,
    `full marks at ${Math.round(CONSISTENCY_FULL * Math.max(CONSISTENCY_DAYS, ranIn))} days`,
    `sold on ${saleDays} day${saleDays === 1 ? "" : "s"} of the last ${Math.max(CONSISTENCY_DAYS, ranIn)}`
  );

  /* 4 — VOLUME & RELIABILITY. Is there enough of this ad to trust, does it
     deliver day after day, and what has it done before? Three readings of
     the same question, combined so no one of them carries it alone. */
  const volume = avgLeads > 0 ? Math.min(VOLUME_CAP, leads / avgLeads) : null;
  const myLeadDays = ranIn ? (over?.leadDays || 0) / ranIn : null;
  const pRan = overPeer?.spendDays || 0;
  const theirLeadDays = pRan ? (overPeer?.leadDays || 0) / pRan : null;
  const leadConsistency = myLeadDays != null && theirLeadDays ? myLeadDays / theirLeadDays : null;
  // 66 is the middle of the scale, so an ordinary record reads as level.
  const past = record != null ? record / 66 : null;
  const relParts = [volume, leadConsistency, past].filter((v) => v != null && Number.isFinite(v));
  const relRatio = relParts.length
    ? Math.exp(relParts.reduce((n, r) => n + Math.log(bounded(r)) / relParts.length, 0))
    : null;
  add(
    "volume", V21_WEIGHTS.volume, relRatio != null ? ratioScore(relRatio) : null,
    "Volume & reliability",
    `${Math.round(leads)} leads`,
    avgLeads > 0 ? `${against} average ${Math.round(avgLeads)} leads` : "—",
    `${Math.round(leads)} leads against the average ${unit}'s ${Math.round(avgLeads || 0)}` +
      (myLeadDays != null ? `, a lead on ${pct(myLeadDays)} of its days` : "") +
      (record != null ? `, record ${record}` : "")
  );

  if (!parts.length) return { ...VERDICTS.none, note: "nothing to compare with" };

  const total = parts.reduce((n, p) => n + p.weight, 0);
  const raw = Math.round(parts.reduce((n, p) => n + (p.weight / total) * p.score, 0));

  let score = raw;
  let hold = null;
  const lines = [];
  const stop = (kind, why) => {
    hold = kind;
    lines.push(why);
  };

  // The evidence a rolling week has to show — see CURRENT_GATES.
  for (const g of CURRENT_GATES) {
    const short =
      g.optIns != null && optIns < g.optIns
        ? { have: optIns, want: g.optIns, what: "opt-ins" }
        : g.leads != null && leads < g.leads
          ? { have: leads, want: g.leads, what: `lead${g.leads === 1 ? "" : "s"}` }
          : null;
    if (short && score > g.cap) {
      score = g.cap;
      stop("ceiling", `held at ${g.cap}: ${short.have} of ${short.want} ${short.what} in the window`);
    }
  }
  // Spending and taking nothing — see DEAD_WEEK_CAP.
  if (spent > 0 && leads === 0 && score > DEAD_WEEK_CAP) {
    score = DEAD_WEEK_CAP;
    stop("ceiling", `held at ${DEAD_WEEK_CAP}: ${money(spent)} spent and no lead at all in the window`);
  }
  // The kill line has the last word, as it always has.
  const overKill = killLine && killLine.spend >= KILL_CPL && (!killLine.leads || killLine.spend / killLine.leads > KILL_CPL);
  if (overKill) {
    score = Math.min(score, KILL_CEILING);
    const cost = killLine.leads ? `${money(killLine.spend / killLine.leads)} a lead` : `${money(killLine.spend)} and no lead`;
    stop("kill", `over the ${money(KILL_CPL)} kill line: ${cost} in its last ${KILL_WINDOW_DAYS} days`);
  }

  return {
    ...wordAt(score),
    score,
    rawScore: raw,
    ratio: null,
    parts,
    /* WHAT THE WINDOW ACTUALLY HELD, carried out beside the score.

       The gates above are the only place these two counts exist, and a
       screen wanting to say "on ten leads or more" had no way to ask. The
       Ladder's own lead count is a different window, so filtering Best ads
       on it left an ad held at 79 FOR HAVING SIX LEADS sitting at the top
       of the list. Reported rather than recomputed, so the bar a caller
       draws is the same one CURRENT_GATES drew. */
    leads,
    optIns,
    note: parts.map((p) => p.note).filter(Boolean).join(" · "),
    lines,
    held: lines.length > 0,
    hold,
    killed: Boolean(overKill),
    thinEvidence: optIns < minLeads,
    missedSales: 0,
  };
}

export function diagnose(
  stats,
  peer,
  {
    minLeads = MIN_LEADS,
    spend,
    peerSpend,
    avgLeads,
    against = "set",
    unit = "ad",
    evidence,
    evidenceSpend,
    killLine,
    ranDays,
    recent = null,
    streak = null,
    /* SCORE V2 — see CURRENT_WEIGHTS. The four parts and the blocks after
       them are the same code read two ways: once over a rolling week, as the
       ad's current standing, and once over its whole life, as the history
       term. These options are what tell the two apart. Left at their
       defaults, this function behaves exactly as it did before V2, which is
       what ad sets, campaigns, families and stories still rely on. */
    weights = WEIGHTS,
    // Sales per lead read over a longer frame than the rest — see SALES_DAYS.
    salesOver = null,
    // The blocks that belong to the blend rather than to either component.
    skipShortfall = false,
    skipRecent = false,
    skipStreak = false,
    skipTopGates = false,
    // Exactly the evidence ceilings this reading should apply.
    gates = null,
  } = {}
) {
  const their = `the ${against}'s`;
  const real = evidence || stats;
  const realOptIns = real?.leads || 0;
  if (!realOptIns || !stats?.leads) return { ...VERDICTS.none, note: "no opt-ins recorded" };
  /* THE GATE IS ABOUT TIME FIRST, EVIDENCE SECOND.

     Twelve opt-ins before a score is what stops a fluke being crowned. But
     it was the only question asked, so an ad that had run a fortnight on a
     trickle of budget sat at "Too early" for ever: the word promised a
     verdict that could not arrive, on an ad that was already old enough to
     stop. Meanwhile the thing that made it un-scoreable — almost nothing to
     show after weeks — is itself the finding.

     So an ad that has not had its week is still too early, and one that has
     is scored on what it managed. It cannot be CROWNED on thin evidence —
     80 still needs ten leads and 90 still needs twenty-five, below — so
     what a thin score can do is fall, which is the direction that needs
     acting on. */
  if (realOptIns < minLeads && (ranDays == null || ranDays < SCORE_AFTER_DAYS)) {
    const waited = ranDays == null ? "" : ` in ${ranDays} day${ranDays === 1 ? "" : "s"}`;
    return { ...VERDICTS.thin, note: `${realOptIns} of ${minLeads} opt-ins${waited} — too early to score` };
  }
  // Scored, but on less than the evidence a full score asks for: said so, and marked.
  const thinEvidence = realOptIns < minLeads;

  const optIns = stats.leads;
  const leads = stats.paid || 0;
  const realLeads = real.paid || 0;
  const realSales = real.converted || 0;
  const realSpent = evidenceSpend ? evidenceSpend.spend || 0 : spend?.spend || 0;
  const peerOptIns = peer?.leads || 0;
  const peerLeads = peer?.paid || 0;
  const peerSales = peer?.converted || 0;
  const spent = spend?.spend || 0;
  const peerSpent = peerSpend?.spend || 0;
  const peerCpl = peerSpent && peerLeads ? peerSpent / peerLeads : null;

  const parts = [];

  // Lead rate — leads out of opt-ins.
  if (peerOptIns && peerLeads) {
    const mine = leads / optIns;
    const theirs = peerLeads / peerOptIns;
    parts.push({
      key: "rate", weight: weights.rate, ratio: mine / theirs,
      /* label/mine/theirs are for the hover card, which lays the four parts
         out in a column rather than running them into a sentence. The note
         stays as the sentence, for the places that still read one. */
      label: "Lead rate", mine: pct(mine), theirs: `${against} ${pct(theirs)}`,
      note: `lead rate ${pct(mine)} against ${their} ${pct(theirs)}`,
    });
  }

  // CPL — as leads per rupee, so spend with nothing bought is a real zero.
  if (spent > 0 && peerCpl) {
    const ratio = leads ? peerCpl / (spent / leads) : 0;
    parts.push({
      key: "cpl",
      weight: weights.cpl,
      ratio,
      label: "Cost per lead",
      mine: leads ? money(spent / leads) : `nothing on ${money(realSpent)}`,
      theirs: `${against} ${money(peerCpl)}`,
      note: leads ? `CPL ${money(spent / leads)} against ${their} ${money(peerCpl)}` : `no lead on ${money(realSpent)} against ${their} CPL ${money(peerCpl)}`,
    });
  }

  /* PROGRAMME SALES PER LEAD — COUNTED FROM THE FIRST ONE.

     This was neutral until the ad had made three, and "neutral" meant a
     ₹29,000 sale counted as nothing whatsoever. AD081 turned ₹69 into
     ₹29,000 and scored 69; AD149 turned ₹281 into ₹199 and scored 89. The
     account's two most profitable ads were below an ad that had sold nothing,
     because the only thing that pays for the business was the one thing the
     score could not see.

     One sale is not proof of a RATE — that is what the three were for, and
     AD048 printing 100 on a single conversion is the fluke they stopped. But
     it is not an absence either. So the sale counts from the first one, and
     the proof is asked for at the top of the scale instead: under
     SALES_COUNT_FROM the score is held at 79, exactly the way ten leads are
     asked for before 80. Credit for what it earned; no crown until it has
     earned it twice more. */
  /* SALES ARE READ OVER A LONGER FRAME THAN THE REST — see SALES_DAYS.

     Everything else here is steady over a week: a real ad takes twenty to
     sixty leads in seven days, which is sample enough. Sales are not. At
     nought to three a day an ad's whole sales figure can change by a third
     because one sale aged out of the window, and that moved AD116 from 81 to
     42 overnight while its lead flow went 28 to 26, and put AD067 — the
     steadiest ad on the account — at 58 for a single Tuesday.

     So `salesOver` carries this part's own window. The peer is read over the
     same days as the ad, because a fortnight's rate compared against a
     week's is not a comparison. */
  const sMine = salesOver?.mine || stats;
  const sPeer = salesOver?.peer || peer;
  const sLeads = sMine?.paid || 0;
  const sPeerLeads = sPeer?.paid || 0;
  const sSales = sMine?.converted || 0;
  const sPeerSales = sPeer?.converted || 0;
  if (sLeads && sPeerLeads) {
    if (sSales && sPeerSales) {
      const mine = sSales / sLeads;
      const theirs = sPeerSales / sPeerLeads;
      parts.push({
        key: "sales",
        weight: weights.sales,
        ratio: mine / theirs,
        label: "Sales per lead", mine: pct(mine), theirs: `${against} ${pct(theirs)}`,
        note: `${sSales} sale${sSales === 1 ? "" : "s"} from ${sLeads} leads, ${pct(mine)} against ${their} ${pct(theirs)}`,
      });
    } else {
      parts.push({ key: "sales", weight: weights.sales, ratio: 1, label: "Sales per lead", mine: "none yet", theirs: "counted level", note: `no sales yet, counted as ${their}` });
    }
  }

  // Volume — its leads against the average of the others.
  if (avgLeads > 0) {
    parts.push({
      key: "volume",
      weight: weights.volume,
      ratio: Math.min(VOLUME_CAP, leads / avgLeads),
      label: "Leads",
      mine: String(Math.round(leads)),
      /* THE ONLY ROW ON THE CARD THAT IS AN AVERAGE, SO IT IS THE ONLY ONE
         THAT SAYS SO.

         It read "93 vs 9" beside three rows of rates, and was asked about:
         "is that good compare? if that is avg means pls mention vs avg".
         Fair — the other three are the account's own rate, every opt-in and
         every rupee of it pooled, which is not a mean of anything. This one
         is leads divided by ads. A reader cannot tell those apart from a
         bare number, and the difference is what the comparison means. */
      theirs: `${against} average ${Math.round(avgLeads)} leads`,
      note: evidence
        ? `${Math.round(leads)} recent-weighted leads against the average ${unit}'s ${Math.round(avgLeads)}`
        : `${leads} lead${leads === 1 ? "" : "s"} against the average ${unit}'s ${Math.round(avgLeads)}`,
    });
  }

  if (!parts.length) {
    return { ...VERDICTS.steady, note: `${realOptIns} opt-ins, nothing in the set to compare with`, score: 66, ratio: 1, parts };
  }

  const total = parts.reduce((n, p) => n + p.weight, 0);
  const ratio = Math.exp(parts.reduce((n, p) => n + (p.weight / total) * Math.log(bounded(p.ratio)), 0));
  const raw = ratioScore(ratio);

  let score = raw;
  let held = "";
  /* WHICH WAY THE NUMBER WAS STOPPED, as well as why.

     Forty, fifty-nine and thirty-nine are not measurements: they are a floor,
     a ceiling and a kill line, and on the screen they looked exactly like a
     score of forty-one. Somebody reading a column of them cannot tell the
     app saying "this is what it is worth" from the app saying "I will not
     judge this yet", which is the more important of the two. The reason was
     always in the note; the DIRECTION is what the badge can show. */
  let hold = null;
  const stop = (kind, why) => {
    hold = kind;
    held = why;
  };
  /* THE CEILINGS THIS READING ASKS FOR — see CURRENT_GATES.

     Supplied rather than assumed, because a rolling week and a whole
     lifetime cannot be asked the same question. Given a list, it is the only
     list: the lifetime ceilings below all stand down, so nothing is charged
     twice and nothing calibrated for a year of data is applied to a week. */
  if (gates) {
    for (const g of gates) {
      const short =
        g.optIns != null && realOptIns < g.optIns
          ? { have: realOptIns, want: g.optIns, what: "opt-ins" }
          : g.leads != null && realLeads < g.leads
            ? { have: realLeads, want: g.leads, what: `lead${g.leads === 1 ? "" : "s"}` }
            : null;
      if (short && score > g.cap) {
        score = g.cap;
        stop("ceiling", `held at ${g.cap}: ${short.have} of ${short.want} ${short.what} in the window`);
      }
    }
  }
  if (!gates && score >= 90 && realLeads < LEADS_FOR_90) {
    score = 89;
    stop("ceiling", `held at 89: ${realLeads} of ${LEADS_FOR_90} leads for 90+`);
  }
  /* THE THREE LIFETIME GATES, every one of them read off the Best line
     rather than written out as 80 and 79. Written out, each of these became
     a gate that holds nothing the moment the line moves below its own cap —
     a score "held at 79" is already past a Best that begins at 75, so the
     ten leads, the three sales and the CPL rule would all have gone on being
     asked for while nothing whatever was being held back. */
  if (!gates && score >= BEST_SCORE && realLeads < LEADS_FOR_BEST) {
    score = BEST_CAP;
    stop("ceiling", `held at ${BEST_CAP}: ${realLeads} of ${LEADS_FOR_BEST} leads for ${BEST_SCORE}+`);
  }
  /* The sale counts, but one of them is still not a rate. Crowning an ad on a
     single conversion is how AD048 printed 100; this is where that is stopped
     now, at the top of the scale rather than by refusing to look. */
  if (!gates && score >= BEST_SCORE && realSales && realSales < SALES_COUNT_FROM) {
    score = BEST_CAP;
    stop("ceiling", `held at ${BEST_CAP}: ${realSales} of ${SALES_COUNT_FROM} sales for ${BEST_SCORE}+`);
  }
  /* Best is never dearer than the account. Best and over is where the account
     decides to scale, and it decides on CPL — an ad costing more per lead
     than the rest is not one to put more money behind, however much else it
     does well. Only where CPL can be measured. */
  const cplPart = parts.find((p) => p.key === "cpl");
  if (!gates && score >= BEST_SCORE && cplPart && cplPart.ratio < 1) {
    score = BEST_CAP;
    stop(
      "ceiling",
      leads
        ? `held at ${BEST_CAP}: CPL ${money(spent / leads)} is above ${their} ${money(peerCpl)}, and ${BEST_SCORE}+ needs it at or under`
        : `held at ${BEST_CAP}: no lead on ${money(realSpent)}, and ${BEST_SCORE}+ needs a CPL at or under ${their}`
    );
  }
  /* A THIN SCORE MAY FALL, BUT IT MAY NOT CLIMB.

     Opening the gate on age let an ad be scored on very little, and very
     little cuts both ways: one opt-in that happened to pay is a 100% lead
     rate and a CPL a third of the set's, which came out at 76 — "Steady",
     on one person. That is the fluke the twelve were there to stop.

     So while the evidence is thin the score cannot read better than Watch.
     Weak and Watch are both things to act on, which is what the number is
     wanted for; Steady and Strong are claims about a creative, and one
     opt-in cannot make them. */
  if (!gates && thinEvidence && score > THIN_SCORE_CAP) {
    score = THIN_SCORE_CAP;
    stop("ceiling", `held at ${THIN_SCORE_CAP}: ${realOptIns} of ${minLeads} opt-ins is not enough to call it better`);
  }
  /* THE SALES AN AD SHOULD HAVE MADE BY NOW, AND DIDN'T — see
     SALES_SHORTFALL_KEEP. Counted against the account's own leads-per-sale, so
     an ad that has not yet been given a sale's worth of leads is left alone,
     and one that has been given three is down to half. An ad with sales of its
     own is short only by what it still owes: three sales on a hundred leads at
     one-in-forty is level, and nothing is taken. */
  /* BOTH SIDES RECENT-WEIGHTED, or the sum is in two different units.

     The first cut divided the ad's LIFETIME leads by the account's RECENT
     rate, and AD067 — 318 leads and 45 sales over a year, the best ad in the
     account — came out six sales short and fell from 83 to 40. Its leads
     were counted across a year; the rate they were held to came from the
     last few weeks. Weighted against weighted, a year-old lead is a fifth of
     a lead and asks for a fifth of a sale, which is the question actually
     being asked: is it selling LATELY. */
  /* COUNTED AS A PROPORTION, NOT AS A NUMBER OF SALES.

     The first cut took `expected - actual` and dropped 20% for each whole
     sale missed. That number grows with the AD, not with how badly it is
     doing: AD067 sells one lead in 8 against the account's one in 6.2 — 23%
     behind — but it is big enough that 23% is eight absolute sales, so it
     lost 83% of its score and fell from 83 to 40. AD131, seventy per cent
     behind, lost 36%, because it is small. The rule was ranking size.

     So a step is a HALVING of the sale rate the ad should have: half what it
     owes costs 20%, a quarter 36%, an eighth 51%. An ad a little behind is a
     little behind however many leads it carries, and an ad that never sells
     keeps falling as its leads pile up, which is what was asked for. */
  const leadsPerSale = peerSales > 0 && peerLeads ? peerLeads / peerSales : null;
  const owed = leadsPerSale ? leads / leadsPerSale : 0;
  const made = stats.converted || 0;
  // Under one expected sale the ad has not had its chance yet; `made` is floored
  // so a nought is a real shortfall rather than a division by one.
  const missed = owed >= 1 ? Math.floor(Math.log2(owed / Math.max(made, 0.5))) : 0;
  let fell = "";
  if (!skipShortfall && missed > 0 && score > 0) {
    const keep = SALES_SHORTFALL_KEEP ** missed;
    const before = score;
    score = Math.round(score * keep);
    hold = "drop";
    // Said in sales rather than in counts: the arithmetic is on recent-weighted
    // leads, and printing "318 leads" beside a sum that did not use 318 of
    // anything is how a note stops being checkable.
    fell =
      `down from ${before}: ${made < 0.5 ? "no sales" : `${made.toFixed(0)} sale${made.toFixed(0) === "1" ? "" : "s"}`} where its recent leads ` +
      `owed ${owed.toFixed(0)} at ${their} one in ${Math.round(leadsPerSale)}`;
  }
  /* THE LAST SEVEN DAYS — see RECENT_FLOOR above.

     Applied after the lifetime arithmetic and before the floors, so the
     floors still have the last word: an ad held at 40 for being cheap is
     not dropped under it by a quiet week, and one held at 79 for want of
     leads is not lifted over it by a loud one. */
  let recentSaid = "";
  if (!skipRecent && recent && recent.spend > 0) {
    // No return at all is the worst reading (0), not a missing one.
    const roas = recent.roas ?? ROAS_NONE;
    const best = recent.sales >= RECENT_BEST.sales && roas >= RECENT_BEST.roas;
    const floor = recent.sales >= RECENT_FLOOR.sales && roas >= RECENT_FLOOR.roas;
    const said = `${recent.sales} sale${recent.sales === 1 ? "" : "s"} and ROAS ${showRoas(roas)} in the last ${recent.days} days`;
    if (best) {
      const before = score;
      score = Math.min(100, Math.round(score * RECENT_LIFT));
      if (score !== before) recentSaid = `up from ${before}: ${said}`;
    } else if (!floor) {
      const before = score;
      score = Math.round(score * RECENT_KEEP);
      hold = "drop";
      recentSaid =
        `down from ${before}: ${said}, under ${RECENT_FLOOR.sales} sales at ROAS ${RECENT_FLOOR.roas}`;
    }
  }

  /* THE LEAD STREAK — see STREAK_STEP above. Weeks of unbroken delivery
     count up, weeks of spending on nothing count down, and the whole thing
     stops at three weeks either way. */
  let streakSaid = "";
  if (!skipStreak && streak && (streak.good >= STREAK_DAYS || streak.dry >= STREAK_DAYS)) {
    const up = streak.good >= STREAK_DAYS;
    const run = up ? streak.good : streak.dry;
    const weeks = Math.min(STREAK_CAP, Math.floor(run / STREAK_DAYS));
    const before = score;
    score = Math.max(0, Math.min(100, Math.round(score * (1 + (up ? 1 : -1) * weeks * STREAK_STEP))));
    if (score !== before) {
      if (!up) hold = "drop";
      streakSaid =
        `${score > before ? "up" : "down"} from ${before}: ${run} days ` +
        `${up ? "running with a lead" : "spending with no lead"}, ${weeks} week${weeks === 1 ? "" : "s"} ` +
        `at ${Math.round(STREAK_STEP * 100)}%`;
    }
  }

  /* The top two bands, asked for in the last week — see NINETY_NEEDS. A
     score reaches them by selling NOW, not by having sold once.

     Off under V2: when the score IS the week, asking the week a second time
     at the top of the scale charges an ad twice for one bad fortnight. */
  if (!skipTopGates && recent) {
    const sold = recent.sales || 0;
    const back = recent.roas ?? ROAS_NONE;
    const met = (need) => sold >= need.sales && back >= need.roas;
    /* A NARROWING SCALE, NOT A CUT-OFF — see NINETY_KNEE.

       Three shapes were tried before this one, and each failed on the real
       register.

       A clamp to 90 flat put AD067, AD116 and AD173 — 94, 92 and 92 before
       it — all on exactly 90. Three ads on one number is the top of the
       table refusing to say which is best, which is the one thing it is for.

       Folding 90-100 into a band under 90 spread those three, and then read
       a 92 as 85 while an honest 88 kept its 88.

       Withholding the week's bonuses spread them too, and put AD067 — nine
       sales, a record worth 83 — at 83, below AD046 on five sales and a
       record worth 76, because AD046's bonuses stopped at 88 and so were
       never taken back. A better ad reading lower is worse than a tie: it is
       a reason to switch off the wrong ad.

       All three share one fault, which is a threshold. Any rule that treats
       89 and 91 differently has a cliff at 90, and ads land on both sides of
       it for reasons that have nothing to do with which is better.

       So there is no threshold. Above the knee the scale simply narrows: the
       sixteen points from 84 to 100 are read out over the five from 84 to
       89. It is continuous at the knee, so nothing jumps; it is increasing,
       so nothing overtakes; it stops at 89, so the last five points of the
       scale can only be bought with the week. AD067, AD116 and AD046 come
       out 89, 87 and 85 — in the order they earned, each with a number of
       its own. */
    if (score > NINETY_KNEE && !met(NINETY_NEEDS)) {
      const before = score;
      const room = NINETY_TOP - NINETY_KNEE;
      score = NINETY_KNEE + Math.round((room * (score - NINETY_KNEE)) / (100 - NINETY_KNEE));
      /* Said as what the top of the scale costs, not as the arithmetic. The
         reader wants the price and their own figure; that the points between
         the knee and 89 are compressed to fit is true and is not a thing
         anybody needs told on a hover. */
      stop(
        "ceiling",
        `down from ${before}: the top of the scale needs ${NINETY_NEEDS.sales} sales at ` +
          `ROAS ${NINETY_NEEDS.roas} or more in 7 days, and it has ${sold} at ${showRoas(back)}`
      );
    } else if (score >= 100 && !met(HUNDRED_NEEDS)) {
      /* Only reachable by an ad that cleared the 90 gate above — an ad that
         fails the 90 gate has already been folded well under a hundred, and
         two ceiling notes on one row said the same thing twice. */
      score = 99;
      stop("ceiling", `held at 99: ${HUNDRED_NEEDS.sales} sales at ROAS ${HUNDRED_NEEDS.roas} or more in 7 days makes 100, and it has ${sold} at ${showRoas(back)}`);
    }
  }

  /* Not selling, but still cheaper than the account — see CHEAP_LEAD_FLOOR.
     Only the shortfall is undone by this; the kill line below still has the
     last word, because a CPL over ₹1,700 is not cheap by anybody's reading. */
  const myCpl = leads ? spent / leads : null;
  if (missed > 0 && score < CHEAP_LEAD_FLOOR && myCpl != null && peerCpl && myCpl <= peerCpl) {
    score = CHEAP_LEAD_FLOOR;
    stop("floor", `held at ${CHEAP_LEAD_FLOOR}: not selling, but CPL ${money(myCpl)} is at or under ${their} ${money(peerCpl)}`);
  }

  const provenPoor = realLeads >= LEADS_FOR_UNDER_40 || (peerCpl != null && realSpent >= SPEND_CPLS_FOR_UNDER_40 * peerCpl);
  if (score < 40 && !provenPoor) {
    score = 40;
    stop("floor", `held at 40: ${realLeads} lead${realLeads === 1 ? "" : "s"}${realSpent ? ` on ${money(realSpent)}` : ""} is not enough to call it poor`);
  }

  /* killLine: { spend, leads } over the ad's last KILL_WINDOW_DAYS of running. */
  const overKill = killLine && killLine.spend >= KILL_CPL && (!killLine.leads || killLine.spend / killLine.leads > KILL_CPL);
  // Said whenever the line is crossed, even when the score is already under it — it is the reason to switch off.
  if (overKill) {
    score = Math.min(score, KILL_CEILING);
    const cost = killLine.leads ? `CPL ${money(killLine.spend / killLine.leads)}` : `no lead on ${money(killLine.spend)}`;
    stop("kill", `over the ${money(KILL_CPL)} kill line: ${cost} in its last ${KILL_WINDOW_DAYS} days`);
  }

  const thin = thinEvidence ? `${realOptIns} of ${minLeads} opt-ins: scored on what it has` : "";
  // `fell` is kept beside `held` rather than inside it: a score can be dropped
  // for not selling AND then held at a floor, and the reader needs both.
  const note = [...parts.map((p) => p.note), fell, recentSaid, streakSaid, held, thin].filter(Boolean).join(" · ");
  /* The adjustments as a list rather than run into the sentence, so the
     hover card can show them one to a line. Same strings, same order. */
  const lines = [fell, recentSaid, streakSaid, held, thin].filter(Boolean);
  return {
    ...wordAt(score),
    note,
    lines,
    score,
    rawScore: raw,
    ratio,
    parts,
    held: Boolean(held),
    // "ceiling" it was not allowed to rise past, "floor" it was not allowed to
    // fall through, "kill" the account's own stop. Null when the number is its own.
    hold,
    killed: Boolean(overKill),
    thinEvidence,
    // Whole expected sales the ad is short, and nought when it owes none.
    missedSales: missed > 0 ? missed : 0,
  };
}

/* An ad that has never been switched on has no verdict to give — and calling
   it "no data" beside a paused ad that genuinely failed would blur the two. */
export function diagnoseAd(ad, stats, peer, options) {
  if (ad?.status === "Not started") return { ...VERDICTS.new, note: "not switched on yet" };
  return diagnose(stats, peer, options);
}

/* Ad sets, campaigns and creatives running as several ads carry their own
   spend, and are scored the same way an ad is — against the whole account. */
export function diagnoseSpender(stats, peer, spend, peerSpend, options = {}) {
  return diagnose(stats, peer, { ...options, spend, peerSpend });
}
