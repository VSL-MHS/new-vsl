/* ==========================================================================
   AD FARMER — inside the VSL admin backend.

   Formerly a standalone server with its own database (Supabase) and its own
   password. Now an Express sub-app mounted by admin-backend/src/index.js at
   /af, so there is one server, one origin and one login:
     · storage  — adfarmer_docs / adfarmer_backups in the VSL database
                  (ADFARMER_DATABASE_URL may point a local dev copy elsewhere
                  so local work never writes production; unset = VSL DB)
     · auth     — the admin app's own bearer token (verifyVslToken), no
                  separate Ad Farmer password, no cookie session
     · leads + programme conversions for the main funnel come LIVE from the
       VSL leads table (vslLeadsDoc / vslConversionsDoc below) instead of a
       pasted Google Sheet.
   The rest is the standalone app's server, unchanged.

   Original notes —
   Persistence server.

   The library lives in a plain JSON file on disk (data/library.json) rather
   than in the browser, so it survives a cleared cache, a different browser or
   a machine restore. Writes are atomic (temp file + rename) and every write
   also refreshes a dated snapshot under data/backups/, pruned to the newest
   RETAIN_BACKUPS days. The browser keeps its own mirror in localStorage as a
   second copy, and Export/Import gives a third — this data is the only record
   of the ad numbering history, so it should never have a single point of
   failure.
   ========================================================================== */

import express from "express";
import zlib from "node:zlib";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import fssync from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { seedData, normalizeData } from "./lib/model.js";
import { adIdFor, adsCreatedFrom, budgetsFrom, daysAgo, factOf, fetchAccountTimezone, fetchAdPreview, fetchAdVideo, fetchHourlySpend, hourNow, isoOf, keepingWhatWasKnown, KEEP_DAYS, metaSettings, minuteNow, metaToken, shapeInsights, syncMetaSpend, TZ_ENV } from "./meta.js";
import { EMPTY_CHATS, appendExchange, chatDays, isDay, shiftDay } from "./lib/chatlog.js";
import { MAIN, docKey, emptyRegister, isFunnelId, normalizeFunnels } from "./lib/funnels.js";
import { createStore } from "./storage.js";
import { wrapRegisterStore } from "./register-store.js";
import { snapshotFigures, sheetFigures, adsDataFigures, resultsFigures, creativeFigures, dashboardFigures, insightsFigures, bumpFigures, railFigures, abtestFigures, ladderFigures, creativeTrackFigures, adTrackFigures, factsFigures, plannerFigures, adStatsFigures, splitsFigures, boardFigures, askFigures, askHelloFigures, tickerFigures, statusFollowFigures } from "./figures.js";
import { createQueue } from "./queue.js";
import { query as vslQuery } from "../db.js";
import { config as vslConfig } from "../config.js";
import { shapeRows } from "./lib/leads.js";
import { shapeConversionRows } from "./lib/conversions.js";
import { REG_VISIT_CTE } from "../lib/reg-visits.js";
import { guardAsyncRoutes } from "./guard.js";

// The squeeze pages — mycare (Tamil) and myjourney (English) .myhealthschool.in —
// hand every lead to the ₹199 consult VSL, so their leads ARE "199 - MHS" even
// though their host has no "consult" in it. Anchored to the host.
// The CRM's own rules (lib/funnel-rules.js, rebuild phase 0, 2026-11-26) — no private
// copies any more, so Ad Farmer's 199 funnel, test filter, conversion and its date
// are exactly the Analytics / Sales Board ones.
import { tierSql, notTestLp, convertedSql, PD_DATE_SQL } from "../lib/funnel-rules.js";
const IN_199 = (a) => tierSql("199", { col: `${a}funnel`, lp: `${a}landing_page_url` });
import { createSplits } from "./split.js";
import { staleWrite, wouldGutRegister } from "./revision.js";
import {
  COOKIE,
  SESSION_DAYS,
  createThrottle,
  dueForRenewal,
  loadSecret,
  makeToken,
  passwordMatches,
  readCookie,
  readToken,
  verifyToken,
  verifyVslToken,
} from "./auth.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..", "..");

/* The data directory is configurable so it can point at a mounted volume when
   this runs on a host — everything the app owns lives under it. */
const DATA_DIR = path.resolve(process.env.ADFARMER_DATA_DIR || path.join(ROOT, "adfarmer-data"));
// Set this and the app stores everything in Postgres instead of files —
// required on any host with an ephemeral filesystem, which includes Render.
// The VSL database. ADFARMER_DATABASE_URL exists only so a LOCAL dev copy can keep
// Ad Farmer's writes off production while the rest of local reads it.
const DATABASE_URL = process.env.ADFARMER_DATABASE_URL || process.env.DATABASE_URL || "";


/* ==========================================================================
   LEADS AND PROGRAMME SALES, STRAIGHT FROM THE CRM

   The standalone app pulled both from Google Sheets the CRM exported. Inside
   the CRM that round trip is pointless — and it lagged, and it broke (the
   3 October #VALUE! morning). For the main funnel the two documents are
   built here from the VSL tables on each request (cached for a minute), and
   then shaped by the app's OWN shapeRows / shapeConversionRows, so every
   screen receives exactly the row format it always has.

   Leads: the VSL ad funnel only (funnel='paid'); Pennovate's imported buyers
   and setter-added incoming calls are not Meta ad leads. Test rows excluded.
   Conversions: every programme sale the coaches recorded (LEAD_CONVERTED in
   routes/admin.js), dated by the coach's payment date — the same date every
   CRM conversion count uses.
   ========================================================================== */
const FROM_CRM = "Leads and programme sales come straight from the CRM now, so there is nothing to import here.";

// routes/admin.js PD_DATE_SQL: the coach-recorded payment date IS the conversion date.
const PD_DATE = PD_DATE_SQL('l.');
const IS_CONVERTED = convertedSql('l.');
// + test / preview checkouts (localhost, LAN IP, *.netlify.app) — Ad Farmer used to count them.
const NOT_TEST = `COALESCE(l.source,'') <> 'test' AND COALESCE(l.batch_code,'') <> 'TEST' AND ${notTestLp('l.landing_page_url')}`;

const LEAD_COLS = ["utmContent", "utmTerm", "utmCampaign", "orderStatus", "amount", "leadStatus",
  "consultation", "conversionDate", "date", "time", "month", "name", "duplicate", "person", "level", "paidAmount"];
const CONV_COLS = ["person", "date", "name", "coach", "setter", "source", "inLeads", "paidAmount", "in199"];
const mappingOf = (cols) => Object.fromEntries(cols.map((c, i) => [c, i]));
const phone10 = (p) => String(p || "").replace(/\D/g, "").slice(-10);

const crmCache = new Map(); // key → { at, doc }
const CRM_TTL = 60 * 1000;
async function cached(key, build) {
  const hit = crmCache.get(key);
  if (hit && Date.now() - hit.at < CRM_TTL) return hit.doc;
  const doc = await build();
  crmCache.set(key, { at: Date.now(), doc });
  return doc;
}

