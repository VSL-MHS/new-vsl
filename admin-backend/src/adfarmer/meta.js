/* ==========================================================================
   META — spend, pulled instead of typed.

   The dry run answered the only question worth asking first: 98.3% of a
   week's spend lands on a registered ad. This is the same read, on a
   schedule, writing what it finds into the spend document the app already
   uses. Nothing else about the app changes — aggregateSpend, the Results
   table and the board's cost figures all read the same rows they always did.

   IT ONLY EVER READS

   /insights, and nothing else. The token is asked for ads_read alone, so
   creating or changing a campaign is not merely un-implemented here, it is
   refused by Meta. That is deliberate: the register is built by hand and
   stays that way.

   AD LEVEL, NOT AD SET

   The sheet recorded spend per ad set per day, because that is what a person
   can reasonably keep by hand. Meta will give it per AD per day, which is
   the thing typing it could never buy — every ad on the board gets its own
   cost per lead instead of a share of its set's.

   THE DOCUMENT IS META-ONLY

   A sync does not merge its rows into whatever the sheet left behind. Mixed
   levels in one array would double-count: aggregateSpend buckets a row by
   its ad when it has one and by its ad set otherwise, so an ad-set row for
   Tuesday sitting beside that Tuesday's ad rows counts Tuesday twice. The
   backfill window is wider than the sheet's history, so nothing is lost by
   replacing it outright.

   THE TOKEN NEVER REACHES THE BROWSER

   Which is the whole reason this lives on the server. The client asks for a
   sync; the server holds the credential and does the reading.
   ========================================================================== */

import { adNumberOf, adsetNumberOf } from "./lib/model.js";
import { MAIN, envSuffix } from "./lib/funnels.js";

const API = process.env.META_API_VERSION || "v21.0";

/* How far back a sync refreshes.

   Meta restates recent days — attribution windows close late, and a
   conversion reported on Friday can still move Wednesday's numbers. Older
   days are settled, so re-reading them every quarter of an hour would be
   work for an answer that cannot have changed.

   SEVEN, NOT FOURTEEN. Timed against a real account, fourteen days of daily
   insights for ~175 ads was nine tenths of a sync's total time; everything
   this app does with the answer is a rounding error next to the wait on
   Meta. A restatement landing on day eight to fourteen is picked up by the
   next full pull (BACKFILL_DAYS) instead of within the quarter-hour — a
   delay, not a loss. Raise it back with META_REFRESH_DAYS, no deploy needed. */
export const REFRESH_DAYS = Number(process.env.META_REFRESH_DAYS || 7);

/* How often the account timezone is asked for. It changes when somebody
   moves an ad account between countries, so a day is generous. */
export const TZ_ASK_EVERY = Number(process.env.META_TZ_ASK_HOURS || 24) * 3600 * 1000;

/* And how far back the FIRST sync goes, when there is nothing to refresh.
   Ninety days covers more than the sheet ever held, so switching over loses
   no history. */
export const BACKFILL_DAYS = Number(process.env.META_BACKFILL_DAYS || 90);

/* Older than this and a row is dropped. The board never looks past a 30-day
   window plus the 30 before it for change, and Results works on ranges you
   pick — but the document is fetched whole on every page load, so it cannot
   be allowed to grow without limit. */
export const KEEP_DAYS = Number(process.env.META_KEEP_DAYS || 400);

/* WHICH AD ACCOUNT, WITH WHICH TOKEN.

   The main funnel reads the ad account and token set on the host, as it
   always has. Any other funnel is its own account: its ad account id is kept
   with the funnel — an id is not a secret — and its token is
   META_ACCESS_TOKEN_<FUNNEL> on the host when one is set there, for an ad
   account the main token cannot reach such as a vendor's, or the main token
   when it can. Nothing here ever returns a token, only the name of the
   variable it would come from. */
export function metaSettings(funnel = null, env = process.env) {
  const own = Boolean(funnel?.id && funnel.id !== MAIN);
  const ownTokenVar = own ? `META_ACCESS_TOKEN_${envSuffix(funnel.id)}` : null;
  const tokenVar = ownTokenVar && env[ownTokenVar] ? ownTokenVar : "META_ACCESS_TOKEN";
  const token = env[tokenVar] || "";
  const account = String((own ? funnel.adAccountId : env.META_AD_ACCOUNT_ID) || "").replace(/^act_/, "");
  return {
    configured: Boolean(token && account),
    account,
    tokenVar,
    ownTokenVar,
    api: API,
    refreshDays: REFRESH_DAYS,
    backfillDays: BACKFILL_DAYS,
  };
}

// The token itself, for the server's own calls to Graph — never for a response.
export const metaToken = (funnel = null, env = process.env) => env[metaSettings(funnel, env).tokenVar] || "";

/* -------------------------------------------------------------------------
   Dates, as the ad account counts them

   The account's own timezone decides where a day starts, and Meta returns
   date_start already in it. So the boundaries are computed the same way the
   rest of this app computes them — from the local calendar, never through
   toISOString, which would silently shift a day for anyone east of London.
   ------------------------------------------------------------------------- */

/* WHOSE DAY IS IT?

   Meta reports spend by DAY, and the day it means is the ad account's, in
   the account's own timezone. This read the server's calendar instead, which
   is the same thing only when the server keeps the same calendar as the
   account. It does locally. It does not on Render, which runs in UTC.

   At 01:25 in Chennai it is still 19:55 the previous day in Greenwich, so
   the window ended YESTERDAY and today was never asked for: every night
   between midnight and half past five, today's spend could not appear
   because nothing had requested it. Leads arrived over their own sheet in
   the meantime, so the screen showed opt-ins against no cost at all.

   ACCOUNT_TZ is the account's timezone — read from Meta where it will say,
   pinned by ADFARMER_TZ where it is set, and the server's own calendar only
   when neither can answer. */
export const TZ_ENV = (process.env.ADFARMER_TZ || process.env.META_TZ || "").trim();

/* One formatter per zone: Intl formatters are not cheap to build and this
   runs on every row of every pull. en-CA gives YYYY-MM-DD directly. */
