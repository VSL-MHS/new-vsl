/* ==========================================================================
   DATE RANGES

   Everything here works on "YYYY-MM-DD" strings and never touches
   toISOString(). That is not fussiness: the app already lost a day's figures
   to a UTC round-trip once, when a payment at a quarter past midnight was
   counted as the previous day's. Dates in this app are calendar dates —
   the day the ads ran, in the place they ran — not instants.

   A Date object appears only to do arithmetic that months and leap years
   make awkward, and it is built at midday local so an hour of daylight
   saving in either direction cannot tip it into a neighbouring day.
   ========================================================================== */

const pad = (n) => String(n).padStart(2, "0");

export function isoOf(date) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function dateOf(iso) {
  const [y, m, d] = String(iso).split("-").map(Number);
  return new Date(y, m - 1, d, 12);
}

export function todayIso() {
  return isoOf(new Date());
}

/* WHAT DAY IT IS SOMEWHERE ELSE.

   Meta reports spend by the ad ACCOUNT's day, in the account's own
   timezone, and the browser reading the screen may be on a different one.
   Comparing a date Meta gave us against this browser's today is comparing
   two calendars, and near midnight they disagree — which is exactly when
   anyone is looking at that line.

   Falls back to this browser's own day when there is no zone to use or the
   zone is one Intl does not know, because a wrong-looking date is better
   than a crash. */
export function dayIn(timezone, when = new Date()) {
  if (!timezone) return isoOf(when);
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(when);
  } catch {
    return isoOf(when);
  }
}

