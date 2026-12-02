/* ==========================================================================
   MOVES

   The decision this app exists to support, and the one it could not answer:
   of the creatives running in a test set right now, which have earned a place
   in the Winner set and which should be retired to the Graveyard?

   Three things make that decision hard by hand, and all three are solved
   here rather than by looking harder at the table.

   1. IT IS RELATIVE. A 6% payment rate is strong in a cold prospecting set
      and poor in a retargeting one, so every ad is measured against the set
      it actually ran in — the same rule the Results verdicts use.

   2. IT IS TOO EARLY MORE OFTEN THAN IT LOOKS. An ad three days old with
      nine leads has told you nothing. Recommending anything about it is
      worse than silence, because a recommendation gets acted on. Both a
      lead count and a number of days have to be cleared before this screen
      will say a word.

   3. YOU HAVE PROBABLY ALREADY DONE IT. Promoting AD056 creates AD077 in the
      Winner set carrying `duplicateOf: ["AD056"]`. That link is already in
      the register, so the screen can see the move has happened instead of
      recommending it again next week — and can show where the copy went.

   Nothing here writes anything. It reads the register and says what it
   thinks; moving an ad is still Builder actions D and E, which is where the
   numbering lives.
   ========================================================================== */

import { LEADS_FOR_BEST, MIN_LEADS, SCORE_AFTER_DAYS, diagnose } from "./diagnose.js";
import { addDays, todayIso } from "./daterange.js";
import { standingOf } from "./lifetime.js";

/* Long enough for a creative to have been given a fair run. Five days rather
   than seven: Meta's learning phase is usually done inside that, and waiting
   a week to look at an ad spending daily is its own kind of expensive. */
export const MIN_DAYS = 5;

/* How busy an ad set has to be before one of its ads producing nothing means
   anything. Below this the set is simply quiet and no ad in it is failing. */
export const PEER_DELIVERING = 25;

/* Starvation is judged on SHARE, with days only as a floor.

   The first version waited a fortnight before saying anything, which let
   AD083 sit at one lead for six days with nothing said about it. Share is the
   better signal and it works far sooner: an ad taking under 2% of what its
   set took is not being served, and five days is long enough to see that.
   AD083 is 0.2% of AS006, AD084 1.7%, AD042 1.1% — while AD045 sits at 9.7%
   and AD046 at 72%.

   A caveat worth knowing before this bar is trusted blindly: 2% is a fixed
   number, and an even split across N live ads is 100/N per cent. With the
   five to eight live ads these sets carry, an even share is 12-20% and 2% is
   plainly starved. Past about thirty live ads in one set, 2% would BE the
   even share and this would start accusing ads of doing their job. */
export const STARVED_DAYS = 5;
export const MAX_STARVED_SHARE = 0.02;

/* NO OR LOW SPEND — the budget question, which is not the creative question.

   Inside one ad set Meta decides who gets served, and it does not share out
   evenly: AS009 put 3,834 behind AD067 and two rupees behind AD070. Those
   two rupees say nothing whatever about AD070's creative, and the screen
   filed it beside ads that had spent thousands and failed — so the only
   decision it offered was Graveyard, which throws away an untested creative
   and teaches you nothing.

   An ad belongs here when its own spend is under 30% of an EQUAL SHARE of
   its set's budget. Equal share rather than a flat rupee figure, because a
   set of three and a set of thirty are not comparable and the number that
   matters is how an ad was treated next to its siblings — 500 is generous
   in one set and nothing in another.

   The decision here is a different one: give it its own set with real
   budget, or switch it off knowing you never tested it. */
export const LOW_SPEND_SHARE = 0.3;

/* How long an ad has to have existed before "it was never funded" is a
   finding rather than a stopwatch running.

   AD116 was created in the morning and by the afternoon the screen was
   telling its owner it had never been given a budget. It had three rupees of
   a set that had spent twenty-three, which is under a third of an even share
   and therefore true — and completely useless, because Meta had not finished
   deciding who to serve yet. A verdict you can trigger by looking at the
   screen too soon is not a verdict.

   The same five days the rest of this file waits for evidence. */
