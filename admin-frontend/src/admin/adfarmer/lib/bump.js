/* ==========================================================================
   THE RUN-IN — who is first, day by day

   A league table has one useful property a bar chart does not: it shows
   OVERTAKING. An ad that was fourth all month and is now first tells you
   something no total can, and a total tells you nothing about when it
   happened.

   So: every ad (or ad set) gets a line, its height is its RANK on the day,
   and the lines cross where one passed another. The rank is on the running
   total from the start of the window, the same way a league table is read —
   not on the day alone, which would make the lines jump about on the noise
   of a single morning.

   The measure is chosen: leads, opt-ins, spend, sales, or CPL, and CPL is
   the one where small is good, so it ranks the other way up. An ad with no
   leads yet has no CPL and no place in the table until it takes one.
   ========================================================================== */

import { addDays, todayIso } from "./daterange.js";
import { conversionIso } from "./leads.js";

export const BUMP_LEVELS = [
  { key: "ad", label: "Ads", one: "ad" },
  { key: "adset", label: "Ad sets", one: "ad set" },
];

/* Which end of the table to draw. The best ten is the usual question; the
   worst ten is the other one, and it is the same chart upside down — the ads
   at the foot, ranked among themselves, so their own order still reads. */
export const BUMP_ENDS = [
  { key: "top", label: "Top" },
  { key: "bottom", label: "Bottom" },
];

export const BUMP_MEASURES = [
  { key: "paid", label: "Leads", of: (t) => t.paid, best: "high", fmt: (v) => String(v) },
  { key: "leads", label: "Opt-ins", of: (t) => t.leads, best: "high", fmt: (v) => String(v) },
  { key: "converted", label: "Sales", of: (t) => t.converted, best: "high", fmt: (v) => String(v) },
  { key: "spend", label: "Spend", of: (t) => t.spend, best: "high", money: true },
  /* Small is good, and an ad with no lead has no cost per lead at all — not a
     dear one, not a cheap one, none. `ratio` keeps those ads off this table
     rather than parking them at its foot: asking for the bottom on CPL is
     asking for the dearest lead you are paying for, and a column of ads
     showing "—" is not an answer to that. What an ad that spends and takes
     nothing is costing you is the kill line's business, on Ads Data. */
  { key: "cpl", label: "CPL", of: (t) => (t.paid ? t.spend / t.paid : null), best: "low", money: true, ratio: true },
];

export const measureOf = (key) => BUMP_MEASURES.find((m) => m.key === key) || BUMP_MEASURES[0];
export const levelOf = (key) => BUMP_LEVELS.find((l) => l.key === key) || BUMP_LEVELS[0];

// Enough colours that two lines beside each other are never the same.
export const BUMP_COLOURS = [
  "#d4462f", "#2f6fd0", "#1b7a4b", "#b5811f", "#7a4bb6",
  "#0f8f96", "#c0467f", "#5a6b7a", "#8a5a2b", "#3b8f2f",
];

/* The runs of days a line was actually on the table, as [start, end] pairs.
   A line that was in the top few, dropped out for a week and climbed back is
   two spells, not one: joined up, the chart drew a long smooth curve across
   days the ad was nowhere near the table — and with no dots along it, which
   is how it was caught. */
export function spells(ranks, cap = Infinity) {
  const out = [];
  let run = null;
  (ranks || []).forEach((rank, i) => {
    const on = rank != null && rank <= cap;
    if (on && !run) run = { from: i, to: i };
    else if (on) run.to = i;
    else if (run) {
      out.push(run);
      run = null;
    }
  });
  if (run) out.push(run);
  return out;
}

const blank = () => ({ leads: 0, paid: 0, converted: 0, spend: 0 });

