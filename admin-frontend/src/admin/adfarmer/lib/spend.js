/* ==========================================================================
   SPEND — the Ads Manager export.

   Meta's ad-level export carries the pipe-delimited ad name, what was spent,
   and how each ad is delivering. All three join back to the register on the
   ad number at the front of the name, the same way leads do.

   This closes the two gaps the app couldn't cover on its own: there was no
   cost figure anywhere (so no CPL and no ROAS), and status had to be toggled
   by hand against Ads Manager.
   ========================================================================== */

import { adNumberOf, adsetNumberOf } from "./model.js";
import { autoMap, findHeaderRow, leadDateIso, normalizeHeader, parseDelimited } from "./leads.js";
import { roasOfBucket } from "./roas.js";

/* Spend arrives at whichever level the source records it. An Ads Manager
   export broken down by Ads gives one row per ad; a hand-kept sheet usually
   gives one row per ad set per day. Both are supported, and the level decides
   how far down the table cost figures can honestly be shown. */
export const SPEND_FIELDS = [
  { key: "adName", label: "Ad name", hints: ["adname"] },
  { key: "adsetName", label: "Ad set name", hints: ["adsetname", "adset", "adsetnamemeta"] },
  { key: "spend", label: "Amount spent", hints: ["amountspent", "adspent", "spent", "spend", "cost", "amount"] },
  { key: "delivery", label: "Delivery / status", hints: ["addelivery", "delivery", "adstatus", "status"] },
  { key: "impressions", label: "Impressions", hints: ["impressions"] },
  { key: "clicks", label: "Link clicks", hints: ["linkclicks", "clicks"] },
  { key: "results", label: "Results", hints: ["results"] },
  { key: "reach", label: "Reach", hints: ["reach"] },
  { key: "dateStart", label: "Reporting starts", hints: ["reportingstarts", "datestart", "startdate", "day", "date"] },
  { key: "dateEnd", label: "Reporting ends", hints: ["reportingends", "dateend", "enddate"] },
];

export function autoMapSpend(headers) {
  return autoMap(headers, SPEND_FIELDS);
}

export function findSpendHeaderRow(rows) {
  return findHeaderRow(rows, SPEND_FIELDS);
}

// One of the two name columns has to be present or nothing can be joined.
export function spendMappingReady(mapping) {
  return mapping.adName != null || mapping.adsetName != null;
}

/* -------------------------------------------------------------------------
   Currency

   Meta writes the account currency into the header itself — "Amount spent
   (INR)" — so it is read from there rather than guessed.
   ------------------------------------------------------------------------- */

export function currencyFromHeaders(headers) {
  for (const h of headers) {
    const m = String(h || "").match(/\(([A-Z]{3})\)/);
    if (m) return m[1];
  }
  return "INR";
}

/* -------------------------------------------------------------------------
   Delivery → status

   An unrecognised delivery value maps to null, meaning "leave this ad alone"
   rather than guessing at it.
   ------------------------------------------------------------------------- */

export function statusFromDelivery(value) {
  const s = normalizeHeader(value);
  if (!s) return null;
  // Checked first: "not_delivering" contains "delivering".
  if (s.includes("notdelivering")) return "Inactive";
  if (s.includes("paused") || s.includes("inactive") || s === "off") return "Inactive";
  if (s.includes("rejected") || s.includes("disapprov")) return "Inactive";
  // Meta's own words, which a CSV export never used: an archived or deleted
  // ad is not running, and without these it would sit here as Active for ever.
  if (s.includes("archived") || s.includes("deleted")) return "Inactive";
  if (s.includes("active") || s.includes("delivering") || s === "on") return "Active";
  return null;
}

function num(v) {
  const n = parseFloat(String(v ?? "").replace(/[^0-9.\-]/g, ""));
  return Number.isFinite(n) ? n : 0;
}

/* -------------------------------------------------------------------------
   Shaping + aggregation

   An export can hold one row per ad per day, so rows are summed per ad
   number. Delivery is taken from the last row seen for that ad — the most
   recent state wins.
   ------------------------------------------------------------------------- */

