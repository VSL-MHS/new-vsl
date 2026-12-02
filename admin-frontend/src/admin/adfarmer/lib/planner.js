/* ==========================================================================
   THE BUDGET PLANNER

   The Strategy page could say which angles had been tried and nothing about
   the question actually asked of it every week: we are at 30 paid leads a
   day — to get to 35, which ad sets get the money?

   The honest answer is not "whichever is cheapest today". An ad set's cost
   per lead rises as its budget does — the audience it can reach at the price
   it is paying now runs out — so the right place for the next thousand
   rupees is wherever the NEXT lead is cheapest, not wherever the average one
   was. That is the standard way media budgets are planned (diminishing
   returns, allocated on marginal cost), and it is what this does, from each
   set's own history.

   IT WORKS BOTH WAYS

   Ask for leads and it returns the least budget that buys them. Give it a
   budget and it returns the most leads that budget buys. For one ad set on
   its own, a number of leads a day becomes the budget that has bought that
   many before, and a budget becomes the leads it has bought — the same curve
   read in either direction.

   THE CURVE

   Paid leads a day = k × spend^b, per ad set.

     b is how quickly returns fall away. It is read from the set's own days
     at different budgets where there are enough of them and enough spread
     in the spend to see it; where there are not, it leans on 0.75, a common
     starting elasticity for paid social, in proportion to how little the
     set's own days can say.

     k pins the curve to what the set actually did at the budget it has been
     running at — recent days counting most, a week-old day half as much as
     yesterday — so at the budget it is on now the plan gives back close to
     what it has been bringing in. That rate is leaned towards the account's
     cost per paid lead by three leads' worth, so a set with three payments
     cannot plan itself into a fortune.

   THE BUDGET NOW

     Ads Manager's own daily budget, where the Meta sync has read it. Spend
     only stands in for it where it has not.

   The marginal cost of a paid lead at a budget s is s^(1−b) / (k·b): the
   average cost divided by b, rising as s grows.

   THE RULES META SETS

     A budget change bigger than about 20% is a significant edit, and can
     send an ad set back into the learning phase — so no set the plan moves
     goes further than the step cap in one step. A change you type yourself
     is yours to make, and is flagged rather than refused.

     An ad set needs about fifty optimisation events a week to leave
     learning. Each planned budget says how many paid leads a week it should
     bring, and flags the ones that fall short.

   Nothing here touches Meta. It reads the register and says what to set.
   ========================================================================== */

import { addDays, todayIso } from "./daterange.js";
import { setOfLead, setOfSpend } from "./adsets.js";

export const STEP_CAP = 0.2;
export const LEARNING_EVENTS = 50;
export const PRIOR_ELASTICITY = 0.75;
export const PRIOR_PAID = 3;
export const STEP = 100;
export const HISTORY_DAYS = 28;
/* A day a week old counts half as much as yesterday, two weeks a quarter —
   so the plan reads a set as it is running now, not as it ran a month ago. */
export const HALF_LIFE = 7;

const upper = (v) => String(v ?? "").toUpperCase();
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const sum = (list, f) => list.reduce((n, x) => n + (f ? f(x) : x), 0);
const roundTo = (v, step = STEP) => Math.round(v / step) * step;

/* ------------------------------------------------------------------------
   WHAT EACH SET HAS DONE

   Whole days only, ending yesterday: today's spend and today's leads are
   both still arriving, and a part-day would read as a cheap day.
   ------------------------------------------------------------------------ */

/* EVERY SET IN THE LIBRARY, OR ONLY THE ONES THAT RAN.

   By default this reads what actually happened, so a set with no spend in
   the window is not in it — that is what a history is.

   The planner asks for the other thing. A set made this morning has no
   history by definition, so it appeared nowhere in the plan and there was
   no way to budget for it: "if I want to add any new adset in middle of
   week means I cant able to do". Nor did the "show" link help, which
   un-hides sets that HAVE run and are not running now.

   So `everySet` seeds a row for every ad set in the library and keeps the
   empty ones. They arrive at a budget of nothing, which puts them behind
   that same "show" link until a budget is typed for one. */
