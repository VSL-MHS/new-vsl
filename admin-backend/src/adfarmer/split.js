/* ==========================================================================
   THE REDIRECT — the one door in this app that a stranger knocks on.

   Every other route here is the user's own data behind a password. This one
   is the destination of a live Meta ad: it is opened by somebody who has just
   clicked, who is paying nothing and waiting, and who will never see an error
   message because an error message is a click that was paid for and thrown
   away. So the rules here are different from the rest of the server.

     It answers fast. No register is read on the way through — the register is
     a large document and this is on the critical path of a paid click. What
     the redirect needs is a small map of code -> pages, written whenever the
     register is saved and cached in memory here.

     It never fails to a dead end. A code nobody recognises, a paused test, a
     test with its weights taken to zero: each of those still has somewhere
     sensible to go, and only a code that has no URL at all anywhere gets an
     error. See the fallbacks below.

     It is never cached. A 302 that a browser or a CDN remembers would send
     every later click to the same page and silently end the split. The
     no-store header is not a nicety; without it this does not work.

   WHAT IT COUNTS, AND WHY THE COUNT IS NOT A WRITE

   A click is a database write at the worst possible moment, so the tally is
   held in memory and flushed a few seconds later. A hard kill loses a handful
   of clicks, which is the right trade: the alternative is making every
   person who clicks an ad wait for Postgres.

   The counts are loaded back on the first click after a restart, so the
   proportion is kept over the life of the test rather than only since the
   last deploy.

   FACEBOOK'S OWN ROBOT CLICKS THIS LINK

   Meta fetches a destination URL when the ad is created, and again from time
   to time afterwards. That is not a person and must not take a turn in the
   rotation or appear in the clicks — an ad set up on a Tuesday would
   otherwise start its test one click behind on page A. Robots are sent to
   page A and counted nowhere.
   ========================================================================== */

import {
  addClick,
  emptyTally,
  fallbackPage,
  livePages,
  nextPage,
  normalizeSplits,
  normalizeTally,
  rebase,
  redirectUrl,
  servedFor,
} from "./lib/splits.js";
import { MAIN, docKey } from "./lib/funnels.js";
import { randomBytes } from "node:crypto";

/* The map every redirect reads: which funnel a code belongs to and what is
   behind it. One document for the whole install, because a click arrives with
   no funnel on it — the code is the whole address. */
export const LIVE_KEY = "splits_live";
const tallyKey = (funnel) => docKey("splitclicks", funnel);

/* How long the in-memory copy of that map is trusted. A change to a split is
   a change to where live ads send people, so this is seconds and not minutes
   — but it is not zero, because the alternative is a document read per click
   and the only thing that saves is half a minute of patience. */
const LIVE_TTL_MS = 20_000;
/* How long a click waits before its count reaches storage. */
const FLUSH_MS = 5_000;
/* How long a person is sent back to the page they already saw: 90 seconds
   (user's call, 2026-11-12; it was 30 days). Long enough that a refresh, a
   back button or a double tap on the ad lands on the same page; short enough
   that the next ad they click deals them again by the shares as they are now —
   so a share change reaches returning people too, and one person can be shown
   several pages over time. The journey (sp_vid, guide_clicks) records every
   page they were shown, which is what keeps that readable. After 90 seconds
   the page is chosen by the shares, so it may be the same page again. */
const STICKY_SECONDS = 90;

/* THE PERSON BEHIND THE CLICKS.

   The sticky cookie answers "which page did this browser get"; it is short on
   purpose and says nothing about who. This one is the who: a random id, made
   on the first click and kept for a year, that the redirect hands to the
   landing page as ?sp_vid=. Every click is logged against it (guide_clicks),
   and the page sends it back with the registration (lead_arrivals.visitor_id),
   so a lead's journey can show the pages they were shown BEFORE they ever
   filled a form — page A on Monday with no form, page B on Wednesday, paid.

   Random, not derived from anything: it carries no phone, no IP, nothing a
   reader of the URL could use. Only the guide domain sets it, because that is
   the one address all three landing pages share. */
export const VISITOR_COOKIE = "sp_vid";
export const VISITOR_PARAM = "sp_vid";
const VISITOR_DAYS = 365;
const VISITOR_RE = /^[A-Za-z0-9_-]{8,40}$/;
/* A database that is down must not grow this without end: past this many the
   oldest unsaved clicks are dropped (the counts in the tally still have them). */
