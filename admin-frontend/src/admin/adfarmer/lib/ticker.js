/* ==========================================================================
   TICKER

   A running strip of who is winning and who is losing right now, across the
   whole app rather than on the screen you happen to have open.

   Everything else in Animus answers a question you went looking for.
   This answers the one you did not: something changed today and you are on
   the Builder screen adding next week's creatives. The strip is ambient —
   a chip opens its ad in Ads Data, and nothing here decides anything.

   WHO IS TOP AND WHO IS POOR

   The days picked: Top brings more leads at a lower CPL than the window's
   own, Poor fewer leads at a higher one, or nothing on a lead's worth of
   spend — see THE RANKING in board.js, which the Dashboard cards share, so
   the strip and the cards under it name the same ads. The all-dates score
   still rides on each chip and still decides Moves and the Ladder.
   ========================================================================== */

import { addDays, todayIso } from "./daterange.js";
import { aggregate, filterByDate } from "./leads.js";
import { DEAD_DAYS, MIN_STREAK, SERVED_LEADS_WORTH, TOP_MIN_LEADS, silenceIndex, splitByLine, streakIndex } from "./board.js";
import { adStanding, adVerdict, wholeHistory } from "./lifetime.js";
import { PEER_DELIVERING } from "./moves.js";
import { aggregateSpend, filterSpendByDate } from "./spend.js";
import { creativeRows, groupCreatives, thinness } from "./creative.js";

/* Inclusive day counts, so "7 days" is today and the six before it — the
   strip is read against Ads Manager, where the same phrase means the same
   span.

   A fortnight sits between the week and the month because that is the span a
   creative decision actually gets made on here: seven days is often one good
   day and six quiet ones, and thirty reaches back past two rounds of changes
   to ads that are no longer running. */
/* Same names as the date filter on every page (1D · 7D · 15D · 30D). The keys stay as they
   were so a saved choice still reads; "fortnight" now covers 15 days, like 15D. */
export const PERIODS = [
  { key: "today", label: "1D", title: "Today", days: 0 },
  { key: "week", label: "7D", title: "Last 7 days", days: 6 },
  { key: "fortnight", label: "15D", title: "Last 15 days", days: 14 },
  { key: "month", label: "30D", title: "Last 30 days", days: 29 },
];

/* Re-exported so the strip and the board cannot drift apart on what counts.
   The strip's own MIN_POOR_LEADS and POOR_RATIO are gone with them: it ranks
   through splitByLine now, on the board's floors and the board's line. */
export { MIN_STREAK };

export function periodRange(key, today = todayIso()) {
  const period = PERIODS.find((p) => p.key === key) || PERIODS[0];
  return { from: addDays(today, -period.days), to: today, period };
}

const rateOf = (b) => (b.leads ? (b.paid || 0) / b.leads : 0);

