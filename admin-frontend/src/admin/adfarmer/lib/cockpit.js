/* ==========================================================================
   THE DASHBOARD'S READING

   Every figure the Dashboard puts on screen, worked out once, here, so the
   page itself only has to draw. Nothing is computed fresh: this reads the
   snapshot the rest of the app already builds, so a number on the Dashboard
   and the same number on Results or in the Ask panel cannot drift apart.

   TWO DECISIONS WORTH KNOWING ABOUT.

   The headline is the LAST SEVEN DAYS, not today. Today is a few hours old
   until the evening, so setting it against a whole yesterday shows a
   collapse every morning and a recovery every night — a dashboard that
   lies twice a day. Seven days against the seven before is like for like
   at any hour. Today still gets its own line, clearly marked as unfinished.

   A rise is not the same as good. Spend going up is neither, on its own:
   it is what you told Meta to do. CPL going up is bad, CPL going down is
   good, and that is the opposite of every other figure here. `better` on
   each measure carries that, so the colour on the screen comes from the
   measure's own direction rather than from the sign of the change.
   ========================================================================== */

import { NO_CODE_KEY as NO_CODE } from "./rollup.js";
import { roasFrom } from "./roas.js";

const round = (n) => Math.round((Number(n) || 0) * 100) / 100;

/* The seven, in the order a person moves: what went out, who opted in, who
   paid (a LEAD), who did not (a FREE lead: order created or payment failed),
   what a lead cost, what became a programme, and what the lot returned.

   What a CUSTOMER cost (spend ÷ programme sales) rides under the Sales tile
   rather than as a tile of its own — see `extra` in tiles(). */
export const KPIS = [
  { key: "spend", label: "Spend", money: true, better: "none", hint: "What Meta charged over the window" },
  { key: "optIns", label: "Opt-ins", better: "high", hint: "Everyone who started a checkout — leads and free leads together" },
  { key: "leads", label: "Leads", better: "high", hint: "Opt-ins who paid the ₹199 checkout" },
  { key: "free", label: "Free leads", better: "none", hint: "Opt-ins who did not pay: order created or payment failed" },
  { key: "cpl", label: "CPL", money: true, better: "low", hint: "Spend ÷ leads. Lower is better, so a fall is green" },
  { key: "sales", label: "Sales", better: "high", hint: "Programme sales traced back to these ads. Under it: spend ÷ sales, what one customer cost to win" },
  { key: "roas", label: "ROAS", better: "high", hint: "Programme revenue ÷ (spend − tripwire). Higher is better; 1.0 = the ad cost is paid back" },
];

/* The change between two windows, as a fraction. Null where there is no
   honest answer: nothing to compare against, or nothing to compare. */
export function change(now, was) {
  if (now == null || was == null || !was) return null;
  return (now - was) / was;
}

/* Which way the change should read on screen. A measure whose `better` is
   "none" is always neutral however far it moves. */
export function tone(better, pct) {
  if (pct == null || better === "none" || Math.abs(pct) < 0.005) return "flat";
  const up = pct > 0;
  if (better === "low") return up ? "bad" : "good";
  return up ? "good" : "bad";
}

// ROAS on every screen: programme revenue / (spend - tripwire), two places of decimal - see lib/roas.js.
const roas2 = (r) => (r == null ? null : Math.round(r * 100) / 100);
export const roasOf = (f) => (f ? roas2(roasFrom(f.spend, f.tripwire, f.programme)) : null);

function valuesOf(f) {
  if (!f) return null;
  return {
    spend: f.spend,
    leads: f.leads,
    cpl: f.cpl,
    sales: f.sales,
    optIns: f.optIns,
    // Everyone who opted in and did not pay.
    free: f.optIns != null && f.leads != null ? Math.max(0, f.optIns - f.leads) : null,
    roas: roasOf(f),
    // No sales, no cost per sale — not a nought, which would read as free.
    cac: f.sales ? round(f.spend / f.sales) : null,
  };
}