const MAX_PENDING_CLICKS = 5_000;

export const isVisitorId = (v) => VISITOR_RE.test(String(v || ""));
export const newVisitorId = () => randomBytes(12).toString("base64url");

export function visitorIdFrom(cookieHeader) {
  for (const part of String(cookieHeader || "").split(";")) {
    const [k, v] = part.split("=");
    if (String(k || "").trim() === VISITOR_COOKIE) {
      const id = String(v || "").trim();
      if (isVisitorId(id)) return id;
    }
  }
  return null;
}

const BOTS = /facebookexternalhit|facebookcatalog|meta-externalagent|bot\b|crawler|spider|preview|slurp|curl|wget|headless|lighthouse|monitor/i;

export const isRobot = (userAgent) => BOTS.test(String(userAgent || ""));

/* The sticky cookie, read without a parser: one name, one letter. */
export function stickyPage(cookieHeader, code) {
  const name = `sp_${String(code || "").toUpperCase()}`;
  for (const part of String(cookieHeader || "").split(";")) {
    const [k, v] = part.split("=");
    if (String(k || "").trim() === name) {
      const key = String(v || "").trim().toUpperCase();
      if (/^[A-Z]$/.test(key)) return key;
    }
  }
  return null;
}

/* Code -> { funnel, split }, built from every funnel's register. Only the
   fields the redirect needs, so this document stays small enough to read on
   a cold start without thinking about it. */
export function liveFrom(entries) {
  const codes = {};
  for (const { funnel, splits } of entries) {
    for (const split of normalizeSplits(splits)) {
      /* First funnel to claim a code keeps it. Two funnels are two accounts
         and cannot see each other's codes, so this can only happen by
         coincidence — and a coincidence must not move a live ad's clicks from
         one account to the other. */
      if (!codes[split.code]) codes[split.code] = { funnel, split };
    }
  }
  return { codes, updated: new Date().toISOString() };
}

