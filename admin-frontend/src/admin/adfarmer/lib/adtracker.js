/* ==========================================================================
   THE AD TRACKER — every ad's leads, day by day

   For each ad over a window: how many paid, how many reached checkout and
   left (order created), how many tried and were refused (payment failed),
   and what it spent — totalled, and per day, so the page can draw which day
   brought what and the list can rank ads by paid or by free leads.

   Counted the way every other screen counts a lead: by the day the LEAD
   arrived (row.iso), each lead exactly once, paid → failed → created in that
   order (see `add` in lib/leads.js). Spend by the day it went out. Reads the
   register and the two feeds; writes nothing.
   ========================================================================== */

export const TRACK_RANGES = [
  { key: "7", label: "7 days", days: 7 },
  { key: "15", label: "15 days", days: 15 },
  { key: "30", label: "30 days", days: 30 },
  { key: "90", label: "90 days", days: 90 },
  { key: "all", label: "All time", days: null },
];

// Past this many days a column a day is too thin to read, so the chart counts by week.
export const WEEKLY_AFTER = 92;

const DAY = 86400000;
const toMs = (iso) => Date.parse(`${iso}T00:00:00Z`);
const toIso = (ms) => new Date(ms).toISOString().slice(0, 10);
export const addDays = (iso, n) => toIso(toMs(iso) + n * DAY);
export const daysBetween = (from, to) => Math.round((toMs(to) - toMs(from)) / DAY) + 1;

/* The window a range key means, ending today. "All time" starts at the first
   lead or spend day there is. */
export function rangeOf(key, today, leadRows = [], spendRows = []) {
  const pick = TRACK_RANGES.find((r) => r.key === key) || TRACK_RANGES[0];
  if (pick.days) return { from: addDays(today, -(pick.days - 1)), to: today };
  let first = today;
  [leadRows, spendRows].forEach((rows) =>
    (rows || []).forEach((r) => {
      if (r.iso && r.iso < first) first = r.iso;
    })
  );
  return { from: first, to: today };
}

const blank = () => ({ leads: 0, paid: 0, created: 0, failed: 0, spend: 0 });

function tally(bucket, row) {
  bucket.leads += 1;
  if (row.paid) bucket.paid += 1;
  else if (row.failed) bucket.failed += 1;
  else bucket.created += 1;
}

/* Every ad's figures in the window: totals plus a map of day → figures.
   Keyed by the ad number (AD054), the one thing a lead row, a spend row
   and the register all carry. */
export function trackAds(leadRows, spendRows, { from, to }) {
  const out = new Map();
  const at = (number) => {
    const key = String(number).toUpperCase();
    if (!out.has(key)) out.set(key, { ...blank(), byDay: new Map() });
    return out.get(key);
  };
  const dayOf = (rec, iso) => {
    if (!rec.byDay.has(iso)) rec.byDay.set(iso, blank());
    return rec.byDay.get(iso);
  };
  const inside = (iso) => iso && iso >= from && iso <= to;

  (leadRows || []).forEach((r) => {
    if (r.convOnly || !r.adNumber || !inside(r.iso)) return;
    const rec = at(r.adNumber);
    tally(rec, r);
    tally(dayOf(rec, r.iso), r);
  });
  (spendRows || []).forEach((r) => {
    const amount = Number(r.spend) || 0;
    if (!amount || !r.adNumber || !inside(r.iso)) return;
    const rec = at(r.adNumber);
    rec.spend += amount;
    dayOf(rec, r.iso).spend += amount;
  });
  return out;
}

/* SEVERAL ADS AS ONE — an ad set is its ads added together, day by day.
   Each ad's record is the one trackAds made, so the set's figures are the
   same leads counted once, never a second count that could disagree. */
export function mergeTracks(recs) {
  const out = { ...blank(), byDay: new Map() };
  (recs || []).forEach((rec) => {
    if (!rec) return;
    ["leads", "paid", "created", "failed", "spend"].forEach((k) => (out[k] += rec[k] || 0));
    rec.byDay.forEach((day, iso) => {
      if (!out.byDay.has(iso)) out.byDay.set(iso, blank());
      const into = out.byDay.get(iso);
      ["leads", "paid", "created", "failed", "spend"].forEach((k) => (into[k] += day[k] || 0));
    });
  });
  return out;
}

/* The columns the chart draws: one per day, or one per week past
   WEEKLY_AFTER days — each with its own figures (zeros where nothing came
   in, so a quiet day is a gap you can see rather than a day that vanished). */
export function columnsFor(rec, { from, to }) {
  const span = daysBetween(from, to);
  const weekly = span > WEEKLY_AFTER;
  const step = weekly ? 7 : 1;
  const cols = [];
  for (let start = from; start <= to; start = addDays(start, step)) {
    const end = weekly ? (addDays(start, 6) < to ? addDays(start, 6) : to) : start;
    const col = { from: start, to: end, ...blank() };
    for (let d = start; d <= end; d = addDays(d, 1)) {
      const day = rec?.byDay.get(d);
      if (!day) continue;
      col.leads += day.leads;
      col.paid += day.paid;
      col.created += day.created;
      col.failed += day.failed;
      col.spend += day.spend;
    }
    cols.push(col);
  }
  return { cols, weekly };
}

// The column with the most paid leads (the most leads of any kind if none paid), for the "best day" figure.
export function bestColumn(cols) {
  let best = null;
  cols.forEach((c) => {
    if (!c.leads) return;
    if (!best || c.paid > best.paid || (c.paid === best.paid && c.leads > best.leads)) best = c;
  });
  return best;
}
