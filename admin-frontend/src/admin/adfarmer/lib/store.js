/* ==========================================================================
   Client persistence.

   The server's data/library.json is the source of truth. Every load and save
   also mirrors into localStorage, so if the server is down the app still opens
   with the last known state and keeps working read/write — it just flags that
   it is running unsaved and reconciles on the next successful save.

   ONE FUNNEL PER VISIT

   Every funnel is its own account (lib/funnels.js). App names the funnel once,
   on boot, and every request below goes to that funnel's documents — the
   register, leads, spend, programme sales, chats and the Meta sync. The
   browser's own copies are kept per funnel too, so a server outage can never
   open one funnel's register inside another.
   ========================================================================== */

import { STORAGE_KEY, normalizeData, seedData } from "./model.js";
import { MAIN, funnelQuery } from "./funnels.js";
import { rehydrateRows } from "./leads.js";
import { rehydrateSpendRows } from "./spend.js";
import { rehydrateConversionRows } from "./conversions.js";
import { getToken } from "../../adminApi.js";
import { emptyTally, normalizeTally } from "./splits.js";

/* Inside the VSL admin app, Ad Farmer's API is mounted in the admin backend at
   /af — so every "/api/…" below is sent to "/af/api/…", carrying the admin
   app's own login token. One wrapper, rather than touching the ~20 call
   sites, so nothing can be missed. It shadows the global fetch for this
   module only. */
const fetch = (input, init = {}) => {
  const url = typeof input === "string" && input.startsWith("/api/") ? `/af${input}` : input;
  const headers = new Headers(init.headers || {});
  const token = getToken();
  if (token && !headers.has("Authorization")) headers.set("Authorization", `Bearer ${token}`);
  return globalThis.fetch(url, { ...init, headers });
};

const API = "/api/data";

let activeFunnel = MAIN;

// Set once, by App, before anything is read. Switching funnels reloads the app.
export function setActiveFunnel(id) {
  activeFunnel = id || MAIN;
}

export const getActiveFunnel = () => activeFunnel;

const at = (url) => funnelQuery(url, activeFunnel);
const perFunnel = (key) => (activeFunnel === MAIN ? key : `${key}@${activeFunnel}`);

/* -------------------------------------------------------------------------
   Session
   ------------------------------------------------------------------------- */

export class NotSignedIn extends Error {
  constructor() {
    super("Not signed in");
    this.name = "NotSignedIn";
  }
}

/* THE TAB THAT IS BEHIND.

   The register is saved whole, so a tab that loaded before another tab's
   edit holds a document that would undo it. The server refuses that write
   and this is how it comes back: a kind of its own, because it is not a
   failure to reach the server and must not be shown as one. */
export class RegisterMovedOn extends Error {
  /* `stale` is the server saying "this copy is behind" (revision.js staleWrite) —
     the edit itself is fine and can be put on top of the newer copy. Without it the
     refusal was the other kind (a write that would have gutted the register), which
     must never be retried. */
  constructor(message, { stale = false } = {}) {
    super(message);
    this.name = "RegisterMovedOn";
    this.stale = stale;
  }
}

export async function getSession() {
  try {
    const res = await fetch("/api/session");
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } catch {
    // Server unreachable — fall through to the offline path rather than
    // stranding the user on a login screen they can't get past.
    return { authRequired: false, authed: true, offline: true };
  }
}