export const FUNDING_DAYS = MIN_DAYS;

/* And how much the SET has to have spent before an even share of it means
   anything at all.

   An even share of twenty-three rupees across two ads is eleven-fifty, and
   30% of that is three. Any arithmetic works on numbers that small; none of
   it is a measurement. Below this the set has not distributed a budget, it
   has barely started spending one, and nothing in it can have been starved.

   A thousand rupees is roughly one paid lead on this account — the smallest
   sum where "who got the money" is a real question. */
export const MIN_SET_SPEND = 1000;

/* A NEW AD IS LEFT ALONE FOR ITS FIRST WEEK.

   AD134, AD135 and AD138 were posted in the morning and sat in Poor by the
   afternoon — "live but no leads" beside a set that had taken 364 in a
   fortnight. True, and no use: a creative needs a week to be experimented
   with before any verdict on it means anything, good or bad. So until an ad
   is seven days old it is filed as new — not Best, not Poor, not unfunded —
   and nothing is suggested for it. Counted from the day it was made, so an
   ad made on the 15th is judged from the 22nd.

   The same week the score waits for — one number, kept in diagnose.js beside
   the gate it opens, so this screen and the score column cannot disagree
   about when an ad stops being new. */
export const NEW_AD_DAYS = SCORE_AFTER_DAYS;

export const OUTCOMES = {
  promoted: { key: "promoted", tone: "good", label: "Already in a Winner set" },
  retired: { key: "retired", tone: "idle", label: "Already retired" },
  parked: { key: "parked", tone: "ok", label: "Given a set of its own" },
  decided: { key: "decided", tone: "idle", label: "Decided" },
  promote: { key: "promote", tone: "good", label: "Move to Winner" },
  retire: { key: "retire", tone: "bad", label: "Move to Graveyard" },
  silent: { key: "silent", tone: "bad", label: "Live but no opt-ins" },
  starved: { key: "starved", tone: "bad", label: "Barely delivering" },
  lowspend: { key: "lowspend", tone: "idle", label: "Never given a budget" },
  hold: { key: "hold", tone: "ok", label: "Leave it running" },
  wait: { key: "wait", tone: "idle", label: "Too early" },
  fresh: { key: "fresh", tone: "idle", label: "New — first 7 days" },
  off: { key: "off", tone: "idle", label: "Switched off" },
};

/* ==========================================================================
   THE WINNER RULE, WRITTEN DOWN

   Three of these four are already guaranteed by the score: 80 and over
   cannot happen under ten leads, nor at a CPL dearer than the account's, nor
   on fewer than three sales — see diagnose.js. Measured on the real register
   all seven of the account's 80+ ads pass every condition here, so on today's
   data this rule promotes exactly who the score promotes.

   It is written down anyway, and that is the point of it. The score is a
   measurement and it will be tuned again; "what this business is willing to
   scale" is a decision, and a decision that lives only as a side effect of a
   measurement is one nobody can find when the measurement changes. If a
   future change to the score lets something through, it stops here and says
   which condition it failed.

   ROAS is the one condition the score does not already imply. It is the
   number the account scales on, so it is named rather than assumed.
   ========================================================================== */
/* Ten LEADS, which is the bar the score already sets for 80+ — not the
   twelve OPT-INS that gate a score existing at all. The two are different
   counts of different things and mixing them held AD120, a ten-lead Winner,
   out of its own column. */