export function shapeSpendRows(rows, mapping) {
  const [, ...body] = rows;
  const pick = (r, key) => (mapping[key] == null ? "" : String(r[mapping[key]] ?? "").trim());
  return body
    .map((r) => {
      const adName = pick(r, "adName");
      const adsetName = pick(r, "adsetName");
      const dateStart = pick(r, "dateStart");
      return {
        adName,
        adsetName,
        adNumber: adNumberOf(adName),
        // Falls back to the ad name, because an ad name carries its ad set
        // number in the second segment when the row is ad-level.
        adsetNumber: adsetNumberOf(adsetName) || adsetNumberOf(String(adName).split("|")[2] || ""),
        spend: num(pick(r, "spend")),
        impressions: num(pick(r, "impressions")),
        clicks: num(pick(r, "clicks")),
        results: num(pick(r, "results")),
        reach: num(pick(r, "reach")),
        delivery: pick(r, "delivery"),
        dateStart,
        dateEnd: pick(r, "dateEnd"),
        // Same rule as leads: the reporting day is the day as written, not
        // the day it happens to be in Greenwich when you convert it.
        iso: leadDateIso({ date: dateStart }, new Date().getFullYear()),
      };
    })
    .filter((r) => r.adName || r.adsetName);
}

// Same reasoning as the leads: iso is this version's opinion about dateStart,
// so it is recomputed on load rather than trusted.
export function rehydrateSpendRows(rows) {
  return (rows || []).map((row) => ({
    ...row,
    /* THE NUMBER IS READ AGAIN ON THE WAY IN.

       Unlike a lead, a spend row has its ad number written into it at
       import and kept, so a row stored before adNumberOf learned to see
       past a prefix would stay unmatched until the day it was re-synced —
       and a row outside the sync window never is. Only the ones that have
       none are looked at again, which today is 372 of three thousand.

       See THE NUMBER IS AT THE FRONT in model.js. */
    adNumber: row.adNumber || adNumberOf(row.adName),
    iso: leadDateIso({ date: row.dateStart }, new Date().getFullYear()),
  }));
}

/* Which level the imported file records. Ad-level lets cost be attributed to
   each ad; ad-set-level cannot be split further without inventing a split, so
   ad rows honestly show nothing. */
export function spendLevel(rows) {
  if (rows.some((r) => r.adNumber)) return "ad";
  if (rows.some((r) => r.adsetNumber)) return "adset";
  return "none";
}

export function filterSpendByDate(rows, from, to) {
  if (!from && !to) return rows;
  return rows.filter((r) => {
    if (!r.iso) return true; // undated totals always count
    if (from && r.iso < from) return false;
    if (to && r.iso > to) return false;
    return true;
  });
}

function blank() {
  return { spend: 0, impressions: 0, clicks: 0, results: 0, conversations: 0, delivery: "", status: null };
}

export function aggregateSpend(rows, data) {
  const adByNumber = new Map(data.ads.map((a) => [String(a.number).toUpperCase(), a]));
  const adsetByNumber = new Map(data.adsets.map((a) => [String(a.number).toUpperCase(), a]));
  const byAd = new Map();
  const byAdset = new Map();
  const byCampaign = new Map();
  const unmatched = new Map();
  const totals = blank();
  let matchedRows = 0;

  const into = (map, id, row) => {
    if (!map.has(id)) map.set(id, blank());
    const b = map.get(id);
    b.spend += row.spend;
    b.impressions += row.impressions;
    b.clicks += row.clicks;
    b.results += row.results;
    // A messaging ad's own result: the WhatsApp conversation it started.
    b.conversations += Number(row.conversations) || 0;
    return b;
  };

  const miss = (key, row, label) => {
    if (!unmatched.has(key)) unmatched.set(key, { key, adName: label, ...blank() });
    const u = unmatched.get(key);
    u.spend += row.spend;
    u.impressions += row.impressions;
  };

  rows.forEach((row) => {
    totals.spend += row.spend;
    totals.impressions += row.impressions;
    totals.clicks += row.clicks;
    totals.conversations += Number(row.conversations) || 0;

    // Ad-level rows attribute all the way down.
    if (row.adNumber) {
      const ad = adByNumber.get(row.adNumber);
      if (!ad) return miss(row.adNumber, row, row.adName);
      matchedRows += 1;
      const b = into(byAd, ad.id, row);
      into(byAdset, ad.adsetId, row);
      into(byCampaign, ad.campaignId, row);
      const status = statusFromDelivery(row.delivery);
      if (row.delivery) b.delivery = row.delivery;
      if (status) b.status = status;
      return;
    }

    // Ad-set-level rows stop at the ad set. Splitting them across the ads
    // underneath would be a guess dressed up as a measurement.
    if (row.adsetNumber) {
      const adset = adsetByNumber.get(row.adsetNumber);
      if (!adset) return miss(row.adsetNumber, row, row.adsetName);
      matchedRows += 1;
      into(byAdset, adset.id, row);
      into(byCampaign, adset.campaignId, row);
      return;
    }

    miss(row.adsetName || row.adName || "(unnamed)", row, row.adsetName || row.adName);
  });

  return {
    byAd,
    byAdset,
    byCampaign,
    totals,
    level: spendLevel(rows),
    unmatched: [...unmatched.values()].sort((a, b) => b.spend - a.spend),
    matchedRows,
  };
}