export function setHistory(leadRows, spendRows, data, { days = HISTORY_DAYS, today = todayIso(), budgets = null, everySet = false, adFacts = null } = {}) {
  const isos = [];
  for (let back = days; back >= 1; back -= 1) isos.push(addDays(today, -back));
  const inWindow = new Set(isos);

  const named = new Map((data?.adsets || []).map((s) => [upper(s.number), s]));
  const setOfAd = new Map();
  /* HOW MANY ADS ARE ACTUALLY RUNNING IN EACH SET.

     A budget is split between the ads that are on, so the same ₹8,000 is a
     different proposition across two ads and across nine. The page showed
     the money and the leads and said nothing about how many ways it was
     being divided.

     Meta's own word where the sync has it, because an ad switched off in
     Ads Manager an hour ago is off whatever the register still says; the
     register is the fallback for an account the sync has not reached. */
  const liveIn = new Map();
  const adsIn = new Map();
  const setById = new Map((data?.adsets || []).map((s) => [s.id, upper(s.number)]));
  (data?.ads || []).forEach((a) => {
    const num = setById.get(a.adsetId);
    if (!num) return;
    setOfAd.set(upper(a.number), num);
    adsIn.set(num, (adsIn.get(num) || 0) + 1);
    const said = adFacts?.[upper(a.number)]?.status;
    const on = said ? /^(active|delivering)/i.test(String(said)) : a.status === "Active";
    if (on) liveIn.set(num, (liveIn.get(num) || 0) + 1);
  });

  const sets = new Map();
  const at = (num) => {
    if (!sets.has(num)) sets.set(num, new Map(isos.map((iso) => [iso, { spend: 0, paid: 0 }])));
    return sets.get(num);
  };
  // Seeded before the rows, so a set that never ran still gets its days.
  if (everySet) named.forEach((_, num) => at(num));

  (spendRows || []).forEach((r) => {
    if (!inWindow.has(r.iso)) return;
    const num = setOfSpend(r);
    if (!num) return;
    at(num).get(r.iso).spend += Number(r.spend) || 0;
  });
  (leadRows || []).forEach((r) => {
    if (!r.paid || r.convOnly || !inWindow.has(r.iso)) return;
    const num = setOfLead(r) || setOfAd.get(upper(r.adNumber)) || "";
    if (!num) return;
    at(num).get(r.iso).paid += 1;
  });

  return [...sets.entries()]
    .map(([number, byDay]) => {
      const list = isos.map((iso) => ({ iso, ...byDay.get(iso) }));
      const spendDays = list.filter((d) => d.spend > 0);
      const week = list.slice(-7);
      const recent = week.filter((d) => d.spend > 0);
      const set = named.get(number) || null;
      /* The budget it is on now. Ads Manager's own daily budget where the
         sync has read it; otherwise the last week's days that spent, rounded
         to the step. Zero for a set Meta says is not running, or that has
         not spent this week. */
      const meta = budgets?.[number] || null;
      const paused = Boolean(meta?.status) && meta.status !== "ACTIVE";
      const fromSpend = recent.length ? roundTo(sum(recent, (d) => d.spend) / recent.length) : 0;
      return {
        number,
        id: set?.id || null,
        name: set?.name || "",
        type: set?.type || "",
        days: list,
        spendDays: spendDays.length,
        spend: sum(list, (d) => d.spend),
        paid: sum(list, (d) => d.paid),
        // Per day it actually ran, so a paused weekend does not halve it.
        avgSpend: spendDays.length ? sum(spendDays, (d) => d.spend) / spendDays.length : 0,
        yesterday: list.at(-1),
        week: { spend: sum(week, (d) => d.spend), paid: sum(week, (d) => d.paid), spendDays: recent.length },
        current: paused ? 0 : meta?.daily || fromSpend,
        budgetFrom: paused ? "paused" : meta?.daily ? "meta" : "spend",
        // Nothing at all in four weeks. Its figures are the account's, not its own.
        ran: spendDays.length > 0,
        // See HOW MANY ADS ARE ACTUALLY RUNNING IN EACH SET.
        live: liveIn.get(number) || 0,
        ads: adsIn.get(number) || 0,
      };
    })
    .filter((h) => everySet || h.spend > 0)
    .sort((a, b) => a.number.localeCompare(b.number));
}

