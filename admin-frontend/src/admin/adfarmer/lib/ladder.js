/* ==========================================================================
   THE LADDER — a creative gets more than one verdict

   Today an ad is judged once. It wins and goes to a Winner set, or it loses
   and goes to the Graveyard, and that is the end of the conversation. But a
   creative that failed in a test set has not necessarily failed: it may have
   been starved of budget, or shown against the wrong neighbours, or simply
   unlucky over a fortnight. The ones that failed for those reasons are the
   cheapest inventory there is — they are already made.

   THE WHOLE LADDER, LANE BY LANE

   Three verdicts — good, poor, no spend — asked of every ad, and the answer
   depends on which lane it is in and which rung it is on:

     LEVEL 1
       Testing     good → Winner L1     poor → Graveyard L1   none → Retest L1
       Winner      good → stays         poor → Graveyard L1   none → Retest L1
       Graveyard   good → Winner L2     poor → killed         none → Retest L1
       Retest      good → Winner L2     poor → Graveyard L2   none → killed

     LEVEL 2 — the end of the road, where nothing climbs any further
       Winner      good → stays         poor → Graveyard L2   none → Retest L2
       Graveyard   good → stays         poor → killed         none → Retest L2
       Retest      good → stays         poor → killed         none → killed

   Two things are worth saying out loud about that table. A creative is only
   ever promoted OUT of a Graveyard or a Retest set — that is what a rescue
   is, and it is the only move that climbs a rung. And an ad in a Retest set
   that still cannot spend is killed rather than moved: a set of its own with
   a budget of its own is the last thing the account can do for a creative
   that will not deliver, so there is nothing left to try.

   JUDGED ON THE SAME SCORE MOVES READS

   It was not, and the two screens disagreed in public. On the 30 days to 28
   September AD081 carried a green "Move to L1 winner" here — ₹591 a lead,
   under the ₹600 rule — while Moves filed it under "Doing their job", the
   score having it at 69: cheap leads, a 22% lead rate against the account's
   28%, a 14% sale rate against 15%. Same ad, same dates, opposite advice,
   each screen right by its own rule. Which is exactly what lib/lifetime.js
   was written to end.

   So a creative that has bought paid leads is judged the way it is judged
   everywhere else — best promotes, poor retires, the middle is left running
   — and the prices below now answer only the question they are actually
   about: FUNDING. An ad that has bought no paid lead at all has not been
   judged badly, it has been given ₹34 of a set that spent two lakh, and no
   score should be asked to have an opinion about that.

   The two already agreed at the kill end: poorCpl is ₹1,700 because that is
   the score's kill line. Only the top of the ladder was ever out of step.

   PRICES, NOT DAYS

   The only numbers the account sets are prices. How long an ad has been
   running is not one of them: the window at the top of the screen already
   says which days are being read, and a second rule about days would quietly
   overrule it — an ad would be judged over a fortnight but excused because
   it had not run for eight of them. So the verdict is the same arithmetic
   whatever the window: what a paid lead cost in it, and for an ad that has
   not bought one, how much it managed to spend trying.

   With one exception, which is about the ad and not the window: an ad made
   less than a week ago is not judged at all. A creative posted this morning
   has had no time to be good or poor, and moving it to a Winner, a Graveyard
   or a Retest set on its first day's numbers throws the experiment away. It
   waits until it is seven days old — see NEW_AD_DAYS in moves.js, which
   Moves uses too, so the two screens let a new ad settle for the same week.

   NOTHING HERE TOUCHES META

   Every step is a suggestion. The copy into the next set is made in the
   Builder, by hand, as it always was.
   ========================================================================== */

import { todayIso } from "./daterange.js";
import { parseDupChain } from "./model.js";
import { NEW_AD_DAYS, createdOf, daysRunning, newAd } from "./moves.js";
import {
  KILL,
  KINDS,
  OUT,
  STAY,
  WAIT,
  KIND_KEYS,
  kindOf,
  landingFor,
  overflowRungs,
  normalizeLadder,
  nthOfKind,
  ofKind,
  routeOf,
  rungAt,
  rungsOf,
  rungsWithOut,
} from "./ladderconfig.js";
import { LEADS_FOR_BEST } from "./diagnose.js";
import { BEST_FROM, POOR_UNDER } from "./lifetime.js";

/* The account's prices, in rupees. Whole numbers a person can argue with,
   and the only thing to change when the economics change. */
export const LADDER_RULES = {
  // A paid lead at or under this is worth more budget.
  winCpl: 600,
  // A paid lead over this is not worth running.
  // The same ₹1,700 as the score's kill line (KILL_CPL in diagnose.js), so the two never disagree about poor.
  poorCpl: 1700,
  /* "No spend" on the chart: it bought no paid lead and never got far enough
     into a budget to have had the chance, so nothing it did says anything
     about the creative. */
  noSpendUpTo: 500,
  /* AND THE SAME QUESTION ASKED OF TIME — see A TOTAL WITH NO DAYS IN IT.

     An ad that has spent on this many days and still bought nothing has
     had its chance to be funded and was not. Whatever it is doing, it is
     not on its way to either price. */
  noLeadDays: 14,
  /* How many LIVE ads L1 Retest holds before a retest goes to L2 instead.
     Not a price but a capacity: a retest set is a budget being split, and
     split thirty ways it is not a retest, it is a queue.

     Live, because a switched-off ad takes none of that budget. Counting
     every ad ever put in the set had AS012 "full" at eighteen while ten were
     running. */
  retestFullAt: 12,
  /* THE PROVEN SELLER. Three figures, all read off the score rather than
     counted again here — see provenSeller. */
  winScore: 70,
  winLeads7: 10,
  winSales14: 10,
  /* THE SCORE LINES, AS THE LADDER READS THEM. They start at the app's own
     (BEST_FROM / POOR_UNDER in lib/lifetime.js), but each funnel on the
     Playbook may set its own — an image may earn the Winner set at a lower
     score than a video. Only the ladder reads these; every other screen keeps
     the app's lines, and the ad's score itself is never changed, only where
     this screen draws the line on it. See ladderTier. */
  bestFrom: BEST_FROM,
  poorUnder: POOR_UNDER,
};

/* WHERE THE LADDER PUTS AN AD'S SCORE: best, poor, ordinary — read off the
   same score every screen shows, against this funnel's own lines rather than
   the app's. Not scored yet stays not scored. */
export function ladderTier(stood, rules = LADDER_RULES) {
  if (!stood) return null;
  if (!Number.isFinite(stood.score)) return stood.tier || null;
  const best = Number.isFinite(rules?.bestFrom) ? rules.bestFrom : BEST_FROM;
  const poor = Number.isFinite(rules?.poorUnder) ? rules.poorUnder : POOR_UNDER;
  if (stood.score >= best && !stood.early) return "best";
  return stood.score < poor ? "poor" : "ordinary";
}
const bestLine = (rules) => (Number.isFinite(rules?.bestFrom) ? rules.bestFrom : BEST_FROM);
const poorLine = (rules) => (Number.isFinite(rules?.poorUnder) ? rules.poorUnder : POOR_UNDER);

/* THE LADDER HAS ONE SET OF RUNGS, AND ONE OVERFLOW.

   Testing, Winner, Graveyard and Retest, and that is the ladder. There is no
   second Winner and no second Graveyard: an ad rescued out of the Graveyard
   that starts paying is a winner, and it belongs with the winners rather
   than in a copy of the room kept for ads that arrived by a different door.
   Two of each was bookkeeping about where an ad had BEEN, on a screen whose
   question is what to do with it now.

   L2 Retest is the exception, and it is not a rung up. It is where a retest
   goes when L1 Retest is FULL -- an overflow, entered directly. Nothing is
   promoted into it and nothing climbs out of it into a second winner.

   Killed is not an ad set. It is the way out, and an ad standing there is
   standing there instead of on the lane it was killed from, not as well. */
/* TOP_LEVEL was 2, because Retest had two rungs and nothing else had more
   than one. There is no top now: a kind has as many rungs as the reader
   gave it, and `nthOfKind` caps at that. Kept only as the fallback a
   caller gets when it asks about a ladder that is not there. */
export const TOP_LEVEL = 2;

/* Which lane an ad is in, from the set it runs in. Everything that is not a
   Winner, a Graveyard or a Retest set is somewhere an ad is being tested —
   Prospect, Retarget, Testimonial, Mixed — and the ladder treats them alike. */
export function laneOf(adset) {
  if (adset?.type === "Winner") return "winner";
  if (adset?.type === "Graveyard") return "graveyard";
  if (adset?.type === "Retest") return "retest";
  return "test";
}

/* WHICH SET IS WHAT, SAID OUT LOUD.

   The lane can be read off the set type and the rung off what an ad was
   copied out of, and for an account built entirely through the Builder both
   are right. Neither survives contact with a real account: sets made in Ads
   Manager carry whatever type somebody picked, and a second Winner set for
   rescued creatives is a Winner set like any other — nothing in the register
   says it is the SECOND one.

   So the account can say. Each ad set may be given a role and a rung, kept
   in the register beside the ads themselves, and what is said always beats
   what is guessed. Say nothing and the guess stands, which is why this
   arrived without anybody having to fill a form in first. */
export const ROLES = ["test", "winner", "graveyard", "retest"];

/* A SET THAT IS NOT ON THIS FUNNEL AT ALL.

   Saying nothing about a set does not take it off the ladder — it hands
   the question to the set's own type, and a type the funnel has no word
   for reads as Testing. So AS009, a Reels set typed Other, went on
   showing on L1 · Testing after it had been cleared, which looks for all
   the world like the setting not working.

   It was working. There was simply nothing to say "this set is not part
   of this" with, and some sets are not: an old retargeting set, a second
   campaign's premium set, anything running to its own plan. This is that
   thing. A set put off the ladder takes its ads off every rung, every
   count and every list on the screen, and Clear brings it back. */
export const OFF_LADDER = "off";

/* WHERE AN AD SET SITS ON THE LADDER.

   An assignment used to be a role and a level, which only made sense
   while every kind had one rung and Retest had two. It is a rung KEY now
   — the one thing that stays true however the ladder is reshaped.

   A register saved before the funnel was configurable carries the old
   shape, so it is read as well: role plus level becomes the nth rung of
   that kind. Nothing has to be migrated in place, and a register written
   by this build and opened by the last one still has its role and level
   to fall back on. */
