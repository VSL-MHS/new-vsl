/* ==========================================================================
   WHO IS ABOUT TO WIN

   The Playbook says what to do with an ad TODAY. It is silent about the one
   thing a person building next week's ads actually wants: which of the ads
   already running is on its way to the Winner set, and when.

   That silence is not an oversight, it is a gap in whatHappensNext. That
   forecast runs an ad's SPEND forward and asks what the prices then say, so
   it answers beautifully for an ad waiting on a budget and says nothing at
   all for an ad waiting on its SCORE — which is every ad near the top of
   this account. Twelve of the thirteen on L1 Testing came back "this one
   moves when its score does", which is true and tells nobody anything.

   WHAT IS ACTUALLY HOLDING THEM

   A score does not move because an ad spends more. It moves because the
   evidence under it arrives, and the score says exactly what it is waiting
   for, in two places:

     THE WEEK'S GATES (CURRENT_GATES in diagnose.js) cap the score until the
     rolling week has the sample to justify a number. Twelve opt-ins before
     it may pass 59, ten paid leads before it may pass 79. An ad held there
     has a real score already — rawScore — and it is simply not allowed to
     show it. AD184 on 14 October was held at 79 with a raw 88 and nine of
     the ten leads it needed: one more lead and it is a winner, and no screen
     said so.

     THE PROVEN-SELLER ROUTE (provenSeller in ladder.js) promotes an ad that
     is demonstrably selling even when its score is short of 80 — seventy or
     better, ten paid leads in the week, ten sales in the fortnight. AD067
     the same day had the score and the leads and nine of the ten sales.

   Both are COUNTS IN A ROLLING WINDOW, and a count in a rolling window is
   the one thing that can honestly be run forward: the ad's own rate per day
   is on the record, the window's length is fixed, and the days that fall out
   of the back of it are known. So the question "when does this clear" has an
   arithmetic answer rather than an opinion.

   WHAT IT WILL NOT DO

   It will not forecast a score climbing on its own. An ad at 77 with nothing
   capping it is at 77 because four weighted parts say so, and guessing which
   of them moves next would be a sentence with no arithmetic under it. Those
   ads get a line with the gap on it and no day count, which is the honest
   shape of what is known about them.

   And nothing here moves anything. It is a reading list: the ads to have a
   duplicate ready for, so the Winner set is filled by a decision rather than
   by whatever was nearest on the day.
   ========================================================================== */

import { addDays, todayIso } from "./daterange.js";
import { CURRENT_DAYS, CURRENT_GATES, SALES_DAYS } from "./diagnose.js";
import { BEST_FROM } from "./lifetime.js";
import { copiesOf } from "./moves.js";
import { LADDER_RULES, assignmentOf, nextStep, rungOf } from "./ladder.js";
import { kindOf, normalizeLadder } from "./ladderconfig.js";

/* How far ahead the forecast will look. A fortnight, because that is the
   window the longer of the two rules reads: past it the pace being run
   forward is older than the thing it is predicting. */
export const HORIZON = 14;

/* How close to 80 an ad with no day count has to be to earn a line. Without
   a limit the list is every ad on the account in score order, which is the
   leaderboard the rail already has. */
export const WATCH_GAP = 10;

// How many lines the panel shows.
export const WATCH_COUNT = 6;

/* Only an ad genuinely waiting can be forecast. One already moved, killed or
   on its way to the graveyard has been decided, and a day count beside it
   would be offering to undo somebody's decision. "promote" is here because
   an ad standing on it has arrived — nought days — and the list that says
   who is coming should not leave out who is already at the door. */
const WAITING = ["hold", "wait", "promote"];

/* ==========================================================================
   THE SERIES EACH RULE IS COUNTED ON

   whole.daily already carries spend, PAID leads and sales by day, which is
   two of the three. Opt-ins it does not, and deliberately: every other rule
   in the app is about paid leads, and adding an opt-in field there would
   give an unpaid opt-in a day of its own in every ad's history — which
   ranDays reads as the day the ad started, so the score's own age gate
   would shift under it. The one rule that needs them builds them here.
   ========================================================================== */