/*
  One period's board. Returns the two lists plus enough about the window
  itself that an empty strip can say WHY it is empty — no leads in range is a
  different thing from no ads registered, and a strip that just goes blank
  invites the assumption that something is broken.
*/
export function tickerBoard(rows, data, { period = "today", today = todayIso(), top = 5, spendRows = null } = {}) {
  const { from, to, period: chosen } = periodRange(period, today);
  const { rows: kept } = filterByDate(rows || [], from, to);
  const agg = aggregate(kept, data);

  /* Days running with a payment, on the same rule the board uses and from
     the same whole history — the two sit one above the other on the screen,
     and a streak that disagreed between them would be worse than none. */
  const streak = streakIndex(rows, data, today);

  // Every ad's standing from its whole history — the score every page prints.
  const whole = wholeHistory(rows, spendRows, data, null);
  const standings = new Map();
  const standing = (ad) => {
    if (!standings.has(ad.id)) standings.set(ad.id, adStanding(ad, whole));
    return standings.get(ad.id);
  };

  const entries = data.ads
    .map((ad) => {
      const bucket = agg.byAd.get(ad.id);
      if (!bucket || !bucket.leads) return null;
      return {
        ad,
        leads: bucket.leads,
        paid: bucket.paid || 0,
        converted: bucket.converted || 0,
        value: bucket.value || 0,
        rate: rateOf(bucket),
        hot: streak(ad.id),
        standing: standing(ad),
      };
    })
    .filter(Boolean);

  /* Spend per ad across the strip's own window, so "never served" is judged
     on the days being shown rather than on all time. Null when spend is not
     recorded at ad level — a sheet-fed document stops at the ad set — and
     then nothing below claims to know. */
  const adSpend = (() => {
    if (!spendRows) return null;
    const m = new Map();
    spendRows.forEach((r) => {
      if (!r.adNumber || !r.iso || r.iso < from || r.iso > to) return;
      const k = String(r.adNumber).toUpperCase();
      m.set(k, (m.get(k) || 0) + (Number(r.spend) || 0));
    });
    return m;
  })();
  /* The denominator is EVERY rupee in the window, not just the rupees that
     carried an ad number. The board totals its spend per ad SET, which
     includes rows recorded at set level; summing only ad-level rows here gave
     the strip a smaller total, a lower bar for "one lead's worth", and so a
     different answer about the same ad. One lead has to cost the same on both
     screens or the two rankings drift apart again. */
  const windowSpend = spendRows
    ? spendRows.reduce((n, r) => (r.iso && r.iso >= from && r.iso <= to ? n + (Number(r.spend) || 0) : n), 0)
    : 0;

  /* The ads that took nothing at all, on the same test the board uses: live,
     quiet five days or more, in a set that IS delivering. Without them the
     strip could never name the worst thing in the window, and the card
     underneath led with five of them. */
  const silence = silenceIndex(rows, data, today);
  const silent = data.ads
    .filter((ad) => !agg.byAd.get(ad.id)?.leads)
    .map((ad) => {
      const seen = silence(ad.id);
      const quiet = seen == null ? Infinity : seen;
      return {
        ad,
        leads: 0,
        paid: 0,
        converted: 0,
        value: 0,
        rate: 0,
        hot: 0,
        standing: standing(ad),
        silent: true,
        quiet,
        dead: ad.status === "Active" && quiet >= DEAD_DAYS && (agg.byAdset.get(ad.adsetId)?.leads || 0) >= PEER_DELIVERING,
        spent: adSpend ? adSpend.get(String(ad.number).toUpperCase()) || 0 : null,
        starved: false,
      };
    });

  /* Never served, rather than tried and failed — the same rule the board
     applies, on the same evidence.

     Without spend the strip could not tell those apart, so it went on
     leading with AD070 on two rupees while the card directly beneath it
     ranked that same ad last. Both were right by what they knew, and the
     screen contradicted itself — which is the one thing a strip sitting
     above a board must never do. */
  const leadWorth = adSpend && agg.totals.leads ? (windowSpend / agg.totals.leads) * SERVED_LEADS_WORTH : null;
  if (leadWorth != null) {
    silent.forEach((e) => {
      e.starved = e.spent != null && e.spent < leadWorth;
    });
  }

  /* One ranking, shared with the board. The strip used to sort its winners
     on money taken and its losers against a line three quarters of the
     account rate, neither of which the cards do — so the two contradicted
     each other about the same days. See splitByLine. */
  /* Top and Poor on the window's own leads and CPL — see THE RANKING in
     board.js. Each ad's spend is attached first, because its CPL is what
     is compared with the window's. */
  entries.forEach((e) => {
    e.spent = adSpend ? adSpend.get(String(e.ad.number).toUpperCase()) || 0 : null;
  });
  const accountCpl = adSpend?.size && windowSpend && agg.totals.paid ? windowSpend / agg.totals.paid : null;
  const peerRate = agg.totals.leads ? agg.totals.paid / agg.totals.leads : 0;
  const ranked = agg.totals.leads
    ? splitByLine(entries, silent, peerRate, { top, accountCpl, minLeads: chosen.days === 0 ? 1 : TOP_MIN_LEADS })
    : { best: [], poor: [], by: accountCpl != null ? "cpl" : "rate", accountCpl };
  const best = ranked.best.slice(0, top);
  const poor = ranked.poor.slice(0, top);

  /* THE STREAKS, WHICH ARE NOT A WINDOW'S BUSINESS.

     A streak is days in a row with a payment counted back from today, so it
     is the same number whichever period is picked — asking for "hot streaks
     over 30 days" is asking a question the phrase does not have. It is built
     off every registered ad rather than off the entries above, because those
     are only the ads with a lead INSIDE the window: on Today, an ad whose
     fifth straight day was yesterday would have dropped out of its own
     streak list.

     The figures on each chip are still the window's, so the band's numbers
     agree with the band's period everywhere. The streak is the headline and
     the figures are the context. */
  const byId = new Map(entries.map((e) => [e.ad.id, e]));
  const streaks = data.ads
    .map((ad) => {
      const hot = streak(ad.id);
      if (hot < MIN_STREAK) return null;
      const had = byId.get(ad.id);
      return (
        had || {
          ad,
          leads: 0,
          paid: 0,
          converted: 0,
          value: 0,
          rate: 0,
          hot,
          standing: standing(ad),
          spent: adSpend ? adSpend.get(String(ad.number).toUpperCase()) || 0 : null,
        }
      );
    })
    .filter(Boolean)
    .sort((a, b) => b.hot - a.hot || b.paid - a.paid || a.ad.number.localeCompare(b.ad.number))
    .slice(0, top);

  return {
    period: chosen,
    from,
    to,
    best,
    poor,
    streaks,
    totals: agg.totals,
    rankedBy: ranked.by,
    accountCpl: ranked.accountCpl,
    // Ads that took a lead in the window at all. The denominator for "5 of
    // how many", and the number that says whether the window is simply quiet.
    active: entries.length,
  };
}

