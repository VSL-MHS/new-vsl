/* -------------------------------------------------------------------------
   A PLAN BELONGS TO A MONTH

   There was one plan. Typing into it in October wrote over what September
   had been planned at, and September was gone — so the register could say
   what an ad set spent but never what it had been meant to spend.

   A plan is filed under its month now. The month you are in opens by
   default and is the one you can type in; the months behind it are kept and
   can be read, not edited, because a plan you can still change is not a
   record of what you planned.

   THE PHASES ARE YOURS

   They used to be a count — pick four and the month was cut in four. You
   cannot say "the first week slow, then two weeks hard, then hold" that
   way without picking a number that happens to divide right. So a phase is
   an entry in a list: add one where you want it, give it its own days and
   its own budget, remove it when the month turns out otherwise.

   NOTHING HERE BACK-SOLVES

   A budget typed in stays typed in. Leads are worked out from it and are
   never an input, because two figures that each rewrite the other is how
   you end up with a screen that argues with itself.
   ------------------------------------------------------------------------- */

import { daysInMonth, phaseDays } from "./planner.js";

export const MOST_PHASES = 12;

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

/** "2026-09-28" → "2026-09". */
export function monthKey(iso) {
  return String(iso || "").slice(0, 7);
}

/** "2026-09" → "September 2026". Anything unreadable comes back as itself. */
export function monthName(key) {
  const [y, m] = String(key || "").split("-");
  const name = MONTHS[Number(m) - 1];
  return name && y ? `${name} ${y}` : String(key || "");
}

/** How long the month is, from its key. */
export function daysInMonthKey(key) {
  return daysInMonth(`${key}-01`);
}

/** The month before or after, so a switcher can step without a date library. */
export function shiftMonth(key, by) {
  const [y, m] = String(key).split("-").map(Number);
  if (!y || !m) return key;
  const n = y * 12 + (m - 1) + by;
  return `${Math.floor(n / 12)}-${String((n % 12) + 1).padStart(2, "0")}`;
}

/* -------------------------------------------------------------------------
   THE PHASES OF ONE MONTH
   ------------------------------------------------------------------------- */

/* A month with no phases typed is one phase covering it — the plainest
   reading of "what am I spending this month", and the thing to add to. */
export function defaultPhases(monthDays, count = 1) {
  return phaseDays(monthDays, count).map((days) => ({ days, start: null, budget: null, sets: {} }));
}

/* A PINNED START, OR NONE AT ALL.

   A phase is a length, and its start follows from the phase before it. That
   is still true of every phase nobody has touched, and it is what keeps a
   plain month plain: four sevens and the dates work themselves out.

   `start` is the exception, written only when a date is typed. It pins that
   phase to a day, and the phases after it go on following whatever comes
   before them. Two phases can then overlap, or leave a gap between them —
   asked for, and worth saying on screen rather than preventing, because the
   month a plan describes is not always four tidy weeks. */
const isIso = (v) => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && Number.isFinite(Date.parse(`${v}T00:00:00Z`));

/** Whatever is stored, read as a list of phases that always makes sense. */
export function phaseList(stored, monthDays) {
  const list = Array.isArray(stored) && stored.length ? stored : null;
  if (!list) return defaultPhases(monthDays);
  return list.slice(0, MOST_PHASES).map((p) => ({
    days: Math.max(1, Math.round(Number(p?.days) || 1)),
    start: isIso(p?.start) ? p.start : null,
    budget: p?.budget == null ? null : Math.max(0, Number(p.budget) || 0),
    sets: p?.sets && typeof p.sets === "object" ? p.sets : {},
  }));
}

/* A new phase takes after the one it is being put beside — its length and
   its budget — because a phase added in the middle of a month is nearly
   always "the same again, then I will change it", and starting it blank
   would empty the rest of the row on the way past. */