/* The tiles: this window, the one before it, and how to colour the
   difference. */
/* `against` may be null, and that is a real answer rather than a missing
   one: the snapshot holds the seven days before last week, but nothing
   before the last fortnight or the last month. Falling back to prev7 there
   would set thirty days against seven and call the difference a rise —
   the same false comparison this page avoids by not pitting a part-day
   against a whole one. No window, no change: the figure stands alone. */
export function tiles(snap, { window = "last7", against = "prev7" } = {}) {
  const now = valuesOf(snap?.account?.[window]);
  const was = against ? valuesOf(snap?.account?.[against]) : null;
  if (!now) return [];
  return KPIS.map((k) => {
    const pct = change(now[k.key], was ? was[k.key] : null);
    // The Sales tile also says what one sale cost (Final CAC), which has no tile of its own.
    const extra = k.key === "sales" ? now.cac : null;
    return { ...k, value: now[k.key], was: was ? was[k.key] : null, pct, tone: tone(k.better, pct), extra };
  });
}

/* TODAY, SAID PLAINLY AS UNFINISHED.

   Its own strip rather than a tile, because it cannot be compared with
   anything on equal terms until midnight. */
export function todayLine(snap) {
  const t = valuesOf(snap?.account?.today);
  const y = valuesOf(snap?.account?.yesterday);
  if (!t) return null;
  return { ...t, yesterday: y };
}

/* THE MONTH, AND WHETHER IT IS GOING TO GET THERE.

   `atThisPaceByMonthEnd` is the snapshot's own projection — the days
   already closed, carried forward at the rate they were run at. A target
   set on a board card turns that into a verdict; with no target there is
   still a pace worth showing, just nothing to hold it against. */
export function pace(snap) {
  const m = snap?.month;
  if (!m) return null;
  const target = (m.targets || [])[0] || null;
  const projected = m.atThisPaceByMonthEnd;
  return {
    leads: m.leads,
    spend: m.spend,
    sales: m.sales,
    cpl: m.cpl,
    perDay: m.leadsPerClosedDay,
    daysGone: m.daysGone,
    daysInMonth: m.daysInMonth,
    daysLeft: m.daysLeftAfterToday,
    projected,
    target: target ? target.target : null,
    card: target ? target.card : null,
    // How far round the ring: against the target if there is one, else how
    // much of the month has been run.
    done: target && target.target ? Math.min(1, m.leads / target.target) : m.daysGone / m.daysInMonth,
    expected: target ? target.expectedByToday : null,
    ahead: target ? target.aheadBy : null,
    needPerDay: target ? target.needPerDayFromToday : null,
    willMake: target && target.target ? projected >= target.target : null,
    // What the card asks of today. Null follows the month — see
    // suggestedDayTarget in lib/pace.js.
    dayTarget: target ? target.dayTarget : null,
    // Leads still wanted this month, which is the figure the board's card
    // leads with and the one you actually act on.
    left: target && target.target ? Math.max(0, target.target - m.leads) : null,
    /* THE MONTH IN WEEKS — see the same note in snapshot.js. The ring says
       581 of 1,500 and nothing about how that got there, and four weeks of
       150 is a different month from 580 in the first fortnight.

       Each week is asked for its share of the DAYS, so a ten-day fourth week
       wants ten days' worth and is not failed for being long. Rounded, and
       the rounding is allowed to leave the four not summing to exactly the
       target: a week's bar is read against its own line, and nudging the
       last one to absorb the remainder would make that line a lie. */
    weeks: weeksOf(m, target),
  };
}

