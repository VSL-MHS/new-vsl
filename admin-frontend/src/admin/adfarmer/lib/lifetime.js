/* ==========================================================================
   ONE SCORE, EVERYWHERE

   Animus had four ways of saying an ad was good or bad, and they
   disagreed. The Dashboard graded a payment rate against a fifty-per-cent
   ad (Top, Best, Good). Its lists and the strip along the top split ads at
   the card's own line. Moves filed them on a seven-day verdict with a
   five-day gate. Ads Data and Results printed a score out of a hundred. The
   same ad was Best on one page and Poor on the next, and both were right by
   their own rule — which is the one thing a set of numbers must never be.

   So there is one verdict now, and everything that calls an ad good, poor,
   best or behind reads it:

     an AD, an AD SET and a CAMPAIGN are each measured against the REST OF
     THE ACCOUNT — everything but themselves. Against its own set an ad that
     IS most of the set is compared with itself: AD067 was 94% of AS009 and
     could never score above the middle. See diagnose.js for the parts;

     all of it across every day the register holds, not the dates on
     screen. The date filter decides which ads are in play and what the
     figures beside them say. It does not change how good an ad is.

   And one reading of that verdict decides the lists:

     BEST   scored 80 or more, on payments — never on clicks alone, because
            an ad that clicks beautifully and never pays is not a winner
     POOR   scored under 40
            everything scored in between is ordinary, on neither list,
            and anything with no score yet is counted as not yet judged

   Built exactly the way the windowed figures are, minus the window: the
   same aggregate() and aggregateSpend(), the same ignore list. A second
   route to the totals would be a second set of totals, and the first time
   they disagreed the score would be arguing with its own row.
   ========================================================================== */

import { aggregate, conversionIso, filterByDate } from "./leads.js";
import { aggregateSpend, filterSpendByDate } from "./spend.js";
import { roasFrom } from "./roas.js";
import { mergeStats } from "./creatives.js";
import {
  CURRENT_DAYS,
  CURRENT_GATES,
  CURRENT_WEIGHTS,
  KILL_WINDOW_DAYS,
  MIN_LEADS,
  SALES_DAYS,

  STREAK_DAYS,
  V21_WEIGHTS,
  VERDICTS,
  diagnoseAd,
  diagnoseNow,
  diagnoseSpender,
} from "./diagnose.js";
import { MESSAGE_CHANNEL } from "./messaging.js";
import { BEST_SCORE, scoreOf } from "./score.js";
import { addDays, todayIso } from "./daterange.js";

/* The one line Best begins at, which lives in lib/score.js beside the scale
   it is drawn across — see WHERE BEST BEGINS. Re-exported here because every
   screen reads it from lifetime, and because BEST_FROM beside POOR_UNDER is
   the pair a reader comes looking for. */
export const BEST_FROM = BEST_SCORE;
export const POOR_UNDER = 40;

const typesOf = (data) => new Map((data?.adsets || []).map((s) => [s.id, s.type]));

/* RECENT DAYS COUNT MORE

   Every day used to count the same, so an ad that was excellent in August and
   poor for the fortnight before it was switched off still scored in the 90s —
   and the score is where the kill-or-keep decision is made. Now each day's
   opt-ins, leads, sales and spend are weighted by how long ago they were: the
   last FULL_WEIGHT_DAYS at full weight, then halving every HALF_LIFE_DAYS —
   four weeks ago counts half, six weeks a quarter. A strong past cannot hide a
   poor recent run, and nothing is ever thrown away.

   It is still not the date filter: the weights run from today, whatever dates
   are picked on screen, so the score holds still while the columns move.
   The gates (twelve opt-ins, ten and twenty-five leads, three sales) are
   counted on the real numbers — see `evidence` in diagnose.js. */
/* The window the sharp sales-and-return test asks about. A week, because
   that is the span a person actually reviews an account over. */
export const RECENT_DAYS = 7;

export const FULL_WEIGHT_DAYS = 14;
export const HALF_LIFE_DAYS = 14;

