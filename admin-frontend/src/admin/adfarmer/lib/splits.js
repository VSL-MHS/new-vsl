import { holmAdjust, isCallable, luckWords, twoProportion } from "./abstats.js";

/* ==========================================================================
   PAGE SPLITS — one link in the ad, two landing pages behind it.

   Everything else in this app compares ADS. This compares the PAGE the ad
   sends people to, which is a different question and could not be asked
   before: a landing page is chosen once, written into the ad's URL, and from
   then on every lead the ad produces is a lead for that one page. Change the
   page and you have changed the ad too, so the comparison is never clean.

   A split is a third thing standing between the ad and the page. The ad
   points at a code — /go/SP1 — and the code hands each arriving click to one
   of the pages behind it, in the proportion set here. One ad, one creative,
   one budget, two pages, and the only difference between the two groups of
   people is which page they saw.

   WHAT MAKES THE RESULT READABLE, AND WHY IT IS INSIDE utm_content

   A split is worthless unless a lead can say which page produced it. The
   marker could have been its own query parameter — lp=a — and that was the
   first design. It does not survive: a landing page keeps the fields it was
   built to keep, and both of the two real pages here keep utm_content while
   neither was written to notice an invented parameter. One page posts the
   utm_* fields to its own API; the other stores the whole landing URL. The
   only field certain to reach the leads sheet from BOTH is utm_content.

   So the marker rides inside it, as one more underscore segment:

     AD123_C4_F3_V   ->   AD123_C4_F3_V_PAGEA

   which costs nothing anywhere else, because the ad number is read off the
   FRONT of utm_content (model.js adNumberOf) and always has been. It is the
   same trick the click-to-WhatsApp ads already use for the ad number itself,
   which rides in the pre-filled message because that is the one thing that
   survives the jump into WhatsApp. Carry the fact in the field that gets
   through, not the field that ought to exist.

   It says PAGEA and not LPA or ~A. A mark that has to be explained gets
   explained wrong by somebody reading the sheet at nine at night.

   WHO HAS TO KNOW ABOUT THE MARKER

   Anything parsing utm_content into an ad's codes has to drop the marker
   first, or a backfilled ad acquires PAGEA as its description (model.js
   adFromUtm reads an unrecognised segment as the description). withoutPage
   is that one step, and it is the only thing those readers need.

   THE SPLIT ITSELF IS EXACT, NOT RANDOM

   A coin toss per click gives 50/50 eventually and 58/42 over the first
   hundred, which is the size most of these tests will actually be. Nobody
   should have to discount a result because the split that produced it was
   lopsided. So the chooser is a counter, not a dice: people are dealt in
   ROUNDS, and in every round each page gets exactly its share — A's turns
   first, then B's, then C's (the user's rule, 2026-11-12). At 80/10/10 that
   is A eight times, then B, then C, and again; at 50/50 it alternates A, B.
   A round is never longer than 20 people, so every 20 holds the share as
   closely as whole people allow. See nextPage.
   ========================================================================== */

/* Nothing is imported here on purpose. model.js has to know about page
   markers — it parses utm_content — so an import in this direction would
   close a cycle between the two for the sake of one fallback. A lead arrives
   with its ad number already read off the front of its utm_content (see
   leads.js), so the fallback was never needed. */

/* The letters a page can be. Four, not two: the data shape costs the same
   and a third page is a thing you want the week after the second one proves
   something. The screen offers two. */
export const PAGE_KEYS = ["A", "B", "C", "D"];

/* The word in front of the letter. Changing it strands every lead already
   marked, so it does not change. */
const MARK = "PAGE";
const MARK_RE = /^PAGE([A-Z])$/i;

/* A code has to be safe in a URL path, short enough to read in a sheet, and
   impossible to confuse with an ad number. */
export const CODE_RE = /^[A-Z][A-Z0-9]{1,11}$/;
export const isSplitCode = (v) => CODE_RE.test(String(v || "").toUpperCase());

/* How much of a page there has to be before this will name a winner. Not a
   significance test — it is the floor under one, and an honest floor beats a
   p-value computed on nine clicks. */
export const MIN_CLICKS = 100;
export const MIN_LEADS = 10;

/* -------------------------------------------------------------------------
   The marker, written and read
   ------------------------------------------------------------------------- */

export const pageMark = (key) => MARK + String(key || "").toUpperCase();

/* Whether a segment of a utm_content is a page marker. */
export const isPageMark = (segment) => MARK_RE.test(String(segment || ""));

/* Which page a lead saw, from its utm_content. Null when the lead came
   through a plain ad link, which is almost all of them. */
export function pageOf(utmContent) {
  const parts = String(utmContent || "").split("_");
  for (let i = parts.length - 1; i >= 0; i -= 1) {
    const m = parts[i].match(MARK_RE);
    if (m) return m[1].toUpperCase();
  }
  return null;
}

/* The same utm_content with the marker taken off, which is what every
   existing reader of it wants. Idempotent, and it strips a marker wherever
   it sits rather than only at the end — a hand-edited URL is a thing that
   happens. */
export function withoutPage(utmContent) {
  const s = String(utmContent ?? "");
  if (!s) return s;
  return s
    .split("_")
    .filter((part) => !MARK_RE.test(part))
    .join("_");
}

/* The marker put on. Used by the redirect, once per click.

   A bare rotator link pasted somewhere with no utm_content at all still
   produces a measurable page — the marker alone — rather than a lead with
   nothing on it. It will not join to an ad, which is correct: there was no
   ad. */