/* THE WEEKS, EACH ASKED FOR WHAT IS LEFT WHEN IT STARTS.

   The first version gave every week the same flat share of the month —
   1,500 over 31 days is 339 a week — and left it there. Two things were
   wrong with that, and they are the same thing twice.

   A week that beat its share should make the next one easier, because the
   month is the promise and 384 in week one really does mean fewer are
   needed afterwards. And a week that fell short should make the next one
   harder, because that is what catching up IS — the whole reason for
   wanting a weekly indicator at all. Against a flat 339 every week, a bad
   week and the recovery after it look identical to two ordinary weeks.

   So each week is asked for what is left of the month, spread over the days
   that are left, times its own days. Walked in order off the ACTUAL leads,
   which means a week that has closed keeps the number it was judged on —
   the walk reproduces it — while the weeks ahead move as the month moves.

   Once the target is met there is nothing left to ask, and a week asked for
   nothing has made it. That is not a bug to guard against: the month is
   done, and the ring should say so rather than inventing a bar to clear. */
function weeksOf(m, target) {
  const weeks = m.weeks || [];
  const want = target?.target || null;
  if (!want) return weeks.map((w) => ({ ...w, want: null, made: null, share: 0 }));

  let left = want;
  let daysLeft = weeks.reduce((n, w) => n + w.days, 0) || m.daysInMonth || 1;

  return weeks.map((w) => {
    const asked = daysLeft > 0 ? Math.max(0, Math.round((left * w.days) / daysLeft)) : 0;
    /* A CLOSED WEEK IS SUBTRACTED ON ITS FACTS, AN OPEN ONE ON ITS PLAN.

       Taking the actuals off every week put the half-finished current one
       through as though it had ended on Tuesday, loading the shortfall
       nobody had made yet onto the weeks after it. So a week that has ended
       hands on what it really did, and one that has not hands on what it
       was asked for. The four then always sum to the target, and the week
       ahead only gets harder once the week before it has actually finished
       short. */
    left -= w.done ? w.leads : asked;
    daysLeft -= w.days;
    return {
      ...w,
      want: asked,
      // Only a week that is over can be said to have been made or missed.
      made: w.done ? w.leads >= asked : null,
      share: asked > 0 ? Math.min(1, w.leads / asked) : w.done || w.now ? 1 : 0,
    };
  });
}

/* The daily series, trimmed to the window the chart is showing and given
   the running numbers the bars and the line are drawn from. */
export function series(snap, days = 30, window = "last7") {
  /* A CHOSEN RANGE IS ITS OWN LIST, NOT THE TAIL OF ANOTHER ONE.

     The fixed windows all end today, so the chart could take the last 7,
     14 or 30 rows of one thirty-day series. A chosen range need not end
     today — last month ends on the 30th — and taking its length off the
     end of that series would draw this month under last month's name. So
     the snapshot builds the picked range as a series of its own, and this
     reads that one whole instead of slicing. */
  const all = (window === "pick" ? snap?.dailyPick : snap?.daily) || [];
  const rows = window === "pick" ? all : all.slice(Math.max(0, all.length - days));
  return rows.map((d) => ({
    ...d,
    cpl: d.leads ? round(d.spend / d.leads) : null,
    cac: d.sales ? round(d.spend / d.sales) : null,
    rate: d.optIns ? d.leads / d.optIns : null,
    free: Math.max(0, (d.optIns || 0) - (d.leads || 0)),
    // A day's own return, on the same terms the tiles use.
    roas: roas2(roasFrom(d.spend, d.tripwire, d.programme)),
  }));
}

/* The eight lanes, in the order a morning reads them: what is waiting on
   you first, what is fine last. The counts come from Moves, so the
   Dashboard and the Playbook cannot disagree about how many are waiting. */
export const LANES = [
  { key: "promote", label: "to promote", tone: "win", note: "earned a place in a Winner set" },
  { key: "retire", label: "to retire", tone: "danger", note: "past the kill line" },
  { key: "silent", label: "live but silent", tone: "warn", note: "on air, taking nothing" },
  { key: "starved", label: "barely delivering", tone: "warn", note: "spending too little to be judged" },
  { key: "lowspend", label: "never funded", tone: "quiet", note: "built, never given money" },
  { key: "fresh", label: "in their first 7 days", tone: "quiet", note: "too new to call" },
  { key: "wait", label: "too early", tone: "quiet", note: "not enough evidence yet" },
  { key: "hold", label: "running well enough", tone: "calm", note: "nothing to do" },
];

