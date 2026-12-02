/* ==========================================================================
   BOARD

   A board you compose yourself: one card per thing you actually watch. A
   card is an ad set, or the Winner set, or the Graveyard, or every test set
   at once — each showing its best and its worst over a window you pick.

   The four fixed boxes it replaces asked one question each and could not be
   pointed anywhere. If AS006 is where the money is going this week, there
   was no way to say so; the screen decided what you cared about.

   WHAT EACH CARD MEASURES AGAINST

   An ad set card judges its ads against THAT SET over the same window. Ad
   sets differ in audience, budget and bid, so the siblings that ran under
   the same conditions are the fair comparison — the rule the whole app runs
   on.

   Winner and Graveyard cards judge against the WHOLE ACCOUNT instead. A set
   assembled entirely from creatives you promoted has a ceiling for an
   average and one assembled from creatives you rejected has a floor; "beats
   the other things I threw away" is not a finding.

   Every card says on its face which of the two it used.
   ========================================================================== */

import { addDays, countDays, endOfMonth, startOfMonth, todayIso } from "./daterange.js";
import { aggregate, filterByDate } from "./leads.js";
import { PEER_DELIVERING } from "./moves.js";
import { adsetRollup } from "./adsets.js";
import { funnelStages } from "./funnel.js";
import { aggregateConversions, filterConversionsByDate } from "./conversions.js";
import { adStanding, historyOf, wholeHistory } from "./lifetime.js";

/* One day included, because "how many paid today" is the question this
   board gets asked first thing in the morning and three days was the
   shortest it could answer. */
export const WINDOWS = [1, 3, 7, 14, 30];

/* WHAT A CARD DRAWS

   One scope, four ways of looking at it. The board began with a single kind
   — two ranked lists of ad numbers — which answers "which creative" well
   and answers "how is it going" not at all: a rate is a number you have to
   read, compare to another number you have to remember, and turn into a
   direction yourself.

   Ads    the two lists, best and poor. The decision view.
   Trend  the same window drawn day by day. Shape rather than a figure —
          27% over seven days reads identically whether it climbed there or
          fell there, and only this tells you which.
   Meter  the rate against the scale, as a dial. Where a number sits between
          nothing and a top ad, without arithmetic.
   Money  what came in and what it cost, against the window before it.
   Target a month's worth of paid leads, spread over the month's days and
          counted down as they arrive.
   Full   the Results strip on a tile: spend, the funnel from checkout to
          payment, what came back, and what it cost.

   Every kind reads the same built card; none of them fetches anything of
   its own. */
export const CARD_KINDS = [
  { key: "list", label: "Ads" },
  { key: "trend", label: "Trend" },
  { key: "meter", label: "Meter" },
  { key: "money", label: "Money" },
  { key: "target", label: "Target" },
  { key: "stats", label: "Full" },
  /* Funnel  where people fall out between the checkout, the 199 and the
             programme. A rate says 27% converted; only this says which of
             the two drops is the one worth working on.
     Sets    every ad set against every other, on what a paid lead costs.
             The one card that ignores its own scope: budget is decided per
             set, so the comparison that changes tomorrow's spend is across
             them, and a card showing one set cannot make it. */
  { key: "funnel", label: "Funnel" },
  { key: "sets", label: "Ad sets" },
];

export const CARD_KIND_KEYS = CARD_KINDS.map((k) => k.key);

/* A month's paid leads. Monthly rather than daily because that is how the
   number gets decided — nobody sets out to take 33 payments on a Tuesday —
   and daily is what it has to become to be any use on a Tuesday. */
export const TARGET_DEFAULT = 1000;

/* Where a target stands today.

   Everything here is calendar-month, ignoring the card's window. A window
   is for comparing like with like; a target is a promise about a month, and
   showing seven days of it against a monthly number would be arithmetic
   nobody asked for.

   The month's own length does the dividing. February and August need
   different days to hit the same thousand, and a flat "1000/30" would be
   wrong in both. */
export function targetState(target, paid, today = todayIso()) {
  const from = startOfMonth(today);
  const total = countDays(from, endOfMonth(today)) || 30;
  const gone = countDays(from, today) || 1;
  const left = Math.max(0, total - gone);
  const perDay = target / total;
  // Today counts as under way, not finished, so "expected by now" is the
  // days already closed plus the one in progress.
  const expected = perDay * gone;
  const remaining = Math.max(0, target - paid);
  return {
    target,
    paid,
    remaining,
    done: target ? Math.min(1, paid / target) : 0,
    perDay,
    expected,
    ahead: paid - expected,
    onTrack: paid >= expected,
    days: total,
    gone,
    left,
    // What each remaining day has to bring. Today is still open, so it is
    // one of the days that can carry it.
    needPerDay: remaining / Math.max(1, left + 1),
  };
}

export function kindOf(kind) {
  return CARD_KIND_KEYS.includes(kind) ? kind : "list";
}
/* 0 means "all of them". A cap is right for a glance and wrong when you are
   hunting for one ad — the list scrolls, so an uncapped card costs height it
   already has. */
export const COUNTS = [3, 5, 10, 0];
export const countLabel = (n) => (n ? String(n) : "All");

/* WHERE AN AD LANDS

   On the score, and nowhere else. Best is 80 or more on payments, poor is
   under 40, and everything between is ordinary and on neither list. The
   card used to grade a raw payment rate against a fifty-per-cent ad and
   split its lists at its own line, so the same ad read Poor here and Best
   on Moves — see lib/lifetime.js for the one verdict that replaced both.
   The window decides which ads are on the card and what their figures
   say; it does not change how good they are. */

