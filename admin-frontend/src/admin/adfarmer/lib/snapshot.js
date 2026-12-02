/* ==========================================================================
   THE ACCOUNT, IN ONE PLACE

   Everything the assistant's advice is worked out from (see advisor.js): the
   month so far and its pace, the last 7 days against the 7 before, and every
   live or recent ad and ad set with its score. Built from the same buckets
   and the same verdicts every page draws — aggregate, aggregateSpend,
   adVerdict, setVerdict, codeRollup — so the advice and the pages can never
   disagree.

   Figures only: a lead is a count here, never a person. An ad that has
   neither spent nor brought an opt-in in the last 60 days and is not live is
   left out.
   ========================================================================== */

import { adVerdict, setVerdict, wholeHistory } from "./lifetime.js";
import { addDays, countDays, endOfMonth, startOfMonth, todayIso } from "./daterange.js";
import { aggregate, conversionIso, filterByDate } from "./leads.js";
import { roasFrom } from "./roas.js";
import { aggregateSpend, filterSpendByDate } from "./spend.js";
import { targetState } from "./board.js";
import { codeRollup } from "./rollup.js";
import { createdOf } from "./moves.js";
import { kindLabel } from "./model.js";
import { isFilled } from "./score.js";
import { KILL_CPL } from "./diagnose.js";
import { LADDER_RULES } from "./ladder.js";

// Ads left out when they have been quiet this long and are not live.
export const QUIET_DAYS = 60;
export const DAILY_DAYS = 30;
export const MAX_ADS = 150;

const round = (n) => (n == null || !Number.isFinite(n) ? null : Math.round(n));

// One bucket pair as the four numbers every question turns on.
function figures(leadBucket, spendBucket) {
  const spend = round(spendBucket?.spend || 0);
  const leads = leadBucket?.paid || 0;
  return {
    spend,
    optIns: leadBucket?.leads || 0,
    leads,
    cpl: leads ? round(spend / leads) : null,
    sales: leadBucket?.converted || 0,
    // Programme revenue: the Paid amounts coaches recorded on those sales.
    // A sale with none recorded counts ₹0 and is counted in salesMissing.
    salesValue: round(leadBucket?.hcRevenue || 0),
    salesMissing: leadBucket?.hcMissing || 0,
    // The ₹199s and the programme money the coaches recorded - what ROAS is worked out from (lib/roas.js).
    tripwire: round(leadBucket?.revenue || 0),
    programme: round(leadBucket?.backend || 0),
  };
}

// Only the figures that say something: an empty period is left as null.
const worth = (f) => (f.spend || f.optIns || f.sales ? f : null);

function windowAgg(leadRows, spendRows, data, from, to) {
  return {
    from,
    to,
    leads: aggregate(filterByDate(leadRows, from, to).rows, data),
    spend: aggregateSpend(filterSpendByDate(spendRows, from, to), data),
  };
}

const totalsOf = (w) => ({ from: w.from, to: w.to, ...figures(w.leads.totals, w.spend.totals) });

/* The day-by-day series for a span of dates. It used to take a day count
   back from today, which is the only shape the thirty-day chart needed;
   a chosen range has both ends and neither of them need be today. */