export function stampPage(utmContent, key) {
  const clean = withoutPage(utmContent);
  const mark = pageMark(key);
  return clean ? clean + "_" + mark : mark;
}

/* -------------------------------------------------------------------------
   The register's own shape
   ------------------------------------------------------------------------- */

const text = (v) => String(v ?? "").trim();

export function emptyPage(key) {
  return { key, label: "", url: "", weight: key === "A" || key === "B" ? 50 : 0 };
}

/* WHAT A TEST IS CALLED.

   The code is for the link — /go/SP1 — and has to be short and free of
   anything a URL would argue with. The name is for the person, and is the
   only one of the two they chose: MHS-VSL-4FNL means something to whoever
   typed it and SP1 means nothing to anybody. So wherever a test has to be
   picked out of a list, this is what is printed. The code falls through
   only when there is no name yet. */
export const splitTitle = (split) => text(split?.name) || text(split?.code).toUpperCase() || "Untitled test";

export function emptySplit(code = "") {
  return {
    id: "",
    code: text(code).toUpperCase(),
    name: "",
    pages: [emptyPage("A"), emptyPage("B")],
    active: true,
    created: "",
    notes: "",
  };
}

function normalizePage(raw, i) {
  const asked = text(raw?.key).toUpperCase();
  const key = PAGE_KEYS.includes(asked) ? asked : PAGE_KEYS[i] || "A";
  const weight = Number(raw?.weight);
  return {
    key,
    label: text(raw?.label),
    url: text(raw?.url),
    /* A negative or unreadable weight is zero, which takes the page out of
       the rotation without deleting it or the history it already has. */
    weight: Number.isFinite(weight) && weight > 0 ? Math.round(weight) : 0,
  };
}

export function normalizeSplit(raw) {
  const pages = (Array.isArray(raw?.pages) ? raw.pages : []).map(normalizePage).slice(0, PAGE_KEYS.length);
  /* Deduped by letter: two pages both calling themselves A would both be
     served and neither could be told from the other afterwards. */
  const seen = new Set();
  const unique = pages.filter((p) => (seen.has(p.key) ? false : seen.add(p.key)));
  return {
    ...emptySplit(),
    ...(raw && typeof raw === "object" ? raw : {}),
    id: text(raw?.id),
    code: text(raw?.code).toUpperCase(),
    name: text(raw?.name),
    pages: unique.length ? unique : emptySplit().pages,
    active: raw?.active !== false,
    created: text(raw?.created),
    notes: text(raw?.notes),
  };
}

export function normalizeSplits(raw) {
  const list = (Array.isArray(raw) ? raw : []).map(normalizeSplit).filter((s) => isSplitCode(s.code));
  /* One code, one split. The code is in a live ad URL, so two splits
     claiming it would send the same click to different pages depending on
     which one the server read first. The first wins and the second is
     dropped, here rather than at the redirect. */
  const taken = new Set();
  return list.filter((s) => (taken.has(s.code) ? false : taken.add(s.code)));
}

/* AD NUMBER -> WHAT EACH PAGE BROUGHT IN, FOR THE SCREENS THAT RANK ADS.

   Results and Ads Data show an ad in a page test as one row, because it IS
   one ad on one budget — but then its score is a blend of two landing pages
   and nothing says so. This is what lets those rows say it: the same opt-ins
   and Leads they already print, split by the page the person saw.

   It takes the rows the screen is ALREADY showing, not the whole history, so
   the split adds up to the row's own figures whatever dates are picked. */
export function pageLeadsByAd(rows) {
  const out = new Map();
  for (const row of rows || []) {
    const page = row.page || pageOf(row.utmContent);
    if (!page) continue;
    const number = String(row.adNumber || "").toUpperCase();
    if (!number) continue;
    let ad = out.get(number);
    if (!ad) {
      ad = {};
      out.set(number, ad);
    }
    const cell = ad[page] || (ad[page] = { optIns: 0, leads: 0, conversions: 0 });
    cell.optIns += 1;
    if (row.paid) cell.leads += 1;
    if (row.converted) cell.conversions += 1;
  }
  return out;
}

/* Ad number -> the split its link goes through. What joins a lead's page
   marker to the test it belonged to. */
export const codesByAd = (ads) =>
  new Map((ads || []).filter((a) => a?.splitCode).map((a) => [String(a.number || "").toUpperCase(), a.splitCode]));

/* The next code nobody is using — SP1, SP2 — issued the way the Builder
   issues ad numbers, so a page test can be started from the Builder without
   anybody having to invent a name for it. The HIGHEST already issued and not
   the count: a deleted test must not hand its code to a new one while leads
   marked under it are still arriving. */
export function nextSplitCode(splits, taken = null) {
  const used = (splits || [])
    .map((s) => String(s?.code || "").match(/^SP(\d+)$/i))
    .filter(Boolean)
    .map((m) => parseInt(m[1], 10));
  /* Codes another funnel already answers. A fresh funnel has no splits of
     its own, so counting only its own register would issue SP1 — the code
     the oldest funnel almost certainly took years ago. That is the exact
     collision this is here to stop, and the first press of New page test is
     the worst possible place to find out about it. */
  const spoken = new Set([...(taken || [])].map((c) => String(c || "").toUpperCase()));
  let n = used.length ? Math.max(...used) + 1 : 1;
  while (spoken.has(`SP${n}`)) n += 1;
  return `SP${n}`;
}