export function accountCpl(history) {
  const spend = sum(history, (h) => h.spend);
  const paid = sum(history, (h) => h.paid);
  return paid ? spend / paid : null;
}

/* WHAT A DAY COSTS ON AN ORDINARY SET HERE.

   Only used for a set that has never run: it has no budget of its own to
   read a curve at, so it is given the account's. Averaged over the days
   sets actually spent rather than over all sets and all days, so a library
   full of stopped sets does not drag it towards nothing. */
export function accountDaily(history) {
  const ran = (history || []).filter((h) => h.spendDays > 0);
  const spend = sum(ran, (h) => h.spend);
  const days = sum(ran, (h) => h.spendDays);
  return days ? spend / days : null;
}

/* ------------------------------------------------------------------------
   THE CURVE, READ EITHER WAY
   ------------------------------------------------------------------------ */

export function fitCurve(h, { accountCpl: acct = null, typicalSpend = null, prior = PRIOR_ELASTICITY, priorPaid = PRIOR_PAID, halfLife = HALF_LIFE } = {}) {
  const live = h.days.filter((d) => d.spend > 0);
  const n = live.length;

  let b = prior;
  let evidence = 0;
  if (n >= 7) {
    const xs = live.map((d) => Math.log(d.spend));
    const ys = live.map((d) => Math.log(d.paid + 0.5));
    const mx = sum(xs) / n;
    const my = sum(ys) / n;
    const sxx = sum(xs, (x) => (x - mx) ** 2);
    const sxy = sum(xs.map((x, i) => (x - mx) * (ys[i] - my)));
    if (sxx > 0) {
      const spread = Math.sqrt(sxx / n);
      /* Leaned on in proportion to how much the days can say: three weeks
         of them, and budgets that moved by at least a third. Flat budgets
         say nothing about what a bigger one would do. */
      evidence = Math.min(1, n / 21) * Math.min(1, spread / 0.3);
      b = evidence * clamp(sxy / sxx, 0.4, 1) + (1 - evidence) * prior;
    }
  }

  /* Leads per rupee, and the spend it was bought at, both read with the
     recent days counting most — so at the budget a set is running now, the
     curve gives back close to what it has actually been bringing in. Leaned
     towards the account by three paid leads' worth, which a set with plenty
     of its own barely feels and a set with three payments leans on hard. */
  const n0 = h.days.length;
  const weight = h.days.map((_, i) => 0.5 ** ((n0 - 1 - i) / halfLife));
  const wSpend = sum(h.days.map((d, i) => weight[i] * d.spend));
  const wPaid = sum(h.days.map((d, i) => weight[i] * d.paid));
  const wDays = sum(h.days.map((d, i) => (d.spend > 0 ? weight[i] : 0)));
  const rate = acct ? (wPaid + priorPaid) / (wSpend + priorPaid * acct) : wSpend ? wPaid / wSpend : 0;
  /* A SET THAT HAS NEVER RUN IS READ AT THE ACCOUNT'S OWN DAY.

     With no spending day to anchor it, s0 came out 0, and a curve anchored
     at nothing has k = 0 — every budget buys no leads. The row was in the
     plan and could not be planned with: type ₹5,000 and it reads 0.0 a day.

     There is no honest figure for a set that has never run, so it is given
     the account's: an ordinary day's budget here, at the account's own cost
     per lead, with the prior elasticity above and below it. It is a guess
     and it is labelled one — `ran` is false and the row says NEW — but it
     is a guess in the right order of magnitude, which nought is not. */
  const anchored = wDays ? wSpend / wDays : h.avgSpend;
  const s0 = anchored > 0 ? anchored : typicalSpend && acct ? typicalSpend : 0;
  const p0 = rate * s0;
  const k = s0 > 0 && p0 > 0 ? p0 / s0 ** b : 0;

  const confidence = h.paid >= 20 && n >= 14 ? "solid" : h.paid >= 8 && n >= 7 ? "fair" : "thin";
  return { k, b, s0, p0, evidence, confidence };
}

/* A budget, read as the paid leads a day it has bought. */
export const paidAt = (curve, spend) => (spend > 0 && curve.k > 0 ? curve.k * spend ** curve.b : 0);