function dailySeries(leadRows, spendRows, from, to) {
  const byDay = new Map();
  // iso as well as the short label: without the year nothing downstream
  // can work out which day of the week a row was.
  for (let d = from; d <= to; d = addDays(d, 1)) byDay.set(d, { iso: d, d: d.slice(5), spend: 0, optIns: 0, leads: 0, sales: 0, salesL1: 0, salesL2: 0, salesL12: 0, salesValue: 0, salesValueL1: 0, tripwire: 0, programme: 0, programmeL1: 0, programmeL2: 0, programmeL12: 0 });
  /* A SALE ON THE DAY IT WAS MADE, THE SAME AS EVERYWHERE ELSE.

     This counted a sale on the day its OPT-IN came in, and dropped convOnly
     rows — the ones carrying a sale in from an earlier opt-in. The tiles
     above this chart do not: they come through filterByDate and aggregate,
     which date a conversion by the conversion. So one screen held both
     answers, and a week's bars would not add up to the week's tile.

     There is a real argument for the old way — crediting a sale back to the
     day whose spend bought the opt-in makes a day's ROAS a cohort figure,
     "what did Monday's money eventually return", which is the better
     question about an ad. But it has to be the same question everywhere,
     and every other screen answers the calendar one. A daily ROAS is now
     what was sold that day over what was spent that day.

     Each row is placed on its own terms: the opt-in on the day it arrived,
     the sale on the day it landed. */
  leadRows.forEach((r) => {
    if (r.iso && !r.convOnly) {
      const day = byDay.get(String(r.iso).slice(0, 10));
      if (day) {
        day.optIns += 1;
        if (r.paid) {
          day.leads += 1;
          day.tripwire += Number(r.amount) || 0;
        }
      }
    }
    if (r.converted) {
      // No readable conversion date: it rides on its lead's day, the same
      // fallback filterByDate makes.
      const when = conversionIso(r) || r.iso;
      const day = when && byDay.get(String(when).slice(0, 10));
      if (day) {
        day.sales += 1;
        // What the coach typed as paid, on the day the sale landed; ₹0 when none was.
        const typed = Number(r.paidAmount) || 0;
        day.programme += typed;
        day.salesValue += typed;
        // L1 · L2 · L1 & L2 ("l12") are separate groups; the plain total above counts every sale once.
        if (r.level === "l1") { day.programmeL1 += typed; day.salesValueL1 += typed; }
        else if (r.level === "l2") day.programmeL2 += typed;
        else if (r.level === "l12") day.programmeL12 += typed;
        // Which consult level, alongside the plain total — see
        // normalizeLevel in lib/leads.js. Blank for a lead with no level
        // recorded, so it counts in the total and in neither tier.
        if (r.level === "l1") day.salesL1 += 1;
        else if (r.level === "l2") day.salesL2 += 1;
        else if (r.level === "l12") day.salesL12 += 1;
      }
    }
  });
  spendRows.forEach((r) => {
    const day = r.iso && byDay.get(String(r.iso).slice(0, 10));
    if (day) day.spend += Number(r.spend) || 0;
  });
  return [...byDay.values()].map((d) => ({ ...d, spend: round(d.spend) }));
}

function verdictOf(v) {
  if (!v) return null;
  return {
    score: v.score != null ? round(v.score) : null,
    word: v.label || null,
    filled: isFilled(v),
    off: !!v.off || undefined,
    killLine: !!v.killed || undefined,
    note: v.note || undefined,
  };
}

function rollup(data, kind, w) {
  return codeRollup(data, kind, w.leads, w.spend)
    .filter((r) => r.spend || r.leads)
    .map((r) => ({
      code: r.short || r.code || r.key,
      label: r.label,
      ads: r.ads,
      live: r.live,
      spend: round(r.spend),
      optIns: r.leads,
      leads: r.paid,
      cpl: r.paid ? round(r.spend / r.paid) : null,
      sales: r.converted,
      /* Whether this row is a code somebody actually set, as against the
         fallback bucket codeRollup files an uncoded ad into — see NOTHING TO
         GROUP BY in lib/cockpit.js's creative(), which reads this to tell an
         empty shelf apart from a real answer. */
      coded: Boolean(r.code),
    }));
}