export async function login(password) {
  const res = await fetch("/api/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ password }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
  return body;
}

export async function logout() {
  await fetch("/api/logout", { method: "POST" }).catch(() => {});
}

/* -------------------------------------------------------------------------
   Funnels — the list of accounts, kept once above them all
   ------------------------------------------------------------------------- */

// Null when the server cannot be reached, so an offline visit keeps the funnel it was in.
export async function loadFunnels() {
  try {
    const res = await fetch("/api/funnels");
    if (res.status === 401) throw new NotSignedIn();
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const body = await res.json();
    return body.funnels || [];
  } catch (err) {
    if (err instanceof NotSignedIn) throw err;
    return null;
  }
}

export async function saveFunnels(payload) {
  const res = await fetch("/api/funnels", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
  return body.funnels || [];
}

/* -------------------------------------------------------------------------
   The register
   ------------------------------------------------------------------------- */

function readMirror() {
  try {
    const raw = localStorage.getItem(perFunnel(STORAGE_KEY));
    return raw ? normalizeData(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}

function writeMirror(data) {
  try {
    localStorage.setItem(perFunnel(STORAGE_KEY), JSON.stringify(data));
  } catch {
    // Quota or private mode — the server copy is the real one, so carry on.
  }
}

/* AN EDIT THE SERVER HAS NOT CONFIRMED.

   Every edit is written to this browser the moment it is made, together with the
   server edit number it was built on. If the page is refreshed before the save
   reached the server, the next load finds that marker, sees the server is still on
   the same edit number (so nobody else has saved in between) and takes the browser
   copy instead of throwing it away — and the app then saves it. If the server HAS
   moved on, the server wins, exactly as before. */
const STAGED_KEY = "adfarmer-staged-rev";

export function stageEdit(data, baseRev) {
  writeMirror({ ...data, rev: baseRev });
  try {
    localStorage.setItem(perFunnel(STAGED_KEY), String(baseRev));
  } catch {
    // Private mode — nothing to recover from, and nothing lost that was not already.
  }
}

export function clearStagedEdit() {
  try {
    localStorage.removeItem(perFunnel(STAGED_KEY));
  } catch {
    // ignore
  }
}

function stagedRev() {
  try {
    const raw = localStorage.getItem(perFunnel(STAGED_KEY));
    return raw == null ? null : Number(raw);
  } catch {
    return null;
  }
}

export async function loadData() {
  try {
    const res = await fetch(at(API), { headers: { accept: "application/json" } });
    if (res.status === 401) throw new NotSignedIn();
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = normalizeData(await res.json());
    const staged = stagedRev();
    if (staged !== null) {
      const mirror = readMirror();
      if (mirror && Number(mirror.rev) === staged && Number(data.rev) === staged) {
        // `server` is what the server itself holds — the base the recovered edits were made on.
        return { data: mirror, server: data, source: "server", recovered: true };
      }
      clearStagedEdit(); // the server has moved on (or already took it): its copy is the truth
    }
    writeMirror(data);
    return { data, source: "server" };
  } catch (err) {
    if (err instanceof NotSignedIn) throw err;
    const mirror = readMirror();
    if (mirror) return { data: mirror, source: "local", error: String(err.message || err) };
    return { data: seedData(), source: "seed", error: String(err.message || err) };
  }
}

export async function saveData(data) {
  writeMirror(data);
  const res = await fetch(at(API), {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(data),
  });
  if (res.status === 401) throw new NotSignedIn();
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    /* 409 is the server declining to let this copy overwrite a newer one —
       either because this tab is behind, or because what arrived would have
       gutted the register. Both carry a sentence worth reading verbatim. */
    if (res.status === 409) {
      throw new RegisterMovedOn(body.error || "The register has been saved somewhere else since this page loaded.", {
        stale: Boolean(body.stale),
      });
    }
    throw new Error(body.error || `HTTP ${res.status}`);
  }
  /* The reply carries the edit number this save became. The caller holds it
     and puts it on the next write; nothing is mutated here, because the
     document passed in is React state. */
  return res.json();
}

/* -------------------------------------------------------------------------
   Leads — stored server-side in their own file, no localStorage mirror. They
   are re-importable from the sheet at any time, so they aren't the
   irreplaceable part.
   ------------------------------------------------------------------------- */

export async function loadLeads() {
  try {
    const res = await fetch(at("/api/leads"));
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const doc = await res.json();
    // The stored rows carry whichever version's arithmetic last wrote them.
    // Redo it, so a tab left open on an old bundle cannot outvote a fix.
    return { ...doc, rows: rehydrateRows(doc.rows, doc.year) };
  } catch {
    return { rows: [], mapping: {}, importedAt: null, source: "", sheetUrl: "", year: null };
  }
}

/* THE SERVER MAY REFUSE THIS, and when it does it has a reason worth
   reading — see AN IMPORT THAT CARRIES NOTHING in server/index.js. An HTTP
   number tells nobody that the sheet came back empty and the rows already
   here were kept, so the sentence is carried out rather than thrown away. */
export async function saveLeads(payload) {
  const res = await fetch(at("/api/leads"), {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    const err = new Error(body?.error || `HTTP ${res.status}`);
    err.kept = Boolean(body?.kept);
    throw err;
  }
  return body;
}

/* `ads` is what Meta says each ad NUMBER is, as opposed to what it did:
   { AD046: { created: "2026-08-01", id: "6001" } }. It rides on the spend
   document because it arrives on the same sync and is refreshed by it — a
   separate store would be a second thing to keep in step for no gain. Empty
   on a CSV import, which is honest: a CSV of daily spend has never known
   when an ad was made. */
export const EMPTY_SPEND = { rows: [], mapping: {}, importedAt: null, source: "", currency: "INR", ads: {} };

export async function loadSpend() {
  try {
    const res = await fetch(at("/api/spend"));
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const doc = await res.json();
    return { ...doc, rows: rehydrateSpendRows(doc.rows) };
  } catch {
    return EMPTY_SPEND;
  }
}

export async function saveSpend(payload) {
  const res = await fetch(at("/api/spend"), {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

/* The ad as Meta renders it. Errors are thrown with Meta's own wording — a
   missing permission and an ad that never ran read completely differently,
   and the panel should be able to say which. */
/* The frame this browser has already been given. Flicking between two ads
   should not ask Meta twice, and the answer does not change while you look
   at it; the server keeps its own copy for everyone else. */
const previews = new Map();
const PREVIEW_TTL = 10 * 60 * 1000;

/* META'S OWN WORDING, EXCEPT WHERE IT IS A PARAGRAPH OF DOCUMENTATION.

   Its message verbatim is usually the fastest thing to read — "the token
   expired", "the ad account is not assigned". The rate-limit one is not:
   two sentences, a URL to developers.facebook.com and a code, filling the
   panel where the ad should be. It also says nothing a reader can act on,
   because the answer is simply to wait.

   Every other message is passed through untouched. */
export function plainly(message) {
  const said = String(message || "");
  if (!/too many calls|rate.?limit|code 80004|code 17(?![0-9])/i.test(said)) return said;
  return "Meta has had too many calls from this ad account for the moment — it is not about this ad. The still is below; the film plays again in a few minutes.";
}

export async function loadAdPreview(number) {
  const key = `${activeFunnel}:${String(number).toUpperCase()}`;
  const kept = previews.get(key);
  if (kept && Date.now() - kept.at < PREVIEW_TTL) return kept.body;

  const res = await fetch(at(`/api/ads/${encodeURIComponent(number)}/preview`));
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new Error(plainly(body?.error) || `HTTP ${res.status}`);
  previews.set(key, { at: Date.now(), body });
  return body;
}

// Spend by the hour, yesterday and today — see /api/spend/hourly in the server.
export async function loadHourlySpend() {
  const res = await fetch(at("/api/spend/hourly"));
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new Error(plainly(body?.error) || `HTTP ${res.status}`);
  return body;
}

/* The clicks a page test redirect has counted — see lib/splits.js. An empty
   tally rather than a thrown error when the server cannot be asked. */
export async function loadSplitClicks() {
  try {
    const res = await fetch(at("/api/splits/clicks"));
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return normalizeTally(await res.json());
  } catch {
    return emptyTally();
  }
}

/* Which funnel owns each page-test code. Not funnel-scoped on purpose. An
   empty answer on a failure: a missing warning is better than a false one. */
export async function loadSplitOwners() {
  try {
    const res = await fetch("/api/splits/owners");
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const body = await res.json();
    return body && typeof body.owners === "object" ? body.owners : {};
  } catch {
    return {};
  }
}

export const EMPTY_CONVERSIONS ={ rows: [], mapping: {}, importedAt: null, source: "", sheetUrl: "", year: null };

export async function loadConversions() {
  try {
    const res = await fetch(at("/api/conversions"));
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const doc = await res.json();
    return { ...doc, rows: rehydrateConversionRows(doc.rows, doc.year) };
  } catch {
    return EMPTY_CONVERSIONS;
  }
}

export async function saveConversions(payload) {
  const res = await fetch(at("/api/conversions"), {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

/* -------------------------------------------------------------------------
   The bot's conversations, by day

   Each exchange is posted as it happens. One that cannot reach the server
   waits in this browser and goes with the next one, in order, so a dropped
   connection loses nothing — it only files late.
   ------------------------------------------------------------------------- */

const CHAT_PENDING = "adfarmer.chatPending";

function readPendingChats() {
  try {
    const list = JSON.parse(localStorage.getItem(perFunnel(CHAT_PENDING)) || "[]");
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

function writePendingChats(list) {
  try {
    if (list.length) localStorage.setItem(perFunnel(CHAT_PENDING), JSON.stringify(list.slice(-200)));
    else localStorage.removeItem(perFunnel(CHAT_PENDING));
  } catch {
    // Private mode: nothing to keep it in, and the next send tries again anyway.
  }
}

export async function loadChatDays() {
  const res = await fetch(at("/api/chats"));
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const body = await res.json();
  return body.days || [];
}

// A day's exchanges, with any still waiting in this browser after them.
export async function loadChatDay(iso) {
  const waiting = readPendingChats().filter((p) => p.iso === iso).map((p) => p.exchange);
  const res = await fetch(at(`/api/chats/${encodeURIComponent(iso)}`));
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const body = await res.json();
  return [...(body.exchanges || []), ...waiting];
}

async function postChat(iso, exchange) {
  const res = await fetch(at(`/api/chats/${encodeURIComponent(iso)}`), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(exchange),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

// True when everything, this exchange included, is on the server.
export async function fileChat(iso, exchange) {
  const queue = [...readPendingChats(), { iso, exchange }];
  const left = [];
  for (const item of queue) {
    if (left.length) {
      left.push(item);
      continue;
    }
    try {
      await postChat(item.iso, item.exchange);
    } catch {
      left.push(item);
    }
  }
  writePendingChats(left);
  return left.length === 0;
}

export async function fetchSheetCsv(url) {
  const res = await fetch("/api/leads/fetch", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ url }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
  return body.text;
}

export async function listBackups() {
  const res = await fetch("/api/backups");
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

/* Puts one snapshot back — see RESTORING in server/index.js. The caller
   reloads afterwards rather than trying to patch what is already on
   screen: everything on it was computed from the document being
   replaced. */
export async function restoreBackup(key, day) {
  const res = await fetch("/api/restore", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ key, day }),
  });
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new Error(body?.error || `HTTP ${res.status}`);
  return body;
}

/* -------------------------------------------------------------------------
   Download helpers (JSON backup + CSV export)
   ------------------------------------------------------------------------- */

export function downloadFile(filename, contents, mime) {
  const blob = new Blob([contents], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export function toCsv(header, rows) {
  const esc = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  return [header, ...rows].map((line) => line.map(esc).join(",")).join("\r\n");
}

/* -------------------------------------------------------------------------
   Meta

   The browser never sees the token — it asks the server whether a sync is
   possible, and asks it to do one. Both answers are safe to be in a network
   log, which is the point. Each funnel asks about its own ad account.
   ------------------------------------------------------------------------- */

export async function metaStatus() {
  try {
    const res = await fetch(at("/api/spend/meta"));
    if (!res.ok) return { configured: false };
    return await res.json();
  } catch {
    // An older server without the route, or no server at all. Not an error —
    // it just means the sheet is still the way spend arrives.
    return { configured: false };
  }
}

/* `full` re-reads the whole retained history rather than the fortnight the
   routine sync covers. The way back from a hole: the ordinary window only
   reaches back fourteen days, so a day lost before that is one it will never
   go looking for again. */
export async function pullMetaSpend({ full = false } = {}) {
  let res;
  try {
    res = await fetch(at(`/api/spend/meta${full ? "?full=1" : ""}`), { method: "POST" });
  } catch (err) {
    /* The request did not survive the wait. Marked apart from an answer the
       server actually gave, because the two mean opposite things: an HTTP
       error is the pull failing, while this is only OUR END giving up on it.
       The pull itself may well be finishing. See syncSpendFromMeta. */
    throw Object.assign(new Error(err?.message || "Load failed"), { transport: true });
  }
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    /* A GATEWAY giving up reads the same as our end giving up, and means the
       same thing: the pull may still be finishing behind it. Our own server
       always names the cause — a refused token, an unassigned account — so a
       502 with nothing in it did not come from us; it came from the proxy in
       front, which waited as long as it was willing to. */
    const gaveUp = !body?.error && (res.status === 502 || res.status === 503 || res.status === 504);
    const err = new Error(body?.error || `HTTP ${res.status}`);
    throw gaveUp ? Object.assign(err, { transport: true }) : err;
  }
  return body;
}