const DAY = 86400000;
export function dayWeight(iso, today = todayIso()) {
  if (!iso) return 1;
  const age = Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${String(iso).slice(0, 10)}T00:00:00Z`)) / DAY);
  if (!Number.isFinite(age)) return 1;
  // After the day it is weighed from — a switched-off ad's last day — a row is not part of that story.
  if (age < 0) return 0;
  if (age < FULL_WEIGHT_DAYS) return 1;
  return 0.5 ** ((age - FULL_WEIGHT_DAYS + 1) / HALF_LIFE_DAYS);
}

// The lead aggregate again, each row counted at its day's weight rather than as one.
function weightedLeads(rows, data, today) {
  const adByNumber = new Map((data?.ads || []).map((a) => [String(a.number).toUpperCase(), a]));
  const blank = () => ({ leads: 0, paid: 0, converted: 0 });
  const byAd = new Map();
  const byAdset = new Map();
  const byCampaign = new Map();
  const totals = blank();
  const add = (map, id, row, w) => {
    if (!map.has(id)) map.set(id, blank());
    const b = map.get(id);
    b.leads += w;
    if (row.paid) b.paid += w;
    if (row.converted) b.converted += w;
  };
  rows.forEach((row) => {
    if (row.convOnly) return;
    const w = dayWeight(row.iso, today);
    totals.leads += w;
    if (row.paid) totals.paid += w;
    if (row.converted) totals.converted += w;
    const ad = row.adNumber ? adByNumber.get(String(row.adNumber).toUpperCase()) : null;
    if (!ad) return;
    add(byAd, ad.id, row, w);
    add(byAdset, ad.adsetId, row, w);
    add(byCampaign, ad.campaignId, row, w);
  });
  return { byAd, byAdset, byCampaign, totals };
}

function weightedSpend(rows, data, today) {
  return aggregateSpend(
    rows.map((r) => {
      const w = dayWeight(r.iso, today);
      return { ...r, spend: (Number(r.spend) || 0) * w, impressions: (r.impressions || 0) * w, clicks: (r.clicks || 0) * w, results: (r.results || 0) * w };
    }),
    data
  );
}

export function wholeHistory(leadRows, spendRows, data, ignore, today = todayIso()) {
  const leads = ignore?.any ? (leadRows || []).filter(ignore.keepLead) : leadRows || [];
  const spend = ignore?.any ? (spendRows || []).filter(ignore.keepSpend) : spendRows || [];
  /* Each ad's last day of activity, and its leads and spend by day — so a
     switched-off ad can be weighed from the day it stopped, and its closing
     fortnight read against the kill line. */
  const adByNumber = new Map((data?.ads || []).map((a) => [String(a.number).toUpperCase(), a]));
  const lastDay = new Map();
  const daily = new Map();
  /* WHEN THIS AD LAST SOLD THE PROGRAMME.

     Not a part of the score and deliberately so: at 2.69 sales a day across
     the whole account, a per-ad drought is too common to punish and too
     informative to hide. "AD116 · 9 days" answers "is this one still
     converting" without any threshold to calibrate or go stale.
     Dated on the day the sale LANDED — conversionIso, the same day the money
     is booked on — not the day its lead arrived. */
  const lastSale = new Map();
  const touch = (row, field, amount) => {
    const ad = row.adNumber ? adByNumber.get(String(row.adNumber).toUpperCase()) : null;
    if (!ad || !row.iso || !amount) return;
    const iso = String(row.iso).slice(0, 10);
    if (!lastDay.has(ad.id) || iso > lastDay.get(ad.id)) lastDay.set(ad.id, iso);
    if (!daily.has(ad.id)) daily.set(ad.id, new Map());
    const days = daily.get(ad.id);
    if (!days.has(iso)) days.set(iso, { spend: 0, leads: 0, sales: 0, revenue: 0, programme: 0 });
    days.get(iso)[field] += amount;
  };
  /* A sale on the day the sale landed, put straight into the day map. The
     `touch` above dates by the row's own iso, which for a conversion is the
     opt-in's day — the distinction that had to be fixed in three other
     places today. The recent-return rule reads these days, so it has to be
     right here too. */
  const sold = (adId, iso, field, amount) => {
    if (!adId || !iso || !amount) return;
    if (!daily.has(adId)) daily.set(adId, new Map());
    const days = daily.get(adId);
    if (!days.has(iso)) days.set(iso, { spend: 0, leads: 0, sales: 0, revenue: 0, programme: 0 });
    days.get(iso)[field] += amount;
  };
  leads.forEach((r) => {
    if (r.convOnly) return;
    touch(r, "leads", r.paid ? 1 : 0);

    const ad = r.adNumber ? adByNumber.get(String(r.adNumber).toUpperCase()) : null;
    if (ad && r.iso && (!lastDay.has(ad.id) || String(r.iso).slice(0, 10) > lastDay.get(ad.id))) lastDay.set(ad.id, String(r.iso).slice(0, 10));
    if (ad && r.converted) {
      // A sale with no readable date of its own rides on its lead's, the same
      // fallback filterByDate uses — better roughly right than dropped.
      const when = conversionIso(r) || String(r.iso || "").slice(0, 10);
      if (when && (!lastSale.has(ad.id) || when > lastSale.get(ad.id))) lastSale.set(ad.id, when);
      sold(ad.id, when, "sales", 1);
      // What the coach typed as paid, on the day the sale landed.
      sold(ad.id, when, "programme", Number(r.paidAmount) || 0);
    }
    // The ₹199 itself, on the day the opt-in arrived, for the return figure.
    if (ad && r.paid && r.iso) sold(ad.id, String(r.iso).slice(0, 10), "revenue", Number(r.amount) || 0);
  });
  spend.forEach((r) => touch(r, "spend", Number(r.spend) || 0));

  return {
    leads: aggregate(leads, data),
    spend: aggregateSpend(spend, data),
    // What the score compares on: the same figures, recent days counting more.
    recent: { leads: weightedLeads(leads, data, today), spend: weightedSpend(spend, data, today) },
    setType: typesOf(data),
    today,
    lastDay,
    lastSale,
    daily,
    source: { leads, spend, data },
    weighedFrom: new Map(),
  };
}

/* The recent-weighted figures as they stood on another day — a switched-off
   ad's last day — cached, because many ads stop on the same day. */
function recentAt(whole, anchor) {
  if (!whole.source || !anchor || anchor >= whole.today) return whole.recent || { leads: whole.leads, spend: whole.spend };
  if (!whole.weighedFrom.has(anchor)) {
    const { leads, spend, data } = whole.source;
    whole.weighedFrom.set(anchor, { leads: weightedLeads(leads, data, anchor), spend: weightedSpend(spend, data, anchor) });
  }
  return whole.weighedFrom.get(anchor);
}

// An ad's real leads and spend over the days up to and including `anchor`.
/* HOW LONG THE AD HAS ACTUALLY BEEN RUNNING, for the score's own gate.

   Counted from the first day it spent or took an opt-in, not from the day
   its number was issued: a number can sit in the register for a month before
   anybody funds it, and that month is not a chance the ad was given. Null
   when it has never done either, which leaves the gate shut. */
export function ranDays(whole, adId, today = todayIso()) {
  const byDay = whole?.daily?.get(adId);
  if (!byDay || !byDay.size) return null;
  let first = null;
  byDay.forEach((_, iso) => {
    if (first == null || iso < first) first = iso;
  });
  if (!first || first > today) return null;
  // Counted forward, like daysRunning and ageInDays, and for the same reasons.
  let n = 0;
  for (let d = first; d <= today && n < 400; d = addDays(d, 1)) n += 1;
  return n;
}

/* WHEN THIS AD LAST SOLD, AND HOW LONG AGO.

   The question the score cannot answer on its own. A score says how good an
   ad has been; this says whether it is still converting, and the two come
   apart exactly where it matters — an ad on a strong history that has sold
   nothing for three weeks reads well and is not well.

   Null when it has never sold, which is a different thing from a long
   drought and has to look different on the screen. */
export function lastSaleOf(whole, adId, today = whole?.today || todayIso()) {
  const iso = whole?.lastSale?.get(adId);
  if (!iso) return null;
  const days = Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${iso}T00:00:00Z`)) / DAY);
  return { iso, days: Number.isFinite(days) && days >= 0 ? days : 0 };
}