export function insertPhase(list, at) {
  if (list.length >= MOST_PHASES) return list;
  const i = Math.max(0, Math.min(list.length, at));
  const like = list[i] || list[i - 1] || { days: 7, budget: null };
  const next = list.slice();
  /* Its length and its budget, never its start: two phases pinned to the
     same day is not "the same again", it is the same week twice. */
  next.splice(i, 0, { days: like.days, start: null, budget: like.budget, sets: {} });
  return next;
}

/** A month always has at least one phase, so the last cannot be removed. */
export function removePhase(list, at) {
  if (list.length <= 1) return list;
  return list.filter((_, i) => i !== at);
}

export function setPhase(list, at, patch) {
  return list.map((p, i) => (i === at ? { ...p, ...patch } : p));
}

/** Types a budget into one set of one phase; an empty box clears it. */
export function setCell(list, at, number, budget) {
  return list.map((p, i) => {
    if (i !== at) return p;
    const sets = { ...(p.sets || {}) };
    if (budget == null) delete sets[number];
    else sets[number] = { spend: Math.max(0, Number(budget) || 0) };
    return { ...p, sets };
  });
}

/* How the month adds up against its length: a plan that runs nine days over
   the month is worth saying so, rather than quietly counting days nobody
   has. */
export function phaseSpan(list, monthDays) {
  const planned = list.reduce((n, p) => n + p.days, 0);
  return { planned, monthDays, over: planned - monthDays };
}

/* -------------------------------------------------------------------------
   WHEN EACH PHASE ACTUALLY IS

   A phase was a length and nothing else — "7 days" — so a plan of four of
   them said nothing about when any of them happened, and there was no way
   to tell which one you were supposed to be running today. Phases run back
   to back from the first of the month, so their dates follow from their
   lengths, and once they have dates the plan can say which have been and
   gone, which is on now, and which are still to come.
   ------------------------------------------------------------------------- */

const DAY = 86400000;
const SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const asIso = (ms) => new Date(ms).toISOString().slice(0, 10);
const dayOf = (ms) => new Date(ms).getUTCDate();
const monOf = (ms) => SHORT[new Date(ms).getUTCMonth()];

/* "1–7 Sep" while it stays inside one month, "29 Sep – 5 Oct" when it does
   not, and a single date when the phase is one day long. A phase that runs
   past the end of its month genuinely does land in the next one, and saying
   so is the point. */
export function rangeLabel(startMs, endMs) {
  if (startMs === endMs) return `${dayOf(startMs)} ${monOf(startMs)}`;
  if (monOf(startMs) === monOf(endMs)) return `${dayOf(startMs)}–${dayOf(endMs)} ${monOf(startMs)}`;
  return `${dayOf(startMs)} ${monOf(startMs)} – ${dayOf(endMs)} ${monOf(endMs)}`;
}

/* WHERE EACH PHASE BEGINS AND ENDS, IN MILLISECONDS.

   Each phase begins where the one before it ended, unless it has been
   pinned to a date of its own — see `start` on phaseList. A pinned phase
   also becomes the thing the NEXT unpinned phase runs on from, so pinning
   one phase carries the rest of the month along with it rather than
   leaving them behind.

   Split out from phaseDates because typing an end date has to ask the same
   question — "where does this phase start?" — and two answers to that would
   be one too many. */
export function phaseSpans(list, key) {
  const first = Date.parse(`${key}-01T00:00:00Z`);
  if (!Number.isFinite(first)) return null;
  let nextMs = first;
  return list.map((p) => {
    const pinned = p.start ? Date.parse(`${p.start}T00:00:00Z`) : NaN;
    const startMs = Number.isFinite(pinned) ? pinned : nextMs;
    const endMs = startMs + (Math.max(1, p.days) - 1) * DAY;
    nextMs = endMs + DAY;
    return { startMs, endMs };
  });
}