export function assignmentOf(adset, assign = {}, ladder = null) {
  const saved = adset ? assign[adset.id] : null;
  const config = normalizeLadder(ladder);
  // Said, and said deliberately: see A SET THAT IS NOT ON THIS FUNNEL AT ALL.
  if (saved?.rung === OFF_LADDER) return { rung: null, role: null, level: null, byHand: true, off: true };
  const byKey = saved?.rung && rungAt(config, saved.rung);
  if (byKey) return { rung: byKey.key, role: byKey.kind, level: levelOfRung(config, byKey.key), byHand: true };

  const level = Number(saved?.level);
  const hasLevel = Number.isFinite(level) && level > 0;
  const role = ROLES.includes(saved?.role) ? saved.role : laneOf(adset);
  const byHand = !!(ROLES.includes(saved?.role) || hasLevel);
  const rung = hasLevel ? nthOfKind(config, role, level) : null;
  return {
    rung: rung?.key || null,
    role,
    // null means "work it out from what this ad was copied out of".
    level: hasLevel ? level : null,
    byHand,
  };
}

/* What the screen offers before anybody has assigned anything: the type each
   set already carries, all of it on the first rung. */
export function defaultAssignments(data) {
  const out = {};
  (data.adsets || []).forEach((s) => {
    const kind = laneOf(s);
    const rung = nthOfKind(normalizeLadder(data.ladder), kind, 1);
    // Role and level go with it, so a register written here still reads on
    // a build that has never heard of a rung key.
    out[s.id] = { rung: rung?.key || null, role: kind, level: 1 };
  });
  return out;
}

/* The four kinds, under the name the screens have always used for them.
   They live in lib/ladderconfig.js now, beside what a kind MEANS. */
export const LANES = KINDS;

/* THE MOVES THAT LEAVE THE ORIGINAL SPENDING

   A move on this ladder is not a transfer. It is a COPY put into another
   set, and the ad it was copied from is still switched on, still drawing
   budget, still being judged on figures it is now only half earning.
   For three of these moves that is the whole problem:

     graveyard -> retest    The retest exists to ask whether the creative
                            pays when it is funded properly, and it cannot
                            answer while the buried original spends beside
                            it.

     winner -> graveyard    The ad is being buried because it has gone
                            poor, and until it comes off it is a poor ad
                            drawing a WINNER set's budget — the dearest
                            money on the ladder.

     testing -> graveyard   The same argument one rung down, and the move
                            this ladder makes most often.

   So the move is not finished when the copy is made: the one it was
   copied from has to come off, and the ladder says so instead of
   reporting the copy and stopping there.

   TESTING -> GRAVEYARD WAS DELIBERATELY NOT HERE, AND THE ACCOUNT ASKED
   FOR IT. The argument for leaving it was that a testing ad is still a
   test, still gathering the evidence that sent its copy wherever it went.
   The argument against is shorter and the account made it: the evidence
   is in. Burying a creative IS the verdict, and an ad left running in the
   testing set afterwards is paying to reach a conclusion already reached.
   "because it moved to graveyard it is poor ad".

   A rescue UP the ladder is still left alone: out of the graveyard into a
   Winner set, nothing is wrong with the original, and whether a rescued
   creative should keep running in two places is a question about budget,
   not about a bad ad. So is a promotion — a Testing ad with a Winner copy
   goes on testing, which is why this is a list of moves and not a rule
   about copies. */
/* ONE RULE, NOT A LIST OF CASES: EVERY MOVE BUT A PROMOTION.

   This was four hand-written pairs, added one at a time as each was
   noticed, and the account said the thing they were all circling: only a
   move into a WINNER set leaves the ad it was copied from running.

   That is the one move made because the creative is doing well. Everything
   else on this ladder is a move made because a verdict has been reached —
   buried, or sent off for a budget of its own — and the ad left behind is
   spending on a question already answered.

   TWO THINGS ARE STILL LEFT ALONE. A move into a Winner set, which is the
   rule. And a move to another rung of the SAME kind, which is not a verdict
   about the creative at all: a second testing set, or a second retest
   budget, is a question about where the money goes, and an account can have
   a set the funnel reads as testing for reasons of its own — AS011 here,
   which is a different campaign's premium set. */
const RETIRED_FOR = {
  graveyard: "the graveyard copy carries it now, and this one is still spending on a verdict already reached",
  retest: "the retest carries it now, and it cannot answer what it was made to answer while this one spends beside it",
  test: "the copy in the testing set carries it now",
};

/* One move says more than its destination does: a poor ad left in a Winner
   set is not just a duplicate, it is a duplicate on the dearest money on
   the ladder, and that is worth saying where it is true. */
const RETIRED_FOR_PAIR = {
  "winner>graveyard": "it is poor, and this one is still on a winner's budget",
};

export const MOVES_THAT_RETIRE_THE_SOURCE = KIND_KEYS.flatMap((from) =>
  KIND_KEYS.filter((to) => to !== from && to !== "winner").map((to) => ({
    from,
    to,
    why: RETIRED_FOR_PAIR[`${from}>${to}`] || RETIRED_FOR[to],
  }))
);

/* THE MOVE ALREADY MADE THAT FINISHES THIS AD, if one has been.

   Null for an ad nobody has copied anywhere, for a copy on a lane that
   does not retire its source, and for an ad already switched off, which
   has nothing left to be asked of it. */
export function retiredBy(ad, lane, copies = []) {
  if (ad?.status !== "Active") return null;
  for (const move of MOVES_THAT_RETIRE_THE_SOURCE) {
    if (move.from !== lane) continue;
    /* AND IT HAS TO BE RUNNING.

       The reason given is that the copy carries the creative now. A copy
       switched off carries nothing, and switching the original off on its
       account stops the creative everywhere — which is never what the move
       meant. AD056's graveyard copy AD008 has been off for weeks. */
    const copy = copies.find((c) => laneOf(c.adset) === move.to && c.ad.status === "Active");
    if (copy) return { move, copy };
  }
  return null;
}

export const STEPS = {
  promote: { key: "promote", tone: "good", label: "Move to Winner", verb: "Winner" },
  retire: { key: "retire", tone: "bad", label: "Move to Graveyard", verb: "Graveyard" },
  retest: { key: "retest", tone: "idle", label: "Give it its own budget", verb: "Retest" },
  kill: { key: "kill", tone: "bad", label: "Kill it", verb: "Kill" },
  hold: { key: "hold", tone: "good", label: "Leave it where it is", verb: null },
  wait: { key: "wait", tone: "idle", label: "Too early to say", verb: null },
  /* A move onto a Testing rung. There was no such step while Testing was
     where everything started and nothing came back to; a ladder somebody
     shapes themselves can send an ad there, and a step with no name would
     be a card with no button. */
  shift: { key: "shift", tone: "idle", label: "Move it", verb: "Move" },
  moved: { key: "moved", tone: "idle", label: "Already moved", verb: null },
  killed: { key: "killed", tone: "idle", label: "Killed", verb: null },
};

/* THE AD THIS ONE WAS COPIED FROM — and nothing further back.

   The Builder records it by id. A copy read back from Meta records it by
   number instead — in duplicateOf, or only as the D-marker in its own name —
   and that record is a CHAIN, oldest first: a copy of AD085 that was itself
   a copy of AD045 carries D45|85, so the ad it was actually copied from is
   the LAST number, not the first. Reading the first skipped every hop in
   between, and with it any Graveyard or Retest set the creative passed
   through on the way — which is exactly what the rung is counted from. */
export function sourceOf(ad, byId, byNumber) {
  if (ad.sourceAdId && ad.sourceAdId !== ad.id && byId.has(ad.sourceAdId)) return byId.get(ad.sourceAdId);
  const chain = ad.duplicateOf?.length ? ad.duplicateOf : parseDupChain(ad.adName);
  const number = chain[chain.length - 1];
  const found = number ? byNumber.get(String(number).toUpperCase()) : null;
  return found && found.id !== ad.id ? found : null;
}

/* WHERE A RETEST CAME FROM, WHICH DECIDES WHERE IT MAY GO.

   A Retest set is not a rung, it is a second look — and what a second look
   is allowed to conclude depends on what it is a second look AT. A creative
   sent to Retest from Testing has never been judged, so a good week earns it
   a Winner set. One sent there from a Winner or a Graveyard has already had
   that argument: it may prove itself worth keeping, and it may not climb
   back up the ladder it came down. Without this the routing was circular —
   an ad could go Winner, Retest, Winner, Retest for ever on alternating
   weeks and the screen would call each hop progress.

   Read from the register's own record of what was copied from what, the
   same chain levelOf walks, so nothing new has to be stored and nothing can
   fall out of step with it. Retest ancestors are stepped over: an ad that
   overflowed from L1 into L2 came from wherever its L1 copy came from.

   NO PARENT AT ALL IS TREATED AS TESTING. An ad made straight inside a
   Retest set has never been judged either, which is what Testing means
   here; and of the two ways to be wrong, stranding a good creative that
   could have been promoted is worse than offering a promotion somebody can
   decline. */
export function originOf(ad, data, assign = {}) {
  const byId = new Map((data?.ads || []).map((a) => [a.id, a]));
  const byNumber = new Map((data?.ads || []).map((a) => [String(a.number).toUpperCase(), a]));
  const bySet = new Map((data?.adsets || []).map((s) => [s.id, s]));
  const seen = new Set([ad.id]);
  let at = sourceOf(ad, byId, byNumber);
  while (at && !seen.has(at.id) && seen.size < 12) {
    seen.add(at.id);
    const lane = assignmentOf(bySet.get(at.adsetId), assign).role;
    if (lane !== "retest") return lane;
    at = sourceOf(at, byId, byNumber);
  }
  return null;
}

/* HAS THIS CREATIVE EVER BEEN CROWNED — the other half of the retest
   promotion rule, and the half that tells a rescue apart from a relegation.

   Testing, Graveyard, Retest and Testing, Winner, Graveyard, Retest arrive at
   the same rung by the same door, and originOf answers "graveyard" for both
   because it stops at the first ancestor that is not a retest. The two are
   not the same creative at all: the first has never been crowned and the
   second is asking for the lane it already lost.

   Walked up the lineage — the chain of copies this ad was made through —
   and NOT across the family. A Winner copy taken off this ad's parent is a
   sibling, a different branch somebody else promoted, not a step this ad
   took: AD131, AD116 and AD149 each have one, each came to Retest straight
   out of Testing, and each is promotable today. Counting siblings would have
   stopped three ads that nothing was wrong with.

   The hop count is capped the same way originOf's is, so a register that
   somehow points at itself stops rather than hanging. */