/* WHAT IT SOLD, AND WHAT THAT RETURNED, IN THE LAST SEVEN DAYS.

   The score is weighted over an ad's whole life, which is what makes it
   steady — and what stops it reacting sharply to a week. This is the sharp
   question asked separately: in the last week, did it sell twice, and did
   the money come back? See RECENT_FLOOR in diagnose.js for what is done
   with the answer.

   Revenue is the ₹199s plus the programme value of the sales, so the
   return is the whole of what the ad brought, not just the checkouts. */
export function recentReturn(whole, adId, anchor, worth = 0, days = RECENT_DAYS) {
  const out = { sales: 0, spend: 0, revenue: 0, programme: 0, roas: null, days };
  const byDay = whole?.daily?.get(adId);
  if (!byDay || !anchor) return out;
  const from = addDays(anchor, -(days - 1));
  byDay.forEach((d, iso) => {
    if (iso < from || iso > anchor) return;
    out.spend += d.spend || 0;
    out.sales += d.sales || 0;
    out.revenue += d.revenue || 0;
    out.programme += d.programme || 0;
  });
  // programme revenue / (spend - tripwire), the amounts the coaches typed - see lib/roas.js. Higher is better.
  out.roas = roasFrom(out.spend, out.revenue, out.programme);
  return out;
}