export async function vslLeadsDoc() {
  return cached("leads", async () => {
    /* ONE ROW PER VISIT, COUNTED THE WAY THE ADMIN'S ANALYTICS AND SALES BOARD COUNT THEM.

       This used to be one row per CHECKOUT (the `submissions` table, like the Animus leads sheet). A person who tries the
       checkout three times in ten minutes is three rows there and ONE visit in Analytics, so Opt-ins and Leads here read
       higher than Total Leads / Payment Success on the Analytics page for the same dates, and CPL and ROAS drifted with
       them. The rows now come from the Lead registry's visit rows (REG_VISIT_CTE, shared with routes/admin.js): checkouts
       less than an hour apart are one visit, a visit is paid when any of its checkouts was, and a lead with no checkout
       at all is still one row - so Opt-ins = Total Leads, Leads = Payment Success, Order created and Failed = the same
       cards on Analytics.

       Each row keeps what the visit itself carries (its date, utm and payment state). What the checkout does not have -
       whether the person was consulted, their sale, its level and amount - stays on the person's FIRST visit only, so a
       repeat visit adds an opt-in and never a second sale. */
    const { rows } = await vslQuery(
      `${REG_VISIT_CTE}
       SELECT r.phone, r.name AS name,
              to_char(r.registered_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI:SS') AS reg,
              COALESCE(NULLIF(r.utm_content, ''), NULLIF(split_part(r.source_detail, ' › ', 2), '')) AS utm_content,
              r.utm_term,
              COALESCE(NULLIF(r.utm_campaign, ''), NULLIF(split_part(r.source_detail, ' › ', 1), '')) AS utm_campaign,
              CASE WHEN COALESCE(r.paid, false) OR COALESCE(r.payment_status, '') = 'success' THEN 'payment_success'
                   WHEN NOT COALESCE(r.paid, false) AND COALESCE(r.payment_status, '') = 'failed' THEN 'payment_failed'
                   WHEN COALESCE(r.rzp_order_id, '') <> '' THEN 'order_created'
                   ELSE '' END AS order_status,
              -- Analytics' Tripwire is the ₹199 price x payment success, so a paid visit counts the front-end price here too
              -- (a handful of ₹50 / ₹1 test checkouts would otherwise make the two pages' Tripwire and ROAS differ by a hair).
              CASE WHEN COALESCE(r.paid, false) OR COALESCE(r.payment_status, '') = 'success' THEN 199 END AS amount,
              -- The sale travels with the person's FIRST visit, and only when the LEAD itself belongs to the 199 funnel (that is
              -- how Analytics decides whose sale it counts) - a visit can arrive through the 199 page for a lead whose own
              -- funnel is another one.
              (COALESCE(r.visit_no, 0) <= 1) AS first_checkout,
              (${IN_199('l.')}) AS lead_in_199,
              (l.hc_status = 'done') AS consulted,
              ${IS_CONVERTED} AS converted,
              CASE WHEN ${IS_CONVERTED} THEN to_char(${PD_DATE}, 'YYYY-MM-DD') END AS conv_date,
              -- The consult level a health coach picks for a converted lead, right
              -- beside the sale outcome in the same hc_data blob — see normalizeLevel
              -- in lib/leads.js for the "level 1"/"level 2" -> l1/l2 read.
              l.hc_data->>'level' AS level,
              -- What the coach typed as paid, same field (and the same cleanup —
              -- see revenueSql in routes/admin.js, which the Sales Board already
              -- trusts as real revenue) the Results page's Programme L1/L2 cards
              -- sum instead of pricing every conversion at the flat list rate.
              l.hc_data->>'paid_amount' AS paid_amount
         FROM lead_rows r
         JOIN leads l ON l.phone = r.phone
        WHERE ${IN_199('r.')}
          AND COALESCE(r.batch_code, '') <> 'TEST' AND COALESCE(r.source, '') <> 'test' AND ${notTestLp('r.landing_page_url')}
        ORDER BY r.registered_at, r.phone`);
    const body = rows.map((r) => {
      const first = r.first_checkout; // the consult, and what goes with it, is carried once per person
      const sale = first && r.lead_in_199; // ...and the sale only for a lead that belongs to this funnel
      return [
        r.utm_content || "", r.utm_term || "", r.utm_campaign || "", r.order_status,
        r.amount == null ? "" : String(r.amount),
        // A sale with no recorded payment date still counts — it rides on the lead's own date.
        sale && r.converted && !r.conv_date ? "Converted" : "",
        first && r.consulted ? "Yes" : "", sale ? r.conv_date || "" : "", r.reg || "", "", "", r.name || "", "", phone10(r.phone),
        sale ? r.level || "" : "", sale ? r.paid_amount || "" : "",
      ];
    });
    const year = new Date().getFullYear();
    return { rows: shapeRows([LEAD_COLS, ...body], mappingOf(LEAD_COLS), year), mapping: {}, importedAt: new Date().toISOString(), source: "crm", sheetUrl: "", year };
  });
}

/* ==========================================================================
   META SPEND, FROM THE ADMIN'S OWN META SYNC

   The admin backend already pulls Meta every 10 minutes (refreshMetaAdDaily
   in routes/admin.js → meta_ad_daily, meta_ads, meta_adsets). Ad Farmer used
   to pull the same account again on its own every quarter hour. For the main
   funnel it now reads that shared data instead and makes no Meta calls of its
   own for spend: the stored rows are dressed as the Graph answer they came
   from and run through this app's own shapeInsights / factOf / budgetsFrom,
   so every screen gets exactly the rows it always has.

   Scope: every campaign mapped in the admin's Meta Campaigns settings except
   Pennovate's (a different product). Days older than the shared table's
   history are kept from Ad Farmer's own saved spend document.
   ========================================================================== */
export async function vslSpendDoc(stored) {
  return cached("spend", async () => {
    let scope = [];
    let ids199 = [];
    try {
      const map = JSON.parse((await vslQuery(`SELECT value FROM settings WHERE key = 'meta_running_campaigns' AND funnel = 'paid'`)).rows[0]?.value || "{}");
      scope = [...new Set(Object.entries(map).filter(([k]) => k !== "pennovate").flatMap(([, ids]) => ids || []).filter(Boolean).map(String))];
      // The "199 - MHS" funnel's own campaigns (tierSql's '199'): what the Results page's ROAS is measured against.
      ids199 = [...new Set((Array.isArray(map["199"]) ? map["199"] : []).filter(Boolean).map(String))];
    } catch { scope = []; }
    // Columns added by the extended sync may not exist yet on a database whose
    // sync hasn't run the new code — read them as NULL ("not known") until then.
    const have = new Set((await vslQuery(
      `SELECT column_name FROM information_schema.columns WHERE table_name = 'meta_ad_daily'`)).rows.map((r) => r.column_name));
    const col = (c) => (have.has(c) ? c : `NULL AS ${c}`);
    const { rows: daily } = await vslQuery(
      `SELECT ad_id, to_char(day, 'YYYY-MM-DD') AS day, ad_name, adset_id, adset_name, campaign_id,
              spend, impressions, clicks, reach, link_clicks, landing_page_views, video_3s, video_thruplay,
              ${["video_views_3s", "video_p25", "video_p50", "video_p75", "video_p100", "conversations", "purchases", "purchase_value"].map(col).join(", ")},
              updated_at
         FROM meta_ad_daily
        WHERE campaign_id = ANY($1) AND day >= current_date - $2::int
        ORDER BY day`, [scope, KEEP_DAYS]);
    const { rows: adRows } = await vslQuery(`SELECT ad_id, data FROM meta_ads WHERE campaign_id = ANY($1)`, [scope]).catch(() => ({ rows: [] }));
    const { rows: setRows } = await vslQuery(`SELECT data FROM meta_adsets WHERE campaign_id = ANY($1)`, [scope]).catch(() => ({ rows: [] }));

    // Every ad (any day, not just the recent window) that sits in a 199 - MHS campaign.
    const ads199 = [...new Set([
      ...daily.filter((d) => ids199.includes(String(d.campaign_id))).map((d) => String(d.ad_id)),
      ...(await vslQuery(`SELECT ad_id FROM meta_ads WHERE campaign_id = ANY($1)`, [ids199]).catch(() => ({ rows: [] }))).rows.map((r) => String(r.ad_id)),
    ])];

    const facts = new Map(adRows.map((r) => [String(r.ad_id), factOf(r.data || {})]));
    const asArr = (v) => (v == null ? undefined : [{ action_type: "video_view", value: String(v) }]);
    // Each stored row dressed as the Graph insight it was saved from.
    const raw = daily.map((d) => ({
      ad_id: d.ad_id, ad_name: d.ad_name, adset_id: d.adset_id, adset_name: d.adset_name,
      spend: d.spend, impressions: d.impressions, clicks: d.clicks, reach: d.reach,
      inline_link_clicks: d.link_clicks,
      actions: [
        { action_type: "landing_page_view", value: String(d.landing_page_views ?? 0) },
        { action_type: "video_view", value: String(d.video_views_3s ?? 0) },
        { action_type: "omni_purchase", value: String(d.purchases ?? 0) },
        { action_type: "onsite_conversion.messaging_conversation_started_7d", value: String(d.conversations ?? 0) },
      ],
      action_values: d.purchase_value == null ? undefined : [{ action_type: "omni_purchase", value: String(d.purchase_value) }],
      video_play_actions: asArr(d.video_3s),
      video_thruplay_watched_actions: asArr(d.video_thruplay),
      video_p25_watched_actions: asArr(d.video_p25), video_p50_watched_actions: asArr(d.video_p50),
      video_p75_watched_actions: asArr(d.video_p75), video_p100_watched_actions: asArr(d.video_p100),
      date_start: d.day, date_stop: d.day,
    }));
    const unknown = new Map(daily.map((d) => [`${d.ad_id}|${d.day}`, d]));
    const fresh = shapeInsights(raw, facts).map((r) => {
      // A figure the shared table never held is "not known", never a nought.
      const d = unknown.get(`${r.adId}|${r.iso}`);
      if (!d) return r;
      return {
        ...r,
        videoViews3s: d.video_views_3s == null ? null : r.videoViews3s,
        conversations: d.conversations == null ? null : r.conversations,
        purchases: d.purchases == null ? null : r.purchases,
        purchaseValue: d.purchase_value == null ? null : r.purchaseValue,
      };
    });

    // No ad statuses in the shared tables yet (a database whose sync hasn't run
    // the extended code): keep each ad's last known delivery status from Ad
    // Farmer's own saved spend, so "Live only" and the Playbook still work.
    if (!facts.size) {
      const lastStatus = new Map();
      for (const r of stored?.rows || []) {
        if (r.adId && r.delivery && (!lastStatus.has(String(r.adId)) || r.iso >= lastStatus.get(String(r.adId)).iso)) {
          lastStatus.set(String(r.adId), { iso: r.iso, delivery: r.delivery });
        }
      }
      fresh.forEach((r) => { if (!r.delivery && lastStatus.has(String(r.adId))) r.delivery = lastStatus.get(String(r.adId)).delivery; });
    }

    // History the shared table doesn't reach back to stays as Ad Farmer saved it.
    const firstDay = daily[0]?.day || null;
    const older = firstDay ? (stored?.rows || []).filter((r) => r.iso && r.iso < firstDay) : stored?.rows || [];
    const rows = [...older, ...fresh];
    const last = daily.reduce((m, d) => (d.updated_at && (!m || d.updated_at > m) ? d.updated_at : m), null);

    return {
      mapping: {},
      ...(stored || {}),
      rows,
      ads199,
      importedAt: new Date().toISOString(),
      source: "meta",
      sheetUrl: "",
      currency: stored?.currency || "INR",
      ads: facts.size ? keepingWhatWasKnown(stored?.ads, adsCreatedFrom(facts)) : stored?.ads || {},
      adsets: setRows.length ? budgetsFrom(setRows.map((r) => r.data)) : stored?.adsets || {},
      adsetsAt: setRows.length ? new Date().toISOString() : stored?.adsetsAt || null,
      meta: {
        account: metaSettings().account || null,
        since: firstDay,
        until: daily.at(-1)?.day || null,
        backfill: false,
        timezone: "Asia/Kolkata",
        fetched: fresh.length,
        days: new Set(fresh.map((r) => r.iso)).size,
        statuses: facts.size,
        statusesFailed: facts.size ? null : "No ad statuses in the shared Meta sync yet.",
        at: last ? new Date(last).toISOString() : null,
        via: "VSL admin Meta sync (every 10 min)",
        fieldsMissing: null,
      },
    };
  });
}

