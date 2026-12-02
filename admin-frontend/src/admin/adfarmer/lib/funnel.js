/* ==========================================================================
   THE FUNNEL

   Three numbers the app has always held and never drawn: how many people
   reached the checkout, how many paid the ₹199, how many went on to buy the
   programme.

   Held as a shape rather than three figures because the shape is the
   argument. 637 → 174 → 16 says the business loses three quarters of its
   traffic at a payment page and nine tenths of what survives at the
   consultation, and which of those two to work on this month is a different
   decision with a different owner. Three numbers in a row on a card cannot
   ask that question; a funnel does nothing else.

   WHAT EACH STAGE IS WORTH

   The tripwire and the programme are kept apart all the way down. One is
   checkout money, the other is the Paid amounts health coaches recorded on
   the sales (₹0 for a sale with none recorded). Adding them into a single
   "value" would double-count what ROAS is measured on.
   ========================================================================== */

import { aggregate, filterByDate } from "./leads.js";
import { addDays, todayIso } from "./daterange.js";

export function funnelStages(leadRows, data, { days = 7, today = todayIso() } = {}) {
  const from = addDays(today, -(days - 1));
  const { rows } = filterByDate(leadRows || [], from, today);
  const t = aggregate(rows, data).totals;

  // This register's own checkout price — each funnel is its own register.
  const price = Number(data?.settings?.frontPrice) || 199;
  const started = t.leads || 0;
  const paid = t.paid || 0;
  const converted = t.converted || 0;

  /* Each stage carries its share of the TOP of the funnel and its share of
     the stage above it. They answer different questions — "2.5% of everyone
     who lands buys the programme" and "9% of the people who paid go on to" —
     and only the second is a rate anyone can act on. */
  const of = (n, base) => (base ? n / base : null);

  const stages = [
    {
      key: "started",
      label: "Checkout started",
      note: `reached the ₹${price} page`,
      count: started,
      ofTop: started ? 1 : null,
      ofPrev: null,
      money: null,
    },
    {
      key: "paid",
      label: `Paid ₹${price}`,
      note: "the tripwire",
      count: paid,
      ofTop: of(paid, started),
      ofPrev: of(paid, started),
      money: t.revenue || 0,
    },
    {
      key: "converted",
      label: `Bought the programme`,
      note: t.hcMissing ? `${t.hcMissing} with no amount recorded` : "at the amounts coaches recorded",
      count: converted,
      ofTop: of(converted, started),
      ofPrev: of(converted, paid),
      money: t.backend || 0,
    },
  ];

  /* The gap between stages, named as people rather than as a percentage —
     "463 never reached payment" is a number you can go and do something
     about in a way that "27% conversion" is not. */
  const drops = [
    { from: "started", to: "paid", lost: Math.max(0, started - paid), share: of(Math.max(0, started - paid), started) },
    { from: "paid", to: "converted", lost: Math.max(0, paid - converted), share: of(Math.max(0, paid - converted), paid) },
  ];

  return { days, from, to: today, price, stages, drops, totals: t, empty: started === 0 };
}