const FORMATTERS = new Map();
function partsIn(tz, date) {
  if (!FORMATTERS.has(tz)) {
    FORMATTERS.set(
      tz,
      new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" })
    );
  }
  return FORMATTERS.get(tz).format(date);
}

/* The calendar day a given instant falls on, in a given zone. An unknown or
   malformed zone falls back to the server's own calendar rather than
   throwing: a wrong day is bad, no sync at all is worse. */
export function isoOf(date, tz = TZ_ENV) {
  if (tz) {
    try {
      return partsIn(tz, date);
    } catch {
      // Not a zone this runtime knows; fall through to the local calendar.
    }
  }
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/* Counted on the calendar rather than by subtracting milliseconds, so a
   daylight-saving change cannot move the answer by a day. */
export function daysAgo(n, from = new Date(), tz = TZ_ENV) {
  const [y, m, d] = isoOf(from, tz).split("-").map(Number);
  // UTC arithmetic on a date that is already the right calendar day: the
  // clock is gone by this point, so there is no zone left to get wrong.
  const at = new Date(Date.UTC(y, m - 1, d));
  at.setUTCDate(at.getUTCDate() - n);
  return at.toISOString().slice(0, 10);
}

/* -------------------------------------------------------------------------
   The read
   ------------------------------------------------------------------------- */

async function graph(pathAndQuery, token) {
  const url = `https://graph.facebook.com/${API}/${pathAndQuery}&access_token=${encodeURIComponent(token)}`;
  const res = await fetch(url);
  const body = await res.json().catch(() => null);
  if (!res.ok || body?.error) {
    const e = body?.error || {};
    /* Meta's own wording, verbatim. It is the fastest way to tell an expired
       token from an unassigned ad account, and every paraphrase of it has
       cost somebody an afternoon. */
    throw new Error([e.message, e.code && `code ${e.code}`].filter(Boolean).join(" · ") || `HTTP ${res.status}`);
  }
  return body;
}

/* Meta pages at 25 by default and will not return everything however large a
   limit is asked for, so the cursor is followed rather than trusted. The cap
   is a runaway guard: 90 days of a few hundred ads is well inside it. */
/* WHAT IS ASKED FOR, IN TWO SIZES.

   BASE is spend and the three counts the app has always had. RICH adds the
   rest of the funnel: link clicks as Meta counts them for CTR (link),
   landing page views, the purchase actions, and the video watch counts that
   hook and hold rate are worked out from.

   The fallback is the whole point of splitting them. One unrecognised field
   name makes Graph reject the entire call, and this call is the account's
   spend pipeline — a page of extra metrics is not worth any chance of
   taking that down. If RICH is refused the sync repeats the request with
   BASE and carries on with exactly what it had before, and the app is told
   the detail is missing rather than left to infer it from noughts. */
const BASE_FIELDS = "ad_id,ad_name,adset_id,adset_name,spend,impressions,clicks,reach";

const RICH_FIELDS = [
  BASE_FIELDS,
  // CTR (link) and CPC (link) are measured on THIS, not on `clicks`, which
  // also counts likes, comments and profile taps. The two differ by enough
  // to move a click rate across a threshold.
  "inline_link_clicks",
  // Landing page views and purchases both arrive inside `actions`.
  "actions",
  "action_values",
  /* NOT ASKED FOR ANY MORE.

     video_continuous_2_sec_watched_actions is accepted by the API and
     returned empty on every row of this account — 0 of 200 checked against
     a live token. The three-second view arrives inside  as the
     video_view type instead, which is where hook and hold read it from.
     Left out rather than requested and ignored, so the field report on
     Results stays about fields that matter. */
  "video_play_actions",
  "video_thruplay_watched_actions",
  "video_p25_watched_actions",
  "video_p50_watched_actions",
  "video_p75_watched_actions",
  "video_p100_watched_actions",
].join(",");

export async function fetchInsights({ token, account, since, until, cap = 60 }) {
  const build = (fields) =>
    `act_${account}/insights?level=ad&time_increment=1` +
    `&fields=${fields}` +
    `&time_range=${encodeURIComponent(JSON.stringify({ since, until }))}&limit=500`;

  const run = async (fields) => {
    const out = [];
    let next = null;
    for (let page = 0; page < cap; page += 1) {
      const body = next ? await (await fetch(next)).json() : await graph(build(fields), token);
      if (body?.error) throw new Error(body.error.message);
      out.push(...(body.data || []));
      next = body.paging?.next || null;
      if (!next) break;
    }
    return out;
  };

  try {
    return await run(RICH_FIELDS);
  } catch (err) {
    /* Retried rather than swallowed. If BASE fails too the error is real —
       an expired token, an unassigned account — and it is thrown as before,
       carrying Meta's own wording. */
    console.warn(`[adfarmer] the detailed metrics were refused (${err.message}); falling back to spend only`);
    return run(BASE_FIELDS);
  }
}

/* -------------------------------------------------------------------------
   The shape

   Exactly what shapeSpendRows produces from a CSV, so nothing downstream can
   tell where a row came from. `src` is the one addition, and it is what lets
   a sync know which rows are its own to replace.
   ------------------------------------------------------------------------- */

const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

/* Meta returns the interesting counts as lists of {action_type, value}
   rather than as columns, and the type names differ between a pixel event,
   its omni_ aggregate and a custom conversion. Summed across every type
   that matches, so an account firing both a pixel purchase and an omni
   purchase is not counted twice — the caller asks for one name at a time. */
const actionOf = (list, type) => {
  const hit = (list || []).find((a) => a.action_type === type);
  return hit ? num(hit.value) : 0;
};

// The video counts come back the same way, always as a single-entry list.
const firstOf = (list) => (Array.isArray(list) && list.length ? num(list[0].value) : 0);

/* What each ad IS, as opposed to what it did.

   /insights answers the second question and cannot answer the first — spend
   and state come from different edges — so this is a second read, keyed by ad
   id. It is what lets turning an ad off in Ads Manager turn it off here,
   instead of the register slowly drifting out of step with the account it
   describes.

   created_time rides along on the same request because it is free: the edge
   is already being walked and the field costs nothing to ask for. It is the
   only place the real birthday of an ad exists. The register's own createdAt
   is the day the NUMBER was issued here, which for everything built before
   this app existed is null, and for everything else is the day someone sat
   down to plan the ad rather than the day Meta started running it. */
// The day out of a Meta timestamp, without letting a Date near it.
const dayOf = (stamp) => (/^\d{4}-\d{2}-\d{2}/.test(String(stamp || "")) ? String(stamp).slice(0, 10) : "");

/* THE CREATIVE ITSELF, NOT JUST ITS NAME.

   The register holds a headline and a primary text for every ad built HERE,
   and nothing at all for one built in Ads Manager — which is most of them.
   So the copy is read back off the account, and the same copy running under
   four ad numbers becomes one thing that can be measured.

   Two shapes, because Meta has two. A creative made from an existing page
   post carries its words in object_story_spec; one made in the API carries
   them at the top level. Both are read, top level first.

   As with the insights call, the rich field list falls back to the plain
   one. This read is what keeps every ad's STATUS up to date, and a status
   column that empties itself because a creative field was renamed is a
   worse outcome than no ad copy. */
const FACT_FIELDS = "id,name,effective_status,created_time";
const CREATIVE_FIELDS = `${FACT_FIELDS},creative{id,body,title,video_id,thumbnail_url,image_url,object_story_spec}`;

function copyOf(creative) {
  const c = creative || {};
  const story = c.object_story_spec || {};
  const video = story.video_data || {};
  const link = story.link_data || {};
  return {
    creativeId: c.id || null,
    body: c.body || video.message || link.message || "",
    title: c.title || video.title || link.name || "",
    videoId: c.video_id || video.video_id || null,
    /* THE BIGGEST PICTURE ON OFFER, NOT THE FIRST ONE.

       thumbnail_url comes back 64 pixels square — Meta's own list icon, and
       its URL says so: p64x64. The Ads library draws it three hundred wide,
       which is why every card looked photographed through a window. The
       story's own image is the full-size still and the creative's image_url
       is the full-size picture; the 64-pixel one is what is left when
       neither exists. */
    thumb: video.image_url || c.image_url || c.thumbnail_url || link.picture || null,
  };
}

/* A PAGE IS SIZED BY WHAT IS ON IT, NOT BY HOW MANY ROWS IT HAS.

   500 ads is nothing when each is four scalar fields, and far too much once
   every row drags a creative behind it — body, title, thumbnail and the whole
   object_story_spec. Meta refused it with code 1, "please reduce the amount
   of data you're asking for", on every single sync, and the retry below
   quietly dropped to names and statuses: the spend and the statuses were
   fine, so nothing looked broken, and the ad copy simply never arrived.

   Asking for more per row means asking for fewer rows. The page cap below is
   pages, not ads, so the small page still reaches 2,000 ads. */
export const PAGE = { plain: 500, creative: 50 };

// Exported to be tested: the page size is the whole of this fix.
export function adsQuery(account, fields = CREATIVE_FIELDS, limit = fields === FACT_FIELDS ? PAGE.plain : PAGE.creative) {
  return `act_${account}/ads?fields=${fields}&limit=${limit}`;
}

/* One ad, as the rest of the app reads it. Exported so the VSL admin's shared
   Meta sync (raw ad objects stored in meta_ads) becomes exactly the same facts
   as this file's own pull. The created day is taken as WRITTEN, in the
   account's timezone (see dayOf) — never re-read through a Date. */
export function factOf(a) {
  return {
    status: a.effective_status || "",
    name: a.name || "",
    ...copyOf(a.creative),
    created: dayOf(a.created_time),
  };
}

export async function fetchAdFacts({ token, account, cap = 40, fields = CREATIVE_FIELDS, limit }) {
  const query = adsQuery(account, fields, limit);
  const out = new Map();
  let next = null;
  for (let page = 0; page < cap; page += 1) {
    const body = next
      ? await (await fetch(next)).json()
      : await graph(query, token).catch((err) => {
          if (fields === FACT_FIELDS) throw err;
          throw Object.assign(new Error(err.message), { retryPlain: true });
        });
    if (body?.error) throw new Error(body.error.message);
    (body.data || []).forEach((a) => out.set(a.id, factOf(a)));
    next = body.paging?.next || null;
    if (!next) break;
  }
  return out;
}

// The rich read, then the plain one. Never no read at all while the token
// is good, because the statuses ride along with it.
export async function fetchAdFactsSafely(opts) {
  try {
    return await fetchAdFacts(opts);
  } catch (err) {
    if (!err.retryPlain) throw err;
    console.warn(`[adfarmer] the ad creative was refused (${err.message}); reading names and statuses only`);
    return fetchAdFacts({ ...opts, fields: FACT_FIELDS });
  }
}

/* When each AD NUMBER was created, for the register to join on.

   Keyed by number rather than by Meta's id because that is the only key the
   rest of the app has: the register never stores an ad id, and an ad whose
   name carries no AD number cannot be joined to anything here anyway.

   The EARLIEST wins where a number appears twice. Duplicating an ad in Ads
   Manager without renaming it is a real and ordinary mistake, and the honest
   answer to "when did this creative start running" is the first time it did,
   not whichever copy the paging happened to return last. */
/* Meta's effective_status read as one question: is it running? ACTIVE is,
   and so is anything DELIVERING; PAUSED, CAMPAIGN_PAUSED, ADSET_PAUSED,
   ARCHIVED, DELETED and DISAPPROVED are not. Used only to settle which of
   two copies of a number wins — the client maps the word itself. */
const isLive = (status) => /^(active|delivering)/i.test(String(status || "").trim());

/* A POORER READ MUST NOT ERASE A RICHER ONE.

   The creative is asked for with every sync, and Meta refuses it whenever
   the account is over its call limit — "there have been too many calls to
   this ad-account", code 80004 — so the sync drops to names and statuses to
   keep the statuses coming. That part is right.

   What was wrong is what came next: the thinner answer was written straight
   over the fat one, and every still, every line of ad copy and every video
   id in the account went with it. A hundred and seventy-seven ads, no
   thumbnails, the whole Ads library reading "no still yet" — out of one
   rate-limited quarter of an hour.

   A field that did not arrive is not a field that is empty. What the new
   read carries wins; what it is silent about keeps the last answer, which
   for a still or a line of copy is still the right one. Only the ads Meta
   has just listed are kept, so an ad that has gone really does go. */
export function keepingWhatWasKnown(before, after) {
  const out = {};
  Object.entries(after || {}).forEach(([number, fact]) => {
    out[number] = { ...(before?.[number] || {}), ...fact };
  });
  return out;
}

export function adsCreatedFrom(facts) {
  const out = {};
  (facts || new Map()).forEach((fact, id) => {
    const number = adNumberOf(fact?.name || "");
    if (!number || !fact?.created) return;
    const seen = out[number];
    if (!seen || fact.created < seen.created) {
      out[number] = {
        ...seen,
        created: fact.created,
        id,
        /* THE NAME, WHICH IS THE ONLY THING THAT SAYS WHERE AN AD BELONGS.

           Every segment of it — the campaign, the ad set, the kind, the
           version, the copy marker — is how an ad made in Ads Manager can
           be put into the register at all. Without it the sync knows an
           AD022 exists and nothing else about it. */
        name: String(fact.name || ""),
        // Kept only where it is actually there, so a plain read does not
        // overwrite copy a richer one already found with empty strings.
        ...(fact.body ? { body: fact.body } : {}),
        ...(fact.title ? { title: fact.title } : {}),
        ...(fact.videoId ? { videoId: fact.videoId } : {}),
        ...(fact.thumb ? { thumb: fact.thumb } : {}),
        ...(fact.creativeId ? { creativeId: fact.creativeId } : {}),
      };
    }
    /* WHETHER IT IS STILL SWITCHED ON, from the ad itself rather than from
       its spend.

       This is the only place the register can learn it. The status used to
       travel on SPEND rows alone, and a paused ad stops producing those —
       so an ad switched off a fortnight ago never got the chance to say so
       and sat in the register as Active for ever, which is how a set with
       seven live ads in Ads Manager counted nine here.

       Settled across copies rather than taken from whichever the paging
       returned last: a number that is two ads in Ads Manager is live if
       EITHER of them is, because the creative is running. */
    if (fact.status && (!out[number].status || isLive(fact.status))) {
      out[number].status = fact.status;
    }
  });
  return out;
}

/* WHAT EACH AD SET IS SET TO SPEND.

   Spend says what a set did; its budget says what it was told to do, and a
   budget plan has to start from the second. A set raised from ₹4,000 to
   ₹5,500 on Monday has a week of spend averaging well under ₹5,500, and a
   plan built on that average starts a step behind the account.

   Another read, and only a read: /adsets with ads_read. Meta states budgets
   in the currency's smallest unit — paise — as strings. A set under a
   campaign budget has no daily budget of its own; that is kept as such,
   rather than guessed at, because the campaign shares it across its sets. */
/* optimization_goal and destination_type are what make an ad set a
   MESSAGING one: a click-to-WhatsApp ad has no landing page and no ₹199
   checkout, so it can never be judged on leads. Read here rather than
   guessed from a name, so it is right for retargeting and for cold traffic
   alike. */
const ADSET_FIELDS = "id,name,daily_budget,lifetime_budget,effective_status,optimization_goal,destination_type";

/* THE ACCOUNT'S OWN TIMEZONE, ASKED FOR RATHER THAN ASSUMED.

   Meta states it on the ad account, so there is no reason to guess at it or
   to make somebody set it by hand. Read once and kept in the spend document;
   an account's timezone is not something that changes on a Tuesday, and a
   failure here simply leaves the last known answer in place. */
export async function fetchAccountTimezone({ token, account }) {
  const body = await graph(`act_${account}?fields=timezone_name`, token);
  if (body?.error) throw new Error(body.error.message);
  return String(body?.timezone_name || "").trim() || null;
}

export async function fetchAdsetBudgets({ token, account, cap = 20 }) {
  const query = `act_${account}/adsets?fields=${ADSET_FIELDS}&limit=500`;
  const out = [];
  let next = null;
  for (let page = 0; page < cap; page += 1) {
    const body = next ? await (await fetch(next)).json() : await graph(query, token);
    if (body?.error) throw new Error(body.error.message);
    out.push(...(body.data || []));
    next = body.paging?.next || null;
    if (!next) break;
  }
  return out;
}

const rupees = (v) => (v == null || v === "" ? null : num(v) / 100);

/* Keyed by ad set NUMBER, like everything else here. Where two sets carry
   one number the running one wins, then the bigger budget — a paused copy
   must not stand in for the set that is actually spending. */
export function budgetsFrom(list) {
  const out = {};
  (list || []).forEach((s) => {
    const number = adsetNumberOf(String(s?.name || ""));
    if (!number) return;
    const entry = {
      id: s.id || null,
      status: s.effective_status || "",
      daily: rupees(s.daily_budget) || null,
      lifetime: rupees(s.lifetime_budget) || null,
      goal: s.optimization_goal || "",
      destination: s.destination_type || "",
    };
    const seen = out[number];
    const live = (e) => e.status === "ACTIVE";
    if (!seen || (live(entry) && !live(seen)) || (live(entry) === live(seen) && (entry.daily || 0) > (seen.daily || 0))) {
      out[number] = entry;
    }
  });
  return out;
}

/* -------------------------------------------------------------------------
   The ad itself

   /insights gives what an ad cost and what it brought back; it cannot show
   you the ad. Meta renders that for you — /previews returns an iframe that
   plays the real thing, creative, copy and call to action, exactly as it is
   running. Which is the only version worth looking at: a local copy of the
   video would drift the moment the creative was swapped in Ads Manager.

   READ ONLY, LIKE EVERYTHING ELSE HERE

   /previews is a GET and the token asks for ads_read alone. Nothing about
   showing an ad needs the permission to change one.

   FORMATS ARE TRIED, NOT ASSUMED

   An ad only previews in placements it actually runs in: ask a feed-only ad
   for its Reels rendering and Meta refuses rather than improvising. So the
   list is walked and the first that answers is used, and the caller is told
   which one it got.
   ------------------------------------------------------------------------- */

/* Which ad in Meta is the one the register calls AD046.

   Nothing new has to be looked up: every insights row already carries the
   ad_id Meta filed it under, so the answer is already in the spend document.
   The newest row wins — a creative rebuilt under the same number should
   preview as whatever is running now, not as whatever ran first. */
export function adIdFor(number, rows) {
  const want = String(number || "").toUpperCase();
  if (!want) return null;
  let best = null;
  (rows || []).forEach((r) => {
    if (!r.adId || String(r.adNumber || "").toUpperCase() !== want) return;
    if (!best || String(r.iso || "") > String(best.iso || "")) best = r;
  });
  return best ? { adId: best.adId, adName: best.adName, iso: best.iso } : null;
}

export const PREVIEW_FORMATS = ["MOBILE_FEED_STANDARD", "FACEBOOK_REELS_MOBILE", "INSTAGRAM_STANDARD", "INSTAGRAM_STORY", "DESKTOP_FEED_STANDARD"];

/* Meta hands back an HTML snippet rather than a URL, so the src is read out
   of it. The entities matter: the attribute arrives escaped, and an iframe
   pointed at a URL still carrying &amp; loads nothing at all. */
export function previewSrcFrom(body) {
  const raw = /src="([^"]+)"/.exec(String(body || ""))?.[1];
  if (!raw) return "";
  return raw.replace(/&amp;/g, "&").replace(/&quot;/g, '"').trim();
}