/*
  { isos, rows, measure, level, shown, total }

  Each row: { key, code, label, colour, ranks: (rank|null)[], values, final }
  — ranks run in step with isos, and a null means the thing had nothing to
  be ranked on yet that day.
*/
export function bumpSeries(leadRows, spendRows, data, { today = todayIso(), days = 14, level = "ad", measure = "paid", top = 10, end = "top", only = null } = {}) {
  const m = measureOf(measure);
  const isos = [];
  for (let back = days - 1; back >= 0; back -= 1) isos.push(addDays(today, -back));
  const from = isos[0];

  const ads = data?.ads || [];
  const adsets = data?.adsets || [];
  const adByNumber = new Map(ads.map((a) => [String(a.number).toUpperCase(), a]));
  const setById = new Map(adsets.map((s) => [s.id, s]));
  const setByNumber = new Map(adsets.map((s) => [String(s.number).toUpperCase(), s]));

  /* Which line a row belongs on. An ad row climbs to its ad set when the
     chart is about sets; a spend row that names only a set stays there,
     which is the only place it can honestly be counted. */
  const adOf = (number) => (number ? adByNumber.get(String(number).toUpperCase()) || null : null);
  const entityFor = (row) => {
    const ad = adOf(row.adNumber);
    if (level === "ad") {
      if (!ad || (only && !only(ad))) return null;
      return { key: ad.id, code: ad.number, label: ad.adName || ad.number };
    }
    const set = ad ? setById.get(ad.adsetId) : setByNumber.get(String(row.adsetNumber || "").toUpperCase());
    if (!set) return null;
    if (only && ad && !only(ad)) return null;
    return { key: set.id, code: set.number, label: set.name || set.number };
  };

  // day -> entity -> totals for that day alone; summed as the table is walked.
  const byDay = new Map(isos.map((iso) => [iso, new Map()]));
  const named = new Map();
  /* `when` is passed in rather than read off the row, because one row can
     belong to two different days: see below. */
  const touch = (when, row, add) => {
    const iso = when && String(when).slice(0, 10);
    if (!iso || iso < from || iso > today) return;
    const who = entityFor(row);
    if (!who) return;
    if (!named.has(who.key)) named.set(who.key, who);
    const day = byDay.get(iso);
    if (!day.has(who.key)) day.set(who.key, blank());
    add(day.get(who.key));
  };

  /* A SALE BELONGS TO THE DAY IT WAS MADE, NOT THE DAY THE OPT-IN CAME IN.

     The register's rule, set out in lib/leads.js: leads, opt-ins, spend and
     revenue are counted on the day they ARRIVED; conversions on the day the
     CONVERSION happened. Here the two can be weeks apart — a ₹199 opt-in in
     August becoming a ₹29,000 programme at the end of September is the
     business, not an edge case.

     This counted a sale on its lead's day and windowed it there too, so a
     sale made this week off an August opt-in was not on the chart at all.
     An ad running since August showed one sale where the panel beside it,
     and every other screen, showed four. A new ad agreed with itself,
     because all of its opt-ins and all of its sales were inside the window
     — so only the old ads disagreed, which made it look like the ranking
     was wrong rather than the dating.

     Each row is now placed twice, on its own terms: the arrival on the day
     it arrived, the sale on the day it landed. */
  (leadRows || []).forEach((row) => {
    /* convOnly marks a row carried into the window by its sale alone; its
       opt-in belongs to some earlier window and must not be counted here. */
    if (!row.convOnly) {
      touch(row.iso, row, (t) => {
        t.leads += 1;
        if (row.paid) t.paid += 1;
      });
    }
    /* A sale with no readable conversion date rides on its lead's day, the
       same fallback filterByDate makes: roughly the right week beats being
       dropped. */
    if (row.converted) touch(conversionIso(row) || row.iso, row, (t) => (t.converted += 1));
  });
  (spendRows || []).forEach((row) => touch(row.iso, row, (t) => (t.spend += Number(row.spend) || 0)));

  /* The running total on each day, and whether the thing was on air by then.

     ON AIR matters as much as the total. Ranked only on what they had
     SCORED, a line began on the first day the ad took a lead inside the
     window — so the same ad started on the 16th over seven days, the 8th
     over fourteen and the 1st over thirty, as though it had been launched
     three times. An ad that was already running when the window opened is
     on the table from the first day, on nought, exactly as a team is in the
     league before it has a point. */
  const running = new Map();
  const valuesOf = new Map([...named.keys()].map((key) => [key, []]));
  const airedOf = new Map([...named.keys()].map((key) => [key, []]));

  isos.forEach((iso) => {
    byDay.get(iso).forEach((t, key) => {
      const sum = running.get(key) || blank();
      sum.leads += t.leads;
      sum.paid += t.paid;
      sum.converted += t.converted;
      sum.spend += t.spend;
      running.set(key, sum);
    });
    named.forEach((_, key) => {
      const sum = running.get(key);
      valuesOf.get(key).push(sum ? m.of(sum) : null);
      /* A sale counts as being on the table too. An ad whose only mark in
         this window is a sale carried in from an earlier opt-in has still
         sold this week, and belongs on a chart of sales this week. */
      airedOf.get(key).push(Boolean(sum && (sum.leads || sum.spend || sum.converted)));
    });
  });

  const last = isos.length - 1;
  const ranked = (keys, worstFirst = false) => {
    // One day's table, over whichever set of lines it is drawn for.
    const place = [];
    const best = worstFirst ? (m.best === "low" ? "high" : "low") : m.best;
    isos.forEach((_, i) => {
      const scored = keys
        .map((key) => ({ key, value: valuesOf.get(key)[i] }))
        .filter((e) => e.value != null && e.value > 0)
        .sort((a, b) => (best === "low" ? a.value - b.value : b.value - a.value));
      /* On air and yet to score: below everything that has, in the order
         they end the window, so the foot of the table does not shuffle on a
         tie of noughts. A ratio has no such foot — see BUMP_MEASURES. */
      const waiting = m.ratio
        ? []
        : keys.filter((key) => airedOf.get(key)[i] && !scored.some((e) => e.key === key));
      place.push(new Map([...scored.map((e) => e.key), ...waiting].map((key, n) => [key, n + 1])));
    });
    return (key) => place.map((day) => day.get(key) ?? null);
  };

  /* WHO IS DRAWN is settled on the whole field: the eight ads that finished
     the window on top of every ad that ran in it. */
  const overall = ranked([...named.keys()]);
  const finalRank = new Map([...named.keys()].map((key) => [key, overall(key)[last]]));
  const inPlay = [...named.keys()].filter((key) => overall(key).some((v) => v != null));
  const order = inPlay.sort((a, b) => (finalRank.get(a) ?? 1e9) - (finalRank.get(b) ?? 1e9));
  const keys = end === "bottom" ? order.slice(-top) : order.slice(0, top);

  /* HOW THEY ARE RANKED is settled among those eight, the way a league
     ladder ranks the teams it draws. Ranked against the whole field instead,
     an ad that took one lead on the first morning of the window stood sixth
     of the three ads that had started — and then vanished for a fortnight as
     the rest passed it, leaving a dot in mid-air and no line. */
  /* At the bottom end the table is read the other way up: the dearest lead,
     or the fewest of them, is what you came to look at, so it takes the top
     row rather than being the last line on the chart. */
  const worstFirst = end === "bottom";
  const among = ranked(keys, worstFirst);
  const rows = keys
    .slice()
    .sort((a, b) => (among(a)[last] ?? 1e9) - (among(b)[last] ?? 1e9))
    .map((key, i) => {
      const ranks = among(key);
      return {
        ...named.get(key),
        colour: BUMP_COLOURS[i % BUMP_COLOURS.length],
        ranks,
        values: valuesOf.get(key),
        final: { rank: ranks[last], value: valuesOf.get(key)[last] },
      };
    });

  return { isos, rows, measure: m, level: levelOf(level), end, shown: rows.length, total: inPlay.length, days };
}