/* THE RUN OF DAYS IT HAS BEEN DELIVERING, OR NOT.

   Counted backwards from today and ending at the first day that breaks it.
   Two runs, never both: days in a row that brought a lead, or days in a row
   that brought none.

   A DAY IT DID NOT SPEND IS SKIPPED, NOT A BREAK. Budgets here rotate, and
   an ad switched off for a day has not failed to deliver — it was not
   asked to. Breaking the run on a quiet day would measure the budget
   rotation rather than the ad.

   Measured on LEADS rather than sales on purpose. An ad selling seven days
   running happens twice in three months on this account; an ad bringing
   leads seven days running is a real and readable thing, and going dry
   while still spending is the fault worth catching. */
/* THE DAYS OF SEVERAL ADS AT ONCE.

   `daily` is keyed by ad, because the kill line and the streak were only
   ever asked of ads. An ad set has a streak too — and under V2 it is 5% of
   its score — so its members' days are added together here rather than a
   second day map being built and kept in step with the first. */
function mergedDays(whole, adIds) {
  if (!whole?.daily) return null;
  if (adIds.length === 1) return whole.daily.get(adIds[0]) || null;
  const out = new Map();
  for (const id of adIds) {
    const days = whole.daily.get(id);
    if (!days) continue;
    days.forEach((d, iso) => {
      if (!out.has(iso)) out.set(iso, { spend: 0, leads: 0, sales: 0, revenue: 0, value: 0 });
      const cell = out.get(iso);
      cell.spend += d.spend || 0;
      cell.leads += d.leads || 0;
      cell.sales += d.sales || 0;
      cell.revenue += d.revenue || 0;
      cell.value += d.value || 0;
    });
  }
  return out.size ? out : null;
}

export function streakOver(byDay, anchor, cap = 90) {
  const out = { good: 0, dry: 0, days: 0 };
  if (!byDay || !anchor) return out;
  for (let k = 0; k < cap; k += 1) {
    const d = byDay.get(addDays(anchor, -k));
    if (!d || (d.spend || 0) <= 0) continue;
    const got = (d.leads || 0) > 0;
    if (got) {
      if (out.dry) break;
      out.good += 1;
    } else {
      if (out.good) break;
      out.dry += 1;
    }
    out.days += 1;
  }
  return out;
}

/** One ad's run of days, which is what the kill line and the score both ask for. */
export function leadStreak(whole, adId, anchor, cap = 90) {
  return streakOver(whole?.daily?.get(adId), anchor, cap);
}

function closingDays(whole, adId, anchor, days = KILL_WINDOW_DAYS) {
  const out = { spend: 0, leads: 0 };
  const byDay = whole.daily?.get(adId);
  if (!byDay || !anchor) return out;
  const from = addDays(anchor, -(days - 1));
  byDay.forEach((d, iso) => {
    if (iso < from || iso > anchor) return;
    out.spend += d.spend;
    out.leads += d.leads;
  });
  return out;
}

/* The same shape, from aggregates somebody already has. For a caller that
   was handed a lead aggregate rather than rows — and for tests — so the
   verdict is still reached by the one road rather than a second copy. */
export function historyOf(leadAgg, spendAgg, data) {
  const register = data || { ads: [], adsets: [] };
  return {
    leads: leadAgg || aggregate([], register),
    spend: spendAgg || aggregateSpend([], register),
    setType: typesOf(register),
  };
}

/* Everything in the account except one bucket — the peer every score is
   measured against. */
const without = (total, part) => ({
  leads: Math.max(0, (total?.leads || 0) - (part?.leads || 0)),
  paid: Math.max(0, (total?.paid || 0) - (part?.paid || 0)),
  converted: Math.max(0, (total?.converted || 0) - (part?.converted || 0)),
});
const withoutSpend = (total, part) => ({ spend: Math.max(0, (total?.spend || 0) - (part?.spend || 0)) });

/* The average leads of the others at the same level — every ad, ad set or
   campaign that has had an opt-in, without the ones being scored — for the
   volume part. Counted once per history rather than once per row. */
const levels = new WeakMap();
function averageWithout(leadAgg, level, own) {
  if (!levels.has(leadAgg)) levels.set(leadAgg, {});
  const memo = levels.get(leadAgg);
  if (!memo[level]) {
    let count = 0;
    let paid = 0;
    (leadAgg?.[level] || new Map()).forEach((b) => {
      if (!b?.leads) return;
      count += 1;
      paid += b.paid || 0;
    });
    memo[level] = { count, paid };
  }
  const { count, paid } = memo[level];
  const mine = (own || []).filter((b) => b?.leads);
  const others = count - mine.length;
  return others > 0 ? (paid - mine.reduce((n, b) => n + (b.paid || 0), 0)) / others : null;
}

// The recent-weighted figures the score compares on — or the plain ones, for a history built without rows.
const recentOf = (whole) => whole.recent || { leads: whole.leads, spend: whole.spend };