/* THE VIDEO ITSELF, NOT A FRAME AROUND IT.

   Meta's preview is an iframe it renders and authenticates: the still
   inside it is public and the video is not, so the frame plays only for a
   browser carrying a Meta session. A phone does not carry one into a
   third-party frame — every mobile browser blocks that — which is why the
   same ad plays on a signed-in desktop and never on the phone beside it.

   The video has a source of its own: a signed, time-limited URL, the one
   Ads Manager's own player uses, needing no session at all. It is asked
   for here and played in a plain player, so the ad plays on anything with
   a screen.

   Everything about it is best-effort. An image ad has no video, a creative
   built in a way this does not know about has none it can find — and in
   every one of those cases the frame is still there and still right.
   Nothing below may fail the preview. */
const videoIdFrom = (creative) => {
  if (!creative) return null;
  const spec = creative.object_story_spec || {};
  const feed = creative.asset_feed_spec || {};
  return spec.video_data?.video_id || feed.videos?.find((v) => v?.video_id)?.video_id || creative.video_id || null;
};

/* WHAT IS WRITTEN ROUND THE VIDEO.

   Meta's frame is not just a player: it is the ad as somebody scrolling
   meets it — the page's name at the top, the copy above the video, the
   headline and the button under it. Playing the video alone loses all of
   that, and the account asked for the frame's own shape on the phone, where
   the frame itself cannot play.

   So the words are fetched with the video and the card is drawn here. One
   extra hop for the page's name and picture, which the creative gives only
   as an id. Every field is optional and the card draws without any of
   them. */