/* DEAD, RATHER THAN MERELY QUIET

   An ad that has produced nothing for five days running is the worst thing
   on a card — worse than one converting badly, because a bad rate is at
   least a rate. It used to rank last, behind every ad with leads, which is
   how AS010 could show AD078 at 17% above three ads that had delivered
   nothing all week.

   Five days matches MIN_DAYS on the Moves screen: long enough for Meta's
   learning phase, short enough that an ad burning budget is not left alone
   for a week. And the ad's SET has to be delivering before its silence
   means anything — that is the same test moves.js uses to tell "live but
   silent" from "too early", and without it every ad launched yesterday
   would be filed as the worst creative in the register. */
export const DEAD_DAYS = 5;

/* SERVED, OR NEVER GIVEN A CHANCE

   AD070 spent two rupees in three weeks and took no leads. So did AD071, on
   thirteen. They sat at the top of the poor list next to ads that had spent
   thousands and returned nothing, and the list said the same thing about
   both: no leads, never. It reads as a verdict on the creative, and it
   invites you to switch off four ads nobody has ever seen.

   They had not failed. Meta's auction inside AS009 was handing the budget to
   AD066 and AD067 and giving these four a few paise of leftover impressions.
   Two rupees cannot buy a lead at a four-hundred-rupee cost per lead —
   nothing could have. Judging that as performance is judging an experiment
   that was never run.

   So the bar is one lead's worth of spend, taken from what leads actually
   cost on this card rather than a number picked here: below that, zero leads
   is the expected outcome and carries no information. Above it, silence
   means something and the ad belongs on the list.

   Deliberately a RATIO, not an amount. A ₹50 threshold would be far too high
   for an account paying ₹20 a lead and far too low for one paying ₹2,000,
   and the register should not have to be told which it is. */
export const SERVED_LEADS_WORTH = 1;

/* Two days is the shortest run that says anything. One is a payment. */
export const MIN_STREAK = 2;

/* THE OTHER STREAK

   Days in a row an ad has taken a payment, counted back from today. One day
   without one ends it — which is the standard you set for a good ad: every
   day it must bring a paid lead.

   Counted from the whole history for the same reason silence is: a streak
   that began before a 3-day window did is still a streak, and a window that
   starts inside it would report its own length.

   Today is allowed to be still running. If nothing has paid yet this morning
   the count starts at yesterday, otherwise every streak on the board would
   read zero until the first payment of the day lands and then jump. A streak
   that truly ended yesterday reads the same as one still going for one more
   day, which is the price of not lying every morning. */
export function streakIndex(rows, data, today = todayIso()) {
  const byNumber = new Map(data.ads.map((a) => [String(a.number).toUpperCase(), a.id]));
  const paid = new Map();
  (rows || []).forEach((row) => {
    if (!row.paid || !row.iso) return;
    const id = byNumber.get(String(row.adNumber || "").toUpperCase());
    if (!id) return;
    if (!paid.has(id)) paid.set(id, new Set());
    paid.get(id).add(row.iso);
  });

  return (adId) => {
    const days = paid.get(adId);
    if (!days) return 0;
    let day = days.has(today) ? today : addDays(today, -1);
    let n = 0;
    // 400 is the same runaway guard daysRunning uses.
    while (days.has(day) && n < 400) {
      n += 1;
      day = addDays(day, -1);
    }
    return n;
  };
}

/* Days since an ad last took a lead, from the whole history rather than the
   card's window — a 30-day silence has to be visible on a 3-day card, and a
   window that starts after the last lead can only ever report zero. Returns
   null for an ad that has never taken one. */
export function silenceIndex(rows, data, today = todayIso()) {
  const byNumber = new Map(data.ads.map((a) => [String(a.number).toUpperCase(), a.id]));
  const last = new Map();
  (rows || []).forEach((row) => {
    const id = byNumber.get(String(row.adNumber || "").toUpperCase());
    if (!id || !row.iso) return;
    const seen = last.get(id);
    if (!seen || row.iso > seen) last.set(id, row.iso);
  });
  return (adId) => {
    const iso = last.get(adId);
    if (!iso) return null;
    return Math.max(0, (countDays(iso, today) || 1) - 1);
  };
}

/* Eight fields, saturated rather than tinted. The pastel set read as
   unfinished — a wash over a white card rather than a card — and the whole
   point of colour here is that you find the tile you want without reading
   any of them.

   Each carries its own foreground: eight are dark fields with light type and
   eight are light fields with dark type. Every pairing, and both accents on
   every field, clears 4.5:1 — checked, not eyeballed. */
/* The original eight stay first and in order, so every board already
   arranged keeps the colours it was given — defaultCards assigns by index,
   and reshuffling this list would repaint a register nobody asked to change. */
export const CARD_COLOURS = [
  "forest", "lemon", "plum", "periwinkle", "teal", "coral", "charcoal", "sky",
  "black", "white", "navy", "mint", "wine", "tangerine", "steel", "blush",
];

/* The pastel names a board may already be saved with. Without this a card
   stored as "mint" would ask for a field colour nothing defines any more and
   render with no background at all — the register keeps its old value and
   this reads it, exactly as RETIRED_STATUS does for statuses. */
/* mint is deliberately absent: it was a pastel, it is a field again, and a
   board saved with it should get the mint rather than be sent to forest. */
const RETIRED_COLOURS = { violet: "plum", rose: "coral", amber: "lemon", sand: "charcoal" };

export function colourOf(colour) {
  if (CARD_COLOURS.includes(colour)) return colour;
  return RETIRED_COLOURS[colour] || CARD_COLOURS[0];
}

/* Three tile sizes, and a grid that packs the holes they leave. A bento
   whose tiles are all one size is a table with rounded corners; a bento
   whose tiles are mixed but flow in order leaves a gap under every wide one,
   which is exactly what the first version did. */