export function optInDays(whole, data) {
  const out = new Map();
  const byNumber = new Map((data?.ads || []).map((a) => [String(a.number).toUpperCase(), a.id]));
  for (const row of whole?.source?.leads || []) {
    if (row.convOnly || !row.adNumber || !row.iso) continue;
    const id = byNumber.get(String(row.adNumber).toUpperCase());
    if (!id) continue;
    const iso = String(row.iso).slice(0, 10);
    if (!out.has(id)) out.set(id, new Map());
    const days = out.get(id);
    days.set(iso, { optIns: (days.get(iso)?.optIns || 0) + 1 });
  }
  return out;
}

/* What a day series holds between two dates, inclusive. The same shape reads
   whole.daily and the opt-in series above, so one simulation serves both. */
export function sumIn(byDay, field, from, to) {
  let total = 0;
  if (!byDay || !from || !to || from > to) return 0;
  byDay.forEach((day, iso) => {
    if (iso < from || iso > to) return;
    total += Number(day?.[field]) || 0;
  });
  return total;
}

/* ==========================================================================
   WHEN A ROLLING COUNT REACHES ITS NUMBER

   Not a division. "Nine of ten, at 1.3 a day, so one more day" is the
   answer a person would give and it is wrong, because the window moves with
   the day: tomorrow's week takes 1.3 leads in at the front and drops
   whatever yesterday-minus-six took in at the back. An ad running 1.3 a day
   whose good days are all about to fall out of the window gets further from
   ten by waiting, and a forecast that cannot see that is worse than none.

   So it is simulated, a day at a time, against the ad's own record: the real
   days still inside the window count for what they actually took, and only
   the days that have not happened yet are charged at the pace.

   Null means "not within the horizon at this pace", which is a real answer
   and the one most ads give.
   ========================================================================== */
export function clearsIn({
  byDay,
  field,
  need,
  perDay,
  windowDays,
  today = todayIso(),
  horizon = HORIZON,
}) {
  if (!(need > 0)) return 0;
  if (!(perDay > 0) || !(windowDays > 0)) return null;
  for (let day = 1; day <= horizon; day += 1) {
    const anchor = addDays(today, day);
    const opens = addDays(anchor, -(windowDays - 1));
    // Once the window has moved entirely past today, nothing real is left in it.
    const kept = opens > today ? 0 : sumIn(byDay, field, opens, today);
    /* AND ONLY THE FUTURE DAYS THAT ARE IN THE WINDOW ARE CHARGED AT THE
       PACE. `perDay * day` reads as the obvious thing and is wrong the
       moment `day` passes the window's own length: a seven-day window eight
       days from now holds seven days of the pace, not eight. Without the cap
       every ad cleared eventually, because the projection grew for ever
       inside a window that does not — nine leads a week at nine sevenths a
       day came out as "eight days" when the honest answer is that a window
       fed at that rate holds nine for ever and never reaches ten. */
    const coming = perDay * Math.min(day, windowDays);
    if (kept + coming >= need) return day;
  }
  return null;
}

/* One figure being watched, with everything the panel needs to say about it
   in one sentence: what it is, where it stands, how fast it is arriving and
   when that reaches the line. */
function watch({ what, field, byDay, have, need, windowDays, today, horizon }) {
  const perDay = windowDays > 0 ? have / windowDays : 0;
  return {
    what,
    have,
    need,
    windowDays,
    perDay,
    days: clearsIn({ byDay, field, need, perDay, windowDays, today, horizon }),
  };
}

/* ==========================================================================
   HAS THIS CREATIVE BEEN IN THE WINNER SET BEFORE

   The reader's own word for it is FRESH: an ad whose creative has never been
   duplicated into a Winner set. It matters because the two cases ask for
   opposite things. A fresh ad needs a duplicate built, and that is work to
   have ready. One that has been there already has a copy sitting in the set
   with a number and a history — six of them on 14 October, five switched off
   inside a week on less than ₹5,000 each — and the cheapest way to fill the
   Winner set is to fund one of those again rather than to make anything.

   Read through assignmentOf rather than the set's own type, so a set somebody
   assigned to the Winner rung by hand counts as the Winner set here too.
   ========================================================================== */
export function winnerCopyOf(ad, data, { assign = {}, ladder = null } = {}) {
  if (!ad || !data) return null;
  const copies = copiesOf(ad, data).filter(
    (c) => assignmentOf(c.adset, assign, ladder).role === "winner"
  );
  if (!copies.length) return null;
  // The one still running if any is, otherwise the one that ran most recently.
  const live = copies.find((c) => c.ad.status === "Active");
  return live || copies[copies.length - 1];
}

