import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ArrowRight, ArrowUpRight, Clock } from "lucide-react";
import { Empty, cx, useLocalPick, useLocalRange } from "../ui/bits.jsx";
import SpanPicker from "../ui/spanpicker.jsx";
import { buildPresets, countDays, todayIso } from "../lib/daterange.js";
import { filterByDate } from "../lib/leads.js";
import { filterSpendByDate } from "../lib/spend.js";
import {
  MIN_CLICKS,
  clickDays,
  codesByAd,
  leadDays,
  servedFor,
  splitResult,
  tallyWithin,
} from "../lib/splits.js";
import {
  holmAdjust,
  isCallable,
  killable,
  neededPerPage,
  sureness,
  twoProportion,
  wilson,
} from "../lib/abstats.js";

/* ==========================================================================
   A/B TESTING — one page test as a dashboard (2026-11-22, the user's call:
   "same like this html file" — ab-testing-preview.html).

   Two views that open the same way — the test, its state, four numbers:
   - SUMMARY: what needs action, the key rate over time, the funnel by page.
   - FULL ANALYSIS: the pages and their shares (the split check), every step
     in one table with "Real gap?", the chart beside what to do, and by ad.

   The maths is unchanged (lib/abstats.js): every page is tested against the
   control, corrected by Holm, and nothing is called below 95% sure. None of
   it reaches the reader as a symbol — it says "Real", "Nearly", "Leaning" or
   "Too early", and how many more clicks a call still needs.

   LIVE VISITORS ("11 live", "13 on the pages now") show only when the app
   passes a `loadLive(code)` feed — { now: {A,B..}, last30: {A,B..},
   total: { now, last30 } }. Without one they are simply not drawn.
   ========================================================================== */

const pct = (v, digits = 1) => (v == null || !Number.isFinite(v) ? "—" : `${(v * 100).toFixed(digits)}%`);
const num = (v) => Math.round(Number(v) || 0).toLocaleString("en-IN");
const signed = (v) =>
  v == null || !Number.isFinite(v) ? "—" : `${v > 0 ? "+" : ""}${Math.round(v * 100).toLocaleString("en-IN")}%`;
const per = (part, whole) => (whole ? part / whole : null);
const dayLabel = (iso) => {
  const d = new Date(`${iso}T00:00:00`);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString("en-IN", { day: "numeric", month: "short" });
};

/* The funnel steps each page is tested on, deepest last. The two "per click"
   rows are the headline ones: clicks are what was bought. */
const STEPS = [
  { key: "optInRate", label: "Opt-ins per click", part: "optIns", whole: "clicks", depth: 1 },
  { key: "paidRate", label: "Leads per opt-in", part: "leads", whole: "optIns", depth: 1 },
  { key: "leadsPerClick", label: "Leads per click", part: "leads", whole: "clicks", depth: 2, headline: true },
  { key: "convRate", label: "Sales per lead", part: "conversions", whole: "leads", depth: 2 },
  { key: "salesPerClick", label: "Sales per click", part: "conversions", whole: "clicks", depth: 3, headline: true },
];

/* Every row of the Step-by-step table, and every measure the chart can draw. */
const METRICS = [
  { key: "clicks", label: "Clicks", kind: "count", v: (p) => p.clicks },
  { key: "optInRate", label: "Opt-in rate", pill: "Opt-in rate", part: "optIns", whole: "clicks", digits: 1, step: "optInRate", chart: true, best: "high" },
  { key: "paidRate", label: "Leads per opt-in", part: "leads", whole: "optIns", digits: 1, step: "paidRate", chart: true, best: "high" },
  { key: "leadsPerClick", label: "Leads per click", pill: "Leads / click", part: "leads", whole: "clicks", digits: 2, step: "leadsPerClick", chart: true, best: "high", headline: true },
  { key: "convRate", label: "Sales per lead", part: "conversions", whole: "leads", digits: 1, step: "convRate", chart: true, best: "high" },
  { key: "salesPerClick", label: "Sales per click", pill: "Sales / click", part: "conversions", whole: "clicks", digits: 2, step: "salesPerClick", chart: true, best: "high", headline: true },
  { key: "cpl", label: "Cost per lead", kind: "money", v: (p) => per(p.spend, p.leads), best: "low", needsSpend: true },
  { key: "epc", label: "Earned per click", pill: "Earned / click", kind: "money", part: "revenue", whole: "clicks", step: "salesPerClick", chart: true, best: "high" },
];
const METRIC = Object.fromEntries(METRICS.map((m) => [m.key, m]));
const CHART_KEYS = METRICS.filter((m) => m.chart).map((m) => m.key);
const FULL_PILLS = ["leadsPerClick", "salesPerClick", "optInRate", "epc"];
const SUMMARY_PILLS = ["leadsPerClick", "salesPerClick"];
const UNIT = { clicks: "clicks", optIns: "opt-ins", leads: "leads", conversions: "sales" };

const valueOf = (m, p) => (p ? (m.v ? m.v(p) : per(p[m.part] || 0, p[m.whole] || 0)) : null);
const showValue = (m, v, fmt) =>
  v == null || !Number.isFinite(v) ? "—" : m.kind === "count" ? num(v) : m.kind === "money" ? fmt(v) : pct(v, m.digits);
/* The small line under a figure: what it was made from. */
function madeFrom(m, p, fmt, totals) {
  if (!p) return "";
  if (m.kind === "count") return `${pct(per(p.clicks, totals?.clicks), 0)} of all clicks`;
  if (m.key === "cpl") return p.leads ? `${fmt(p.spend)} for ${num(p.leads)} ${p.leads === 1 ? "lead" : "leads"}` : "no leads yet";
  if (m.key === "epc") return `${fmt(p.revenue)} from ${num(p.clicks)} clicks`;
  return `${num(p[m.part])} of ${num(p[m.whole])} ${UNIT[m.whole]}`;
}

/* One step: the control against every other page (not every pair — that is
   more comparisons and more false winners), Holm-corrected. */
function stepRow(step, control, rivals) {
  const rateOf = (p) => (p[step.whole] ? p[step.part] / p[step.whole] : null);
  const raw = rivals.map((r) => twoProportion(r[step.part], r[step.whole], control[step.part], control[step.whole]));
  if (!raw.some(Boolean)) return null;
  const fixed = holmAdjust(raw.map((t) => (t ? t.luck : null)));
  const against = rivals
    .map((r, i) => {
      const test = raw[i];
      if (!test) return null;
      const luck = fixed[i] == null ? test.luck : fixed[i];
      const rivalAhead = test.absolute > 0;
      return {
        key: r.key,
        test,
        luck,
        sure: sureness(luck),
        rivalAhead,
        ahead: test.absolute === 0 ? null : rivalAhead ? r.key : control.key,
        behind: test.absolute < 0 ? r.key : null,
        lift: rivalAhead ? test.lift : test.a ? (test.b - test.a) / test.a : null,
      };
    })
    .filter(Boolean);
  const cells = [control, ...rivals].map((p) => ({ key: p.key, rate: rateOf(p), range: wilson(p[step.part], p[step.whole]) }));
  const top = against.slice().sort((x, y) => x.luck - y.luck)[0] || null;
  return {
    ...step,
    control: control.key,
    cells,
    against,
    top,
    ahead: top ? top.ahead : null,
    lift: top ? top.lift : null,
    sure: top ? top.sure : sureness(1),
  };
}