/*
  ctx: { data, leadRows, spendRows, today, adFacts? } — the assistant's own.
*/
export function buildSnapshot(ctx) {
  const data = ctx?.data || { ads: [], adsets: [], campaigns: [] };
  const leadRows = ctx?.leadRows || [];
  const spendRows = ctx?.spendRows || [];
  const today = ctx?.today || todayIso();

  /* ==========================================================================
     THE WINDOW SOMEBODY PICKED, BESIDE THE THREE THAT ARE ALWAYS HERE.

     Every figure on the Dashboard is keyed to a window name — last7 against
     prev7, last14 against prev14 — and the 7d/14d/30d switch chooses which
     name to read. That is three answers to "how is the account doing", and
     the question is often about a fourth: this month, last month, the
     fortnight of a launch.

     So a chosen range is a window like any other, computed here and read by
     the same name everywhere: `pick`, against `prevPick`. The three fixed
     ones stay exactly as they were, because they are cheap, they are what
     the switch offers, and Insights builds its own snapshot off last7 and
     must not start meaning something else because somebody moved a date on
     another screen.

     PREVPICK IS THE SAME LENGTH, ENDING THE DAY BEFORE. A comparison
     against a window of a different size is not a comparison, and the
     arrows on the tiles are the whole reason the previous window exists:
     twelve days against seven would read as a collapse in spend every time.

     With no range given it is the week, so `pick` is always a window worth
     reading and no caller has to check whether one was chosen. */
  const pickTo = ctx?.to || today;
  const pickFrom = ctx?.from || addDays(pickTo, -6);
  const pickDays = Math.max(1, countDays(pickFrom, pickTo) || 1);
  const pick = windowAgg(leadRows, spendRows, data, pickFrom, pickTo);
  const prevPickTo = addDays(pickFrom, -1);
  const prevPick = windowAgg(leadRows, spendRows, data, addDays(prevPickTo, -(pickDays - 1)), prevPickTo);

  const last7 = windowAgg(leadRows, spendRows, data, addDays(today, -6), today);
  const prev7 = windowAgg(leadRows, spendRows, data, addDays(today, -13), addDays(today, -7));
  const last14 = windowAgg(leadRows, spendRows, data, addDays(today, -13), today);
  const last30 = windowAgg(leadRows, spendRows, data, addDays(today, -29), today);
  /* The fortnight and the month each get the one before them, the same way
     the week does. Without these the Dashboard's tiles showed a figure and
     no change at all on 14d and 30d — correct, since inventing a
     comparison is worse, but only because the comparison was missing. */
  const prev14 = windowAgg(leadRows, spendRows, data, addDays(today, -27), addDays(today, -14));
  const prev30 = windowAgg(leadRows, spendRows, data, addDays(today, -59), addDays(today, -30));
  const quiet = windowAgg(leadRows, spendRows, data, addDays(today, -(QUIET_DAYS - 1)), today);
  const monthFrom = startOfMonth(today);
  const month = windowAgg(leadRows, spendRows, data, monthFrom, today);
  const yesterday = windowAgg(leadRows, spendRows, data, addDays(today, -1), addDays(today, -1));
  const todayOnly = windowAgg(leadRows, spendRows, data, today, today);
  /* WHAT A SINGLE DAY IS READ AGAINST.

     Asked "why is my CPL high from yesterday", the advisor answered on the
     week, because the week was the only comparison it had. A day needs two
     of them and neither on its own will do: the same weekday a week before,
     because a Tuesday is not a Saturday, and the seven days before it,
     because one day against one day is two small numbers and the difference
     between them is mostly weather. */
  const weekBefore = windowAgg(leadRows, spendRows, data, addDays(today, -8), addDays(today, -8));
  const runUp = windowAgg(leadRows, spendRows, data, addDays(today, -8), addDays(today, -2));

  const whole = wholeHistory(leadRows, spendRows, data, null, today);
  const numberOf = (list, id) => list?.find((x) => x.id === id)?.number || null;

  // The month: so far, the pace, and every target set on the Dashboard.
  const monthTotals = figures(month.leads.totals, month.spend.totals);
  const daysGone = countDays(monthFrom, today) || 1;
  const daysInMonth = countDays(monthFrom, endOfMonth(today)) || 30;
  // Today is still running, so the pace is read on the days already closed.
  const closedDays = Math.max(1, daysGone - 1);
  const todayLeads = todayOnly.leads.totals.paid || 0;
  const pace = (monthTotals.leads - todayLeads) / closedDays;
  /* THE MONTH IN WEEKS.

     A ring says 581 of 1,500 and nothing about how that got there. Four
     weeks of 150 and one of 130 is a month going wrong; 580 in the first
     fortnight is a month already won. The figure is the same either way, so
     the ring alone cannot be read for whether a week was made.

     Weeks here are the first seven days of the month, the next seven, and so
     on — not Monday to Sunday. "Week 1" has to mean the same thing on the
     Dashboard as it does when somebody says it out loud about a month, and
     a calendar week that began in September is not week one of October.

     The last one is short or long as the month leaves it: a 31-day month
     ends with ten days in its fourth week, and splitting that into a fifth
     week of three would invite reading a part-week as a failed one. Each
     week's share of the target is its share of the DAYS, so a ten-day week
     is asked for ten days' worth.

     Counted off the month's own rows, not off snap.daily — that series is
     thirty days ending today, which on the 31st would be missing the 1st. */
  const monthDays = [];
  for (let d = monthFrom; d <= endOfMonth(today); d = addDays(d, 1)) monthDays.push(d);
  const weeks = [];
  for (let start = 0; start < monthDays.length; start += 7) {
    // The last whole week swallows a remainder of fewer than seven days.
    const rest = monthDays.length - start;
    const span = rest < 14 ? rest : 7;
    const from = monthDays[start];
    const to = monthDays[start + span - 1];
    const { rows } = filterByDate(leadRows, from, to);
    const totals = aggregate(rows, data).totals;
    weeks.push({
      n: weeks.length + 1,
      from,
      to,
      days: span,
      leads: totals.paid || 0,
      optIns: totals.leads || 0,
      sales: totals.converted || 0,
      // Over when the month has moved past it; the one holding today is live.
      done: to < today,
      now: from <= today && today <= to,
    });
    if (span !== 7) break;
  }

  const targets = (data.settings?.board?.cards || [])
    .filter((c) => c.kind === "target" && Number(c.target) > 0)
    .map((c) => {
      const t = targetState(Number(c.target), monthTotals.leads, today);
      return {
        card: c.title || c.name || "Target",
        target: t.target,
        leadsSoFar: t.paid,
        remaining: round(t.remaining),
        expectedByToday: round(t.expected),
        aheadBy: round(t.ahead),
        needPerDayFromToday: Math.round(t.needPerDay * 10) / 10,
        // What the card asks of TODAY, if it was told. Null means follow
        // the month, which is what the day strip does with it.
        dayTarget: Number(c.dayTarget) > 0 ? Number(c.dayTarget) : c.dayTarget === 0 ? 0 : null,
      };
    })
    .filter((t, i, all) => all.findIndex((o) => o.target === t.target) === i);

  const ads = (data.ads || [])
    .map((ad) => {
      const q = quiet.leads.byAd.get(ad.id);
      const qs = quiet.spend.byAd.get(ad.id);
      const live = ad.status === "Active";
      if (!live && !q?.leads && !qs?.spend) return null;
      const all = figures(whole.leads.byAd.get(ad.id), whole.spend.byAd.get(ad.id));
      let v = null;
      try {
        v = adVerdict(ad, whole);
      } catch {
        v = null;
      }
      return {
        ad: ad.number,
        set: numberOf(data.adsets, ad.adsetId),
        campaign: numberOf(data.campaigns, ad.campaignId),
        status: ad.status || null,
        created: createdOf(ad, ctx?.adFacts) || null,
        lastActive: whole.lastDay?.get(ad.id) || null,
        /* THE CATEGORY, WHICH IS NOT A FIELD ANYBODY FILLS IN — see
           PLAIN_KIND in model.js. Testimonial, Reels, Carousel, Post, or OG
           Ads for an ad with no kind at all. Carried here so the Dashboard
           can count what is running without reading the register again. */
        kind: kindLabel(ad),
        concept: ad.concept || null,
        format: ad.format || null,
        verdict: verdictOf(v),
        all: worth(all),
        pick: worth(figures(pick.leads.byAd.get(ad.id), pick.spend.byAd.get(ad.id))),
        prevPick: worth(figures(prevPick.leads.byAd.get(ad.id), prevPick.spend.byAd.get(ad.id))),
        last7: worth(figures(last7.leads.byAd.get(ad.id), last7.spend.byAd.get(ad.id))),
        prev7: worth(figures(prev7.leads.byAd.get(ad.id), prev7.spend.byAd.get(ad.id))),
        last14: worth(figures(last14.leads.byAd.get(ad.id), last14.spend.byAd.get(ad.id))),
        last30: worth(figures(last30.leads.byAd.get(ad.id), last30.spend.byAd.get(ad.id))),
        month: worth(figures(month.leads.byAd.get(ad.id), month.spend.byAd.get(ad.id))),
        // A day, and the two things it is read against — see weekBefore/runUp.
        yesterday: worth(figures(yesterday.leads.byAd.get(ad.id), yesterday.spend.byAd.get(ad.id))),
        weekBefore: worth(figures(weekBefore.leads.byAd.get(ad.id), weekBefore.spend.byAd.get(ad.id))),
        runUp: worth(figures(runUp.leads.byAd.get(ad.id), runUp.spend.byAd.get(ad.id))),
      };
    })
    .filter(Boolean)
    .sort((a, b) => (b.last14?.spend || 0) - (a.last14?.spend || 0) || (b.all?.spend || 0) - (a.all?.spend || 0))
    .slice(0, MAX_ADS);

  /* WHAT IS RUNNING, BY CATEGORY — counted off the register rather than off
     the list above, because that list is capped at MAX_ADS and sorted by
     spend. The cap is right for a table of the biggest spenders and wrong
     for a count of everything: AD027, built this morning and yet to spend a
     rupee, fell off the end of 150 and the Dashboard said 47 live creatives
     where the register holds 48. A count that quietly omits the newest ads
     is worse than no count, since the newest ads are the ones being watched.

     Each category's figures are its live ads' figures, over the three windows
     the Dashboard offers — so every number on a row is about the same ads. */
  const kinds = (() => {
    const spans = [
      ["pick", pick],
      ["last7", last7],
      ["last14", last14],
      ["last30", last30],
    ];
    const empty = () => ({ spend: 0, optIns: 0, leads: 0, sales: 0 });
    const by = new Map();
    (data.ads || [])
      .filter((ad) => ad.status === "Active")
      .forEach((ad) => {
        const kind = kindLabel(ad);
        if (!by.has(kind)) {
          by.set(kind, { kind, live: 0, sets: new Map(), ...Object.fromEntries(spans.map(([key]) => [key, empty()])) });
        }
        const row = by.get(kind);
        row.live += 1;
        /* AND WHICH SETS THEY ARE SITTING IN. The category says what the ads
           are; this says where they are, which is the question anybody asks
           next. Kept as a count per set rather than a bare list of names,
           because "AS007" and "seven of them in AS007" are different answers
           and the second is the one worth the room. */
        const set = numberOf(data.adsets, ad.adsetId);
        if (set) row.sets.set(set, (row.sets.get(set) || 0) + 1);
        spans.forEach(([key, span]) => {
          const f = figures(span.leads.byAd.get(ad.id), span.spend.byAd.get(ad.id));
          row[key].spend += f.spend;
          row[key].optIns += f.optIns;
          row[key].leads += f.leads;
          row[key].sales += f.sales;
        });
      });
    // The CPL is the category's own spend over its own leads, never a mean of
    // its ads' CPLs — which would weight a ₹200 ad like a ₹70,000 one.
    return [...by.values()].map((r) => {
      const out = {
        kind: r.kind,
        live: r.live,
        // Fullest set first: where most of this category is, is the headline.
        sets: [...r.sets.entries()]
          .map(([set, live]) => ({ set, live }))
          .sort((a, b) => b.live - a.live || a.set.localeCompare(b.set)),
      };
      spans.forEach(([key]) => {
        const f = r[key];
        out[key] = { ...f, spend: round(f.spend), cpl: f.leads ? round(f.spend / f.leads) : null };
      });
      return out;
    });
  })();

  const sets = (data.adsets || [])
    .map((set) => {
      const all = figures(whole.leads.byAdset.get(set.id), whole.spend.byAdset.get(set.id));
      if (!all.spend && !all.optIns) return null;
      const liveAds = (data.ads || []).filter((a) => a.adsetId === set.id && a.status === "Active").length;
      let v = null;
      try {
        v = setVerdict(set, whole);
      } catch {
        v = null;
      }
      return {
        set: set.number,
        name: set.name,
        type: set.type || null,
        campaign: numberOf(data.campaigns, set.campaignId),
        liveAds,
        verdict: verdictOf(v),
        all,
        pick: worth(figures(pick.leads.byAdset.get(set.id), pick.spend.byAdset.get(set.id))),
        prevPick: worth(figures(prevPick.leads.byAdset.get(set.id), prevPick.spend.byAdset.get(set.id))),
        last7: worth(figures(last7.leads.byAdset.get(set.id), last7.spend.byAdset.get(set.id))),
        prev7: worth(figures(prev7.leads.byAdset.get(set.id), prev7.spend.byAdset.get(set.id))),
        /* The Dashboard reads these by window name, so every window it offers
           has to be here. Without them the donut emptied at 14 and 30 days
           and the page silently lost a card. */
        last14: worth(figures(last14.leads.byAdset.get(set.id), last14.spend.byAdset.get(set.id))),
        last30: worth(figures(last30.leads.byAdset.get(set.id), last30.spend.byAdset.get(set.id))),
        month: worth(figures(month.leads.byAdset.get(set.id), month.spend.byAdset.get(set.id))),
      };
    })
    .filter(Boolean);

  const allTotals = figures(whole.leads.totals, whole.spend.totals);

  return {
    today,
    currency: "INR",
    legend:
      "spend in ₹; optIns = every checkout started; leads = paid ₹199 checkouts; cpl = spend ÷ leads; sales = programme purchases; salesValue = programme revenue in ₹, the sum of the Paid amount health coaches recorded on those sales (a sale with no amount recorded counts 0 and is counted in salesMissing); ROAS = salesValue ÷ spend, the ₹199 checkouts are not included. " +
      "last7 / prev7 / last14 / prev14 / last30 / prev30 / month are date windows ending today (today is still running). " +
      "pick is the range chosen on the Dashboard — from and to say which days it covers — and prevPick is the same number of days ending the day before it. " +
      "verdict = the app's score for that ad or set: " +
      "score 1–100, word, filled (12+ opt-ins and 30%+ lead rate), off (switched off, judged on how it closed), killLine (held under 40 by the ₹1,700 line). " +
      "Ads quiet for 60 days and not live are left out. created = when Meta made the ad.",
    rules: {
      killCpl: KILL_CPL,
      winnerCpl: LADDER_RULES.winCpl,
      graveyardCpl: LADDER_RULES.poorCpl,
      newAdDays: 7,
    },
    account: {
      allTime: allTotals,
      today: totalsOf(todayOnly),
      yesterday: totalsOf(yesterday),
      // The same weekday a week earlier, and the seven days leading up to
      // yesterday: what a single day is read against.
      weekBefore: totalsOf(weekBefore),
      runUp: totalsOf(runUp),
      pick: totalsOf(pick),
      prevPick: totalsOf(prevPick),
      last7: totalsOf(last7),
      prev7: totalsOf(prev7),
      last14: totalsOf(last14),
      prev14: totalsOf(prev14),
      last30: totalsOf(last30),
      prev30: totalsOf(prev30),
    },
    month: {
      from: monthFrom,
      daysGone,
      daysInMonth,
      daysLeftAfterToday: daysInMonth - daysGone,
      ...monthTotals,
      leadsToday: todayLeads,
      leadsPerClosedDay: Math.round(pace * 10) / 10,
      atThisPaceByMonthEnd: round(monthTotals.leads - todayLeads + pace * (daysInMonth - closedDays)),
      targets,
      weeks,
    },
    daily: dailySeries(leadRows, spendRows, addDays(today, -(DAILY_DAYS - 1)), today),
    /* The same series over the chosen range. A separate list rather than a
       longer "daily": the chart and the weekday panel read the END of that
       list, so a range which finished last month cannot be served by
       stretching it — the last rows would be the wrong days. */
    dailyPick: dailySeries(leadRows, spendRows, pickFrom, pickTo),
    sets,
    ads,
    // Every live ad, by category. Uncapped, unlike `ads` — see the comment there.
    kinds,
    personas: { pick: rollup(data, "persona", pick), last7: rollup(data, "persona", last7), last30: rollup(data, "persona", last30) },
    concepts: { pick: rollup(data, "concept", pick), last7: rollup(data, "concept", last7), last30: rollup(data, "concept", last30) },
    formats: { pick: rollup(data, "format", pick), last7: rollup(data, "format", last7), last30: rollup(data, "format", last30) },
    labels: {
      concepts: (data.concepts || []).map((c) => ({ code: c.code, label: c.label })),
      formats: (data.formats || []).map((f) => ({ code: f.code, label: f.label })),
      personas: (data.personas || []).map((p) => ({ code: p.code, label: p.label })),
    },
  };
}