/* Four tiles, on a grid whose row is now half what it was: Mini takes one
   row, S and M two, L four. Halving the track rather than adding a taller
   size keeps every existing card exactly the height it already had — an S
   was 204px and is 94 + 16 + 94, which is the same 204 — so nobody's board
   changes shape because a smaller option appeared. */
export const SIZES = [
  { key: "xs", label: "Mini", cols: 1, rows: 1 },
  { key: "s", label: "S", cols: 1, rows: 2 },
  { key: "m", label: "M", cols: 2, rows: 2 },
  { key: "l", label: "L", cols: 2, rows: 4 },
];

const rateOf = (b) => (b?.leads ? (b.paid || 0) / b.leads : 0);

/* Every card you could add, in the order they are worth watching: the
   overview, the two destinations, then the test sets by number. */
export function cardScopes(data) {
  const sets = [...data.adsets].sort((a, b) => a.number.localeCompare(b.number));
  const isSource = (s) => s.type !== "Winner" && s.type !== "Graveyard";
  return [
    /* ONE OVERVIEW, NOT TWO.

       There were two: "All test sets" excluded the Winner and Graveyard
       sets, and "Everything" did not. That distinction only survives while
       nobody wants to see a promoted ad next to the ads still being tested
       — and a promoted ad is, by definition, one of the best you have. It
       cost the same question three times: why is AD077 not here, why is
       AD092 not here, why is AD046 not here.

       So the scope covers the register and the Moved toggle takes back out
       whatever has already been dealt with. Turning it on gives exactly
       what "All test sets" used to be, and leaving it off answers the
       question the old card could not. One card, one control, and the two
       answers are a click apart rather than two tiles apart. */
    { key: "account", label: "All ads", sub: "every ad in the register", compareTo: "account" },
    ...sets
      .filter((s) => s.type === "Winner")
      .map((s) => ({ key: `adset:${s.id}`, label: s.number, sub: s.name, compareTo: "account" })),
    ...sets
      .filter((s) => s.type === "Graveyard")
      .map((s) => ({ key: `adset:${s.id}`, label: s.number, sub: s.name, compareTo: "account" })),
    ...sets
      .filter(isSource)
      .map((s) => ({ key: `adset:${s.id}`, label: s.number, sub: s.name, compareTo: "scope" })),
  ];
}

/* The stored value, whatever shape it arrived in.

   A card saved between the Covers row landing and this being fixed holds
   the whole resolved scope object instead of its key. That card cannot
   resolve, cannot build, and took the board with it. Reading the key back
   out of the object costs one line and means nobody has to go and delete a
   card to get their dashboard back. */
/* "all" was the test-sets-only overview and is now the whole register. A
   board saved with it resolves here rather than failing to build — the same
   read-back RETIRED_COLOURS does for a colour that no longer exists. */
const RETIRED_SCOPES = { all: "account" };

export function scopeKeyOf(scope) {
  if (typeof scope === "string") return RETIRED_SCOPES[scope] || scope;
  if (scope && typeof scope === "object" && typeof scope.key === "string") return RETIRED_SCOPES[scope.key] || scope.key;
  return "";
}

export function scopeOf(data, key) {
  const want = scopeKeyOf(key);
  return cardScopes(data).find((s) => s.key === want) || null;
}

/* Which ads have already been moved, and where to.

   Promoting an ad does not take it out of its test set — it makes a COPY in
   the Winner set carrying the original's number in duplicateOf, or its id in
   sourceAdId. So the original goes on appearing in the test-set lists
   afterwards, which is right (it is still running there) but leaves one
   question unanswered: of these, which have I already acted on?

   Built once per board rather than per ad: copiesOf walks every ad in the
   register, and doing that inside a list of ten is a hundred passes for an
   answer that does not change between them. */
export function movedIndex(data) {
  const kindOf = new Map(data.adsets.map((s) => [s.id, s.type]));
  const winner = new Set();
  const graveyard = new Set();

  data.ads.forEach((copy) => {
    const kind = kindOf.get(copy.adsetId);
    const into = kind === "Winner" ? winner : kind === "Graveyard" ? graveyard : null;
    if (!into) return;
    // Both links, because the register has been filled from two directions:
    // ads built here carry sourceAdId, ads read back from their Meta names
    // carry only the (D56) marker parsed into duplicateOf.
    /* The copy itself, as well as what it was copied FROM.

       Only the sources were indexed, which is right for a test-set card —
       the question there is "have I already acted on this one". On a card
       that spans the whole register the ad sitting in the Winner set is
       itself the thing you would want to hide, and AD077 could not be
       filtered because nothing pointed at it. */
    into.add(copy.id);
    if (copy.number) into.add(copy.number);
    if (copy.sourceAdId) into.add(copy.sourceAdId);
    (copy.duplicateOf || []).forEach((number) => into.add(number));
  });

  return {
    winner: (ad) => winner.has(ad.id) || winner.has(ad.number),
    graveyard: (ad) => graveyard.has(ad.id) || graveyard.has(ad.number),
    // Either destination. One toggle covers both because the question is
    // "have I dealt with this ad", not "which way did it go".
    any: (ad) => winner.has(ad.id) || winner.has(ad.number) || graveyard.has(ad.id) || graveyard.has(ad.number),
  };
}

// Which ads a scope covers.
function adsInScope(data, rawKey) {
  const key = scopeKeyOf(rawKey);
  // "all" resolves to "account" before it gets here — see RETIRED_SCOPES.
  if (key === "account") return data.ads;
  const id = String(key || "").replace(/^adset:/, "");
  return data.ads.filter((a) => a.adsetId === id);
}