/* The peer, its spend and the options for one bucket measured against the rest
   of the account, on the recent-weighted figures, with the real counts carried
   as evidence. */
function againstRest(whole, pick, unit, own, anchor) {
  const recent = anchor ? recentAt(whole, anchor) : recentOf(whole);
  const stats = pick(recent.leads);
  const spend = pick(recent.spend);
  return {
    stats,
    peer: without(recent.leads.totals, stats),
    options: {
      spend,
      peerSpend: withoutSpend(recent.spend.totals, spend),
      avgLeads: averageWithout(recent.leads, unit.level, own ? own(recent.leads) : [stats]),
      against: "account",
      unit: unit.name,
      evidence: pick(whole.leads),
      evidenceSpend: pick(whole.spend),
    },
  };
}

// Switched off in Ads Manager — the badge is drawn grey, so a past score is not read as a reason to keep it.
const isOff = (ad) => Boolean(ad?.status) && ad.status !== "Active" && ad.status !== "Not started";

/* The share of a bucket's opt-ins that became leads, carried on its verdict
   so the badge can draw itself filled or outlined — see FILLED_FROM. */
export const withLeadRate = (verdict, stats) =>
  verdict
    ? { ...verdict, optIns: stats?.leads || 0, leadRate: stats?.leads ? (stats.paid || 0) / stats.leads : null }
    : verdict;

/* The account's real figures over a span of days, cached — many ads stop on
   the same day. */
function windowOf(whole, from, to) {
  const key = `${from}~${to}`;
  if (!whole.windows) whole.windows = new Map();
  if (!whole.windows.has(key)) {
    const { leads, spend, data } = whole.source;
    whole.windows.set(key, {
      leads: aggregate(filterByDate(leads, from, to).rows, data),
      spend: aggregateSpend(filterSpendByDate(spend, from, to), data),
    });
  }
  return whole.windows.get(key);
}

/* HOW A SWITCHED-OFF AD CLOSED.

   An ad is switched off because of how it was doing when it was switched off
   — AD057 and AD048 were off at 92 and 79 on good starts and poor closes. So
   an ad that is off is judged on its LAST 14 DAYS of running only, against the
   account over those same days; on its last 28 if the fortnight has fewer
   than twelve opt-ins. Null when neither does, and the weighted reading is
   used instead. */
const CLOSING_SPANS = [KILL_WINDOW_DAYS, KILL_WINDOW_DAYS * 2];

function closingVerdict(ad, whole, last) {
  if (!whole.source) return null;
  for (const days of CLOSING_SPANS) {
    const from = addDays(last, -(days - 1));
    const win = windowOf(whole, from, last);
    const mine = win.leads.byAd.get(ad.id);
    if ((mine?.leads || 0) < MIN_LEADS) continue;
    const mySpend = win.spend.byAd.get(ad.id);
    const v = diagnoseAd(ad, mine, without(win.leads.totals, mine), {
      spend: mySpend,
      peerSpend: withoutSpend(win.spend.totals, mySpend),
      avgLeads: averageWithout(win.leads, "byAd", [mine]),
      against: "account",
      unit: "ad",
      killLine: closingDays(whole, ad.id, last),
    });
    return { v, days, from };
  }
  return null;
}

/* One ad's verdict.

   A live ad is weighed from today, recent days counting more. A switched-off
   ad is judged on how it closed — see closingVerdict — or, with too little in
   its closing weeks, weighed from its own last day. Both are held to the kill
   line over their last KILL_WINDOW_DAYS of running. */