/** Each phase's dates, and where today sits against them. */
export function phaseDates(list, key, today) {
  const spans = phaseSpans(list, key);
  const now = Date.parse(`${today}T00:00:00Z`);
  if (!spans || !Number.isFinite(now)) return list.map(() => null);
  return list.map((p, i) => {
    const { startMs, endMs } = spans[i];
    /* Inclusive of both ends: a phase is on today when today is one of its
       days, and it is done only once the last of them has passed. */
    const state = now > endMs ? "done" : now < startMs ? "ahead" : "now";
    return {
      start: asIso(startMs),
      end: asIso(endMs),
      label: rangeLabel(startMs, endMs),
      state,
      /* Counting today as one of them, so "1 day left" means today is the
         last day rather than that it has already gone. */
      daysLeft: state === "now" ? Math.round((endMs - now) / DAY) + 1 : null,
      daysAway: state === "ahead" ? Math.round((startMs - now) / DAY) : null,
      dayIn: state === "now" ? Math.round((now - startMs) / DAY) + 1 : null,
    };
  });
}

/* THE MOST DAYS ONE PHASE MAY BE.

   Typing an end date sets the length, and a mistyped year — 2027 for 2026 —
   is a phase of four hundred days that swallows every phase after it. A
   year is more than any month's plan needs. */
export const MOST_PHASE_DAYS = 366;

/* TYPING A DATE.

   A start pins the phase to that day and takes its length with it, so the
   phase moves rather than stretches. An end sets the length instead, from
   wherever the phase starts — which is the same thing as typing into the
   days box, said in the units people actually plan in.

   Clearing the start box unpins it, and the phase goes back to following
   the one before it. That is the way out of a plan pinned into a mess, and
   it is why the pin is stored as an exception rather than a date on every
   phase. */
export function setPhaseDate(list, at, which, iso, key) {
  if (at < 0 || at >= list.length) return list;
  if (which === "start") {
    if (iso && !isIso(iso)) return list;
    return list.map((p, i) => (i === at ? { ...p, start: iso || null } : p));
  }
  if (which !== "end" || !isIso(iso)) return list;
  const spans = phaseSpans(list, key);
  if (!spans) return list;
  const days = Math.round((Date.parse(`${iso}T00:00:00Z`) - spans[at].startMs) / DAY) + 1;
  // An end before its own start is not a phase; the box is left as it was.
  if (!(days >= 1)) return list;
  return list.map((p, i) => (i === at ? { ...p, days: Math.min(days, MOST_PHASE_DAYS) } : p));
}

/* WHAT FREE DATES MAKE POSSIBLE.

   While phases ran back to back there was nothing to check: they joined up
   because they could not do anything else. Dates that can be typed can also
   leave a Tuesday nobody planned, or plan the same Tuesday twice, and
   either is a real thing to want — a week off, or two phases deliberately
   overlapping through a handover. So they are reported rather than
   prevented, and the screen says so in a line under the plan.

   Reported in the order they appear, and only between neighbours, because
   "phase 2 overlaps phase 4" is not something anyone can act on. */
export function phaseBreaks(list, key) {
  const spans = phaseSpans(list, key);
  if (!spans) return [];
  const out = [];
  for (let i = 1; i < spans.length; i += 1) {
    const gap = Math.round((spans[i].startMs - spans[i - 1].endMs) / DAY) - 1;
    if (gap > 0) out.push({ at: i, kind: "gap", days: gap });
    else if (gap < 0) out.push({ at: i, kind: "overlap", days: -gap });
  }
  return out;
}

/* Which phase the plan says you should be running today, if any. A month
   that is over or has not started has none. */
export function currentPhase(dates) {
  const i = dates.findIndex((d) => d?.state === "now");
  return i === -1 ? null : i;
}

/* -------------------------------------------------------------------------
   THE WHOLE FILE, ACROSS MONTHS
   ------------------------------------------------------------------------- */

