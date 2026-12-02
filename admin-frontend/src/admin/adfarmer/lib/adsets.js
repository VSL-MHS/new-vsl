/* ==========================================================================
   AD SETS, SIDE BY SIDE

   The board answers "which ad" one set at a time. Nothing answered "which
   SET", and the difference is where the money actually gets decided: budget
   is set per ad set, so the comparison that changes tomorrow's spend is
   across them, not inside one.

   It matters because the two facts point opposite ways right now. AS006
   takes the largest share of the week's budget and converts worst of the
   six, at three times AS009's cost per paid lead. Every per-set card on the
   board is individually correct and none of them can say that, because
   saying it requires holding all six in view at once.

   COST PER PAID LEAD IS THE COLUMN

   Not rate, and not spend. Rate ignores what the leads cost — a set at 33%
   is not better if its leads cost four times as much. Spend ignores what
   came back. The two divided is the number a budget decision is actually
   made on, and it is the one figure the register could never show per set.

   Sets with no spend recorded are kept, with cost left null rather than
   zero. A missing figure and a free lead are not the same thing, and only
   one of them is ever true.
   ========================================================================== */

import { adsetNumberOf } from "./model.js";
import { addDays, todayIso } from "./daterange.js";

const upper = (v) => String(v ?? "").toUpperCase();

/* The set an ad belongs to, as the row itself reports it.

   Spend rows carry adsetNumber from the Meta sync. Lead rows carry only
   UTM_TERM — "AS009_RW_Creative_Male_Broad" — so the number is read off the
   front of it with the same rule the importer uses, and the descriptive tail
   is ignored. That is what lets a set be renamed in Ads Manager without
   orphaning a week of leads. */
export function setOfLead(row) {
  return upper(adsetNumberOf(row?.utmTerm) || "");
}

export function setOfSpend(row) {
  return upper(row?.adsetNumber || adsetNumberOf(row?.adsetName) || "");
}

export function adsetRollup(leadRows, spendRows, data, { days = 7, today = todayIso() } = {}) {
  const from = addDays(today, -(days - 1));
  const inWindow = (iso) => iso && iso >= from && iso <= today;

  const named = new Map((data?.adsets || []).map((s) => [upper(s.number), s]));

  /* Which set an ad belongs to, per the register. UTM_TERM is the first
     answer and the register is the fallback: a lead that arrived with the
     term missing still names its AD, and the ad knows its own set. Without
     this those leads count toward no set at all while their spend does,
     which reads as a set with budget and no traffic. */
  const setOfAd = new Map();
  (data?.ads || []).forEach((a) => {
    const set = (data?.adsets || []).find((s) => s.id === a.adsetId);
    if (set) setOfAd.set(upper(a.number), upper(set.number));
  });
  const setForLead = (row) => setOfLead(row) || setOfAd.get(upper(row?.adNumber)) || "";
  const rows = new Map();
  const at = (num) => {
    if (!rows.has(num)) {
      const set = named.get(num);
      rows.set(num, {
        number: num,
        name: set?.name || "",
        id: set?.id || null,
        /* A set in the files but not the register still gets a row — it is
           spending real money and hiding it is how the hiring campaigns went
           unnoticed for a month. */
        known: Boolean(set),
        spend: 0,
        leads: 0,
        paid: 0,
      });
    }
    return rows.get(num);
  };

  (leadRows || []).forEach((r) => {
    if (!inWindow(r.iso)) return;
    const num = setForLead(r);
    if (!num) return;
    const b = at(num);
    b.leads += 1;
    if (r.paid) b.paid += 1;
  });

  (spendRows || []).forEach((r) => {
    if (!inWindow(r.iso)) return;
    const num = setOfSpend(r);
    if (!num) return;
    at(num).spend += Number(r.spend) || 0;
  });

  const list = [...rows.values()].map((b) => ({
    ...b,
    rate: b.leads ? b.paid / b.leads : null,
    // Null, not zero: no spend recorded is not a free lead.
    cost: b.spend > 0 && b.paid > 0 ? b.spend / b.paid : null,
  }));

  const totals = list.reduce(
    (t, b) => ({ spend: t.spend + b.spend, leads: t.leads + b.leads, paid: t.paid + b.paid }),
    { spend: 0, leads: 0, paid: 0 }
  );
  totals.rate = totals.leads ? totals.paid / totals.leads : null;
  totals.cost = totals.spend > 0 && totals.paid > 0 ? totals.spend / totals.paid : null;

  const priced = list.filter((b) => b.cost != null);
  const best = priced.length ? Math.min(...priced.map((b) => b.cost)) : null;
  const worst = priced.length ? Math.max(...priced.map((b) => b.cost)) : null;

  return {
    days,
    from,
    to: today,
    totals,
    best,
    worst,
    /* Ordered by what they cost, cheapest first — the order a budget
       conversation happens in. Sets with no cost to compare sit at the end
       rather than sorting as zero and leading the table. */
    rows: list.sort((a, b) => {
      if (a.cost == null && b.cost == null) return b.spend - a.spend;
      if (a.cost == null) return 1;
      if (b.cost == null) return -1;
      return a.cost - b.cost;
    }),
  };
}

/* Which sets are worth moving money between.

   Only stated when there is enough behind both to mean it: a set that took
   two paid leads can post any cost per lead at all, and acting on that is
   how a good set gets defunded. */
export const MIN_PAID_TO_COMPARE = 8;

export function budgetAdvice(rollup) {
  const usable = rollup.rows.filter((b) => b.cost != null && b.paid >= MIN_PAID_TO_COMPARE);
  if (usable.length < 2) return null;
  const cheapest = usable[0];
  const dearest = usable[usable.length - 1];
  if (dearest.cost <= cheapest.cost * 1.5) return null;
  return {
    cheapest,
    dearest,
    /* What a third of the expensive set's budget would buy at the cheap
       set's price, less what it buys now. Deliberately a third rather than
       all of it: an audience has a ceiling, and a claim that moving
       everything scales linearly would be arithmetic pretending to be a
       forecast. */
    move: dearest.spend / 3,
    gain: Math.round(dearest.spend / 3 / cheapest.cost - dearest.spend / 3 / dearest.cost),
  };
}