export function wonBefore(ad, data, assign = {}, ladder = null) {
  if (!ad || !data) return false;
  const byId = new Map((data.ads || []).map((a) => [a.id, a]));
  const byNumber = new Map((data.ads || []).map((a) => [String(a.number).toUpperCase(), a]));
  const bySet = new Map((data.adsets || []).map((s) => [s.id, s]));
  const seen = new Set([ad.id]);
  let at = sourceOf(ad, byId, byNumber);
  while (at && !seen.has(at.id) && seen.size < 12) {
    seen.add(at.id);
    if (assignmentOf(bySet.get(at.adsetId), assign, ladder).role === "winner") return true;
    at = sourceOf(at, byId, byNumber);
  }
  return false;
}

/* WHICH RUNG, when nobody has said.

   Level one is a creative on its first run, and the first move made with it.
   A copy taken OUT of a Graveyard or a Retest set is a rescue, and a rescue
   is what raises the level — so a Winner copy of a buried ad is level two,
   and that ad's own Graveyard copy stays level two. Walked backwards through
   the register's record of what was copied from what; the hop count is
   capped, so a register that somehow points at itself stops rather than
   hanging, and the rung itself stops at the top of the ladder. */
export function levelOf(ad, data) {
  const byId = new Map(data.ads.map((a) => [a.id, a]));
  const byNumber = new Map(data.ads.map((a) => [String(a.number).toUpperCase(), a]));
  const bySet = new Map(data.adsets.map((s) => [s.id, s]));
  const parentOf = (a) => sourceOf(a, byId, byNumber);

  let level = 1;
  const seen = new Set([ad.id]);
  let at = parentOf(ad);
  while (at && !seen.has(at.id) && seen.size < 12) {
    seen.add(at.id);
    const lane = laneOf(bySet.get(at.adsetId));
    if (lane === "graveyard" || lane === "retest") level += 1;
    at = parentOf(at);
  }
  /* Capped at the rungs that exist of whichever kind this ad is on, not
     at two. Three Retest rungs and a creative rescued three times stands
     on the third; one rung, and every rescue lands on it. */
  return level;
}

/* What one paid lead cost over the window, and which of the chart's three
   answers that is.

   An ad with spend and no paid lead has no CPL to divide, but it is not
   therefore unjudged: once it has spent more than a paid lead is allowed to
   cost, the absence IS the verdict.

   "No spend" is the chart's word for an ad nobody funded — it never got far
   enough into a budget for its silence to mean anything. That is a price
   too, not a number of days: up to the no-spend ceiling with nothing paid,
   over whatever window is on screen. Between that ceiling and the poor price
   it has spent real money and bought nothing yet, which is an open question
   rather than a verdict.

   Only an ad that is switched ON can be starved. One that is switched off
   has not been denied a budget, it has been stopped — and without that line
   every dormant ad in the register would queue up asking for a Retest set,
   which is how a screen full of suggestions becomes a screen nobody reads. */
/* ==========================================================================
   THE SAME VERDICT MOVES REACHES, SO THE TWO SCREENS CANNOT DISAGREE

   They did. On the 30 days to 28 September, AD081 carried a green "Move to
   L1 winner" here — ₹591 a lead, at or under the ₹600 rule — and sat in
   "Doing their job" on Moves, which scores it 69: cheap leads, a 22% lead
   rate against the account's 28%, and a 14% sale rate against 15%. Same ad,
   same dates, opposite advice, and each screen right by its own rule.

   Which is the one thing lib/lifetime.js was written to end: "the same ad
   was Best on one page and Poor on the next, and both were right by their
   own rule". Every page reads adVerdict; this one never did.

   Telling too is that the two ALREADY agreed at the kill end — poorCpl is
   ₹1,700 precisely because it is the score's kill line. Somebody aligned the
   bottom of the ladder and left the top.

   So promotion now asks the score, exactly as Moves does. What is NOT asked
   of the score is money: an ad nobody funded is a budget question, not a
   verdict on a creative, and that path is untouched below. An ad with leads
   but no score yet is held rather than judged — the same "too early" Moves
   gives it — rather than falling back to a price and reopening the gap. */
/* AN AD THAT IS DEMONSTRABLY SELLING, WHATEVER IT RANKS.

   Eighty is a RANK: thirty per cent better than the rest of the account,
   which most ads cannot be however well they do — one ad in a hundred and
   forty-five has ever reached it here. Everything between forty and eighty
   gets the same shrug, so a creative returning seventeen times its spend
   and one returning twice sit in the same band and neither moves.

   This route asks three questions instead, and all three must answer yes:

     a score of 70 or more   — it is not merely busy, it is ahead
     10 paid leads in 7 days — it is still buying leads NOW
     10 sales in 14 days     — and they are turning into the programme

   Every figure comes from the score's own windows: the week's paid leads
   are what it already calls its evidence, and the fortnight's sales are the
   numerator of Sales per lead, counted by the day the money landed. Nothing
   is recounted here, so the ladder and the score cannot disagree.

   It is asked AFTER the kill tier, so nothing poor is promoted by it, and
   it never demotes: it can only turn a shrug into a move. */
export function provenSeller({ score = null, leads7 = 0, sales14 = 0 } = {}, rules = LADDER_RULES) {
  if (!Number.isFinite(score)) return false;
  return score >= rules.winScore && leads7 >= rules.winLeads7 && sales14 >= rules.winSales14;
}

export function scoredVerdict({ spent = 0, paid = 0, sold = 0, score = null, leads7 = 0, sales14 = 0, live = true, days = 0 }, tier, rules = LADDER_RULES) {
  // No paid lead: this is about funding, and the prices still answer it.
  if (!paid) return costVerdict({ spent, paid, sold, live, days }, rules);
  const cpl = spent / paid;
  if (tier === "best") return { cpl, verdict: "good" };
  /* A SALE OUTRANKS A POOR SCORE, the same way it outranks a poor price.

     The guard went into costVerdict, which only ever sees an ad with NO
     paid lead — so an ad that had bought leads was still judged on its rank
     alone and the money it had just brought in was not consulted. Eight ads
     on the thirty days to 6 October were being offered for the graveyard or
     the kill with sales inside those same dates: AD117 at 24.65x over its
     life, AD048 at 13.81x, AD120 at 11.62x, AD144 at 10.74x.

     Spared, never promoted — promotion asks for a return over a life, not
     for one sale. This says only that an ad which has just been paid is not
     an ad to stop today. */
  if (tier === "poor") return sold > 0 ? { cpl, verdict: "middle", sold } : { cpl, verdict: "poor" };
  // The second way in — see AN AD THAT IS DEMONSTRABLY SELLING.
  if (provenSeller({ score, leads7, sales14 }, rules)) return { cpl, verdict: "good", proven: true };
  if (tier === "ordinary") return { cpl, verdict: "middle" };
  /* NOT SCORED YET, AND THE PRICES STILL HAVE SOMETHING TO SAY.

     Mapping this to "middle" too was the obvious move and it was wrong: it
     took AD091, which had bought leads at ₹3,877 each, and called it
     ordinary, because the score declines to judge an ad under twelve opt-ins
     and the ladder then had nothing left to think with. Moves files such an
     ad as "too early" rather than as anything to do, so the price answering
     here contradicts nothing on the other screen — and a lead costing six
     times the account's is worth saying out loud whoever is asked. */
  return costVerdict({ spent, paid, live, days }, rules);
}

/* A TOTAL WITH NO DAYS IN IT LETS AN AD DRIBBLE OUT OF REACH.

   Both prices are totals. An ad under 500 rupees was never funded enough
   to judge and goes for a budget of its own; one over 1,700 with nothing
   to show is poor. Between them the ladder waits — and an ad that spends
   slowly enough waits for ever. AD112 spent 652 rupees across twenty-six
   days for one opt-in and no lead: at 25 rupees a day it needed another
   forty-three to reach the line that would have decided it, and in the
   meantime no screen asked anything of anybody about it.

   So the same question is asked of time. An ad that has SPENT ON this
   many days and still bought no lead has had its chance to be funded and
   was not — which is what the no-spend verdict means, arrived at by the
   calendar rather than by the total.

   It can only ever reach STARVED, never poor. A creative nobody funded
   has not failed, and the gentlest thing the ladder can say about it is
   the only honest one: give it a budget of its own and look again. The
   two prices still decide everything they decided before.

   Counted on the days inside the window being read, like every other
   figure on the screen — so a fortnight's rule cannot be evidenced on a
   week's view, and does not pretend to be. */
/* MONEY THAT ARRIVED IN THE WINDOW, WHENEVER THE LEAD DID.

   Every lead figure on this screen is bucketed by the day the LEAD came
   in, so a sale paid today against a lead from three weeks ago is counted
   three weeks ago. The spend is dated the day it was spent. A fortnight
   therefore shows an ad's cost in full and its revenue late, and the
   shorter the window the worse it reads — the account itself comes out at
   3.49x on a week against 5.48x over everything.

   AD081 is what that does. In the fortnight it spent ₹2,241 and bought no
   paid lead, so the price rule called it poor and offered the graveyard —
   while a ₹29,000 sale of its own landed on 26 September, inside those
   same dates, from a lead that arrived on the 16th.

   An ad that brought money in is not an ad that produced nothing, so it is
   not retired on a price. It is not promoted either: this says only that
   the cost rule has nothing useful to say about an ad that is selling. */
