import Select from '../../Select.jsx'
import PageInfo from "../ui/pageinfo.jsx";
import React, { useMemo, useState } from "react";
import { ChevronDown, ChevronLeft, ChevronRight, ClipboardCopy, ClipboardPaste, Lock, Pencil, Plus, RotateCcw, Unlock, X } from "lucide-react";
import {
  HISTORY_DAYS,
  LEARNING_EVENTS,
  STEP_CAP,
  accountCpl,
  accountDaily,
  addableSets,
  backtest,
  checkPlan,
  fitCurve,
  idleCount,
  marginalCost,
  paidAt,
  parsePlanSheet,
  planPhases,
  planSets,
  planToSheet,
  rebalance,
  setHistory,
} from "../lib/planner.js";
import {
  MOST_PHASES,
  currentPhase,
  insertPhase,
  isPast,
  migrate,
  monthName,
  monthKey,
  monthPlan,
  monthTotals,
  monthsOnFile,
  openKey,
  phaseBreaks,
  phaseDates,
  phaseSpan,
  putMonth,
  removePhase,
  setCell,
  setPhase,
  setPhaseDate,
  shiftMonth,
} from "../lib/planmonths.js";
import { setVerdict, standingOf, wholeHistory } from "../lib/lifetime.js";
import { todayIso } from "../lib/daterange.js";
import Score from "../ui/score.jsx";
import { Empty, cx } from "../ui/bits.jsx";

/* ==========================================================================
   BUDGET PLAN

   One table: every running ad set, what it did yesterday and over the last
   week, the budget it is on, and the plan phase by phase. Everything else —
   where the next rupee goes, how it is worked out, the Google Sheet — is a
   click away rather than on the page. See lib/planner.js for the model and
   lib/planmonths.js for how a plan is filed by month.

   WHAT YOU TYPE, AND WHAT THE SCREEN WORKS OUT

   You type budgets. Only budgets. A budget you type is yours and nothing on
   this screen will change it.

   This screen used to let you type either side. Ask for twelve leads a day
   and it solved backwards for the budget that had bought twelve before; type
   the budget and the leads moved instead. Both figures were inputs and both
   were outputs, so every box you touched rewrote another one and there was
   no way to say "this is my budget, now tell me what it buys" — which is the
   only question this page is for.

   So leads are read-only throughout. Every leads figure here is the same
   sentence: at this budget, on what this set has done lately, expect about
   this many. Change a budget and it follows. Nothing follows the other way.
   ========================================================================== */

const INR = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 });
const inr = (v) => (v == null || !Number.isFinite(v) ? "—" : INR.format(v));
const one = (v) => (v == null || !Number.isFinite(v) ? "—" : v.toFixed(1));
const whole = (v) => (v == null || !Number.isFinite(v) ? "—" : Math.round(v).toLocaleString("en-IN"));
const pct = (v) => (v == null || !Number.isFinite(v) ? "—" : `${v > 0 ? "+" : ""}${Math.round(v * 100)}%`);
const CAPS = [0.1, 0.15, 0.2, 0.25, 0.3];

const PANELS = [
  { key: "rupee", label: "Where the next rupee goes" },
  { key: "sheet", label: "Google Sheet" },
  { key: "how", label: "How it is worked out" },
];
const PANEL_KEY = "adfarmer.planPanel";
function readPanel() {
  try {
    return localStorage.getItem(PANEL_KEY) || "";
  } catch {
    return "";
  }
}

const setLabel = (r) =>
  String(r.name || "")
    .replace(new RegExp(`^${r.number}_?`, "i"), "")
    .replace(/_/g, " ")
    .trim();


// An empty box clears what was typed; anything else is a number, never negative.
const typed = (v) => (v === "" ? null : Math.max(0, Number(v) || 0));

/* `server` (rebuild phase 3): the sets' recent days and per-set score / ever-ran worked out on
   the server (figures.js plannerFigures) — given, the rows are not read here. */