/* ==========================================================================
   ONE AD, READ FORWARD

   Two routes to a promoting verdict, so two forecasts, and the sooner of
   them is the answer. Neither is offered unless every figure it is waiting
   on can actually arrive inside the horizon: a route with one unreachable
   number in it is not a route.
   ========================================================================== */
export function watchOne(row, ctx) {
  const { whole, data, assign, ladder, rules, today, horizon, optIns } = ctx;
  // The open funnel's own Winner line on the Playbook (see ladderTier in lib/ladder.js), else the app's.
  const bestLine = Number.isFinite(rules?.bestFrom) ? rules.bestFrom : BEST_FROM;
  const ad = row?.ad;
  if (!ad || ad.status !== "Active") return null;
  // It is already there. The Playbook's own columns judge the ads in it.
  if (row.lane === "winner") return null;
  if (!WAITING.includes(row.step?.key)) return null;

  const standing = row.standing;
  const score = standing?.score;
  if (!Number.isFinite(score)) return null;

  /* AN AD OVER THE KILL LINE IS NOT NEXT IN LINE FOR ANYTHING.

     AD190's leads cost ₹2,247 against a kill line of ₹1,700. Its score is
     held at 39 and the real number underneath is 70, which is how it came to
     sit on a panel about promotions reading "5 points short" — the ad the
     rest of the app is telling you to switch off, offered here as nearly a
     winner. Whatever its raw figure says, an ad the account has decided
     against is not a candidate for more budget. */
  if (standing.verdict?.killed) return null;

  const copy = winnerCopyOf(ad, data, { assign, ladder });

  /* ==========================================================================
     AND IF THE MOVE HAS ALREADY BEEN MADE, THIS IS NOT THE PANEL FOR IT.

     The step alone was asked, and the step only says "moved" while the
     ladder is actively proposing the move — the branch that looks for an
     existing copy sits inside `if (step.verb)`. So an ad whose score has
     dipped back under the line reads as "hold", that branch never runs, and
     the panel went on forecasting a promotion that had already happened.

     AD184 is the case. It was promoted; AD198 is live in AS010 and spending.
     Its score then fell to 74 on nine of the ten leads the week asks for, so
     the Playbook said hold — and the panel offered "Winner in 2 days" for an
     ad that is already in the Winner set, with "Copy AD198 already in AS010,
     running" printed underneath it. The answer was on the card, and nothing
     read it.

     Which copies end it is the same question the Playbook answers, and the
     same answer: a copy still running ends it, and so does one that was
     given real money and stopped — that experiment ran. A copy that was
     never funded ends nothing, because nothing was learned from it, and the
     creative is still worth promoting. See A COPY THAT RAN SETTLES THE MOVE
     in lib/ladder.js. */
  if (copy) {
    const spent = whole?.spend?.byAd?.get(copy.ad.id)?.spend || 0;
    const paid = whole?.leads?.byAd?.get(copy.ad.id)?.paid || 0;
    const everFunded = paid > 0 || spent > rules.noSpendUpTo;
    if (copy.ad.status === "Active" || everFunded) return null;
  }
  const base = { row, ad, copy, fresh: !copy, score };

  /* WHAT THE SCORE ITSELF SAYS IS HOLDING IT, in the score's own words.
     Repeating "held at 59: 4 of 12 opt-ins in the window" is better than
     paraphrasing it here: the reader has already met that sentence on the
     ad's card, and two wordings of one rule read as two rules. */
  const held =
    standing.verdict?.hold === "ceiling"
      ? (standing.verdict.lines || []).find((line) => /^held at /.test(line)) || null
      : null;

  /* ==========================================================================
     AND WOULD A GOOD VERDICT ACTUALLY PROMOTE IT FROM WHERE IT STANDS

     The first version of this file forecast the SCORE and stopped there, as
     though a score of 80 and a Winner set were the same thing. They are not,
     and AD184 is the proof: a real score of 88, one paid lead from showing
     it — and sitting on L1 Retest having arrived there from the Graveyard,
     which is exactly the case promoteOnlyFromTesting exists to refuse. The
     panel promised a Winner in one day that the ladder was never going to
     grant. A forecast that does not ask the router where the ad would land
     is not a forecast of anything.

     So the question is put to nextStep, the same function the Playbook's own
     columns are drawn from, rather than answered again here — the routes are
     the reader's to change in the Rungs panel, and a second copy of them in
     this file would be wrong the first time they changed one.

     Asked twice, because the two routes arrive by different doors: the score
     route reaches "good" through the best tier, which carries no proven flag
     and is therefore subject to the retest restriction, while the proven
     route is the one exception that rule makes for itself. */
  const config = normalizeLadder(ladder);
  const promotes = (proven) => {
    const landed = nextStep(rungOf(row), "good", {
      ladder: config,
      // The winner rung has no fullAt, so nothing it overflows into to work out.
      counts: {},
      origin: row.cameFrom,
      proven,
      // Whether the creative has already been crowned, which is the other
      // half of the retest rule — see wonBefore in lib/ladder.js.
      wonBefore: row.wonBefore,
    });
    return kindOf(config, landed.to) === "winner";
  };

  const byDay = whole?.daily?.get(ad.id) || null;
  const optDays = optIns?.get(ad.id) || null;
  const weekOpens = addDays(today, -(CURRENT_DAYS - 1));
  const fortnightOpens = addDays(today, -(SALES_DAYS - 1));
  const leads = sumIn(byDay, "leads", weekOpens, today);
  const sales = sumIn(byDay, "sales", fortnightOpens, today);
  const opens = sumIn(optDays, "optIns", weekOpens, today);
  const shared = { today, horizon };
  /* The two counts both routes are built out of, carried on every candidate
     whether they were forecast or not — an ad with no day count still has to
     say something about itself, and these are the figures it would need. */
  const week = { leads, sales };

  /* STANDING ON THE STEP ALREADY: nought days, and the only thing left is to
     build it. Answered here rather than at the top of the function so the row
     still carries its two counts — asked before they were worked out, the ad
     the Playbook is offering TODAY was the one line on the panel with nothing
     under it to read. */
  if (row.step.key === "promote") return { ...base, days: 0, route: "now", watching: [], held, week };

  let best = null;
  const take = (route, parts) => {
    if (!parts.length || parts.some((p) => p.days == null)) return;
    const days = Math.max(...parts.map((p) => p.days));
    if (!best || days < best.days) best = { days, route, watching: parts };
  };

  /* ROUTE ONE — the score is capped and the real number underneath is a
     winner's. Every gate that is short has to clear, so the slowest of them
     is when the score is free to show what it already is. */
  const raw = Number.isFinite(standing.verdict?.rawScore) ? standing.verdict.rawScore : score;
  if (standing.verdict?.hold === "ceiling" && raw >= bestLine && promotes(false)) {
    /* WHICH GATES ARE ACTUALLY IN THE WAY, and only those.

       The first reading of this asked every gate whether its count was short
       and forecast all the ones that were — which put the twelve-opt-in gate
       in front of AD184, an ad with nine PAID leads in the week and so a good
       deal more than twelve opt-ins behind them. The route then needed a
       figure that was never holding it, could not forecast it, and offered
       nothing at all.

       The gates are applied in order of their caps and the lowest one wins,
       so the one BINDING is the one whose cap the score is sitting at. Any
       gate below that cap has already been cleared — the score got past it —
       and any gate above it is the next thing in the way once this one goes.
       So: at or above the score, and below the real number, which between
       them is exactly the set of gates standing between the two. */
    const gates = [];
    for (const gate of CURRENT_GATES) {
      if (!(raw > gate.cap && gate.cap >= score)) continue;
      if (gate.optIns != null && opens < gate.optIns) {
        gates.push(
          watch({ what: "opt-ins", field: "optIns", byDay: optDays, have: opens, need: gate.optIns, windowDays: CURRENT_DAYS, ...shared })
        );
      }
      if (gate.leads != null && leads < gate.leads) {
        gates.push(
          watch({ what: "paid leads", field: "leads", byDay, have: leads, need: gate.leads, windowDays: CURRENT_DAYS, ...shared })
        );
      }
    }
    take("score", gates);
  }

  /* ROUTE TWO — it is a proven seller but for one or two of the three
     figures. The score is not forecast here, only the counts: the route
     stands on the score STAYING where it is, which the panel says out loud
     rather than pretending to have predicted. */
  const proving = [];
  if (score >= rules.winScore) {
    if (leads < rules.winLeads7) {
      proving.push(
        watch({ what: "paid leads", field: "leads", byDay, have: leads, need: rules.winLeads7, windowDays: CURRENT_DAYS, ...shared })
      );
    }
    if (sales < rules.winSales14) {
      proving.push(
        watch({ what: "sales", field: "sales", byDay, have: sales, need: rules.winSales14, windowDays: SALES_DAYS, ...shared })
      );
    }
    if (promotes(true)) take("proven", proving);
  }

  if (best) return { ...base, ...best, raw, held, week };

  /* ==========================================================================
     THE AD THAT IS GOOD ENOUGH AND STILL WILL NOT BE PROMOTED

     AD184 on 14 October: a real score of 88, and standing on L1 Retest having
     come there from the Graveyard, so the score route is shut to it however
     high that number goes — a creative that has already had its argument may
     prove itself worth keeping where it is, and may not climb back up the
     ladder it came down.

     Dropping it off the list would be the easy reading and the wrong one. It
     is the best uncrowned creative on the account and the reader would never
     learn why it was not on a panel called Next in line for Winner. So it
     keeps its line and the line says the true thing: the score is there, the
     routing is what is in the way, and the one door still open is the proven
     seller — which is a figure, so the figure goes on the row.

     Nought points off, because it is not short of the score; it sorts above
     the ads that are. */
  if (raw >= bestLine && !promotes(false)) {
    return {
      ...base,
      days: null,
      route: "stuck",
      gap: 0,
      raw,
      held,
      week,
      // The nearest of the proven figures, which is the only way up left.
      watching: proving.length ? [proving[proving.length - 1]] : [],
    };
  }

  /* NEITHER ROUTE, AND THAT IS WORTH A LINE TOO — for the ads near enough
     that a good week would do it.

     MEASURED ON THE NUMBER THE APP STANDS BEHIND. The temptation is to use
     the raw score throughout, so an ad held at 59 with a real 79 reads as
     one point off a winner rather than twenty-one. It is the wrong reading
     and THIN_SCORE_CAP is the reason: a score computed on four opt-ins is
     noise, which is the whole argument for capping it, and putting four
     such ads above a settled 77 would make this list say the opposite of
     what the score says. So a thin ad is measured on its capped score and
     drops off the list, where it belongs until the evidence arrives — while
     an ad held only by the ten-lead gate, whose sample is not in doubt, is
     measured on the real number underneath. Route one above catches the case
     that actually matters either way: a capped ad whose raw score is already
     a winner's gets a day count, however it came to be capped. */
  /* And an ad that is not yet good enough AND could not be promoted from
     where it stands even if it were is not next in line by any route. It
     leaves quietly: the row above exists for an ad whose number is already
     a winner's, which is a fact worth printing, and this one has neither. */
  if (!promotes(false)) return null;

  /* A CAP THAT IS A JUDGEMENT IS NOT A CAP THAT IS MISSING EVIDENCE.

     The rule here was "use the raw score unless the ad is thin", and thin is
     only one of the ways a score is held. AD190's leads cost ₹2,247 against
     a kill line of ₹1,700, so the score is forced to 39 with a raw 70
     underneath it — and this panel read the 70 and called an ad on the
     switch-off list five points short of a winner, beside a badge printing
     39. Two numbers on one row contradicting each other, which is the thing
     this file exists to stop.

     So the raw number is used for exactly one case: a ceiling that is about
     sample rather than about the ad. An ad held under the ten-lead gate is
     better than it is allowed to show, and the real figure is the honest
     one. An ad held at a kill or a floor has been judged, and the capped
     score IS the judgement. */
  const heldByJudgement = standing.verdict?.hold === "kill" || standing.verdict?.hold === "floor";
  const evidenceCeiling = standing.verdict?.hold === "ceiling" && !standing.verdict?.thinEvidence;
  const gap = bestLine - (evidenceCeiling && !heldByJudgement ? raw : score);
  if (gap <= 0 || gap > WATCH_GAP) return null;
  return { ...base, days: null, route: "gap", gap, raw, held, week, watching: [] };
}