const cardFrom = (creative) => {
  const d = creative?.object_story_spec?.video_data || creative?.object_story_spec?.link_data || {};
  const feed = creative?.asset_feed_spec || {};
  return {
    message: d.message || feed.bodies?.[0]?.text || null,
    title: d.title || feed.titles?.[0]?.text || null,
    description: d.link_description || feed.descriptions?.[0]?.text || null,
    cta: d.call_to_action?.type || feed.call_to_action_types?.[0] || null,
  };
};

/* THE BUTTON SAYS WHAT META MAKES IT SAY, not what the enum is called.

   BOOK_TRAVEL is the type behind every Book now button on this account, and
   spelling it out gives "Book travel", which is on no ad anywhere. The ones
   this account uses are named; anything else falls back to the enum tidied
   up, which is wrong less often than it is unreadable. */
const CTA_WORDS = {
  BOOK_TRAVEL: "Book now",
  BOOK_NOW: "Book now",
  LEARN_MORE: "Learn more",
  SIGN_UP: "Sign up",
  SHOP_NOW: "Shop now",
  GET_OFFER: "Get offer",
  GET_QUOTE: "Get quote",
  CONTACT_US: "Contact us",
  SEND_MESSAGE: "Send message",
  MESSAGE_PAGE: "Send message",
  WHATSAPP_MESSAGE: "Send message",
  SUBSCRIBE: "Subscribe",
  APPLY_NOW: "Apply now",
  DOWNLOAD: "Download",
  WATCH_MORE: "Watch more",
};