export function notWinnerBecause(fig, account, { minLeads = LEADS_FOR_BEST, recentLeads = null, period = "the dates picked" } = {}) {
  const money = (n) => `₹${Math.round(n).toLocaleString("en-IN")}`;
  /* RECENT EVIDENCE, BEFORE ANY OF THE LIFETIME ONES.

     A score is a reading of everything an ad has ever done; promoting it is
     a decision about the next rupee. AD120 scores 82 on ten lifetime leads
     and three sales, and took two leads in the last seven days — the score
     is right and promoting it on that week is not.

     Checked first because it is the one that is about NOW, and because
     saying "2 leads in the dates picked" is a more useful sentence than
     anything that follows. On All time this is the same count as the
     lifetime one and the rule costs nothing, which is why All time can stay
     the default. */
  if (recentLeads != null && recentLeads < minLeads) {
    return `${recentLeads} lead${recentLeads === 1 ? "" : "s"} in ${period} — too little to promote on, whatever the score says`;
  }
  if (!fig || !account) return null;
  if ((fig.leads || 0) < minLeads) return `${fig.leads || 0} of ${minLeads} leads to scale on`;
  if (account.cpl != null && fig.cpl != null && fig.cpl > account.cpl) {
    return `CPL ${money(fig.cpl)} is above the account's ${money(account.cpl)}`;
  }
  // Higher is better, so a figure BELOW the account's is the worse one.
  if (account.roas != null && fig.roas != null && fig.roas < account.roas) {
    return `ROAS ${fig.roas.toFixed(2)} is under the account's ${account.roas.toFixed(2)}`;
  }
  return null;
}

const isWinner = (adset) => adset?.type === "Winner";
const isGraveyard = (adset) => adset?.type === "Graveyard";
const isRetest = (adset) => adset?.type === "Retest";

/* A set you promote OUT of. Winner and Graveyard sets are destinations, so an
   ad already sitting in one is not a candidate to be moved again.

   A Retest set is NOT excluded, and that is the whole point of it. Winner and
   Graveyard are verdicts and an ad in one is finished being judged; a Retest
   set exists precisely so the ads in it can finally be judged, on spend they
   were never given. Leaving them out would park a creative somewhere the
   screen cannot see it and quietly lose it — which is the thing this was
   built to stop. */
export function isSourceAdset(adset) {
  return !!adset && !isWinner(adset) && !isGraveyard(adset);
}

/* Every copy of this ad, and the set each one landed in. Two links are
   followed because the register has been filled from two directions: ads
   built here carry sourceAdId, ads reconstructed from their Meta names carry
   only the (D56) marker parsed into duplicateOf. */
export function copiesOf(ad, data) {
  const bySet = new Map(data.adsets.map((s) => [s.id, s]));
  return data.ads
    .filter((o) => o.id !== ad.id && (o.sourceAdId === ad.id || (o.duplicateOf || []).includes(ad.number)))
    .map((o) => ({ ad: o, adset: bySet.get(o.adsetId) }))
    .filter((c) => c.adset);
}

/* WHICH OF THESE ADS HAS ALREADY BEEN COPIED INTO THAT SET.

   A second copy of the same creative into the same ad set is two ads
   competing for one budget with the same picture, and afterwards the
   register cannot tell you which of them you meant. Worth saying before the
   Save — and only saying, because a deliberate repeat is a real thing.

   Found by either link the register keeps: the copy's sourceAdId, or its
   duplicateOf carrying the source's number. */
export function alreadyCopiedInto(sourceAds, adsetId, data) {
  if (!adsetId || !sourceAds?.length) return [];
  const set = (data?.adsets || []).find((s) => s.id === adsetId) || null;
  const out = [];
  sourceAds.forEach((ad) => {
    if (!ad) return;
    copiesOf(ad, data).forEach((c) => {
      if (c.adset?.id !== adsetId) return;
      out.push({ source: ad.number, copy: c.ad.number, setNumber: set?.number || "that set" });
    });
  });
  return out;
}