/* -------------------------------------------------------------------------
   ADDING, RETIRING AND SHARING OUT — a test that changes shape mid-flight

   The link in the ad is the code and nothing else, so the pages behind it
   can be added to, retired and re-shared while the ads keep running. Three
   rules hold that together, and all three live here.

   A RETIRED PAGE IS WEIGHT 0, NEVER A DELETION. It keeps its letter, its
   URL and every click, lead and sale already marked to it, so the screen
   can still say what it did and why it was killed. Delete it instead and
   the letter is free to be handed to a different page later, at which point
   two landing pages share one history and neither can be read.

   THE SHARES ALWAYS ADD TO A HUNDRED. Not by asking for numbers that do —
   that is a chance to make them add to ninety-five — but by sharing out
   what is left. Largest remainder, so an even split of three is 34/33/33
   and never 33/33/33 with a click in a hundred falling down the gap.

   RETIRING DOES NOT MOVE THE PAST. rebase() resets the chooser's running
   total on the next click, so the pages left share what comes from here
   rather than spending days repaying the retired page's history.
   ------------------------------------------------------------------------- */

/* Whole numbers that add to exactly 100, in the proportion asked for. */
export function shareOut(weights) {
  const raw = (weights || []).map((w) => Math.max(0, Number(w) || 0));
  const sum = raw.reduce((a, b) => a + b, 0);
  if (!sum) return raw.map(() => 0);
  const exact = raw.map((w) => (w * 100) / sum);
  const out = exact.map(Math.floor);
  let left = 100 - out.reduce((a, b) => a + b, 0);
  exact
    .map((v, i) => ({ i, frac: v - Math.floor(v) }))
    .sort((a, b) => b.frac - a.frac)
    .forEach((o) => {
      if (left > 0) {
        out[o.i] += 1;
        left -= 1;
      }
    });
  return out;
}

/* The split with its live pages re-shared to add to 100. A page at zero is
   left at zero: that is how a page is retired, and re-sharing must not
   quietly bring it back. */
export function balanceSplit(split) {
  const pages = split?.pages || [];
  const liveIdx = pages.map((p, i) => (Number(p.weight) > 0 ? i : -1)).filter((i) => i >= 0);
  if (!liveIdx.length) return split;
  const shared = shareOut(liveIdx.map((i) => pages[i].weight));
  const next = pages.map((p) => ({ ...p }));
  liveIdx.forEach((i, n) => (next[i].weight = shared[n]));
  return { ...split, pages: next };
}

/* The next letter this test has not used yet, or null at four. */
export const freeKey = (split) =>
  PAGE_KEYS.find((k) => !(split?.pages || []).some((p) => p.key === k)) || null;

/* One more page, sharing evenly with the ones already live. */
export function addPage(split) {
  const key = freeKey(split);
  if (!key) return split;
  const live = (split.pages || []).filter((p) => Number(p.weight) > 0).length;
  const even = Math.max(1, Math.round(100 / (live + 1)));
  /* The newcomer takes an even share of the whole and the pages already
     there give way in the proportion they already had — so adding a third
     page to a 50/50 makes 34/33/33, and adding one to a deliberate 70/30
     keeps A ahead of B instead of flattening a choice somebody made. */
  const grown = { ...split, pages: [...(split.pages || []), { ...emptyPage(key), weight: even }] };
  return setShare(grown, key, even);
}

/* Retire a page, or bring it back. Off is weight 0 and nothing else; on
   gives it an even share of what is live and re-balances the rest. */
export function setPageLive(split, key, live) {
  const pages = (split?.pages || []).map((p) => ({ ...p }));
  const page = pages.find((p) => p.key === key);
  if (!page) return split;
  if (!live) {
    page.weight = 0;
    return balanceSplit({ ...split, pages });
  }
  const others = pages.filter((p) => p.key !== key && Number(p.weight) > 0).length;
  const even = Math.max(1, Math.round(100 / (others + 1)));
  page.weight = even;
  return setShare({ ...split, pages }, key, even);
}

/* Drop a page from the test entirely. Only offered for a page that never
   ran — a page with clicks is retired, never removed. */
export function dropPage(split, key) {
  const pages = (split?.pages || []).filter((p) => p.key !== key);
  return balanceSplit({ ...split, pages: pages.length ? pages : emptySplit().pages });
}

/* Set one page's share by hand. The other live pages absorb the difference
   in the proportion they already had, so the total is still a hundred
   without the user doing arithmetic — and nobody is left on nothing, since
   a page on nothing is a retired page and that is a different button. */
export function setShare(split, key, share) {
  const pages = (split?.pages || []).map((p) => ({ ...p }));
  const page = pages.find((p) => p.key === key);
  if (!page || Number(page.weight) <= 0) return split;
  const rest = pages.filter((p) => p.key !== key && Number(p.weight) > 0);
  if (!rest.length) return split;
  const want = Math.max(1, Math.min(100 - rest.length, Math.round(Number(share) || 0)));
  const spare = 100 - want;
  /* The others split what is left in the proportion they had, rounded so
     they add to exactly `spare`. Rounding each one on its own could make the
     total 101, and the re-balance below would then take the extra point from
     the page just set — typing 50 used to land on 49. */
  const parts = apportion(
    rest.map((p) => p.weight || 1),
    spare,
  );
  page.weight = want;
  rest.forEach((p, n) => (p.weight = parts[n]));
  return balanceSplit({ ...split, pages });
}