export async function vslConversionsDoc() {
  return cached("conversions", async () => {
    const { rows } = await vslQuery(
      `SELECT l.phone, l.name, l.utm_source,
              to_char(COALESCE(${PD_DATE}, (l.registered_at AT TIME ZONE 'Asia/Kolkata')::date), 'YYYY-MM-DD') AS conv_date,
              hc.name AS coach, st.name AS setter,
              l.hc_data->>'paid_amount' AS paid_amount,
              -- The 199 - MHS funnel (tierSql's '199'): what the Results page's Programme boxes count.
              (${IN_199('l.')}) AS in199
         FROM leads l
         LEFT JOIN users hc ON hc.id = l.hc_user_id
         LEFT JOIN users st ON st.id = l.assigned_user_id
        WHERE ${IS_CONVERTED} AND COALESCE(l.funnel,'') <> 'pennovate' AND ${NOT_TEST}
        ORDER BY conv_date`);
    const body = rows.map((r) => [phone10(r.phone), r.conv_date || "", r.name || "", r.coach || "", r.setter || "", r.utm_source || "", "", r.paid_amount || "", r.in199 ? "Yes" : "No"]);
    const year = new Date().getFullYear();
    return { rows: shapeConversionRows([CONV_COLS, ...body], mappingOf(CONV_COLS), year), mapping: {}, importedAt: new Date().toISOString(), source: "crm", sheetUrl: "", year };
  });
}

export async function createAdfarmerApp({ canUse = null } = {}) {
await fs.mkdir(DATA_DIR, { recursive: true });

const throttle = createThrottle();

/* -------------------------------------------------------------------------
   Read / write — the backend is chosen by whether DATABASE_URL is set.
   ------------------------------------------------------------------------- */

/* A database that won't connect is fatal, but the raw driver error is a wall
   of stack trace in a deploy log. Each of these has exactly one cause and one
   fix, so say which. */
const CONNECT_HELP = [
  [/28P01|password authentication failed/i,
    "The database rejected the password.\n" +
    "Most often DATABASE_URL still contains Supabase's literal [YOUR-PASSWORD] placeholder — replace it, brackets and all."],
  [/ENOTFOUND|EAI_AGAIN/i,
    "The database host could not be resolved. Check the hostname in DATABASE_URL."],
  [/ENETUNREACH/i,
    "The database is unreachable. This is usually Supabase's direct (IPv6) endpoint —\n" +
    "use the Session pooler string instead (host ends in pooler.supabase.com, port 5432)."],
  [/ETIMEDOUT|ECONNREFUSED/i,
    "Timed out reaching the database. Check the host and port in DATABASE_URL."],
  [/does not exist/i,
    "That database or role does not exist. Check the user and database name in DATABASE_URL."],
];

let store;
try {
  store = await createStore({ dataDir: DATA_DIR, databaseUrl: DATABASE_URL });
  /* Rebuild phase 2a (2026-11-26): ADFARMER_REGISTER=tables keeps the register in the
     adf_* tables (row-by-row saves) while the API still speaks the same document.
     Unset = the document, exactly as before. See register-store.js. */
  if (process.env.ADFARMER_REGISTER === "tables") {
    store = wrapRegisterStore(store);
    console.log(`[adfarmer] register: ${store.registerMode === "tables" ? "adf_* tables" : "document (tables need postgres storage)"}`);
  }
} catch (err) {
  const hint = CONNECT_HELP.find(([re]) => re.test(err.code || "") || re.test(err.message || ""));
  console.error(`\n[adfarmer] could not open storage: ${err.message}`);
  if (hint) console.error(`\n${hint[1]}\n`);
  // Thrown, not process.exit: the admin backend mounts this in a try/catch
  // so an Ad Farmer storage problem can never take the admin API down.
  throw err;
}

/* After the store, because that is where it is kept: a host that gives back
   a fresh filesystem every cold start must not be able to lose it. */
const SECRET = await loadSecret(DATA_DIR, store);

async function readData(funnel = MAIN) {
  const key = docKey("library", funnel);
  const raw = await store.read(key);
  if (raw) return normalizeData(raw);
  /* First run anywhere — lay down the seed so the document always exists. A
     new funnel is a new account, so its register starts empty rather than as
     a copy of the main funnel's starter campaigns. */
  const seeded = funnel === MAIN ? seedData() : emptyRegister(seedData());
  await store.write(key, seeded, { snapshot: true });
  return seeded;
}

const readFunnels = async () => normalizeFunnels(await store.read("funnels"));

/* -------------------------------------------------------------------------
   Serialised writes — the client PUTs the whole document, so two overlapping
   saves must not interleave.
   ------------------------------------------------------------------------- */

let writeQueue = Promise.resolve();
function enqueueTask(fn) {
  const run = () => fn();
  writeQueue = writeQueue.then(run, run);
  return writeQueue;
}
function enqueueWrite(key, value, opts) {
  return enqueueTask(() => store.write(key, value, opts));
}

/* -------------------------------------------------------------------------
   Routes
   ------------------------------------------------------------------------- */

const app = express();
/* Before a single route is registered: a rejected async handler now reaches
   the error handler at the foot of this file instead of ending the process.
   See server/guard.js — a slow Supabase connection used to kill the server
   from inside GET /api/spend. */
guardAsyncRoutes(app);
// Behind a host's load balancer, so req.secure and req.ip reflect the client.
app.set("trust proxy", 1);
app.disable("x-powered-by");
app.use(express.json({ limit: "32mb" }));

app.use((_req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "same-origin");
  res.setHeader("X-Frame-Options", "DENY");
  next();
});

/* -------------------------------------------------------------------------
   Session

   With no password configured the app runs open — that is the local-only
   default, and the startup check above stops it ever reaching a public
   interface in that state.
   ------------------------------------------------------------------------- */

/* The admin app's bearer token is the only way in — see verifyVslToken. */
const authRequired = true;
const vslAuthOk = (req) =>
  verifyVslToken((req.headers.authorization || "").replace(/^Bearer\s+/i, ""), {
    adminToken: vslConfig.adminToken,
    staffSecret: vslConfig.staffTokenSecret,
  });

/* -------------------------------------------------------------------------
   THE ONE PUBLIC DOOR — a landing-page split's link (page tests).

   The destination of a live ad: the person arriving has clicked an ad and has
   no admin token, so it sits outside the /api auth gate below. It reads a
   small map of codes rather than anybody's register. Mounted at /af, so the
   public link is <admin origin>/af/go/CODE. See split.js.

   `store` is assigned when createAdfarmerApp() runs, after this module has
   been evaluated — so it is read through a getter, never captured here.
   ------------------------------------------------------------------------- */
