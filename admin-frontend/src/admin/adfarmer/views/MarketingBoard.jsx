import React, { useEffect, useMemo, useState } from "react";
import { ChevronRight, Columns3, Download, Play, Plus, Trash2 } from "lucide-react";
import { adminApi } from "../../adminApi.js";
import { aggregate, filterByDate } from "../lib/leads.js";
import { aggregateSpend, filterSpendByDate } from "../lib/spend.js";
import { makeIgnore } from "../lib/ignored.js";
import { adVerdict, lastSaleOf, setVerdict, wholeHistory } from "../lib/lifetime.js";
import { setRows } from "../lib/adsdata.js";
import { pageOf } from "../lib/splits.js";
import { creativeRows, valueOn } from "../lib/creative.js";
import { adNumberOf, kindLabel } from "../lib/model.js";
import { bandOf, metricOf } from "../lib/metrics.js";
import { scoreOf } from "../lib/score.js";
import { ROAS_OK } from "../lib/roas.js";
import { buildPresets, madeOn, todayIso } from "../lib/daterange.js";
import { CodeRail, Confirm, Empty, Modal, StatusChip, cx, useLocalPick, useLocalRange } from "../ui/bits.jsx";
import Score from "../ui/score.jsx";
import SpanPicker from "../ui/spanpicker.jsx";
import AdPreview from "../ui/adpreview.jsx";

/* ==========================================================================
   MARKETING BOARD — every ad on one page (the user's call, 2026-11-23:
   "every ads details columns there — Results, Creative, Ads Data — in a
   single page").

   One row per ad, with every column those three pages show between them:
   - THE AD: number, creative title, campaign, ad set, made, live from, status
   - CREATIVE: editor, agency, category, persona, angle, format
   - IN THE DATES PICKED: spend, hook, hold, opt-in, created, failed, leads,
     CPL, sales, value
   - ALL TIME (does not move with the dates): conv %, ROAS, last sale, score

   Nothing is worked out differently here. The rows come from creativeRows
   (lib/creative.js), which is built on adRows (lib/adsdata.js) — the same
   builders the Creative and Ads Data pages use — and the score, conv % and
   ROAS are read over the whole history exactly as they are there. So a
   figure on this board and the same figure on its own page cannot disagree.

   THREE VIEWS (the user's call, 2026-11-23), one switch:
   - AD SETS: one row per ad set, all closed; click a set to open its ads.
   - ADS: every ad set as a header with its ads under it, all open.
   - LEADS: every lead of the 199 - MHS funnel with the Results page's lead
     columns (when, name, ad, ad set, page, status, amount) AND the Lead
     registry's (phone, funnel, batch, source, pay phone, WA payment, pay at,
     order id, UTMs, click ids, landing page) — read from the registry's own
     /leads endpoint, so the rows are the registry's rows.
   ========================================================================== */

const HOOK = metricOf("hook");
const HOLD = metricOf("hold");
const TONE = { good: "num--good", watch: "num--watch", bad: "num--bad", none: "num--nil" };
const nil = (v) => cx("num", !v && "num--nil");

/* Every column, in order. `sort` reads the value the column is ranked on;
   text columns sort A→Z first, number columns biggest first. */
const COLUMNS = [
  { key: "ad", label: "Ad", group: "ad", text: true, sort: (r) => r.ad.number || "" },
  { key: "adset", label: "Ad set", group: "ad", text: true, sort: (r) => `${r.campaign?.number || ""} ${r.adset?.number || ""}` },
  { key: "made", label: "Made", group: "ad", text: true, sort: (r) => r.created || "" },
  { key: "live", label: "Live from", group: "ad", text: true, sort: (r) => r.published || "" },
  { key: "status", label: "Status", group: "ad", text: true, sort: (r) => r.ad.status || "" },
  { key: "editor", label: "Editor", group: "creative", text: true, sort: (r) => r.meta?.editor || "" },
  { key: "agency", label: "Agency", group: "creative", text: true, sort: (r) => r.meta?.agency || "" },
  { key: "category", label: "Category", group: "creative", text: true, sort: (r) => kindLabel(r.ad) },
  { key: "persona", label: "Persona", group: "creative", text: true, sort: (r) => valueOn(r, "persona") || "" },
  { key: "angle", label: "Angle", group: "creative", text: true, sort: (r) => valueOn(r, "concept") || "" },
  { key: "format", label: "Format", group: "creative", text: true, sort: (r) => valueOn(r, "format") || "" },
  { key: "spend", label: "Spend", group: "win", sort: (r) => r.cost.spend || 0 },
  { key: "hook", label: "Hook", group: "win", sort: (r) => r.hook, title: "3-second views ÷ impressions" },
  { key: "hold", label: "Hold", group: "win", sort: (r) => r.hold, title: "Thruplays ÷ 3-second views" },
  { key: "optin", label: "Opt-in", group: "win", sort: (r) => r.leads.leads || 0, title: "Every checkout started — created, failed and paid together" },
  { key: "created", label: "Created", group: "win", sort: (r) => r.leads.created || 0, title: "order_created — reached checkout, never got to payment" },
  { key: "failed", label: "Failed", group: "win", sort: (r) => r.leads.failed || 0, title: "payment_failed — tried to pay and the payment was refused" },
  { key: "leads", label: "Leads", group: "win", sort: (r) => r.leads.paid || 0, title: "Opt-ins whose ₹199 payment arrived" },
  { key: "cpl", label: "CPL", group: "win", sort: (r) => r.cost.cpl, title: "Spend divided by leads — what one lead cost" },
  { key: "sales", label: "Conv", group: "win", sort: (r) => r.leads.converted || 0, title: "Programme sales from these leads" },
  { key: "value", label: "Value", group: "win", sort: (r) => r.leads.value || 0, title: "₹199s plus programme revenue from these dates" },
  { key: "conv", label: "Conv %", group: "life", sort: (r) => r.life?.rate, title: "Lead to conversion, over the ad's whole life" },
  { key: "roas", label: "ROAS", group: "life", sort: (r) => r.life?.roas, title: "Programme return on spend, over the ad's whole life" },
  { key: "lastsale", label: "Last sale", group: "life", sort: (r) => (r.lastSale ? -r.lastSale.days : null), title: "Days since this ad last sold the programme" },
  { key: "score", label: "Score", group: "life", sort: (r) => r.scoreNum, title: "Out of a hundred, against the rest of the account. Sixty-six is average. Does not move with the dates." },
];
const GROUPS = [
  { key: "ad", label: "" },
  { key: "creative", label: "Creative" },
  { key: "win", label: "In the dates picked above", className: "sheet__span-win" },
  { key: "life", label: "All time — does not move with the dates", className: "sheet__span-life" },
];