/* Paid leads a day, read as the budget that has bought them. */
export const budgetFor = (curve, paidPerDay) => (paidPerDay > 0 && curve.k > 0 ? (paidPerDay / curve.k) ** (1 / curve.b) : 0);

export function marginalCost(curve, spend) {
  if (!(curve.k > 0)) return Infinity;
  const s = Math.max(spend, STEP);
  return s ** (1 - curve.b) / (curve.k * curve.b);
}

/* The plan held up against the days it came from.

   Each of the last `days` days, at what each set ACTUALLY spent, read
   through its curve — beside the paid leads those days actually brought. If
   the two are far apart the curve is wrong for that set, and it is better
   seen here than discovered a phase into the plan. */
export function backtest(rows, { days = 7 } = {}) {
  const sets = rows.map((r) => {
    const recent = r.days.slice(-days);
    return {
      number: r.number,
      spend: sum(recent, (d) => d.spend),
      actual: sum(recent, (d) => d.paid),
      predicted: sum(recent, (d) => paidAt(r.curve, d.spend)),
    };
  });
  const actual = sum(sets, (s) => s.actual);
  const predicted = sum(sets, (s) => s.predicted);
  return {
    days,
    sets,
    spend: sum(sets, (s) => s.spend),
    actual,
    predicted,
    closeness: actual ? Math.max(0, 1 - Math.abs(predicted - actual) / actual) : null,
  };
}

/* ------------------------------------------------------------------------
   WHERE THE MONEY GOES
   ------------------------------------------------------------------------ */

const totalPaid = (rows, budget) => sum(rows, (r) => paidAt(r.curve, budget[r.number] || 0));
const totalSpend = (budget) => sum(Object.values(budget));

function bounds(rows, { start, cap, locked, step }) {
  const budget = {};
  const lo = {};
  const hi = {};
  rows.forEach((r) => {
    const s = start[r.number] ?? r.current ?? 0;
    budget[r.number] = s;
    lo[r.number] = locked[r.number] ? s : Math.max(0, Math.ceil((s * (1 - cap)) / step) * step);
    hi[r.number] = locked[r.number] ? s : Math.floor((s * (1 + cap)) / step) * step;
  });
  return { budget, lo, hi };
}

/* Leads in: the least money that reaches `target` paid leads a day from
   `start`, moving no unlocked set by more than `cap` of where it started. */
export function allocate(rows, { target, start = {}, cap = STEP_CAP, locked = {}, step = STEP } = {}) {
  const { budget, lo, hi } = bounds(rows, { start, cap, locked, step });
  const gainOf = (r) => paidAt(r.curve, budget[r.number] + step) - paidAt(r.curve, budget[r.number]);
  const lossOf = (r) => paidAt(r.curve, budget[r.number]) - paidAt(r.curve, budget[r.number] - step);

  let guard = 0;
  if (totalPaid(rows, budget) < target) {
    // Up: each step to the set whose next step buys a paid lead for least.
    while (totalPaid(rows, budget) < target && guard++ < 200000) {
      let pick = null;
      let best = Infinity;
      rows.forEach((r) => {
        if (budget[r.number] + step > hi[r.number]) return;
        const gain = gainOf(r);
        if (gain <= 0) return;
        if (step / gain < best) {
          best = step / gain;
          pick = r;
        }
      });
      if (!pick) break;
      budget[pick.number] += step;
    }
  } else {
    // Down: take a step from whichever set's last step bought least, while the target still holds.
    while (guard++ < 200000) {
      let pick = null;
      let worst = -Infinity;
      rows.forEach((r) => {
        if (budget[r.number] - step < lo[r.number]) return;
        const loss = lossOf(r);
        if (totalPaid(rows, budget) - loss < target) return;
        const cost = loss > 0 ? step / loss : Infinity;
        if (cost > worst) {
          worst = cost;
          pick = r;
        }
      });
      if (!pick) break;
      budget[pick.number] -= step;
    }
  }

  const expected = totalPaid(rows, budget);
  return { budget, expected, spend: totalSpend(budget), reached: expected >= target - 1e-9 };
}

/* Budget in: the most paid leads `spendTarget` a day buys from `start`,
   within the same limits. Each step goes where it buys most; if the budget
   is below what is spent now, steps come off wherever they bought least. */