/* WHAT HAS BEEN MOVED, MOST RECENT FIRST.

   The register already knows: every copy carries the ad it came from, the
   set it landed in and the day it was made. It was only ever readable one
   rung at a time, so "what did I do last week" meant clicking through the
   funnel and remembering.

   Undated copies sort last rather than being dropped — an ad imported from
   before the app kept dates is still a move that happened. */
export function movedRecently(data, limit = 12) {
  const bySet = new Map((data?.adsets || []).map((s) => [s.id, s]));
  const byId = new Map((data?.ads || []).map((a) => [a.id, a]));
  const byNumber = new Map((data?.ads || []).map((a) => [String(a.number).toUpperCase(), a]));
  return (data?.ads || [])
    .filter((a) => a.sourceAdId || (a.duplicateOf || []).length)
    .map((a) => {
      const from = a.sourceAdId ? byId.get(a.sourceAdId) : byNumber.get(String((a.duplicateOf || [])[0] || "").toUpperCase());
      const set = bySet.get(a.adsetId) || null;
      return {
        ad: a,
        from: from || null,
        fromNumber: from?.number || (a.duplicateOf || [])[0] || null,
        adset: set,
        /* The set's own type rather than the ladder's lane word: laneOf lives
           in ladder.js, which imports this file, and reaching back for it
           would close the circle. The caller can read a type. */
        setType: set?.type || null,
        on: a.createdAt ? String(a.createdAt).slice(0, 10) : null,
      };
    })
    .sort((x, y) => {
      if (!x.on && !y.on) return String(y.ad.number).localeCompare(String(x.ad.number));
      if (!x.on) return 1;
      if (!y.on) return -1;
      return x.on < y.on ? 1 : x.on > y.on ? -1 : String(y.ad.number).localeCompare(String(x.ad.number));
    })
    .slice(0, limit || undefined);
}

export function daysRunning(stats, today = todayIso()) {
  if (!stats?.first) return null;
  let n = 0;
  // Counting forward beats subtracting timestamps: no timezone, no drift, and
  // it stops rather than running away if the data holds a future date.
  for (let d = stats.first; d <= today && n < 400; d = addDays(d, 1)) n += 1;
  return n;
}

/* When Meta made this ad, if anyone knows.

   Meta's date first; the register's createdAt stands in when Meta has not
   answered — that one is the day the NUMBER was issued here, which is close
   enough to place an ad in a week and is the only date the app has for
   anything built before the Meta sync existed. Null when neither knows, and
   null means every rule below leaves the ad alone rather than guessing. */
export function createdOf(ad, adFacts) {
  const fact = adFacts?.[String(ad?.number || "").toUpperCase()];
  if (fact?.created) return fact.created;
  return ad?.createdAt ? String(ad.createdAt).slice(0, 10) : null;
}

// Counted forward like daysRunning, and for the same reasons: no timezone,
// no drift, and it stops rather than running away on a future date.
export function ageInDays(born, today = todayIso()) {
  if (!born || born > today) return null;
  let n = 0;
  for (let d = born; d <= today && n < 400; d = addDays(d, 1)) n += 1;
  return n;
}

/* Whether an ad is still inside its first week, and how to say so. Null when
   it is not — or when nobody knows when it was made, which leaves the ad to
   the rules rather than excusing it on a guess. ageInDays counts the day it
   was made as day one, so a week has passed once that count is past seven. */
export function newAd(born, today = todayIso(), newDays = NEW_AD_DAYS) {
  const age = ageInDays(born, today);
  if (age == null || age > newDays) return null;
  const since = age - 1;
  const left = newDays - since;
  return {
    age: since,
    left,
    why: `made ${since === 0 ? "today" : `${since} day${since === 1 ? "" : "s"} ago`} — judged after ${newDays} days, ${left} to go`,
  };
}