const splits = createSplits({
  store: { read: (key) => store.read(key) },
  enqueueWrite,
  readData,
  readFunnels,
  // The VSL database, for the per-click journey log (guide_clicks).
  sql: vslQuery,
});
app.get("/go/:code", (req, res) => splits.handle(req, res));

/* The app's boot asks this first. Signed into the admin app → straight in, no
   Ad Farmer login screen (authRequired false hides it and its sign-out). */
app.get("/api/session", async (req, res, next) => {
  try {
    // Same answer as the /api gate below (rebuild phase 0): the admin app's check when given.
    const ok = canUse ? Boolean((await canUse((req.headers.authorization || "").replace(/^Bearer\s+/i, "")))?.ok) : vslAuthOk(req);
    return ok ? res.json({ authRequired: false, authed: true }) : res.json({ authRequired: true, authed: false });
  } catch (e) { return next(e); }
});

/* -------------------------------------------------------------------------
   The unattended pull

   The app syncs every quarter of an hour while a tab is open and looking at
   it, which is no help to the hours nobody is. This is the one door a
   scheduler may come through: a key in the URL rather than a session,
   because a cron has no browser and no cookie jar.

   It is shut unless ADFARMER_CRON_KEY is set. An endpoint that runs the
   account's syncs and is protected by nothing would be worse than no
   endpoint, so the absence of a key means the absence of the route, not a
   route that lets everyone in.

   What it refreshes is Meta: spend, ad statuses and ad set budgets, for
   every funnel with an ad account behind it. The LEADS still come from
   Google Sheets through the browser — the shaping for those lives in the
   client — so this keeps the money current, not the opt-ins.
   ------------------------------------------------------------------------- */

/* ONE META PULL AT A TIME, PER FUNNEL.

   Two ways in — the browser's own sync and the scheduler's — and until now
   neither knew the other existed. Both fire every fifteen minutes, so they
   line up: two full pulls of the same account at once, on an instance with
   half a gigabyte to its name, and the one that loses is a 502 from the
   proxy in front of it. Then both write the same document, and the slower
   one writes a window it read before the faster one had finished.

   A routine pull already running IS the pull the second caller wanted, so it
   waits for that one and is handed the same result. A FULL re-read is a
   different question — the whole retained history rather than the fortnight
   — so it queues behind rather than joining. */
const metaPulls = createQueue();

function syncSpendFor(funnel, { full = false } = {}) {
  const id = funnel?.id || MAIN;
  return metaPulls.run(
    id,
    async () => {
      const key = docKey("spend", id);
      const current = { ...EMPTY_SPEND, ...((await store.read(key)) || {}) };
      const next = await syncMetaSpend(current, { full, funnel });
      await enqueueWrite(key, next);
      return next;
    },
    // A full re-read is a different question, so it queues rather than joining.
    { join: !full }
  );
}

const CRON_KEY = (process.env.ADFARMER_CRON_KEY || "").trim();

app.all("/api/cron/sync", async (req, res) => {
  if (!CRON_KEY) return res.status(404).json({ error: "No scheduled sync is configured on this server." });
  // The same constant-time compare the password uses: a wrong key must not
  // say how wrong it was.
  const supplied = String(req.query.key ?? req.get("x-adfarmer-cron-key") ?? "");
  if (!passwordMatches(supplied, CRON_KEY)) return res.status(401).json({ error: "Not authorised" });

  /* ANSWERED AT ONCE, SYNCED AFTERWARDS.

     This held the connection open for the whole pull and the scheduler gave
     up on it: cron-job.org allows thirty seconds, and a Meta sync -- daily
     insights, then every ad a page at a time, then the budgets -- is
     comfortably longer than that on a good day. The run was recorded as a
     failure while the server went on and finished it, which is the worst of
     both: the work happened and the scheduler learnt nothing from it, and
     enough of those in a row switch the job off.

     So the answer is the receipt, not the result. What actually happened
     goes to the log, where a run nobody was waiting for belongs. */
  if (cronRunning) {
    return res.status(200).json({ ok: true, note: "a sync is already running; this ping was not needed" });
  }
  cronRunning = runScheduledSync().finally(() => {
    cronRunning = null;
  });
  return res.status(202).json({ ok: true, note: "sync started" });
});

/* One at a time. Two pings that overlap -- a slow pull and the next quarter
   hour arriving -- would race each other into the same documents, and the
   loser would write a window it had read before the winner finished. */
let cronRunning = null;

async function runScheduledSync() {
  const started = Date.now();
  const done = [];
  try {
    /* Every funnel that has an ad account, the main one included. They are
       separate accounts and are never totalled together, so they are pulled
       one at a time and reported one at a time. */
    const { funnels } = await readFunnels();
    // The main funnel is the admin backend's Meta sync's job now (vslSpendDoc).
    const all = funnels.filter((f) => f.id !== MAIN);
    for (const funnel of all) {
      if (!metaSettings(funnel).configured) continue;
      try {
        // Joins a pull the browser already started rather than racing it.
        const next = await syncSpendFor(funnel);
        done.push({ funnel: funnel.id, rows: next.rows.length, days: next.meta?.days ?? null, until: next.meta?.until ?? null });
      } catch (err) {
        // One funnel failing must not stop the rest.
        console.error(`[adfarmer] scheduled sync failed for ${funnel.id}:`, err.message);
        done.push({ funnel: funnel.id, error: String(err.message || err) });
      }
    }
    const failed = done.filter((d) => d.error).length;
    /* The log is where the result of this lives now, so it says enough to
       act on without the document in front of you. */
    const said = done
      .map((d) => (d.error ? `${d.funnel}: ${d.error}` : `${d.funnel}: ${d.rows} rows to ${d.until}`))
      .join(" · ");
    console.log(
      `[adfarmer] scheduled sync: ${done.length - failed} of ${done.length} in ${Date.now() - started}ms${said ? ` — ${said}` : ""}`
    );
  } catch (err) {
    console.error("[adfarmer] scheduled sync:", err);
  }
  return done;
}

/* HOW FAR AWAY THE DATABASE IS, IN MILLISECONDS.

   Every page load reads three documents, and two of them are megabytes. If
   that is slow there are two quite different reasons — the round trip to
   the database, which is distance and cannot be argued with, or the size of
   what is being sent — and from a browser they look identical.

   This times a query that returns one number, so it is the round trip and
   nothing else. It reads no data and needs no session, which is what makes
   it usable for answering the question from outside. `?db=0` skips it, so a
   health check meant for the deploy does not depend on the database being
   up. */
app.get("/api/health", async (req, res) => {
  const out = { ok: true, storage: store.kind };
  if (req.query.db !== "0" && store.kind === "postgres") {
    const at = Date.now();
    try {
      await store.ping();
      out.dbMs = Date.now() - at;
    } catch (err) {
      out.dbMs = Date.now() - at;
      out.dbError = String(err.message || err);
    }
  }
  res.json(out);
});

/* Everything else under /api is the user's data.

   A session still in use is renewed as it passes halfway, so somebody who
   opens this every morning is never signed out for having done so. */
app.use("/api", async (req, res, next) => {
  // Inside the VSL admin (rebuild phase 0, 2026-11-26): the admin app decides —
  // super admin, or a manager / admin-role user with an Ad Farmer page ticked.
  // Standalone (no canUse given) keeps the old token-only check.
  if (canUse) {
    try {
      const a = await canUse((req.headers.authorization || "").replace(/^Bearer\s+/i, ""));
      if (a && a.ok) { req.afUser = a; return next(); }
      return res.status(a && a.status === 403 ? 403 : 401)
        .json({ error: a && a.status === 403 ? "Ad Farmer is not ticked for your account in All Controls." : "Not signed in" });
    } catch (e) { return next(e); }
  }
  if (vslAuthOk(req)) return next();
  return res.status(401).json({ error: "Not signed in" });
});


/* -------------------------------------------------------------------------
   Funnels — each one its own account

   Every request below names the funnel it is about (?funnel=…), or none for
   the main funnel, and reads and writes only that funnel's documents: its
   register, leads, spend, programme sales, chats and Meta ad account. A
   funnel that is not in the list cannot be named, so no request can create a
   document by making one up. See src/lib/funnels.js.
   ------------------------------------------------------------------------- */

const withMeta = (funnels) => funnels.map((f) => ({ ...f, meta: metaSettings(f) }));

app.get("/api/funnels", async (_req, res) => {
  try {
    res.json({ funnels: withMeta((await readFunnels()).funnels) });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "read failed" });
  }
});

