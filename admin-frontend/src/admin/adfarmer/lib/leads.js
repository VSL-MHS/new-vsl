/* ==========================================================================
   LEADS — pulling the VSL leads sheet in and joining it to the ad register.

   The join is on the ad NUMBER parsed off the front of UTM_CONTENT, not on the
   whole string. Real utm_content values drift from the five naming shapes
   (AD067_R2_V, AD011_RT_General_Wide), and the numbering is the one part that
   never moves — so `AD067_anything` still finds AD067.

   Columns are matched by header NAME, never by position: the Leads CRM sheet
   has hidden columns and its letters move around.
   ========================================================================== */

import { adNumberOf } from "./model.js";
import { pageOf } from "./splits.js";

export const LEAD_FIELDS = [
  { key: "utmContent", label: "UTM content", required: true, hints: ["utmcontent", "adcontent", "campaigncontent", "content"] },
  { key: "utmTerm", label: "UTM term (ad set)", hints: ["utmterm", "adset", "adsetname", "term"] },
  { key: "utmCampaign", label: "UTM campaign", hints: ["utmcampaign", "campaignname"] },
  { key: "orderStatus", label: "Order status", hints: ["orderstatus", "paymentstatus", "status"] },
  { key: "amount", label: "Amount", hints: ["amount", "revenue", "value", "price", "paid"] },
  { key: "leadStatus", label: "Lead status", hints: ["leadstatus"] },
  { key: "consultation", label: "Consultation", hints: ["consultation", "consultationdate", "consultdate", "consulted", "consult"] },
  { key: "conversionDate", label: "Conversion date", hints: ["conversiondate", "converteddate", "conversion"] },
  { key: "date", label: "Date", hints: ["date", "leaddate", "createdat", "timestamp"] },
  { key: "time", label: "Time", hints: ["time"] },
  { key: "month", label: "Month", hints: ["month"] },
  { key: "name", label: "Name", hints: ["name", "leadname", "customername"] },
  /* The sheet's own UNIQUE / DUPLICATE marker.

     One person who fills the checkout form twice arrives as two rows, and
     both carry the same conversion. Counted per row that is two conversions
     at 29,000 each — so a duplicate does not merely miscount a lead, it
     invents 29,000 of programme revenue and lifts ROAS with it.

     The sheet already works out which row is the real one. This reads that
     answer rather than guessing at one: there is no phone or email in the
     feed, so the only key the app could dedupe on itself would be ad plus
     date, which would merge two genuine same-day conversions from one ad. */
  { key: "duplicate", label: "Unique / duplicate", hints: ["unique", "duplicate", "uniqueduplicate", "dedupe", "dupe", "isduplicate"] },
  /* Who the row is about — a person key, or the phone if you publish it.

     Better than the UNIQUE / DUPLICATE flag when it is available, because it
     is a fact rather than a derived answer: the app can work out the
     duplicates itself and stays right even if the sheet's formula drifts.

     It does NOT have to be the phone number, and should not be. The feed is
     a public URL — anyone holding it can read every row — and this column
     only has to tell two people apart, never identify one. A MATCH() against
     the phone column gives each distinct person a stable integer and leaves
     the phone in the sheet where it belongs. */
  { key: "person", label: "Person key", hints: ["personkey", "leadkey", "personid", "customerkey", "customerid", "person", "phone", "whatsapp", "mobile", "contact"] },
  /* The 1:1 consult level a health coach records against a converted sale —
     see normalizeLevel just below, which reads this down to l1/l2 for the
     Dashboard's sales-by-level toggle and the Results page's Programme
     L1/L2 cards. Missing from this list entirely until now: both of those
     read row.level, but with no field here to map a sheet column onto it,
     autoMap() could never set mapping.level, so every row's level was ""
     and both features always read zero regardless of what the sheet held. */
  { key: "level", label: "Consult level", hints: ["level", "consultlevel", "consultationlevel", "hclevel", "hcconsultlevel"] },
  /* What the coach typed as paid for this sale, beside the level in the same
     1:1 outcome form — the Results page's Programme L1/L2 cards sum this per
     level instead of pricing every conversion at the flat list rate. */
  { key: "paidAmount", label: "Paid amount", hints: ["paidamount", "amountpaid", "hcpaidamount"] },
];

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];

/* -------------------------------------------------------------------------
   Delimited-text parsing (CSV from an export, TSV from a straight paste)
   ------------------------------------------------------------------------- */