/* Whole numbers in proportion to `weights` that add to exactly `total`
   (largest remainder), none below 1. `total` is at least weights.length. */
function apportion(weights, total) {
  const sum = weights.reduce((a, b) => a + b, 0) || 1;
  const exact = weights.map((w) => (w * total) / sum);
  const out = exact.map((v) => Math.max(1, Math.floor(v)));
  let left = total - out.reduce((a, b) => a + b, 0);
  const byFrac = exact.map((v, i) => ({ i, frac: v - Math.floor(v) })).sort((a, b) => b.frac - a.frac);
  for (let n = 0; left > 0; n++, left--) out[byFrac[n % byFrac.length].i] += 1;
  while (left < 0) {
    const big = out.indexOf(Math.max(...out));
    out[big] -= 1;
    left += 1;
  }
  return out;
}

export const splitByCode = (splits, code) =>
  (splits || []).find((s) => s.code === String(code || "").toUpperCase()) || null;

/* The pages in the rotation right now. A paused split has none, which is how
   the redirect knows to stop splitting and send everyone to the first page
   it has rather than answering an error to a click that was paid for. */
export const livePages = (split) =>
  !split || split.active === false ? [] : (split.pages || []).filter((p) => p.url && p.weight > 0);

/* Where a click goes when the split is paused, or has no weights left: the
   first page with a URL, so the link never dies. */
export const fallbackPage = (split) => (split?.pages || []).find((p) => p.url) || null;

/* -------------------------------------------------------------------------
   The chooser
   ------------------------------------------------------------------------- */

/* ROUNDS (the user's rule, 2026-11-12).

   People are dealt in rounds. A round is the shortest run in which every
   page gets a whole number of turns at its share — 80/10/10 is a round of
   ten (8, 1, 1), 60/20/20 a round of five (3, 1, 1), 50/50 a round of two —
   and inside a round the pages take their turns in list order: all of A's,
   then all of B's, then C's. So 80/10/10 runs A A A A A A A A B C, again.

   A share that has no short round (33/33/34 only comes out whole at a
   hundred) is dealt in rounds of 20 instead, so that any 20 people are as
   close to the share as whole people can be: 7, 6, 7 — then 6, 7, 7 — and
   exactly 33, 33, 34 after the hundredth. ROUND_MAX is that 20.

   How many turns each page gets in each round comes from turnsAfter, and the
   pick is by COUNTS, not by position: the first page in the list that is
   still short of where it should be at the end of this round. Counts that
   are off — the old chooser's, or a few clicks lost in a crash — are put
   right within the round instead of shifting the order for good.

   Served counts are all-time for the split (since the share was last set,
   see rebase), so the proportion holds over the life of the test and not
   merely since the last restart. */
export const ROUND_MAX = 20;

const gcd = (a, b) => (b ? gcd(b, a % b) : a);

/* Turns each page has had after the first `n` people, when every person
   goes to the page furthest behind its share (ties to the earlier page).
   `units` are the shares reduced to whole numbers with nothing in common, so
   the pattern repeats every sum(units) people and only the remainder is
   counted out one by one. Compared in whole numbers — no rounding to tie or
   break a tie. It never gives a page fewer turns at a later `n`, so a
   round's turns (the difference across it) are never negative. */
function turnsAfter(units, n) {
  const cycle = units.reduce((a, b) => a + b, 0);
  const counts = units.map((u) => Math.floor(n / cycle) * u);
  for (let left = n % cycle; left > 0; left--) {
    let best = 0;
    for (let i = 1; i < units.length; i++) {
      if (counts[i] * units[best] < counts[best] * units[i]) best = i;
    }
    counts[best] += 1;
  }
  return counts;
}

export function nextPage(split, served = {}) {
  const live = livePages(split);
  if (!live.length) return null;
  const whole = live.map((p) => Math.max(1, Math.round(Number(p.weight))));
  const common = whole.reduce(gcd);
  const units = whole.map((w) => w / common);
  const cycle = units.reduce((a, b) => a + b, 0);
  const round = Math.min(cycle, ROUND_MAX);
  const counts = live.map((p) => Math.max(0, Number(served[p.key]) || 0));
  const dealt = counts.reduce((a, b) => a + b, 0);
  const end = turnsAfter(units, dealt - (dealt % round) + round);
  const i = counts.findIndex((c, k) => c < end[k]);
  return live[i < 0 ? 0 : i];
}

/* What the ad's link looks like. The base is wherever the redirect is
   answered from — this app's own origin unless it is moved somewhere with no
   cold start, in which case one setting changes and the live ads do not. */
/* Hosts that exist only on the machine doing the asking, or only inside
   one network. Loopback, the private IPv4 ranges, and the names reserved
   for local use. */
const PRIVATE_HOST =
  /^(localhost|0\.0\.0\.0|127\.\d{1,3}\.\d{1,3}\.\d{1,3}|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}|169\.254\.\d{1,3}\.\d{1,3}|\[?::1\]?)$/i;

/* Names that are reserved, by standard or by convention, for something that
   is not on the public internet. */
const PRIVATE_SUFFIX = /\.(local|localhost|test|internal|intranet|lan|home|invalid|example)$/i;

export const hostOf = (url) => {
  const raw = String(url || "").trim();
  if (!raw) return "";
  try {
    return new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `http://${raw}`).hostname;
  } catch {
    return "";
  }
};