/* THE OLD SHAPE BECOMES THIS MONTH'S PLAN.

   `budgetPlan` was one flat object with no month on it. Read here, it is
   taken to be the month it is first opened in — which is the only honest
   reading: it is what was last being planned, and that was now. Its
   budgets and locks are account-wide rather than monthly and stay where
   they are, so nothing typed is lost. */
export function migrate(saved, today) {
  const plan = saved && typeof saved === "object" ? saved : {};
  if (plan.months && typeof plan.months === "object") return plan;
  const key = monthKey(today);
  /* Only the keys the month now owns are taken out. Everything else —
     budgets, locks, the step cap, the pasted sheet — is account-wide and
     stays exactly where it was. */
  const { mode, values, target, monthDays, phaseCount, split, phaseEdits, ...keep } = plan;
  const days = Math.max(1, monthDays || daysInMonthKey(key));
  const edits = phaseEdits && typeof phaseEdits === "object" ? phaseEdits : {};
  const carried = defaultPhases(days, Math.max(1, Math.min(MOST_PHASES, phaseCount || 1))).map((p, i) => ({
    days: Math.max(1, edits[i]?.days ?? p.days),
    /* Only a budget carries over. A leads figure was a target the old
       screen solved backwards, and there is nothing to solve backwards
       into any more. */
    budget: mode && String(mode).startsWith("budget") ? (edits[i]?.amount ?? null) : null,
    sets: Object.fromEntries(
      Object.entries(edits[i]?.sets || {})
        .filter(([, f]) => f && f.spend != null)
        .map(([number, f]) => [number, { spend: f.spend }]),
    ),
  }));
  return { ...keep, open: key, months: { [key]: { days, phases: carried } } };
}

/** Which month the screen is showing: the one chosen, else this one. */
export function openKey(plan, today) {
  const key = plan?.open;
  return /^\d{4}-\d{2}$/.test(String(key)) ? key : monthKey(today);
}

/* One month, read for the screen. A month never opened yet comes back
   empty rather than missing, so it can be typed into without a step that
   creates it first. */
export function monthPlan(plan, key) {
  const stored = plan?.months?.[key];
  const days = Math.max(1, stored?.days || daysInMonthKey(key));
  return { days, phases: phaseList(stored?.phases, days), saved: !!stored };
}

/** Writes one month back, leaving every other month alone. */
export function putMonth(plan, key, month) {
  return { ...plan, months: { ...(plan?.months || {}), [key]: month } };
}

/* Every month with a plan on file, newest first, and always this month so
   there is somewhere to start. A month with no phase carrying a budget is
   an empty shell — it was opened and never typed in — and is not offered
   as history. */
export function monthsOnFile(plan, today) {
  const keys = new Set([monthKey(today), openKey(plan, today)]);
  Object.entries(plan?.months || {}).forEach(([key, m]) => {
    if (m?.phases?.some((p) => p?.budget != null || Object.keys(p?.sets || {}).length)) keys.add(key);
  });
  return [...keys].filter((k) => /^\d{4}-\d{2}$/.test(k)).sort((a, b) => b.localeCompare(a));
}

/* A month that has finished is a record, not a plan: it can be read and
   copied but not typed into, because a plan you can still change afterwards
   says nothing about what you meant to do at the time. */
export function isPast(key, today) {
  return key < monthKey(today);
}

/* -------------------------------------------------------------------------
   WHAT THE MONTH COMES TO

   Spend is added up from what is typed. Leads are only ever worked out
   from that spend — never the other way, which is the whole point.
   ------------------------------------------------------------------------- */

export function monthTotals(phases) {
  const spend = phases.reduce((n, p) => n + p.spendTotal, 0);
  const leads = phases.reduce((n, p) => n + p.leads, 0);
  const days = phases.reduce((n, p) => n + p.days, 0);
  return { spend, leads, days, cpl: leads > 0 ? spend / leads : null, perDay: days > 0 ? spend / days : 0 };
}