/* Unknowns sort last whichever way the column points — an ad nobody can
   judge yet is not the worst one. */
function sortRows(rows, key, dir) {
  const col = COLUMNS.find((c) => c.key === key) || COLUMNS[0];
  const sign = dir === "asc" ? 1 : -1;
  return [...rows].sort((a, b) => {
    const x = col.sort(a);
    const y = col.sort(b);
    const xNone = x == null || x === "" || (typeof x === "number" && !Number.isFinite(x));
    const yNone = y == null || y === "" || (typeof y === "number" && !Number.isFinite(y));
    if (xNone || yNone) return xNone && yNone ? 0 : xNone ? 1 : -1;
    if (col.text) return sign * String(x).localeCompare(String(y), "en", { numeric: true });
    return sign * (x - y);
  });
}


/* ==========================================================================
   TABLE VIEWS — presets of columns, like RB Module's (the user's call,
   2026-11-23: "i need like these in marketing board"). The built-in ones are
   named after the pages the columns come from; Edit columns changes the one
   picked, Save a preset adds your own, Delete preset hides one. Kept in this
   browser (localStorage), as RB Module keeps its own.
   ========================================================================== */
const GROUP_NAMES = { ad: "The ad", creative: "Creative", win: "In the dates picked", life: "All time" };
const PRESETS = {
  Decisions: ["ad", "adset", "status", "spend", "leads", "cpl", "sales", "value", "roas", "lastsale", "score"],
  Results: ["ad", "adset", "made", "status", "spend", "optin", "created", "failed", "leads", "cpl", "sales", "value", "roas", "score"],
  Creative: ["ad", "adset", "live", "status", "editor", "agency", "category", "persona", "angle", "format", "spend", "hook", "hold", "optin", "leads", "sales", "roas", "score"],
  "Ads Data": ["ad", "adset", "made", "status", "spend", "optin", "leads", "cpl", "sales", "value", "conv", "roas", "lastsale", "score"],
  "Lead capture": ["ad", "adset", "status", "spend", "hook", "hold", "optin", "created", "failed", "leads", "cpl"],
  "All columns": COLUMNS.map((c) => c.key),
};
const VIEW_KEY = "adfarmer.boardTableView";
const PRESET_KEY = "adfarmer.boardPreset";
function readView() {
  try {
    const v = JSON.parse(localStorage.getItem(VIEW_KEY) || "null") || {};
    const known = new Set(COLUMNS.map((c) => c.key));
    const clean = (list) => (Array.isArray(list) ? list.filter((k) => known.has(k)) : null);
    const columns = {};
    Object.entries(v.columns || {}).forEach(([k, list]) => {
      const c = clean(list);
      if (c && c.length) columns[k] = c;
    });
    const custom = (Array.isArray(v.custom) ? v.custom : [])
      .filter((p) => typeof p?.id === "string" && typeof p?.name === "string")
      .map((p) => ({ ...p, columns: clean(p.columns) || PRESETS.Decisions }));
    const hidden = (Array.isArray(v.hidden) ? v.hidden : []).filter((k) => Object.hasOwn(PRESETS, k));
    return { columns, custom, hidden };
  } catch {
    return { columns: {}, custom: [], hidden: [] };
  }
}
/* Ad always first, then the picked columns in the board's own order. */
const ordered = (keys) => ["ad", ...COLUMNS.map((c) => c.key).filter((k) => k !== "ad" && keys.includes(k))];

/* A CSV cell: quoted, and a leading = + - @ neutralised so a spreadsheet
   never runs it as a formula. */