/* ==========================================================================
   WHERE THE LEADS CAME FROM

   The other thing the strip can show: not who is winning, just which ads the
   window's leads arrived on and how many each — AD075 1, AD067 11 — for the
   same Today, 7, 14 and 30 days. Counted off the lead rows by the day each
   lead arrived, the same rows and the same days as the count at the end of
   the strip, so an ad the register has never heard of still shows under the
   number it came with.

   Ranked on paid leads by default — a lead means a paid lead everywhere else
   in the app — or on every lead that came in, if that is what is wanted.
   ========================================================================== */

export function leadSources(rows, data, { period = "today", today = todayIso(), measure = "paid" } = {}) {
  const { from, to, period: chosen } = periodRange(period, today);
  const known = new Map((data?.ads || []).map((a) => [String(a.number).toUpperCase(), a]));
  const by = new Map();
  const totals = { leads: 0, paid: 0 };
  const untraced = { leads: 0, paid: 0 };

  (rows || []).forEach((r) => {
    if (!r.iso || r.iso < from || r.iso > to) return;
    const paid = r.paid ? 1 : 0;
    totals.leads += 1;
    totals.paid += paid;
    const number = String(r.adNumber || "").toUpperCase();
    if (!number) {
      untraced.leads += 1;
      untraced.paid += paid;
      return;
    }
    if (!by.has(number)) by.set(number, { number, ad: known.get(number) || null, leads: 0, paid: 0 });
    const entry = by.get(number);
    entry.leads += 1;
    entry.paid += paid;
  });

  const main = measure === "leads" ? "leads" : "paid";
  const other = main === "leads" ? "paid" : "leads";
  const list = [...by.values()]
    .filter((e) => e[main] > 0)
    .sort((a, b) => b[main] - a[main] || b[other] - a[other] || a.number.localeCompare(b.number));

  return { period: chosen, from, to, measure: main, list, totals, untraced };
}

/* ==========================================================================
   WHO IS CUTTING THE GOOD WORK

   The third thing the strip can show: the editors, best first, on the same
   rollup the Creative page prints — creativeRows into groupCreatives, the
   score spend-weighted exactly as it is there.

   Built from that rather than counted again here, deliberately. The whole
   argument of this file is that the strip and the screen under it must not
   contradict each other about the same days, and an editor table worked out
   twice is two tables. The one place it differs is the ignore list, which
   the strip has never had and does not take here either.

   TOO LITTLE TO READ IS NOT A RANKING. The page labels a thin editor in a
   line under their name — "1 creative and 4 leads". A chip sliding past has
   no room for that line, and Kamesh leading a band at 52 on one creative
   with no sales would be the number saying something nobody checked. So the
   thin ones are held out of the ranking and counted at the end instead.

   The unnamed rollup is held out too: "Not said" is 82 creatives nobody has
   credited, which would win most bands on volume alone and name no one. */
export function editorRanking(rows, spendRows, data, { period = "today", today = todayIso(), top = 5, key = "editor" } = {}) {
  const { from, to, period: chosen } = periodRange(period, today);
  const { rows: kept } = filterByDate(rows || [], from, to);
  const leadAgg = aggregate(kept, data);
  const spendAgg = aggregateSpend(filterSpendByDate(spendRows || [], from, to), data);
  const whole = wholeHistory(rows, spendRows, data, null);
  const works = creativeRows(data, {
    leadAgg,
    spendAgg,
    whole,
    spendRows,
    standing: (ad) => adVerdict(ad, whole),
    today,
  });
  const groups = groupCreatives(works, key).filter((g) => g.said);
  /* NAMED, NOT JUST COUNTED. "4 more too thin to rank" says a number and
     withholds the only part of it anybody can act on — which four. The page
     lists them with the reason under each name; the band has room for the
     names, so it gives the names. Best first among themselves, so the one
     closest to being readable is the one read first. */
  const thin = groups
    .filter((g) => thinness(g))
    .sort((a, b) => (b.score ?? -1) - (a.score ?? -1) || b.leads - a.leads || a.label.localeCompare(b.label));
  const list = groups
    .filter((g) => !thinness(g))
    .sort((a, b) => (b.score ?? -1) - (a.score ?? -1) || b.leads - a.leads || a.label.localeCompare(b.label))
    .slice(0, top);
  // The window's own totals, so the count at the end of the bar says the same
  // thing whichever band is running.
  return {
    period: chosen,
    from,
    to,
    list,
    thin: thin.map((g) => ({ label: g.label, creatives: g.creatives, leads: g.leads, score: g.score })),
    named: groups.length,
    totals: leadAgg.totals,
  };
}