/* The one comparison the page leads on, among pages still live: deepest
   callable first (sales is money), else the least likely to be luck. */
function pickPair(rows, liveKeys) {
  const all = rows
    .filter((r) => r.headline)
    .flatMap((r) => r.against.filter((a) => a.ahead && liveKeys.has(a.key)).map((cmp) => ({ row: r, cmp })));
  if (!all.length) return null;
  return (
    all.filter((x) => isCallable(x.cmp.luck)).sort((x, y) => y.row.depth - x.row.depth || x.cmp.luck - y.cmp.luck)[0] ||
    all.sort((x, y) => x.cmp.luck - y.cmp.luck)[0]
  );
}

/* Which live pages can be turned off — behind the control, past the floor,
   and still behind after the correction. The rest get a reason. */
function retireVerdicts(rows, pages, control) {
  const deep = rows.filter((r) => r.headline).sort((x, y) => y.depth - x.depth);
  return pages
    .filter((p) => p.weight > 0 && p.key !== control)
    .map((p) => {
      const found = deep.map((r) => ({ row: r, cmp: r.against.find((a) => a.key === p.key) })).filter((x) => x.cmp);
      if (!found.length) return { page: p, ok: false, why: "nothing has come back through it yet", step: null };
      const settled = found.find((x) => x.cmp.behind === p.key && isCallable(x.cmp.luck));
      const { row, cmp } = settled || found[0];
      const verdict = killable({
        luck: cmp.luck,
        behind: cmp.behind === p.key,
        clicks: p.clicks,
        controlClicks: pages.find((q) => q.key === control)?.clicks || 0,
        floor: MIN_CLICKS,
      });
      return { page: p, step: row, cmp, ...verdict };
    })
    .sort((a, b) => Number(b.ok) - Number(a.ok));
}

/* Everything the page says about where the test stands, worked out once:
   the pair it leads on, whether it can be called, and how many more clicks
   a call needs (and how many days that is at the rate clicks arrive). */
function makePlan(rows, pages, clickDayCount) {
  const live = pages.filter((p) => p.weight > 0);
  const liveKeys = new Set(live.map((p) => p.key));
  const picked = pickPair(rows, liveKeys);
  const thin = live.filter((p) => p.clicks < MIN_CLICKS);
  const liveClicks = live.reduce((t, p) => t + p.clicks, 0);
  const perDay = clickDayCount ? liveClicks / clickDayCount : 0;
  const plan = {
    picked, thin, live, perDay,
    called: false, need: null, short: null, daysLeft: null, progress: null, slowest: null, share: null,
    dead: new Set(live.length ? retireVerdicts(rows, pages, live[0].key).filter((v) => v.ok).map((v) => v.page.key) : []),
  };
  if (!picked) return plan;
  plan.called = isCallable(picked.cmp.luck) && !thin.length;
  const need = neededPerPage(picked.cmp.test.a, picked.cmp.test.b);
  if (need == null || !live.length) return plan;
  const weight = live.reduce((t, p) => t + (Number(p.weight) || 0), 0);
  const each = live.map((p) => {
    const share = weight ? (Number(p.weight) || 0) / weight : 0;
    const short = Math.max(0, need - p.clicks);
    const rate = perDay * share;
    return { page: p, share, short, days: short ? (rate ? short / rate : Infinity) : 0, done: Math.min(1, p.clicks / need) };
  });
  /* The page that will take longest to reach the floor decides the wait. */
  const slowest = each.slice().sort((a, b) => b.days - a.days || a.done - b.done)[0];
  plan.need = need;
  plan.short = slowest.short;
  plan.slowest = slowest.page;
  plan.share = slowest.share;
  plan.progress = Math.min(...each.map((e) => e.done));
  plan.daysLeft = Number.isFinite(slowest.days) ? Math.ceil(slowest.days) : null;
  return plan;
}

const sureText = (luck) => {
  const s = (1 - (Number(luck) || 0)) * 100;
  const n = s >= 99.9 ? 99.9 : Math.max(0, Math.floor(s));
  return `${n >= 99.9 ? ">99.9" : n}%`;
};
const THING = { leadsPerClick: "leads", salesPerClick: "sales" };

/* The test's state in a word, and — once called — what follows from it. */
function testState(plan, labelOf) {
  const { picked, thin, live } = plan;
  if (!picked) return { tone: "quiet", status: "Collecting data" };
  const { cmp, row } = picked;
  const winner = cmp.ahead;
  const loser = winner === cmp.key ? row.control : cmp.key;
  if (!plan.called) {
    return thin.length
      ? { tone: "quiet", status: "Collecting data" }
      : { tone: cmp.sure.tone === "warn" ? "warn" : "quiet", status: "Inconclusive" };
  }
  const off = [loser, ...[...plan.dead].filter((k) => k !== loser && k !== winner)];
  const rest = live
    .filter((p) => p.key !== winner && !off.includes(p.key) && row.against.some((a) => a.key === p.key))
    .map((p) => labelOf(p.key))
    .join(" and ");
  if (winner === row.control) return { tone: "good", status: "Control holding", off, rest };
  return {
    tone: "good",
    status: "Winner",
    line: `${labelOf(winner)} gets ${signed(cmp.lift)} more ${THING[row.key] || "results"} per click than ${labelOf(loser)} — ${sureText(cmp.luck)} sure.`,
    off,
    rest,
    ship: rest ? null : winner,
  };
}

/* ==========================================================================
   SMALL PIECES
   ========================================================================== */
const TONES = ["a", "b", "c", "d"];
const toneOf = (keys, k) => TONES[Math.max(0, keys.indexOf(k))] || "a";
const hostOf = (u) => {
  try {
    return new URL(u).host.replace(/^www\./, "");
  } catch {
    return String(u || "");
  }
};

function Badge({ k, keys }) {
  return <span className={cx("abx-badge", `abx-p--${toneOf(keys, k)}`)}>{k}</span>;
}

function Card({ title, sub, actions, className, children }) {
  return (
    <section className={cx("abx-card", className)}>
      {title ? (
        <div className="abx-card__head">
          <div className="abx-card__titles">
            <h3 className="abx-card__title">{title}</h3>
            {sub ? <span className="abx-card__sub">{sub}</span> : null}
          </div>
          {actions ? <div className="abx-card__actions">{actions}</div> : null}
        </div>
      ) : null}
      {children}
    </section>
  );
}

function Chip({ tone, children }) {
  return <span className={cx("abx-chip", `abx-chip--${tone || "quiet"}`)}>{children}</span>;
}

/* ==========================================================================
   THE CHART — running total per page, day by day, hover to read any day
   ========================================================================== */
function niceTop(v) {
  if (!(v > 0)) return 0.01;
  const mag = 10 ** Math.floor(Math.log10(v));
  const f = v / mag;
  return ([1, 1.2, 1.5, 2, 3, 4, 5, 6, 8, 10].find((s) => f <= s) || 10) * mag;
}