export function adVerdict(ad, whole) {
  /* A click-to-WhatsApp ad takes no opt-ins and no ₹199, so every part of the
     score is a measurement it was never in. It is marked instead, and judged
     on its conversations where those are shown. */
  if (ad?.channel === MESSAGE_CHANNEL) {
    return {
      ...VERDICTS.none,
      label: "Messaging",
      note: "a click-to-WhatsApp ad: judged on conversations, not on leads",
      messaging: true,
      score: null,
      ratio: null,
    };
  }
  const off = isOff(ad);
  const last = whole.lastDay?.get(ad.id);
  const today = whole.today || todayIso();
  if (off && last) {
    const closing = closingVerdict(ad, whole, last);
    if (closing?.v) {
      const said = `judged on its last ${closing.days} days before it stopped, ${closing.from} to ${last}`;
      const v = withLeadRate(closing.v, whole.leads.byAd.get(ad.id));
      return { ...v, off: true, closedOn: last, note: [said, v.note].filter(Boolean).join(" · ") };
    }
  }
  const anchor = off && last && last < today ? last : today;
  const { stats, peer, options } = againstRest(whole, (agg) => agg.byAd.get(ad.id), { level: "byAd", name: "ad" }, null, anchor);
  const killLine = whole.daily ? closingDays(whole, ad.id, anchor) : null;
  /* ITS WHOLE RECORD — the lifetime reading, which under V2.1 is no longer
     the score but one of the three things inside Volume & reliability. */
  const hist = withLeadRate(
    diagnoseAd(ad, stats, peer, {
      ...options,
      killLine,
      ranDays: ranDays(whole, ad.id, anchor),
      weights: CURRENT_WEIGHTS,
      skipRecent: true,
      skipStreak: true,
      skipTopGates: true,
    }),
    whole.leads.byAd.get(ad.id)
  );
  /* No daily rows — historyOf() builds a history from aggregates alone, and
     Destinations and the Ask bot both hand it one. Without a window to read,
     the record is the whole reading. */
  const record = scoreOf(hist)?.score ?? null;
  const now = whole.source ? currentVerdict(ad, whole, anchor, record) : null;
  const v = !whole.source
    ? hist
    : !now || scoreOf(now) == null
      ? quietly(hist, anchor, whole.leads.byAd.get(ad.id))
      : withLeadRate(
          { ...now, model: modelOf(record), streakDays: leadStreak(whole, ad.id, anchor) },
          whole.leads.byAd.get(ad.id)
        );
  if (!v || !off) return v;
  const closed = anchor < today ? `judged on its last weeks before it stopped, ${anchor}` : "";
  return { ...v, off: true, closedOn: anchor < today ? anchor : null, note: [closed, v.note].filter(Boolean).join(" · ") };
}

/* ==========================================================================
   SCORE V2 — THE THREE READINGS AND THE BLEND

   See CURRENT_WEIGHTS in diagnose.js for what each is and why. In short:
   90% what the ad is doing over a rolling week, 5% what it has ever done,
   5% whether it is delivering day after day or has gone quiet.

   Only ADS are read this way. Ad sets, campaigns, creatives and stories keep
   the lifetime reading for now — a set is a container for ads rather than a
   thing that has a week of its own, and changing them all at once would have
   made the before-and-after impossible to read.
   ========================================================================== */

/* THE RUN OF DAYS IS NO LONGER A COMPONENT.

   V2 scored it at 5%, as a 0-100 reading of its own. V2.1 has four
   components and this is not one of them — how reliably an ad delivers is
   read inside Volume & reliability, as the share of its days that brought a
   lead at all, which is the same question asked where it belongs.

   The run itself is still carried on every verdict as `streakDays`, because
   the Hot and Cold chips on Ads Data list it. It is a fact about the ad
   rather than a part of its score. */

/* WHAT THE AD IS DOING NOW — see V21_WEIGHTS in diagnose.js.

   This gathers; diagnoseNow scores. Two windows are read: the last
   CURRENT_DAYS for leads and money, and the last SALES_DAYS for sales,
   because a week of sales on this account is a coin toss — nought to three
   a day, so one sale ageing out of the window moved AD116 forty points
   while its lead flow barely changed.

   Day counts come off the daily map rather than the aggregates, because
   "how many days did it sell on" is not a sum of anything. mergedDays adds
   up an ad set's members, so a set is read exactly as an ad is.

   Null when nothing happened in the window at all — no spend and no
   opt-ins. That is not a bad week, it is no week, and adVerdict says so
   rather than scoring it. */
/* THE ACCOUNT'S DAY COUNTS ARE A SUM, NOT A MERGE.

   "How many days did the account run" merged into one map is fourteen —
   somebody spent every day. What the peer side of a day-count comparison
   needs is every ad's own days added up: 756 across the register, against
   which one ad's fourteen is a share. Merging gave every ad a peer baseline
   of 1.0 and took three points off the board.

   Memoised on the history, because it is the same answer for every ad. */
function accountDays(whole, anchor, days) {
  const key = `days~${anchor}~${days}`;
  if (!whole.sums) whole.sums = new Map();
  if (!whole.sums.has(key)) {
    const out = { spendDays: 0, leadDays: 0, saleDays: 0 };
    for (const id of whole.daily?.keys() || []) {
      const one = daysIn(whole, [id], anchor, days);
      out.spendDays += one.spendDays;
      out.leadDays += one.leadDays;
      out.saleDays += one.saleDays;
    }
    whole.sums.set(key, out);
  }
  return whole.sums.get(key);
}