/* SETTING THE MONTH'S TARGET FROM THE RING.

   The target already lives in one place — a board card of kind "target" —
   and the ring reads it from there. So the ring edits that same card
   rather than keeping a second number of its own, and the board and the
   Dashboard cannot end up disagreeing about what the month is for.

   With no target card yet, one is made. It is a real card and shows up on
   the board like any other, which is the point: the target is a thing you
   own, not a setting buried in this page. Removing it is done by deleting
   that card, where everything else about it is done. */
export function setMonthTarget(cards, target, { id } = {}) {
  const list = Array.isArray(cards) ? cards : [];
  const n = Math.max(0, Math.round(Number(target) || 0));
  const at = list.findIndex((c) => c && c.kind === "target");
  if (at >= 0) return list.map((c, i) => (i === at ? { ...c, target: n } : c));
  if (!n) return list;
  const used = new Set(list.map((c) => c && c.id));
  let made = id || `card${list.length + 1}`;
  while (used.has(made)) made = `${made}x`;
  return [...list, { id: made, kind: "target", scope: "all", days: 7, top: 5, size: "s", colour: "forest", target: n }];
}

// The lanes that are actually asking for something, for the count on the tab.
export const WAITING = ["promote", "retire", "silent", "starved"];
export const waitingCount = (counts) => WAITING.reduce((n, k) => n + (counts?.[k] || 0), 0);

/* ==========================================================================
   THE FOUR READINGS UNDER THE FOLD

   The tiles say how the account is doing. These say where it is coming
   from: which ad sets the money went to, what happens to a person between
   the opt-in and the programme, which days of the week actually work, and
   the ads themselves in a row you can read across.
   ========================================================================== */

/* WHERE THE MONEY WENT.

   Spend by ad set for the window, biggest first, with everything past the
   sixth gathered into one slice. A donut with fourteen slices is a colour
   chart, not an answer. */
/* NOTHING DRAWS THIS TODAY. The card that did now shows what is running by
   category instead — see liveByKind below. Kept because it is a correct and
   tested reading of the snapshot, and the question it answers is a real one;
   it is simply not the one that card is asked. */
export function spendShare(snap, { window = "last7", top = 6 } = {}) {
  const rows = (snap?.sets || [])
    .map((s) => ({ code: s.set, name: s.name, ...(s[window] || {}) }))
    .filter((s) => s.spend > 0)
    .sort((a, b) => b.spend - a.spend);
  const total = rows.reduce((n, r) => n + r.spend, 0);
  if (!total) return { total: 0, slices: [] };

  const head = rows.slice(0, top);
  const tail = rows.slice(top);
  const slices = head.map((r) => ({
    code: r.code,
    name: r.name,
    spend: r.spend,
    leads: r.leads || 0,
    cpl: r.cpl ?? null,
    share: r.spend / total,
  }));
  if (tail.length) {
    const spend = tail.reduce((n, r) => n + r.spend, 0);
    const leads = tail.reduce((n, r) => n + (r.leads || 0), 0);
    slices.push({
      code: null,
      name: `${tail.length} more ad set${tail.length === 1 ? "" : "s"}`,
      spend,
      leads,
      cpl: leads ? round(spend / leads) : null,
      share: spend / total,
      rest: true,
    });
  }
  return { total: round(total), slices };
}