export function allocateSpend(rows, { spendTarget, start = {}, cap = STEP_CAP, locked = {}, step = STEP } = {}) {
  const { budget, lo, hi } = bounds(rows, { start, cap, locked, step });
  let guard = 0;
  if (totalSpend(budget) < spendTarget) {
    while (totalSpend(budget) + step <= spendTarget + 1e-9 && guard++ < 200000) {
      let pick = null;
      let best = 0;
      rows.forEach((r) => {
        if (budget[r.number] + step > hi[r.number]) return;
        const gain = paidAt(r.curve, budget[r.number] + step) - paidAt(r.curve, budget[r.number]);
        if (gain > best) {
          best = gain;
          pick = r;
        }
      });
      if (!pick) break;
      budget[pick.number] += step;
    }
  } else {
    while (totalSpend(budget) - step >= spendTarget - 1e-9 && guard++ < 200000) {
      let pick = null;
      let least = Infinity;
      rows.forEach((r) => {
        if (budget[r.number] - step < lo[r.number]) return;
        const loss = paidAt(r.curve, budget[r.number]) - paidAt(r.curve, budget[r.number] - step);
        if (loss < least) {
          least = loss;
          pick = r;
        }
      });
      if (!pick) break;
      budget[pick.number] -= step;
    }
  }
  const spend = totalSpend(budget);
  return { budget, expected: totalPaid(rows, budget), spend, reached: Math.abs(spend - spendTarget) < step };
}

/* The same money, placed better: steps move from the set whose last step
   buys least to the one whose next buys most, while that gains anything. */
export function rebalance(rows, { start = {}, cap = STEP_CAP, locked = {}, step = STEP } = {}) {
  const { budget, lo, hi } = bounds(rows, { start, cap, locked, step });
  const before = totalPaid(rows, budget);

  let guard = 0;
  while (guard++ < 200000) {
    let giver = null;
    let taker = null;
    let loss = Infinity;
    let gain = -Infinity;
    rows.forEach((r) => {
      if (budget[r.number] - step >= lo[r.number]) {
        const l = paidAt(r.curve, budget[r.number]) - paidAt(r.curve, budget[r.number] - step);
        if (l < loss) {
          loss = l;
          giver = r;
        }
      }
      if (budget[r.number] + step <= hi[r.number]) {
        const g = paidAt(r.curve, budget[r.number] + step) - paidAt(r.curve, budget[r.number]);
        if (g > gain) {
          gain = g;
          taker = r;
        }
      }
    });
    if (!giver || !taker || giver === taker || gain - loss <= 1e-6) break;
    budget[giver.number] -= step;
    budget[taker.number] += step;
  }

  const after = totalPaid(rows, budget);
  return { budget, before, after, gain: after - before, spend: totalSpend(budget) };
}

/* How many capped steps a target takes, and the budgets at each. */
export function stepsTo(rows, { target, start = {}, cap = STEP_CAP, locked = {}, step = STEP, most = 12 } = {}) {
  const steps = [];
  let from = start;
  for (let i = 0; i < most; i += 1) {
    const a = allocate(rows, { target, start: from, cap, locked, step });
    steps.push(a);
    if (a.reached) break;
    const moved = rows.some((r) => (a.budget[r.number] || 0) !== (from[r.number] ?? r.current ?? 0));
    if (!moved) break;
    from = a.budget;
  }
  return steps;
}

/* ------------------------------------------------------------------------
   THE MONTH, IN PHASES
   ------------------------------------------------------------------------ */

export function daysInMonth(iso) {
  const [y, m] = String(iso).split("-").map(Number);
  return new Date(y, m, 0).getDate();
}

/* A month in phases the way it is already written down: equal phases with
   the odd days on the last one — thirty days in four is 7, 7, 7 and 9. */
export function phaseDays(monthDays, count) {
  const n = Math.max(1, Math.round(count));
  const base = Math.floor(monthDays / n);
  return Array.from({ length: n }, (_, i) => (i === n - 1 ? monthDays - base * (n - 1) : base));
}