export function costVerdict({ spent = 0, paid = 0, sold = 0, live = true, days = 0 }, rules = LADDER_RULES) {
  /* A LEAD THAT COST NOTHING IS NOT A CHEAP LEAD.

     Nobody on Meta is given a lead for nothing, so a paid lead with no
     spend behind it is not a price — it is a spend row that has not
     arrived. Divided out it came to ₹0 a lead, which is comfortably under
     the ₹600 that promotes, and AD175 was offered a place in the winner
     set on the strength of it: one lead, no sale, and a score of 39 that
     the same screen was calling a kill.

     It happens whenever the spend document is slow, missing or sourced
     from a sheet that carries no rows for the ad — and it happened to
     every ad on the page at once, which is the only reason it was caught.
     The quiet version is one ad on one day.

     So there is no price to read, and nothing is claimed about the ad. */
  if (paid && !(spent > 0)) return { cpl: null, verdict: "none", unread: true };
  const cpl = paid ? spent / paid : null;
  if (cpl != null) {
    if (cpl <= rules.winCpl) return { cpl, verdict: "good" };
    // Dear leads, and money came back anyway — see MONEY THAT ARRIVED.
    if (cpl > rules.poorCpl) return sold > 0 ? { cpl, verdict: "middle", sold } : { cpl, verdict: "poor" };
    return { cpl, verdict: "middle" };
  }
  if (spent > rules.poorCpl) return sold > 0 ? { cpl, verdict: "middle", sold } : { cpl, verdict: "poor" };
  const longEnough = rules.noLeadDays > 0 && days >= rules.noLeadDays;
  if (spent > rules.noSpendUpTo && !(live && longEnough)) return { cpl, verdict: "none" };
  return { cpl, verdict: live ? "starved" : "none" };
}

/* THE STEP THIS AD HAS EARNED, AND WHICH RUNG IT LANDS ON.

   Read out of the configuration rather than decided here — see
   lib/ladderconfig.js. This function knows what a verdict is called and what
   a step is called, and nothing whatever about how many rungs there are,
   what they are named, or which of them a Testing set sends a good ad to.

   WHAT IT STILL DECIDES, because none of it is a route:

     The promotion rule on a Retest. A budget of its own is the last thing
     the account can do for a creative, and one that has already been crowned
     and come back down has had its argument — it can earn its keep on the
     retest budget without climbing back up the ladder it came down. It is a
     setting on the rung, `promoteOnlyFromTesting`, so the reader can see it
     and switch it off; this is the only place it is applied.

     THE KEY IS NAMED AFTER THE RULE IT USED TO BE. It asked whether the ad
     came from a Testing set; it now asks whether the creative has ever been
     in a Winner set, which is a different and better question — see the note
     on nextStep. The stored key keeps its old spelling because registers
     have it written in them and a rename is a migration for no gain. The
     label on the Rungs panel says what it actually does.

     Read off the creative's own lineage — the chain of copies it was made
     through, the same trail levelOf and originOf walk — and not off its
     whole family. A Winner copy taken off this ad's PARENT is a sibling,
     not a step this ad took: AD131, AD116 and AD149 all have one, all came
     to Retest straight from Testing, and all three are promotable today.
     Counting a sibling would have quietly stopped three ads that nothing
     was wrong with.

     Which rung a move actually LANDS on when the one it names is full. That
     is a fact about the board rather than about the ad — see landingFor.

   The step is named after the kind of rung the ad is being sent TO, so the
   card beside it still reads "Move to L1 Winner" with a trophy on it. */
export function nextStep(
  rungKey,
  verdict,
  {
    ladder = null,
    counts = {},
    origin = null,
    proven = false,
    /* Whether this creative has ever stood in a Winner set — see the note
       above. Default false, so a caller that knows nothing about the ad's
       history gets the permissive answer: of the two ways to be wrong,
       stranding a good creative is worse than offering a promotion somebody
       can decline, which is the same choice originOf makes. */
    wonBefore = false,
  } = {}
) {
  const config = normalizeLadder(ladder);
  const here = rungAt(config, rungKey);
  const stay = (step) => ({ step, to: rungKey, toLevel: levelOfRung(config, rungKey) });
  if (!here) return stay(STEPS.wait);

  let dest = routeOf(config, rungKey, verdict);

  /* THE RETEST PROMOTION RULE, applied where it can be seen and nowhere
     else. A retest that may not promote keeps its place instead — it has not
     failed, it simply has nothing left to be promoted on.

     ONE QUESTION: HAS THIS CREATIVE EVER BEEN CROWNED.

     A creative tested, buried and given a budget of its own has not had its
     argument. It has had one bad fortnight and a rescue, and nothing in its
     history has ever been in a Winner set. Testing, Graveyard, Retest,
     Winner is a road, and for a creative like AD184 it is the only one.

     What the rule is for is the ad that HAS been crowned and come back down.
     Testing, Winner, Graveyard, Retest is a creative asking for the lane it
     already lost, and letting it back is the circle the funnel cannot have:
     Winner, Graveyard, Retest, Winner, round and round, with the screen
     calling each hop progress. AD026, AD028 and AD029 are all standing on
     that shape today.

     WHERE IT ARRIVED FROM USED TO BE THE QUESTION AND IS NOT ANY MORE. The
     rule asked whether the ad came from a Testing set, which made the
     Graveyard and a Winner the same answer. They are not remotely the same:
     one is a creative nobody has crowned and the other is a creative the
     account has already tried. On every shape the register actually holds
     the two readings agree — a retest that came from Testing has never been
     crowned — so nothing that could be promoted yesterday is refused today;
     they part only on a creative put BACK into testing after winning, and
     there the honest answer is the one the reader gave: it has been in a
     Winner set, so it is not fresh.

     `origin` is still carried and still printed on the card, because "came
     from the Graveyard" is worth knowing about an ad. It just no longer
     decides this.

     A PROVEN SELLER IS THE EXCEPTION. The rule is an argument about an ad
     with nothing to show. One holding ten sales in a fortnight has something
     to show, and what it did months ago is not a reason to leave it on a
     retest budget. */
  if (
    dest !== STAY &&
    dest !== WAIT &&
    dest !== KILL &&
    !proven &&
    here.kind === "retest" &&
    here.promoteOnlyFromTesting &&
    verdict === "good" &&
    kindOf(config, dest) === "winner" &&
    wonBefore
  ) {
    dest = STAY;
  }

  if (dest === KILL) return stay(STEPS.kill);
  if (dest === WAIT) return stay(STEPS.wait);
  if (dest === STAY) return stay(STEPS.hold);

  // A full rung sends the ad on to whatever it overflows into.
  const landed = landingFor(config, dest, { counts });
  const kind = kindOf(config, landed);
  const step = kind === "winner" ? STEPS.promote : kind === "graveyard" ? STEPS.retire : kind === "retest" ? STEPS.retest : STEPS.shift;
  return { step, to: landed, toLevel: levelOfRung(config, landed) };
}

/* WHICH OF ITS KIND A RUNG IS — the 2 in "L2 Retest", worked out from the
   order the rungs are in rather than written on them. Carried on the row
   because the screen and the register have both said "level" since before
   there was a configuration, and because an ad's own history is counted in
   rescues, which is the same number. */
export function levelOfRung(ladder, key) {
  const list = ofKind(normalizeLadder(ladder), kindOf(normalizeLadder(ladder), key));
  const at = list.findIndex((r) => r.key === key);
  return at < 0 ? 1 : at + 1;
}

// The step alone, for callers that do not care where it lands.
export function stepFor(rungKey, verdict, opts = {}) {
  return nextStep(rungKey, verdict, opts).step;
}

const money = (n) => `₹${Math.round(n).toLocaleString("en-IN")}`;

function reasonFor({ lane, verdict, cpl, spent, paid, days, spentDays = 0, score = null, scored = false, unread = false, sold = 0, proven = false, leads7 = 0, sales14 = 0 }, rules) {
  const over = days ? ` in ${days} days` : "";
  /* Said before anything else, because it is a statement about the FIGURES
     rather than about the ad, and every sentence below would be a claim
     this screen cannot support. */
  /* Named before the score's own sentence, because the score is not what
     promoted it — a 71 on its own moves nothing. */
  if (proven) {
    return `Proven seller — score ${score}, ${leads7} paid lead${leads7 === 1 ? "" : "s"} (7D), ${sales14} sale${sales14 === 1 ? "" : "s"} (14D)`;
  }
  if (unread) {
    return `${paid} lead${paid === 1 ? "" : "s"} and no spend against ${paid === 1 ? "it" : "them"} — the spend for this ad has not come through, so there is no price to read`;
  }
  /* SAY WHAT ACTUALLY DECIDED IT.

     These sentences all described the prices, and went on describing them
     after the score took the decision over — so AD120, promoted on a score
     of 81, carried the line "₹703 a lead — at or under ₹600". Seven hundred
     and three is not under six hundred. A reason that contradicts the figure
     printed beside it costs more than no reason at all.

     The price is still worth saying; it is just no longer the argument. */
  if (scored && score != null) {
    const price = cpl != null ? ` · ${money(cpl)} a lead` : spent ? ` · ${money(spent)} spent` : "";
    /* The two lines, read off the constants rather than written out. Written
       out they survived the move from 80 to 75 by about an hour: AD131 at 75
       carried the line "score 75 — 80 or more", which is a sentence arguing
       with itself on the card that is supposed to explain the decision. */
    if (verdict === "good") return `score ${score} — ${bestLine(rules)} or more${price}`;
    if (verdict === "poor") return `score ${score} — under ${poorLine(rules)}${price}`;
    return `score ${score} — between ${poorLine(rules)} and ${bestLine(rules)}, nothing to move${price}`;
  }
  if (verdict === "good") return `${money(cpl)} a lead — at or under ${money(rules.winCpl)}`;
  if (verdict === "poor" && cpl != null) return `${money(cpl)} a lead — over ${money(rules.poorCpl)}`;
  if (verdict === "poor") return `${money(spent)} spent and no lead — past ${money(rules.poorCpl)}`;
  if (verdict === "starved") {
    if (!spent) return `nothing spent${over} — never funded enough to judge`;
    /* WHICH of the two tests decided it, because they are different facts
       about the ad — see A TOTAL WITH NO DAYS IN IT. Under the line it was
       never given the money; past the line it was given the days and still
       could not spend them. */
    if (spent > rules.noSpendUpTo) {
      return `${money(spent)} spent over ${spentDays} day${spentDays === 1 ? "" : "s"} and no lead — ${rules.noLeadDays} days to spend it and nothing to show`;
    }
    return `${money(spent)} spent${over} and no lead — under ${money(rules.noSpendUpTo)}, never funded enough to judge`;
  }
  if (verdict === "middle" && sold > 0) {
    const price = cpl != null ? `${money(cpl)} a lead` : `${money(spent)} spent and no lead`;
    return `${price}, but ${sold === 1 ? "a sale" : `${sold} sales`} came in on these dates — not one to retire`;
  }
  if (verdict === "middle") {
    return `${money(cpl)} a lead — between ${money(rules.winCpl)} and ${money(rules.poorCpl)}`;
  }
  return `${money(spent)} spent${paid ? "" : " and no lead"} — not yet ${money(rules.poorCpl)}`;
}