export default function Planner({ data, update, leadRows, spendRows, budgets, adFacts = null, server = null }) {
  /* The plan on file, read through the migration: an older register holds
     one plan with no month on it, and it is taken to be the month it is
     first opened in. Nothing typed is lost and nothing is written back
     until something is typed. */
  const saved = useMemo(() => migrate(data.budgetPlan, todayIso()), [data.budgetPlan]);
  const save = (patch) => update((prev) => ({ ...prev, budgetPlan: { ...migrate(prev.budgetPlan, todayIso()), ...patch } }));
  const [pasteText, setPasteText] = useState("");
  const [copied, setCopied] = useState(false);
  const [showIdle, setShowIdle] = useState(false);
  // Whether the list of sets that could be added to the plan is open.
  const [adding, setAdding] = useState(false);
  /* WHICH SETS ARE IN THE PLAN IS EDITED ON PURPOSE, NOT IN PASSING.

     The × that takes a set out sat on every row, all the time, beside a
     budget box you type in every day. Composing the plan is not something
     you do while reading it, and a control for the rarer act does not
     belong under the hand doing the commoner one.

     So it is a mode, and it is off. Not saved anywhere: a mode you left
     on a week ago is not a preference, it is a trap you set for
     yourself. */
  const [editSets, setEditSets] = useState(false);
  // Which phase has its date boxes open, if any.
  const [pickingDates, setPickingDates] = useState(null);
  const [panel, setPanel] = useState(readPanel);
  const openPanel = (key) => {
    const next = panel === key ? "" : key;
    setPanel(next);
    try {
      localStorage.setItem(PANEL_KEY, next);
    } catch {
      // Private mode: it still works for this visit.
    }
  };

  const today = todayIso();
  const history = useMemo(
    // Every set in the library, so one made this morning can be planned for.
    () => server?.history || setHistory(leadRows, spendRows, data, { today, budgets, everySet: true, adFacts }),
    [server, leadRows, spendRows, data.adsets, data.ads, today, budgets, adFacts], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const acct = useMemo(() => accountCpl(history), [history]);
  // What an ordinary day costs here — the only anchor a set that never ran has.
  const daily = useMemo(() => accountDaily(history), [history]);
  const fitted = useMemo(
    () => history.map((h) => ({ ...h, curve: fitCurve(h, { accountCpl: acct, typicalSpend: daily }) })),
    [history, acct, daily],
  );
  const wholeHist = useMemo(() => (server ? null : wholeHistory(leadRows, spendRows, data, null)), [server, leadRows, spendRows, data]);
  const setFacts = (set) => (server ? server.sets?.[set.id] || {} : null);


  /* TAKEN OUT OF THE PLAN, WITHOUT TAKING ANYTHING AWAY.

     Removing a set used to mean emptying its budget box, which is also
     how you clear a figure you typed wrongly — so the two were one act,
     and the act threw the figure away. Put the set back and you were
     typing it again from nothing.

     So removal does not delete: it is a list of sets the plan is not to
     plan for, and everything typed for them — the budget here, and every
     figure typed into a phase column — is left exactly where it is. Put
     one back and it is carrying what it was carrying. There is nothing
     to snapshot and nothing to restore, so there is nothing that can come
     back subtly different from what went away.

     It holds against "show" as well. A set left out for not running this
     week comes back when the idle ones are shown; one you took out by
     hand stays out until you put it back, or taking it out would mean
     nothing the moment that link was pressed. */
  const off = useMemo(() => new Set(saved.off || []), [saved.off]);
  const rows = planSets(fitted, { budgets: saved.budgets || {}, off: saved.off || [], showIdle });
  const idle = idleCount(fitted, { budgets: saved.budgets || {}, off: saved.off || [] });

  /* Graveyard sets are held where they are unless unlocked: they exist to
     keep rejected creatives ticking over, not to be scaled. */
  const locked = saved.locked || Object.fromEntries(rows.filter((r) => r.type === "Graveyard").map((r) => [r.number, true]));
  const cap = saved.cap ?? STEP_CAP;
  const start = Object.fromEntries(rows.map((r) => [r.number, saved.budgets?.[r.number] ?? r.current]));
  const nowSpend = rows.reduce((n, r) => n + (start[r.number] || 0), 0);
  const nowPaid = rows.reduce((n, r) => n + paidAt(r.curve, start[r.number] || 0), 0);

  /* ---- which month is open --------------------------------------------- */
  const thisMonth = monthKey(today);
  const open = openKey(saved, today);
  const month = monthPlan(saved, open);
  const monthDays = month.days;
  const list = month.phases;
  /* A month that has ended is a record of what was planned, not a plan. Its
     figures are read the same way; its boxes are text. */
  const readOnly = isPast(open, today);
  const onFile = monthsOnFile(saved, today);

  /* ---- the month in phases -------------------------------------------- */
  /* A phase with no budget typed into it runs at what the account is
     spending today. That is the honest starting point — this is the plan
     until you change it — and it means a month opens with a working plan
     rather than a table of noughts waiting to be filled in. */
  const phaseInput = list.map((p) => ({ days: p.days, budget: p.budget ?? nowSpend, fixed: p.sets || {} }));
  const days = phaseInput.map((p) => p.days);
  const span = phaseSpan(list, monthDays);
  /* Phases run back to back from the first of the month, so their dates
     follow from their lengths — and once they have dates the plan can say
     which have been and gone and which one you should be on today. */
  const dates = phaseDates(list, open, today);
  // Days the plan leaves out, or plans twice — only possible since dates could be typed.
  const breaks = phaseBreaks(list, open);
  const onNow = currentPhase(dates);

  const startKey = JSON.stringify(start);
  const lockedKey = JSON.stringify(locked);
  const phasesKey = JSON.stringify(phaseInput);
  const phases = useMemo(
    () => planPhases(rows, { phases: phaseInput, start, cap, locked }),
    [rows, phasesKey, startKey, cap, lockedKey], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const same = useMemo(() => rebalance(rows, { start, cap, locked }), [rows, startKey, cap, lockedKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const past = useMemo(() => backtest(rows), [rows]);
  const check = useMemo(() => (saved.sheet ? checkPlan(fitted, saved.sheet.phases) : null), [fitted, saved.sheet]);

  if (!fitted.length) {
    return (
      <section className="plan">
        <PlanHead />
        <Empty>Needs ad-set spend from the last four weeks — sync from Meta, and the plan builds itself from it.</Empty>
      </section>
    );
  }

  const totals = monthTotals(phases);
  const monthSpend = totals.spend;
  const monthLeads = totals.leads;
  const planDays = totals.days;
  const yesterday = rows.reduce((t, r) => ({ spend: t.spend + r.yesterday.spend, paid: t.paid + r.yesterday.paid }), { spend: 0, paid: 0 });
  const fromMeta = rows.filter((r) => r.budgetFrom === "meta").length;

  const ranked = rows
    .filter((r) => !locked[r.number] && (start[r.number] || 0) > 0)
    .map((r) => ({ ...r, mc: marginalCost(r.curve, start[r.number]) }))
    .filter((r) => Number.isFinite(r.mc))
    .sort((a, b) => a.mc - b.mc);
  const dearestMc = ranked.length ? ranked.at(-1).mc : 1;

  /* ---- saving what is typed ------------------------------------------- */
  /* Every write goes to the month that is open and to no other. A month
     behind this one is a record and takes none of these at all. */
  const writeMonth = (phases, days = monthDays) => {
    if (readOnly) return;
    update((prev) => {
      const plan = migrate(prev.budgetPlan, todayIso());
      return { ...prev, budgetPlan: putMonth(plan, open, { days, phases }) };
    });
  };
  const goMonth = (key) => save({ open: key });
  const setMonthDays = (v) => writeMonth(list, Math.max(1, Math.min(31, Number(v) || 1)));
  const editPhase = (i, patch) => writeMonth(setPhase(list, i, patch));
  const editCell = (i, number, budget) => writeMonth(setCell(list, i, number, budget));
  const addPhase = (at) => writeMonth(insertPhase(list, at));
  /* Typing a date rather than a length. A start moves the phase and takes
     its length with it; an end sets the length from wherever it starts. See
     setPhaseDate — the rules are there, not here. */
  const editDate = (i, which, iso) => writeMonth(setPhaseDate(list, i, which, iso, open));
  const dropPhase = (i) => writeMonth(removePhase(list, i));
  /* Clearing a phase takes back the budget and every set typed inside it,
     leaving its length. It goes back to running at today's spend. */
  const clearPhase = (i) => writeMonth(setPhase(list, i, { budget: null, sets: {} }));
  const editBudgetNow = (number, v) => {
    const next = { ...(saved.budgets || {}) };
    if (v == null) delete next[number];
    else next[number] = v;
    save({ budgets: next });
  };

  /* ADDING A SET THE PLAN IS NOT PLANNING FOR.

     The plan lists the sets that are running, because a set that spent
     nothing this week would otherwise sit in it at a budget of nothing.
     But a set made this morning has spent nothing this week either, and
     the month you are planning is the month you would put it on air in.

     It was already possible and nobody could find it: press "show" at the
     foot of the table, find the set among every set the account has ever
     had, and type a budget into it. That is a way out of a hole, not a
     way to do a thing. This is the thing: the sets not in the plan, named,
     and one press puts one in.

     It joins at what an ordinary day costs on a set here — the same
     anchor a set that never ran is given its curve from, rather than a
     number invented for this list — and the figure is typed, so it is
     outlined in blue like everything else you chose, and typing over it
     is the next thing you do. */
  const addable = addableSets(fitted, rows);
  const joinAt = Math.max(100, Math.round((daily || 1000) / 100) * 100);
  /* WHAT A SET IS STILL CARRYING WHILE IT IS OUT OF THE PLAN — the thing
     that makes putting it back an undo rather than a fresh start.

     TWO PLACES A BUDGET CAN COME FROM, and this read only one of them.
     A figure you typed is in `budgets`; a set running on a budget set in
     Ads Manager has nothing there and carries it in `current` instead.
     So taking AS010 out and putting it back handed it the join default —
     ₹5,300 where it had been on ₹7,500 — which is precisely the "comes
     back different from what went away" this is all here to stop. It is
     only ever a set with NO budget of its own that needs one invented. */
  const rowFor = (number) => fitted.find((r) => r.number === number) || null;
  const keptFor = (number) => {
    const typedOwn = saved.budgets?.[number];
    if (typedOwn != null && typedOwn > 0) return typedOwn;
    const meta = rowFor(number)?.current || 0;
    return meta > 0 ? meta : null;
  };
  const addSet = (number) => {
    save({
      off: (saved.off || []).filter((n) => n !== number),
      // Only a set with nothing of its own needs a figure to start from.
      budgets: keptFor(number) != null ? saved.budgets : { ...(saved.budgets || {}), [number]: joinAt },
    });
    setAdding(false);
  };
  const removeSet = (number) => save({ off: [...new Set([...(saved.off || []), number])] });
  const typedPhase = (p) => p.budget != null || Object.keys(p.sets || {}).length > 0;
  const anyEdits = list.some(typedPhase);
  const anyBudgets = Object.keys(saved.budgets || {}).length > 0;

  const importSheet = () => {
    const parsed = parsePlanSheet(pasteText);
    if (!parsed) return;
    /* The pasted plan is checked against history — and becomes the month
       planned here: the same phases, the same leads in each. */
    const leadsIn = (p) => Object.values(p.leads).reduce((n, v) => n + (v || 0), 0);
    save({
      sheet: parsed,
      mode: "leadsMonth",
      values: { ...(saved.values || {}), leadsMonth: parsed.phases.reduce((n, p) => n + leadsIn(p), 0) },
      monthDays: parsed.phases.reduce((n, p) => n + p.days, 0),
      phaseCount: parsed.phases.length,
      phaseEdits: Object.fromEntries(parsed.phases.map((p, i) => [i, { days: p.days, amount: leadsIn(p) / p.days }])),
    });
    setPasteText("");
  };

  const copySheet = async () => {
    try {
      await navigator.clipboard.writeText(planToSheet(rows, phases));
      setCopied(true);
      setTimeout(() => setCopied(false), 2200);
    } catch {
      setCopied(false);
    }
  };

  /* ---- the four cards -------------------------------------------------- */
  const costEach = monthLeads ? monthSpend / monthLeads : null;
  const jumps = phases.reduce((n, p) => n + p.sets.filter((s) => s.overCap && s.pinned).length, 0);
  const unplaced = (placed, asked, per) =>
    asked - placed >= 100 * per ? ` · only ${inr(placed)} fits at ${Math.round(cap * 100)}% a step` : "";

  /* WHAT THE BUDGET BUYS — never the other way about. Each of these reads
     the plan forward: this is the money, this is what it is likely to
     bring, this is what that makes each one cost. */
  const lastPhase = phases.at(-1);
  const target = {
    label: `${inr(totals.perDay)} a day this month buys`,
    big: `${whole(monthLeads)} leads`,
    /* The month's total used to end this line. It has a tile of its own now,
       immediately to the left, and the same figure in two tiles side by side
       reads as two facts. */
    sub: `${one(monthLeads / Math.max(1, planDays))} a day · ${inr(costEach)} each`,
  };

  const soon = (() => {
    const gain = (lastPhase?.paidPerDay || 0) - nowPaid;
    if (jumps) {
      return {
        tone: "warn",
        label: "Against now",
        big: `${gain >= 0 ? "+" : ""}${one(gain)}`,
        sub: `leads a day by the last phase — but ${jumps} typed budget${jumps === 1 ? "" : "s"} jump past ${Math.round(cap * 100)}%, and Meta may restart learning`,
      };
    }
    return {
      tone: gain >= 0 ? "good" : "warn",
      label: "Against now",
      big: `${gain >= 0 ? "+" : ""}${one(gain)}`,
      sub: `leads a day ${gain >= 0 ? "more" : "fewer"} than the ${one(nowPaid)} now, by the last phase`,
    };
  })();

  const close = past.closeness;
  const checkTone = close == null ? "" : close >= 0.85 ? "good" : "warn";

  return (
    <section className="plan">
      {/* The page has a title of its own now. It never needed one while it
          sat under Strategy’s tabs, which named it; Strategy is this plan
          and nothing else, so the naming comes with it. */}
      <PlanHead />
      {/* The controls and the four figures share one box: they were a heading,
          a toolbar and a row of cards, and the table started a screen down. */}
      <div className="plan__top">
      <div className="plan__toolbar">
        {/* THE MONTH IS THE FIRST THING, BECAUSE IT SAYS WHOSE PLAN THIS IS.

            Arrows step a month at a time and the list holds every month that
            was actually planned, so a month opened and left blank is not
            offered as history. */}
        <div className="plan__month" role="group" aria-label="Month">
          <button type="button" className="plan__monthstep" onClick={() => goMonth(shiftMonth(open, -1))} title="The month before">
            <ChevronLeft size={14} />
          </button>
          <Select className="plan__monthpick" value={open} onChange={(e) => goMonth(e.target.value)} aria-label="Month">
            {(onFile.includes(open) ? onFile : [open, ...onFile]).map((k) => (
              <option key={k} value={k}>
                {monthName(k)}
                {k === thisMonth ? " · this month" : isPast(k, today) ? " · done" : " · ahead"}
              </option>
            ))}
          </Select>
          <button type="button" className="plan__monthstep" onClick={() => goMonth(shiftMonth(open, 1))} title="The month after">
            <ChevronRight size={14} />
          </button>
          {open !== thisMonth && (
            <button type="button" className="btn btn--quiet btn--sm" onClick={() => goMonth(thisMonth)}>
              Back to {monthName(thisMonth).split(" ")[0]}
            </button>
          )}
        </div>
        <label className="plan__field plan__field--small">
          <span>Days in month</span>
          <input type="number" min="1" max="31" value={monthDays} disabled={readOnly} onChange={(e) => setMonthDays(e.target.value)} />
        </label>
        <label className="plan__field">
          <span>Biggest step</span>
          <Select value={cap} onChange={(e) => save({ cap: Number(e.target.value) })}>
            {CAPS.map((c) => (
              <option key={c} value={c}>
                {Math.round(c * 100)}%{c === STEP_CAP ? " (Meta's limit)" : ""}
              </option>
            ))}
          </Select>
        </label>
      </div>

      <div className="plan__stats">
        <div className="plan__card">
          <i>Now</i>
          <b>{one(nowPaid)}</b>
          <span>
            leads a day on {inr(nowSpend)} of budget
          </span>
        </div>
        {/* WHAT THE MONTH COSTS, AS A FIGURE RATHER THAN AS A CLAUSE.

            It was said twice and read as neither: once at the end of the
            tile beside this one — "37.6 a day · ₹867 each · ₹9,78,000 over
            30 days" — and once in the table's caption. The one number
            somebody opens this screen to approve was the third item in a
            subtitle, in the same weight as the two before it. */}
        <div className="plan__card plan__card--target">
          <i>{monthName(open)} in all</i>
          <b>{inr(monthSpend)}</b>
          <span>
            {inr(totals.perDay)} a day over {planDays} days
            {span.over > 0
              ? ` · ${span.over} more than ${monthName(open)} has`
              : span.over < 0
                ? ` · ${-span.over} day${span.over === -1 ? "" : "s"} of the month unplanned`
                : ""}
          </span>
        </div>
        <div className="plan__card">
          <i>{target.label}</i>
          <b>{target.big}</b>
          <span>{target.sub}</span>
        </div>
        <div className={cx("plan__card", `plan__card--${soon.tone}`)}>
          <i>{soon.label}</i>
          <b>{soon.big}</b>
          <span>{soon.sub}</span>
        </div>
        <div
          className={cx("plan__card", checkTone && `plan__card--${checkTone}`)}
          title="Each of the last seven days, at what every set actually spent, read through the plan — beside the leads those days actually brought"
        >
          <i>Last 7 days, checked</i>
          <b>{close == null ? "—" : `${Math.round(close * 100)}% close`}</b>
          <span>
            the plan reads them as {whole(past.predicted)} leads — you got {whole(past.actual)}
          </span>
        </div>
      </div>

      {/* A FINISHED MONTH IS HALF RECORD AND HALF TODAY, AND SAYS WHICH.

          The phase columns are what was planned for that month and cannot be
          typed into any more. The three columns on the left — yesterday, the
          last seven days, the budget each set is on — are always today's,
          whatever month is open, because that is the only thing they can be.
          Without this line those three read as August's, which they are
          not. */}
      {readOnly && (
        <div className="plan__gap plan__gap--past">
          <span>
            <b>{monthName(open)} is closed.</b> The phases below are what you planned for it, kept as they were typed.
          </span>
          <em>Yesterday, Last 7 days and Budget now are today&apos;s figures — they belong to no month and do not change with this picker.</em>
        </div>
      )}

      {/* TODAY FALLS IN NO PHASE.

          The phases are shorter than the month between them, so the plan
          says nothing about what to be spending today. Worth saying out
          loud: every phase reading "done" while the month is still running
          otherwise looks like the plan is finished rather than short. */}
      {!readOnly && open === thisMonth && onNow == null && span.planned < monthDays && (
        <div className="plan__gap">
          <span>
            <b>Nothing is planned for today.</b> The phases cover {span.planned} of the {monthDays} days in{" "}
            {monthName(open)} and the last of them has passed.
          </span>
          <em>Lengthen the last phase, or add one, to cover the rest of the month.</em>
        </div>
      )}

      {/* A PLAN THAT RUNS PAST THE END OF ITS MONTH.

          The old warning here was about falling short of a leads target,
          which there no longer is. This is the one thing left that a month
          can get wrong on its own: phases whose days do not add up to it. */}
      {span.over !== 0 && !readOnly && (
        <div className="plan__gap">
          <span>
            The phases run <b>{Math.abs(span.over)} day{Math.abs(span.over) === 1 ? "" : "s"} {span.over > 0 ? "past" : "short of"}</b> the
            {" "}{monthDays} days in {monthName(open)} — {span.planned} planned in all.
          </span>
          <em>Totals below count the days the phases have, not the days the month has.</em>
        </div>
      )}
      </div>

      <div className="plan__box">
        <div className="plan__boxhead">
          <h3 className="plan__title">
            {monthName(open)} · {phases.length === 1 ? "one phase" : `${phases.length} phases`} · {whole(monthLeads)} leads for{" "}
            {inr(monthSpend)} over {planDays} days · {inr(costEach)} each
          </h3>
          <span className="plan__actions">
            {/* The + on each phase heading puts one BEFORE it, which leaves
                no way to add at the end — and a column at the far right of
                the table to hold one sat past the edge of the screen. It
                belongs here, where it is always reachable. */}
            {!readOnly && list.length < MOST_PHASES && (
              <button type="button" className="btn btn--quiet btn--sm" onClick={() => addPhase(list.length)}>
                <Plus size={12} /> Add phase
              </button>
            )}
            {anyEdits && !readOnly && (
              <button type="button" className="btn btn--quiet btn--sm" onClick={() => writeMonth(list.map((p) => ({ ...p, budget: null, sets: {} })))}>
                <RotateCcw size={12} /> Clear typed plan
              </button>
            )}
            {anyBudgets && (
              <button type="button" className="btn btn--quiet btn--sm" onClick={() => save({ budgets: {} })}>
                <RotateCcw size={12} /> Budgets back to {fromMeta ? "Meta" : "spend"}
              </button>
            )}
          </span>
        </div>

        <div className="scroll-x">
          <table className="plan__grid">
            <thead>
              <tr>
                <th rowSpan={2} className="plan__sethead">
                  Ad set
                </th>
                <th rowSpan={2} className="num plan__pasthead">
                  Yesterday
                </th>
                <th rowSpan={2} className="num plan__pasthead" title="The last seven whole days, and what the plan reads them as">
                  Last 7 days
                </th>
                <th rowSpan={2} className="num plan__nowhead">
                  Budget now
                </th>
                {phases.map((p, i) => (
                  <th key={i} colSpan={2} className={cx("plan__phase", dates[i] && `is-${dates[i].state}`)}>
                    {/* The name, the dates and what they come to against
                        today, on one line — see the note in styles.css. */}
                    <span className="plan__phasehead">
                    <span className="plan__phasename">
                      Phase {i + 1}
                      {/* A PHASE GOES IN WHERE YOU WANT IT.

                          This was a count: pick four and the month was cut
                          in four. "The first week slow, then two weeks hard,
                          then hold" cannot be said with a number that has to
                          divide. The + drops a phase in before this one and
                          the last + adds one at the end; a new phase takes
                          after its neighbour, so adding one in the middle
                          does not blank the rest of the row on the way
                          past. */}
                      {!readOnly && (
                        <span className="plan__phasebtns">
                          {list.length < MOST_PHASES && (
                            <button type="button" className="plan__undo" onClick={() => addPhase(i)} title={`Add a phase before phase ${i + 1}`}>
                              <Plus size={10} />
                            </button>
                          )}
                          {typedPhase(list[i]) && (
                            <button type="button" className="plan__undo" onClick={() => clearPhase(i)} title="Clear the budgets typed in this phase">
                              <RotateCcw size={10} />
                            </button>
                          )}
                          {list.length > 1 && (
                            <button type="button" className="plan__undo plan__undo--drop" onClick={() => dropPhase(i)} title={`Remove phase ${i + 1}`}>
                              <X size={10} />
                            </button>
                          )}
                        </span>
                      )}
                    </span>
                    {/* WHEN THIS PHASE ACTUALLY IS.

                        A phase was a length and nothing else — "7 days" —
                        so four of them said nothing about which one you
                        were meant to be running today. They run back to
                        back from the first, so the dates follow, and with
                        dates the plan can mark the ones that have been and
                        gone and the one you are on. */}
                    {dates[i] && (
                      <span className={cx("plan__phasewhen", `is-${dates[i].state}`)}>
                        {/* AND THE DATES CAN BE TYPED.

                            They were worked out and nothing else, so the
                            only way to move a phase was to change its
                            length and let everything after it slide: "if I
                            want to edit the date I cant able to change".
                            The label is the button now — a plan you can
                            read is a plan you try to click. */}
                        {readOnly ? (
                          <b>{dates[i].label}</b>
                        ) : (
                          <button
                            type="button"
                            className={cx("plan__datebtn", list[i].start && "is-pinned")}
                            aria-expanded={pickingDates === i}
                            onClick={() => setPickingDates(pickingDates === i ? null : i)}
                          >
                            {dates[i].label}
                          </button>
                        )}
                        {/* "day 1 of 31 · 31 left" is one fact said twice,
                            and it was the longest thing in the header. The
                            day you are on is the half you cannot work out
                            from the dates beside it; the rest is on hover. */}
                        {dates[i].state === "now" && (
                          <em title={`Day ${dates[i].dayIn} of ${p.days} · ${dates[i].daysLeft} left`}>
                            on now · day {dates[i].dayIn}/{p.days}
                          </em>
                        )}
                        {dates[i].state === "done" && <em>done</em>}
                        {dates[i].state === "ahead" && (
                          <em>{dates[i].daysAway === 0 ? "starts today" : dates[i].daysAway === 1 ? "starts tomorrow" : `in ${dates[i].daysAway} days`}</em>
                        )}
                        {pickingDates === i && !readOnly && (
                          <span className="plan__dates">
                            <label>
                              From
                              <input type="date" value={dates[i].start} onChange={(e) => editDate(i, "start", e.target.value)} />
                            </label>
                            <label>
                              To
                              <input type="date" value={dates[i].end} min={dates[i].start} onChange={(e) => editDate(i, "end", e.target.value)} />
                            </label>
                            {/* THE WAY BACK OUT. A phase with no start of its
                                own follows the one before it, which is what
                                keeps a plain month plain. Once a date is
                                typed that stops being true, and without this
                                there would be no undoing it. */}
                            {list[i].start ? (
                              <button type="button" className="plan__undo plan__datefree" onClick={() => editDate(i, "start", null)}>
                                Follow phase {i}
                              </button>
                            ) : (
                              <em className="plan__datefollow">{i === 0 ? "Starts the month" : `Follows phase ${i}`}</em>
                            )}
                          </span>
                        )}
                      </span>
                    )}
                    </span>
                    <span className="plan__phaseins">
                      <input
                        type="number"
                        min="1"
                        disabled={readOnly}
                        aria-label={`Phase ${i + 1} days`}
                        value={p.days}
                        onChange={(e) => editPhase(i, { days: Math.max(1, Number(e.target.value) || 1) })}
                      />
                      <em>days ·</em>
                      <em>₹</em>
                      {/* THE ONE FIGURE THIS SCREEN TAKES FROM YOU.

                          Beside it used to sit a leads-a-day box that solved
                          backwards into this one. Typing either moved the
                          other, so neither was ever settled. There is one box
                          now, it is a budget, and it stays where you put it.
                          Empty it and the phase runs at what the account is
                          spending today. */}
                      <input
                        className={cx("plan__wide", list[i].budget != null && "is-typed")}
                        type="number"
                        min="0"
                        step="500"
                        disabled={readOnly}
                        aria-label={`Phase ${i + 1} budget a day`}
                        value={Math.round(phaseInput[i].budget || 0)}
                        onChange={(e) => editPhase(i, { budget: typed(e.target.value) })}
                      />
                      <em>a day</em>
                    </span>
                  </th>
                ))}
              </tr>
              <tr>
                {phases.map((p, i) => (
                  <React.Fragment key={i}>
                    <th className="num plan__sub">Budget a day</th>
                    {/* Said plainly, because it is the thing that changed:
                        this column is worked out, not typed. */}
                    <th className="num plan__sub plan__sub--read" title="Worked out from the budget beside it — this column is never typed into">
                      Leads a day
                    </th>
                  </React.Fragment>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const set = data.adsets.find((x) => x.id === r.id);
                // Only a set with a score gets a badge; "Low volume" in every thin row is noise here.
                const verdict = set ? (server ? setFacts(set).verdict || null : setVerdict(set, wholeHist)) : null;
                const scored = verdict && standingOf(verdict).score != null;
                /* NEVER RUN, ASKED OF THE WHOLE REGISTER RATHER THAN THE
                   WINDOW. `r.ran` only knows the last four weeks, so a set
                   that ran in June and stopped came back as new — AS001 was
                   marked NEW beside a score of 24, which is a score it can
                   only have earned by running. Four weeks of nothing is what
                   the "show" link is already for; NEW has to mean there has
                   never been anything.

                   Spend AND opt-ins, because the two do not always arrive
                   together: AS002 has no spend of its own recorded and three
                   opt-ins, and came back NEW beside a score built on those
                   three. Anything at all in the register means it has run. */
                const everSpent = server ? Boolean(server.sets?.[r.id]?.everSpent) : wholeHist.spend.byAdset.get(r.id)?.spend > 0;
                const everGot = server ? Boolean(server.sets?.[r.id]?.everGot) : wholeHist.leads.byAdset.get(r.id)?.leads > 0;
                const neverRan = !r.ran && !everSpent && !everGot;
                const typedNow = saved.budgets?.[r.number] != null;
                const bt = past.sets.find((x) => x.number === r.number);
                return (
                  <tr key={r.number} className={cx(locked[r.number] && "is-locked")}>
                    <td className="plan__set">
                      <button
                        type="button"
                        className="plan__lock"
                        onClick={() => save({ locked: { ...locked, [r.number]: !locked[r.number] } })}
                        title={locked[r.number] ? "Held at its budget — click to let the plan move it" : "Hold this set at its budget"}
                      >
                        {locked[r.number] ? <Lock size={11} /> : <Unlock size={11} />}
                      </button>
                      {/* See TAKEN OUT OF THE PLAN, WITHOUT TAKING ANYTHING
                          AWAY. Nothing is lost, so nothing is confirmed —
                          but it only appears when you asked to edit the
                          sets, which is the other half of that. */}
                      {!readOnly && editSets && (
                        <button
                          type="button"
                          className="plan__drop"
                          onClick={() => removeSet(r.number)}
                          title={`Take ${r.number} out of the plan. What is typed for it is kept — add it back and it carries the same figures.`}
                        >
                          <X size={11} />
                        </button>
                      )}
                      <span className="plan__setbody">
                        <span className="plan__setid">
                          <b>{r.number}</b>
                          {scored && <Score v={verdict} />}
                          {/* NEVER RUN BEATS THIN. Both mean "these figures
                              are the account's, not its own", but a set that
                              has spent nothing at all is a different thing
                              from one that spent and brought little, and the
                              plan should not dress them the same. */}
                          {neverRan ? (
                            <em className="plan__thin plan__new" title="Never run — its figures are the account's ordinary day, until it has a day of its own">
                              new
                            </em>
                          ) : (
                            r.curve.confidence === "thin" && (
                              <em className="plan__thin" title="Few leads in four weeks — its figures lean on the account's">
                                thin
                              </em>
                            )
                          )}
                          {/* HOW MANY WAYS THE BUDGET IS SPLIT. On this line
                              rather than beside the name, which is ellipsised at
                              190 pixels and ate it. */}
                          {r.ads > 0 && (
                            <em
                              className={cx("plan__livead", !r.live && "is-none")}
                              title={`${r.live} of the ${r.ads} ads in ${r.number} are running, so that is how many ways its budget is split`}
                            >
                              {r.live}/{r.ads} live
                            </em>
                          )}
                        </span>
                        <span className="plan__setname">{setLabel(r)}</span>
                      </span>
                    </td>
                    <td className="num plan__past">
                      <b>{r.yesterday.spend ? inr(r.yesterday.spend) : "—"}</b>
                      <span>{r.yesterday.paid} leads</span>
                    </td>
                    <td
                      className="num plan__past"
                      title={`At what it actually spent each day, the plan reads these seven days as ${one(bt?.predicted)} leads. It got ${bt?.actual}.`}
                    >
                      <b>{inr(r.week.spend)}</b>
                      <span>
                        {r.week.paid} leads · plan {one(bt?.predicted)}
                      </span>
                    </td>
                    <td className="num plan__now">
                      <input
                        className={cx("plan__cell", typedNow && "is-typed")}
                        type="number"
                        min="0"
                        step="100"
                        aria-label={`${r.number} budget now`}
                        value={Math.round(start[r.number] || 0)}
                        onChange={(e) => editBudgetNow(r.number, typed(e.target.value))}
                      />
                      <span className="plan__src">
                        {typedNow ? "typed" : r.budgetFrom === "meta" ? "Meta budget" : "avg spend"} · {one(paidAt(r.curve, start[r.number] || 0))} a day
                      </span>
                    </td>
                    {phases.map((p, i) => {
                      const s = p.sets.find((x) => x.number === r.number);
                      return (
                        <React.Fragment key={i}>
                          <td
                            className={cx("num plan__ph", i === 0 && "plan__ph--first", s?.change > 0 && "is-up", s?.change < 0 && "is-down", s?.overCap && "is-overcap")}
                            title={
                              s?.change
                                ? `${pct(s.change)} on the ${i ? "phase before" : "budget now"}${s.overCap ? ` — past ${Math.round(cap * 100)}%, Meta may restart learning` : ""}`
                                : undefined
                            }
                          >
                            <input
                              className={cx("plan__cell", s?.pinned === "spend" && "is-typed")}
                              type="number"
                              min="0"
                              step="100"
                              disabled={readOnly}
                              aria-label={`${r.number} phase ${i + 1} budget`}
                              value={Math.round(s?.spend || 0)}
                              onChange={(e) => editCell(i, r.number, typed(e.target.value))}
                            />
                          </td>
                          {/* READ, NOT TYPED.

                              This was an input, and typing into it looked up
                              the budget that had bought that many leads before
                              and wrote it into the cell to the left — so the
                              budget you had typed was gone. It is what it says
                              it is now: what the budget beside it should
                              bring. */}
                          <td
                            className={cx("num plan__ph plan__ph--read", s?.learning && "is-learning")}
                            title={`${whole(s?.leads)} leads over the ${p.days} days${s?.learning ? ` — about ${Math.round(s.perWeek)} a week, under ${LEARNING_EVENTS}, likely to stay in learning` : ""}`}
                          >
                            {one(s?.paidPerDay)}
                          </td>
                        </React.Fragment>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
            <tfoot>
              <tr className="plan__total">
                <td>Total</td>
                <td className="num plan__past">
                  <b>{inr(yesterday.spend)}</b>
                  <span>{yesterday.paid} leads</span>
                </td>
                <td className="num plan__past">
                  <b>{inr(past.spend)}</b>
                  <span>
                    {past.actual} leads · plan {one(past.predicted)}
                  </span>
                </td>
                <td className="num plan__now">
                  <b>{inr(nowSpend)}</b>
                  <span className="plan__src">{one(nowPaid)} a day</span>
                </td>
                {phases.map((p, i) => (
                  <React.Fragment key={i}>
                    <td className={cx("num plan__ph", i === 0 && "plan__ph--first")}>
                      <b>{inr(p.spendPerDay)}</b>
                      <span>{inr(p.spendTotal)} in all</span>
                    </td>
                    <td className="num plan__ph plan__ph--read">
                      <b>{one(p.paidPerDay)}</b>
                      <span>
                        {whole(p.leads)} in {p.days} days
                      </span>
                    </td>
                  </React.Fragment>
                ))}
              </tr>
            </tfoot>
          </table>
        </div>

        <p className="plan__note plan__legend">
          Every figure in a phase is <b>a day</b>: type a budget to see the leads a day it buys. Leads are worked out,
          never typed. Each phase runs on from the one before it — click its dates to move it. The phase&apos;s
          total is under each column&apos;s total. What you type is outlined in blue and the other sets are planned
          around it. Green is a raise, red a cut, an underline a jump past {Math.round(cap * 100)}%.
          {fromMeta === 0 && " Budget now is each set's average spend over its last week until the next Meta sync reads the real budgets."}
          {/* GAPS AND OVERLAPS ARE SAID, NOT STOPPED. Dates that can be
              typed can leave a day nobody planned or plan one twice, and
              both are real things to want — a week off, a handover. The
              month's totals count planned days, so a plan with either in it
              adds up to something other than the month, and that is worth a
              line rather than a block. */}
          {breaks.map((b) => (
            <React.Fragment key={`${b.kind}${b.at}`}>
              {" "}
              <span className="plan__break">
                Phase {b.at} and phase {b.at + 1} {b.kind === "gap" ? "leave" : "share"} {b.days} day
                {b.days === 1 ? "" : "s"}
                {b.kind === "gap" ? " between them" : ""}.
              </span>
            </React.Fragment>
          ))}
          {idle > 0 && (
            <>
              {" "}
              {idle} set{idle === 1 ? "" : "s"} not running this week {idle === 1 ? "is" : "are"} left out —{" "}
              <button type="button" className="linkish" onClick={() => setShowIdle((v) => !v)}>
                {showIdle ? "hide" : "show"}
              </button>
              .
            </>
          )}
        </p>

        {/* See ADDING A SET THE PLAN IS NOT PLANNING FOR. Not offered on a
            month that has already ended: that is a record, and nothing is
            typed into it. */}
        {!readOnly && (addable.length > 0 || rows.length > 0) && (
          <div className="plan__add">
            {addable.length > 0 && (
              <button type="button" className="btn btn--quiet btn--sm" onClick={() => setAdding((v) => !v)}>
                <Plus size={12} /> {adding ? "Never mind" : "Add a set to the plan"}
              </button>
            )}
            {rows.length > 0 && (
              <button
                type="button"
                className={cx("btn btn--quiet btn--sm", editSets && "btn--on")}
                onClick={() => setEditSets((v) => !v)}
                title="Show a cross on each row for taking a set out of the plan"
              >
                <Pencil size={12} /> {editSets ? "Done" : "Edit sets"}
              </button>
            )}
            {editSets && (
              <p className="plan__addnote plan__addnote--mode">
                Press the cross on a row to take that set out of the plan. What is typed for it is kept — add it back and it
                carries the same figures.
              </p>
            )}
            {adding && (
              <div className="plan__addlist">
                <p className="plan__addnote">
                  {addable.length} set{addable.length === 1 ? "" : "s"} the plan is not planning for. One you took out comes back
                  carrying what it had; one that was never in joins at {inr(joinAt)} a day — type over it.
                </p>
                {addable.map((r) => {
                  const kept = off.has(r.number) ? keptFor(r.number) : null;
                  return (
                    <button key={r.number} type="button" className="plan__addset" onClick={() => addSet(r.number)}>
                      <b>{r.number}</b>
                      <span>{setLabel(r) || r.type || "set"}</span>
                      {/* A set you took out says what it still has, so putting
                          it back is plainly the undo of taking it out. */}
                      <em>
                        {kept != null
                          ? `taken out · comes back on ${inr(kept)} a day`
                          : off.has(r.number)
                            ? `taken out · joins at ${inr(joinAt)} a day`
                            : r.spendDays > 0
                              ? `last ran ${r.spendDays} day${r.spendDays === 1 ? "" : "s"} in the window`
                              : "never run"}
                      </em>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>

      <div className="plan__more">
        {PANELS.map((p) => (
          <button key={p.key} type="button" className={cx("plan__morebtn", panel === p.key && "is-open")} onClick={() => openPanel(p.key)}>
            {p.label}
            {p.key === "sheet" && saved.sheet ? " · pasted" : ""}
            <ChevronDown size={13} />
          </button>
        ))}
      </div>

      {panel === "rupee" && (
        <div className="plan__box">
          <p className="plan__note">
            What one more lead costs in each set at its budget now, cheapest first — extra money belongs at the top
            until its cost climbs past the next. Moving the same {inr(nowSpend)} between sets adds{" "}
            <b>+{one(same.gain)}</b> a day.
          </p>
          <ol className="plan__rank">
            {ranked.map((r, i) => (
              <li key={r.number}>
                <span className="plan__rankname">
                  <b>{i + 1}</b> {r.number} <em>{setLabel(r)}</em>
                </span>
                <span className="plan__bar">
                  <span style={{ width: `${Math.max(6, (r.mc / dearestMc) * 100)}%` }} className={cx(i === 0 && "is-best")} />
                </span>
                <span className="plan__mc">
                  {inr(r.mc)} <em>a lead · +{one(1000 / r.mc)} a day per ₹1,000</em>
                </span>
              </li>
            ))}
          </ol>
        </div>
      )}

      {panel === "sheet" && (
        <div className="plan__box">
          <div className="plan__boxhead">
            <p className="plan__note">
              Copy the ad set rows with their Spend and Leads columns and the Phase headings above them from Google Sheets,
              and paste here — or copy this plan out to paste into the sheet.
            </p>
            <button type="button" className="btn btn--ghost btn--sm" onClick={copySheet}>
              <ClipboardCopy size={12} /> {copied ? "Copied" : "Copy for Google Sheets"}
            </button>
          </div>
          <textarea className="plan__paste" value={pasteText} onChange={(e) => setPasteText(e.target.value)} rows={4} placeholder="Paste the plan here" />
          <span className="plan__actions">
            <button type="button" className="btn btn--sm" onClick={importSheet} disabled={!parsePlanSheet(pasteText)}>
              <ClipboardPaste size={12} /> Use this plan
            </button>
            {pasteText && !parsePlanSheet(pasteText) && <em className="plan__warn">No ad set rows found — each row should start with AS006, AS007…</em>}
          </span>

          {check && (
            <>
              <div className="plan__boxhead plan__checkhead">
                <h3 className="plan__title">Your sheet, against the last {HISTORY_DAYS} days</h3>
                <button type="button" className="linkish" onClick={() => save({ sheet: null })}>
                  Clear the pasted plan
                </button>
              </div>
              <div className="scroll-x">
                <table className="sheet plan__check">
                  <thead>
                    <tr>
                      <th>Phase</th>
                      <th className="num">Days</th>
                      <th className="num">Budget a day</th>
                      <th className="num">Sheet expects</th>
                      <th className="num">History says</th>
                      <th className="num">Gap</th>
                    </tr>
                  </thead>
                  <tbody>
                    {check.map((c, i) => (
                      <tr key={i}>
                        <td>Phase {i + 1}</td>
                        <td className="num">{c.days}</td>
                        <td className="num">{inr(c.spendPerDay)}</td>
                        <td className="num">{Math.round(c.planned)}</td>
                        <td className="num">{Math.round(c.predicted)}</td>
                        <td className={cx("num", c.gap < -0.5 && "is-short", c.gap > 0.5 && "is-up")}>
                          {c.gap > 0 ? "+" : ""}
                          {Math.round(c.gap)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      )}

      {panel === "how" && (
        <div className="plan__box">
          <ul className="plan__how">
            <li>
              <b>Each set's own last {HISTORY_DAYS} days,</b> with the recent ones counting most — a week-old day counts
              half as much as yesterday. So at the budget a set is on now, the plan gives back close to what it has been
              bringing in; the "Last 7 days, checked" card shows how close.
            </li>
            <li>
              <b>Budget now</b> is the daily budget set in Ads Manager, read at each Meta sync. Where it has not been read
              yet, it is the set's average spend over its last week. Type over it to plan from a different one.
            </li>
            <li>
              <b>Cost rises as budget does.</b> The next lead costs more than the average one, so money goes where the next
              is cheapest. Sets with few leads lean on the account ({inr(acct)} a lead).
            </li>
            <li>
              <b>At most {Math.round(cap * 100)}% a step</b> for anything the plan moves — Meta can restart learning on
              bigger changes. A budget you type is kept, and underlined if it jumps further.
            </li>
            <li>
              <b>{LEARNING_EVENTS} leads a week</b> is roughly what a set needs to leave learning; cells below that
              are shown in amber.
            </li>
          </ul>
        </div>
      )}
    </section>
  );
}

function PlanHead() {
  return (
    <div className="page-head plan__head">
      <PageInfo page="budget" />
      <div>
        <h1 className="page-head__title">Budget plan</h1>
        <p className="page-head__sub">Type a budget to see the leads it buys, or leads to see the budget they need.</p>
      </div>
    </div>
  );
}