/* A month's total shared across its phases, as an amount a day in each.

   Even: the same a day throughout. Step up: each phase a step higher than
   the one before — by the same step limit the budgets move at, so the plan
   climbs at a pace Meta's learning phase tolerates — and the whole month
   still adds up to the total. */
export function splitTotal(total, days, { split = "ramp", growth = STEP_CAP } = {}) {
  const weights = days.map((d, i) => (split === "ramp" ? (1 + growth) ** i : 1) * d);
  const whole = sum(weights);
  return days.map((d, i) => (whole && d ? (total * weights[i]) / whole / d : 0));
}

/* Each phase is a target of leads a day or a budget a day, planned from the
   budgets the phase before ended on. A set can be pinned inside a phase —
   by the budget you give it, or by the leads you want from it, which becomes
   the budget that has bought that many before — and the rest are planned
   around it. */
export function planPhases(rows, { phases = [], start = {}, cap = STEP_CAP, locked = {}, step = STEP } = {}) {
  let from = start;
  return phases.map((ph) => {
    const pinned = {};
    const pinnedLeads = {};
    Object.entries(ph.fixed || {}).forEach(([number, f]) => {
      const r = rows.find((x) => x.number === number);
      if (!r || !f) return;
      if (f.spend != null) pinned[number] = Math.max(0, Number(f.spend) || 0);
      else if (f.leads != null) {
        const perDay = Math.max(0, Number(f.leads) || 0) / Math.max(1, ph.days);
        pinned[number] = roundTo(budgetFor(r.curve, perDay));
        pinnedLeads[number] = perDay;
      }
    });

    const free = rows.filter((r) => pinned[r.number] == null);
    const pinnedSpend = sum(Object.values(pinned));
    const pinnedPaid = sum(
      rows.filter((r) => pinned[r.number] != null),
      (r) => pinnedLeads[r.number] ?? paidAt(r.curve, pinned[r.number]),
    );

    const byBudget = ph.budget != null;
    const a = byBudget
      ? allocateSpend(free, { spendTarget: Math.max(0, ph.budget - pinnedSpend), start: from, cap, locked, step })
      : allocate(free, { target: Math.max(0, (ph.target || 0) - pinnedPaid), start: from, cap, locked, step });

    const budget = { ...a.budget, ...pinned };
    const was = from;
    from = budget;
    const sets = rows.map((r) => {
      const s = budget[r.number] || 0;
      const prev = was[r.number] ?? r.current ?? 0;
      const perDay = pinnedLeads[r.number] ?? paidAt(r.curve, s);
      const change = prev ? (s - prev) / prev : null;
      return {
        number: r.number,
        spend: s,
        change,
        pinned: ph.fixed?.[r.number]?.spend != null ? "spend" : ph.fixed?.[r.number]?.leads != null ? "leads" : null,
        // A pinned change past the step limit is yours to make — and worth knowing.
        overCap: change != null && Math.abs(change) > cap + 1e-9,
        paidPerDay: perDay,
        leads: perDay * ph.days,
        perWeek: perDay * 7,
        learning: perDay * 7 < LEARNING_EVENTS,
      };
    });
    const spendPerDay = totalSpend(budget);
    const paidPerDay = sum(sets, (s) => s.paidPerDay);
    return {
      ...ph,
      budget,
      sets,
      spendPerDay,
      spendTotal: spendPerDay * ph.days,
      paidPerDay,
      leads: paidPerDay * ph.days,
      reached: byBudget ? a.reached || pinnedSpend >= ph.budget : paidPerDay >= (ph.target || 0) - 1e-9,
    };
  });
}

/* ------------------------------------------------------------------------
   PAST THE STEP LIMIT, ON THE SETS THAT ARE RUNNING
   ------------------------------------------------------------------------ */

/* When the running sets cannot reach a phase's target at the step limit, the
   raises past it that close the gap: each extra ₹100 goes to whichever set
   buys the most for it, until the target is met. Only sets already in the
   plan — never a locked one, and never one whose budget was typed for that
   phase. Phase by phase, because each phase's budgets are where the next
   one starts. */