/* The list, saved whole. A funnel keeps its id for good — its documents are
   stored under it — and one dropped from the list is only hidden: its data
   stays where it is on the server. */
app.put("/api/funnels", async (req, res) => {
  try {
    const next = normalizeFunnels(req.body);
    await enqueueWrite("funnels", next);
    res.json({ funnels: withMeta(next.funnels) });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "write failed" });
  }
});

app.use("/api", async (req, res, next) => {
  const asked = String(req.query.funnel || "");
  if (!asked || asked === MAIN) {
    req.funnel = { id: MAIN };
    return next();
  }
  if (!isFunnelId(asked)) return res.status(400).json({ error: "Not a funnel." });
  try {
    const found = (await readFunnels()).funnels.find((f) => f.id === asked);
    if (!found) return res.status(404).json({ error: "No such funnel." });
    req.funnel = found;
    return next();
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: "read failed" });
  }
});

// This request's funnel's copy of a document.
const keyFor = (req, base) => docKey(base, req.funnel?.id);

/* ==========================================================================
   THE BIG DOCUMENTS GO OVER THE WIRE ONCE, AND SMALL

   The register, the opt-ins and the spend are the whole of this app, and the
   browser asks for all three on every load and the spend again on every
   sync. At about 390 bytes a row that is three megabytes an open and one a
   quarter of an hour, sent as raw JSON with no encoding at all -- which is
   how five gigabytes of free bandwidth went in a month, and the service with
   it.

   Two things, in the order they save the most:

   NOT SENDING IT AT ALL. Each document is stamped with a hash of itself. A
   browser that already has that version says so and is answered with 304 and
   an empty body -- a couple of hundred bytes instead of two megabytes, which
   is most syncs, because the opt-ins do not change between two requests a
   minute apart.

   AND SENDING IT COMPRESSED when it HAS changed. Rows of JSON are the most
   compressible thing there is; this is eight or nine tenths off.
   ========================================================================== */
/* Compressed, whoever is asking and whatever they asked with. Split out of
   sendDoc because a sync POSTs and is answered with the whole spend
   document -- the same megabyte, every quarter of an hour -- and that
   answer is not cacheable, so it gets the compression without the ETag. */
function writeJson(req, res, body) {
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Vary", "Accept-Encoding");
  // Below a kilobyte the header costs more than the saving.
  if (body.length > 1024 && String(req.headers["accept-encoding"] || "").includes("gzip")) {
    const packed = zlib.gzipSync(body);
    res.setHeader("Content-Encoding", "gzip");
    res.setHeader("Content-Length", String(packed.length));
    return res.end(packed);
  }
  return res.end(body);
}

function sendDoc(req, res, value) {
  const body = JSON.stringify(value);
  const tag = `W/"${crypto.createHash("sha1").update(body).digest("base64url")}"`;

  res.setHeader("ETag", tag);
  /* "no-cache" does not mean do not store it -- it means store it and ask
     before using it. That ask is what makes the 304 above possible; without
     it the browser has nothing to revalidate and downloads the lot. */
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Vary", "Accept-Encoding");

  const known = req.headers["if-none-match"];
  if (known && known.split(",").some((t) => t.trim() === tag)) return res.status(304).end();

  return writeJson(req, res, body);
}

app.get("/api/data", async (req, res) => {
  try {
    sendDoc(req, res, await readData(req.funnel.id));
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "read failed" });
  }
});

app.put("/api/data", async (req, res) => {
  try {
    const held = await store.read(keyFor(req, "library"));
    const stale = staleWrite(held, req.body);
    if (stale) return res.status(409).json({ error: stale, stale: true, rev: held.rev });
    const next = normalizeData(req.body);
    const gutted = wouldGutRegister(held, next);
    if (gutted && String(req.query?.force || "") !== "1") {
      return res.status(409).json({ error: gutted, kept: true });
    }
    next.rev = (Number.isInteger(held?.rev) ? held.rev : 0) + 1;
    await enqueueWrite(keyFor(req, "library"), next, { snapshot: true });
    res.json({ ok: true, savedAt: new Date().toISOString(), rev: next.rev });
    /* And the redirect is told what the page tests now say — a new split, a
       weight moved, one paused. After the answer, so a save can never fail
       for it. */
    splits.publish(req.funnel.id, next).catch((err) => console.error("[adfarmer] split map not published", err.message));
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "write failed" });
  }
});

/* FIGURES WORKED OUT ON THE SERVER (rebuild phase 2b, 2026-11-26) — see figures.js.
   The same code the browser runs, over the same three documents, so the page can ask
   for the answer instead of downloading megabytes to work it out. Same login gate
   and funnel picker as everything else under /api. */
async function figureDocs(req) {
  const id = req.funnel.id;
  const data = await readData(id);
  const leads = id === MAIN ? await vslLeadsDoc() : { ...EMPTY_LEADS, ...((await store.read(keyFor(req, "leads"))) || {}) };
  const stored = await store.read(keyFor(req, "spend"));
  const spend = id === MAIN ? await vslSpendDoc(stored) : { ...EMPTY_SPEND, ...(stored || {}) };
  const conversions = id === MAIN ? await vslConversionsDoc() : { ...EMPTY_CONVERSIONS, ...((await store.read(keyFor(req, "conversions"))) || {}) };
  return { data, leads, spend, conversions };
}
const isoParam = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || "")) ? String(v) : "");
app.get("/api/figures/snapshot", async (req, res) => {
  try {
    const out = snapshotFigures(await figureDocs(req), { from: isoParam(req.query.from), to: isoParam(req.query.to) });
    res.setHeader("Cache-Control", "no-store");
    writeJson(req, res, JSON.stringify(out));
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "figures failed" });
  }
});

// Ads Data tab (phase 3): dated figures, lifetime scores, last sale, streaks, merged creatives.
app.get("/api/figures/adsdata", async (req, res) => {
  try {
    const out = adsDataFigures(await figureDocs(req), { from: isoParam(req.query.from), to: isoParam(req.query.to) });
    res.setHeader("Cache-Control", "no-store");
    writeJson(req, res, JSON.stringify(out));
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "figures failed" });
  }
});

// Results tab (phase 3): the tree, header figures, panels and opt-in rows.
app.get("/api/figures/results", async (req, res) => {
  try {
    const out = resultsFigures(await figureDocs(req), { from: isoParam(req.query.from), to: isoParam(req.query.to) });
    res.setHeader("Cache-Control", "no-store");
    writeJson(req, res, JSON.stringify(out));
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "figures failed" });
  }
});

// Insights tab (phase 3): the page model at the viewer's minute, the run-in lines, the side panel.
const figureRoute = (path, build, opts) => app.get(path, async (req, res) => {
  try {
    const out = build(await figureDocs(req), opts(req.query || {}));
    res.setHeader("Cache-Control", "no-store");
    writeJson(req, res, JSON.stringify(out));
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "figures failed" });
  }
});
const pick = (v, list, dflt) => (list.includes(String(v)) ? String(v) : dflt);
const bool = (v, dflt) => (v == null || v === "" ? dflt : v === "1" || v === "true");
figureRoute("/api/figures/insights", insightsFigures, (q) => ({
  minute: Math.max(0, Math.min(1439, Number.parseInt(q.minute, 10) || 0)),
  against: pick(q.against, ["weekday", "7", "14"], "weekday"),
  compare: pick(q.compare, ["3v7", "7v7", "7v14"], "3v7"),
  liveOnly: bool(q.live, true),
  gridSpan: Number(pick(q.grid, ["7", "14", "30"], "14")),
  parts: pick(q.parts, ["all", "model"], "all"),
}));
figureRoute("/api/figures/bump", bumpFigures, (q) => ({
  days: Number(pick(q.days, ["7", "14", "30"], "14")),
  level: pick(q.level, ["ad", "adset", "creative"], "ad"),
  measure: String(q.measure || "paid").replace(/[^a-zA-Z]/g, "") || "paid",
  end: pick(q.end, ["top", "bottom"], "top"),
  liveOnly: bool(q.live, true),
}));
// Playbook (phase 3): the ladder (the page sends this browser's price rules), the trackers.
const rulesParam = (v) => {
  try {
    const o = JSON.parse(String(v || "{}"));
    const clean = (r) => Object.fromEntries(Object.entries(r && typeof r === "object" ? r : {}).filter(([k, n]) => /^[a-zA-Z]{1,40}$/.test(k) && Number.isFinite(Number(n))).map(([k, n]) => [k, Number(n)]));
    return { video: clean(o.video), image: clean(o.image) };
  } catch { return {}; }
};
figureRoute("/api/figures/ladder", ladderFigures, (q) => ({ from: isoParam(q.from), to: isoParam(q.to), rules: rulesParam(q.rules) }));
figureRoute("/api/figures/track", creativeTrackFigures, (q) => ({ number: String(q.number || "").slice(0, 40) }));
figureRoute("/api/figures/facts", factsFigures, () => ({}));
// Budget (phase 3): each set's recent days + per-set score / ever ran.
figureRoute("/api/figures/planner", plannerFigures, () => ({}));
// UTM Library (phase 3): each ad's all-time opt-ins / leads. Page Tests: every test's result (needs the click tally).
figureRoute("/api/figures/adstats", adStatsFigures, () => ({}));
// Marketing Board (phase 3): every ad and every ad set over the dates.
// Ask bot + ticker strip (phase 3).
figureRoute("/api/figures/ask", askFigures, (q) => {
  let last = null;
  try { last = q.last ? JSON.parse(String(q.last).slice(0, 4000)) : null; } catch { last = null; }
  return { q: String(q.q || "").slice(0, 500), last };
});
figureRoute("/api/figures/askhello", askHelloFigures, () => ({}));
figureRoute("/api/figures/ticker", tickerFigures, () => ({}));
// Phase 4: the status follow the old shell ran in the browser — worked out here, applied by the page.
figureRoute("/api/figures/statusfollow", statusFollowFigures, () => ({}));
figureRoute("/api/figures/board", boardFigures, (q) => ({ from: isoParam(q.from), to: isoParam(q.to) }));
app.get("/api/figures/splits", async (req, res) => {
  try {
    const docs = await figureDocs(req);
    docs.clicks = await splits.tallyFor(req.funnel.id);
    res.setHeader("Cache-Control", "no-store");
    writeJson(req, res, JSON.stringify(splitsFigures(docs)));
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "figures failed" });
  }
});
figureRoute("/api/figures/adtrack", adTrackFigures, (q) => ({ rangeKey: String(q.range || "15").replace(/[^a-z0-9]/gi, "").slice(0, 10) || "15" }));
figureRoute("/api/figures/rail", railFigures, (q) => ({
  kind: pick(q.kind, ["ad", "adset", "day"], "ad"),
  code: String(q.code || "").slice(0, 40),
  iso: isoParam(q.iso),
  days: Number(pick(q.days, ["7", "14", "30"], "14")),
}));

