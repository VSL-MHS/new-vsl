/* ==========================================================================
   AUTO-SYNC

   When a published-CSV link is saved, that document refreshes itself: once
   when the app opens if it has gone stale, then on an interval for as long as
   the app stays open. Leads and spend each keep their own link, because they
   live on different tabs and are published separately.

   Deliberately client-side. A timer on the server would look more thorough
   but buy nothing on a free host — the instance is destroyed after ~15
   minutes idle, so a background schedule only runs while somebody has the
   app open anyway. This way the behaviour matches what actually happens.
   ========================================================================== */

import { LEAD_FIELDS, autoMap, findHeaderRow, parseDelimited, refineDateColumn, shapeRows } from "./leads.js";
import {
  autoMapSpend,
  currencyFromHeaders,
  findSpendHeaderRow,
  shapeSpendRows,
  spendMappingReady,
} from "./spend.js";
import {
  autoMapConversions,
  conversionMappingReady,
  findConversionHeaderRow,
  shapeConversionRows,
} from "./conversions.js";
import { fetchSheetCsv, loadSpend, metaStatus, pullMetaSpend, saveConversions, saveLeads, saveSpend } from "./store.js";

export const SYNC_MINUTES = 15;

/* HOW OFTEN THE APP LOOKS AT THE CLOCK, which is not how often it pulls.

   The sweep was a setInterval of fifteen minutes and nothing else, which
   trusts the timer to fire. It does not, reliably. A hidden tab has its
   timers throttled to a crawl, a sleeping laptop suspends them outright,
   and neither wakes up owing you the ticks it missed. The screen then sits
   on a forty-minute-old figure with "auto-syncs every 15 min" printed
   underneath it, which is the worst of both: stale data and a promise.

   So the timer no longer decides anything. It asks the question every
   minute — in memory, no network — and the CLOCK answers: if fifteen
   minutes have passed since the last sweep, sweep. A minute of drift stays
   a minute, and an hour asleep is noticed the moment the machine is back.
*/
export const HEARTBEAT_SECONDS = 60;

/* Whether a sweep is owed. Nothing swept yet means yes: minutesSince
   returns Infinity for a missing timestamp. */
export function dueForSweep(lastSweep, minutes = SYNC_MINUTES) {
  return minutesSince(lastSweep) >= minutes;
}

export function minutesSince(iso) {
  if (!iso) return Infinity;
  const ms = Date.now() - new Date(iso).getTime();
  return Number.isFinite(ms) ? ms / 60000 : Infinity;
}

/* Leads or spend. A document is refreshable if it has somewhere to refresh
   FROM — a published link, or Meta holding the ad account. Spend synced from
   Meta has no sheetUrl at all, and the first version of this returned false
   for it and quietly never pulled again. */
export function isStale(doc, minutes = SYNC_MINUTES) {
  if (!doc?.sheetUrl && doc?.source !== "meta") return false;
  return minutesSince(doc.importedAt) >= minutes;
}

/*
  Columns are re-matched by header NAME on every pull rather than reusing the
  stored indices. A column inserted in the sheet would otherwise shift every
  later column by one and quietly file the wrong data — the sort of fault that
  only surfaces weeks later when the numbers look wrong. A mapping the user
  corrected by hand is carried across by remembering which header it pointed
  at, not which position.
*/
export function resolveMapping(headers, previous) {
  const mapping = autoMap(headers, LEAD_FIELDS);
  Object.entries(previous?.mapping || {}).forEach(([key, idx]) => {
    if (mapping[key] != null || idx == null) return;
    const wanted = previous.headers?.[idx];
    const found = wanted ? headers.indexOf(wanted) : -1;
    if (found >= 0) mapping[key] = found;
  });
  return mapping;
}

export async function syncLeadsFromSheet(leads) {
  if (!leads?.sheetUrl) throw new Error("No published sheet link saved.");
  const raw = parseDelimited(await fetchSheetCsv(leads.sheetUrl));
  if (raw.length < 2) throw new Error("The sheet came back with no rows.");
  // The published tab may carry a title line above the header.
  const rows = raw.slice(findHeaderRow(raw, LEAD_FIELDS));

  const mapping = refineDateColumn(rows, resolveMapping(rows[0], leads));
  if (mapping.utmContent == null) {
    throw new Error("No UTM content column in the sheet — check the published tab.");
  }

  const payload = {
    rows: shapeRows(rows, mapping, leads.year || new Date().getFullYear()),
    mapping,
    headers: rows[0],
    importedAt: new Date().toISOString(),
    source: "sheet",
    sheetUrl: leads.sheetUrl,
    year: leads.year,
  };
  await saveLeads(payload);
  return payload;
}

/* -------------------------------------------------------------------------
   Refreshing everything that has a link

   One function, used by both the timer and the Sync now button, because the
   two drifted apart the moment there was more than one thing to pull: the
   button refreshed the leads and quietly left the spend a day behind, while
   the header went on reporting the leads' timestamp as though it spoke for
   both. A failure on one link no longer abandons the other, either — a
   mistyped spend URL should not stop the leads arriving.
   ------------------------------------------------------------------------- */