export function createSplits({ store, enqueueWrite, readData, readFunnels, sql = null, log = console }) {
  let live = null;
  let liveAt = 0;
  let building = null;
  const tallies = new Map();
  const dirty = new Set();
  let timer = null;
  /* One row per click, for the journey (see VISITOR_COOKIE). Held and written
     in one statement with the tally, for the same reason the tally is: the
     person who clicked must never wait for Postgres. `sql` is the VSL
     database; without it (tests, a file store) nothing is logged. */
  let clickLog = [];
  let clicksTableReady = null;

  /* Built from every funnel's register, once, when the small document is
     missing — which is only true on the first click after this shipped. From
     then on it is rewritten by publish() on every save. */
  async function build() {
    const funnels = [{ id: MAIN }, ...((await readFunnels()).funnels || [])];
    const seen = new Set();
    const entries = [];
    for (const f of funnels) {
      if (seen.has(f.id)) continue;
      seen.add(f.id);
      const data = await readData(f.id);
      if ((data?.splits || []).length) entries.push({ funnel: f.id, splits: data.splits });
    }
    const next = liveFrom(entries);
    await enqueueWrite(LIVE_KEY, next);
    return next;
  }

  async function readLive() {
    if (live && Date.now() - liveAt < LIVE_TTL_MS) return live;
    const raw = await store.read(LIVE_KEY);
    if (raw && raw.codes) {
      live = raw;
      liveAt = Date.now();
      return live;
    }
    /* One build at a time. Two clicks landing together on a cold start would
       otherwise read every register twice. */
    building = building || build().finally(() => {
      building = null;
    });
    live = await building;
    liveAt = Date.now();
    return live;
  }

  /* Called after a register is saved. The map is rewritten rather than
     patched: this funnel's codes are whatever its register now says, and a
     split deleted there has to disappear from here too. */
  async function publish(funnelId, data) {
    const current = (await store.read(LIVE_KEY)) || { codes: {} };
    const codes = {};
    for (const [code, row] of Object.entries(current.codes || {})) {
      if (row?.funnel !== funnelId) codes[code] = row;
    }
    for (const split of normalizeSplits(data?.splits)) {
      if (!codes[split.code]) codes[split.code] = { funnel: funnelId, split };
    }
    const next = { codes, updated: new Date().toISOString() };
    await enqueueWrite(LIVE_KEY, next);
    live = next;
    liveAt = Date.now();
    return next;
  }

  async function tallyFor(funnelId) {
    if (tallies.has(funnelId)) return tallies.get(funnelId);
    const raw = await store.read(tallyKey(funnelId));
    const t = raw ? normalizeTally(raw) : emptyTally();
    tallies.set(funnelId, t);
    return t;
  }

  async function flush() {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    const pending = [...dirty];
    dirty.clear();
    for (const funnelId of pending) {
      try {
        await enqueueWrite(tallyKey(funnelId), tallies.get(funnelId));
      } catch (err) {
        /* Put it back: a tally that failed to write is still the only copy of
           those clicks, and the next flush is five seconds away. */
        dirty.add(funnelId);
        log.error(`[adfarmer] split clicks not saved (${err.message})`);
      }
    }
    await flushClicks();
  }

  /* Created on first use, like lead_arrivals: there is no migration step in
     this app, and the table only matters once a guide link has been clicked. */
  function ensureClicksTable() {
    if (!clicksTableReady) {
      clicksTableReady = (async () => {
        await sql(`CREATE TABLE IF NOT EXISTS guide_clicks (
          id BIGSERIAL PRIMARY KEY,
          visitor_id TEXT NOT NULL,
          clicked_at TIMESTAMPTZ NOT NULL DEFAULT now(),
          code TEXT NOT NULL,
          page TEXT NOT NULL,
          ad_number TEXT,
          utm_content TEXT,
          fresh BOOLEAN NOT NULL DEFAULT true )`);
        await sql(`CREATE INDEX IF NOT EXISTS guide_clicks_visitor_at ON guide_clicks (visitor_id, clicked_at)`);
      })().catch((err) => {
        clicksTableReady = null;
        throw err;
      });
    }
    return clicksTableReady;
  }

  async function flushClicks() {
    if (!sql || !clickLog.length) return;
    const batch = clickLog;
    clickLog = [];
    const col = (k) => batch.map((c) => c[k]);
    try {
      await ensureClicksTable();
      await sql(
        `INSERT INTO guide_clicks (visitor_id, clicked_at, code, page, ad_number, utm_content, fresh)
         SELECT * FROM unnest($1::text[], $2::timestamptz[], $3::text[], $4::text[], $5::text[], $6::text[], $7::boolean[])`,
        [col("visitorId"), col("iso"), col("code"), col("page"), col("adNumber"), col("utmContent"), col("fresh")]
      );
    } catch (err) {
      // Put them back for the next flush, oldest dropped first past the cap.
      clickLog = batch.concat(clickLog).slice(-MAX_PENDING_CLICKS);
      log.error(`[adfarmer] guide clicks not saved (${err.message})`);
    }
  }

  function later(funnelId) {
    dirty.add(funnelId);
    if (timer) return;
    timer = setTimeout(() => {
      timer = null;
      flush().catch(() => {});
    }, FLUSH_MS);
    timer.unref?.();
  }

  /* -----------------------------------------------------------------------
     GET /go/:code
     ----------------------------------------------------------------------- */
  async function handle(req, res) {
    const code = String(req.params.code || "").toUpperCase();
    const map = await readLive();
    const found = map?.codes?.[code] || null;

    if (!found?.split) {
      /* An unknown code is a typo in an ad that is already running, and
         there is nothing here that can rescue the click. Said plainly and
         not cached, so fixing the register fixes the link. */
      res.setHeader("Cache-Control", "no-store");
      return res.status(404).type("text/plain").send("No such link.");
    }

    const { funnel, split } = found;
    const query = new URLSearchParams(req.query || {});
    const robot = isRobot(req.headers["user-agent"]);
    const stuck = stickyPage(req.headers.cookie, code);
    const pages = livePages(split);
    // Who this is, across visits (see VISITOR_COOKIE). Robots are nobody.
    const visitor = robot ? null : visitorIdFrom(req.headers.cookie) || newVisitorId();

    /* TRYING THE LINK (?sp_try=1, the "Try it" button on the Page Tests card).

       Somebody setting up a test opens the link to see where it goes, and
       twice it went wrong: the sticky cookie sent them back to the page they
       saw first however the shares were set, and every one of their clicks
       landed in the test's numbers. A try picks a page at random in
       proportion to the shares as saved now, takes no turn in the rotation,
       is counted nowhere and sets no cookie. The flag is taken off before the
       landing page sees the query. */
    if (query.get("sp_try") === "1") {
      query.delete("sp_try");
      const page = pickByShare(pages) || fallbackPage(split);
      const to = page?.url ? redirectUrl(page.url, query, page.key) : "";
      res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0");
      res.setHeader("Pragma", "no-cache");
      if (!to) return res.status(404).type("text/plain").send("This link has no page behind it yet.");
      return res.redirect(302, to);
    }

    /* If the share has been moved since the last click, the chooser's running
       total starts again — so 70/30 means seven in ten from here, not four
       hundred clicks of catching the past up. The clicks themselves are kept.
       Robots never reach this: they take no turn, so they must not reset one
       either. See rebase in lib/splits.js. */
    if (!robot) tallies.set(funnel, rebase(await tallyFor(funnel), split));

    /* Four ways to choose, in order of how much they are allowed to say:
       a robot never enters the test, somebody who has already been here goes
       back to the same page, a live test takes its turn, and a paused one
       sends everybody to the first page it has rather than nowhere. */
    const page =
      (robot ? fallbackPage(split) : null) ||
      (stuck ? pages.find((p) => p.key === stuck) || split.pages.find((p) => p.key === stuck && p.url) : null) ||
      nextPage(split, servedFor(await tallyFor(funnel), code)) ||
      fallbackPage(split);

    if (!page?.url) {
      res.setHeader("Cache-Control", "no-store");
      return res.status(404).type("text/plain").send("This link has no page behind it yet.");
    }

    // The page sends this back with the form, which is what ties the clicks to the lead.
    if (visitor) query.set(VISITOR_PARAM, visitor);
    const to = redirectUrl(page.url, query, page.key);
    if (!to) {
      res.setHeader("Cache-Control", "no-store");
      return res.status(404).type("text/plain").send("This link has no page behind it yet.");
    }

    if (!robot) {
      const tally = await tallyFor(funnel);
      /* The ad number as the click itself reports it, off the front of
         utm_content — the same join every other number in this app
         makes. A click with no ad number still counts, under "-": it was
         still a click, and a rotator link pasted somewhere by hand is a
         thing that will happen. */
      const adNumber = adNumberFrom(query.get("utm_content"));
      const iso = new Date().toISOString();
      tallies.set(
        funnel,
        addClick(tally, {
          code,
          page: page.key,
          adNumber,
          iso,
          // A returning visitor does not take the other page's turn.
          fresh: !stuck,
        })
      );
      if (sql) {
        clickLog.push({
          visitorId: visitor,
          iso,
          code,
          page: page.key,
          adNumber: adNumber || null,
          utmContent: (query.get("utm_content") || "").slice(0, 200) || null,
          fresh: !stuck,
        });
      }
      // Renewed on every click, so a year means a year since they were last here.
      res.cookie?.(VISITOR_COOKIE, visitor, {
        httpOnly: true,
        sameSite: "lax",
        secure: req.secure,
        maxAge: VISITOR_DAYS * 24 * 60 * 60 * 1000,
        path: "/",
      });
      later(funnel);
      if (!stuck) {
        res.cookie?.(`sp_${code}`, page.key, {
          httpOnly: true,
          sameSite: "lax",
          secure: req.secure,
          maxAge: STICKY_SECONDS * 1000,
          path: "/",
        });
      }
    }

    /* no-store, and said twice for the proxies that only read one of them.
       A remembered 302 is the whole feature silently switched off. */
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0");
    res.setHeader("Pragma", "no-cache");
    /* 302 and not 301: a 301 is permanent and browsers keep it for good,
       which would take the person out of the rotation for ever. */
    return res.redirect(302, to);
  }

  return { handle, publish, flush, tallyFor, readLive };
}

/* One page at random, each as likely as its share. Only for a try: the real
   rotation is nextPage, which is exact rather than random. */
export function pickByShare(pages, rand = Math.random) {
  const live = (pages || []).filter((p) => p.url && Number(p.weight) > 0);
  const total = live.reduce((sum, p) => sum + Number(p.weight), 0);
  if (!total) return null;
  let r = rand() * total;
  for (const p of live) {
    r -= Number(p.weight);
    if (r < 0) return p;
  }
  return live[live.length - 1];
}

/* Local rather than imported from model.js, which is the browser's half of
   the app and pulls in half of it. The same read: the number off the front. */
function adNumberFrom(utmContent) {
  const m = String(utmContent || "").match(/^(AD\d+)/i);
  return m ? m[1].toUpperCase() : "";
}