// A/B Testing tab (phase 3): one page test over the dates — needs the redirect's click tally too.
app.get("/api/figures/abtest", async (req, res) => {
  try {
    const docs = await figureDocs(req);
    docs.clicks = await splits.tallyFor(req.funnel.id);
    const out = abtestFigures(docs, { from: isoParam(req.query.from), to: isoParam(req.query.to), code: String(req.query.code || "").slice(0, 40) });
    res.setHeader("Cache-Control", "no-store");
    writeJson(req, res, JSON.stringify(out));
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "figures failed" });
  }
});

// Dashboard tab (phase 3): the cockpit snapshot + Playbook lane counts and their ads.
app.get("/api/figures/dashboard", async (req, res) => {
  try {
    const out = dashboardFigures(await figureDocs(req), { from: isoParam(req.query.from), to: isoParam(req.query.to) });
    res.setHeader("Cache-Control", "no-store");
    writeJson(req, res, JSON.stringify(out));
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "figures failed" });
  }
});

// Creative tab (phase 3): creative rows over the dates, code + testimonial rollups.
app.get("/api/figures/creative", async (req, res) => {
  try {
    const out = creativeFigures(await figureDocs(req), { from: isoParam(req.query.from), to: isoParam(req.query.to) });
    res.setHeader("Cache-Control", "no-store");
    writeJson(req, res, JSON.stringify(out));
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "figures failed" });
  }
});

// Sheet tab (phase 3): only the register is needed.
app.get("/api/figures/sheet", async (req, res) => {
  try {
    res.setHeader("Cache-Control", "no-store");
    writeJson(req, res, JSON.stringify(sheetFigures({ data: await readData(req.funnel.id) })));
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "figures failed" });
  }
});

/* The clicks the redirect has counted — the half of a page test no sheet can
   report: a click that never became an opt-in. Read from the server's own
   copy, so clicks from the last few seconds are in it too. */
app.get("/api/splits/clicks", async (req, res) => {
  try {
    res.json(await splits.tallyFor(req.funnel.id));
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "read failed" });
  }
});

/* Which funnel each live code belongs to. /go/SP1 carries no funnel, so a code
   belongs to exactly one register — the first that claimed it. Codes and
   owners only. */
app.get("/api/splits/owners", async (req, res) => {
  try {
    const live = await splits.readLive();
    const owners = {};
    for (const [code, row] of Object.entries(live?.codes || {})) owners[code] = row?.funnel || "";
    res.json({ owners });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "read failed" });
  }
});

/* -------------------------------------------------------------------------
   Leads — kept in their own file. Thousands of lead rows would bloat the
   library document, and the library is the part that must stay small and
   hand-readable.
   ------------------------------------------------------------------------- */

const EMPTY_LEADS = { rows: [], mapping: {}, importedAt: null, source: "", sheetUrl: "", year: null };


/* AN IMPORT THAT CARRIES NOTHING MUST NOT REPLACE ONE THAT CARRIES
   EVERYTHING.

   On 3 October the leads sheet's MONTH column broke — a formula gave way
   and every one of its 3,338 rows came back as "#VALUE!,30,12:00:00 am"
   with every other column empty. The sync did exactly as it was told:
   fetched them, and replaced 3,338 good rows with 3,338 useless ones. For
   the next twelve minutes every screen in the app read nought leads,
   nought sales, and the ladder went on judging ads against it.

   Nothing was lost — the rows live in the sheet — but nothing in here
   noticed either, and that is the part worth fixing. A row with no date
   cannot be counted, placed in a window or attributed to an ad; a document
   of nothing but those is not data arriving, it is data leaving.

   So a write that would take the last usable row away is refused, and says
   what it saw. `force` is the way past it, for the day somebody really does
   mean to empty the thing. */
const usableRows = (doc) => (doc?.rows || []).filter((r) => r && r.iso).length;

/* HOW MUCH OF ITSELF AN IMPORT MAY THROW AWAY.

   Nothing at all is the loud failure and it is caught above. The quiet one
   is an import that arrives looking perfectly well and is simply SHORT: a
   filter left on in the sheet, a QUERY whose range slipped, half a tab.
   Every row it carries has a date, so nothing above it objects, and the
   other five thousand are gone without a word.

   Half is the line. A sheet does not lose half its history in the ordinary
   course of a morning; rows age out of it a handful at a time. Under half
   is a sheet that has stopped being itself, and it is worth one sentence
   before it replaces what is here. */
const KEEPS_AT_LEAST = 0.5;

/* A COLUMN CAN GO WITHOUT TAKING A SINGLE ROW WITH IT.

   The row-count check above only catches an import that shrinks. One that
   keeps every row but loses the PERSON KEY column (the phone every sale is
   matched on) passes it clean — every row still has a date — while quietly
   zeroing out sales attribution on every screen that reads this document.
   So that column is watched too, on the same write. */
const keyedRows = (doc) => (doc?.rows || []).filter((r) => r && r.person).length;

async function wouldLose(req, key, body) {
  if (String(req.query?.force || "") === "1") return null;
  const have = await store.read(keyFor(req, key));
  const held = usableRows(have);
  if (!held) return null;
  const coming = usableRows(body);
  if (!coming) {
    const n = (body?.rows || []).length;
    return n
      ? `${n} row${n === 1 ? "" : "s"} came back and not one of them has a date — the sheet is returning errors or empty cells. The ${held} rows already here were kept.`
      : `Nothing came back at all. The ${held} rows already here were kept.`;
  }
  if (coming < held * KEEPS_AT_LEAST) {
    return `${coming} rows came back where ${held} are already here — less than half. That is a sheet that has lost something, not a few rows ageing out, so the ${held} were kept.`;
  }
  const keyedHeld = keyedRows(have);
  if (keyedHeld && !keyedRows(body)) {
    return `${coming} rows came back and not one of them carries a person key, where ${keyedHeld} do now. A column has gone from the sheet, not the rows — the ${held} rows already here were kept.`;
  }
  return null;
}

app.get("/api/leads", async (req, res) => {
  if (req.funnel.id === MAIN) return sendDoc(req, res, await vslLeadsDoc());
  sendDoc(req, res, { ...EMPTY_LEADS, ...((await store.read(keyFor(req, "leads"))) || {}) });
});