/* THE ONE THING A REDIRECT ADDRESS MUST NOT BE.

   Returns the offending host, or "" when the address is fine. Blank is fine
   here on purpose: blank is answered by whatever is asking, and the caller
   knows its own address — the Builder resolves it first and asks about the
   result, so a developer building from localhost is caught and a deployed
   app with the field left empty is not. */
export function privateBase(base) {
  const host = hostOf(base);
  if (!host) return "";
  if (PRIVATE_HOST.test(host)) return host;
  if (PRIVATE_SUFFIX.test(host)) return host;
  /* A bare name with no dot in it — "myserver", "staging" — resolves only
     where somebody has set it up to. It is never an address an ad can
     carry. */
  if (!host.includes(".")) return host;
  return "";
}

/* WHERE THE REDIRECT ANSWERS FROM, RESOLVED.

   An empty setting means "wherever this app is open" — which is right on a
   deployed app and is this computer while the app is being built. Resolved
   in one place so the Builder, the Page Tests card and the Library all read
   the same answer, and so privateBase() is asked about the address that will
   actually be written into an ad rather than about an empty string, which
   looks innocent and is not. */
export function redirectBase(settings, origin) {
  const set = String(settings?.splitBase || "").trim();
  if (set) return set;
  /* VSL: Ad Farmer is mounted inside the admin backend at /af, so the public
     redirect is <admin origin>/af/go/CODE — the same origin the admin app
     already proxies /af through (Vite locally, nginx on staging/prod). */
  if (origin != null) return String(origin).replace(/\/+$/, "") + "/af";
  return typeof window === "undefined" ? "" : String(window.location.origin || "") + "/af";
}

export function splitLink(base, code) {
  const root = String(base || "").trim().replace(/\/+$/, "");
  if (!root || !code) return "";
  return root + "/go/" + String(code).toUpperCase();
}

/* -------------------------------------------------------------------------
   The redirect's one piece of arithmetic

   The incoming query is carried over whole and unchanged except for
   utm_content, which gains the marker. Everything in it is somebody's
   attribution: utm_term is how the app knows which ad set ran, fbclid is how
   Meta closes the loop on its own conversions, and a parameter this code does
   not recognise is exactly the one that must not be dropped.

   Parameters already on the page's own URL are kept too, and lose to the
   incoming ones on a clash: the click is more specific than the setting.
   ------------------------------------------------------------------------- */