function daysIn(whole, adIds, anchor, days) {
  const byDay = mergedDays(whole, adIds);
  const out = { spend: 0, leads: 0, sales: 0, spendDays: 0, leadDays: 0, saleDays: 0 };
  for (let k = 0; k < days; k += 1) {
    const d = byDay?.get(addDays(anchor, -k));
    if (!d) continue;
    out.spend += d.spend || 0;
    out.leads += d.leads || 0;
    out.sales += d.sales || 0;
    if ((d.spend || 0) > 0) out.spendDays += 1;
    if ((d.leads || 0) > 0) out.leadDays += 1;
    if ((d.sales || 0) > 0) out.saleDays += 1;
  }
  return out;
}

/* The account's own leads-per-sale over the sales window, so "too small to
   have sold yet" tunes itself as the funnel moves instead of being a number
   somebody has to remember to change. */
function leadsPerSaleIn(win) {
  const t = win?.leads?.totals;
  return t && t.converted ? t.paid / t.converted : null;
}

function nowVerdict(whole, anchor, { pick, level, unit, adIds, record, ranDays }) {
  if (!whole.source) return null;
  const w7 = windowOf(whole, addDays(anchor, -(CURRENT_DAYS - 1)), anchor);
  const w14 = windowOf(whole, addDays(anchor, -(SALES_DAYS - 1)), anchor);
  const mine7 = pick(w7.leads);
  const spend7 = pick(w7.spend);
  const mine14 = pick(w14.leads);
  const over = daysIn(whole, adIds, anchor, SALES_DAYS);
  const overAll = accountDays(whole, anchor, SALES_DAYS);
  if (!(mine7?.leads > 0) && !(spend7?.spend > 0)) return null;

  const t7 = w7.leads.totals;
  const t7spend = w7.spend.totals;
  const t14 = w14.leads.totals;
  return diagnoseNow({
    now: { optIns: mine7?.leads || 0, leads: mine7?.paid || 0, spend: spend7?.spend || 0 },
    nowPeer: {
      optIns: Math.max(0, (t7.leads || 0) - (mine7?.leads || 0)),
      leads: Math.max(0, (t7.paid || 0) - (mine7?.paid || 0)),
      spend: Math.max(0, (t7spend.spend || 0) - (spend7?.spend || 0)),
    },
    over: { leads: mine14?.paid || 0, sales: mine14?.converted || 0, saleDays: over.saleDays, spendDays: over.spendDays, leadDays: over.leadDays },
    overPeer: {
      leads: Math.max(0, (t14.paid || 0) - (mine14?.paid || 0)),
      sales: Math.max(0, (t14.converted || 0) - (mine14?.converted || 0)),
      spendDays: Math.max(0, overAll.spendDays - over.spendDays),
      leadDays: Math.max(0, overAll.leadDays - over.leadDays),
    },
    avgLeads: averageWithout(w7.leads, level, [mine7]),
    record,
    leadsPerSale: leadsPerSaleIn(w14),
    killLine: whole.daily ? closingDays(whole, adIds[0], anchor) : null,
    ranDays,
    against: "account",
    unit,
  });
}

/* An ad's own reading, for anything that wants the week on its own. */
export function currentVerdict(ad, whole, anchor, record = null) {
  return nowVerdict(whole, anchor, {
    pick: (aggr) => aggr.byAd.get(ad.id),
    level: "byAd",
    unit: "ad",
    adIds: [ad.id],
    record,
    ranDays: ranDays(whole, ad.id, anchor),
  });
}

/* AN AD SET'S AND A CAMPAIGN'S — THE SAME FOUR COMPONENTS AS AN AD'S.

   A set is read exactly as an ad is, on its members' days added together —
   see mergedDays. Leaving them on a different reading was wrong in the only
   way that matters on screen: an ad set showing 82 above its own ads
   showing 69 and 72 is two scoring systems in one table, and nothing tells
   the reader which is which. One definition, everywhere. */
function spenderVerdict(whole, { pick, level, unit, adIds, evidence }) {
  /* Its whole record, which is the third of the three readings inside
     Volume & reliability. The same lifetime arithmetic as before. */
  const { stats, peer, options } = againstRest(whole, pick, { level, name: unit });
  const hist = withLeadRate(
    diagnoseSpender(stats, peer, options.spend, options.peerSpend, {
      ...options,
      weights: CURRENT_WEIGHTS,
      skipRecent: true,
      skipStreak: true,
      skipTopGates: true,
    }),
    evidence
  );
  if (!whole.source) return hist;
  const anchor = whole.today || todayIso();
  const record = scoreOf(hist)?.score ?? null;
  const now = nowVerdict(whole, anchor, { pick, level, unit, adIds, record, ranDays: null });
  if (!now || scoreOf(now) == null) return quietly(hist, anchor, evidence);
  return withLeadRate({ ...now, model: modelOf(record), streakDays: streakOver(mergedDays(whole, adIds), anchor) }, evidence);
}