/* The list, soonest first. A day count beats a gap, because a day count is
   the question this panel was asked; among ads with neither, the nearer
   score goes above. */
export function winnerWatch(
  rows = [],
  {
    whole = null,
    data = null,
    assign = {},
    ladder = null,
    rules = LADDER_RULES,
    today = todayIso(),
    horizon = HORIZON,
    limit = WATCH_COUNT,
  } = {}
) {
  if (!whole || !data) return [];
  const ctx = { whole, data, assign, ladder, rules, today, horizon, optIns: optInDays(whole, data) };
  return rows
    .map((row) => watchOne(row, ctx))
    .filter(Boolean)
    .sort(
      (a, b) =>
        (a.days ?? Infinity) - (b.days ?? Infinity) ||
        (a.gap ?? 0) - (b.gap ?? 0) ||
        b.score - a.score
    )
    .slice(0, limit);
}

/* ==========================================================================
   SAYING IT

   The sentence is the whole point of the panel, so it is built here beside
   the arithmetic rather than in the markup: "9 of 10 paid leads a week" is
   the number the reader is being asked to keep an eye on, and the pace is
   what the day count was worked out from.
   ========================================================================== */
export const PERIOD = { [CURRENT_DAYS]: "a week", [SALES_DAYS]: "a fortnight" };