export function redirectUrl(pageUrl, query = {}, pageKey = "") {
  let base = String(pageUrl || "").trim();
  if (!base) return "";
  if (!/^https?:\/\//i.test(base)) base = "https://" + base;

  let url;
  try {
    url = new URL(base);
  } catch {
    return "";
  }

  const incoming = query instanceof URLSearchParams ? query : new URLSearchParams(query || {});
  for (const [key, value] of incoming.entries()) url.searchParams.set(key, value);

  if (pageKey) url.searchParams.set("utm_content", stampPage(incoming.get("utm_content") || "", pageKey));
  return url.toString();
}

/* -------------------------------------------------------------------------
   The tally — clicks, kept by the server, read by the screen

   Two numbers per page and not one. SERVED drives the chooser and counts only
   first-time visitors, because a person who comes back through the same link
   is sent to the page they already saw and must not consume the other page's
   turn. CLICKS counts every arrival, because that is what was paid for. They
   are equal until somebody clicks an ad twice.
   ------------------------------------------------------------------------- */

export function emptyTally() {
  return { served: {}, clicks: {}, shares: {}, updated: "" };
}

/* THE SHARE THE SERVED COUNTS WERE GATHERED UNDER.

   Without this, moving the slider rewrites history. The chooser works on the
   all-time counts, so a test that has run a thousand clicks at 50/50 and is
   then set to 70/30 would send the next four hundred clicks to A in a row,
   catching the whole past up to the new ratio. Nobody who types 70 means
   that; they mean seven in ten from now on.

   So the served counts are the chooser's working total, not a record — and
   when the weights change they start again. The CLICKS are untouched, so
   nothing is lost from the result: the test goes on reading as one test, and
   only the thing that decides the next click is reset. */
export const shareSignature = (split) =>
  (split?.pages || []).map((p) => `${p.key}${p.weight}`).join("|");

export function rebase(tally, split) {
  const code = String(split?.code || "").toUpperCase();
  if (!code) return tally;
  const sig = shareSignature(split);
  const shares = tally?.shares || {};
  if (shares[code] === sig) return tally;
  return {
    ...tally,
    served: { ...(tally?.served || {}), [code]: {} },
    shares: { ...shares, [code]: sig },
  };
}

export const clickKey = (code, page, adNumber, iso) =>
  [
    String(code || "").toUpperCase(),
    String(page || "").toUpperCase(),
    String(adNumber || "").toUpperCase() || "-",
    String(iso || "").slice(0, 10),
  ].join("|");

export function normalizeTally(raw) {
  const served = {};
  const from = raw?.served && typeof raw.served === "object" ? raw.served : {};
  for (const [code, pages] of Object.entries(from)) {
    if (!pages || typeof pages !== "object") continue;
    const row = {};
    for (const [key, n] of Object.entries(pages)) {
      const count = Number(n);
      if (Number.isFinite(count) && count > 0) row[String(key).toUpperCase()] = Math.round(count);
    }
    served[String(code).toUpperCase()] = row;
  }
  const clicks = {};
  const raws = raw?.clicks && typeof raw.clicks === "object" ? raw.clicks : {};
  for (const [key, n] of Object.entries(raws)) {
    const count = Number(n);
    if (Number.isFinite(count) && count > 0) clicks[key] = Math.round(count);
  }
  const shares = {};
  const sigs = raw?.shares && typeof raw.shares === "object" ? raw.shares : {};
  for (const [code, sig] of Object.entries(sigs)) {
    if (typeof sig === "string") shares[String(code).toUpperCase()] = sig;
  }
  return { served, clicks, shares, updated: text(raw?.updated) };
}

/* One click written in. Returns a new tally rather than editing the old one:
   the server holds this in memory between flushes, and a half-applied click
   is a wrong number nobody could explain a fortnight later. */
export function addClick(tally, { code, page, adNumber = "", iso, fresh = true }) {
  const c = String(code || "").toUpperCase();
  const p = String(page || "").toUpperCase();
  const next = {
    served: { ...(tally?.served || {}) },
    clicks: { ...(tally?.clicks || {}) },
    shares: { ...(tally?.shares || {}) },
    updated: iso,
  };
  if (fresh) {
    const row = next.served[c] || {};
    next.served = { ...next.served, [c]: { ...row, [p]: (row[p] || 0) + 1 } };
  }
  const key = clickKey(c, p, adNumber, iso);
  next.clicks = { ...next.clicks, [key]: (next.clicks[key] || 0) + 1 };
  return next;
}

export const servedFor = (tally, code) => (tally?.served || {})[String(code || "").toUpperCase()] || {};

/* The date lives in the click's own key, so a window over clicks is a filter
   on keys and nothing has to be stored twice. Blank ends mean open-ended,
   the same as everywhere else in the app.

   SERVED is carried through untouched and deliberately: it is the chooser's
   running total, not a record of a day, and slicing it by date would make
   the next click go to whichever page happened to be behind last Tuesday. */
export function tallyWithin(tally, from = "", to = "") {
  const all = tally?.clicks || {};
  if (!from && !to) return tally || emptyTally();
  const clicks = {};
  for (const [key, n] of Object.entries(all)) {
    const day = key.split("|")[3] || "";
    if (!day) continue;
    if (from && day < from) continue;
    if (to && day > to) continue;
    clicks[key] = n;
  }
  return { ...(tally || emptyTally()), clicks };
}

/* Clicks per page per day, oldest first — the spine of any "has the lead
   held, or was it one good Tuesday" question. Days with no click at all are
   left out rather than filled with noughts: a gap in a test is a day the ads
   did not run, and drawing it as a floor of zeroes invents a bad day. */
export function clickDays(tally, code) {
  const want = String(code || "").toUpperCase();
  const byDay = new Map();
  for (const [key, n] of Object.entries(tally?.clicks || {})) {
    const [c, page, , day] = key.split("|");
    if (c !== want || !day) continue;
    if (!byDay.has(day)) byDay.set(day, { iso: day });
    const row = byDay.get(day);
    row[page] = (row[page] || 0) + n;
  }
  return [...byDay.values()].sort((a, b) => a.iso.localeCompare(b.iso));
}

/* The same day by day for what came back, so the two can be walked together.
   Leads carry their own date; the ones that never got one are dropped here
   rather than being heaped onto day one. */
export function leadDays(leads, { code = "", codeByAd = null, conversionValue = 0 } = {}) {
  const want = String(code || "").toUpperCase();
  const codeOf = (number) =>
    codeByAd ? (codeByAd.get ? codeByAd.get(number) : codeByAd[number]) || "" : "";
  const byDay = new Map();
  for (const lead of leads || []) {
    const day = String(lead?.iso || "").slice(0, 10);
    if (!day) continue;
    const page = lead.page || pageOf(lead.utmContent);
    if (!page) continue;
    const number = String(lead.adNumber || "").toUpperCase();
    if (want && (lead.splitCode || codeOf(number)) !== want) continue;
    if (!byDay.has(day)) byDay.set(day, { iso: day });
    const row = byDay.get(day);
    const cell = row[page] || (row[page] = { optIns: 0, leads: 0, conversions: 0, revenue: 0 });
    cell.optIns += 1;
    if (lead.paid) cell.leads += 1;
    if (lead.converted) {
      cell.conversions += 1;
      /* A sale's own value when it has one, else the set conversion value —
         the same rule splitResult uses, so the chart and the table agree. */
      cell.revenue += Number(lead.value) || conversionValue;
    }
  }
  return [...byDay.values()].sort((a, b) => a.iso.localeCompare(b.iso));
}

/* -------------------------------------------------------------------------
   The result

   Per page: what was paid for (clicks), what came back (opt-ins, leads,
   sales, revenue), and the rates between them. Then the same per ad, because
   "page B wins" and "page B wins on one ad out of six" are different findings
   and only one of them is worth acting on.
   ------------------------------------------------------------------------- */

const blank = () => ({ clicks: 0, optIns: 0, leads: 0, conversions: 0, revenue: 0, spend: 0 });

const share = (part, whole) => (whole ? part / whole : null);

function withRates(row) {
  return {
    ...row,
    /* Opt-ins per click is the page's own job and the only figure here that
       is purely about the page: the same ad, the same audience, the same
       click, and the only thing that differed was what they landed on. */
    optInRate: share(row.optIns, row.clicks),
    paidRate: share(row.leads, row.optIns),
    /* Leads per click is what the test is finally read on: a page can win
       the opt-in and lose the money, and only this figure notices. */
    leadRate: share(row.leads, row.clicks),
    convRate: share(row.conversions, row.leads),
    cpl: row.leads ? row.spend / row.leads : null,
    costPerOptIn: row.optIns ? row.spend / row.optIns : null,
    roas: row.spend ? row.revenue / row.spend : null,
    revPerClick: share(row.revenue, row.clicks),
  };
}

/* Spend is the one figure Meta cannot give per page, because Meta never knew
   the pages existed: it bills the ad. So an ad's spend is divided between the
   pages in proportion to the clicks each one took. With an even split that is
   an even division and as good as measured; at 80/20 it is an allocation, and
   the screen says the word. */
function allocateSpend(pages, spend) {
  const clicks = pages.reduce((t, p) => t + p.clicks, 0);
  if (!clicks || !spend) return;
  pages.forEach((p) => {
    p.spend += (spend * p.clicks) / clicks;
  });
}

/* codeByAd: ad number -> the split code that ad's link goes through, which is
   the register's answer and not the lead's. A lead carries the PAGE it saw
   and nothing about which test that page belonged to, so the two have to be
   put together here. Passed as a map rather than stamped onto every lead
   because there are thousands of leads and a handful of splits. */
export function splitResult(split, { leads = [], tally = null, spendByAd = null, codeByAd = null, conversionValue = 0 } = {}) {
  const code = split.code;
  const pages = (split.pages || []).map((p) => ({ ...p, ...blank() }));
  const byKey = new Map(pages.map((p) => [p.key, p]));
  const ads = new Map();

  const adRow = (number) => {
    if (!ads.has(number)) {
      ads.set(number, {
        adNumber: number,
        pages: new Map((split.pages || []).map((p) => [p.key, { key: p.key, label: p.label, ...blank() }])),
      });
    }
    return ads.get(number);
  };

  /* Clicks come from the tally the redirect keeps, which is the only record
     of a click that never became a lead — and a page that takes the click and
     loses the person is precisely what this screen is looking for. */
  for (const [key, count] of Object.entries(tally?.clicks || {})) {
    const [c, page, adNumber] = key.split("|");
    if (c !== code) continue;
    const row = byKey.get(page);
    if (!row) continue;
    row.clicks += count;
    if (adNumber && adNumber !== "-") adRow(adNumber).pages.get(page).clicks += count;
  }

  /* Opt-ins come from the sheet. A lead counts against this split when it
     carries a page marker AND its ad points at this split: the marker alone
     cannot say which split it belonged to, and an ad repointed from one split
     to another would otherwise hand its old leads to the new one. */
  const codeOf = (number) =>
    codeByAd ? (codeByAd.get ? codeByAd.get(number) : codeByAd[number]) || "" : "";

  for (const lead of leads) {
    const page = lead.page || pageOf(lead.utmContent);
    if (!page) continue;
    const row = byKey.get(page);
    if (!row) continue;
    const number = String(lead.adNumber || "").toUpperCase();
    if ((lead.splitCode || codeOf(number)) !== code) continue;
    const converted = Boolean(lead.converted);
    const value = Number(lead.value) || (converted ? conversionValue : 0);
    const add = (t) => {
      t.optIns += 1;
      t.leads += lead.paid ? 1 : 0;
      t.conversions += converted ? 1 : 0;
      t.revenue += converted ? value : 0;
    };
    add(row);
    if (number) add(adRow(number).pages.get(page));
  }

  if (spendByAd) {
    for (const row of ads.values()) {
      const got = spendByAd.get ? spendByAd.get(row.adNumber) : spendByAd[row.adNumber];
      allocateSpend([...row.pages.values()], Number(got) || 0);
    }
    /* The split's own spend is the sum of what its ads were allocated, so the
       two levels cannot disagree. An ad with clicks on no page contributes
       nothing, which is right: none of it was spent on these pages. */
    pages.forEach((p) => {
      p.spend = [...ads.values()].reduce((t, r) => t + (r.pages.get(p.key)?.spend || 0), 0);
    });
  }

  const rows = pages.map(withRates);
  const totals = withRates(
    rows.reduce(
      (t, p) => ({
        clicks: t.clicks + p.clicks,
        optIns: t.optIns + p.optIns,
        leads: t.leads + p.leads,
        conversions: t.conversions + p.conversions,
        revenue: t.revenue + p.revenue,
        spend: t.spend + p.spend,
      }),
      blank()
    )
  );

  /* Which page is ahead, and whether the screen may say so. On opt-in rate
     while there are too few paid leads to read, and on paid leads the moment
     there are enough — the 199 checkout is a tripwire, and a page can win the
     opt-in and lose the money, which is the finding that matters. */
  const on = totals.leads >= MIN_LEADS ? "leads" : "optIns";
  const metric = on === "leads" ? "paidRate" : "optInRate";
  const seen = rows.filter((r) => r.clicks >= MIN_CLICKS);
  const ranked = [...seen].sort((a, b) => (b[metric] || 0) - (a[metric] || 0));
  const ahead = ranked.length > 1 && (ranked[0][on] || 0) > 0 ? ranked[0] : null;

  return {
    split,
    pages: rows,
    totals,
    ads: [...ads.values()]
      .map((r) => ({ adNumber: r.adNumber, pages: [...r.pages.values()].map(withRates) }))
      .sort((a, b) => a.adNumber.localeCompare(b.adNumber)),
    /* What the screen is allowed to claim. Said out loud because the whole
       point of an even split is that the comparison is fair, and a fair
       comparison of forty clicks is still forty clicks. */
    judged: Boolean(ahead),
    on,
    ahead: ahead ? ahead.key : null,
  };
}

/* ==========================================================================
   ONE ANSWER, SO TWO SCREENS CANNOT GIVE TWO

   The card on Page Tests and the A/B Testing screen are reading the same
   clicks, and for a while they said different things. The card ranked the
   pages on paid leads per opt-in and announced whichever came top; the other
   screen measured every page against the control, allowed for how many pages
   had been tried, and usually refused to call it at all. Both were on screen
   at once. Two screens disagreeing about one test is worse than either being
   wrong, because there is no way to tell which to believe.

   So the verdict is worked out once, here, with the same functions the A/B
   Testing screen uses, and both screens read it.

   LEADS PER CLICK, not leads per opt-in. A page that wins the opt-in and
   loses the money has won nothing, and per-opt-in is the figure that cannot
   see the difference. Before there are enough paid leads to read, it falls
   back to opt-ins per click and says which one it used.

   AGAINST THE CONTROL, never page against page. Four pages compared every
   way round is six comparisons and about a one-in-four chance that one of
   them looks like a winner when nothing is. Against the control it is three,
   and Holm corrects those three. See lib/abstats.js.
   ========================================================================== */
export function splitCall(result) {
  const pages = (result?.pages || []).filter(Boolean);
  const totals = result?.totals || { clicks: 0, leads: 0 };
  /* The control is the first page still live — page A until page A is
     retired. Everything else is measured against it. */
  const live = pages.filter((p) => p.weight > 0);
  const control = live[0] || pages[0] || null;

  const out = {
    state: "empty",
    control: control ? control.key : null,
    only: null,
    on: "optIns",
    measure: "opt-ins per click",
    leader: null,
    rate: null,
    controlRate: null,
    luck: null,
    called: false,
    kill: [],
    need: [],
    marks: {},
  };
  /* One page on and others behind it is not a test any more — it is the
     decision already taken. Flagged here so the card can say that instead
     of "too early to call", which over a test somebody deliberately ended
     is the sentence that teaches people to stop reading the card. */
  if (control && live.length === 1 && pages.length > 1) out.only = control.key;

  if (!control || !totals.clicks) return out;

  const on = totals.leads >= MIN_LEADS ? "leads" : "optIns";
  const part = on === "leads" ? "leads" : "optIns";
  out.on = on;
  out.measure = on === "leads" ? "leads per click" : "opt-ins per click";

  const rateOf = (p) => (p.clicks ? p[part] / p.clicks : null);
  out.controlRate = rateOf(control);

  /* How far the live pages still are from the floor. A retired page under
     the floor is not holding anything up — it stopped taking clicks on
     purpose — so it is not counted here. */
  out.need = live
    .filter((p) => p.clicks < MIN_CLICKS)
    .map((p) => ({ key: p.key, more: MIN_CLICKS - p.clicks }));

  /* The family of comparisons includes retired pages. Dropping a page from
     the correction the moment it is retired would make every other page
     easier to call by turning it off, which is a lever nobody should have. */
  const rivals = pages.filter((p) => p.key !== control.key);
  const raw = rivals.map((r) => twoProportion(r[part], r.clicks, control[part], control.clicks));
  const fixed = holmAdjust(raw.map((t) => (t ? t.luck : null)));
  const against = rivals
    .map((r, i) => {
      const test = raw[i];
      if (!test) return null;
      return {
        key: r.key,
        luck: fixed[i] == null ? test.luck : fixed[i],
        ahead: test.absolute > 0,
        rate: rateOf(r),
        met: r.clicks >= MIN_CLICKS,
        live: r.weight > 0,
      };
    })
    .filter(Boolean);

  if (out.need.length || !against.length) {
    out.state = "thin";
    return out;
  }

  /* Who is in front. Only live pages are eligible to lead: telling somebody
     a page they switched off last week is the one to keep is advice they
     cannot take. */
  const front = [control, ...live.filter((p) => p.key !== control.key)]
    .filter((p) => p.clicks >= MIN_CLICKS)
    .sort((a, b) => (rateOf(b) || 0) - (rateOf(a) || 0))[0];
  if (!front) {
    out.state = "thin";
    return out;
  }
  out.leader = front.key;
  out.rate = rateOf(front);

  const cmp = against.find((a) => a.key === front.key) || null;
  out.luck = cmp ? cmp.luck : null;
  out.called = Boolean(cmp && cmp.ahead && isCallable(cmp.luck));
  out.words = out.luck == null ? "" : luckWords(out.luck);
  out.state = out.called ? "called" : "running";

  /* A page worth turning off: behind the control, both sides past the floor,
     and still behind once the correction has been applied. */
  out.kill = against.filter((a) => a.live && a.met && !a.ahead && isCallable(a.luck)).map((a) => a.key);

  out.marks = { [out.leader]: "up" };
  out.kill.forEach((k) => {
    out.marks[k] = "kill";
  });
  return out;
}

export function splitResults(splits, options = {}) {
  return (splits || []).map((s) => splitResult(s, options));
}