/*
  One card's contents.

  `agg` is passed in rather than computed here so a board of eight cards
  sharing three windows aggregates three times, not eight.
*/
/* The card's own last N days, one bucket a day.

   Not decoration. A card reports one number for a window, and one number
   cannot tell a set that is climbing from one that is collapsing — 27% over
   seven days reads the same either way. The strip underneath is what makes
   the difference visible without opening anything. */
export function dailySeries(rows, adIds, days, today = todayIso()) {
  const buckets = [];
  for (let i = days - 1; i >= 0; i -= 1) buckets.push({ iso: addDays(today, -i), leads: 0, paid: 0 });
  const at = new Map(buckets.map((b) => [b.iso, b]));
  (rows || []).forEach((row) => {
    if (!adIds.has(row.adId)) return;
    const b = at.get(row.iso);
    if (!b) return;
    b.leads += 1;
    if (row.paid) b.paid += 1;
  });
  return buckets;
}

/* THE RANKING, IN ONE PLACE

   The strip along the top and the cards under it name the same ads over the
   same days, so there is one implementation and both call it — two views
   disagreeing about the same window is worse than either ordering.

   TOP AND POOR ARE ABOUT THE DAYS ON SCREEN

   They used to be the all-dates score, and the window only chose which ads
   appeared. So AD061 led the 7-day Top on a score of 86 from August while
   its week read 0 leads of 5 opt-ins on ₹29 — best ad of the week by a
   history the week had nothing to do with. The account asked for the rule
   in its own words: top is the ad that brings MORE LEADS at LESS CPL, poor
   the one that brings FEWER LEADS at HIGHER CPL. The score still rides on
   every row, and still decides Moves and the Ladder; it no longer decides
   these two lists.

     Top   at least TOP_MIN_LEADS leads in the window (one on a single day),
           at a CPL at or under the window's own CPL — the scope's spend over
           its leads, so "cheap" moves with the week instead of being a fixed
           price. Most leads first; the cheaper of two equal ads first.

     Poor  a CPL over the window's own CPL, or no lead at all on at least one
           lead's worth of spend. The zero-lead ads first, most spent first
           — money gone with nothing back — then the dearest CPL first. An ad
           that has spent less than a lead costs is not poor, it is untested.

   WITHOUT SPEND PER AD there is no CPL, and a sheet-fed funnel is exactly
   that. The same idea is asked of what there is: Top is at least
   TOP_MIN_LEADS leads at a lead rate over the window's, most leads first;
   Poor is at least POOR_MIN_OPTINS opt-ins at a lead rate under it, the
   ones with no lead first. Dead ads — live, silent for days, in a set that
   is delivering — lead the poor side there, because silence is the only
   cost signal left.

   Only live ads are listed: an ad already switched off is a decision made. */
export const TOP_MIN_LEADS = 2;
export const POOR_MIN_OPTINS = 10;

export function splitByLine(withLeads, silent, peerRate, { top = 5, accountCpl = null, minLeads = TOP_MIN_LEADS } = {}) {
  const live = (e) => e.ad.status === "Active";
  const byNumber = (a, b) => a.ad.number.localeCompare(b.ad.number);
  const byQuiet = (a, b) => b.quiet - a.quiet || byNumber(a, b);
  const need = Math.max(1, minLeads);

  const dead = silent.filter((e) => e.dead).sort(byQuiet);
  const starved = silent.filter((e) => e.dead && e.starved).sort(byQuiet);
  const common = {
    deadCount: dead.length,
    starvedCount: starved.length,
    starvedAds: starved.map((e) => e.ad.number),
    offCount: withLeads.filter((e) => !live(e)).length,
  };

  if (accountCpl != null && accountCpl > 0) {
    [...withLeads, ...silent].forEach((e) => {
      e.cpl = e.paid && e.spent > 0 ? e.spent / e.paid : null;
    });
    const best = withLeads
      .filter((e) => live(e) && e.paid >= need && e.cpl != null && e.cpl <= accountCpl)
      .sort((a, b) => b.paid - a.paid || a.cpl - b.cpl || byNumber(a, b));
    const nothing = [...withLeads, ...silent]
      .filter((e) => live(e) && !e.paid && (e.spent || 0) >= accountCpl)
      .sort((a, b) => b.spent - a.spent || byNumber(a, b));
    const dear = withLeads
      .filter((e) => live(e) && e.paid > 0 && e.cpl != null && e.cpl > accountCpl)
      .sort((a, b) => b.cpl - a.cpl || byNumber(a, b));
    const listed = new Set([...best, ...nothing, ...dear].map((e) => e.ad.id));
    return {
      ...common,
      best,
      poor: [...nothing, ...dear],
      // Brought a lead or two, under the floor, and on neither list.
      unjudged: withLeads.filter((e) => live(e) && e.paid > 0 && !listed.has(e.ad.id)),
      by: "cpl",
      accountCpl,
    };
  }

  const best = withLeads
    .filter((e) => live(e) && e.paid >= need && peerRate > 0 && e.rate > peerRate)
    .sort((a, b) => b.paid - a.paid || b.rate - a.rate || byNumber(a, b));
  const under = withLeads
    .filter((e) => live(e) && e.leads >= POOR_MIN_OPTINS && e.rate < peerRate)
    .sort((a, b) => (a.paid ? 1 : 0) - (b.paid ? 1 : 0) || a.rate - b.rate || b.leads - a.leads || byNumber(a, b));
  const deadShown = Math.max(Math.ceil(top / 2), top - under.length);
  const listed = new Set([...best, ...under].map((e) => e.ad.id));
  return {
    ...common,
    best,
    poor: [...dead.slice(0, deadShown), ...under, ...dead.slice(deadShown)],
    unjudged: withLeads.filter((e) => live(e) && e.paid > 0 && !listed.has(e.ad.id)),
    by: "rate",
    accountCpl: null,
  };
}