/* Every ad on the ladder, with its rung, what it cost and its next step.

   leadAgg and spentIn are both the CALLER'S window — the same dates, or the
   two halves of one card would disagree. Decisions are the ads settled by
   hand, and they are answered before anything is suggested, because a
   decision is not a verdict to be overruled by arithmetic a week later. */
export function ladderRows(
  data,
  {
    leadAgg = null,
    spentIn = null,
    /* How many days each ad actually spent on, over the same dates as
       spentIn — see HOW LONG IT WILL SIT THERE. Optional: without it the
       pace is simply not worked out and nothing else changes. */
    spendDays = null,
    /* Sales by the day their MONEY landed, keyed by ad id — the one figure
       on this screen that is not bucketed by the lead's own date. Optional:
       without it the prices decide alone, as they did before. */
    soldIn = null,
    today = todayIso(),
    rules = LADDER_RULES,
    decisions = {},
    assign = {},
    adFacts = null,
    newDays = NEW_AD_DAYS,
    /* (ad) => adStanding(ad, whole) — the same function Moves and Ads Data
       read. Without it the ladder falls back to deciding on price alone,
       which is what it did before the two screens were brought together. */
    standing = null,
    /* (adId) => { spent, paid, days } over an ad's WHOLE life, for the one
       question on this screen that is not about the window: whether a copy
       somebody promoted was ever funded. Optional — without it the window's
       own figures answer it, which is what they did before and which moves
       when the dates do. See OVER THE COPY'S WHOLE LIFE. */
    copyLife = null,
    /* THE SHAPE OF THE FUNNEL — see lib/ladderconfig.js. Taken from the
       register when the caller does not pass one, so a screen that has
       never heard of a configuration gets the standard six. */
    ladder = null,
  } = {}
) {
  const config = normalizeLadder(ladder || data.ladder);
  const bySet = new Map(data.adsets.map((s) => [s.id, s]));
  const byId = new Map(data.ads.map((a) => [a.id, a]));
  const byNumber = new Map(data.ads.map((a) => [String(a.number).toUpperCase(), a]));

  /* Where each ad was copied to, so an ad whose move has already been made is
     not offered that move for ever. Built once rather than per ad. */
  const copies = new Map();
  data.ads.forEach((copy) => {
    const parentId = sourceOf(copy, byId, byNumber)?.id;
    if (!parentId || parentId === copy.id) return;
    if (!copies.has(parentId)) copies.set(parentId, []);
    copies.get(parentId).push({ ad: copy, adset: bySet.get(copy.adsetId) || null });
  });

  /* WHERE EACH AD CAME FROM.

     A copy names the ad it was made out of — by id when the Builder made
     it, by number when it was read back from Meta — so every ad can be walked
     back through the sets it ran in to the creative's first run. The ladder
     is only legible with that trail on it: an ad in a Winner set that came
     out of the Graveyard is a different story from one that came straight out
     of testing, and the rung alone does not say which. */
  const parentOf = (a) => sourceOf(a, byId, byNumber);

  /* IS THERE ROOM IN L1 RETEST.

     A question about the board, not about any one ad, and it has to be
     answered before a single step is worked out or the first ad through the
     loop would be deciding with a different rule from the last. Counted on
     the ads STANDING there -- a killed one has left, and an ad on its way in
     has not arrived. */
  /* A FULL RUNG IS WHAT OPENS THE NEXT ONE, AND NOTHING ELSE DOES.

     Two different things were deciding which Retest rung an ad stands on,
     and they disagreed.

     The ladder PREDICTS the landing by capacity: L1 · Retest is full at
     twelve live ads, and only then does the next one open on L2. That is
     what the rung's own banner says and what landingFor works out.

     But once the copy existed, the ladder PLACED it by lineage — levelOf,
     which counts the rescues a creative has been through. AD184 was the
     retest copy of a graveyard ad, so its creative was on its second life,
     so it was put on L2 · Retest. The card had said "Move to L1 retest"
     and L1 held six of twelve.

     Lineage is the right reading for a Winner or a Graveyard: a creative
     rescued and winning again is on its second run, and that is worth
     seeing. It is the wrong reading for a rung that exists only because
     another one filled up. A retest rung is a BUDGET, and the second
     budget is the second SET — so the nth retest set is the nth retest
     rung, and with one retest set there is no second rung to stand on.

     Assign a set by hand and that still wins, as it wins over everything
     else here. */
  /* The sets somebody has taken off this funnel, and with them every ad
     in one — off the rungs, out of the counts, gone from the screen. Not
     filtered at the end but left out of the list the screen is built
     from, so no panel has to remember to exclude them. */
  const offSet = new Set(
    (data.adsets || []).filter((s) => assignmentOf(s, assign, config).off).map((s) => s.id)
  );
  const onLadder = (ad) => !offSet.has(ad.adsetId);

  const nthSet = new Map();
  const byKind = new Map();
  (data.adsets || []).forEach((s) => {
    const kind = assignmentOf(s, assign, config).role;
    if (!byKind.has(kind)) byKind.set(kind, []);
    byKind.get(kind).push(s);
  });
  byKind.forEach((list) => {
    list
      .slice()
      .sort((a, b) => String(a.number || "").localeCompare(String(b.number || "")))
      .forEach((s, i) => nthSet.set(s.id, i + 1));
  });
  const overflowed = overflowRungs(config);
  const byCapacity = (kind) => ofKind(config, kind).some((r) => overflowed.has(r.key));

  const whereItStands = (ad) => {
    const set = bySet.get(ad.adsetId) || null;
    const { rung, role, level: assigned } = assignmentOf(set, assign, config);
    if (rung) return { rung, lane: role, level: levelOfRung(config, rung) };
    /* Nothing assigned by hand. Testing is the first rung by definition —
       a creative being tested is on its first run; a kind whose rungs are a
       capacity chain counts SETS, not rescues; everything else takes the
       rung its lineage implies. All of it capped at what exists. */
    const level =
      role === "test"
        ? 1
        : assigned || (byCapacity(role) ? nthSet.get(set?.id) || 1 : levelOf(ad, data));
    const at = nthOfKind(config, role, level);
    return { rung: at?.key || null, lane: role, level: at ? levelOfRung(config, at.key) : level };
  };
  /* CAPACITY IS ABOUT THE BUDGET, SO IT COUNTS THE ADS SPENDING IT.

     This counted every ad ever put in a retest set. AS012 holds eighteen —
     ten running and eight switched off — so the rule called it full at
     twelve and sent AD106 and AD138 to an L2 retest set that does not exist
     yet, while the funnel beside it read "10" because that panel shows live
     ads only. One number on the screen, a different one deciding.

     The rule's own words settle which is right: "a retest set is a budget
     being split, and split thirty ways it is not a retest, it is a queue."
     A switched-off ad takes none of that budget. Ten of twelve is room for
     two more. */
  /* HOW MANY LIVE ADS ARE ON EACH RUNG, which is what a rung with a
     `fullAt` is measured against — see landingFor. Counted once for every
     rung rather than once for retest, because any rung can be given a cap
     now and the arithmetic is the same arithmetic. */
  const counts = {};
  data.ads.forEach((a) => {
    if (!onLadder(a)) return;
    if (a.status !== "Active") return;
    if (decisions[a.id]?.decision === "kill") return;
    const at = whereItStands(a);
    if (at.rung) counts[at.rung] = (counts[at.rung] || 0) + 1;
  });

  return data.ads.filter(onLadder).map((ad) => {
    const adset = bySet.get(ad.adsetId) || null;
    const { byHand } = assignmentOf(adset, assign, config);
    const at = whereItStands(ad);
    const lane = at.lane;
    const level = at.level;
    const rung = at.rung;
    const stats = leadAgg?.byAd?.get(ad.id) || null;
    const spent = spentIn?.get(ad.id) || 0;
    const paid = stats?.paid || 0;
    // Reported on the card as context. It decides nothing: see PRICES, NOT DAYS.
    const days = daysRunning(stats, today);
    const stood = standing ? standing(ad) : null;
    const tier = ladderTier(stood, rules);
    /* The days it actually spent on, which is what "it has had its chance"
       is counted in — see A TOTAL WITH NO DAYS IN IT. */
    const spentOn = spendDays?.get(ad.id) || 0;
    /* What this ad was PAID for inside the dates on screen, whenever the
       lead itself arrived — see MONEY THAT ARRIVED IN THE WINDOW. */
    const sold = soldIn?.get(ad.id)?.sales || 0;
    /* The score's own figures, carried on the standing rather than counted
       again here — see AN AD THAT IS DEMONSTRABLY SELLING. */
    const { cpl, verdict, unread, proven } = standing
      ? scoredVerdict(
          {
            spent, paid, sold,
            score: stood?.score ?? null,
            leads7: stood?.leads7 || 0,
            sales14: stood?.sales14 || 0,
            live: ad.status === "Active",
            days: spentOn,
          },
          tier,
          rules
        )
      : costVerdict({ spent, paid, sold, live: ad.status === "Active", days: spentOn }, rules);
    const made = copies.get(ad.id) || [];
    const decision = decisions[ad.id] || null;

    /* HOW LONG IT WILL SIT THERE.

       The two prices are totals with no time in them, and an ad that
       dribbles slowly enough never reaches either. AD112 spent 622 rupees
       across twenty-six days — one opt-in, no lead — and the ladder said
       "not yet 1,700", which at 25 rupees a day is another forty-three
       days of saying it. Three live ads were sitting in that gap and the
       screen gave no sign that any of them were.

       This changes no verdict and moves no ad. It works out, at the ad's
       own rate, how far it is from the line that would decide it — so a
       wait of two days and a wait of six weeks stop looking the same. */
    const perDay = spentOn > 0 ? spent / spentOn : 0;
    const pace =
      verdict === "none" && !paid && perDay > 0 && spent < rules.poorCpl
        ? { perDay, days: Math.ceil((rules.poorCpl - spent) / perDay), spentDays: spentOn }
        : null;

    // Nearest first: the ad this one was copied from, then that ad's own source, back to the first run.
    const trail = [];
    const seen = new Set([ad.id]);
    let parent = parentOf(ad);
    while (parent && !seen.has(parent.id) && trail.length < 12) {
      seen.add(parent.id);
      const parentSet = bySet.get(parent.adsetId) || null;
      trail.push({ ad: parent, adset: parentSet, lane: assignmentOf(parentSet, assign, config).role });
      parent = parentOf(parent);
    }

    /* Where a Retest ad came from, which decides what its second look may
       conclude — see originOf. Taken off the trail already walked above
       rather than walking the chain twice; the trail is the same ancestry in
       the same order, nearest first. */
    const cameFrom = lane === "retest" ? trail.find((t) => t.lane !== "retest")?.lane || null : null;
    /* AND WHETHER IT HAS EVER BEEN CROWNED — see wonBefore, which is the
       same walk this trail already is. Taken off the trail rather than
       walking the chain a third time, and read as the ad the crown belonged
       to, so a screen can name it rather than print a bare true. */
    const crowned = trail.find((t) => t.lane === "winner") || null;
    let { step, to, toLevel } = nextStep(rung, verdict, {
      ladder: config,
      counts,
      origin: cameFrom,
      proven,
      wonBefore: Boolean(crowned),
    });
    let why = reasonFor(
      {
        lane, verdict, cpl, spent, paid, days, spentDays: spentOn, unread, sold,
        proven, leads7: stood?.leads7 || 0, sales14: stood?.sales14 || 0,
        score: stood?.score ?? null,
        scored: Boolean(paid) && !!tier && tier !== "unscored",
      },
      rules
    );
    // In its first week an ad is not judged, whatever it cost: see PRICES, NOT DAYS.
    const young = newAd(createdOf(ad, adFacts), today, newDays);
    // The move that was made and did not take — see A MOVE IS DONE WHILE
    // THE COPY IT MADE IS ALIVE.
    let stalled = null;
    /* The copy that finished this move by running and stopping — see A COPY
       THAT RAN SETTLES THE MOVE. Null unless one did. */
    let settledBy = null;

    if (young && !decision) {
      step = STEPS.wait;
      to = rung;
      toLevel = level;
      why = young.why;
    } else if (decision?.decision === "kill") {
      step = STEPS.killed;
      to = OUT.key;
      toLevel = level;
      why = decision.note || "killed — switch it off in Ads Manager";
    } else if (decision) {
      step = STEPS.moved;
      to = rung;
      toLevel = level;
      why = decision.note || "you decided to leave this one";
    } else if (retiredBy(ad, lane, made)) {
      /* THE COPY IS ALREADY THERE, WHATEVER THIS WEEK SAYS.

         This was tested only against the rung the CURRENT step points at:
         an ad was told to go to the graveyard, a graveyard copy was found,
         and the pair cancelled out into a kill. Let a week pass with no
         spend and the same ad reads as starved, the step becomes retest,
         and the graveyard copy standing right there stopped being looked
         for at all — so AD056, carried to the graveyard and still running
         in AS007, was offered a retest budget and never a kill.

         The copy is the fact. Once the creative has been carried to a rung
         that retires its source, the source is finished whatever this
         week's figures make of it, so it is asked before the step is. */
      const { move, copy } = retiredBy(ad, lane, made);
      step = STEPS.kill;
      to = OUT.key;
      toLevel = level;
      why = `copied to ${copy.adset?.number || "another set"} as ${copy.ad.number} — switch this one off, ${move.why}`;
    } else if (step.verb && step.key !== "kill") {
      /* The move already made. A Winner copy of this ad means the promotion
         happened; saying so beats offering it again, and the copy itself is
         on the ladder with a verdict of its own. */
      /* The kind of rung this ad is being sent to, which is what a copy of
         it already standing in such a set would mean. Read off the
         destination rather than off the step's name, so a ladder with three
         Graveyards still recognises a copy in any of them. */
      const want = kindOf(config, to);
      const there = want ? made.filter((c) => laneOf(c.adset) === want) : [];
      /* A MOVE IS DONE WHILE THE COPY IT MADE IS ALIVE, AND NOT AFTER.

         AD098 is the best-scoring ad on the account and it is still in a
         testing set. It was promoted on 15 September: AD143 was built in
         the winner set, took 331 rupees in eight days, and stopped. The
         ladder filed the move as done and never looked again, so the thing
         the whole funnel exists to do — get the best creative onto winner
         budget — had not happened, and nothing on the screen said so.

         A COPY YOU KILLED IS A DIFFERENT THING. AD124, AD158 and AD159
         were promoted, went poor, the ladder said kill and they were
         killed. Offering those moves again would be asking somebody to
         redo what they had just deliberately undone — and a decision is
         not a verdict to be overruled a week later, which this file says
         elsewhere and means here too.

         So: a copy still running settles the move. A copy switched off
         with a decision behind it settles it too. A copy that merely
         stopped settles nothing — the move is reported as STALLED, with
         what the copy did, and offered again. */
      const already =
        there.find((c) => c.ad.status === "Active") || there.find((c) => decisions[c.ad.id]) || null;
      if (!already && there.length) {
        const copy = there[there.length - 1];
        /* STOPPED AND NEVER STARTED ARE NOT THE SAME THING, and the card
           said the first when it meant the second.

           AD143 was the winner copy of AD098, the best-scoring ad on the
           account. Its whole life: 77, 49, 27, 49, 1, 71, 24, 35 rupees
           over eight days — 331 in all, no opt-in, no lead. At 41 rupees a
           day against an account that pays 1,043 for a lead, it would need
           a fortnight to buy one. It did not fail in the winner set; Meta
           never delivered it. AD148 is the same story at 88 rupees.

           The three copies that DID run there opened at 451, 906 and 669 a
           day, were judged, went poor, and were killed. That is the ladder
           working, and it is a different outcome entirely.

           So the copy is measured by the same line every other ad on this
           screen is measured by: spent no more than the no-spend price and
           bought nothing, and it was never funded enough to judge. The card
           says which of the two happened, because one of them is a question
           about the creative and the other is a question about the budget —
           and offering to spend again on the second is the ladder giving
           advice it has no evidence for.

           AND ONLY THE STARVED ONE IS OFFERED AGAIN, which is the half this
           said and did not do.

           Both cases were reported as stalled and both put the move back on
           the board. That is right for AD143 at 41 rupees a day — nothing
           was learned, so nothing was settled. It is wrong for AD027, which
           took 3,400 rupees over nine days at 378 a day, bought one lead at
           2,903, scored 29 and was switched off. That experiment ran. It
           answered the question. Offering the same move again is asking
           somebody to redo work they have already done and already paid
           for, and it is how an ad goes round the loop: promoted, failed,
           promoted again.

           A funded copy that stopped settles the move, the same as a copy
           somebody killed on purpose. The card says what it did, so the
           reason is on the record rather than a bare "already dealt with". */
        /* OVER THE COPY'S WHOLE LIFE, NOT OVER THE DATES ON SCREEN.

           "Was this copy ever funded" is not a question about the window,
           and asking it of the window makes the answer move when the reader
           changes the dates. AD027 took ₹3,400 over nine days; on a
           fortnight it reads ₹3,400 and settles, on Today it reads ₹278 and
           comes back as never funded — the same copy, the same history, two
           opposite verdicts a click apart.

           copyLife is the whole run when the caller passes it, and the
           window when it does not, so a screen that has only windowed
           figures still works exactly as before. */
        const life = copyLife?.(copy.ad.id) || null;
        const spentOnCopy = life ? life.spent : spentIn?.get(copy.ad.id) || 0;
        const paidOnCopy = life ? life.paid : leadAgg?.byAd?.get(copy.ad.id)?.paid || 0;
        const daysOnCopy = life ? life.days : spendDays?.get(copy.ad.id) || 0;
        const starved = !paidOnCopy && spentOnCopy <= rules.noSpendUpTo;
        const ran = daysOnCopy ? ` over ${daysOnCopy} day${daysOnCopy === 1 ? "" : "s"}` : "";
        const made = `${copy.adset?.number || "a copy"} as ${copy.ad.number}`;
        if (starved) {
          stalled = { copy, to, spent: spentOnCopy, paid: paidOnCopy, days: daysOnCopy, starved };
          /* Said on the card as well as kept on the row, so every surface
             that prints a reason prints this one rather than the verdict
             alone. */
          why = `${why} — ${made} was made for this and never got going: ${money(spentOnCopy)}${ran} and no lead, under ${money(rules.noSpendUpTo)}`;
        } else {
          settledBy = { copy, spent: spentOnCopy, paid: paidOnCopy, days: daysOnCopy };
          why = `${made} was made for this, spent ${money(spentOnCopy)}${ran} and has stopped — the move was made and it ran`;
        }
      }
      /* A COPY THAT RAN SETTLES THE MOVE AS SURELY AS ONE STILL RUNNING.

         `already` is a copy that is live or that somebody decided about.
         `settledBy` is the third way a move is finished: the copy was given
         real money, it ran, and it stopped. All three mean the same thing to
         this screen — there is nothing left to offer — so they take the same
         branch rather than a second one written out beside it. */
      if (already || settledBy) {
        step = STEPS.moved;
        /* It is standing where it is, not on its way anywhere: the funnel
           marks the rung an ad is GOING to, and an ad that has already gone
           is going nowhere. */
        to = rung;
        if (already) why = `copied to ${already.adset?.number || "another set"} as ${already.ad.number}`;
        /* THE MOVE IS NOT FINISHED WHILE THE ORIGINAL IS STILL ON — see
           MOVES_THAT_RETIRE_THE_SOURCE. The ladder said "copied to AS012
           as AD180" and stopped there, which reads as a job done.

           An ad already switched off in Ads Manager has nothing left to
           ask of anybody, so it is reported as moved and left in peace. */
        const retires = ad.status === "Active" && MOVES_THAT_RETIRE_THE_SOURCE.find((m) => m.from === lane && m.to === want);
        if (retires) {
          step = STEPS.kill;
          to = OUT.key;
          why = `${why} — switch this one off, ${retires.why}`;
        }
      }
    }

    return {
      ad,
      adset,
      /* THE RUNG IT IS STANDING ON, by key. `lane` and `level` are the same
         fact in the words every screen has used for it since before there
         was a configuration, and are kept for them. */
      rung,
      lane,
      level,
      /* WHICH LANE a Retest ad came from — see originOf. Null on every other
         lane, because only a Retest is a second look at something.

         Not `origin` below, which is the parent AD and is what the card
         prints. Two different facts about the same ancestry: naming them
         the same thing put the whole trail entry here and the later key
         quietly won. */
      cameFrom,
      /* The Winner this creative has already been, if it has been one — the
         other half of the retest rule, and what tells a rescue apart from a
         relegation. Null for a creative that has never been crowned, which
         is what lets Testing, Graveyard, Retest, Winner be a road. */
      crowned,
      wonBefore: Boolean(crowned),
      // Where the step lands, by key, and which of its kind that rung is.
      to,
      toLevel,
      stats,
      spent,
      paid,
      leads: stats?.leads || 0,
      cpl,
      verdict,
      // The score the verdict now comes from, for the card to print beside it.
      standing: stood,
      days,
      // Null unless the ad is waiting on a line — see HOW LONG IT WILL SIT THERE.
      pace,
      /* The days it actually spent on, and the sales paid inside the window —
         the two figures a projection needs that nothing else on the row
         carries. See WHERE THIS IS HEADING IF NOTHING CHANGES. */
      spentDays: spentOn,
      sold,
      step,
      why,
      copies: made,
      decision,
      // Whether the rung and lane were said by the account or worked out here.
      assigned: byHand,
      // The ad it was copied from, and its set and lane — null on a creative's first run.
      origin: trail[0] || null,
      // Still inside its first week, so nothing — a move or a place on a list of the best — is said about it.
      isNew: !!(young && !decision),
      /* { copy, to } when this ad was moved and the copy stopped without
         anybody deciding it should. Null for every other ad. */
      stalled,
      // The copy that finished it, where one did — see A COPY THAT RAN.
      settledBy,
      trail,
    };
  });
}