/*
  Returns one row per ad in a source ad set, with what to do about it.
  `decisions` is the user's own record — { adId: { decision, at } } — so an ad
  they have looked at and chosen to keep stops asking again.
*/
export function movePlan(
  data,
  leadAgg,
  {
    today = todayIso(),
    minLeads = MIN_LEADS,
    minDays = MIN_DAYS,
    fundingDays = FUNDING_DAYS,
    minSetSpend = MIN_SET_SPEND,
    adFacts = null,
    starvedDays = STARVED_DAYS,
    maxStarvedShare = MAX_STARVED_SHARE,
    peerDelivering = PEER_DELIVERING,
    lowSpendShare = LOW_SPEND_SHARE,
    newDays = NEW_AD_DAYS,
    spendRows = null,
    decisions = {},
    standing = null,
    /* The account's own CPL and ROAS, and each ad's, over its whole life —
       what the Winner rule is measured against and what the card prints. */
    account = null,
    figuresOf = null,
    // What the date filter is called on screen, for the reason a card prints.
    periodLabel = "the dates picked",
  } = {}
) {
  const bySet = new Map(data.adsets.map((s) => [s.id, s]));

  /* Spend per ad and per set, from the same rows the board reads. Null when
     spend is not recorded at ad level — a sheet-fed document stops at the ad
     set — and then no ad is filed here rather than guessed at. */
  const money = (() => {
    if (!spendRows) return null;
    const byNumber = new Map(data.ads.map((a) => [String(a.number).toUpperCase(), a]));
    const byAd = new Map();
    const bySetTotal = new Map();
    const liveInSet = new Map();
    data.ads.forEach((a) => {
      if (a.status !== "Active") return;
      liveInSet.set(a.adsetId, (liveInSet.get(a.adsetId) || 0) + 1);
    });
    spendRows.forEach((r) => {
      const amount = Number(r.spend) || 0;
      if (!amount || !r.adNumber) return;
      const ad = byNumber.get(String(r.adNumber).toUpperCase());
      if (!ad) return;
      byAd.set(ad.id, (byAd.get(ad.id) || 0) + amount);
      bySetTotal.set(ad.adsetId, (bySetTotal.get(ad.adsetId) || 0) + amount);
    });
    return { byAd, bySetTotal, liveInSet };
  })();

  return data.ads
    .filter((ad) => isSourceAdset(bySet.get(ad.adsetId)))
    .map((ad) => {
      const adset = bySet.get(ad.adsetId);
      const stats = leadAgg?.byAd?.get(ad.id) || null;
      const peer = leadAgg?.byAdset?.get(ad.adsetId) || null;
      const copies = copiesOf(ad, data);
      const promotedTo = copies.find((c) => isWinner(c.adset));
      const retiredTo = copies.find((c) => isGraveyard(c.adset));
      const parkedTo = copies.find((c) => isRetest(c.adset));
      const days = daysRunning(stats, today);
      const leads = stats?.leads || 0;
      /* The same verdict the score on the card prints — whole history, own
         set — when the screen hands one over. Without it (a caller with only
         an aggregate) the same function judges on what it was given. */
      const standingNow = standing ? standing(ad) : standingOf(diagnose(stats, peer, { minLeads }));
      const verdict = standingNow.verdict;

      const born = createdOf(ad, adFacts);
      const row = { ad, adset, stats, peer, copies, promotedTo, retiredTo, parkedTo, days, born, verdict, standing: standingNow, decision: decisions[ad.id] || null, figures: figuresOf ? figuresOf(ad) : null, account };

      if (promotedTo) return { ...row, outcome: OUTCOMES.promoted, why: `copied to ${promotedTo.adset.number} as ${promotedTo.ad.number}` };
      if (retiredTo) return { ...row, outcome: OUTCOMES.retired, why: `copied to ${retiredTo.adset.number} as ${retiredTo.ad.number}` };
      /* Said after promote and retire and before everything else. This ad
         has had its answer — it is being tested elsewhere — and without this
         it would keep its old verdict and sit in the No or low spend box for
         good, because the thing that put it there (no spend) is exactly what
         moving it was meant to fix and cannot fix HERE. */
      if (parkedTo) return { ...row, outcome: OUTCOMES.parked, why: `copied to ${parkedTo.adset.number} as ${parkedTo.ad.number}` };
      if (row.decision) return { ...row, outcome: OUTCOMES.decided, why: row.decision.note || "you decided to leave this one" };

      /* SWITCHED OFF IS NOT A DECISION TO MAKE.

         An ad that is already off is not a job for Best or Poor. The
         Dashboard's lists never held one, and Moves put AD089 in Move to
         Graveyard while it was already switched off. It is filed with the
         settled ads instead. "Not started" is not off; it has not begun. */
      if (ad.status && ad.status !== "Active" && ad.status !== "Not started") {
        return {
          ...row,
          outcome: OUTCOMES.off,
          why: standingNow.score != null ? `switched off · score ${standingNow.score}` : "switched off",
        };
      }

      /* Before every verdict below — Best, Poor, silent, starved, unfunded —
         because in its first week an ad has not had the time any of them
         need. See NEW_AD_DAYS. */
      const young = newAd(born, today, newDays);
      if (young) return { ...row, outcome: OUTCOMES.fresh, why: young.why };

      /* Switched on, and producing nothing, in a set that is busy.

         This is not "too early" and it was being filed as such — six ads in
         AS009 sat in the same bucket as ads launched yesterday while their
         two siblings took 335 leads between them over twenty days.

         What it is NOT is proof of a bad creative: an ad added to the set
         last night would look identical, and the register cannot date an ad
         it has no leads for. So the verdict says what is certainly true —
         it is live and it has produced nothing while the set around it
         produced plenty — and leaves the diagnosis to Ads Manager, where
         delivery, budget and link can actually be seen. */
      /* Asked BEFORE "live but no leads" and before "barely delivering",
         because it explains both of those and neither explains it. An ad
         with no leads on two rupees is not a silent ad, it is an unfunded
         one, and the two want opposite actions. */
      const spent = money ? money.byAd.get(ad.id) || 0 : null;
      const setSpend = money ? money.bySetTotal.get(ad.adsetId) || 0 : 0;
      const liveAds = money ? money.liveInSet.get(ad.adsetId) || 1 : 1;
      const fairShare = setSpend / Math.max(1, liveAds);
      /* How old the ad is, from Meta rather than from its leads. daysRunning
         answers with null for an ad that has none, which is exactly the ad
         this rule is about — so until the created date arrived there was no
         way to tell "never funded" from "made this morning". */
      const age = ageInDays(born, today);
      const tooNew = age != null && age < fundingDays;
      if (
        money &&
        ad.status === "Active" &&
        setSpend >= minSetSpend &&
        liveAds > 1 &&
        !tooNew &&
        spent < fairShare * lowSpendShare
      ) {
        /* Two rupees against a nine-thousand-rupee share rounds to zero, and
           a bare "0%" reads as a broken figure rather than a measurement. */
        const raw = fairShare ? (spent / fairShare) * 100 : 0;
        const pctOfFair = raw > 0 && raw < 1 ? "under 1" : String(Math.round(raw));
        return {
          ...row,
          spent,
          fairShare,
          outcome: OUTCOMES.lowspend,
          why:
            "spent " + Math.round(spent) + " of the " + Math.round(setSpend) + " " + adset.number +
            " took — " + pctOfFair + "% of an even share across its " + liveAds + " live ads",
        };
      }

      const peerDays = daysRunning(peer, today);
      if (ad.status === "Active" && leads === 0 && peer && peer.leads >= peerDelivering && peerDays >= minDays) {
        return {
          ...row,
          outcome: OUTCOMES.silent,
          why: `${adset.number} took ${peer.leads} opt-ins in ${peerDays} days and none of them came from this ad`,
        };
      }

      /* Barely being served: live for a few days and taking a sliver of what
         its set takes.

         The lead count stays in the condition on purpose. Without it an ad
         with plenty of leads and a small share would land here too — and that
         ad is the opposite case. A creative converting well on 1% of the
         traffic does not want retiring, it wants more budget, and filing it
         under "poor" would be the most expensive mistake this screen could
         make. So this covers only ads there is not yet enough of to judge on
         conversion AND that are not being given the chance to produce any. */
      const share = peer?.leads ? leads / peer.leads : null;
      if (
        ad.status === "Active" &&
        days != null &&
        days >= starvedDays &&
        leads < minLeads &&
        peer &&
        peer.leads >= peerDelivering &&
        share != null &&
        share < maxStarvedShare
      ) {
        return {
          ...row,
          share,
          outcome: OUTCOMES.starved,
          why: `${leads} opt-in${leads === 1 ? "" : "s"} in ${days} days — ${(share * 100).toFixed(1)}% of the ${peer.leads} ${adset.number} took`,
        };
      }

      /* THE DECISION IS THE SCORE.

         Promote on 80 or more on payments, retire under 40, leave the rest.
         It used to be a separate verdict with its own five-day gate, and an
         ad could score 95 on Ads Data while this screen called it too early
         to judge. No score yet is the only reason left to wait. */
      const { tier } = standingNow;
      if (tier === "unscored") {
        return {
          ...row,
          outcome: OUTCOMES.wait,
          why: leads ? `${leads}/${minLeads} opt-ins — not enough to score yet` : "no opt-ins yet",
        };
      }
      const evidence = `${verdict.note} · score ${standingNow.score}`;
      if (tier === "best") {
        /* Scoring 80 is not the same as being worth more money behind it —
           see notWinnerBecause. An ad stopped here is not poor; it is
           working and not yet ready to scale, which is what KEEP is for. */
        const blocked = notWinnerBecause(row.figures, account, { recentLeads: stats?.paid || 0, period: periodLabel });
        if (blocked) return { ...row, outcome: OUTCOMES.hold, why: `${evidence} · not to scale yet: ${blocked}` };
        return { ...row, outcome: OUTCOMES.promote, why: evidence };
      }
      if (tier === "poor") return { ...row, outcome: OUTCOMES.retire, why: evidence };
      return { ...row, outcome: OUTCOMES.hold, why: evidence };
    });
}