/* -------------------------------------------------------------------------
   Status sync

   Returns the changes an import would make, so they can be shown before
   anything is written. An ad Meta says nothing recognisable about is left
   exactly as it is.
   ------------------------------------------------------------------------- */

/* adFacts is what the sync read off the ADS themselves — every ad in the
   account, whether or not it spent anything. Asked first, because the spend
   rows can only speak for ads that spent: an ad paused a fortnight ago stops
   producing rows altogether, so there was nothing left to carry its new
   status and it stayed Active in the register for ever. That is how an ad
   set showing seven live ads in Ads Manager counted nine here.

   The rows are still asked second, for a CSV import — which has delivery on
   it and no facts at all — and for any ad Meta said nothing recognisable
   about. An ad neither of them knows is left exactly as it is. */
export function statusChanges(rows, data, adFacts) {
  const agg = aggregateSpend(rows, data);
  const changes = [];
  data.ads.forEach((ad) => {
    const fact = adFacts?.[String(ad.number || "").toUpperCase()];
    const next = statusFromDelivery(fact?.status) || agg.byAd.get(ad.id)?.status;
    if (!next || next === ad.status) return;
    changes.push({ id: ad.id, number: ad.number, from: ad.status, to: next });
  });
  return { changes };
}

export function applyStatusChanges(ads, changes) {
  const byId = new Map(changes.map((c) => [c.id, c.to]));
  return ads.map((a) => (byId.has(a.id) ? { ...a, status: byId.get(a.id) } : a));
}

/* -------------------------------------------------------------------------
   Derived cost metrics
   ------------------------------------------------------------------------- */

/* No spend figure means "not known", never "free". Dividing zero by a real
   lead count gives a confident ₹0 cost per lead, which reads as the best
   result on the page — so every one of these stays null until there is a
   spend number to divide. */
/* Three costs, because there are three things worth buying and they are not
   the same thing.

   A LEAD is somebody who paid the 199. Someone who reached the checkout and
   left is an order created, not a lead — counting them in the denominator
   makes every ad look four times cheaper than it is, which is the direction
   an ad account can least afford to be wrong in.

   Cost per checkout is kept alongside it rather than thrown away: the gap
   between the two is the payment step, and it is the cheapest thing on the
   page to fix. */
export function costMetrics(spend, leads) {
  const s = spend?.spend || 0;
  if (!s) return { spend: 0, cpl: null, costPerCheckout: null, cpa: null, roas: null };
  return {
    spend: s,
    cpl: leads?.paid ? s / leads.paid : null,
    costPerCheckout: leads?.leads ? s / leads.leads : null,
    // What a programme conversion cost to buy — the number that decides
    // whether to scale, once you know what one is worth.
    cpa: leads?.converted ? s / leads.converted : null,
    // programme revenue / (spend - tripwire) - see lib/roas.js. Higher is better.
    roas: roasOfBucket(s, leads),
  };
}

export { parseDelimited };