export function topUp(rows, { phases = [], start = {}, cap = STEP_CAP, locked = {}, step = STEP, most = 2000 } = {}) {
  const fixed = phases.map((ph) => ({ ...(ph.fixed || {}) }));
  const withPins = () => phases.map((ph, j) => ({ ...ph, fixed: fixed[j] }));
  const raises = [];
  for (let i = 0; i < phases.length; i += 1) {
    const planned = planPhases(rows, { phases: withPins(), start, cap, locked, step });
    const ph = planned[i];
    let gap = (phases[i].target || 0) - ph.paidPerDay;
    if (gap <= 1e-6) continue;
    const usable = rows.filter((r) => !locked[r.number] && r.curve?.k > 0 && !fixed[i][r.number]);
    const budget = { ...ph.budget };
    const prev = i ? planned[i - 1].budget : Object.fromEntries(rows.map((r) => [r.number, start[r.number] ?? r.current ?? 0]));
    const moved = new Set();
    /* Spread first. The cheapest next lead would otherwise pile the whole gap
       onto one set — +300% in a step, certain to restart its learning — so the
       first pass lets no set go past twice the step limit, and only what that
       cannot cover goes further. */
    [1 + 2 * cap, Infinity].forEach((limit) => {
      let guard = 0;
      while (gap > 1e-6 && guard++ < most) {
        let pick = null;
        let best = 0;
        usable.forEach((r) => {
          const s = budget[r.number] || 0;
          if (limit !== Infinity && (prev[r.number] || 0) > 0 && s + step > (prev[r.number] || 0) * limit) return;
          const gain = paidAt(r.curve, s + step) - paidAt(r.curve, s);
          if (gain > best) {
            best = gain;
            pick = r;
          }
        });
        if (!pick) break;
        budget[pick.number] = (budget[pick.number] || 0) + step;
        gap -= best;
        moved.add(pick.number);
      }
    });
    moved.forEach((number) => {
      fixed[i][number] = { spend: budget[number] };
      raises.push({ phase: i, number, from: ph.budget[number] || 0, to: budget[number] });
    });
  }
  const planned = planPhases(rows, { phases: withPins(), start, cap, locked, step });
  return {
    raises,
    phases: planned,
    leads: sum(planned, (p) => p.leads),
    reached: planned.every((p, i) => p.paidPerDay >= (phases[i].target || 0) - 1e-6),
  };
}

/* A plan somebody wrote, against what the history says those budgets buy. */
export function checkPlan(rows, sheetPhases = []) {
  const byNumber = new Map(rows.map((r) => [r.number, r]));
  return sheetPhases.map((ph) => {
    const sets = Object.keys(ph.budget || {}).map((number) => {
      const r = byNumber.get(number);
      const perDay = r ? paidAt(r.curve, ph.budget[number]) : null;
      return {
        number,
        spend: ph.budget[number],
        planned: ph.leads?.[number] ?? null,
        predicted: perDay == null ? null : perDay * ph.days,
      };
    });
    const planned = sum(sets, (s) => s.planned || 0);
    const predicted = sum(sets, (s) => s.predicted || 0);
    return { days: ph.days, spendPerDay: sum(sets, (s) => s.spend || 0), planned, predicted, gap: predicted - planned, sets };
  });
}

/* ------------------------------------------------------------------------
   TO AND FROM THE SHEET
   ------------------------------------------------------------------------ */

const money = (v) => Number(String(v ?? "").replace(/[₹,\s]/g, ""));
const isNumber = (v) => String(v ?? "").replace(/[₹,\s]/g, "") !== "" && Number.isFinite(money(v));

/* A plan pasted out of Google Sheets, in the layout the business already
   uses: a row per ad set, a Spend and a Leads column per phase, and "Phase 1
   - 7 days" above them. Rows that do not name an ad set — the totals — are
   skipped, because they are worked out again here. */