app.put("/api/leads", async (req, res) => {
  if (req.funnel.id === MAIN) return res.status(409).json({ error: FROM_CRM, kept: true, crm: true });
  try {
    const body = { ...EMPTY_LEADS, ...(req.body || {}) };
    const wipe = await wouldLose(req, "leads", body);
    if (wipe) return res.status(409).json({ error: wipe, kept: true });
    /* SNAPSHOTTED, like the library and for the same reason. The register
       had thirty days of backups behind it and the leads had none, which
       is why 3 October had nothing to fall back on. */
    await enqueueWrite(keyFor(req, "leads"), body, { snapshot: true });
    res.json({ ok: true, rows: body.rows.length });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "write failed" });
  }
});

/* Ad spend + delivery from the Ads Manager export. Its own file for the same
   reason as leads: re-importable, and it must not bloat the library. */

const EMPTY_SPEND = { rows: [], mapping: {}, importedAt: null, source: "", currency: "INR" };

app.get("/api/spend", async (req, res) => {
  if (req.funnel.id === MAIN) return sendDoc(req, res, await vslSpendDoc(await store.read(keyFor(req, "spend"))));
  sendDoc(req, res, { ...EMPTY_SPEND, ...((await store.read(keyFor(req, "spend"))) || {}) });
});

app.put("/api/spend", async (req, res) => {
  if (req.funnel.id === MAIN) {
    return res.status(409).json({ error: "Spend comes from the admin's Meta sync now, so there is nothing to import here.", kept: true, crm: true });
  }
  try {
    const body = { ...EMPTY_SPEND, ...(req.body || {}) };
    await enqueueWrite(keyFor(req, "spend"), body, { snapshot: true });
    res.json({ ok: true, rows: body.rows.length });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "write failed" });
  }
});

/* The ₹29,000 programme sales, read from the payments tab rather than
   inferred from the leads that happen to match one. Its own document because
   most of what it holds joins to no lead at all — a person who rang from a
   different number still paid, and that fact has nowhere else to live. */

const EMPTY_CONVERSIONS = { rows: [], mapping: {}, importedAt: null, source: "", sheetUrl: "", year: null };

app.get("/api/conversions", async (req, res) => {
  if (req.funnel.id === MAIN) return sendDoc(req, res, await vslConversionsDoc());
  sendDoc(req, res, { ...EMPTY_CONVERSIONS, ...((await store.read(keyFor(req, "conversions"))) || {}) });
});

app.put("/api/conversions", async (req, res) => {
  if (req.funnel.id === MAIN) return res.status(409).json({ error: FROM_CRM, kept: true, crm: true });
  try {
    const body = { ...EMPTY_CONVERSIONS, ...(req.body || {}) };
    const wipe = await wouldLose(req, "conversions", body);
    if (wipe) return res.status(409).json({ error: wipe, kept: true });
    await enqueueWrite(keyFor(req, "conversions"), body, { snapshot: true });
    res.json({ ok: true, rows: body.rows.length });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "write failed" });
  }
});

/* -------------------------------------------------------------------------
   The bot's conversations, filed by day

   Appended one exchange at a time rather than PUT whole, so the bubble on one
   screen and the rail on another cannot overwrite each other's questions.
   The read and the write happen inside the same queued step for the same
   reason. See src/lib/chatlog.js.
   ------------------------------------------------------------------------- */

const serverDay = () => new Date().toISOString().slice(0, 10);

app.get("/api/chats", async (req, res) => {
  try {
    res.json({ days: chatDays((await store.read(keyFor(req, "chats"))) || EMPTY_CHATS) });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "read failed" });
  }
});

app.get("/api/chats/:iso", async (req, res) => {
  const { iso } = req.params;
  if (!isDay(iso)) return res.status(400).json({ error: "A day is written YYYY-MM-DD." });
  try {
    const doc = (await store.read(keyFor(req, "chats"))) || EMPTY_CHATS;
    return res.json({ iso, exchanges: doc.days?.[iso] || [] });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: "read failed" });
  }
});

app.post("/api/chats/:iso", async (req, res) => {
  const { iso } = req.params;
  // The browser's day, which can run a day ahead of the server's UTC — never more.
  if (!isDay(iso) || iso > shiftDay(serverDay(), 1)) return res.status(400).json({ error: "Not a day a chat can be filed under." });
  try {
    let count = 0;
    await enqueueTask(async () => {
      const doc = (await store.read(keyFor(req, "chats"))) || EMPTY_CHATS;
      const next = appendExchange(doc, iso, req.body || {}, { today: serverDay() });
      count = next.days[iso]?.length || 0;
      await store.write(keyFor(req, "chats"), next);
    });
    return res.json({ ok: true, count });
  } catch (err) {
    console.error(err);
    return res.status(400).json({ error: String(err.message || err) });
  }
});

/* -------------------------------------------------------------------------
   Meta

   The credential lives here and only here, which is the whole reason these
   two routes exist rather than the browser calling Graph directly. Status
   says whether a sync is possible; the sync itself reads /insights, writes
   the spend document and returns it.
   ------------------------------------------------------------------------- */

app.get("/api/spend/meta", (req, res) => {
  // Deliberately no token, not even a masked one. Nothing here is a secret.
  res.json(metaSettings(req.funnel));
});

/* Spend by the hour, yesterday against today — for the Insights page. Kept for five
   minutes per funnel: Meta counts every call against the ad account, and the chart does
   not change faster than that. */
const hourlyCache = new Map();
const zoneCache = new Map();
// The ad account's own timezone, asked of Meta once a day per account.
async function accountZone(token, account) {
  const kept = zoneCache.get(account);
  if (kept && Date.now() - kept.at < 24 * 3600 * 1000) return kept.tz;
  try {
    const tz = await fetchAccountTimezone({ token, account });
    zoneCache.set(account, { at: Date.now(), tz });
    return tz;
  } catch {
    return kept?.tz || null;
  }
}
const HOURLY_TTL = 5 * 60 * 1000;

app.get("/api/spend/hourly", async (req, res) => {
  /* WHICH TOKEN AND WHICH ACCOUNTS. The main funnel is read the way the admin backend's own Meta
     sync reads it — META_ACCESS_TOKEN or META_SYSTEM_ACCESS_TOKEN, and every account in
     META_CAMPAIGN_AD_ACCOUNTS (or the one in META_AD_ACCOUNT_ID) — so a server that is set up
     for the spend figures is set up for this too. Another funnel uses its own account and token. */
  const settings = metaSettings(req.funnel);
  const isMain = !req.funnel?.id || req.funnel.id === MAIN;
  const token = isMain ? process.env.META_ACCESS_TOKEN || process.env.META_SYSTEM_ACCESS_TOKEN || "" : metaToken(req.funnel);
  const accounts = isMain
    ? String(process.env.META_CAMPAIGN_AD_ACCOUNTS || process.env.META_AD_ACCOUNT_ID || "")
        .split(",")
        .map((a) => a.trim().replace(/^act_/, ""))
        .filter(Boolean)
    : [settings.account].filter(Boolean);
  if (!token || !accounts.length) {
    return res.status(409).json({ error: "Meta is not connected for this funnel, so there is no hourly spend to show." });
  }
  /* THE CAMPAIGNS THE DASHBOARDS COUNT. Account-level hours include every campaign on the account (and every
     account in META_CAMPAIGN_AD_ACCOUNTS), so on production the chart summed to about five times the day's spend
     the Marketing dashboard shows. The main funnel reads the campaigns picked in Settings, the same list this
     app's own spend figures use (Pennovate is a different product and is left out); with none picked it falls
     back to the whole account as before. */
  let campaignIds = [];
  if (isMain) {
    try {
      const map = JSON.parse((await vslQuery(`SELECT value FROM settings WHERE key = 'meta_running_campaigns' AND funnel = 'paid'`)).rows[0]?.value || "{}");
      campaignIds = [...new Set(Object.entries(map).filter(([k]) => k !== "pennovate").flatMap(([, ids]) => ids || []).filter(Boolean).map(String))];
    } catch { campaignIds = []; }
  }
  const key = `${req.funnel?.id || MAIN}|${campaignIds.slice().sort().join(",")}`;
  const kept = hourlyCache.get(key);
  if (kept && Date.now() - kept.at < HOURLY_TTL) return res.json(kept.body);
  try {
    const now = new Date();
    /* THE ACCOUNT'S CLOCK, NOT THE SERVER'S. A host in UTC is five and a half hours behind an Indian ad
       account: at 7:40pm there it is 2:10pm here, so "now" stopped at 2pm and nothing after it was
       ever shown. Meta cuts these hours on the ad account's own clock, so that clock is the one
       "now" is read on: the zone Meta reports for the account (kept for a day), then the pinned
       ADFARMER_TZ if Meta cannot be asked, then India's own, since that is where this account lives. */
    const tz = (await accountZone(token, accounts[0])) || TZ_ENV || "Asia/Kolkata";
    const today = isoOf(now, tz);
    const yesterday = daysAgo(1, now, tz);
    const rows = (await Promise.all(accounts.map((account) => fetchHourlySpend({ token, account, since: yesterday, until: today, campaignIds })))).flat();
    const blank = () => Array.from({ length: 24 }, () => 0);
    const hours = { yesterday: blank(), today: blank() };
    rows.forEach((r) => {
      if (r.date === today) hours.today[r.hour] += r.spend;
      else if (r.date === yesterday) hours.yesterday[r.hour] += r.spend;
    });
    /* The hour AND the minute of one moment, taken here with the figures. The page used to read the
       hour from this answer (kept five minutes) and the minute from the browser's clock, so just after
       an hour turned the two disagreed and the chart drew "now" in the wrong place. */
    const body = { today, yesterday, nowHour: hourNow(now, tz), nowMinute: minuteNow(now, tz), tz, asOf: now.toISOString(), ...hours };
    hourlyCache.set(key, { at: Date.now(), body });
    return res.json(body);
  } catch (err) {
    console.error("[meta hourly]", err);
    return res.status(502).json({ error: String(err.message || err) });
  }
});