/* "9 of 10 paid leads a week — 1.3 a day" was the figure and the pace and
   nothing to join them, so it read as a statistic rather than as the thing
   standing between this ad and the Winner set. Said as a sentence instead:
   what it NEEDS, what it HAS, and how fast that is arriving. */
export function watchLine(part) {
  const period = PERIOD[part.windowDays] || `in ${part.windowDays} days`;
  const rate = part.perDay >= 1 ? part.perDay.toFixed(1) : part.perDay.toFixed(2);
  return `Needs ${part.need} ${part.what} ${period}. Has ${part.have}, at ${rate} a day.`;
}

/* The badge. A day count where there is one, and where there is not, the
   thing that is actually known instead — how far off 80 it is. "Not on this
   pace" was what this said for the gap route and it was a lie by omission:
   nothing was run forward for those ads at all, so there is no pace to be
   off. */
/* SAID SO A PERSON KNOWS WHAT IT IS COUNTING.

   "1 DAY" and "6 OFF 80" were both asked about, and fairly: one day until
   what, and eighty of what. A badge in a rail has no room to explain itself,
   so it stopped being a measurement and became the sentence in miniature —
   "Winner in 1 day", "6 points short" — and the panel carries one line under
   its title saying what the whole list is counting towards. */
export function watchBadge(cand) {
  if (!cand) return "";
  if (cand.days === 0) return "ready now";
  if (cand.days != null) return `Winner in ${cand.days} day${cand.days === 1 ? "" : "s"}`;
  /* Not "0 points short", which is what the gap line below would have
     printed for it and would have read as a winner. The score is not what is
     in its way. */
  if (cand.route === "stuck") return "stays put";
  return `${cand.gap} point${cand.gap === 1 ? "" : "s"} short`;
}