const csvCell = (v) => {
  const t = String(v ?? "");
  const safe = /^[=+\-@\t\r]/.test(t) ? `'${t}` : t;
  return `"${safe.replace(/"/g, '""')}"`;
};
function downloadCsv(name, lines) {
  const url = URL.createObjectURL(new Blob([`﻿${lines.map((l) => l.map(csvCell).join(",")).join("\r\n")}`], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

/* `server` / `onQuery` (rebuild phase 3): the native page reads the dates from onQuery and
   hands back every ad and ad set from the server (figures.js boardFigures) — given, the rows
   are not read here. */
export default function MarketingBoard({ data, leadRows, spendRows, adFacts, metaOn, onOpenAd, server = null, onQuery = null }) {
  const presetsFor = () => buildPresets(todayIso());
  const [{ from, to }, setRange] = useLocalRange("adfarmer.boardRange", presetsFor);
  useEffect(() => { onQuery?.({ from, to }); }, [onQuery, from, to]);
  const [view, setView] = useLocalPick("adfarmer.boardView", ["sets", "ads", "leads"], "sets");
  // Ad sets view: the sets opened by hand. Ads view: the sets folded by hand.
  const [opened, setOpened] = useState(() => new Set());
  const [folded, setFolded] = useState(() => new Set());
  const [playing, setPlaying] = useState(null);
  const [tableView, setTableView] = useState(readView);
  const [preset, setPresetRaw] = useState(() => {
    try {
      return localStorage.getItem(PRESET_KEY) || "Decisions";
    } catch {
      return "Decisions";
    }
  });
  const [modal, setModal] = useState(null); // { kind: 'columns', create } | { kind: 'delete' }
  const [notice, setNotice] = useState("");

  const setPreset = (id) => {
    setPresetRaw(id);
    try {
      localStorage.setItem(PRESET_KEY, id);
    } catch {
      /* the choice still holds for this visit */
    }
  };
  const saveTableView = (next) => {
    setTableView(next);
    try {
      localStorage.setItem(VIEW_KEY, JSON.stringify(next));
    } catch {
      setNotice("This browser could not save the view. Your current view is still on screen.");
    }
  };
  const presetItems = [
    ...Object.keys(PRESETS).filter((k) => !tableView.hidden.includes(k)).map((k) => [k, k]),
    ...tableView.custom.map((p) => [p.id, p.name]),
  ];
  const current = presetItems.some(([id]) => id === preset) ? preset : presetItems[0]?.[0] || "Decisions";
  const presetName = tableView.custom.find((p) => p.id === current)?.name || current;
  const shownKeys = ordered(tableView.columns[current] || PRESETS[current] || tableView.custom.find((p) => p.id === current)?.columns || PRESETS.Decisions);
  const shown = shownKeys.map((k) => COLUMNS.find((c) => c.key === k));
  const say = (text) => {
    setNotice(text);
    setTimeout(() => setNotice((n) => (n === text ? "" : n)), 4000);
  };

  const fmt = useMemo(() => new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 }), []);
  const ignore = useMemo(() => makeIgnore(data), [data]);
  const leadAgg = useMemo(() => {
    const { rows } = filterByDate(leadRows || [], from, to);
    return aggregate(ignore.any ? rows.filter(ignore.keepLead) : rows, data);
  }, [leadRows, from, to, ignore, data]);
  const spendAgg = useMemo(() => {
    const rows = filterSpendByDate(spendRows || [], from, to);
    return aggregateSpend(ignore.any ? rows.filter(ignore.keepSpend) : rows, data);
  }, [spendRows, from, to, ignore, data]);
  /* The all-time figures (score, conv %, ROAS, last sale) are read over every
     day the register holds, not the dates picked — as on Ads Data. */
  const whole = useMemo(() => wholeHistory(leadRows, spendRows, data, ignore), [leadRows, spendRows, data, ignore]);

  const all = useMemo(
    () =>
      server?.all ||
      creativeRows(data, { leadAgg, spendAgg, adFacts, whole, spendRows, standing: (ad) => adVerdict(ad, whole) }).map((r) => ({
        ...r,
        lastSale: lastSaleOf(whole, r.ad.id),
        scoreNum: scoreOf(r.standing)?.score ?? null,
      })),
    [server, data, leadAgg, spendAgg, adFacts, whole, spendRows],
  );
  // Every ad, best ROAS first — the order Ads Data opens in.
  const rows = useMemo(() => sortRows(all, "roas", "desc"), [all]);

  /* The ad sets, each with its own ads under it (ranked the same way), best
     ROAS first. A set's totals are its own (setRows), not added up here. */
  const groups = useMemo(() => {
    const adsIn = new Map();
    rows.forEach((r) => {
      const id = r.adset?.id || "none";
      if (!adsIn.has(id)) adsIn.set(id, []);
      adsIn.get(id).push(r);
    });
    const sets = (server?.sets || setRows(data, leadAgg, spendAgg, whole).map((s) => ({ ...s, verdict: setVerdict(s.adset, whole) }))).map((s) => ({ ...s, inside: adsIn.get(s.adset.id) || [] }));
    const ranked = [...sets].sort((a, b) => {
      const x = a.life?.roas;
      const y = b.life?.roas;
      if (x == null || y == null) return x == null && y == null ? (b.cost.spend || 0) - (a.cost.spend || 0) : x == null ? 1 : -1;
      return y - x;
    });
    const out = ranked.filter((s) => s.inside.length);
    if (adsIn.has("none")) out.push({ adset: { id: "none", number: "—", name: "No ad set" }, campaign: null, leads: {}, cost: {}, life: null, verdict: null, inside: adsIn.get("none"), loose: true });
    return out;
  }, [server, rows, data, leadAgg, spendAgg, whole]);

  /* The totals row adds up the counts of every ad; CPL is worked out from
     those totals rather than averaged. The all-time columns stay blank. */
  const total = useMemo(() => {
    const t = { spend: 0, optin: 0, created: 0, failed: 0, leads: 0, sales: 0, value: 0 };
    rows.forEach((r) => {
      t.spend += r.cost.spend || 0;
      t.optin += r.leads.leads || 0;
      t.created += r.leads.created || 0;
      t.failed += r.leads.failed || 0;
      t.leads += r.leads.paid || 0;
      t.sales += r.leads.converted || 0;
      t.value += r.leads.value || 0;
    });
    t.cpl = t.leads ? t.spend / t.leads : null;
    return t;
  }, [rows]);

  if (!data.ads.length) return <Empty>No ads in the register yet — build some in the Builder first.</Empty>;

  const thisYear = new Date().getFullYear();
  const flip = (setter, id) =>
    setter((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const isOpen = (id) => (view === "ads" ? !folded.has(id) : opened.has(id));
  const toggle = (id) => (view === "ads" ? flip(setFolded, id) : flip(setOpened, id));

  /* The group band over the headers: one cell per run of columns from the
     same group, so it still lines up whatever columns are picked. */
  const bands = [];
  shown.forEach((c) => {
    const last = bands[bands.length - 1];
    if (last && last.group === c.group) last.span += 1;
    else bands.push({ group: c.group, span: 1 });
  });
  const BAND = Object.fromEntries(GROUPS.map((g) => [g.key, g]));

  const pctText = (v) => (v == null ? "" : `${(v * 100).toFixed(1)}%`);
  /* What a column says for one ad, as plain text — the CSV export. */
  const textFor = (r, key) => {
    switch (key) {
      case "ad": return `${r.ad.number}${r.meta?.title ? ` · ${r.meta.title}` : ""}`;
      case "adset": return `${r.campaign?.number || ""} ${r.adset?.number || ""}`.trim();
      case "made": return r.created || "";
      case "live": return r.published || "";
      case "status": return r.ad.status || "";
      case "editor": return r.meta?.editor || "";
      case "agency": return r.meta?.agency || "";
      case "category": return kindLabel(r.ad);
      case "persona": return valueOn(r, "persona") || "";
      case "angle": return valueOn(r, "concept") || "";
      case "format": return valueOn(r, "format") || "";
      case "spend": return Math.round(r.cost.spend || 0);
      case "hook": return r.hook == null ? "" : `${r.hook.toFixed(0)}%`;
      case "hold": return r.hold == null ? "" : `${r.hold.toFixed(0)}%`;
      case "optin": return r.leads.leads || 0;
      case "created": return r.leads.created || 0;
      case "failed": return r.leads.failed || 0;
      case "leads": return r.leads.paid || 0;
      case "cpl": return r.cost.cpl == null ? "" : Math.round(r.cost.cpl);
      case "sales": return r.leads.converted || 0;
      case "value": return Math.round(r.leads.value || 0);
      case "conv": return pctText(r.life?.rate);
      case "roas": return r.life?.roas == null ? "" : r.life.roas.toFixed(2);
      case "lastsale": return r.lastSale ? (r.lastSale.days === 0 ? "today" : `${r.lastSale.days}d`) : "";
      case "score": return r.scoreNum ?? "";
      default: return "";
    }
  };

  const adCell = (r, key) => {
    switch (key) {
      case "ad":
        return (
          <td key={key} className="cell--name" data-label="Ad">
            {metaOn && (
              <button type="button" className="playbtn" title={`Watch ${r.ad.number} as it runs`} onClick={() => setPlaying(r.ad)}>
                <Play size={11} />
              </button>
            )}
            <button type="button" className="linkish" onClick={() => onOpenAd?.(r.ad)} title="Open in UTM Library">
              <CodeRail name={r.ad.adName} size="sm" />
            </button>
            {r.meta?.title ? <span className="cwork__title">{r.meta.title}</span> : null}
          </td>
        );
      case "adset":
        return (
          <td key={key} data-label="Ad set" title={[r.campaign?.name, r.adset?.name].filter(Boolean).join(" · ")}>
            <span className="mono-dim">{r.campaign?.number || "—"}</span> <b>{r.adset?.number || "—"}</b>
          </td>
        );
      case "made":
        return <td key={key} data-label="Made" className={cx("num", !r.created && "num--nil")}>{madeOn(r.created, thisYear)}</td>;
      case "live":
        return (
          <td key={key} data-label="Live from" className={cx("num", !r.published && "num--nil")} title={r.published ? `First spend on ${r.published}` : "Meta has recorded no spend on this ad yet"}>
            {r.published ? madeOn(r.published, thisYear) : "—"}
          </td>
        );
      case "status":
        return <td key={key} data-label="Status"><StatusChip status={r.ad.status} /></td>;
      case "editor":
      case "agency":
      case "category":
      case "persona":
      case "angle":
      case "format": {
        const v = textFor(r, key);
        return <td key={key} data-label={COLUMNS.find((c) => c.key === key).label} className={v ? undefined : "cell--quiet"}>{v || "—"}</td>;
      }
      case "spend":
        return <td key={key} data-label="Spend" className={nil(r.cost.spend)}>{r.cost.spend ? fmt.format(r.cost.spend) : "—"}</td>;
      case "hook":
      case "hold": {
        const v = r[key];
        const band = bandOf(key === "hook" ? HOOK : HOLD, v);
        return <td key={key} data-label={key === "hook" ? "Hook" : "Hold"} className={cx("num", TONE[band.key] || "num--nil")}>{v == null ? "—" : `${v.toFixed(0)}%`}</td>;
      }
      case "lastsale":
        return (
          <td
            key={key}
            data-label="Last sale"
            className={cx("num", !r.lastSale && "num--nil", r.lastSale?.days >= 14 && "num--bad", r.lastSale && r.lastSale.days <= 2 && "num--good")}
            title={r.lastSale ? `Last programme sale on ${r.lastSale.iso}` : "No programme sale from this ad yet"}
          >
            {!r.lastSale ? "—" : r.lastSale.days === 0 ? "today" : `${r.lastSale.days}d`}
          </td>
        );
      case "score":
        return <td key={key} data-label="Score"><Score v={r.standing} /></td>;
      default:
        return countCell(key, r.leads, r.cost, r.life, fmt);
    }
  };

  /* An ad set's own row: its totals in the same columns as its ads. The
     columns only an ad has (made, status, creative, hook, hold, last sale)
     are left blank rather than invented. */
  const setCell = (g, key) => {
    if (key === "ad") {
      const open = isOpen(g.adset.id);
      return (
        <td key={key} className="cell--name">
          <button type="button" className="perf__toggle perf__toggle--set" aria-expanded={open} onClick={() => toggle(g.adset.id)}>
            <ChevronRight size={12} className={cx("perf__chev", open && "perf__chev--open")} />
            {/* The register's set names already start with their number (AS009_Reels…), so the code is shown only when the name lacks it. */}
            {String(g.adset.name || "").toUpperCase().startsWith(String(g.adset.number || "").toUpperCase()) && g.adset.name ? (
              <b>{g.adset.name}</b>
            ) : (
              <>
                <span className="sheet__code">{g.adset.number}</span> {g.adset.name}
              </>
            )}
            <span className="mono-dim"> · {g.inside.length} {g.inside.length === 1 ? "ad" : "ads"}</span>
          </button>
        </td>
      );
    }
    if (key === "adset") return <td key={key}><span className="mono-dim">{g.campaign?.number || "—"}</span></td>;
    if (key === "spend") return <td key={key} className={nil(g.cost?.spend)}>{g.cost?.spend ? fmt.format(g.cost.spend) : "—"}</td>;
    if (key === "score") return <td key={key}>{g.loose ? null : <Score v={g.verdict} />}</td>;
    if (!g.loose && ["optin", "created", "failed", "leads", "cpl", "sales", "value", "conv", "roas"].includes(key)) {
      return countCell(key, g.leads, g.cost, g.life, fmt);
    }
    return <td key={key} className={COLUMNS.find((c) => c.key === key)?.text ? undefined : "num num--nil"} />;
  };

  const totalCell = (key) => {
    const n = (v) => <td key={key} className="num">{v}</td>;
    switch (key) {
      case "ad": return <td key={key} className="cell--name"><b>{rows.length} {rows.length === 1 ? "ad" : "ads"}</b></td>;
      case "spend": return n(fmt.format(total.spend));
      case "optin": return n(total.optin);
      case "created": return n(total.created);
      case "failed": return n(total.failed);
      case "leads": return n(total.leads);
      case "cpl": return n(total.cpl == null ? "—" : fmt.format(total.cpl));
      case "sales": return n(total.sales);
      case "value": return n(total.value ? fmt.format(total.value) : "—");
      default: return <td key={key} />;
    }
  };

  /* Export what the table holds — every ad, in the board's order, with the
     columns of the view picked, each ad under its own set's name. */
  const exportAds = () => {
    const head = ["Ad set", ...shown.map((c) => c.label)];
    const lines = [head];
    groups.forEach((g) => g.inside.forEach((r) => lines.push([g.adset.name || g.adset.number, ...shown.map((c) => textFor(r, c.key))])));
    downloadCsv(`Marketing_Board_${presetName.replace(/\W+/g, "_")}_${from || "all"}_${to || "time"}.csv`, lines);
    say(`Exported ${rows.length} ads with the “${presetName}” columns.`);
  };

  const viewSwitch = (
    <div className="stabs stabs--inline" role="tablist" aria-label="What to show">
      {[
        ["sets", "Ad sets"],
        ["ads", "Ads"],
        ["leads", "Leads"],
      ].map(([k, label]) => (
        <button key={k} type="button" role="tab" aria-selected={view === k} className={view === k ? "is-on" : undefined} onClick={() => setView(k)}>
          {label}
        </button>
      ))}
    </div>
  );

  return (
    <div>
      <div className="page-head page-head--tight">
        <div>
          <div className="eyebrow">Every ad, every column</div>
          <h1 className="page-head__title" title="Results, Creative, Ads Data and the Lead registry on one page.">
            Marketing Board
          </h1>
        </div>
        <div className="row page-head__tools">
          {viewSwitch}
          <SpanPicker from={from} to={to} onChange={(a, b) => setRange(a, b)} />
        </div>
      </div>

      {view === "leads" ? (
        <BoardLeads data={data} from={from} to={to} fmt={fmt} />
      ) : (
        <>
          {/* RB Module's row: the table views on the left, the column tools on the right. */}
          <div className="mboard__bar">
            <div className="stabs stabs--inline" role="tablist" aria-label="Table views">
              {presetItems.map(([id, label]) => (
                <button key={id} type="button" role="tab" aria-selected={current === id} className={current === id ? "is-on" : undefined} onClick={() => setPreset(id)}>
                  {label}
                </button>
              ))}
            </div>
            <div className="row mboard__tools">
              <button type="button" className="btn btn--ghost btn--sm" onClick={() => setModal({ kind: "columns", create: false })}>
                <Columns3 size={13} /> Edit columns
              </button>
              <button type="button" className="btn btn--ghost btn--sm" onClick={() => setModal({ kind: "columns", create: true })}>
                <Plus size={13} /> Save a preset
              </button>
              {presetItems.length > 1 && (
                <button type="button" className="btn btn--ghost btn--sm mboard__danger" onClick={() => setModal({ kind: "delete" })}>
                  <Trash2 size={13} /> Delete preset
                </button>
              )}
              <button type="button" className="btn btn--ghost btn--sm" onClick={exportAds}>
                <Download size={13} /> Export CSV
              </button>
            </div>
          </div>
          {notice ? <p className="rankpanel__note mboard__notice" role="status">{notice}</p> : null}

          <p className="rankpanel__note" style={{ margin: "0 0 10px", fontSize: 11.5, color: "var(--graphite)" }}>
            {view === "sets"
              ? `${groups.length} ad sets, best ROAS first — click a set to open its ads.`
              : `${groups.length} ad sets and their ${rows.length} ads, best ROAS first.`}
          </p>

          <div className="ledger scroll-x ledger--stick" style={{ marginBottom: 22 }}>
            <table className="sheet sheet--perf sheet--cards sheet--metrics mboard">
              <thead>
                <tr className="sheet__span">
                  {bands.map((b, i) => (
                    <th key={`${b.group}${i}`} colSpan={b.span} className={BAND[b.group]?.className}>
                      {BAND[b.group]?.label}
                    </th>
                  ))}
                </tr>
                <tr>
                  {shown.map((c) => (
                    <th key={c.key} className={c.text ? undefined : "num"} title={c.title}>
                      {c.key === "ad" && view === "sets" ? "Ad set / ad" : c.label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {groups.length === 0 && (
                  <tr>
                    <td colSpan={shown.length}>
                      <Empty>No ads in these dates.</Empty>
                    </td>
                  </tr>
                )}
                {groups.map((g) => (
                  <React.Fragment key={g.adset.id}>
                    <tr className="perf--adset">{shownKeys.map((k) => setCell(g, k))}</tr>
                    {isOpen(g.adset.id) &&
                      g.inside.map((r) => (
                        <tr key={r.ad.id} className={cx("perf--ad", r.ad.status === "Active" && "is-live")}>
                          {shownKeys.map((k) => adCell(r, k))}
                        </tr>
                      ))}
                  </React.Fragment>
                ))}
              </tbody>
              {rows.length > 0 && (
                <tfoot>
                  <tr className="mboard__total">{shownKeys.map(totalCell)}</tr>
                </tfoot>
              )}
            </table>
          </div>
        </>
      )}

      {modal?.kind === "columns" && (
        <ColumnsModal
          create={modal.create}
          current={shownKeys}
          defaults={PRESETS[current] || tableView.custom.find((p) => p.id === current)?.columns || PRESETS.Decisions}
          onClose={() => setModal(null)}
          onSave={(picked, name) => {
            const keys = ordered(picked);
            if (modal.create) {
              const taken = [...Object.keys(PRESETS), ...tableView.custom.map((p) => p.name)].some((x) => x.toLowerCase() === name.toLowerCase());
              if (!name || taken) return "Enter a name no other preset has.";
              const id = `saved-${Date.now()}`;
              saveTableView({ ...tableView, custom: [...tableView.custom, { id, name, columns: keys }] });
              setPreset(id);
              say(`The “${name}” preset was saved.`);
            } else {
              saveTableView({ ...tableView, columns: { ...tableView.columns, [current]: keys } });
              say("Your columns were saved.");
            }
            setModal(null);
            return "";
          }}
        />
      )}

      {modal?.kind === "delete" && (
        <Confirm
          message={`Delete the “${presetName}” preset? Its column choice is removed from this browser. This can't be undone.`}
          confirmLabel="Delete preset"
          onCancel={() => setModal(null)}
          onConfirm={() => {
            const { [current]: _gone, ...restCols } = tableView.columns;
            const builtIn = Object.hasOwn(PRESETS, current);
            saveTableView({
              columns: restCols,
              custom: tableView.custom.filter((p) => p.id !== current),
              hidden: builtIn ? [...new Set([...tableView.hidden, current])] : tableView.hidden,
            });
            const left = presetItems.map(([id]) => id).filter((id) => id !== current);
            setPreset(left[0] || "Decisions");
            setModal(null);
            say(`The “${presetName}” preset was deleted.`);
          }}
        />
      )}

      {playing && <AdPreview ad={playing} onClose={() => setPlaying(null)} />}
    </div>
  );
}

/* Pick the columns of a view, by group — RB Module's chooser, in Ad Farmer's own dialog. */
function ColumnsModal({ create, current, defaults, onClose, onSave }) {
  const [picked, setPicked] = useState(() => new Set(current.filter((k) => k !== "ad")));
  const [name, setName] = useState("");
  const [err, setErr] = useState("");
  const flipKey = (k) =>
    setPicked((s) => {
      const n = new Set(s);
      if (n.has(k)) n.delete(k);
      else n.add(k);
      return n;
    });
  const submit = () => {
    const sel = COLUMNS.map((c) => c.key).filter((k) => k !== "ad" && picked.has(k));
    if (!sel.length) return setErr("Pick at least one column.");
    setErr(onSave(sel, name.trim()) || "");
  };
  return (
    <Modal
      wide
      title={create ? "Save a preset" : "Edit columns"}
      onClose={onClose}
      foot={
        <>
          <div className="row">
            <button type="button" className="btn btn--ghost btn--sm" onClick={() => setPicked(new Set(COLUMNS.map((c) => c.key).filter((k) => k !== "ad")))}>
              Select all
            </button>
            <button type="button" className="btn btn--ghost btn--sm" onClick={() => setPicked(new Set(defaults.filter((k) => k !== "ad")))}>
              Default columns
            </button>
          </div>
          <div className="row">
            <button type="button" className="btn btn--ghost" onClick={onClose}>
              Cancel
            </button>
            <button type="button" className="btn btn--primary" onClick={submit}>
              {create ? "Save preset" : "Apply columns"}
            </button>
          </div>
        </>
      }
    >
      <p className="mboard__colhint">The Ad column always stays. Tick the columns you want to see.</p>
      {create && (
        <label className="mboard__colname">
          Preset name
          <input className="input" maxLength={40} placeholder="e.g. Weekly review" value={name} onChange={(e) => setName(e.target.value)} autoFocus />
        </label>
      )}
      {Object.entries(GROUP_NAMES).map(([g, label]) => {
        const cols = COLUMNS.filter((c) => c.group === g && c.key !== "ad");
        if (!cols.length) return null;
        const on = cols.filter((c) => picked.has(c.key)).length;
        const flipGroup = () =>
          setPicked((s) => {
            const n = new Set(s);
            cols.forEach((c) => (on === cols.length ? n.delete(c.key) : n.add(c.key)));
            return n;
          });
        return (
          <section key={g} className="mboard__colgroup">
            <header>
              <b>{label}</b>
              <span className="mono-dim">
                {on} of {cols.length}
              </span>
              <button type="button" className="linkish" onClick={flipGroup}>
                {on === cols.length ? "Clear" : "Select all"}
              </button>
            </header>
            <div className="mboard__colgrid">
              {cols.map((c) => (
                <label key={c.key} className="check check--boxed">
                  <input type="checkbox" checked={picked.has(c.key)} onChange={() => flipKey(c.key)} />
                  {c.label}
                </label>
              ))}
            </div>
          </section>
        );
      })}
      {err ? <p className="mboard__err" role="alert">{err}</p> : null}
    </Modal>
  );
}

/* One count/rate cell, the same for an ad and for an ad set. */
function countCell(key, leads = {}, cost = {}, life, fmt) {
  switch (key) {
    case "optin":
      return <td key={key} data-label="Opt-in" className={cx("num", leads.leads ? "num--lead" : "num--nil")}>{leads.leads || 0}</td>;
    case "created":
      return <td key={key} data-label="Created" className={nil(leads.created)}>{leads.created || 0}</td>;
    case "failed":
      return <td key={key} data-label="Failed" className={nil(leads.failed)}>{leads.failed || 0}</td>;
    case "leads":
      return <td key={key} data-label="Leads" className={cx("num", leads.paid ? "num--good" : "num--nil")}>{leads.paid || 0}</td>;
    case "cpl":
      return <td key={key} data-label="CPL" className={nil(cost.cpl)}>{cost.cpl == null ? "—" : fmt.format(cost.cpl)}</td>;
    case "sales":
      return (
        <td key={key} data-label="Conv" className={cx("num", !leads.converted && "num--nil")}>
          {leads.converted ? <span className="salepill">{leads.converted}</span> : 0}
        </td>
      );
    case "value":
      return <td key={key} data-label="Value" className={nil(leads.value)}>{leads.value ? fmt.format(leads.value) : "—"}</td>;
    case "conv":
      return <td key={key} data-label="Conv %" className={nil(life?.rate)}>{life?.rate == null ? "—" : `${(life.rate * 100).toFixed(1)}%`}</td>;
    case "roas":
      return (
        <td key={key} data-label="ROAS" className={cx("num", life?.roas == null ? "num--nil" : life.roas >= ROAS_OK ? "num--good" : "num--bad")}>
          {life?.roas == null ? "—" : life.roas.toFixed(2)}
        </td>
      );
    default:
      return <td key={key} />;
  }
}

/* ==========================================================================
   LEADS — the 199 - MHS funnel's leads, one row per visit, with the Results
   page's lead columns and the Lead registry's together. Read from the
   registry's own /leads endpoint (funnel 199, the picked dates), a hundred
   at a time, newest first.
   ========================================================================== */
const LEADS_PAGE = 100;
const dt = (iso) => {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" });
};
const dash = <span className="num--nil">—</span>;

function BoardLeads({ data, from, to, fmt }) {
  const [state, setState] = useState({ rows: [], total: 0, loading: true, error: "" });
  const [more, setMore] = useState(false);

  useEffect(() => {
    let alive = true;
    setState({ rows: [], total: 0, loading: true, error: "" });
    adminApi
      .leadsPage({ funnel: "199", limit: LEADS_PAGE, offset: 0, from, to, sort: "newest" })
      .then((d) => alive && setState({ rows: Array.isArray(d?.rows) ? d.rows : [], total: Number(d?.total) || 0, loading: false, error: "" }))
      .catch((e) => alive && setState({ rows: [], total: 0, loading: false, error: e.message || "Could not load the leads." }));
    return () => {
      alive = false;
    };
  }, [from, to]);

  const loadMore = async () => {
    setMore(true);
    try {
      const d = await adminApi.leadsPage({ funnel: "199", limit: LEADS_PAGE, offset: state.rows.length, from, to, sort: "newest" });
      const extra = Array.isArray(d?.rows) ? d.rows : [];
      setState((s) => ({ ...s, rows: s.rows.concat(extra), total: Number(d?.total) || s.total }));
    } catch (e) {
      setState((s) => ({ ...s, error: e.message || "Could not load more leads." }));
    } finally {
      setMore(false);
    }
  };

  // The ad a lead came from, found in the register by the AD number in its utm_content.
  const adByNumber = useMemo(() => new Map((data.ads || []).map((a) => [String(a.number || "").toUpperCase(), a])), [data.ads]);
  const setById = useMemo(() => new Map((data.adsets || []).map((s) => [s.id, s])), [data.adsets]);

  /* Export CSV: every lead for these dates (not just the hundred on screen),
     fetched 500 at a time, with the same columns as the table. */
  const [exporting, setExporting] = useState(false);
  const exportLeads = async () => {
    setExporting(true);
    try {
      let got = [];
      let total = Infinity;
      while (got.length < total && got.length < 50000) {
        // eslint-disable-next-line no-await-in-loop
        const d = await adminApi.leadsPage({ funnel: "199", limit: 500, offset: got.length, from, to, sort: "newest" });
        const page = Array.isArray(d?.rows) ? d.rows : [];
        total = Number(d?.total) || 0;
        if (!page.length) break;
        got = got.concat(page);
      }
      const lines = [COLS, ...got.map((r) => {
        const paid = (r.payment_status || (r.paid ? "success" : "")) === "success" || r.payment_status === "manual";
        const number = adNumberOf(r.utm_content || "") || adNumberOf(String(r.source_detail || "").split(" › ")[1] || "");
        const ad = number ? adByNumber.get(String(number).toUpperCase()) : null;
        const set = ad ? setById.get(ad.adsetId) : null;
        return [dt(r.registered_at) || "", r.name || "", r.phone || "", "199 - MHS", r.batch_code || "",
          [r.source, r.source_detail].filter(Boolean).join(" "), ad ? ad.number : r.utm_content || "", set ? set.number : r.utm_term || "",
          pageOf(r.utm_content || "") || "", paid ? "Paid lead" : "Free lead", paid ? 199 : "", r.payment_phone || "",
          r.wa_payment || "", dt(r.paid_at) || "", r.rzp_order_id || "", r.utm_source || "", r.utm_medium || "", r.utm_campaign || "",
          r.utm_content || "", r.utm_term || "", r.fbclid || "", r.gclid || "", r.landing_page_url || ""];
      })];
      downloadCsv(`Marketing_Board_Leads_${from || "all"}_${to || "time"}.csv`, lines);
    } catch (e) {
      setState((st) => ({ ...st, error: e.message || "Could not export the leads." }));
    } finally {
      setExporting(false);
    }
  };

  const COLS = ["When", "Name", "Phone", "Funnel", "Batch", "Source", "Ad", "Ad set", "Page", "Status", "Amount", "Pay phone", "WA payment",
    "Pay at", "Order ID", "UTM source", "UTM medium", "UTM campaign", "UTM content", "UTM term", "FBCLID", "GCLID", "Landing page"];

  return (
    <>
      <div className="mboard__bar mboard__bar--end">
        <button type="button" className="btn btn--ghost btn--sm" onClick={exportLeads} disabled={exporting || state.loading || !state.total}>
          <Download size={13} /> {exporting ? "Exporting…" : "Export CSV"}
        </button>
      </div>
      <p className="rankpanel__note" style={{ margin: "0 0 10px", fontSize: 11.5, color: "var(--graphite)" }}>
        {state.loading
          ? "Loading the leads…"
          : `${state.total.toLocaleString("en-IN")} leads in the 199 - MHS funnel for these dates, newest first — ${state.rows.length.toLocaleString("en-IN")} shown.`}
      </p>
      {state.error ? <p className="rankpanel__note" style={{ color: "var(--bad, #b42318)" }}>{state.error}</p> : null}
      <div className="ledger scroll-x ledger--stick" style={{ marginBottom: 12 }}>
        <table className="sheet sheet--perf sheet--cards sheet--metrics mboard mboard--leads">
          <thead>
            <tr>
              {COLS.map((c) => (
                <th key={c} className={c === "Amount" ? "num" : undefined}>
                  {c}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {!state.loading && state.rows.length === 0 && (
              <tr>
                <td colSpan={COLS.length}>
                  <Empty>No leads in these dates.</Empty>
                </td>
              </tr>
            )}
            {state.rows.map((r) => {
              const paid = (r.payment_status || (r.paid ? "success" : "")) === "success" || r.payment_status === "manual";
              const number = adNumberOf(r.utm_content || "") || adNumberOf(String(r.source_detail || "").split(" › ")[1] || "");
              const ad = number ? adByNumber.get(String(number).toUpperCase()) : null;
              const set = ad ? setById.get(ad.adsetId) : null;
              const page = pageOf(r.utm_content || "");
              return (
                <tr key={`${r.phone}_${r.visit_no ?? 0}`}>
                  <td data-label="When">{dt(r.registered_at) || dash}</td>
                  <td data-label="Name">
                    <b>{r.name || "—"}</b>
                    {r.is_duplicate ? <span className="mono-dim"> · re-registered</span> : null}
                  </td>
                  <td data-label="Phone" className="mono-dim">{r.phone}</td>
                  <td data-label="Funnel">199 - MHS</td>
                  <td data-label="Batch">{r.batch_code || dash}</td>
                  <td data-label="Source" className="mboard__trunc" title={r.source_detail || ""}>
                    {r.source === "meta" ? <b>Meta</b> : r.source || "—"}
                    {r.source_detail ? <span className="mono-dim"> {r.source_detail}</span> : null}
                  </td>
                  <td data-label="Ad">{ad ? <CodeRail name={ad.adName} size="sm" /> : <span className="mboard__trunc" title={r.utm_content || ""}>{r.utm_content || "—"}</span>}</td>
                  <td data-label="Ad set">{set ? <b>{set.number}</b> : r.utm_term || dash}</td>
                  <td data-label="Page">{page || dash}</td>
                  <td data-label="Status" className={paid ? "num--good" : "cell--quiet"}>{paid ? "Paid lead" : "Free lead"}</td>
                  <td data-label="Amount" className={cx("num", !paid && "num--nil")}>{paid ? fmt.format(199) : "—"}</td>
                  <td data-label="Pay phone" className="mono-dim">{r.payment_phone || dash}</td>
                  <td data-label="WA payment" className={r.wa_payment === "success" ? "num--good" : r.wa_payment === "failed" ? "num--bad" : undefined}>
                    {r.wa_payment === "success" ? "Success" : r.wa_payment === "failed" ? "Failed" : dash}
                  </td>
                  <td data-label="Pay at">{dt(r.paid_at) || dash}</td>
                  <td data-label="Order ID" className="mono-dim mboard__trunc" title={r.rzp_order_id || ""}>{r.rzp_order_id || dash}</td>
                  <td data-label="UTM source">{r.utm_source || dash}</td>
                  <td data-label="UTM medium">{r.utm_medium || dash}</td>
                  <td data-label="UTM campaign" className="mboard__trunc" title={r.utm_campaign || ""}>{r.utm_campaign || dash}</td>
                  <td data-label="UTM content" className="mboard__trunc" title={r.utm_content || ""}>{r.utm_content || dash}</td>
                  <td data-label="UTM term" className="mboard__trunc" title={r.utm_term || ""}>{r.utm_term || dash}</td>
                  <td data-label="FBCLID" className="mono-dim mboard__trunc" title={r.fbclid || ""}>{r.fbclid || dash}</td>
                  <td data-label="GCLID" className="mono-dim mboard__trunc" title={r.gclid || ""}>{r.gclid || dash}</td>
                  <td data-label="Landing page" className="mboard__trunc" title={r.landing_page_url || ""}>
                    {r.landing_page_url ? (
                      <a href={r.landing_page_url} target="_blank" rel="noopener noreferrer">
                        {r.landing_page_url}
                      </a>
                    ) : (
                      dash
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {state.rows.length < state.total ? (
        <div style={{ display: "flex", justifyContent: "center", marginBottom: 22 }}>
          <button type="button" className="btn btn--ghost btn--sm" onClick={loadMore} disabled={more}>
            {more ? "Loading…" : `Show ${Math.min(LEADS_PAGE, state.total - state.rows.length)} more`}
          </button>
        </div>
      ) : null}
    </>
  );
}