app.post("/api/spend/meta", async (req, res) => {
  // Main funnel: the admin backend's Meta sync already pulled it — just re-read.
  if (req.funnel.id === MAIN) {
    crmCache.delete("spend");
    return writeJson(req, res, JSON.stringify(await vslSpendDoc(await store.read(keyFor(req, "spend")))));
  }
  if (!metaSettings(req.funnel).configured) {
    return res.status(409).json({
      error:
        req.funnel.id === MAIN
          ? "META_ACCESS_TOKEN and META_AD_ACCOUNT_ID are not set on this server."
          : "This funnel has no Meta ad account connected — add its ad account ID in Manage funnels.",
    });
  }
  try {
    /* ?full=1 re-reads the whole retained history instead of the fortnight
       the routine sync covers. See syncMetaSpend. Through syncSpendFor, so
       this and the scheduled run cannot pull the same account at once. */
    const next = await syncSpendFor(req.funnel, { full: req.query.full === "1" });
    // The whole spend document, every quarter of an hour. Compressed.
    return writeJson(req, res, JSON.stringify(next));
  } catch (err) {
    /* Meta's own message goes back to the client. It is the difference
       between "the token expired" and "the ad account is not assigned", and
       a generic 500 would hide both. */
    console.error("[meta]", err);
    return res.status(502).json({ error: String(err.message || err) });
  }
});

/* The ad itself, as Meta renders it.

   Here rather than in the browser for the same reason as the sync: the token
   never leaves the server. What goes back is a frame URL Meta signs for this
   one preview, and meta.js refuses to pass one on if our own credential ever
   turned up inside it. */
/* The same ad asked for twice in a minute is the same answer. Without this
   every open re-read the whole spend document and then walked Meta's five
   preview formats one at a time — seconds, every time, for a frame that had
   not changed. Meta's own preview link is good for far longer than this. */
const previewCache = new Map();
const PREVIEW_TTL = 15 * 60 * 1000;

app.get("/api/ads/:number/preview", async (req, res) => {
  if (!metaSettings(req.funnel).configured) {
    return res.status(409).json({ error: "Meta is not connected for this funnel." });
  }
  const number = String(req.params.number || "").toUpperCase();
  const cacheKey = `${req.funnel?.id || MAIN}:${number}`;
  const kept = previewCache.get(cacheKey);
  if (kept && Date.now() - kept.at < PREVIEW_TTL) return res.json(kept.body);

  /* RATE LIMITED IS NOT THE SAME AS GONE.

     Meta counts every call against the account, and a quarter of an hour of
     ordinary use is enough to be refused: "there have been too many calls to
     this ad-account", code 80004. Pressing play then produced a red box and
     nothing to watch, for an ad whose frame this server had rendered
     perfectly well twenty minutes earlier.

     A refusal is about the account's call budget, not about the ad. The last
     good answer is still the right answer, so it is served rather than
     thrown away — marked stale, so the page can say the figures beside it
     are a few minutes old if it wants to. */

  try {
    const spend = req.funnel.id === MAIN
      ? await vslSpendDoc(await store.read(keyFor(req, "spend")))
      : { ...EMPTY_SPEND, ...((await store.read(keyFor(req, "spend"))) || {}) };
    const found = adIdFor(number, spend.rows);
    if (!found) {
      /* Two different situations, and telling them apart saves a hunt: an ad
         built here but never launched has no Meta id to ask about, while a
         document imported from the sheet has no ids for anything. */
      return res.status(404).json({
        error:
          spend.source === "meta"
            ? `${number} has no spend from Meta yet, so there is no ad to preview.`
            : "Spend is coming from the sheet, which carries no Meta ad ids. Sync from Meta to enable previews.",
      });
    }
    const token = metaToken(req.funnel);
    const preview = await fetchAdPreview({ token, adId: found.adId });
    /* Asked for alongside, never instead — see THE VIDEO ITSELF, NOT A
       FRAME AROUND IT in meta.js. It is null for anything without one, and
       the frame carries the preview either way. */
    const video = await fetchAdVideo({ token, adId: found.adId });
    const body = { ...preview, video, number, adName: found.adName };
    previewCache.set(cacheKey, { at: Date.now(), body });
    return res.json(body);
  } catch (err) {
    console.error("[meta preview]", err.message);
    if (kept) {
      // See RATE LIMITED IS NOT THE SAME AS GONE.
      return res.json({ ...kept.body, stale: true, staleAt: new Date(kept.at).toISOString() });
    }
    return res.status(502).json({ error: String(err.message || err), tried: err.tried || [] });
  }
});

// Fetches a Google Sheet published as CSV. Done server-side because the
// browser can't read docs.google.com directly (no CORS headers), and it keeps
// the sheet URL out of the page's network log.
app.post("/api/leads/fetch", async (req, res) => {
  const url = String(req.body?.url || "").trim();
  if (!/^https:\/\/docs\.google\.com\//.test(url)) {
    return res.status(400).json({ error: "Only https://docs.google.com/… URLs are accepted." });
  }
  try {
    const upstream = await fetch(url, { redirect: "follow" });
    if (!upstream.ok) return res.status(502).json({ error: `Sheet returned HTTP ${upstream.status}` });
    const text = await upstream.text();
    if (/<html/i.test(text.slice(0, 200))) {
      return res.status(502).json({
        error: "That URL returned a web page, not CSV. Use File → Share → Publish to web → CSV, or the /export?format=csv link.",
      });
    }
    res.json({ text });
  } catch (err) {
    res.status(502).json({ error: String(err.message || err) });
  }
});

/* RESTORING.

   Thirty days of snapshots are of no use whatever until one of them can be
   put back, and for a while they could not be: the list said they existed
   and nothing in the app could reach them. This is the other half of the
   sentence.

   It writes WITHOUT a snapshot of its own. Snapshots are one per day per
   document, so restoring yesterday's copy over today's would otherwise
   overwrite today's — and somebody restoring is somebody who has already
   lost one copy and should not be made to gamble a second. */
app.post("/api/restore", async (req, res) => {
  const key = String(req.body?.key || "").trim();
  const day = String(req.body?.day || "").trim();
  if (!/^(leads|spend|conversions|library)$/.test(key)) return res.status(400).json({ error: "Not a document that is backed up." });
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return res.status(400).json({ error: "Give the day as YYYY-MM-DD." });
  try {
    const kept = await store.readBackup(keyFor(req, key), day);
    if (!kept) return res.status(404).json({ error: `No ${key} snapshot saved on ${day}.` });
    await enqueueWrite(keyFor(req, key), kept);
    const rows = Array.isArray(kept?.rows) ? kept.rows.length : null;
    return res.json({ ok: true, key, day, rows });
  } catch (err) {
    console.error("[restore]", err.message);
    return res.status(500).json({ error: String(err.message || err) });
  }
});

// Lists the on-disk snapshots so the UI can show that backups are really there.
app.get("/api/backups", async (_req, res) => {
  try {
    res.json({ dir: store.describe(), kind: store.kind, backups: await store.backups() });
  } catch {
    res.status(500).json({ error: "list failed" });
  }
});

/* Error handler, last so every route can fall through to it. A malformed body must not come back as Express's default HTML error page —
   that page carries a stack trace with server file paths in it. */
app.use((err, _req, res, next) => {
  if (err && (err.type === "entity.parse.failed" || err.status === 400)) {
    return res.status(400).json({ error: "Malformed request body" });
  }
  if (err) {
    console.error("[adfarmer]", err.message);
    return res.status(500).json({ error: "Server error" });
  }
  return next();
});

console.log(`[adfarmer] mounted at /af · storage ${store.kind} · ${store.describe()} · auth: VSL admin login`);
return app;
}