export function buildCard(data, agg, card, rows, moved, today = todayIso(), silence = null, prevAgg = null, cost = null, monthAgg = null, streak = null, untraced = 0, standing = null, untracedValue = 0) {
  const { days, top = 5, hide } = card;
  const key = scopeKeyOf(card.scope);
  const scope = scopeOf(data, key);
  if (!scope) return null;

  const ads = adsInScope(data, key);
  /* Which set an ad ran in. On a set card this is the card's own name and
     goes unshown; on the overview it is the difference between a list of ad
     numbers and a list you can act on, because AD056 tells you nothing about
     where to go and change it. */
  const setNumber = new Map(data.adsets.map((s) => [s.id, s.number]));

  /* Each ad's standing, from the whole history the board passes in. Called
     on its own a card has only its window, and judges on that — the same
     function either way, so the answer can only differ by the evidence. */
  const fallback = standing ? null : historyOf(agg, null, data);
  const standingFor = standing || ((ad) => adStanding(ad, fallback));

  /* Days on which an ad took a payment, not just a lead.

     "Every day it must bring a paid lead" is a real distinction between two
     ads on the same rate: one paying a little every day and one that took
     everything in a single afternoon and has been quiet since. It rides
     alongside the score rather than inside it — see THE SCORE. */
  const paidDays = new Map();
  (rows || []).forEach((row) => {
    if (!row.paid || !row.adId) return;
    if (!paidDays.has(row.adId)) paidDays.set(row.adId, new Set());
    paidDays.get(row.adId).add(row.iso);
  });

  const entries = ads
    .map((ad) => {
      const b = agg?.byAd?.get(ad.id);
      if (!b || !b.leads) return null;
      const seen = silence ? silence(ad.id) : null;
      return {
        ad,
        // Days running with a payment. Zero on an ad that has never had one.
        hot: streak ? streak(ad.id) : 0,
        set: setNumber.get(ad.adsetId) || "",
        /* Days since its last lead, on every row rather than only the ones
           with none in the window. An ad can have taken twenty leads and
           none for a fortnight; the rate says nothing about that and the
           list looked identical either way. */
        quiet: seen == null ? Infinity : seen,
        leads: b.leads,
        paid: b.paid || 0,
        created: b.created || 0,
        failed: b.failed || 0,
        converted: b.converted || 0,
        revenue: b.revenue || 0,
        backend: b.backend || 0,
        value: b.value || 0,
        rate: rateOf(b),
        // What this ad alone cost in the window — null when spend stops at the ad set.
        spent: cost?.ads ? cost.ads.get(String(ad.number).toUpperCase()) || 0 : null,
        standing: standingFor(ad),
        paidDays: paidDays.get(ad.id)?.size || 0,
        inWinner: moved ? moved.winner(ad) : false,
        inGraveyard: moved ? moved.graveyard(ad) : false,
        inMoved: moved ? moved.any(ad) : false,
      };
    })
    .filter(Boolean);

  const totals = entries.reduce(
    (t, e) => ({
      ads: t.ads + 1,
      leads: t.leads + e.leads,
      created: t.created + e.created,
      failed: t.failed + e.failed,
      paid: t.paid + e.paid,
      converted: t.converted + e.converted,
      revenue: t.revenue + e.revenue,
      backend: t.backend + e.backend,
      value: t.value + e.value,
    }),
    { ads: 0, leads: 0, created: 0, failed: 0, paid: 0, converted: 0, revenue: 0, backend: 0, value: 0 }
  );

  /* Sales that arrived in the window and belong to no ad, because the phone
     that paid is in no lead.

     Only the account card takes them. They have no ad, so they have no ad
     set either, and adding them to AS006 would be inventing a fact. But
     leaving them out of "All ads" as well means the board reports the
     business earned less than it did, and disagrees with Results — which is
     the same money, counted on the same window, on the screen next door.

     The per-ad rows are untouched either way; it is the total that knows
     something the rows cannot. */
  /* LEADS NO AD ANSWERS FOR, ON THE ACCOUNT CARD.

     Results counts every lead in the window, including the ones that name
     no ad (direct traffic, a broken link). The overview counted only the
     leads it could join to an ad, so over the same seven days one screen
     said 434 and the other 433. They belong to no ad and no set, so only
     the account card takes them — the same rule as the untraced sales
     below. */
  if (scope.key === "account") {
    (agg?.unmatched || []).forEach((u) => {
      ["leads", "created", "failed", "paid", "converted", "revenue", "backend", "value"].forEach((k) => {
        totals[k] += u[k] || 0;
      });
    });
  }

  const strays = scope.key === "account" ? untraced : 0;
  /* Counted as sales; the payments feed carries no Paid amount, so they add
     ₹0 to the programme value rather than a list price. */
  if (strays) {
    // What the coaches typed as paid for these sales - not a flat list rate.
    totals.converted += strays;
    totals.backend += untracedValue;
    totals.value += untracedValue;
    totals.untraced = strays;
  }

  // The line every ad on this card is measured against. See the header.
  const peerRate = scope.compareTo === "account" ? rateOf(agg?.totals) : totals.leads ? totals.paid / totals.leads : 0;

  /* Both lists rank on the number printed beside them. Ordering best on
     payments taken while showing a rate is what made a card read 34, 27, 26,
     22, 21, 50, 25 — every row correct and the column apparently shuffled.
     Leads break the ties, so 20/62 sits above 1/3 at an equal rate. */
  /* The ads that took no lead in the window at all. Whether that is worth
     reporting is splitByLine's business; building them needs the register
     and the aggregate, which is why it happens here. */
  const silent = adsInScope(data, key)
    .filter((ad) => !agg?.byAd?.get(ad.id)?.leads)
    .map((ad) => {
      /* Without a silence index — buildCard called on its own — the window
         is all there is to go on, and an ad with no leads in it has been
         quiet at least that long. */
      const seen = silence ? silence(ad.id) : null;
      const quiet = silence ? (seen == null ? Infinity : seen) : days;
      const setLeads = agg?.byAdset?.get(ad.adsetId)?.leads || 0;
      return {
        ad,
        set: setNumber.get(ad.adsetId) || "",
        hot: 0,
        leads: 0,
        created: 0,
        failed: 0,
        paid: 0,
        converted: 0,
        revenue: 0,
        backend: 0,
        value: 0,
        rate: 0,
        standing: standingFor(ad),
        paidDays: 0,
        silent: true,
        quiet,
        /* Live, quiet, in a set that is delivering — all three, which is
           moves.js's test for "live but silent" rather than "too early".

           Dropping the status check filled the overview's ten rows with
           AD041 through AD055: ads switched off long ago that had never
           taken a lead, every one of them scored as the worst thing in the
           register. An ad nobody is running is not a problem to act on. */
        dead: ad.status === "Active" && quiet >= DEAD_DAYS && setLeads >= PEER_DELIVERING,
        /* What this ad alone cost in the window. null when spend is
           kept at ad-set level, in which case nothing below guesses. */
        spent: cost?.ads ? cost.ads.get(String(ad.number).toUpperCase()) || 0 : null,
        starved: false,
        inWinner: moved ? moved.winner(ad) : false,
        inGraveyard: moved ? moved.graveyard(ad) : false,
        inMoved: moved ? moved.any(ad) : false,
      };
    });

  /* Boards saved before the two toggles became one still carry winner and
     graveyard separately; either of them set means the same thing now. */
  const hideMoved = hide?.moved ?? !!(hide?.winner || hide?.graveyard);

  /* The ordering itself is splitByLine, which the strip along the top calls
     too — the two were deciding "poor" by four different rules and
     contradicting each other over the same window. See the note on it.

     Hiding what has already been moved happens after the ranking and before
     the cap, so the card shows the top N of what is LEFT to act on rather
     than the top N with gaps knocked out of it. */
  /* Spend is recorded per ad SET per day as well as per ad. Every scope on
     this board is a whole ad set or a group of them, so summing by set
     number is exact rather than apportioned. Computed here, before the
     ranking, because the ranking now needs to know what a lead costs. */
  const sets = new Set(ads.map((ad) => setNumber.get(ad.adsetId)).filter(Boolean));
  const spend = cost ? [...sets].reduce((n, num) => n + (cost.window.get(num) || 0), 0) : null;
  const spendBefore = cost ? [...sets].reduce((n, num) => n + (cost.before.get(num) || 0), 0) : null;

  /* One lead's worth of spend, on this card's own evidence. An ad that has
     not had that much has not been tested, and its zero says nothing — see
     SERVED_LEADS_WORTH. Without spend at ad level nothing is marked, and
     the lists behave exactly as they did before. */
  const leadWorth = spend != null && totals.leads ? (spend / totals.leads) * SERVED_LEADS_WORTH : null;
  if (leadWorth != null) {
    silent.forEach((e) => {
      e.starved = e.spent != null && e.spent < leadWorth;
    });
  }

  /* The window's own CPL, which is the line Top and Poor are drawn on — only
     when spend is known per ad, since a CPL per ad is what gets compared
     with it. See THE RANKING. */
  const accountCpl = cost?.ads?.size && spend && totals.paid ? spend / totals.paid : null;
  const ranked = splitByLine(entries, silent, peerRate, { top, accountCpl, minLeads: days === 1 ? 1 : TOP_MIN_LEADS });
  const unjudged = ranked.unjudged;

  const bestAll = ranked.best;
  const bestKept = bestAll.filter((e) => !(hideMoved && e.inMoved));
  const best = top ? bestKept.slice(0, top) : bestKept;

  /* Nothing at all when the card itself took nothing. On a dead window every
     ad in scope is silent, and a list saying so ten rows deep repeats what
     the 0 leads in the header already said. */
  const poorAll = totals.leads ? ranked.poor : [];
  const poorKept = poorAll.filter((e) => !(hideMoved && e.inMoved));
  const poor = top ? poorKept.slice(0, top) : poorKept;

  /* The same scope over the window before this one, so a card can say
     whether a figure is going up. Without it every number on the board is
     a standing total, and a standing total cannot be good or bad news. */
  const before = ads.reduce(
    (t, ad) => {
      const b = prevAgg?.byAd?.get(ad.id);
      if (!b) return t;
      return { leads: t.leads + b.leads, paid: t.paid + (b.paid || 0), value: t.value + (b.value || 0) };
    },
    { leads: 0, paid: 0, value: 0 }
  );
  const prev = prevAgg
    ? { ...before, rate: before.leads ? before.paid / before.leads : 0 }
    : null;

  /* Month to date, for the target. Calendar month, not the card's window —
     see targetState. */
  const month = monthAgg
    ? ads.reduce(
        (t, ad) => {
          const b = monthAgg.byAd.get(ad.id);
          if (!b) return t;
          return { leads: t.leads + b.leads, paid: t.paid + (b.paid || 0), value: t.value + (b.value || 0) };
        },
        { leads: 0, paid: 0, value: 0 }
      )
    : null;

  const adIds = new Set(ads.map((a) => a.id));
  /* today is threaded in rather than read again here. The window filter
     already used the caller's today; taking a second reading meant the bars
     could be a day out of step with the leads behind them — invisible in
     production and only caught because a test ran either side of midnight. */
  const series = rows ? dailySeries(rows, adIds, days, today) : [];

  /* TODAY'S LEADS, INCLUDING THE ONES NO AD ANSWERS FOR.

     The series counts only leads it can join to an ad in the card's scope,
     which is right for the bars — a bar is about ads. It is wrong for a
     daily target. On this account leads arrive with no utm_content at all
     (direct traffic, a broken link) and the join drops them: 43 leads came
     in today and the card said 30, because thirteen of them named no ad.

     Nobody sets a target of "24 leads that the register can attribute". The
     day is the day, so an account-wide card counts every lead in it, and a
     card scoped to one ad set counts that set's — where the join is the
     whole point and an unattributable lead genuinely belongs to no set. */
  const todayOf = (field) =>
    scope.key === "account"
      ? (rows || []).filter((r) => r.iso === today && !r.convOnly && (field === "leads" || r.paid)).length
      : series.length
        ? series[series.length - 1][field]
        : 0;
  const todayLeads = todayOf("leads");
  /* Payments today, for the target card, which counts paid from top to
     bottom. Same rule about the account scope: a payment from a lead no ad
     answers for is still a payment the business took. */
  const todayPaid = todayOf("paid");

  return {
    key, scope, days, top, entries, totals, peerRate, best, poor, series, prev, spend, spendBefore, month, todayLeads, todayPaid,
    // How many are dead in total, so a capped list can say what it is not showing.
    deadCount: ranked.deadCount,
    /* Never served rather than tried and failed — see SERVED_LEADS_WORTH. */
    starvedCount: ranked.starvedCount,
    starvedAds: ranked.starvedAds || [],
    // Took a lead in the window and has no score yet — listed nowhere, counted here.
    unjudged: unjudged.length,
    /* Ads that took a lead in the window and are no longer running. Counted
       rather than listed: they are in the totals, and they are not jobs. */
    offCount: ranked.offCount,
    /* Every ad the card covers, whether it took a lead or not — the
       denominator on each face. "Best 1" says nothing on its own; "1/6" says
       one of the six ads in this set is above the line. */
    adCount: ads.length,
    // What the toggles are hiding, so the card can say so rather than the
    // list just being shorter than it was a moment ago.
    hiddenBest: bestAll.length - bestKept.length,
    hiddenPoor: poorAll.length - poorKept.length,
    /* On each side in total, before the count cuts them.

       A card of 105 ads shows twenty. AD080 takes 23 of 84 — 27.38% against
       a line of 27.5%, so it misses best by a tenth of a point — and it is
       nowhere near the worst ten either, so it appeared on neither list and
       nothing said why. The extremes are what a card is for, but it has to
       admit that is what it is showing. */
    bestTotal: bestKept.length,
    poorTotal: poorKept.length,
    movedBest: bestAll.filter((e) => e.inMoved).length,
    movedPoor: poorAll.filter((e) => e.inMoved).length,
    /* Split by destination. One toggle is right — the question is whether an
       ad has been dealt with — but "5 hidden" does not say whether that was
       five promotions or five burials, and those are opposite news. */
    movedSplit: {
      best: {
        winner: bestAll.filter((e) => e.inWinner).length,
        graveyard: bestAll.filter((e) => e.inGraveyard && !e.inWinner).length,
      },
      poor: {
        winner: poorAll.filter((e) => e.inWinner).length,
        graveyard: poorAll.filter((e) => e.inGraveyard && !e.inWinner).length,
      },
    },
    hideMoved,
    rate: totals.leads ? totals.paid / totals.leads : null,
    // What Top and Poor were drawn on: "cpl" against accountCpl, or "rate" without spend per ad.
    rankedBy: ranked.by,
    accountCpl: ranked.accountCpl,
  };
}