/* -------------------------------------------------------------------------
   Spend, from Meta

   The server does the reading; this only asks. Which is not a detail — the
   token cannot be in the browser, so the browser cannot be the thing that
   pulls, and no amount of arranging this file differently would change that.
   ------------------------------------------------------------------------- */

/* HOW LONG TO GO ON ASKING AFTER OUR END GAVE UP, and how often. A sleeping
   free instance takes the better part of a minute just to wake before the
   pull begins, so the answer is worth waiting for rather than abandoning. */
const AFTER_TIMEOUT = { tries: 10, gapMs: 4000 };

/* THE REQUEST FAILING IS NOT THE PULL FAILING.

   A phone on a bad line, or a server asleep and slow to wake, loses the
   connection while the server goes on and finishes the sync and writes it.
   The browser called that a failure, fell back to a sheet that has not
   worked in months, and put "Sheet returned HTTP 401" on screen -- over a
   pull that had in fact landed. The rows kept climbing through the night
   while the banner said the night had failed.

   So before believing it: ask the server what it has. A document stamped
   later than the one we started with is the pull, arrived. */
async function spendWrittenSince(stamp, { read = loadSpend, wait = AFTER_TIMEOUT } = {}) {
  for (let i = 0; i < wait.tries; i += 1) {
    await new Promise((r) => setTimeout(r, wait.gapMs));
    const doc = await read();
    const at = doc?.meta?.at || doc?.importedAt || null;
    if (at && (!stamp || at > stamp)) return doc;
  }
  return null;
}

/* pull and read are the two calls this makes, injectable so the case worth
   testing -- our end giving up on a pull that then lands -- can be tested
   without a network. */
export async function syncSpendFromMeta({ full = false, since = null, pull = pullMetaSpend, read = loadSpend, wait = AFTER_TIMEOUT } = {}) {
  let doc;
  try {
    doc = await pull({ full });
  } catch (err) {
    if (!err?.transport) throw err;
    const landed = await spendWrittenSince(since, { read, wait });
    if (!landed) throw err;
    return landed;
  }
  /* Not saved here. The server has already written it — saving again from
     the client would round-trip the whole document back up for nothing, and
     on a slow connection would race the next pull. */
  return doc;
}

const PULLERS = {
  leads: (doc) => syncLeadsFromSheet(doc),
  spend: (doc) => syncSpendFromSheet(doc),
  // The stamp we started from, so a document written after it is recognisable
  // as this pull having landed after all.
  metaSpend: (doc) => syncSpendFromMeta({ since: doc?.meta?.at || doc?.importedAt || null }),
  conversions: (doc) => syncConversionsFromSheet(doc),
};

export async function syncSaved({
  leads,
  spend,
  conversions,
  force = false,
  apply,
  alive = () => true,
  runners = PULLERS,
  metaCheck = metaStatus,
}) {
  /* Meta, if the server holds a token for it; the published sheet otherwise.
     Asked once per sweep rather than cached, so setting the environment
     variable on the host is the whole of switching over — no redeploy of the
     client, no setting to find, no button to press. */
  const meta = await metaCheck();
  const spendDoc = meta.configured ? { ...spend, source: "meta" } : spend;

  /* Meta first, the sheet if Meta will not answer.

     Not silent optimism — the failure is reported either way, and the reason
     it matters is concrete: a token expires, or has its ad account
     unassigned, and without this the spend simply stops refreshing while the
     screen goes on showing a figure from before it broke. A day-old number
     nobody flagged is worse than a slightly coarser one that kept arriving,
     so the sheet takes over and the error still surfaces.

     Only when there IS a sheet. With no link saved there is nothing to fall
     back to, and the error stands alone, which is correct. */
  const spendRun = async (doc) => {
    if (!meta.configured) return runners.spend(doc);
    try {
      return await runners.metaSpend(doc);
    } catch (err) {
      if (!spend?.sheetUrl) throw err;
      /* BOTH FAILING IS A THIRD OUTCOME, AND IT USED TO READ AS THE SECOND.

         The fallback's own error was thrown raw, so Meta's went missing: a
         night where Meta broke AND the sheet link was stale reported only
         "Sheet returned HTTP 401", which is the stand-in complaining, not
         the cause. Worse, it read as though the sheet were the spend source
         — it is not, it is the reserve — so the thing to go and look at was
         never named. Meta first here, because Meta is what actually feeds
         this and its failure is the one that explains the screen. */
      let next;
      try {
        next = await runners.spend(spend);
      } catch (sheetErr) {
        throw new Error(`Meta: ${err.message} — and the sheet could not stand in: ${sheetErr.message}`);
      }
      throw Object.assign(new Error(`Meta: ${err.message} — fell back to the sheet`), { recovered: next });
    }
  };

  const jobs = [
    { label: "leads", doc: leads, run: runners.leads },
    { label: "spend", doc: spendDoc, run: spendRun },
    { label: "conversions", doc: conversions, run: runners.conversions },
  ].filter((job) => (job.doc?.sheetUrl || job.doc?.source === "meta") && (force || isStale(job.doc)));

  const pulled = [];
  const errors = [];
  /* REFUSED IS NOT FAILED, AND THE HEADER MUST NOT SAY IT IS.

     The server turns away an import that would take the last usable row
     away, or less than half of them — see AN IMPORT THAT CARRIES NOTHING
     in server/index.js. Nothing is broken when that happens: the sheet is
     broken and the app has just refused to copy it. Reported as an error
     the header would say the sync failed, which is the opposite of the
     news — it worked, and it kept your data. */
  const kept = [];

  for (const job of jobs) {
    try {
      const next = await job.run(job.doc);
      if (!alive()) return { pulled, errors, cancelled: true };
      apply(job.label, next);
      pulled.push({ label: job.label, rows: next.rows.length, at: next.importedAt });
    } catch (err) {
      /* A fall-back carries the document it managed to fetch. Applying it is
         the point — the error is the news, the rows are still the data. */
      if (err.recovered) {
        apply(job.label, err.recovered);
        pulled.push({ label: job.label, rows: err.recovered.rows.length, at: err.recovered.importedAt });
      }
      if (err.kept) kept.push({ label: job.label, why: String(err.message || err) });
      else errors.push(`${job.label}: ${String(err.message || err)}`);
    }
  }

  return { pulled, errors, kept, at: pulled.at(-1)?.at || null, cancelled: false };
}