/* WHERE THIS IS HEADING IF NOTHING CHANGES.

   An ad that the ladder has nothing to say about today is the hardest kind
   to hold in your head: it is not a decision, so it falls off the list, and
   the next time anybody looks it has quietly become one. The card said how
   much it had spent and what that came to a lead, and left the reader to do
   the division.

   So the ad is run forward at the rate it is actually going — its own spend
   a day and its own leads a day, over the days it really spent on — and the
   SAME rules are asked again on the projected figures. The first day the
   answer changes is the answer.

   IT CANNOT FORECAST A SCORE, and does not pretend to. The score is read
   over the ad's whole history and no amount of spending at today's rate
   moves it, so for an ad the score is deciding, the honest answer is that
   nothing changes on spend alone — which is itself worth saying, because it
   means waiting will not settle it.

   Thirty days is the horizon. Past that the rate is a guess about a
   different month. */
export const FORECAST_DAYS = 30;

/* Only an ad that is genuinely waiting has a next step worth telling. One
   already decided, already moved or already killed is finished, and running
   its old rate forward would offer to undo somebody's decision. */
const WAITING = ["hold", "wait"];

/* A RATE NEEDS DAYS BEHIND IT. Two rupees over one day projects to a
   confident sentence about a fortnight away, and it is worth nothing: the
   first day of an ad is the day Meta is still deciding what to do with it. */