/*
  The whole board. Windows are aggregated once each and shared, so adding a
  fourth card on a window already on screen costs nothing.
*/
export function buildBoard(rows, data, cards, today = todayIso(), spendRows = null, conversionRows = null) {
  const byWindow = new Map();
  const byNumber = new Map(data.ads.map((a) => [String(a.number).toUpperCase(), a.id]));
  const windowFor = (days) => {
    if (!byWindow.has(days)) {
      const { rows: kept } = filterByDate(rows || [], addDays(today, -(days - 1)), today);
      // The ad id per row, resolved once, so the per-day strip does not have
      // to re-join every row to the register for every card.
      const tagged = kept.map((r) => ({ iso: r.iso, paid: r.paid, adId: r.adNumber ? byNumber.get(r.adNumber) : null }));
      // The equal-length window immediately before this one, for change.
      const { rows: earlier } = filterByDate(rows || [], addDays(today, -(days * 2 - 1)), addDays(today, -days));
      /* Sales in this window that no ad can be credited for, because the
         phone that paid is in no lead. They belong to no ad and therefore to
         no ad set, so only the account card can carry them — see the totals
         below. */
      const stray = conversionRows
        ? aggregateConversions(filterConversionsByDate(conversionRows, addDays(today, -(days - 1)), today), rows || [])
        : null;
      const untraced = stray ? stray.unattributed : 0;
      const untracedValue = stray ? stray.list.reduce((n, c) => n + (c.paidAmount || 0), 0) : 0;
      byWindow.set(days, { agg: aggregate(kept, data), rows: tagged, prev: aggregate(earlier, data), untraced, untracedValue });
    }
    return byWindow.get(days);
  };
  /* Spend per ad set, for a window and for the window before it. Built per
     window length like the lead aggregates, and for the same reason: eight
     cards on three windows should cost three passes, not eight. */
  const costFor = (days) => {
    if (!spendRows) return null;
    const sum = (from, to) => {
      const m = new Map();
      spendRows.forEach((r) => {
        if (!r.adsetNumber || !r.iso || r.iso < from || r.iso > to) return;
        m.set(r.adsetNumber, (m.get(r.adsetNumber) || 0) + (Number(r.spend) || 0));
      });
      return m;
    };
    /* And the same per AD, which is what tells a bad ad from one that was
       never served. Only possible at all because the Meta sync writes spend
       at ad level; a hand-kept sheet stops at the ad set, and then this map
       is empty and nothing below claims to know. */
    const perAd = (from, to) => {
      const m = new Map();
      spendRows.forEach((r) => {
        if (!r.adNumber || !r.iso || r.iso < from || r.iso > to) return;
        const k = String(r.adNumber).toUpperCase();
        m.set(k, (m.get(k) || 0) + (Number(r.spend) || 0));
      });
      return m;
    };
    return {
      window: sum(addDays(today, -(days - 1)), today),
      before: sum(addDays(today, -(days * 2 - 1)), addDays(today, -days)),
      ads: perAd(addDays(today, -(days - 1)), today),
    };
  };
  const byCost = new Map();
  const costWindow = (days) => {
    if (!byCost.has(days)) byCost.set(days, costFor(days));
    return byCost.get(days);
  };

  // The calendar month so far, shared by every target card on the board.
  const { rows: monthRows } = filterByDate(rows || [], startOfMonth(today), today);
  const monthAgg = aggregate(monthRows, data);

  const moved = movedIndex(data);
  /* From the WHOLE history, once — every card shares it, and a per-window
     answer could never see a silence that began before the window did. */
  const silence = silenceIndex(rows, data, today);
  const streak = streakIndex(rows, data, today);

  /* Every ad's standing, once, from the whole history — every card shares
     it, so an ad reads the same on a 1-day card as on a 30-day one, and the
     same as on every other page. */
  const whole = wholeHistory(rows, spendRows, data, null);
  const standings = new Map();
  const standing = (ad) => {
    if (!standings.has(ad.id)) standings.set(ad.id, adStanding(ad, whole));
    return standings.get(ad.id);
  };

  /* The cross-set comparison, once per window rather than once per card —
     the same reason the lead aggregates and the cost maps are cached. */
  const bySets = new Map();
  const setsFor = (days) => {
    if (!bySets.has(days)) bySets.set(days, adsetRollup(rows, spendRows, data, { days, today }));
    return bySets.get(days);
  };

  /* Both of these read the RAW rows, not windowFor's. That projection keeps
     only { iso, paid, adId } — everything the per-day strip needs and nothing
     else — so a funnel built from it reports every programme sale as zero and
     every rupee of revenue as nothing. They do their own date filtering. */
  const byFunnel = new Map();
  const funnelFor = (days) => {
    if (!byFunnel.has(days)) byFunnel.set(days, funnelStages(rows, data, { days, today }));
    return byFunnel.get(days);
  };

  return cards.map((card) => {
    const w = windowFor(card.days);
    /* A board arranged before sizes existed has none recorded. Falling back
       to "s" for everything is correct but produces a uniform grid, which is
       the one thing a bento is not — so the overview keeps the big tile it
       would have been given, exactly as defaultCards does. */
    const size = SIZES.some((z) => z.key === card.size) ? card.size : scopeKeyOf(card.scope) === "account" ? "l" : "s";
    /* hide travels with the built card. buildCard consumes it to filter and
       returns a fresh object without it, so the toggle that set it had no way
       to know it was on — the list filtered and the button stayed grey. */
    return {
      ...buildCard(data, w.agg, card, w.rows, moved, today, silence, w.prev, costWindow(card.days), monthAgg, streak, w.untraced, standing, w.untracedValue),
      id: card.id,
      colour: colourOf(card.colour),
      kind: kindOf(card.kind),
      target: Number(card.target) > 0 ? Number(card.target) : TARGET_DEFAULT,
      size,
      /* Built only for the card that draws it. A funnel is scoped like every
         other card; the set comparison deliberately is not, because a card
         showing one ad set cannot compare it with the others. */
      ...(kindOf(card.kind) === "funnel" ? { funnel: funnelFor(card.days) } : {}),
      ...(kindOf(card.kind) === "sets" ? { sets: setsFor(card.days) } : {}),
      hide: { winner: false, graveyard: false, moved: false, ...(card.hide || {}) },
    };
  });
}

/* The board a register gets before anyone has arranged one: the overview,
   then whichever destinations exist, then the busiest test sets. Built from
   the data rather than hardcoded, so a register with no Winner set yet does
   not open on a card that can only be empty. */
export function defaultCards(data, leadAgg) {
  const size = (key) => adsInScope(data, key).reduce((n, a) => n + (leadAgg?.byAd?.get(a.id)?.leads || 0), 0);
  const scopes = cardScopes(data);
  const destinations = scopes.filter((s) => s.compareTo === "account");
  const sources = scopes
    .filter((s) => s.key !== "all" && s.compareTo === "scope")
    .sort((a, b) => size(b.key) - size(a.key))
    .slice(0, 3);

  // The overview earns the big tile; everything else starts small and is
  // resized by hand from there.
  return [{ key: "account" }, ...destinations, ...sources].map((s, i) => ({
    id: `card${i + 1}`,
    scope: s.key,
    days: 7,
    top: 5,
    size: i === 0 ? "l" : "s",
    colour: CARD_COLOURS[i % CARD_COLOURS.length],
  }));
}