export function detectDelimiter(text) {
  const firstLine = String(text).split(/\r?\n/, 1)[0] || "";
  const tabs = (firstLine.match(/\t/g) || []).length;
  const commas = (firstLine.match(/,/g) || []).length;
  return tabs > commas ? "\t" : ",";
}

// Quote-aware, so copy text containing commas or newlines survives.
export function parseDelimited(text, delimiter) {
  const d = delimiter || detectDelimiter(text);
  const rows = [];
  let row = [];
  let cell = "";
  let quoted = false;
  const s = String(text).replace(/\r\n/g, "\n").replace(/\r/g, "\n");

  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if (quoted) {
      if (ch === '"') {
        if (s[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          quoted = false;
        }
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === d) {
      row.push(cell);
      cell = "";
    } else if (ch === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else {
      cell += ch;
    }
  }
  row.push(cell);
  rows.push(row);
  return rows.filter((r) => r.some((c) => String(c).trim() !== ""));
}

export function normalizeHeader(h) {
  return String(h || "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

// Exact hint matches win over partial ones, so UTM_CAMPAIGN never steals the
// column meant for "campaign" and vice versa.
export function autoMap(headers, fields = LEAD_FIELDS) {
  const norm = headers.map(normalizeHeader);
  const mapping = {};
  const taken = new Set();

  for (const pass of ["exact", "partial"]) {
    for (const field of fields) {
      if (mapping[field.key] != null) continue;
      for (let i = 0; i < norm.length; i += 1) {
        if (taken.has(i) || !norm[i]) continue;
        const hit = field.hints.some((h) => (pass === "exact" ? norm[i] === h : norm[i].includes(h)));
        if (hit) {
          mapping[field.key] = i;
          taken.add(i);
          break;
        }
      }
    }
  }
  return mapping;
}

/* Sheets often carry a title above the real header — "MHS 199 Leads" sitting
   alone on row 1. Assuming row 1 is the header then maps nothing at all, so
   the first few rows are scored and the one that recognises the most columns
   wins. Ties go to the earliest row. */
/* Which column the date really lives in.

   The CRM sheet carries both a hand-kept MONTH + Date + TIme trio and a
   machine-written full timestamp, and both of the latter two headers read
   "date" once normalised. The hand-kept pair stops being filled in partway
   down the sheet — a fifth of the rows have it blank — while the timestamp
   never does, so choosing by header name alone silently drops those rows out
   of every date-filtered view.

   So the column is chosen by what is IN it: whichever candidate holds a whole
   date on the most rows. Only headers that are EXACTLY a date hint are
   candidates, which is what stops "CONVERSION DATE" or "OFFLINE PAID DATE"
   from winning the job and back-dating every lead to the day it converted.
   Ties leave the existing choice alone. */
export function refineDateColumn(rows, mapping, fields = LEAD_FIELDS) {
  const headers = rows[0] || [];
  const body = rows.slice(1, 500);
  const hints = fields.find((f) => f.key === "date")?.hints;
  if (!body.length || !hints) return mapping;

  const claimed = new Set(
    Object.entries(mapping)
      .filter(([key]) => key !== "date")
      .map(([, index]) => index)
  );
  const score = (i) => (i == null ? -1 : body.filter((r) => isFullDate(r[i])).length);

  let best = mapping.date ?? null;
  let bestScore = score(best);
  headers.forEach((h, i) => {
    if (claimed.has(i) || !hints.includes(normalizeHeader(h))) return;
    const s = score(i);
    if (s > bestScore) {
      best = i;
      bestScore = s;
    }
  });

  return best == null || best === mapping.date ? mapping : { ...mapping, date: best };
}

export function findHeaderRow(rows, fields = LEAD_FIELDS, limit = 8) {
  let best = { index: 0, score: -1 };
  for (let i = 0; i < Math.min(rows.length, limit); i += 1) {
    const score = Object.keys(autoMap(rows[i], fields)).length;
    if (score > best.score) best = { index: i, score };
  }
  return best.index;
}

/* -------------------------------------------------------------------------
   Row shaping
   ------------------------------------------------------------------------- */

function money(v) {
  const n = parseFloat(String(v ?? "").replace(/[^0-9.\-]/g, ""));
  return Number.isFinite(n) ? n : 0;
}

const NEGATIVE = /^(not\s*converted|no|none|n\/a|-|pending|not\s*done|not\s*booked)$/i;

function truthyCell(v) {
  const s = String(v ?? "").trim();
  if (!s) return false;
  return !NEGATIVE.test(s);
}

/* The consult level a health coach records against a converted lead —
   "level 1" / "level 2" in the CRM's own words, read down to the short code
   the Dashboard's sales-by-level toggle switches on. Anything else (blank,
   a sheet-based funnel that has never carried this column) reads as "",
   which is a real answer: no level recorded, not level 1 by default. */
// "l12" = the coach picked "L1 & L2" (2026-11-19) — its own group beside L1 and L2.
const LEVEL_CODE = { "level 1": "l1", "level 2": "l2", "level 1 & 2": "l12" };
const normalizeLevel = (v) => LEVEL_CODE[String(v ?? "").trim().toLowerCase()] || "";

/* Every row is one checkout attempt, and it ended one of three ways: the
   money arrived, the money was refused, or the order was raised and never
   paid for. Three separate facts about a lead, and lumping the last two
   together hides the difference between somebody who tried to pay and
   somebody who never got that far — one is a payment problem you can fix,
   the other is a persuasion problem you cannot fix at the gateway. */

/* Only the word DUPLICATE counts as one. Anything else — UNIQUE, blank, a
   column that was never mapped — is a real row, so a feed without the column
   behaves exactly as it did before the column existed. Never guess a row
   away: the failure mode of over-eager deduping is money vanishing from the
   figures with nothing on screen to explain it. */
export function isDuplicate(v) {
  return /^\s*(duplicate|dupe|dup)\s*$/i.test(String(v ?? ""));
}

export function isPaid(orderStatus) {
  const s = String(orderStatus || "").toLowerCase();
  if (isFailed(s)) return false; // "payment_failed" contains neither, but be certain
  return s.includes("payment_success") || s.includes("success") || s === "paid" || s === "captured";
}

export function isFailed(orderStatus) {
  const s = String(orderStatus || "").toLowerCase();
  return s.includes("fail") || s.includes("declin") || s.includes("cancel");
}

/* A whole date in one cell — "2026-08-28 14:56:08", "4 Aug 2026". A bare day
   number is deliberately not one: "28" parses to something in JavaScript, and
   whatever that something is, it isn't August the 28th. */
export function isFullDate(v) {
  const s = String(v ?? "").trim();
  if (!s || !/[a-z]|[-/]/i.test(s)) return false;
  return !Number.isNaN(new Date(s).getTime());
}

const pad = (n) => String(n).padStart(2, "0");

/* Which day a lead belongs to, as the sheet writes it — never via UTC.

   The timestamps are local wall-clock: "2026-08-30 00:15:50" is a quarter
   past midnight in Chennai. Turning that into a Date and calling
   toISOString() moves it back five and a half hours and files it under the
   29th, so every sale between midnight and 05:30 landed on the wrong day.
   One payment out of eighteen was enough to make the whole day's figure
   disagree with the sheet it came from, which is the sort of small wrongness
   that costs a report its credibility.

   So the calendar date is taken as written when it is written plainly, and
   read off the LOCAL fields otherwise. A day here means a day where the ads
   ran, not a day in Greenwich. */
export function leadDateIso(row, fallbackYear) {
  const raw = String(row.date ?? "").trim();

  const plain = raw.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (plain) return `${plain[1]}-${plain[2]}-${plain[3]}`;

  if (isFullDate(raw)) {
    const d = new Date(raw);
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }

  const day = parseInt(raw, 10);
  const monthIdx = MONTHS.indexOf(String(row.month || "").trim().toLowerCase());
  if (Number.isFinite(day) && monthIdx >= 0) return `${fallbackYear}-${pad(monthIdx + 1)}-${pad(day)}`;

  return null;
}

/* WHEN THE SALE HAPPENED, as opposed to when the lead arrived.

   The sheet writes this as DD/MM/YYYY — 02/09/2026 — which is the one format
   `new Date()` reads back to front, so it is picked apart by hand rather
   than guessed at. Anything that is not a date (the column also carries the
   literal "Not Converted") returns null, and a sale with no readable date
   falls back to the lead's own date below rather than disappearing.

   ISO first, because a re-imported row may already have been normalised. */
export function conversionIso(row) {
  if (row?.convIso) return row.convIso;
  const raw = String(row?.conversionDate ?? "").trim();
  const iso = raw.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  const dmy = raw.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})/);
  if (!dmy) return null;
  return `${dmy[3]}-${pad(Number(dmy[2]))}-${pad(Number(dmy[1]))}`;
}

// The sheet splits a lead across MONTH ("August") + Date (26) + Time, with no
// year anywhere, so a fallback year has to be supplied for those rows.
export function parseLeadDate(row, fallbackYear) {
  const raw = String(row.date ?? "").trim();
  if (isFullDate(raw)) return new Date(raw);
  const day = parseInt(raw, 10);
  const monthIdx = MONTHS.indexOf(String(row.month || "").trim().toLowerCase());
  if (Number.isFinite(day) && monthIdx >= 0) {
    return new Date(Date.UTC(fallbackYear, monthIdx, day));
  }
  return null;
}

/* Everything a stored row derives rather than records.

   A shaped row keeps both what the sheet said (date, month, orderStatus,
   amount) and what we worked out from it (iso, paid, failed, adNumber). Only
   the first kind is evidence; the second is this version of the app's opinion
   about it, and opinions get corrected.

   They were being stored and trusted, which meant a browser left open on
   yesterday's bundle could sync and quietly write yesterday's arithmetic back
   over a fix — which is exactly what happened the afternoon the day-boundary
   bug was fixed. So the derived half is recomputed on load, and whatever code
   is running now decides what the recorded half means. */
export function rehydrateRows(rows, fallbackYear) {
  return (rows || []).map((row) => ({
    ...row,
    adNumber: adNumberOf(row.utmContent),
    /* Which landing page this person saw, when the ad's link was a page test
       — read off the same utm_content as the ad number, and null for the
       ordinary leads, which is nearly all of them. See lib/splits.js. */
    page: pageOf(row.utmContent),
    paid: isPaid(row.orderStatus),
    failed: isFailed(row.orderStatus),
    iso: leadDateIso(row, row.year || fallbackYear),
  }));
}

/* Which conversion rows are the same conversion twice.

   A second pass, because it cannot be answered one row at a time: whether a
   row is the first to record a conversion depends on every row before it.

   Two sources, in this order:

     1. The sheet's own UNIQUE / DUPLICATE column, if the feed carries it.
        An explicit answer beats a derived one — somebody looked.

     2. A person key plus the conversion date. The same person converting on
        the same date is one conversion; the same person converting on two
        different dates is two, because that is two purchases.

   Deliberately NOT windowed. The flag is a property of the row, exactly as
   it is in the sheet, so the answer does not change depending on the date
   range you happen to be looking at — otherwise the first row of a pair
   falling outside the window would promote its duplicate and August would
   disagree with August-plus-July about the same conversion.

   With neither source present nothing is marked, and the figures are what
   they were before either column existed. */
export function markDuplicateConversions(rows) {
  const seen = new Set();
  return rows.map((row) => {
    if (!row.converted) return row;
    if (row.duplicate) return { ...row, converted: false };
    if (!row.person) return row;
    const key = `${row.person}|${row.conversionDate || ""}`;
    if (seen.has(key)) return { ...row, converted: false, duplicate: true };
    seen.add(key);
    return row;
  });
}

export function shapeRows(rows, mapping, fallbackYear) {
  const [, ...body] = rows;
  const pick = (r, key) => (mapping[key] == null ? "" : (r[mapping[key]] ?? "").trim());
  const shaped = body
    .map((r) => {
      const row = {
        utmContent: pick(r, "utmContent"),
        utmTerm: pick(r, "utmTerm"),
        utmCampaign: pick(r, "utmCampaign"),
        orderStatus: pick(r, "orderStatus"),
        amount: money(pick(r, "amount")),
        leadStatus: pick(r, "leadStatus"),
        consultation: pick(r, "consultation"),
        conversionDate: pick(r, "conversionDate"),
        date: pick(r, "date"),
        time: pick(r, "time"),
        month: pick(r, "month"),
        name: pick(r, "name"),
        duplicate: pick(r, "duplicate"),
        person: pick(r, "person"),
        level: normalizeLevel(pick(r, "level")),
        paidAmount: money(pick(r, "paidAmount")),
      };
      return {
        ...row,
        adNumber: adNumberOf(row.utmContent),
        page: pageOf(row.utmContent),
        paid: isPaid(row.orderStatus),
        failed: isFailed(row.orderStatus),
        // Whether this row records a conversion at all. Whether it is the
        // FIRST row to record it is settled below, once every row is known.
        converted: truthyCell(row.conversionDate) || truthyCell(row.leadStatus),
        duplicate: isDuplicate(row.duplicate),
        consulted: truthyCell(row.consultation),
        iso: leadDateIso(row, fallbackYear),
        convIso: conversionIso(row),
      };
    })
    /* Is this a lead at all, or a blank row the sheet's formulas left behind?
       The test used to be "has a utm_content or a name", which quietly made
       NAME load-bearing — and NAME is the first column dropped when the feed
       is trimmed for privacy. Forty-six leads arrive with no utm_content at
       all (direct traffic, a broken link), and six of them paid; without a
       name column to fall back on they would simply stop being counted, and
       the total would drop by 46 with nothing to explain it.

       An order status or a date is just as good a sign that somebody was
       there. They still cannot be attributed to an ad — they show up under
       "no utm_content" in the unmatched list — but they are leads. */
    .filter((r) => r.utmContent || r.name || r.orderStatus || r.date);

  return markDuplicateConversions(shaped);
}

/* -------------------------------------------------------------------------
   Aggregation
   ------------------------------------------------------------------------- */

function blank() {
  // first/last: the span this bucket has actually been delivering over, which
  // is what separates "a weak ad" from "an ad that started yesterday".
  // hcRevenue/hcMissing: real money, not list price — see the note on
  // hcRevenue's own += below.
  return {
    leads: 0, created: 0, failed: 0, paid: 0, consulted: 0, converted: 0, merged: 0,
    revenue: 0, backend: 0, value: 0, hcRevenue: 0, hcMissing: 0, leveled: 0, leveledRevenue: 0, first: null, last: null,
  };
}

/* A sale the health coach stamped with a level (L1 / L2) is counted here so the
   Programme L1 / L2 / All boxes can split sales by level. Pricing does not depend
   on it: every sale is worth the Paid amount the coach recorded (hcRevenue),
   levelled or not, and ₹0 when nothing was recorded. */
function noteLevel(bucket, row) {
  if (row.level === "l1" || row.level === "l2" || row.level === "l12") {
    bucket.leveled += 1;
    bucket.leveledRevenue += row.paidAmount || 0;
  }
}

/* created + failed + paid always equals leads, so the three read as one
   funnel rather than three unrelated counts that happen to be near each
   other. A row is counted once. */
function add(bucket, row) {
  /* Present only because the SALE landed in this window; the lead itself
     arrived before it. It brings its conversion and nothing else — counting
     it as a lead would invent a lead the window never saw, and inflate every
     rate whose denominator is leads. */
  if (row.convOnly) {
    bucket.converted += 1;
    if (row.paidAmount) bucket.hcRevenue += row.paidAmount;
    else bucket.hcMissing += 1;
    noteLevel(bucket, row);
    return;
  }
  bucket.leads += 1;
  if (row.iso) {
    if (!bucket.first || row.iso < bucket.first) bucket.first = row.iso;
    if (!bucket.last || row.iso > bucket.last) bucket.last = row.iso;
  }
  if (row.paid) {
    bucket.paid += 1;
    bucket.revenue += row.amount;
  } else if (row.failed) {
    bucket.failed += 1;
  } else {
    bucket.created += 1;
  }
  if (row.consulted) bucket.consulted += 1;
  if (row.converted) {
    bucket.converted += 1;
    /* The coach's own typed-in paid amount — see revenueSql in the admin
       backend, which the Sales Board already trusts as real revenue, read
       here the same way rather than pricing every conversion at a flat
       list rate. A conversion with nothing recorded
       doesn't invent a number — it's counted in hcMissing instead, so a
       level with several such sales reads as "data missing", not "worth
       less than it is". */
    if (row.paidAmount) bucket.hcRevenue += row.paidAmount;
    else bucket.hcMissing += 1;
    noteLevel(bucket, row);
  }
  /* Counted, not hidden. A number that quietly went down is a number nobody
     trusts — the screen can say how many rows were folded together. */
  else if (row.duplicate && (row.conversionDate || row.leadStatus)) bucket.merged += 1;
}

/* THE WINDOW, AND THE TWO DIFFERENT DATES IT HAS TO HONOUR

   A lead has two events in it: the day the person arrived, and the day they
   bought. Filtering the rows on the arrival date and then counting the sales
   inside what survives answers a question nobody asks — "how many people who
   first appeared this week have EVER paid" — and it reads on screen as the
   sale count for the week.

   Over seven days those are not close. On this account's own figures the week
   of 1 September showed 5 that way against 24 sales that actually landed in
   it, because 19 of the 24 came from leads who arrived in August. The
   Programme figure was a fifth of the truth and the ROAS built on it was too,
   while "Sales (all)" beside it — counted from the payments feed, by payment
   date — said 24 and looked like a contradiction.

   So the window is applied to each event on its own date:

     leads, checkouts, payments, revenue  → the ARRIVAL date
     conversions and the programme value  → the CONVERSION date

   Rows are carried in from outside the window when their sale landed inside
   it, marked convOnly so they contribute the sale and nothing else. Rows
   inside the window whose sale landed elsewhere keep everything except the
   conversion. Per-ad figures follow automatically, because a carried-in row
   still names the ad that earned it.

   A sale with no readable date keeps the old behaviour and rides on its
   lead's date — an unplaceable sale is better counted in roughly the right
   week than dropped. */
export function filterByDate(rows, from, to) {
  if (!from && !to) return { rows, undated: 0 };
  let undated = 0;
  const within = (iso) => !!iso && (!from || iso >= from) && (!to || iso <= to);
  const soldIn = (r) => {
    const when = conversionIso(r);
    return when ? within(when) : within(r.iso);
  };

  const kept = [];
  rows.forEach((r) => {
    if (!r.iso) {
      undated += 1;
      // An undated lead can still carry a dated sale, and that sale belongs
      // to the window it landed in.
      if (r.converted && soldIn(r)) kept.push({ ...r, convOnly: true });
      return;
    }
    const arrived = within(r.iso);
    const sold = r.converted && soldIn(r);
    if (arrived) kept.push(sold ? r : { ...r, converted: false });
    else if (sold) kept.push({ ...r, convOnly: true });
  });
  return { rows: kept, undated };
}

/*
  Returns per-ad / per-ad-set / per-campaign buckets, plus the rows whose
  utm_content matched no ad in the register. That unmatched list is the point:
  it is exactly the set of ads that were created in Ads Manager without ever
  being logged here.
*/
export function aggregate(rows, data) {
  const adByNumber = new Map(data.ads.map((a) => [String(a.number).toUpperCase(), a]));
  const byAd = new Map();
  const byAdset = new Map();
  const byCampaign = new Map();
  const unmatched = new Map();

  rows.forEach((row) => {
    const ad = row.adNumber ? adByNumber.get(row.adNumber) : null;
    if (!ad) {
      const key = row.adNumber || row.utmContent || "(no utm_content)";
      if (!unmatched.has(key)) {
        unmatched.set(key, { key, utmContent: row.utmContent, utmTerm: row.utmTerm, ...blank() });
      }
      add(unmatched.get(key), row);
      return;
    }
    if (!byAd.has(ad.id)) byAd.set(ad.id, blank());
    add(byAd.get(ad.id), row);
    if (!byAdset.has(ad.adsetId)) byAdset.set(ad.adsetId, blank());
    add(byAdset.get(ad.adsetId), row);
    if (!byCampaign.has(ad.campaignId)) byCampaign.set(ad.campaignId, blank());
    add(byCampaign.get(ad.campaignId), row);
  });

  const totals = blank();
  rows.forEach((r) => add(totals, r));

  /* What the ads are actually worth.

     The 199 checkout is a tripwire, not the business: the money is in the
     coaching programme a converted lead buys afterwards. Counting only the
     199s made the whole account read 0.23x — a number that says stop
     everything — when it is running at 4.4x. AS009 reads 18x once the
     programme is counted, and it was on the same page as sets doing 0.02x
     with nothing to tell them apart.

     Kept separate rather than folded into `revenue`: the 199s are money that
     arrived at checkout, the programme value is the Paid amount the health
     coach recorded on the 1:1 form (hcRevenue). ROAS is programme value ÷
     spend, as in the main admin app — the 199s are shown but not added in.
     A sale with no amount recorded counts ₹0 and stays visible as hcMissing;
     it is never priced at a list rate. */
  const priced = (bucket) => {
    bucket.backend = bucket.hcRevenue;
    bucket.value = bucket.hcRevenue;
    return bucket;
  };
  [byAd, byAdset, byCampaign, unmatched].forEach((m) => m.forEach(priced));
  priced(totals);

  return {
    byAd,
    byAdset,
    byCampaign,
    totals,
    unmatched: [...unmatched.values()].sort((a, b) => b.leads - a.leads),
    matchedRows: rows.length - [...unmatched.values()].reduce((n, u) => n + u.leads, 0),
  };
}

export function rate(part, whole) {
  if (!whole) return 0;
  return (part / whole) * 100;
}