/* What the hover card needs to name the windows and the weights, without a
   second copy of either. */
const modelOf = (record) => ({ days: CURRENT_DAYS, salesDays: SALES_DAYS, weights: V21_WEIGHTS, record });

/* NOTHING IN THE WINDOW IS NOT A BAD WEEK.

   An ad that spent nothing and took nothing has no current reading to give,
   and its record cannot stand in for one — a good quarter is not evidence
   that it is working today. It keeps its record, held where thin evidence
   is held. */
function quietly(hist, anchor, evidence) {
  const s = scoreOf(hist)?.score;
  if (s == null) return hist;
  return withLeadRate(
    {
      ...hist,
      score: Math.min(s, CURRENT_GATES[0].cap),
      model: { ...modelOf(s), quiet: true },
      note: [`nothing in the last ${CURRENT_DAYS} days — held at its record`, hist.note].filter(Boolean).join(" · "),
    },
    evidence
  );
}

export const setVerdict = (adset, whole) =>
  spenderVerdict(whole, {
    pick: (agg) => agg.byAdset.get(adset.id),
    level: "byAdset",
    unit: "ad set",
    adIds: (whole.source?.data?.ads || []).filter((a) => a.adsetId === adset.id).map((a) => a.id),
    evidence: whole.leads.byAdset.get(adset.id),
  });

export const campaignVerdict = (campaign, whole) =>
  spenderVerdict(whole, {
    pick: (agg) => agg.byCampaign.get(campaign.id),
    level: "byCampaign",
    unit: "campaign",
    adIds: (whole.source?.data?.ads || []).filter((a) => a.campaignId === campaign.id).map((a) => a.id),
    evidence: whole.leads.byCampaign.get(campaign.id),
  });

/* A creative running as several ads: its ads together, against every other ad. */
export function familyVerdict(family, whole) {
  const recent = recentOf(whole);
  const real = familyHistory(family, whole);
  const weighted = familyHistory(family, recent);
  const own = (leadAgg) => (family?.ads || []).map((ad) => leadAgg.byAd.get(ad.id));
  const v = diagnoseSpender(weighted.leads, without(recent.leads.totals, weighted.leads), weighted.spend, withoutSpend(recent.spend.totals, weighted.spend), {
    avgLeads: averageWithout(recent.leads, "byAd", own(recent.leads)),
    against: "account",
    unit: "ad",
    evidence: real.leads,
    evidenceSpend: real.spend,
  });
  const withRate = withLeadRate(v, real.leads);
  return withRate && (family?.ads || []).length && family.ads.every(isOff) ? { ...withRate, off: true } : withRate;
}

/* THE TWO COUNTS THE SCORE ALREADY HOLDS, HANDED ON AS NUMBERS.

   The ladder's proven-seller route asks for ten paid leads in the week and
   ten sales in the fortnight. Both figures exist here already — the week's
   paid leads are what the score calls its evidence, and the fortnight's
   sales are the numerator of Sales per lead — so they are passed on rather
   than counted a second time. Two counts of the same thing drift, and a
   ladder that disagreed with the score about how many sales an ad made
   would be worse than no route at all.

   Nothing is computed here. */
const salesIn14 = (verdict) => {
  const part = (verdict?.parts || []).find((p) => p.key === "sales");
  return Number.isFinite(part?.sales) ? part.sales : 0;
};

/* Where a verdict puts an ad: best, poor, ordinary, or not scored yet. */
export function standingOf(verdict) {
  const s = scoreOf(verdict);
  if (!s) return { verdict, score: null, early: false, tier: "unscored", leads7: 0, sales14: 0 };
  const early = !!verdict.early;
  const tier = s.score >= BEST_FROM && !early ? "best" : s.score < POOR_UNDER ? "poor" : "ordinary";
  return { verdict, score: s.score, early, tier, leads7: verdict.leads || 0, sales14: salesIn14(verdict) };
}

export const adStanding = (ad, whole) => standingOf(adVerdict(ad, whole));

/* A creative running as several ads, over its whole history.

   mergeStats adds up the leads and the rupees; the early read also wants the
   impressions and the clicks, so the spend bucket is summed here in full
   rather than handed on with only its money in it. */
export function familyHistory(family, whole) {
  const { leads } = mergeStats(family, whole.leads, whole.spend);
  const spend = { spend: 0, impressions: 0, clicks: 0 };
  (family?.ads || []).forEach((ad) => {
    const b = whole.spend?.byAd?.get(ad.id);
    if (!b) return;
    spend.spend += b.spend || 0;
    spend.impressions += b.impressions || 0;
    spend.clicks += b.clicks || 0;
  });
  return { leads, spend };
}