/* ==========================================================================
   WHAT IS RUNNING, BY CATEGORY

   How many testimonials are live, how many reels, how many plain OG ads —
   counted across the whole account rather than per ad set, because a
   testimonial is a testimonial whether it is sitting in a winner set, a
   retest or the graveyard. The lane an ad is in is a decision about that ad;
   its category is what the ad IS.

   The category comes off the register's own kind flags, carried onto each
   snapshot ad as `kind` — Testimonial, Reels, Carousel, Post, or "OG Ads"
   for an ad with no kind, which is what an ad with no kind is. Checked
   against the names on 7 October: all 48 live ads agreed with the segment
   in their own ad name, so there is one answer here and not two.

   THE MONEY BESIDE EACH COUNT IS THAT CATEGORY'S LIVE ADS ONLY. Adding in
   what its switched-off ads spent would put money against a count that does
   not include them, and the row would be describing two different sets of
   ads at once. Everything on a row is about the same ads.

   Read off snap.kinds rather than counted from snap.ads, because that list
   is capped at MAX_ADS and sorted by spend — so an ad built this morning
   with nothing spent falls off the end of it. See the comment in
   snapshot.js, and the day the Dashboard said 47 live creatives where the
   register held 48. */
export function liveByKind(snap, { window = "last7" } = {}) {
  const rows = snap?.kinds || [];
  const live = rows.reduce((n, r) => n + (r.live || 0), 0);
  const slices = rows
    .map((r) => {
      const f = r[window] || {};
      return {
        kind: r.kind,
        live: r.live || 0,
        // Which sets this category is sitting in, fullest first.
        sets: r.sets || [],
        spend: f.spend || 0,
        optIns: f.optIns || 0,
        leads: f.leads || 0,
        sales: f.sales || 0,
        cpl: f.cpl ?? null,
        share: live ? (r.live || 0) / live : 0,
      };
    })
    /* Most live first. A donut of counts is read for its biggest wedge, and
       ordering by spend instead would put a category of one expensive ad
       above a category of twenty. */
    .sort((a, b) => b.live - a.live || b.spend - a.spend || a.kind.localeCompare(b.kind));

  /* THE WHOLE, BESIDE THE PARTS. Five rows of money with no total is five
     figures a reader adds up themselves to find out whether the categories
     account for what the account spent. The CPL is the total spend over the
     total leads, never the mean of the rows' CPLs — Reels bought nothing on
     ₹164, and a mean would let that nothing count as much as the ₹1.5L row. */
  const totals = slices.reduce(
    (t, s) => ({
      spend: t.spend + s.spend,
      optIns: t.optIns + s.optIns,
      leads: t.leads + s.leads,
      sales: t.sales + s.sales,
    }),
    { spend: 0, optIns: 0, leads: 0, sales: 0 }
  );
  totals.spend = round(totals.spend);
  totals.cpl = totals.leads ? round(totals.spend / totals.leads) : null;

  return { live, slices, totals };
}

/* WHAT HAPPENS TO A PERSON.

   Three steps, because that is the business: a checkout is started, ₹199
   is paid, and some of those buy the programme. The rate
   between two steps is the thing worth looking at — a wide top and a
   narrow middle is a different problem from a narrow top. */
export function funnel(snap, { window = "last7" } = {}) {
  const w = snap?.account?.[window];
  if (!w) return null;
  const optIns = w.optIns || 0;
  const leads = w.leads || 0;
  const sales = w.sales || 0;
  return {
    steps: [
      { key: "optIns", label: "Opt-ins", note: "checkout started", value: optIns, of: 1 },
      { key: "leads", label: "Leads", note: "₹199 paid", value: leads, of: optIns ? leads / optIns : 0 },
      { key: "sales", label: "Sales", note: "programme bought", value: sales, of: optIns ? sales / optIns : 0 },
    ],
    // The two rates, each against the step directly above it.
    leadRate: optIns ? leads / optIns : null,
    saleRate: leads ? sales / leads : null,
    costPerSale: sales ? round(w.spend / sales) : null,
    earned: w.programme || null,
  };
}

/* WHICH DAYS WORK.

   Averaged per weekday, never totalled: a thirty-day window holds four of
   some weekdays and five of others, so totals would make whichever day
   came round five times look like the best day of the week. */