// Act-on-me first, then the ones still gathering evidence, then the settled
// ones — so the top of the screen is always the part that needs a decision.
const ORDER = ["promote", "silent", "starved", "lowspend", "retire", "hold", "fresh", "wait", "off", "decided", "promoted", "retired", "parked"];

export function sortMoves(rows) {
  return [...rows].sort(
    (a, b) =>
      ORDER.indexOf(a.outcome.key) - ORDER.indexOf(b.outcome.key) ||
      (b.stats?.paid || 0) - (a.stats?.paid || 0) ||
      a.ad.number.localeCompare(b.ad.number)
  );
}

/* Best first among the winners, worst first among the losers — so the top of
   each column is the one to act on. Ranked by how far the ad sits from its
   own set's average rather than by raw payments: an ad with 50 sales in a
   busy set may be doing less remarkable work than one with 7 in a quiet one,
   and it is the remarkableness that earns a promotion. */
export function byDistanceFromPeers(rows, direction) {
  const at = (r) => (r.verdict?.ratio == null ? 1 : r.verdict.ratio);
  return [...rows].sort((a, b) => (direction === "best" ? at(b) - at(a) : at(a) - at(b)));
}

export const isSettled = (row) => ["promoted", "retired", "parked", "decided", "off"].includes(row.outcome.key);

export function moveCounts(rows) {
  const counts = {};
  rows.forEach((r) => {
    counts[r.outcome.key] = (counts[r.outcome.key] || 0) + 1;
  });
  return counts;
}