const ctaWords = (type) =>
  CTA_WORDS[String(type || "").toUpperCase()] ||
  String(type || "")
    .toLowerCase()
    .split("_")
    .filter(Boolean)
    .map((w, i) => (i ? w : w.charAt(0).toUpperCase() + w.slice(1)))
    .join(" ") || null;

export async function fetchAdVideo({ token, adId }) {
  try {
    const fields =
      "creative{video_id,effective_object_story_id,object_story_spec{page_id,video_data{video_id,image_url,message,title,link_description,call_to_action},link_data{message,name,description,call_to_action}},asset_feed_spec{videos,bodies,titles,descriptions,call_to_action_types}}";
    const ad = await graph(`${adId}?fields=${encodeURIComponent(fields)}`, token);
    const videoId = videoIdFrom(ad?.creative);
    if (!videoId) return null;

    const video = await graph(`${videoId}?fields=source,picture`, token);
    if (!video?.source) return null;
    /* The same check the frame gets: a URL with our own credential in it is
       one we must not hand to a browser. */
    if (token && String(video.source).includes(token)) {
      throw new Error("Meta returned a video URL containing the access token; refusing to send it to the browser.");
    }

    const card = cardFrom(ad.creative);
    /* object_story_spec carries the page id for a creative built from a
       post, and nothing for one built from assets. The story id is
       "page_post", so the page is the half in front of the underscore. */
    const pageId =
      ad?.creative?.object_story_spec?.page_id ||
      String(ad?.creative?.effective_object_story_id || "").split("_")[0] ||
      null;
    if (pageId) {
      // Best-effort inside a best-effort: a card with no page name is still a card.
      try {
        const page = await graph(`${pageId}?fields=name,picture{url}`, token);
        card.page = page?.name || null;
        card.pagePicture = page?.picture?.data?.url || null;
      } catch {
        card.page = null;
      }
    }
    card.cta = ctaWords(card.cta);

    const poster = video.picture || ad?.creative?.object_story_spec?.video_data?.image_url || null;
    return { source: video.source, poster, videoId, card };
  } catch {
    return null;
  }
}