const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export function weekdays(snap, { days = 28, window = "last7" } = {}) {
  // The picked range, whole, for the same reason series() takes it whole.
  const rows = (window === "pick" ? snap?.dailyPick || [] : (snap?.daily || []).slice(-days)).filter((d) => d.iso);
  const bins = DAY_NAMES.map((name, i) => ({ i, name, days: 0, leads: 0, spend: 0, optIns: 0 }));
  rows.forEach((d) => {
    const at = new Date(`${d.iso}T12:00:00`);
    const bin = bins[at.getDay()];
    if (!bin) return;
    bin.days += 1;
    bin.leads += d.leads || 0;
    bin.spend += d.spend || 0;
    bin.optIns += d.optIns || 0;
  });
  // Monday first: a week that starts on Sunday reads oddly for a work week.
  const order = [1, 2, 3, 4, 5, 6, 0];
  const out = order
    .map((i) => bins[i])
    .map((b) => ({
      name: b.name,
      days: b.days,
      leads: b.days ? Math.round((b.leads / b.days) * 10) / 10 : null,
      spend: b.days ? round(b.spend / b.days) : null,
      cpl: b.leads ? round(b.spend / b.leads) : null,
    }));
  const best = out.reduce((a, b) => ((b.leads ?? -1) > (a?.leads ?? -1) ? b : a), null);
  return { bars: out, best: best && best.leads ? best.name : null };
}

/* WHICH CREATIVE WORKS.

   The concept and format rollups the snapshot already builds — an ad's
   idea and the shape it was cut into — ranked by the leads they brought.
   Nothing else on this page asks that question: the ad sets say where the
   money went and the ads say which ones, but neither says whether it is
   the testimonial or the reel that is doing the work.

   The snapshot rolls these up over seven days and thirty, and nothing in
   between, so a fortnight is answered with the month and says so rather
   than being quietly given the week.
*/
export function creative(snap, { kind = "concept", window = "last7", top = 4 } = {}) {
  /* Three dimensions now, picked by name rather than by a pair of ternaries
     that had to be kept in step with each other. */
  const POOLS = { format: "formats", persona: "personas", concept: "concepts" };
  const which = POOLS[kind] || POOLS.concept;
  const pool = snap?.[which];
  /* Three rollups exist now: the week, the month, and whichever range was
     picked. A fortnight is still answered with the month and says so. */
  const key = window === "pick" ? "pick" : window === "last7" ? "last7" : "last30";
  const names = new Map((snap?.labels?.[which] || []).map((c) => [c.code, c.label]));
  const all = (pool?.[key] || [])
    .filter((r) => r.spend > 0 || r.leads > 0)
    /* Ads with no concept or format on them roll into one bucket, whose
       key is a sentinel — "__none__" — that the snapshot hands through
       as the code when there is no short code to print. It is a real row
       and worth seeing, but not under that name. */
    .map((r) => (r.code === NO_CODE ? { ...r, code: "No code", name: r.label || "No code on the ad", none: true } : r))
    .map((r) => ({ ...r, name: names.get(r.code) || r.name || r.label || r.code }))
    .sort((a, b) => (b.leads || 0) - (a.leads || 0) || (b.spend || 0) - (a.spend || 0));
  const best = all.reduce((n, r) => Math.max(n, r.leads || 0), 0);
  /* NOTHING TO GROUP BY.

     codeRollup puts an ad with no code of this sort into a bucket for its
     kind — a testimonial with no angle on it is still a testimonial, and
     burying it would hide more than it tidied. That is right for angle and
     format, where most ads carry a code and the fallbacks are the gaps.

     It is wrong when NO ad carries one. A persona dimension on an account
     that has never tagged one would otherwise fill with the kind labels
     wearing a heading that is not theirs, which reads as an answer rather
     than as an empty shelf. So the panel is told when not one row here is a
     code somebody actually set. */
  const coded = all.some((r) => r.coded);
  return {
    window: key,
    rows: all.slice(0, top).map((r) => ({ ...r, share: best ? (r.leads || 0) / best : 0 })),
    count: all.length,
    coded,
  };
}