const FORECAST_NEEDS_DAYS = 3;

export function whatHappensNext(row, { rules = LADDER_RULES, ladder = null, counts = {}, horizon = FORECAST_DAYS } = {}) {
  if (!row || !row.step) return null;
  if (!WAITING.includes(row.step.key)) return null;
  const ranFor = row.spentDays || 0;
  if (ranFor < FORECAST_NEEDS_DAYS) return null;
  const perDay = ranFor > 0 ? row.spent / ranFor : 0;
  if (!(perDay > 0)) return null;
  const leadsPerDay = ranFor > 0 ? row.paid / ranFor : 0;

  const tier = ladderTier(row.standing, rules);
  const verdictIn = (ahead) => {
    const spent = row.spent + perDay * ahead;
    // Leads are whole things; a third of a lead has not arrived.
    const paid = Math.floor(row.paid + leadsPerDay * ahead);
    const shared = { spent, paid, sold: row.sold || 0, live: true, days: ranFor + ahead };
    const scored = Boolean(paid) && !!tier && tier !== "unscored";
    return scored
      ? scoredVerdict(
          {
            ...shared,
            score: row.standing?.score ?? null,
            leads7: row.standing?.leads7 || 0,
            sales14: row.standing?.sales14 || 0,
          },
          tier,
          rules
        ).verdict
      : costVerdict(shared, rules).verdict;
  };

  for (let day = 1; day <= horizon; day += 1) {
    const verdict = verdictIn(day);
    if (verdict === row.verdict) continue;
    const next = nextStep(rungOf(row), verdict, { ladder, counts, origin: row.cameFrom, wonBefore: row.wonBefore });
    if (next.step.key === row.step.key && next.to === row.to) continue;
    return { days: day, verdict, step: next.step, to: next.to, perDay, leadsPerDay };
  }
  /* Nothing in the horizon. Whether that is good news depends on what is
     holding it, and the only thing spending cannot move is the score.

     SAYING WHICH SCORE, THOUGH. "This one moves when its score does" was
     true of twelve of the thirteen ads still running on L1 Testing, which
     made it the same dead sentence twelve times over. A hint that cannot
     name a day can still name the number it is waiting on and how far off
     it is — so the nearer of the two edges goes out with it, and, for an ad
     already past the winner score, the part of the proven route it is
     missing. */
  const heldByScore = Boolean(row.paid) && !!tier && tier !== "unscored";
  const score = heldByScore ? row.standing?.score ?? null : null;
  const near = score == null ? null : bestLine(rules) - score <= score - poorLine(rules) ? "best" : "poor";
  const leads7 = row.standing?.leads7 || 0;
  const sales14 = row.standing?.sales14 || 0;
  const onWinScore = score != null && score >= rules.winScore;
  /* AND WHERE IT WOULD GO. Naming the number without naming the lane it
     buys leaves the reader to look the answer up on the funnel — so each
     edge carries the rung it leads to. Proven is passed on the good route
     because an ad past the winner score reaches Winner by that route, and
     it is the one the retest restriction does not apply to. */
  const routeTo = (verdict, proven = false) => {
    if (!heldByScore) return null;
    const n = nextStep(rungOf(row), verdict, { ladder, counts, origin: row.cameFrom, proven, wonBefore: row.wonBefore });
    return n.to && n.to !== rungOf(row) ? { step: n.step, to: n.to } : null;
  };
  const ifBest = routeTo("good", onWinScore);
  const ifPoor = routeTo("poor");

  /* AND WHETHER THE SCORE IS EVEN FREE TO CLIMB. Eight of those twelve sat
     at exactly 59, which is not a score but THIN_SCORE_CAP — the ceiling an
     ad is held under while its evidence is thin. Telling a reader it was
     "19 above the 40 that retires it" was true and useless: the number it
     was being pointed at cannot rise at all until the opt-ins arrive. The
     cap writes its own reason, so that is the one that goes out. */
  const ceiling =
    heldByScore && row.standing?.verdict?.hold === "ceiling"
      ? (row.standing.verdict.lines || []).find((l) => /^held at /.test(l)) || null
      : null;
  return {
    days: null,
    heldByScore,
    score,
    near,
    ceiling,
    ifBest,
    ifPoor,
    toBest: score == null ? null : Math.max(0, bestLine(rules) - score),
    overPoor: score == null ? null : Math.max(0, score - poorLine(rules)),
    // Only the shortfalls, and only once the score itself is no longer the thing in the way.
    shortOf: !onWinScore
      ? null
      : [
          leads7 < rules.winLeads7 ? { what: "leads", need: rules.winLeads7 - leads7 } : null,
          sales14 < rules.winSales14 ? { what: "sales", need: rules.winSales14 - sales14 } : null,
        ].filter(Boolean),
    perDay,
    leadsPerDay,
  };
}

/* The ladder as it is read: the ads wanting a decision first, then the ones
   still running, then everything already settled. */
export function ladderBoard(rows) {
  const wanted = ["promote", "retire", "retest", "kill"];
  const todo = rows.filter((r) => wanted.includes(r.step.key));
  const holding = rows.filter((r) => r.step.key === "hold" || r.step.key === "wait");
  const settled = rows.filter((r) => r.step.key === "moved" || r.step.key === "killed");
  const by = (key) => todo.filter((r) => r.step.key === key).sort((a, b) => b.spent - a.spent);
  return {
    todo,
    holding,
    settled,
    promote: by("promote"),
    retire: by("retire"),
    retest: by("retest"),
    kill: by("kill"),
    levels: [...new Set(rows.map((r) => r.level))].sort((a, b) => a - b),
  };
}

/* ==========================================================================
   THE FUNNEL — every rung as one place an ad can be standing

   The screen draws the ladder as a funnel: the test rung at the top, the
   three Level 1 lanes under it, the three Level 2 lanes under those, and the
   way out at the bottom. Each ad stands on exactly one rung, so the rungs add
   up to the register — and a killed ad stands on the way out, not on the lane
   it was killed from, or it would be counted twice.
   ========================================================================== */

/* THE RUNGS OF A GIVEN LADDER, with the way out last.

   This was a written list of six. It is read off the configuration now,
   and the only thing the code still knows is that the way out comes last
   and is not configurable. `lane` and `level` ride along because every
   screen that draws a rung has used those words since before there was a
   configuration. */
export function rungsFor(ladder) {
  const config = normalizeLadder(ladder);
  return rungsWithOut(config).map((r) => ({
    key: r.key,
    lane: r.kind,
    level: r.kind ? levelOfRung(config, r.key) : null,
    label: r.label,
    kind: r.kind,
  }));
}

// The standard six, for a caller with no configuration to hand.
export const RUNGS = rungsFor(null);

// The steps that are a decision rather than a reading.
export const DECIDING = ["promote", "retire", "retest", "kill"];

/* The nth rung of a kind, by the two words the screens have always used.
   Only for a caller holding a lane and a level rather than a key. */
export function rungKey(lane, level, ladder = null) {
  return nthOfKind(normalizeLadder(ladder), lane, level)?.key || `${lane}-1`;
}

/* WHERE AN AD IS STANDING, and WHERE ITS STEP WOULD PUT IT.

   Both are worked out when the row is built and carried on it, because
   both are answers about a particular ladder and a row has no way to ask
   which ladder it came off. These read what is there, and fall back to
   the old arithmetic only for a row built before they were carried. */