export async function fetchAdPreview({ token, adId, formats = PREVIEW_FORMATS }) {
  const tried = [];
  for (const format of formats) {
    try {
      const body = await graph(`${adId}/previews?ad_format=${encodeURIComponent(format)}`, token);
      const src = previewSrcFrom(body?.data?.[0]?.body);
      if (!src) {
        tried.push(`${format}: nothing to render`);
        continue;
      }
      /* The frame URL carries a token of Meta's own making, scoped to this
         one preview. If our ad_read credential ever turned up in it instead,
         sending it to a browser would be handing out the keys — so it is
         checked rather than trusted, every time. */
      if (token && src.includes(token)) {
        throw new Error("Meta returned a preview URL containing the access token; refusing to send it to the browser.");
      }
      return { src, format, tried };
    } catch (err) {
      /* A format this ad does not run in is a normal answer, not a failure —
         keep walking. Anything else (an expired token, a missing permission)
         will fail identically for every format and surfaces at the end. */
      tried.push(`${format}: ${err.message}`);
    }
  }
  const err = new Error(tried[0] ? tried[0].replace(/^[A-Z_]+: /, "") : "No preview came back.");
  err.tried = tried;
  throw err;
}

export function shapeInsights(rows, statuses = null) {
  return (rows || [])
    .map((r) => {
      const adName = String(r.ad_name || "");
      const adsetName = String(r.adset_name || "");
      return {
        adName,
        adsetName,
        adNumber: adNumberOf(adName),
        /* The ad set number off the set's own name, falling back to the ad
           name's third segment — the same rule the CSV importer uses, and
           the reason a set renamed in Ads Manager does not orphan its ads. */
        adsetNumber: adsetNumberOf(adsetName) || adsetNumberOf(String(adName).split("|")[2] || ""),
        spend: num(r.spend),
        impressions: num(r.impressions),
        clicks: num(r.clicks),
        results: 0,
        reach: num(r.reach),
        /* THE REST OF THE FUNNEL.

           Absent on every row synced before this existed, and on any row at
           all when the rich fetch was refused — so everything downstream
           treats a missing figure as 'not known' and never as a nought. A
           landing page view count of nought and no landing page view count
           are opposite facts. */
        linkClicks: r.inline_link_clicks == null ? null : num(r.inline_link_clicks),
        lpViews: r.actions ? actionOf(r.actions, "landing_page_view") : null,
        /* A click-to-WhatsApp ad's result. Meta files it under a handful of
           names depending on the surface, so the biggest of them is taken —
           they are the same conversations counted different ways, never
           additive. */
        conversations: r.actions
          ? Math.max(
              actionOf(r.actions, "onsite_conversion.messaging_conversation_started_7d"),
              actionOf(r.actions, "onsite_conversion.total_messaging_connection"),
              actionOf(r.actions, "onsite_conversion.messaging_first_reply"),
            )
          : null,
        purchases: r.actions ? actionOf(r.actions, "omni_purchase") : null,
        purchaseValue: r.action_values ? actionOf(r.action_values, "omni_purchase") : null,
        /* THE SCROLL-STOPPING FIGURE, AND WHERE IT ACTUALLY LIVES.

           Not a field of its own — it arrives inside `actions` as the
           `video_view` type, which is Meta's three-second video view. The
           dedicated `video_continuous_2_sec_watched_actions` field is
           accepted by the API and returned empty on every row of this
           account, so hook and hold read as dashes until this was found.

           Measured against impressions it runs 18% to 42% across the
           account, which is the range a hook rate belongs in and is
           directly comparable to the published benchmarks. Video plays ran
           at 96%, which is autoplay and nothing else. */
        videoViews3s: r.actions ? actionOf(r.actions, "video_view") : null,
        videoPlays: r.video_play_actions ? firstOf(r.video_play_actions) : null,
        videoThruplays: r.video_thruplay_watched_actions ? firstOf(r.video_thruplay_watched_actions) : null,
        videoP25: r.video_p25_watched_actions ? firstOf(r.video_p25_watched_actions) : null,
        videoP50: r.video_p50_watched_actions ? firstOf(r.video_p50_watched_actions) : null,
        videoP75: r.video_p75_watched_actions ? firstOf(r.video_p75_watched_actions) : null,
        videoP100: r.video_p100_watched_actions ? firstOf(r.video_p100_watched_actions) : null,
        /* Read by statusFromDelivery, exactly as the CSV's own delivery
           column is. ACTIVE, PAUSED, ADSET_PAUSED, ARCHIVED and the rest all
           map through the same function, so there is one place that decides
           what counts as running. */
        delivery: (statuses && statuses.get(r.ad_id)?.status) || "",
        dateStart: r.date_start || "",
        dateEnd: r.date_stop || r.date_start || "",
        // Already in the account's timezone. Taken as written, not converted.
        iso: r.date_start || "",
        adId: r.ad_id || null,
        src: "meta",
      };
    })
    .filter((r) => r.iso && (r.adName || r.adsetName));
}