/* The second line of a row with no day count on it.

   It used to read "no day can be put on it — the score has to climb on its
   own", which was true of every ad in that half of the list and so printed
   four times down one panel: the dead sentence this file's own header
   complains about whatHappensNext printing twelve times.

   The badge already says there is no day. What the line is for is the two
   counts the ad is actually running at, which differ for every row and tell
   the reader which half of the problem it has. AD131 against AD116 on 14
   October: nineteen leads a week and four sales against ten leads and two,
   same three-point gap, completely different ads. */
export function weekLine(week) {
  if (!week) return "";
  const leads = `${week.leads} paid lead${week.leads === 1 ? "" : "s"} a week`;
  const sales = `${week.sales} sale${week.sales === 1 ? "" : "s"} a fortnight`;
  return `Running at ${leads} and ${sales}.`;
}

/* And the one clause saying why it is on the list at all, for the hover. */
export function watchWhy(cand) {
  if (!cand) return "";
  if (cand.route === "now") return "The Playbook is offering this move today.";
  if (cand.route === "score") return `Its real score is ${cand.raw}. This is the only thing holding it below it.`;
  if (cand.route === "proven") return "Selling well enough to be promoted on sales alone, as long as the score stays at or above 70. This is the last figure it needs.";
  if (cand.route === "stuck") {
    const crowned = cand.row?.crowned?.ad?.number;
    return (
      `Its real score is ${cand.raw}, which is a winner's — but this creative has been in a Winner set before` +
      (crowned ? ` as ${crowned}` : "") +
      " and come back down, and it may not climb back up the ladder it came down. " +
      "The one way up left is the proven seller, which the retest rule makes its only exception."
    );
  }
  return `No day can be put on this one: nothing is capping the score, so it has to climb on its own four parts. ${cand.gap} point${cand.gap === 1 ? "" : "s"} to go.`;
}
