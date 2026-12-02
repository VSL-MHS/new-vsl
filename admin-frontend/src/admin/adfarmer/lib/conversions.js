/* ==========================================================================
   CONVERSIONS — the programme sales, counted at their own source.

   Until now a conversion reached the app only by riding on a lead row: the
   sheet stamped LEAD STATUS against a lead whose phone matched a payment,
   and the app counted the stamps. That works for the money that came from a
   tracked ad, and quietly loses everything else.

   It loses it because the join runs the wrong way round. A lead row can only
   report a conversion that landed on a lead — so a person who watched the ad,
   then rang from a different number, or was closed weeks after their lead
   fell outside the sheet's window, simply never appears. Not as a small
   number, either: 103 of 205 payments, ₹29,87,000, sit outside the leads
   sheet entirely.

   So conversions get their own feed, read straight from the payments tab, and
   the leads join becomes a question asked ABOUT that feed rather than the
   thing that produces it:

     total          every payment, deduplicated by person
     attributed     those whose person also appears in the leads — an ad can
                    be credited
     unattributed   the rest. Real money, no traceable ad.

   The unattributed ones are deliberately not thrown away and not silently
   folded into the total that ROAS is computed from. They are shown, with
   who and when, because "we sold this and cannot say which ad did it" is a
   fact worth looking at rather than a rounding error — and because the
   people in that list can often be asked.
   ========================================================================== */

import { autoMap, findHeaderRow, leadDateIso } from "./leads.js";

/* The Conv Sync tab. PERSON KEY is the join — the last ten digits of the
   phone, normalised in the sheet so that +91, 91 and bare formats all land on
   one value. IN LEADS is the sheet's own answer to the attribution question;
   it is imported for cross-checking but never trusted over the app's, because
   a flag computed once in a sheet goes stale the moment lead history moves
   and the app's answer is recomputed from whatever leads it currently holds. */
export const CONVERSION_FIELDS = [
  { key: "person", label: "Person key", required: true, hints: ["personkey", "phone10", "phone", "whatsapp", "mobile", "contact"] },
  { key: "date", label: "Conversion date", hints: ["convdate", "conversiondate", "convertedat", "date"] },
  { key: "name", label: "Name", hints: ["name", "customername"] },
  { key: "coach", label: "Coach", hints: ["coach"] },
  { key: "setter", label: "Setter", hints: ["setter"] },
  { key: "source", label: "Source", hints: ["utmsource", "source"] },
  { key: "inLeads", label: "In leads (sheet)", hints: ["inleads", "matched"] },
  { key: "paidAmount", label: "Paid amount", hints: ["paidamount", "amountpaid"] },
];

export function autoMapConversions(headers) {
  return autoMap(headers, CONVERSION_FIELDS);
}

export function findConversionHeaderRow(rows) {
  return findHeaderRow(rows, CONVERSION_FIELDS);
}

// Without a person key there is nothing to join on and nothing to dedupe by,
// so the feed cannot do its job at all. Everything else is decoration.
export function conversionMappingReady(mapping) {
  return mapping.person != null;
}

const moneyOf = (v) => {
  const n = parseFloat(String(v ?? "").replace(/[^0-9.\-]/g, ""));
  return Number.isFinite(n) ? n : 0;
};

const digits = (v) => String(v ?? "").replace(/[^0-9]/g, "");

/* The same normalisation the sheet applies, repeated here rather than
   assumed. A feed hand-built from a different tab, or a column mapped by
   hand to a raw phone rather than the helper, would otherwise join against
   nothing and report every payment as untraceable. */
export function personKeyOf(value) {
  const d = digits(value);
  return d ? d.slice(-10) : "";
}

export function shapeConversionRows(rows, mapping, fallbackYear) {
  const [, ...body] = rows;
  const pick = (r, key) => (mapping[key] == null ? "" : String(r[mapping[key]] ?? "").trim());
  return body
    .map((r) => {
      const row = {
        person: personKeyOf(pick(r, "person")),
        date: pick(r, "date"),
        name: pick(r, "name"),
        coach: pick(r, "coach"),
        setter: pick(r, "setter"),
        source: pick(r, "source"),
        inLeads: /^y/i.test(pick(r, "inLeads")),
        // What the coach typed as paid - the same figure the Sales Board sums.
        paidAmount: moneyOf(pick(r, "paidAmount")),
        // Whether the sale is the 199 - MHS funnel's. Undefined where the source has no such column.
        in199: mapping.in199 == null ? undefined : /^y/i.test(pick(r, "in199")),
      };
      return { ...row, iso: leadDateIso(row, fallbackYear) };
    })
    .filter((r) => r.person);
}

export function rehydrateConversionRows(rows, fallbackYear) {
  return (rows || []).map((row) => ({ ...row, iso: row.iso || leadDateIso(row, fallbackYear) }));
}

/* One person, one sale.

   The payments tab has carried no repeated phone so far, but it is an
   append-only log maintained by hand and a person paying an instalment twice
   would arrive as two rows. Counting those as two conversions would invent
   ₹29,000 of programme value, which is the same fault the leads feed had —
   worth closing here before it happens rather than after.

   The earliest row wins, so the date reported is when the sale was made. */
export function dedupeConversions(rows) {
  const seen = new Set();
  return [...(rows || [])]
    .sort((a, b) => String(a.iso || "").localeCompare(String(b.iso || "")))
    .filter((r) => {
      if (!r.person || seen.has(r.person)) return false;
      seen.add(r.person);
      return true;
    });
}

export function filterConversionsByDate(rows, from, to) {
  if (!from && !to) return rows;
  return rows.filter((r) => {
    if (!r.iso) return false;
    if (from && r.iso < from) return false;
    if (to && r.iso > to) return false;
    return true;
  });
}

/* Which conversions an ad can be credited for.

   Attribution is decided against the leads the app is holding right now, not
   against the sheet's IN LEADS column, so extending lead history improves the
   answer without anybody re-running a formula. `disagrees` counts the rows
   where the two verdicts differ — normally zero, and a useful smoke alarm
   for a leads feed that has drifted from the payments tab. */
export function aggregateConversions(rows, leadRows) {
  const keys = new Set((leadRows || []).map((r) => personKeyOf(r.person)).filter(Boolean));
  const unique = dedupeConversions(rows);

  const attributed = [];
  const unattributed = [];
  let disagrees = 0;

  unique.forEach((r) => {
    const matched = keys.has(r.person);
    if (matched) attributed.push(r);
    else unattributed.push(r);
    if (keys.size && matched !== r.inLeads) disagrees += 1;
  });

  return {
    total: unique.length,
    attributed: attributed.length,
    unattributed: unattributed.length,
    /* Newest first: this list is read to decide who to ring, and the useful
       end of it is the recent one. */
    list: unattributed.slice().sort((a, b) => String(b.iso || "").localeCompare(String(a.iso || ""))),
    disagrees,
  };
}