/** Whole days from one ISO date to another, positive when `to` is later. */
export function daysBetween(from, to) {
  const a = Date.parse(`${from}T00:00:00Z`);
  const b = Date.parse(`${to}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.round((b - a) / 86400000);
}

export function addDays(iso, n) {
  const d = dateOf(iso);
  d.setDate(d.getDate() + n);
  return isoOf(d);
}

export function addMonths(iso, n) {
  const d = dateOf(iso);
  const wanted = d.getMonth() + n;
  d.setDate(1);
  d.setMonth(wanted);
  return isoOf(d);
}

export function startOfMonth(iso) {
  return `${iso.slice(0, 7)}-01`;
}

export function endOfMonth(iso) {
  const d = dateOf(startOfMonth(iso));
  d.setMonth(d.getMonth() + 1);
  d.setDate(0);
  return isoOf(d);
}

// Weeks run Sunday to Saturday, matching the calendar grid and Ads Manager.
export function startOfWeek(iso) {
  return addDays(iso, -dateOf(iso).getDay());
}

export function clamp(iso, min, max) {
  if (min && iso < min) return min;
  if (max && iso > max) return max;
  return iso;
}

/* -------------------------------------------------------------------------
   Presets

   The same list Ads Manager offers, in the same order, because this screen
   is read side by side with that one and a different vocabulary would make
   the two harder to reconcile, not easier.

   "Maximum" is bounded by the data rather than the calendar: there is no
   sense offering a range that reaches back before the first lead.
   ------------------------------------------------------------------------- */

export function buildPresets(today = todayIso(), bounds = {}) {
  const yesterday = addDays(today, -1);
  const thisWeek = startOfWeek(today);
  const lastWeek = addDays(thisWeek, -7);
  const lastMonthDay = addDays(startOfMonth(today), -1);

  const list = [
    { key: "today", label: "Today", from: today, to: today },
    { key: "yesterday", label: "Yesterday", from: yesterday, to: yesterday },
    { key: "both", label: "Today and yesterday", from: yesterday, to: today },
    /* Inclusive and ending TODAY, the same as the chips on every screen. These
       used to end yesterday, so "Last 14 days" on Results and "14 days" on
       the Dashboard were two different fortnights with the same name, and
       the figures under them could not match. */
    { key: "last7", label: "Last 7 days", from: addDays(today, -6), to: today },
    { key: "last14", label: "Last 14 days", from: addDays(today, -13), to: today },
    { key: "last28", label: "Last 28 days", from: addDays(today, -27), to: today },
    { key: "last30", label: "Last 30 days", from: addDays(today, -29), to: today },
    { key: "thisWeek", label: "This week", from: thisWeek, to: today },
    { key: "lastWeek", label: "Last week", from: lastWeek, to: addDays(lastWeek, 6) },
    { key: "thisMonth", label: "This mon", from: startOfMonth(today), to: today },
    { key: "lastMonth", label: "Last mon", from: startOfMonth(lastMonthDay), to: lastMonthDay },
  ];

  if (bounds.min && bounds.max) {
    list.push({ key: "maximum", label: "Max", from: bounds.min, to: bounds.max });
  }
  return list;
}

/* THE FOUR SPANS THE SCREENS OFFER AS CHIPS

   Separate from the presets above, which are the calendar's own list —
   its "Last N days" end today too, so the two can never disagree. These are the ones a chip can be, and they
   are INCLUSIVE and end TODAY: "7 days" is today and the six before it —
   what the strip means by it, and what Ads Manager means by it. The
   alternative reading is defensible, and picking it would put the same words
   on two different windows inside one app, which is worse than either. */
export const SPANS = [
  /* First, because it is the one asked for most and the one that was
     hardest to reach: on a phone these live in a row you swipe, and today
     was behind the calendar -- two taps and a scroll for the question people
     open the page with. One day, so from and to are both today. */
  /* Same row as the admin app's date filter: 1D · 7D · 15D · 30D, then Custom
     (the calendar) — All time lives in Custom's card as "Maximum". */
  /* 2026-11-24, the app-wide layout: 1D · 7D · This month · Last month, then
     Custom (15 / 30 days stay reachable in its card). `range(today)` gives
     each chip's from/to, so month chips work like the day ones. */
  { key: "1", days: 1, label: "1D", title: "Today", range: (t) => ({ from: t, to: t }) },
  { key: "7", days: 7, label: "7D", title: "Last 7 days", range: (t) => ({ from: addDays(t, -6), to: t }) },
  { key: "thisMonth", label: "This mon", title: "This month", range: (t) => ({ from: startOfMonth(t), to: t }) },
  { key: "lastMonth", label: "Last mon", title: "Last month",
    range: (t) => { const end = addDays(startOfMonth(t), -1); return { from: startOfMonth(end), to: end } } },
];

// All time is the ABSENCE of a range, not a very long one — every screen
// reads an empty from/to as "everything", so this must produce that.
export const spanRange = (days, today = todayIso()) =>
  days ? { from: addDays(today, -(days - 1)), to: today } : { from: "", to: "" };

/* Which chip the current range happens to be, so a window picked in the
   calendar that lands on the last 7 days lights that chip rather than
   looking custom — the same courtesy matchPreset does for the presets. */
export function spanOf(from, to, today = todayIso()) {
  if (!from && !to) return "all";
  return SPANS.find((sp) => { const r = sp.range(today); return from === r.from && to === r.to })?.key || "";
}

// Which preset, if any, a range happens to be. Lets a hand-picked range that
// lands on "Last 7 days" light that row up rather than looking custom.
export function matchPreset(from, to, presets) {
  if (!from && !to) return "all";
  return presets.find((p) => p.from === from && p.to === to)?.key || null;
}

/* -------------------------------------------------------------------------
   The grid
   ------------------------------------------------------------------------- */

export const WEEKDAYS = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"];

/* Six rows always, so the panel does not change height as you page through
   months — a calendar that jumps when you click the arrow is a calendar you
   have to re-find your place in every time. */
export function monthGrid(anchorIso) {
  const first = dateOf(startOfMonth(anchorIso));
  const month = first.getMonth();
  const start = addDays(isoOf(first), -first.getDay());
  const weeks = [];
  for (let w = 0; w < 6; w += 1) {
    weeks.push(
      Array.from({ length: 7 }, (_, d) => {
        const iso = addDays(start, w * 7 + d);
        return { iso, day: dateOf(iso).getDate(), outside: dateOf(iso).getMonth() !== month };
      })
    );
  }
  return weeks;
}

export function monthLabel(iso) {
  return dateOf(iso).toLocaleDateString(undefined, { month: "long", year: "numeric" });
}

/* -------------------------------------------------------------------------
   Reading a range back
   ------------------------------------------------------------------------- */

export function formatDay(iso) {
  return dateOf(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}

export function describeRange(from, to) {
  if (!from && !to) return "All time";
  if (from && to && from === to) return formatDay(from);
  if (from && to) return `${formatDay(from)} – ${formatDay(to)}`;
  return from ? `From ${formatDay(from)}` : `Until ${formatDay(to)}`;
}

export function countDays(from, to) {
  if (!from || !to) return null;
  return Math.round((dateOf(to) - dateOf(from)) / 86400000) + 1;
}

/* A click lands on whichever end of the range makes sense: the first click of
   a new selection starts one, the second closes it, and picking a day before
   the open start swaps the two rather than refusing. */
export function nextSelection(current, iso) {
  const { from, to, picking } = current;
  if (!picking || !from || to) return { from: iso, to: null, picking: true };
  return from <= iso ? { from, to: iso, picking: false } : { from: iso, to: from, picking: false };
}

/* WHEN AN AD WAS MADE, AS A COLUMN SHOWS IT.

   Short and stable, because the column is scanned down rather than read:
   "1 Aug" lines up with "14 Aug" in a way "01/08/2026" does not, and the
   year only earns its place when the ad is not from this one. Shared by
   Ads Data and Results so the same ad reads the same date on both. */
const MADE_DAY = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short" });
const MADE_DAY_YEAR = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric" });

export function madeOn(iso, thisYear = new Date().getFullYear()) {
  if (!iso) return "—";
  const d = new Date(`${iso}T00:00:00`);
  if (Number.isNaN(d.getTime())) return "—";
  return (d.getFullYear() === thisYear ? MADE_DAY : MADE_DAY_YEAR).format(d);
}