export function rungOf(row) {
  if (row.step.key === "killed") return OUT.key;
  return row.rung || rungKey(row.lane, row.level);
}

export function destinationOf(row) {
  const step = row.step.key;
  if (step === "kill" || step === "killed") return OUT.key;
  return row.to || rungOf(row);
}

/* Every rung with what is standing on it, split the way the screen reads it:
   the ads wanting a decision, the ones still running, and the ones already
   settled. */
/* AN AD BUILT HERE AND NOT YET IN ADS MANAGER.

   Move an ad to the graveyard and the Builder writes the copy into the
   graveyard set at once — switched off, because it does not exist in
   Meta yet and will not until somebody makes it there. The copy shows on
   the rung for its first week so the move can be seen to have landed,
   which is right, but it was then counted among the ads STILL RUNNING on
   that rung — and five ads built yesterday turned a graveyard of eight
   live creatives into a rung of thirteen.

   Never switched on is not the same as running, and it is not the same
   as switched off either: it is a job of work, waiting in Ads Manager.
   So it is counted on its own, and the rung's own figures are the ads
   that are actually on. */
export const notLiveYet = (row) => row.ad.status !== "Active" && !!row.isNew && !row.spent;

export function ladderRungs(rows, ladder = null) {
  const out = new Map(
    rungsFor(ladder).map((r) => [
      r.key,
      { rung: r, rows: [], decisions: [], running: [], settled: [], pending: [], stalled: [] },
    ])
  );
  rows.forEach((row) => {
    const bucket = out.get(rungOf(row));
    if (!bucket) return;
    /* Out of every other count on the rung, including rows — see AN AD
       BUILT HERE AND NOT YET IN ADS MANAGER. */
    if (notLiveYet(row)) {
      bucket.pending.push(row);
      return;
    }
    bucket.rows.push(row);
    /* A move that was made and did not take is its own pile, in front of the
       ordinary decisions: it is not a fresh judgement, it is a job reported
       as finished that is not — see A MOVE IS DONE WHILE THE COPY IT MADE IS
       ALIVE. */
    if (row.stalled) {
      bucket.stalled.push(row);
      return;
    }
    if (DECIDING.includes(row.step.key)) bucket.decisions.push(row);
    else if (row.step.key === "hold" || row.step.key === "wait") bucket.running.push(row);
    else bucket.settled.push(row);
  });
  return out;
}

/* Each rung's rule, in the words the screen puts above its decisions — the
   table at the top of this file said once per rung, with the account's own
   prices in it, so the sentence and the arithmetic cannot drift apart. */
export function rungRule(key, rules = LADDER_RULES) {
  // Only the no-spend price is quoted now; the rest of the rungs speak in scores.
  const low = money(rules.noSpendUpTo);
  /* SAID IN SCORES, BECAUSE SCORES DECIDE IT NOW.

     Every one of these described the prices, and went on describing them
     after the score took the decision over — so the testing rung promised
     "at or under ₹600 a lead it moves to the winner set" directly above a
     card promoting an ad at ₹703 on a score of 81.

     Shorter, too. This banner sits between the heading and the first card on
     every rung, and the rule it states is read once and then in the way. The
     no-spend figure stays: funding is still a price. */
  const texts = {
    "test-1": [
      "Every creative starts here",
      `${bestLine(rules)} or more moves it to the winner set; under ${poorLine(rules)}, the graveyard. Still running on ${low} or less with no lead, it gets a budget of its own in retest.`,
    ],
    "winner-1": [
      "A winner keeps its place while it pays",
      `it stays until the score falls under ${poorLine(rules)} and it drops to the graveyard — and once that graveyard copy is running, this one is switched off, or a poor ad keeps a winner's budget; still running and barely spending, it goes to retest.`,
    ],
    "graveyard-1": [
      "Buried, but not gone",
      `${bestLine(rules)} or more takes it back to the winner set; under ${poorLine(rules)} it is killed; still running and barely spending, it gets a budget of its own in retest — and once that retest is running, this one is switched off, or the creative is spending twice.`,
    ],
    "retest-1": [
      "A budget of its own",
      `${bestLine(rules)} or more goes to the winner set; under ${poorLine(rules)}, the graveyard; if it still will not spend, it is killed. Full at ${rules.retestFullAt} ads, then the next retest opens in L2.`,
    ],
    "retest-2": [
      "The overflow, and the last chance",
      `where a retest goes when L1 retest is full — straight here, not through it. ${bestLine(rules)} or more goes to the winner set; under ${poorLine(rules)}, or still not spending, it is killed.`,
    ],
    killed: [
      "Off the ladder",
      `killed from a graveyard that stayed under ${poorLine(rules)}, or from a retest that still would not pay or spend. Switch these off in Ads Manager — Undo puts one back.`,
    ],
  };
  const [title, body] = texts[key] || ["This step", "nothing is standing here in this window."];
  return { title, body };
}

/* ==========================================================================
   BEST ADS — which of the ads still in play is doing best

   It lives here rather than in the panel that draws it because every clause
   below is a rule about the register, and a rule in a component is a rule
   no test can reach.

   ON THE SCORE, LIKE EVERY OTHER LIST IN THE APP.

   This ranked on cost per lead — the last thing on the ladder still
   deciding on price after the rungs moved to the score. It put AD149 top at
   317 rupees a lead while the rung beside it promoted on 80+, so the panel
   called "best" and the button marked "winner" could disagree about the
   same ad. The score carries its own evidence, so the old three-lead floor
   went with the CPL: an ad without a score simply is not on the list.

   AND TEN LEADS, WHICH THE SCORE ALONE DOES NOT ASK FOR HERE.

   Under 80 the score has no lead bar at all, so the panel filled up with
   ads sitting in the seventies on a handful of leads: AD149 led it at 79 on
   six leads and 2,398 rupees, above AD067 on forty-six leads, twenty-two
   sales and 47,319. Both numbers are honest. Only one of them is an ad you
   would put the next rupee behind, and that is the question this is for.

   Ten is not a new rule — it is the bar the Winner move already uses, so
   the list and the button agree about what "enough to scale on" means.

   COUNTED IN THE SCORE'S WINDOW, NOT THE LADDER'S.

   The row carries its own `paid` over the dates picked, and reading the bar
   off that changed nothing: AD149 has ten paid leads across the Ladder's
   window and six in the rolling week the score is built from, which is
   precisely why it is held at 79. The count that has to clear ten is the
   one the ceiling used, so the verdict reports it and this reads it there.

   AND NOT THE GRAVEYARD, WHICH IS A DIFFERENT QUESTION ENTIRELY.

   AD128 stood fifth here at 59 while standing in the graveyard, and both of
   those are true: a graveyard ad is there because of where the LADDER put
   it, not because its last fortnight was bad, so it can keep a fair score
   for a while after it is shelved. But this list is read as the ads to put
   the next rupee behind, and "AD128 — Graveyard" in it asks a reader to
   hold two ideas at once. It answers one question, so only the lanes still
   in play are on it. A shelved ad with a good score is a RETEST, and the
   rung it is standing on says so.
   ========================================================================== */
export const BEST_NEEDS_LEADS = LEADS_FOR_BEST;
export const BEST_COUNT = 5;
// Where an ad can still be given more money. Killed has left the ladder;
// the graveyard is where the ladder put it, and neither is a place to scale.
export const BEST_LANES = ["test", "winner", "retest"];

export function bestAds(rows = [], { needLeads = BEST_NEEDS_LEADS, limit = BEST_COUNT } = {}) {
  return rows
    // A week-old score is not a record yet: new ads join once they are judged.
    .filter((r) => r.standing?.score != null && !r.isNew)
    .filter((r) => r.step?.key !== "killed" && BEST_LANES.includes(r.lane))
    .filter((r) => (r.standing.verdict?.leads || 0) >= needLeads)
    .sort((a, b) => b.standing.score - a.standing.score || (a.cpl ?? Infinity) - (b.cpl ?? Infinity))
    .slice(0, limit);
}

/* ==========================================================================
   CLEARING THE WAY OUT

   The killed gather at the foot of the funnel and nothing takes them off it
   but this. That is the point: a list you did not empty is a list you can
   still read, and until this existed the list emptied itself — Live only
   hid an ad the moment it was switched off, which is the moment the kill
   was carried out.

   It clears the ads actually switched off in Ads Manager and leaves the
   ones still running. Those are the whole reason the list exists: clearing
   an ad that is still spending would throw away the only reminder that it
   is, and the ad would come straight back up its old rung to be killed
   again — a list that empties into itself.
   ========================================================================== */
export function clearKilled(decisions = {}, rows = []) {
  const next = { ...(decisions || {}) };
  let cleared = 0;
  (rows || []).forEach((r) => {
    if (r?.step?.key !== "killed") return;
    if (r.ad?.status === "Active") return;
    if (next[r.ad?.id] === undefined) return;
    delete next[r.ad.id];
    cleared += 1;
  });
  return { decisions: next, cleared };
}

/* ==========================================================================
   WHICH ONE TO LOOK AT FIRST

   A rung can hold seventeen decisions and nobody makes seventeen decisions
   in one sitting. Sorted by cost per lead, the top of the list was whatever
   had the cheapest lead — a true fact and a useless one for choosing where
   to start, because it says nothing about how much turns on it.

   What turns on it is money. An ad being sent to the Graveyard is money
   being wasted until it goes; one being promoted is money already working
   that is not yet working harder; one going to Retest is, by the definition
   that sent it there, spending almost nothing — which is why those come
   last, and should.

   So: the spend going through the decision, biggest first. Every card on a
   rung is read over the same dates, so the comparison is fair without any
   arithmetic the reader cannot check — the figure is printed on the card
   beside the rank.

   NOT A SCORE, AND NOT URGENCY DRESSED AS ONE. It is an order to work in.
   The first is where the most money is, and that is the whole of it.
   ========================================================================== */
export function byPriority(rows = []) {
  return rows
    .slice()
    .sort((a, b) => (b.spent || 0) - (a.spent || 0) || String(a.ad?.number).localeCompare(String(b.ad?.number)));
}

/* The rank of each ad among the decisions waiting on its rung, by id. Built
   once for a rung rather than looked up per card. */
export function priorityRanks(rows = []) {
  const out = new Map();
  byPriority(rows).forEach((r, i) => out.set(r.ad?.id, i + 1));
  return out;
}