export function parsePlanSheet(text) {
  const lines = String(text || "")
    .split(/\r?\n/)
    .map((l) => l.split("\t"));

  const days = [];
  lines.forEach((cells) =>
    cells.forEach((c) => {
      const m = String(c).match(/phase\s*\d+\s*[-–—]?\s*(\d+)\s*day/i);
      if (m) days.push(Number(m[1]));
    }),
  );

  const rows = [];
  lines.forEach((cells) => {
    const label = String(cells[0] || "");
    const code = label.match(/\bAS\s*0*(\d{1,4})\b/i);
    if (!code) return;
    const figures = cells.slice(1).filter(isNumber).map(money);
    rows.push({ number: `AS${code[1].padStart(3, "0")}`, label: label.trim(), figures });
  });
  if (!rows.length) return null;

  const pairs = Math.max(...rows.map((r) => Math.floor(r.figures.length / 2)));
  const phases = Array.from({ length: pairs }, (_, i) => ({ days: days[i] || 7, budget: {}, leads: {} }));
  rows.forEach((r) => {
    for (let i = 0; i < pairs; i += 1) {
      if (r.figures[i * 2] == null) continue;
      phases[i].budget[r.number] = r.figures[i * 2];
      phases[i].leads[r.number] = r.figures[i * 2 + 1] ?? null;
    }
  });
  return { phases, sets: rows.map((r) => ({ number: r.number, label: r.label })) };
}

const inr = (v) => `₹${Math.round(v).toLocaleString("en-IN")}`;

export function planToSheet(rows, phases) {
  const label = (r) => {
    const tail = String(r.name || "")
      .replace(new RegExp(`^${r.number}_?`, "i"), "")
      .replace(/_/g, " ")
      .trim();
    return tail ? `${r.number} – ${tail}` : r.number;
  };
  const out = [];
  out.push(["Adset Names / Spend & Leads", ...phases.flatMap((p, i) => [`Phase ${i + 1} - ${p.days} days`, ""])]);
  out.push(["", ...phases.flatMap(() => ["Spend", "Leads"])]);
  rows.forEach((r) => {
    out.push([
      label(r),
      ...phases.flatMap((p) => {
        const s = p.sets.find((x) => x.number === r.number);
        return [inr(s?.spend || 0), String(Math.round(s?.leads || 0))];
      }),
    ]);
  });
  out.push(["Total", ...phases.flatMap((p) => [inr(p.spendPerDay), String(Math.round(p.leads))])]);
  out.push(["Total spend (phase)", ...phases.flatMap((p) => [inr(p.spendTotal), ""])]);
  out.push(["Total spend (all phases)", inr(sum(phases, (p) => p.spendTotal))]);
  out.push(["Total leads", String(Math.round(sum(phases, (p) => p.leads)))]);
  return out.map((cells) => cells.join("\t")).join("\n");
}

/* ========================================================================
   WHICH SETS THE PLAN IS PLANNING FOR

   Three questions, and they were three lines inside the component that
   draws the table — which is no place for a rule about the register, and
   no place a test can reach.

   1. IS IT RUNNING. A set that spent nothing this week is left out, or it
      would sit in the plan at a budget of nothing. A budget typed for one
      brings it back in: that is what typing a budget means.

   2. WAS IT ASKED FOR. "Show" reveals the ones left out by rule 1.

   3. WAS IT TAKEN OUT BY HAND. This one beats both. A set left out for not
      running comes back when the idle ones are shown; one taken out by
      hand stays out until it is put back, or taking it out would mean
      nothing the moment that link was pressed.

   Nothing here deletes. `off` is a list of sets not to plan for, and every
   figure typed for them is left where it is, so putting one back is an undo
   rather than a fresh start — there is nothing to snapshot and nothing to
   restore, so nothing can come back subtly different from what went away.
   ======================================================================== */
export function planSets(sets = [], { budgets = {}, off = [], showIdle = false } = {}) {
  const out = new Set(off || []);
  const live = (r) => r.current > 0 || (budgets?.[r.number] || 0) > 0;
  return (sets || []).filter((r) => !out.has(r.number) && (showIdle || live(r)));
}

/* How many are being left out for not running — counted after the ones
   taken out by hand, which are not "left out", they are gone on purpose. */
export function idleCount(sets = [], { budgets = {}, off = [] } = {}) {
  const all = planSets(sets, { budgets, off, showIdle: true }).length;
  return all - planSets(sets, { budgets, off }).length;
}

/* The sets that can be put into the plan: everything the account has that
   the plan is not planning for. */
export function addableSets(sets = [], inPlan = []) {
  const have = new Set(inPlan.map((r) => r.number));
  return (sets || []).filter((r) => !have.has(r.number));
}