/* -------------------------------------------------------------------------
   The merge

   Fresh rows replace the rows for every DAY they cover; every other day is
   kept as it was. Within a day the fresh rows are the whole truth, so an ad
   deleted or a figure restated still propagates — that was the point of
   replacing rather than merging row by row, and it is unchanged.

   WHY THE UNIT IS THE DAY AND NOT THE WINDOW

   It used to clear the whole requested window and write whatever came back.
   That is correct when the answer is complete and catastrophic when it is
   not: a call that succeeds and returns nothing looks exactly like a
   fortnight in which nothing was spent, and the register would delete two
   weeks of real spend on the strength of it. Fourteen days at about
   thirty-eight rows a day is five hundred rows, and after it the CPL, the
   ROAS and every "barely served" verdict on the account are computed from
   nothing.

   The two readings are not equally likely and they are not equally
   expensive. Meta reporting no rows at all for a day it previously reported
   is nearly always a fetch that went wrong; a day whose spend genuinely fell
   to zero keeps its last known figures until the next successful pull says
   otherwise. A stale day is a small, self-correcting wrong. A deleted
   fortnight is not.
   ------------------------------------------------------------------------- */

export function mergeSpend(existing, fresh, { since, until, keepFrom }) {
  // The days this pull actually has an opinion about.
  const answered = new Set((fresh || []).map((r) => r.iso).filter(Boolean));

  const kept = (existing || []).filter((r) => {
    if (r.src !== "meta") return false; // see THE DOCUMENT IS META-ONLY
    if (!r.iso) return false;
    if (keepFrom && r.iso < keepFrom) return false;
    if (r.iso < since || r.iso > until) return true;
    // Inside the window: superseded only where the pull replaced it.
    return !answered.has(r.iso);
  });
  return [...kept, ...(fresh || [])].sort((a, b) =>
    a.iso === b.iso ? String(a.adName).localeCompare(b.adName) : a.iso < b.iso ? -1 : 1
  );
}

/* Whether this sync should ask Meta what calendar the account is on.

   A pinned ADFARMER_TZ/META_TZ never asks. Otherwise: always when we have
   never been told, once a day after that — the value is already sitting in
   the document, and asking on every sync burns a call the spend pull itself
   needs for a value that does not change between quarter-hours. */
export function askTimezone(meta, now = new Date(), { pinned = TZ_ENV } = {}) {
  if (pinned) return false;
  if (!meta?.timezone) return true;
  const at = Date.parse(meta.timezoneAt || "");
  if (!Number.isFinite(at)) return true;
  return now.getTime() - at >= TZ_ASK_EVERY;
}

/* Whether this sync has to reach back further than usual. A document with no
   Meta rows in it has never been synced — or was last synced so long ago that
   a fortnight would leave a hole — so it takes the backfill instead. */
export function windowFor(existing, now = new Date(), tz = TZ_ENV) {
  const mine = (existing || []).filter((r) => r.src === "meta" && r.iso);
  const newest = mine.reduce((max, r) => (r.iso > max ? r.iso : max), "");
  const refresh = daysAgo(REFRESH_DAYS, now, tz);
  if (!newest || newest < refresh) return { since: daysAgo(BACKFILL_DAYS, now, tz), backfill: true };
  return { since: refresh, backfill: false };
}

/* -------------------------------------------------------------------------
   One sync
   ------------------------------------------------------------------------- */