/* -------------------------------------------------------------------------
   Spend

   Same idea, second tab. Spend is kept in the sheet by hand rather than
   exported from Ads Manager each time, so it goes stale exactly as fast as
   the leads do and there is no reason to make it the one thing still
   imported by file.

   Status is deliberately NOT touched here. A file import shows the proposed
   changes and waits to be told; a background pull that silently flipped ads
   between Active and Inactive would be the app editing the register behind the
   user's back.
   ------------------------------------------------------------------------- */

export function resolveSpendMapping(headers, previous) {
  const mapping = autoMapSpend(headers);
  Object.entries(previous?.mapping || {}).forEach(([key, idx]) => {
    if (mapping[key] != null || idx == null) return;
    const wanted = previous.headers?.[idx];
    const found = wanted ? headers.indexOf(wanted) : -1;
    if (found >= 0) mapping[key] = found;
  });
  return mapping;
}

export async function syncSpendFromSheet(spend) {
  if (!spend?.sheetUrl) throw new Error("No published spend link saved.");
  const raw = parseDelimited(await fetchSheetCsv(spend.sheetUrl));
  if (raw.length < 2) throw new Error("The spend sheet came back with no rows.");
  const rows = raw.slice(findSpendHeaderRow(raw));

  const mapping = resolveSpendMapping(rows[0], spend);
  if (!spendMappingReady(mapping)) {
    throw new Error("No ad or ad set name column in the spend tab — check the published link.");
  }

  const payload = {
    rows: shapeSpendRows(rows, mapping),
    mapping,
    headers: rows[0],
    importedAt: new Date().toISOString(),
    source: "sheet",
    sheetUrl: spend.sheetUrl,
    currency: currencyFromHeaders(rows[0]) || spend.currency || "INR",
  };
  await saveSpend(payload);
  return payload;
}

/* -------------------------------------------------------------------------
   Conversions

   Third tab, same shape. Kept separate from the leads pull even though both
   read the same workbook, because they answer to different things: leads are
   the ads' story, conversions are the money's, and most of the money does not
   appear in the leads at all. Merging the pulls would mean one broken link
   taking the other's data down with it.
   ------------------------------------------------------------------------- */

export function resolveConversionMapping(headers, previous) {
  const mapping = autoMapConversions(headers);
  Object.entries(previous?.mapping || {}).forEach(([key, idx]) => {
    if (mapping[key] != null || idx == null) return;
    const wanted = previous.headers?.[idx];
    const found = wanted ? headers.indexOf(wanted) : -1;
    if (found >= 0) mapping[key] = found;
  });
  return mapping;
}

export async function syncConversionsFromSheet(conversions) {
  if (!conversions?.sheetUrl) throw new Error("No published conversions link saved.");
  const raw = parseDelimited(await fetchSheetCsv(conversions.sheetUrl));
  if (raw.length < 2) throw new Error("The conversions tab came back with no rows.");
  const rows = raw.slice(findConversionHeaderRow(raw));

  const mapping = resolveConversionMapping(rows[0], conversions);
  if (!conversionMappingReady(mapping)) {
    throw new Error("No phone or person key column in the conversions tab — check the published link.");
  }

  const payload = {
    rows: shapeConversionRows(rows, mapping, conversions.year || new Date().getFullYear()),
    mapping,
    headers: rows[0],
    importedAt: new Date().toISOString(),
    source: "sheet",
    sheetUrl: conversions.sheetUrl,
    year: conversions.year,
  };
  await saveConversions(payload);
  return payload;
}