function Trend({ series, keys, metric, fmt }) {
  const box = useRef(null);
  const [W, setW] = useState(640);
  const [hover, setHover] = useState(null);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return undefined;
    const fit = () => el.clientWidth && setW(Math.max(260, el.clientWidth));
    fit();
    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", fit);
      return () => window.removeEventListener("resize", fit);
    }
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const n = series.length;
  if (n < 2) {
    return (
      <div className="abx-trend abx-trend--empty" ref={box}>
        <p className="abtest__note">Not enough days yet to draw a line — it starts on the second day of clicks.</p>
      </div>
    );
  }

  const H = 250;
  const PAD = { l: 50, r: 30, t: 12, b: 26 };
  const val = (tot) => {
    const v = valueOf(metric, tot);
    return v == null || !Number.isFinite(v) ? null : v;
  };
  const all = series.flatMap((d) => keys.map((k) => val(d.tot[k]))).filter((v) => v != null);
  const top = niceTop(Math.max(0, ...all));
  const x = (i) => PAD.l + (i * (W - PAD.l - PAD.r)) / (n - 1);
  const y = (v) => PAD.t + (H - PAD.t - PAD.b) * (1 - v / top);
  const tipValue = (v) => (metric.kind === "money" ? fmt(v) : pct(v, metric.digits));
  const half = Math.round(top * 50 * 1000) / 1000;
  const tickDigits = Number.isInteger(half) ? 0 : Number.isInteger(Math.round(half * 1000) / 100) ? 1 : 2;
  const tick = (v) => (metric.kind === "money" ? fmt(v) : v === 0 ? "0%" : pct(v, tickDigits));
  const path = (k) => {
    let d = "";
    let on = false;
    series.forEach((day, i) => {
      const v = val(day.tot[k]);
      if (v == null) {
        on = false;
        return;
      }
      d += `${on ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`;
      on = true;
    });
    return d;
  };
  /* Each page's last point, with its letter nudged apart so two lines that
     end together do not print their letters on top of each other. */
  const ends = keys
    .map((k) => {
      let i = n - 1;
      while (i >= 0 && val(series[i].tot[k]) == null) i -= 1;
      return i < 0 ? null : { k, i, y: y(val(series[i].tot[k])) };
    })
    .filter(Boolean)
    .sort((a, b) => a.y - b.y);
  ends.forEach((e, i) => {
    e.ly = i ? Math.max(e.y, ends[i - 1].ly + 13) : e.y;
  });
  const xTicks = [...new Set([0, n >= 5 ? Math.round((n - 1) / 2) : 0, n - 1])];
  const pick = (clientX, rect) => {
    const px = rect.width ? ((clientX - rect.left) * W) / rect.width : clientX - rect.left;
    const i = Math.round(((px - PAD.l) / (W - PAD.l - PAD.r)) * (n - 1));
    setHover(Math.max(0, Math.min(n - 1, i)));
  };
  const onKey = (e) => {
    if (e.key === "ArrowLeft") setHover((h) => Math.max(0, (h ?? n) - 1));
    else if (e.key === "ArrowRight") setHover((h) => Math.min(n - 1, (h ?? -1) + 1));
    else if (e.key === "Escape") setHover(null);
    else return;
    e.preventDefault();
  };
  const day = hover == null ? null : series[hover];

  return (
    <div className="abx-trend" ref={box}>
      <svg
        className="abx-chart"
        width={W}
        height={H}
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        tabIndex={0}
        aria-label={`${metric.label}, running total per page, ${dayLabel(series[0].iso)} to ${dayLabel(series[n - 1].iso)}. Use the arrow keys to read a day.`}
        onKeyDown={onKey}
        onBlur={() => setHover(null)}
      >
        {[0.5, 1].map((f) => (
          <line key={f} x1={PAD.l} y1={y(top * f)} x2={W - PAD.r} y2={y(top * f)} className="abx-chart__grid" />
        ))}
        <line x1={PAD.l} y1={y(0)} x2={W - PAD.r} y2={y(0)} className="abx-chart__base" />
        {[0, 0.5, 1].map((f) => (
          <text key={f} x={PAD.l - 8} y={y(top * f) + 4} className="abx-chart__tick" textAnchor="end">
            {tick(top * f)}
          </text>
        ))}
        {xTicks.map((i, j) => (
          <text key={i} x={x(i)} y={H - 6} className="abx-chart__tick" textAnchor={j === 0 ? "start" : i === n - 1 ? "end" : "middle"}>
            {dayLabel(series[i].iso)}
          </text>
        ))}
        {keys.map((k) => (
          <path key={k} className={cx("abx-chart__line", `abx-p--${toneOf(keys, k)}`)} d={path(k)} />
        ))}
        {ends.map((e) => (
          <g key={e.k} className={`abx-p--${toneOf(keys, e.k)}`}>
            <circle className="abx-chart__dot" cx={x(e.i)} cy={e.y} r="4" />
            <text className="abx-chart__end" x={x(e.i) + 9} y={e.ly + 4}>
              {e.k}
            </text>
          </g>
        ))}
        {day ? (
          <g className="abx-chart__hover">
            <line className="abx-chart__cross" x1={x(hover)} x2={x(hover)} y1={PAD.t} y2={H - PAD.b} />
            {keys.map((k) => {
              const v = val(day.tot[k]);
              return v == null ? null : (
                <circle key={k} className={cx("abx-chart__dot", `abx-p--${toneOf(keys, k)}`)} cx={x(hover)} cy={y(v)} r="5" />
              );
            })}
          </g>
        ) : null}
        <rect
          className="abx-chart__hit"
          x={PAD.l - 12}
          y={0}
          width={W - PAD.l - PAD.r + 24}
          height={H}
          onPointerMove={(e) => pick(e.clientX, e.currentTarget.ownerSVGElement.getBoundingClientRect())}
          onPointerDown={(e) => pick(e.clientX, e.currentTarget.ownerSVGElement.getBoundingClientRect())}
          onPointerLeave={() => setHover(null)}
        />
      </svg>
      {day ? (
        <div className={cx("abx-tip", x(hover) > W * 0.58 && "is-left")} style={{ left: `${(x(hover) / W) * 100}%` }} role="status">
          <b className="abx-tip__day">{dayLabel(day.iso)} · running total</b>
          {keys.map((k) => {
            const v = val(day.tot[k]);
            return (
              <div key={k} className="abx-tip__row">
                <Badge k={k} keys={keys} />
                <b>{v == null ? "—" : tipValue(v)}</b>
                <small>{madeFrom(metric, day.tot[k], fmt)}</small>
              </div>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

function TrendCard({ metric, pills, onPick, series, pages, keys, nameOf, fmt }) {
  return (
    <Card
      title={`${metric.label} over time`}
      sub="Running total for each page, day by day — hover to read any day."
      actions={
        <div className="abx-pill abx-pill--sm" role="group" aria-label="Measure">
          {pills.map((k) => (
            <button key={k} type="button" className={cx(k === metric.key && "is-on")} aria-pressed={k === metric.key} onClick={() => onPick(k)}>
              {METRIC[k].pill}
            </button>
          ))}
        </div>
      }
    >
      <Trend series={series} keys={keys} metric={metric} fmt={fmt} />
      <div className="abx-legend">
        {pages.map((p) => (
          <span key={p.key} className={cx("abx-legend__key", `abx-p--${toneOf(keys, p.key)}`)}>
            <i className="abx-dot" /> {p.key} · {nameOf(p.key)}
          </span>
        ))}
      </div>
    </Card>
  );
}

/* ==========================================================================
   IS THE SPLIT EVEN? — asked only of the clicks handed out under the share
   that is set now; under SPLIT_FLOOR the rounding outweighs the check.
   ========================================================================== */
const SPLIT_FLOOR = 50;
function splitCheck(pages, served) {
  const clicks = pages.reduce((t, p) => t + p.clicks, 0);
  const live = pages.filter((p) => Number(p.weight) > 0);
  const resting = pages.filter((p) => !Number(p.weight));
  const weight = live.reduce((t, p) => t + (p.weight || 0), 0);
  const takenOf = (p) => Number(served?.[p.key]) || 0;
  const since = live.reduce((t, p) => t + takenOf(p), 0);
  const enough = live.length > 1 && since >= SPLIT_FLOOR && weight > 0;
  const rows = live.map((p) => {
    const meant = weight ? (p.weight || 0) / weight : 0;
    const taken = takenOf(p);
    const got = enough ? (since ? taken / since : 0) : clicks ? p.clicks / clicks : 0;
    return { ...p, meant, taken, got, drift: got - meant };
  });
  const worst = rows.length ? Math.max(...rows.map((r) => Math.abs(r.drift))) : 0;
  const state = live.length < 2 ? "one" : !enough ? "few" : worst > 0.03 ? "off" : "even";
  return { clicks, live, resting, since, enough, rows, worst, state };
}

/* ==========================================================================
   LIVE VISITORS — polled every 10 s while the tab is visible
   ========================================================================== */
const LIVE_EVERY_MS = 10000;
function useLive(load, code) {
  const [state, setState] = useState({ data: null, error: false });
  useEffect(() => {
    setState({ data: null, error: false });
    if (!load || !code) return undefined;
    let alive = true;
    const pull = async () => {
      if (document.visibilityState !== "visible") return;
      try {
        const data = await load(code);
        if (alive) setState({ data, error: false });
      } catch {
        if (alive) setState((s) => ({ data: s.data, error: true }));
      }
    };
    pull();
    const timer = setInterval(pull, LIVE_EVERY_MS);
    const onShow = () => document.visibilityState === "visible" && pull();
    document.addEventListener("visibilitychange", onShow);
    return () => {
      alive = false;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onShow);
    };
  }, [load, code]);
  return state;
}

function LiveTag({ now, k }) {
  if (!now) return null;
  const n = Number(now.now?.[k]) || 0;
  const last30 = Number(now.last30?.[k]) || 0;
  return (
    <span className={cx("abx-livetag", n > 0 && "is-on")} title={`${num(n)} on this page now · ${num(last30)} in the last 30 minutes`}>
      <i className="abx-livedot" aria-hidden="true" />
      {num(n)} live
    </span>
  );
}

function LiveTotal({ now }) {
  if (!now) return null;
  const n = Number(now.total?.now) || 0;
  const last30 = Number(now.total?.last30) || 0;
  return (
    <span className={cx("abx-livetotal", n > 0 && "is-on")} title={`${num(last30)} on the test pages in the last 30 minutes · updates every 10 seconds`}>
      <i className="abx-livedot" aria-hidden="true" />
      <b>{num(n)}</b> on the pages now
    </span>
  );
}

/* ==========================================================================
   THE TOP: test name and state, then four numbers
   ========================================================================== */
const daysBetween = (a, b) => Math.round((new Date(`${b}T00:00:00`) - new Date(`${a}T00:00:00`)) / 864e5) + 1;
const dataDays = (series) => (series.length ? daysBetween(series[0].iso, series[series.length - 1].iso) : 0);
const shareText = (plan) => plan.live.map((p) => p.weight).join("/");
const CHIP_TONE = { good: "good", warn: "warn", quiet: "info" };

function TestHead({ split, plan, labelOf, series, span, waiting }) {
  const st = testState(plan, labelOf);
  const days = dataDays(series);
  return (
    <header className="abx-shead">
      <div className="abx-shead__crumb">
        A/B Testing<span>/</span>
        {split.code}
      </div>
      <div className="abx-shead__row">
        <h2 className="abx-shead__title">{split.name || "Untitled test"}</h2>
        <span className={cx("abx-status", split.active ? "is-live" : "is-paused")}>{split.active ? "Running" : "Paused"}</span>
        {waiting ? null : <Chip tone={CHIP_TONE[st.tone]}>{st.status}</Chip>}
        <span className="abx-shead__meta">
          {days ? `${days} ${days === 1 ? "day" : "days"} of data · since ${dayLabel(series[0].iso)}` : "No data yet"}
          {span ? ` · last ${span} ${span === 1 ? "day" : "days"} shown` : ""}
        </span>
      </div>
    </header>
  );
}

function KeyNumbers({ totals, series, fmt, anySpend }) {
  const days = dataDays(series);
  const cards = [
    { tint: "violet", label: "Clicks", value: num(totals.clicks), sub: days ? `${num(totals.clicks / days)} a day` : "—" },
    { tint: "blue", label: "Leads", value: num(totals.leads), sub: totals.clicks ? `${pct(per(totals.leads, totals.clicks), 2)} of clicks` : "—" },
    { tint: "green", label: "Sales", value: num(totals.conversions), sub: totals.leads ? `${pct(per(totals.conversions, totals.leads), 0)} of leads` : "—" },
    anySpend
      ? { tint: "peach", label: "Spend", value: fmt(totals.spend), sub: totals.leads ? `${fmt(totals.spend / totals.leads)} a lead` : "No leads yet" }
      : { tint: "peach", label: "Revenue", value: fmt(totals.revenue), sub: `${fmt(per(totals.revenue, totals.clicks) || 0)} a click` },
  ];
  return (
    <div className="abx-kcs">
      {cards.map((c) => (
        <div key={c.label} className={cx("abx-kc", `abx-kc--${c.tint}`)}>
          <span className="abx-kc__label">{c.label}</span>
          <b className="abx-kc__value">{c.value}</b>
          <small className="abx-kc__sub">{c.sub}</small>
        </div>
      ))}
    </div>
  );
}

/* ==========================================================================
   SUMMARY: what needs action, and the funnel by page
   ========================================================================== */
function actionItems({ plan, labelOf, control, check, rows, pages }) {
  const items = [];
  const toTests = { label: "Page Tests", to: "splits" };
  const st = testState(plan, labelOf);
  const done = new Set();
  if (st.ship) {
    items.push({
      tone: "green",
      title: `Send all the traffic to ${labelOf(st.ship)}`,
      text: `${st.line} Turn off ${st.off.map((k) => labelOf(k)).join(" and ")}.`,
      link: toTests,
    });
    st.off.forEach((k) => done.add(k));
  } else if (plan.called && plan.picked) {
    const { cmp, row } = plan.picked;
    const loser = cmp.ahead === cmp.key ? row.control : cmp.key;
    done.add(loser);
    items.push({
      tone: "red",
      title: `Turn off ${labelOf(loser)}`,
      text: `Behind ${labelOf(cmp.ahead)} on ${row.label.toLowerCase()}, ${sureText(cmp.luck)} sure.${st.rest ? ` Keep ${st.rest} running — not settled yet.` : ""}`,
      link: toTests,
    });
  }
  retireVerdicts(rows, pages, control)
    .filter((v) => v.ok && !done.has(v.page.key))
    .forEach((v) =>
      items.push({
        tone: "red",
        title: `Turn off ${labelOf(v.page.key)}`,
        text: `Behind ${labelOf(control)} on ${v.step.label.toLowerCase()}, ${sureText(v.cmp.luck)} sure.`,
        link: toTests,
      }),
    );
  if (check.state === "off") {
    items.push({
      tone: "red",
      title: "Clicks are off the set share",
      text: `Up to ${pct(check.worst, 0)} off the ${shareText(plan)} split — the comparison may not be fair until it is fixed.`,
      link: { label: "Full analysis", to: "full" },
    });
  }
  return items.slice(0, 3);
}

function NeedsAction({ items, onGo }) {
  if (!items.length) return null;
  return (
    <Card className="abx-needs-card" title="What needs action" actions={<span className="abx-needs__count">{`${items.length} to review`}</span>}>
      <div className="abx-needs">
        {items.map((it) => (
          <div key={it.title} className={cx("abx-need", `abx-need--${it.tone}`)}>
            <div className="abx-need__row">
              <b className="abx-need__title">{it.title}</b>
              {it.link ? (
                <button type="button" className="abx-need__link" onClick={() => onGo(it.link.to)}>
                  {it.link.label}
                  <ArrowUpRight size={12} aria-hidden="true" />
                </button>
              ) : null}
            </div>
            <span className="abx-need__text">{it.text}</span>
          </div>
        ))}
      </div>
    </Card>
  );
}

const FUNNEL = [
  { key: "clicks", label: "Clicks" },
  { key: "optIns", label: "Opt-ins", of: "clicks" },
  { key: "leads", label: "Leads", of: "optIns" },
  { key: "conversions", label: "Sales", of: "leads" },
];

function FunnelByPage({ pages, keys, nameOf, control, now = null }) {
  const live = pages.filter((p) => p.weight > 0);
  const stepValue = (p, s) => (s.of ? per(p[s.key], p[s.of]) : p.clicks);
  const longest = Object.fromEntries(FUNNEL.map((s) => [s.key, Math.max(0, ...live.map((p) => stepValue(p, s) || 0))]));
  const toSale = (p) => per(p.conversions, p.clicks);
  const bestSale = Math.max(0, ...live.map((p) => toSale(p) || 0));
  const allClicks = pages.reduce((t, p) => t + p.clicks, 0);
  return (
    <Card
      title="Funnel by page"
      sub="Each step as a share of the one before. The longest bar is the best page at that step."
      actions={<LiveTotal now={now} />}
    >
      <div className="abx-funnels">
        {pages.map((p) => (
          <div key={p.key} className={cx("abx-funnel", `abx-p--${toneOf(keys, p.key)}`, !p.weight && "is-off")}>
            <div className="abx-funnel__head">
              <i className="abx-dot" />
              <b title={nameOf(p.key)}>
                {p.key} · {nameOf(p.key)}
              </b>
              <LiveTag now={now} k={p.key} />
              {control === p.key ? <span className="abx-tag">control</span> : null}
            </div>
            {FUNNEL.map((s) => {
              const v = stepValue(p, s);
              const best = live.length > 1 && s.of && v != null && v > 0 && v === longest[s.key];
              return (
                <div key={s.key} className="abx-funnel__step">
                  <div className="abx-funnel__line">
                    <span>{s.label}</span>
                    <b>{num(p[s.key])}</b>
                  </div>
                  <span className="abx-funnel__bar">
                    <i style={{ width: `${longest[s.key] && v ? Math.max(2, (v / longest[s.key]) * 100) : 0}%` }} />
                  </span>
                  <small className={cx(best && "is-best")}>
                    {s.of ? `${pct(v, 1)} of ${UNIT[s.of]}${best ? " · best" : ""}` : `${pct(per(p.clicks, allClicks), 0)} of traffic`}
                  </small>
                </div>
              );
            })}
            <div className={cx("abx-funnel__end", live.length > 1 && toSale(p) > 0 && toSale(p) === bestSale && "is-best")}>
              <span>Click to sale</span>
              <b>{pct(toSale(p), 2)}</b>
            </div>
          </div>
        ))}
      </div>
    </Card>
  );
}

/* ==========================================================================
   FULL ANALYSIS
   ========================================================================== */
function PagesInTest({ pages, keys, nameOf, control, check, now = null }) {
  const rowOf = (k) => check.rows.find((r) => r.key === k) || null;
  const chip =
    check.state === "off"
      ? ["bad", `Split off by up to ${pct(check.worst, 0)}`]
      : check.clicks
        ? { even: ["good", "Split is even"], few: ["quiet", "Too early to check the split"], one: ["quiet", "One page on"] }[check.state]
        : null;
  return (
    <Card
      title="Pages in this test"
      sub="The share of clicks each page was given, and the share it got."
      actions={
        <span className="abx-actions-row">
          <LiveTotal now={now} />
          {chip ? <Chip tone={chip[0]}>{chip[1]}</Chip> : null}
        </span>
      }
    >
      <div className="abx-pages">
        {pages.map((p) => {
          const r = rowOf(p.key);
          return (
            <div key={p.key} className={cx("abx-page", `abx-p--${toneOf(keys, p.key)}`, !p.weight && "is-off")}>
              <div className="abx-page__top">
                <Badge k={p.key} keys={keys} />
                <div className="abx-page__main">
                  <b title={nameOf(p.key)}>{nameOf(p.key)}</b>
                  {p.url ? (
                    <a href={p.url} target="_blank" rel="noreferrer" title={p.url}>
                      {hostOf(p.url)}
                    </a>
                  ) : (
                    <span className="abx-muted">no link</span>
                  )}
                </div>
                {control === p.key ? <span className="abx-tag">control</span> : null}
                <LiveTag now={now} k={p.key} />
              </div>
              {r ? (
                <div className="abx-page__split">
                  <span className="abx-page__bar" title={`Given ${pct(r.meant, 0)} of the clicks, got ${pct(r.got, 1)}`}>
                    <i style={{ width: check.clicks ? `${Math.min(100, r.got * 100)}%` : 0 }} />
                    <em style={{ left: `${Math.min(100, r.meant * 100)}%` }} />
                  </span>
                  <span className="abx-page__nums">
                    <span>
                      Given <b>{pct(r.meant, 0)}</b>
                    </span>
                    {check.clicks ? (
                      <span>
                        Got <b>{pct(r.got, 1)}</b>
                      </span>
                    ) : null}
                  </span>
                </div>
              ) : (
                <span className="abx-page__off">Off — taking no clicks, keeping what it earned</span>
              )}
            </div>
          );
        })}
      </div>
      {check.state === "off" ? (
        <p className="abtest__note abtest__note--warn">
          The clicks since the share was last set did not land on it, so the pages are not getting like-for-like traffic. Read
          the numbers below with care.
        </p>
      ) : null}
    </Card>
  );
}

const REAL_WORD = { "Call it": "Real", Nearly: "Nearly", Leaning: "Leaning", "Too early": "Too early" };

/* The page in front on a row, among live pages — nobody when level. */
function frontOf(m, cells) {
  if (!m.best) return null;
  const vals = cells.filter((c) => c.p.weight > 0 && c.v != null && Number.isFinite(c.v));
  if (vals.length < 2) return null;
  const hi = Math.max(...vals.map((c) => c.v));
  const lo = Math.min(...vals.map((c) => c.v));
  return hi === lo ? null : vals.find((c) => c.v === (m.best === "low" ? lo : hi)).p.key;
}

/* How far the page in front is ahead, and how sure — read off the step's
   control comparison (a rival's own, or the control's widest settled lead). */
function frontGap(row, front, control) {
  if (!row || !front) return null;
  if (front !== control) {
    const cmp = row.against.find((a) => a.key === front);
    return cmp ? { key: front, lift: cmp.lift, sure: cmp.sure } : null;
  }
  const cmp = row.against.filter((a) => a.ahead === control).sort((a, b) => b.luck - a.luck)[0];
  return cmp ? { key: control, lift: cmp.lift, sure: cmp.sure } : null;
}

function StepByStep({ pages, keys, nameOf, control, rows, fmt, totals, anySpend }) {
  if (!rows.length) return <p className="abtest__note">Nothing has come back through any of the pages yet.</p>;
  const shown = METRICS.filter((m) => !m.needsSpend || anySpend);
  return (
    <div className="abx-scroll">
      <table className="abx-table abx-table--steps">
        <thead>
          <tr>
            <th className="abx-left">Step</th>
            {pages.map((p) => (
              <th key={p.key} className="num">
                <span className="abx-th-page">
                  <Badge k={p.key} keys={keys} />
                  <span>{nameOf(p.key)}</span>
                </span>
              </th>
            ))}
            <th className="num">In front</th>
            <th className="abx-left">Real gap?</th>
          </tr>
        </thead>
        <tbody>
          {shown.map((m) => {
            const cells = pages.map((p) => ({ p, v: valueOf(m, p) }));
            const front = frontOf(m, cells);
            const row = (m.step && rows.find((r) => r.key === m.step)) || null;
            const gap = frontGap(row, front, control);
            return (
              <tr key={m.key} className={cx(m.headline && "is-key")}>
                <td className="abx-left">
                  <span className="abx-step">
                    {m.label}
                    {m.headline ? <span className="abx-tag">key</span> : null}
                  </span>
                </td>
                {cells.map(({ p, v }) => (
                  <td key={p.key} className={cx("num", "is-rate", front === p.key && "is-best", !p.weight && "is-offcell")}>
                    <span>{showValue(m, v, fmt)}</span>
                    <small className="abx-sub">{madeFrom(m, p, fmt, totals)}</small>
                  </td>
                ))}
                <td className="num">
                  {gap ? (
                    <span className="abx-ahead">
                      <Badge k={gap.key} keys={keys} />
                      {gap.lift != null && Number.isFinite(gap.lift) ? signed(gap.lift) : ""}
                    </span>
                  ) : front ? (
                    <span className="abx-ahead">
                      <Badge k={front} keys={keys} />
                    </span>
                  ) : (
                    <span className="abx-muted">{row ? "Level" : "—"}</span>
                  )}
                </td>
                <td className="abx-left">
                  {gap ? (
                    <span title={`A gap this big would turn up by luck ${gap.sure.words}.`}>
                      <Chip tone={gap.sure.tone}>{REAL_WORD[gap.sure.label] || gap.sure.label}</Chip>
                    </span>
                  ) : (
                    <span className="abx-muted">—</span>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function SampleBar({ plan, labelOf }) {
  if (!plan.picked) return null;
  if (plan.called) {
    return (
      <div className="abx-sample is-done">
        <div className="abx-sample__top">
          <span>Clicks to a call</span>
          <b>Enough</b>
        </div>
        <div className="abx-sample__bar">
          <i style={{ width: "100%" }} />
        </div>
        <small>We are 95% sure on {plan.picked.row.label.toLowerCase()}.</small>
      </div>
    );
  }
  if (plan.need == null) {
    return (
      <div className="abx-sample">
        <div className="abx-sample__top">
          <span>Clicks to a call</span>
          <b>—</b>
        </div>
        <small>No gap yet to size the sample against.</small>
      </div>
    );
  }
  const done = Math.round((plan.progress || 0) * 100);
  return (
    <div className="abx-sample">
      <div className="abx-sample__top">
        <span>Clicks to a call</span>
        <b>{done}%</b>
      </div>
      <div className="abx-sample__bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={done} aria-label="Clicks to a call">
        <i style={{ width: `${Math.max(2, done)}%` }} />
      </div>
      <small>
        {plan.short
          ? `${labelOf(plan.slowest.key)} has ${num(plan.slowest.clicks)} of about ${num(plan.need)}${
              plan.daysLeft ? ` · about ${plan.daysLeft} ${plan.daysLeft === 1 ? "day" : "days"} to go` : ""
            }`
          : `Every page has the ${num(plan.need)} clicks this gap needs — the gap is what is too small.`}
      </small>
    </div>
  );
}

const WHY_SHORT = (why, control) =>
  ({
    "it is not behind the control": `Not behind ${control} so far`,
    "it is still under the click floor": "Needs more clicks",
    "the gap is still inside the noise": "Too early to tell",
    "nothing has come back through it yet": "No data yet",
  })[why] || "Still being tested";

function leadAdvice(plan, labelOf) {
  const st = testState(plan, labelOf);
  if (!plan.called) {
    return {
      tone: "info",
      title: "Keep it running",
      text: plan.picked
        ? plan.thin.length
          ? "Some pages don't have enough clicks to compare yet."
          : "No page is far enough ahead to move money on yet."
        : "Nothing separates the pages yet.",
    };
  }
  if (st.ship) return { tone: "good", title: `Send all the traffic to ${labelOf(st.ship)}`, text: st.line };
  const off = st.off.map((k) => labelOf(k)).join(" and ");
  const winner = plan.picked.cmp.ahead;
  return {
    tone: "good",
    title: `Turn off ${off}`,
    text:
      st.status === "Control holding"
        ? `Nothing beats ${labelOf(winner)} yet.${st.rest ? ` Keep ${st.rest} running.` : ""}`
        : `${labelOf(winner)} is winning.${st.rest ? ` Keep testing ${st.rest} against it.` : ""}`,
  };
}

/* One line per live page: what happens to it now. */
function pageVerdicts({ plan, rows, pages, control }) {
  const byKey = new Map(retireVerdicts(rows, pages, control).map((v) => [v.page.key, v]));
  const call = plan.called ? plan.picked : null;
  const winner = call ? call.cmp.ahead : null;
  const loser = call ? (winner === call.cmp.key ? call.row.control : call.cmp.key) : null;
  const step = call ? call.row.label.toLowerCase() : "";
  return pages
    .filter((p) => p.weight > 0)
    .map((p) => {
      const v = byKey.get(p.key);
      if (p.key === loser) return { key: p.key, tone: "bad", label: "Turn off", text: `Behind ${winner} on ${step}` };
      if (v?.ok) return { key: p.key, tone: "bad", label: "Turn off", text: `Behind ${control} on ${v.step.label.toLowerCase()}` };
      if (p.key === winner && winner !== control) return { key: p.key, tone: "good", label: "Winner", text: `Ahead of ${loser} on ${step}` };
      if (p.key === control) {
        return { key: p.key, tone: "info", label: "Control", text: winner === control ? `Ahead of ${loser} on ${step}` : "What the others are measured against" };
      }
      return {
        key: p.key,
        tone: "quiet",
        label: "Keep",
        text: winner && winner !== control ? `Still being tested against ${winner}` : WHY_SHORT(v?.why, control),
      };
    });
}

function WhatToDo({ plan, rows, pages, keys, nameOf, labelOf, control, onGo }) {
  const lead = leadAdvice(plan, labelOf);
  const list = pageVerdicts({ plan, rows, pages, control });
  return (
    <Card title="What to do" className="abx-plan">
      <div className={cx("abx-plan__lead", `is-${lead.tone}`)}>
        <b>{lead.title}</b>
        <span>{lead.text}</span>
      </div>
      <SampleBar plan={plan} labelOf={labelOf} />
      <ul className="abx-plist">
        {list.map((r) => (
          <li key={r.key} className={cx("abx-plist__row", `abx-p--${toneOf(keys, r.key)}`)}>
            <Badge k={r.key} keys={keys} />
            <span className="abx-plist__main">
              <b title={nameOf(r.key)}>{nameOf(r.key)}</b>
              <small>{r.text}</small>
            </span>
            <Chip tone={r.tone}>{r.label}</Chip>
          </li>
        ))}
      </ul>
      <button type="button" className="abx-need__link abx-plan__link" onClick={() => onGo("splits")}>
        Change shares or turn pages off on Page Tests
        <ArrowUpRight size={12} aria-hidden="true" />
      </button>
    </Card>
  );
}

/* By ad — busiest first, eight until asked for all. */
const ADS_SHOWN = 8;
function ByAd({ result, keys, nameOf }) {
  const [all, setAll] = useState(false);
  if (!result.ads.length) return <p className="abtest__note">No clicks have been tied to an ad yet.</p>;
  const ranked = result.ads
    .map((row) => ({ row, clicks: row.pages.reduce((t, p) => t + p.clicks, 0) }))
    .sort((a, b) => b.clicks - a.clicks || a.row.adNumber.localeCompare(b.row.adNumber));
  const shown = all ? ranked : ranked.slice(0, ADS_SHOWN);
  return (
    <>
      <div className="abx-scroll">
        <table className="abx-table abx-table--ads">
          <thead>
            <tr>
              <th className="abx-left">Ad</th>
              <th className="num">Clicks</th>
              {keys.map((k) => (
                <th key={k} className="num">
                  <span className="abx-th-page">
                    <Badge k={k} keys={keys} /> {nameOf(k)}
                  </span>
                </th>
              ))}
              <th className="num">In front</th>
            </tr>
          </thead>
          <tbody>
            {shown.map(({ row, clicks }) => {
              const cells = keys.map((k) => row.pages.find((p) => p.key === k) || { clicks: 0, optIns: 0, leads: 0, conversions: 0 });
              const rates = cells.map((c) => (c.clicks ? c.leads / c.clicks : null));
              const scored = rates.map((r, i) => ({ key: keys[i], rate: r })).filter((r) => r.rate != null);
              const hi = scored.length ? Math.max(...scored.map((r) => r.rate)) : null;
              const lo = scored.length ? Math.min(...scored.map((r) => r.rate)) : null;
              const best = scored.length > 1 && hi !== lo ? scored.find((r) => r.rate === hi).key : null;
              return (
                <tr key={row.adNumber}>
                  <td className="abx-left">
                    <code className="abx-code">{row.adNumber}</code>
                  </td>
                  <td className="num abx-muted">{num(clicks)}</td>
                  {cells.map((c, i) => (
                    <td key={keys[i]} className={cx("num", "is-rate", best === keys[i] && "is-best")}>
                      <span>{pct(rates[i], 1)}</span>
                      <small className="abx-sub">
                        {num(c.leads)} of {num(c.clicks)}
                        {c.conversions ? ` · ${num(c.conversions)} sold` : ""}
                      </small>
                    </td>
                  ))}
                  <td className="num">{best ? <Badge k={best} keys={keys} /> : <span className="abx-muted">level</span>}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {ranked.length > ADS_SHOWN ? (
        <button type="button" className="abx-more" onClick={() => setAll(!all)} aria-expanded={all}>
          {all ? `Show the busiest ${ADS_SHOWN} only` : `Show all ${ranked.length} ads`}
        </button>
      ) : null}
    </>
  );
}

/* ========================================================================== */

/* `figures` / `onQuery` (rebuild phase 3): the native page reads the picked dates and test from
   onQuery and hands back the server's answer (figures.js abtestFigures) — given, the rows are
   not read here at all. */
export default function AbTest({ data, leadRows = [], spendRows = [], clicks = null, loadLive = null, fmt = (n) => String(n), figures = null, onQuery = null }) {
  const splits = useMemo(() => (data.splits || []).filter((s) => s.code), [data.splits]);
  const presetsFor = React.useCallback(() => buildPresets(todayIso()), []);
  const [{ from, to }, setRange] = useLocalRange("adfarmer.abTestRange", presetsFor);
  const codes = useMemo(() => splits.map((s) => s.code), [splits]);
  const [picked, setPicked] = useLocalPick("adfarmer.abTestCode", codes, codes[0]);
  const [metricKey, setMetricKey] = useLocalPick("adfarmer.abTestMetric", CHART_KEYS, "leadsPerClick");
  const [mode, setMode] = useLocalPick("adfarmer.abTestMode", ["summary", "full"], "summary");
  const [execMetric, setExecMetric] = useLocalPick("adfarmer.abTestExecMetric", ["auto", ...SUMMARY_PILLS], "auto");

  const split = splits.find((s) => s.code === picked) || splits[0] || null;
  const live = useLive(loadLive, split?.code);
  const conversionValue = Number(data.settings?.conversionValue) || 0;
  useEffect(() => { onQuery?.({ from, to, code: split?.code || "" }); }, [onQuery, from, to, split?.code]);

  const dated = useMemo(() => filterByDate(leadRows || [], from, to).rows, [leadRows, from, to]);
  const datedSpend = useMemo(() => filterSpendByDate(spendRows || [], from, to), [spendRows, from, to]);
  const tally = useMemo(() => tallyWithin(clicks, from, to), [clicks, from, to]);
  const spendByAd = useMemo(() => {
    const map = new Map();
    (datedSpend || []).forEach((r) => {
      if (!r.adNumber) return;
      const key = String(r.adNumber).toUpperCase();
      map.set(key, (map.get(key) || 0) + (Number(r.spend) || 0));
    });
    return map;
  }, [datedSpend]);
  const codeByAd = useMemo(() => codesByAd(data.ads), [data.ads]);
  const result = useMemo(
    () => (figures ? figures.result : split ? splitResult(split, { leads: dated, tally, spendByAd, codeByAd, conversionValue }) : null),
    [figures, split, dated, tally, spendByAd, codeByAd, conversionValue],
  );

  /* Running totals per page, one point per day with clicks or leads —
     walked forward once, every count kept so the chart can draw any rate. */
  const { series, clickDayCount } = useMemo(() => {
    if (figures) return { series: figures.series, clickDayCount: figures.clickDayCount };
    if (!split) return { series: [], clickDayCount: 0 };
    const keys = split.pages.map((p) => p.key);
    const byClick = clickDays(tally, split.code);
    const byLead = leadDays(dated, { code: split.code, codeByAd, conversionValue });
    const clickOn = new Map(byClick.map((d) => [d.iso, d]));
    const leadOn = new Map(byLead.map((d) => [d.iso, d]));
    const isos = [...new Set([...clickOn.keys(), ...leadOn.keys()])].sort();
    const run = Object.fromEntries(keys.map((k) => [k, { clicks: 0, optIns: 0, leads: 0, conversions: 0, revenue: 0 }]));
    return {
      series: isos.map((iso) => {
        const c = clickOn.get(iso);
        const l = leadOn.get(iso);
        keys.forEach((k) => {
          const t = run[k];
          t.clicks += c?.[k] || 0;
          t.optIns += l?.[k]?.optIns || 0;
          t.leads += l?.[k]?.leads || 0;
          t.conversions += l?.[k]?.conversions || 0;
          t.revenue += l?.[k]?.revenue || 0;
        });
        return { iso, tot: Object.fromEntries(keys.map((k) => [k, { ...run[k] }])) };
      }),
      clickDayCount: byClick.length,
    };
  }, [figures, split, tally, dated, codeByAd, conversionValue]);

  const head = (
    <div className="page-head page-head--tight abx-head">
      <div>
        <h1 className="page-head__title">A/B Testing</h1>
        <p className="page-head__sub">One page test, step by step — and how much of it to believe.</p>
      </div>
      {split ? (
        <div className="row abtest__controls">
          <div className="abx-pill abx-mode" role="group" aria-label="View">
            {[
              ["summary", "Summary"],
              ["full", "Full analysis"],
            ].map(([k, label]) => (
              <button key={k} type="button" className={cx(mode === k && "is-on")} aria-pressed={mode === k} onClick={() => setMode(k)}>
                {label}
              </button>
            ))}
          </div>
          {splits.length > 1 ? (
            <select className="select" value={split.code} onChange={(e) => setPicked(e.target.value)}>
              {splits.map((s) => (
                <option key={s.id || s.code} value={s.code}>
                  {s.code} · {s.name || "Untitled test"}
                </option>
              ))}
            </select>
          ) : null}
          <SpanPicker from={from} to={to} onChange={(a, b) => setRange(a, b)} />
        </div>
      ) : null}
    </div>
  );

  if (!splits.length) {
    return (
      <div className="abx">
        {head}
        <Empty>
          No page tests yet. Make one on Page Tests — two to four landing pages and a share — then point an ad at it in the UTM
          Builder. This screen fills itself from the first click.
        </Empty>
      </div>
    );
  }

  const pages = result.pages;
  const keys = split.pages.map((p) => p.key);
  const labelOf = (key) => {
    const page = split.pages.find((p) => p.key === key);
    return page?.label ? `${key} · ${page.label}` : `Page ${key}`;
  };
  const nameOf = (key) => {
    const page = split.pages.find((p) => p.key === key);
    return page?.label ? page.label : `Page ${key}`;
  };
  /* The control is the first page still live — page A until A is turned off. */
  const control = pages.find((p) => p.weight > 0) || pages[0] || null;
  const rivals = control ? pages.filter((p) => p.key !== control.key) : [];
  const rows = control && rivals.length ? STEPS.map((s) => stepRow(s, control, rivals)).filter(Boolean) : [];
  const anySpend = result.totals.spend > 0;
  const span = countDays(from, to);
  const waiting = !result.totals.clicks;
  const plan = makePlan(rows, pages, clickDayCount);
  const check = splitCheck(pages, figures ? figures.served : servedFor(tally, split.code));
  const totals = result.totals;
  const now = live.error ? null : live.data;

  /* "Full analysis" switches view here; anything else is another tab. */
  const go = (to) => {
    if (to === "full") setMode("full");
    else window.dispatchEvent(new CustomEvent("adfarmer:goto", { detail: to }));
  };

  const waitCard = (
    <Card className="abx-wait">
      <div className="abx-wait__icon">
        <Clock size={22} />
      </div>
      <div>
        <h3 className="abx-card__title">Waiting for the first click</h3>
        <p className="abx-wait__text">
          The link starts sharing people between the {pages.filter((p) => p.weight > 0).length} pages the moment an ad uses it
          {span ? " in this date range" : ""}. Then this screen fills in on its own.
        </p>
        <ol className="abx-wait__steps">
          <li>
            <b>Point an ad at the test.</b> Pick <code className="abx-code">{split.code}</code> as the link in the UTM Builder.
          </li>
          <li>
            <b>Let it run.</b> Each page needs about {num(MIN_CLICKS)} clicks before a difference is worth reading.
          </li>
          <li>
            <b>Come back for the verdict.</b> Page-by-page numbers, how sure each gap is, and which page to keep.
          </li>
        </ol>
      </div>
    </Card>
  );

  const top = (
    <>
      {head}
      <TestHead split={split} plan={plan} labelOf={labelOf} series={series} span={span} waiting={waiting} />
      <KeyNumbers totals={totals} series={series} fmt={fmt} anySpend={anySpend} />
    </>
  );

  if (mode === "summary") {
    /* The summary chart follows the finding: sales per click once the call is
       about sales, else leads per click — unless a pill was picked. */
    const auto = plan.picked && SUMMARY_PILLS.includes(plan.picked.row.key) ? plan.picked.row.key : "leadsPerClick";
    const shown = execMetric === "auto" ? auto : execMetric;
    return (
      <div className="abx abx--flat">
        {top}
        {waiting ? (
          waitCard
        ) : (
          <>
            <NeedsAction items={actionItems({ plan, labelOf, control: control?.key, check, rows, pages })} onGo={go} />
            <div className="abx-sgrid">
              <TrendCard metric={METRIC[shown]} pills={SUMMARY_PILLS} onPick={setExecMetric} series={series} pages={pages} keys={keys} nameOf={nameOf} fmt={fmt} />
              <FunnelByPage pages={pages} keys={keys} nameOf={nameOf} control={control?.key} now={now} />
            </div>
            <button type="button" className="abx-cta" onClick={() => setMode("full")}>
              <span>
                <b>See the full analysis</b>
                <small>Every step of the funnel, each ad, the split check and what to do next</small>
              </span>
              <ArrowRight size={18} aria-hidden="true" />
            </button>
          </>
        )}
      </div>
    );
  }

  return (
    <div className="abx abx--flat">
      {top}
      <PagesInTest pages={pages} keys={keys} nameOf={nameOf} control={control?.key} check={check} now={now} />
      {waiting ? (
        waitCard
      ) : (
        <>
          <Card
            title="Step by step"
            sub="Every step of the funnel, page by page. Green is the page in front; “Real gap?” turns to Real once we are 95% sure."
          >
            <StepByStep pages={pages} keys={keys} nameOf={nameOf} control={control?.key} rows={rows} fmt={fmt} totals={totals} anySpend={anySpend} />
            <p className="abtest__note">
              {anySpend
                ? "Meta bills the ad, not the page, so spend is shared between the pages by the clicks each one took."
                : "No spend matched these ads in this window, so only what came back is shown."}
            </p>
          </Card>
          <div className="abx-sgrid">
            <TrendCard metric={METRIC[metricKey] || METRIC.leadsPerClick} pills={FULL_PILLS} onPick={setMetricKey} series={series} pages={pages} keys={keys} nameOf={nameOf} fmt={fmt} />
            <WhatToDo plan={plan} rows={rows} pages={pages} keys={keys} nameOf={nameOf} labelOf={labelOf} control={control?.key} onGo={go} />
          </div>
          <Card title="By ad" sub={`Leads per click for each ad on each page · busiest first · ${result.ads.length} ${result.ads.length === 1 ? "ad" : "ads"}`}>
            <ByAd result={result} keys={keys} nameOf={nameOf} />
          </Card>
        </>
      )}
    </div>
  );
}