export async function syncMetaSpend(existingDoc, { now = new Date(), full = false, funnel = null } = {}) {
  const { configured, account } = metaSettings(funnel);
  if (!configured) {
    throw new Error(
      funnel?.id && funnel.id !== MAIN
        ? "This funnel has no Meta ad account connected — add its ad account ID in Manage funnels."
        : "Meta is not configured on this server.",
    );
  }

  const token = metaToken(funnel);
  const existing = existingDoc?.rows || [];

  /* Which calendar this pull is counted on. A pinned ADFARMER_TZ wins, then
     the account's own timezone — the one Meta reports these days in — then
     whatever was learnt last time, and only then the server's own.

     Asked for only when askTimezone says we are due (see its own comment):
     otherwise this ran on every sync, every quarter-hour, for a value that
     changes when somebody moves an ad account between countries — and could
     itself trip Meta's call-rate limit on an account already near it. */
  let timezone = TZ_ENV || existingDoc?.meta?.timezone || "";
  let timezoneAt = existingDoc?.meta?.timezoneAt || null;
  if (askTimezone(existingDoc?.meta, now)) {
    try {
      const said = await fetchAccountTimezone({ token, account });
      if (said) timezone = said;
    } catch (err) {
      console.warn(`[adfarmer] the account timezone was not read (${err.message}); using ${timezone || "the server's own calendar"}`);
    }
    // Stamped whenever we come out of this with a calendar to count on —
    // whether Meta answered just now or we fell back to what we already
    // had — so a failed ask does not retry every sync for the rest of the
    // day. With no timezone at all yet, it keeps asking, which is right.
    if (timezone) timezoneAt = new Date().toISOString();
  }
  const dayOfNow = (d) => isoOf(d, timezone);
  const backFrom = (n) => daysAgo(n, now, timezone);
  /* A full pull asks for the whole retained history rather than the usual
     fortnight. It exists because the old merge could delete days it never
     heard back about, and once a day is gone the ordinary sync will not go
     looking for it again — the window only ever reaches back fourteen days,
     and the hole is older than that by the time anyone notices. */
  const { since, backfill } = full
    ? { since: backFrom(BACKFILL_DAYS), backfill: true }
    : windowFor(existing, now, timezone);
  const until = dayOfNow(now);

  const raw = await fetchInsights({ token, account, since, until });
  /* A failure here must not lose the spend. Statuses are the smaller prize
     and the register simply stays as it was for another quarter of an hour. */
  let statuses = null;
  let statusesFailed = null;
  try {
    statuses = await fetchAdFactsSafely({ token, account });
  } catch (err) {
    /* Said out loud, and recorded. This was a bare `catch {}`: when the read
       failed the register simply kept yesterday's statuses and nothing
       anywhere mentioned it, so an ad paused in Ads Manager went on reading
       ACTIVE on every page and the only thing to do about it was wonder. The
       spend is still the bigger prize and still survives this. */
    statusesFailed = err.message || String(err);
    console.warn(`[adfarmer] the ad statuses were not read (${statusesFailed}); the register keeps the ones it has`);
    statuses = null;
  }
  // The budgets are the smallest prize of all: a failure keeps the last ones read.
  let budgets = null;
  try {
    budgets = budgetsFrom(await fetchAdsetBudgets({ token, account }));
  } catch (err) {
    console.warn(`[adfarmer] ad set budgets were not read (${err.message}); keeping the last ones`);
    budgets = null;
  }
  const fresh = shapeInsights(raw, statuses);

  /* WHAT META ACTUALLY SENT BACK, RECORDED RATHER THAN ASSUMED.

     A field asked for and not returned is invisible: the row carries null,
     which reads exactly like "this ad had none of it". That is how hook and
     hold came to show a dash on every row after being moved to two-second
     views — the field was requested, the request succeeded, and nothing
     came back, and there was no way to tell that apart from an account with
     no video at all without a working token to probe by hand.

     So the sync writes down which of the fields it asked for appeared on at
     least one row. The next sync answers the question by itself. */
  const asked = RICH_FIELDS.split(",").filter((f) => f.startsWith("video_") || f === "actions" || f === "inline_link_clicks");
  const sent = new Set();
  (raw || []).forEach((r) => asked.forEach((f) => (r[f] == null ? null : sent.add(f))));
  const missing = asked.filter((f) => !sent.has(f));

  const rows = mergeSpend(existing, fresh, { since, until, keepFrom: backFrom(KEEP_DAYS) });

  return {
    ...existingDoc,
    rows,
    importedAt: new Date().toISOString(),
    source: "meta",
    // The sheet link is kept, not cleared — switching back should not mean
    // finding the URL again.
    sheetUrl: existingDoc?.sheetUrl || "",
    currency: existingDoc?.currency || "INR",
    /* Kept when the facts read fails, for the same reason the spend is: a
       birthday does not change, so last quarter-hour's answer is still the
       right one and losing it would blank a column over a timeout. */
    ads: statuses ? keepingWhatWasKnown(existingDoc?.ads, adsCreatedFrom(statuses)) : existingDoc?.ads || {},
    // Each set's daily budget as Ads Manager has it, and when that was read.
    adsets: budgets || existingDoc?.adsets || {},
    adsetsAt: budgets ? new Date().toISOString() : existingDoc?.adsetsAt || null,
    meta: {
      account,
      since,
      until,
      backfill,
      /* The calendar this window was counted on. Kept because "until" being
         yesterday is invisible without it, and that is the whole of the bug
         this replaced. */
      timezone: timezone || null,
      // When it was last asked for — see askTimezone above.
      timezoneAt,
      fetched: fresh.length,
      // The days the pull spoke for. A window of 14 that answers for 2 is a
      // fetch worth looking at, and nothing on the screen could say so.
      days: new Set(fresh.map((r) => r.iso).filter(Boolean)).size,
      statuses: statuses ? statuses.size : 0,
      // Why the register's statuses are the ones it already had, when they are.
      statusesFailed,
      at: new Date().toISOString(),
      /* Fields asked for that Meta returned on no row at all. Empty is the
         healthy answer. See where `missing` is built above. */
      fieldsMissing: missing.length ? missing : null,
    },
  };
}

/* -------------------------------------------------------------------------
   SPEND, HOUR BY HOUR

   Everything above reads spend by the DAY, because that is what the sync
   stores. This asks Meta for the hours of two days directly — yesterday and
   today, no more — so the Insights page can say what had been spent by this
   hour yesterday against by this hour today.

   Account level, one row per hour per day: a few dozen rows, and the route
   that calls it keeps the answer for five minutes. Meta's breakdown names the
   hour as "14:00:00 - 14:59:59", in the ad account's own timezone, which is
   the same clock the day boundaries use everywhere else.
   ------------------------------------------------------------------------- */
export async function fetchHourlySpend({ token, account, since, until, campaignIds = [] }) {
  /* campaignIds: only these campaigns' spend. Without it the whole ad account is read, which on an account that
     also runs other campaigns (or other products) is several times what the dashboards count. Rows come back per
     campaign then and the caller sums them by day and hour. */
  const scoped = campaignIds.length > 0;
  const path =
    `act_${account}/insights?level=${scoped ? "campaign" : "account"}&time_increment=1` +
    `&breakdowns=hourly_stats_aggregated_by_advertiser_time_zone&fields=spend` +
    (scoped ? `&filtering=${encodeURIComponent(JSON.stringify([{ field: "campaign.id", operator: "IN", value: campaignIds }]))}` : "") +
    `&time_range=${encodeURIComponent(JSON.stringify({ since, until }))}&limit=500`;
  const out = [];
  let next = null;
  for (let page = 0; page < 10; page += 1) {
    const body = next ? await (await fetch(next)).json() : await graph(path, token);
    if (body?.error) throw new Error(body.error.message);
    out.push(...(body.data || []));
    next = body.paging?.next || null;
    if (!next) break;
  }
  return out
    .map((r) => ({
      date: String(r.date_start || ""),
      hour: Number(String(r.hourly_stats_aggregated_by_advertiser_time_zone || "").slice(0, 2)),
      spend: num(r.spend),
    }))
    .filter((r) => r.date && Number.isInteger(r.hour) && r.hour >= 0 && r.hour < 24);
}

// The hour it is now, on the account's clock.
export function hourNow(now = new Date(), tz = TZ_ENV) {
  try {
    return Number(new Intl.DateTimeFormat("en-GB", { timeZone: tz || undefined, hour: "2-digit", hour12: false }).format(now)) % 24;
  } catch {
    return now.getHours();
  }
}

// How many minutes into that hour, on the same clock — the browser's own minutes are on the viewer's zone, not the account's.
export function minuteNow(now = new Date(), tz = TZ_ENV) {
  try {
    return Number(new Intl.DateTimeFormat("en-GB", { timeZone: tz || undefined, minute: "2-digit" }).format(now)) % 60;
  } catch {
    return now.getMinutes();
  }
}
