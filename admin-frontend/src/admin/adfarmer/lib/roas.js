/* THE ONE ROAS FORMULA, used on every screen:

     ROAS = programme revenue / (ad spend - tripwire revenue)

   Programme revenue is what the Sales Board shows as Revenue (the amount the health coach typed as paid on each converted
   lead). Tripwire revenue is the front-end price times the people who paid it (199 x payment success). What is left of the
   ad spend after the tripwire has paid part of it back is the "net ad cost", and ROAS is how many rupees of programme revenue
   each rupee of that net cost brought. HIGHER IS BETTER: 1.00 is break-even (the programme sales exactly paid the net cost),
   2.00 means twice.

   Null when it does not exist: no spend, or the tripwire alone already covers the whole spend (no net cost to divide by).
   A net cost with no programme sale yet reads 0 - a real zero, the worst return. */
export const ROAS_OK = 1; // break-even: the programme sales have paid back the net ad cost
export const ROAS_GOOD = 2;
// What a rule or a sort compares when an ad has no return at all: the worst possible reading.
export const ROAS_NONE = 0;

export const roasFrom = (spend, tripwire, programme) => {
  const net = (Number(spend) || 0) - (Number(tripwire) || 0);
  return net > 0 ? (Number(programme) || 0) / net : null;
};

// From a lead bucket (see aggregate in lib/leads.js): its tripwire 199s are `revenue`, its programme money `backend`.
export const roasOfBucket = (spend, leads) => roasFrom(spend, leads?.revenue, leads?.backend ?? leads?.hcRevenue);

export const roasGood = (r) => r != null && r >= ROAS_OK;

export const showRoas = (r, digits = 2) => (r == null || !Number.isFinite(r) ? "—" : r.toFixed(digits));
