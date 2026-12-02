/* ==========================================================================
   THE COCKPIT

   The top of the Dashboard: the money, the month, the shape of the last
   thirty days, and what is waiting on a decision — dark, because this is
   the one screen that gets opened ten times a day and glanced at rather
   than read, and on a dark ground a number carries further than a word.

   Every figure comes from lib/cockpit.js, which reads the same snapshot
   the rest of the app reads. Nothing here computes; it only draws.
   ========================================================================== */

import PageInfo from "./pageinfo.jsx";
import React, { useMemo, useState } from "react";
import { ArrowDownRight, ArrowUpRight, Check, Minus, Pencil } from "lucide-react";
import { LANES, WAITING, pace as paceOf, series as seriesOf, tiles as tilesOf, todayLine, waitingCount } from "../lib/cockpit.js";
import { cx, useMinute, useWidth } from "./bits.jsx";
import { countDays, formatDay, spanRange } from "../lib/daterange.js";
import SpanPicker from "./spanpicker.jsx";
import DateRange from "./daterange.jsx";
import { pace as dayPace, suggestedDayTarget } from "../lib/pace.js";
import CockpitPanels, { Creative, Weekdays } from "./cockpitpanels.jsx";

/* ---- saying a number ----------------------------------------------------
   Rupees in the Indian grouping, and never a decimal on a figure this size:
   "₹27,983" is read at a glance, "₹27,983.40" is read twice. */
const money = (v) => (v == null ? "—" : `₹${Math.round(v).toLocaleString("en-IN")}`);
const short = (v) => {
  if (v == null) return "—";
  const n = Math.round(v);
  if (Math.abs(n) >= 100000) return `₹${(n / 100000).toFixed(1)}L`;
  if (Math.abs(n) >= 10000) return `₹${Math.round(n / 1000)}k`;
  return `₹${n.toLocaleString("en-IN")}`;
};
const pct = (v) => (v == null ? null : `${v > 0 ? "+" : ""}${Math.round(v * 100)}%`);

function Delta({ value, tone, was }) {
  /* Nothing to compare against at all — the 14 and 30 day windows have no
     window behind them — so nothing is said. An empty week before is a
     different thing, and is worth saying. */
  if (value == null && was == null) return null;
  // Not "the week before": the window may be a fortnight or a month.
  if (value == null) return <span className="kpi__delta kpi__delta--none">nothing before it</span>;
  const Icon = Math.abs(value) < 0.005 ? Minus : value > 0 ? ArrowUpRight : ArrowDownRight;
  return (
    <span className={cx("kpi__delta", `kpi__delta--${tone}`)}>
      <Icon size={11} />
      {pct(value)}
    </span>
  );
}

/* ---- one measure --------------------------------------------------------- */
function Kpi({ tile, spark }) {
  const value =
    tile.key === "roas"
      ? tile.value == null
        ? "—"
        : tile.value.toFixed(2)
      : tile.money
        ? tile.key === "spend" || tile.key === "cac"
          ? short(tile.value)
          : money(tile.value)
        // A plain count, grouped: 4590 opt-ins reads as 4,590.
        : tile.value == null
          ? "—"
          : tile.value.toLocaleString("en-IN");

  return (
    <div className={cx("kpi", `kpi--${tile.key}`)} title={tile.hint}>
      <div className="kpi__label">{tile.label}</div>
      <div className="kpi__value">{value}</div>
      <div className="kpi__foot">
        <Delta value={tile.pct} tone={tile.tone} was={tile.was} />
        {tile.key === "sales" && tile.extra != null && (
          <span className="kpi__extra" title="Spend ÷ programme sales: what one customer cost to win (Final CAC)">{short(tile.extra)} a sale</span>
        )}
      </div>
      {/* Along the foot of the tile rather than tucked beside the change.
          At 54px it was a squiggle in a corner with a third of the tile
          empty under it; across the whole width it is a shape you can
          actually read the week off. */}
      {spark}
    </div>
  );
}

/* The measure across the window, along the foot of its tile.

   Stretched to whatever width the tile has rather than drawn at a fixed
   size, which is the one thing that makes it worth having: the five sit
   side by side and the same week has the same shape across all of them.
   The stretch is uniform, and the stroke is told not to scale with it, so
   a wide tile gets a wider chart rather than a fatter line. */
const SPARK = { w: 100, h: 30 };

function Spark({ values, tone }) {
  const nums = values.filter((v) => v != null);
  if (nums.length < 2) return null;
  const hi = Math.max(...nums);
  const lo = Math.min(...nums);
  /* A week that never moved — no sales at all, so ROAS flat on nought — is
     drawn through the MIDDLE, not along the floor. Scaled against a span of
     one it sat on the bottom edge as a sliver, which reads as a chart that
     failed to draw rather than as a week where nothing happened. */
  const flat = hi === lo;
  const span = hi - lo || 1;
  const pad = 4;
  const at = (v, i) => ({
    x: (i / (values.length - 1)) * SPARK.w,
    y: flat ? SPARK.h / 2 : SPARK.h - pad - ((v - lo) / span) * (SPARK.h - pad * 2),
  });
  const points = values.map((v, i) => (v == null ? null : at(v, i))).filter(Boolean);
  const line = points.map((p, i) => `${i === 0 ? "M" : "L"}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
  const area = `${line} L${points[points.length - 1].x.toFixed(1)},${SPARK.h} L${points[0].x.toFixed(1)},${SPARK.h} Z`;

  return (
    <svg
      className={cx("kpispark", `kpispark--${tone}`)}
      viewBox={`0 0 ${SPARK.w} ${SPARK.h}`}
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      <path className="kpispark__area" d={area} />
      <path className="kpispark__line" d={line} fill="none" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/* ---- the month and today ------------------------------------------------
   One calm card: how many leads this month against the target, whether that
   is ahead of or behind where the target says it should be by now, each week
   of the month against what it was asked for, and today on its own clock.

   The target is editable here. It is the same target the board keeps on its
   own card — see setMonthTarget — so the two can never disagree, and a target
   set here appears there like anything else you own. */
const dayLabel = (iso) =>
  new Date(`${iso}T00:00:00`).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
const dateSpan = (from, to) =>
  from.slice(0, 7) === to.slice(0, 7) ? `${Number(from.slice(8, 10))}–${dayLabel(to)}` : `${dayLabel(from)} – ${dayLabel(to)}`;
const grouped = (n) => (n == null ? "—" : Number(n).toLocaleString("en-IN"));

function PaceCard({ pace, today, onTarget }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const now = useMinute();
  if (!pace) return null;

  const dayWanted = pace.dayTarget ?? (pace.target != null ? suggestedDayTarget({ needPerDay: pace.needPerDay }) : null);
  const day = dayWanted ? dayPace(dayWanted, today?.leads || 0, now) : null;
  const clock = now.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", hour12: true }).toLowerCase();
  const hasTarget = pace.target != null && pace.target > 0;
  // A month at its target is MET — said in green the moment it closes, not merely "on course".
  const hit = hasTarget && pace.leads >= pace.target;
  const state = hit ? "done" : pace.willMake === null ? "none" : pace.willMake ? "good" : "bad";
  const done = hasTarget ? Math.min(1, pace.leads / pace.target) : 0;
  // Where the target says the month should stand by tonight: the mark to beat.
  const mark = hasTarget && pace.expected != null ? Math.min(1, pace.expected / pace.target) : null;
  const weeks = hasTarget && (pace.weeks || []).length > 1 ? pace.weeks : null;

  const open = () => {
    setDraft(pace.target ? String(pace.target) : "");
    setEditing(true);
  };
  const commit = () => {
    setEditing(false);
    const n = Math.max(0, Math.round(Number(draft) || 0));
    if (n !== (pace.target || 0)) onTarget?.(n);
  };

  return (
    <div className={cx("ckpace", `ckpace--${state}`)}>
      <div className="ckpace__head">
        <span className="ckcard__title">{pace.card || "This month"}</span>
        {editing ? (
          <input
            className="ckpace__input"
            type="number"
            min="0"
            step="10"
            autoFocus
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={commit}
            onKeyDown={(e) => {
              if (e.key === "Enter") commit();
              if (e.key === "Escape") setEditing(false);
            }}
            aria-label="Leads wanted this month"
          />
        ) : (
          <button type="button" className="ckpace__target" onClick={open} title="Set the month's lead target">
            {hasTarget ? <>Target {grouped(pace.target)}</> : "Set a target"}
            <Pencil size={10} />
          </button>
        )}
      </div>

      <div className="ckpace__main">
        <b className="ckpace__big">{grouped(pace.leads)}</b>
        <span className="ckpace__of">{hasTarget ? `of ${grouped(pace.target)} leads` : "leads this month"}</span>
        {hasTarget && pace.ahead != null && !hit && (
          <span className={cx("ckpace__vs", pace.ahead >= 0 ? "is-good" : "is-bad")}>
            {pace.ahead >= 0 ? <ArrowUpRight size={11} /> : <ArrowDownRight size={11} />}
            {grouped(Math.abs(pace.ahead))} {pace.ahead >= 0 ? "ahead of" : "behind"} pace
          </span>
        )}
        {hit && <span className="ckpace__vs is-good"><Check size={11} /> target met</span>}
      </div>

      {hasTarget && (
        <div className="ckpace__bar" role="img" aria-label={`${pace.leads} of ${pace.target} leads`}>
          <span className="ckpace__done" style={{ width: `${done * 100}%` }} />
          {mark != null && <span className="ckpace__mark" style={{ left: `${mark * 100}%` }} title={`Where the target says the month should be by today: ${grouped(pace.expected)}`} />}
        </div>
      )}

      <div className="ckpace__facts">
        <span><b>{pace.perDay}</b> a day so far</span>
        <span><b>{grouped(pace.projected)}</b> by month end</span>
        {hasTarget && pace.needPerDay != null && pace.daysLeft > 0 && !hit && (
          <span>needs <b>{pace.needPerDay}</b> a day for the last {pace.daysLeft}</span>
        )}
      </div>

      {/* Each week against what it was asked for — see THE WEEKS, EACH ASKED FOR WHAT IS LEFT. */}
      {weeks && (
        <div className="ckweeks">
          {weeks.map((w) => {
            const tone = w.now ? "now" : w.made === true ? "made" : w.made === false ? "missed" : "idle";
            return (
              <div
                key={w.n}
                className={cx("ckweek", `ckweek--${tone}`)}
                title={`Week ${w.n} · ${dateSpan(w.from, w.to)} · ${w.leads} of ${w.want}${w.now ? " · still running" : w.made === true ? " · made" : w.made === false ? ` · ${w.want - w.leads} short` : ""}`}
              >
                <span className="ckweek__lab">Wk {w.n}</span>
                <span className="ckweek__bar"><i style={{ width: `${Math.round((w.share || 0) * 100)}%` }} /></span>
                <span className="ckweek__n"><b>{w.leads}</b>/{w.want}</span>
              </div>
            );
          })}
        </div>
      )}

      {/* TODAY, ON ITS OWN CLOCK — unfinished, so never set against a whole yesterday. */}
      <div className="ckpace__today">
        {day ? (
          <>
            <div className="ckpace__dayhead">
              <span className="ckcard__sub">Today</span>
              <span className="ckpace__dayn">
                <b>{day.actual}</b> of {day.target} leads
              </span>
              <span
                className={cx("ckpace__daypill", day.remaining === 0 ? "is-done" : day.onTrack ? "is-good" : "is-bad")}
                title={day.remaining > 0 ? `${day.expected} due by ${clock} · ${day.remaining} to go · ${day.needPerHour.toFixed(1)} an hour for the ${day.hoursLeft.toFixed(1)} hours left` : "Today's target is in"}
              >
                {day.remaining === 0 ? "done" : day.onTrack ? (day.ahead ? `${day.ahead} ahead` : "on pace") : `${day.behind} behind`}
              </span>
            </div>
            <div className="ckpace__daybar">
              <span className="ckpace__daydone" style={{ width: `${Math.min(100, (day.actual / Math.max(1, day.target)) * 100)}%` }} />
              <span className="ckpace__daynow" style={{ left: `${Math.min(100, day.through * 100)}%` }} title={`Now: ${day.expected} should be in by ${clock}`} />
            </div>
          </>
        ) : (
          <div className="ckpace__dayhead"><span className="ckcard__sub">Today</span></div>
        )}
        {today && (
          <div className="ckpace__dayfacts" title="Today is still running, so none of this is set against a whole yesterday">
            {money(today.spend)} spent · {today.optIns} opt-ins · {today.leads} leads
            {today.cpl != null ? ` · ${money(today.cpl)} CPL` : ""}
            <span> · yesterday {today.yesterday?.leads ?? 0} leads for {money(today.yesterday?.spend)}</span>
          </div>
        )}
      </div>
    </div>
  );
}

/* ---- day by day ------------------------------------------------------------
   SPEND AS BARS, LEADS AND CONVERSIONS AS LINES, ON ONE PLOT.

   The combo chart the team reads in Ads Manager and in their sheets: spend
   is the bars, on the ₹ scale at the right; leads and conversions are the
   lines, on the count scale at the left. Two scales on one plot can make
   one shape look like the cause of the other, so each scale is named at its
   top, both count in round steps over the same five gridlines, and the
   pointer reads all three figures for the day in words. Conversions are
   programme sales — the Sales tile. */
const CC = { left: 36, right: 52, top: 34, plotH: 228, bottom: 22, r: 4 };

// A bar with a rounded data end and square feet on its baseline.
const barPath = (left, w, top, base) => {
  const h = base - top;
  if (h <= 0.2 || w <= 0) return "";
  const rad = Math.min(CC.r, h, w / 2);
  return `M${left},${base} L${left},${top + rad} Q${left},${top} ${left + rad},${top} L${left + w - rad},${top} Q${left + w},${top} ${left + w},${top + rad} L${left + w},${base} Z`;
};
// On an axis there is room for "₹4k", not "₹4,000".
const compact = (v) => (v >= 1000 ? `₹${+(v / 1000).toFixed(v >= 10000 ? 0 : 1)}k` : `₹${Math.round(v)}`);
const count = (k, one, many) => `${grouped(k)} ${k === 1 ? one : many}`;
// A round step that covers `max` in four gridlines: 1, 2, 2.5 or 5 × 10ⁿ (whole numbers for counts).
const niceStep = (max, whole) => {
  const raw = Math.max(max, 1) / 4;
  const p = 10 ** Math.floor(Math.log10(raw));
  for (const m of whole ? [1, 2, 5, 10] : [1, 2, 2.5, 5, 10]) {
    const s = m * p;
    if (whole && s < 1) continue;
    if (s >= raw) return s;
  }
  return 10 * p;
};

function ComboCard({ rows }) {
  const [hover, setHover] = useState(null);
  const [box, width] = useWidth();
  if (!rows.length) return null;

  const W = Math.max(280, width || 640);
  const n = rows.length;
  const val = (r, k) => Number(r[k]) || 0;
  const total = (k) => rows.reduce((s, r) => s + val(r, k), 0);
  const spent = total("spend");
  const leads = total("leads");
  const sales = total("sales");

  const cStep = niceStep(Math.max(...rows.flatMap((r) => [val(r, "leads"), val(r, "sales")])), true);
  const sStep = niceStep(Math.max(...rows.map((r) => val(r, "spend"))), false);
  const cMax = cStep * 4;
  const sMax = sStep * 4;

  const inner = W - CC.left - CC.right;
  const step = inner / n;
  const mid = (i) => CC.left + (i + 0.5) * step;
  const base = CC.top + CC.plotH;
  const H = base + CC.bottom;
  const yC = (v) => base - (v / cMax) * CC.plotH;
  const yS = (v) => base - (v / sMax) * CC.plotH;
  const barW = Math.min(64, Math.max(4, step * 0.5));
  const line = (k) => rows.map((r, i) => `${i ? "L" : "M"}${mid(i).toFixed(1)},${yC(val(r, k)).toFixed(1)}`).join(" ");
  // Figures on the dots only where they fit; crowded, they overlap and none can be read.
  const nums = step >= 26;
  const every = Math.max(1, Math.ceil(n / Math.max(2, Math.floor(inner / 64))));
  const at = hover != null ? rows[hover] : null;

  return (
    <ChartBox
      title="Day by day"
      sum={
        <>
          {money(spent)} spent · {count(leads, "lead", "leads")} · {count(sales, "conversion", "conversions")}
          {leads ? ` · ${money(spent / leads)} a lead` : ""}
          {sales ? ` · ${money(spent / sales)} a conversion` : ""}
        </>
      }
    >
      <div className="trend ckcombo" ref={box}>
        <div className="trend__head">
          <div className="trend__keys">
            <span className="trend__key ckcombo__key ckcombo__key--spend">Spend</span>
            <span className="trend__key ckcombo__key ckcombo__key--line ckcombo__key--leads">Leads</span>
            <span className="trend__key ckcombo__key ckcombo__key--line ckcombo__key--conv">Conversions</span>
          </div>
          <div className={cx("trend__read", !at && "is-idle")}>
            {at ? (
              <>
                <b>{at.d}</b> {money(at.spend)} spent · {count(val(at, "leads"), "lead", "leads")} · {count(val(at, "sales"), "conversion", "conversions")}
                {at.cpl ? ` · ${money(at.cpl)} a lead` : ""}
              </>
            ) : (
              "—"
            )}
          </div>
        </div>
        <svg
          viewBox={`0 0 ${W} ${H}`}
          className="trend__svg ckcombo__svg"
          style={{ height: H }}
          role="img"
          aria-label={`Day by day: ${money(spent)} spent, ${leads} leads, ${sales} conversions over ${n} days`}
        >
          {hover != null && <rect className="ckcombo__col" x={mid(hover) - step / 2} y={CC.top - 6} width={step} height={CC.plotH + 6} rx="8" />}

          {/* each scale named at its own end */}
          <text className="ckcombo__cap" x={CC.left - 6} y={12}>Leads · conversions</text>
          <text className="ckcombo__cap" x={W - CC.right + 6} y={12} textAnchor="end">Spend ₹</text>
          {[0, 1, 2, 3, 4].map((i) => {
            const y = base - (i / 4) * CC.plotH;
            return (
              <g key={`g${i}`}>
                <line className={i ? "trend__grid" : "ckcombo__base"} x1={CC.left} x2={W - CC.right} y1={y} y2={y} />
                <text className="trend__axis" x={CC.left - 8} y={y + 3} textAnchor="end">{grouped(cStep * i)}</text>
                <text className="trend__axis ckcombo__axis--spend" x={W - CC.right + 8} y={y + 3}>{i ? compact(sStep * i) : "₹0"}</text>
              </g>
            );
          })}

          {/* spend: the bars, behind the lines */}
          {rows.map((r, i) => (
            <path
              key={`b-${r.d}`}
              className={cx("ckcombo__bar", "ckcombo__bar--spend", hover === i && "is-on", hover != null && hover !== i && "is-dim")}
              d={barPath(mid(i) - barW / 2, barW, yS(val(r, "spend")), base)}
            />
          ))}

          {/* leads and conversions: the lines, each dot ringed in the card's colour */}
          {[
            ["leads", "ckcombo__line--leads"],
            ["sales", "ckcombo__line--conv"],
          ].map(([k, cls]) => (
            <g key={k} className={cls}>
              <path className="ckcombo__line" d={line(k)} fill="none" />
              {rows.map((r, i) => (
                <circle key={`${k}-${r.d}`} className="ckcombo__dot" cx={mid(i)} cy={yC(val(r, k))} r={hover === i ? 5.5 : 4} />
              ))}
            </g>
          ))}

          {/* The figures: the higher of the day's two dots carries its figure above, the lower one
              below, so the two never sit on top of each other. A figure that would fall onto the
              dates goes above its dot instead; a 0 under the line is left to the dot on the floor. */}
          {nums &&
            rows.map((r, i) => {
              const l = val(r, "leads");
              const c = val(r, "sales");
              const leadsUp = l >= c;
              const place = (v, up) => (up || yC(v) + 17 > base - 3 ? yC(v) - 10 : yC(v) + 17);
              return (
                <g key={`n-${r.d}`}>
                  {(leadsUp || l > 0) && (
                    <text className="ckcombo__num" x={mid(i)} y={place(l, leadsUp)} textAnchor="middle">{l}</text>
                  )}
                  {c > 0 && (
                    <text className="ckcombo__num ckcombo__num--conv" x={mid(i)} y={place(c, !leadsUp)} textAnchor="middle">{c}</text>
                  )}
                </g>
              );
            })}

          {rows.map((r, i) =>
            i % every === 0 ? (
              <text key={`x-${r.d}`} className="trend__axis" x={mid(i)} y={H - 6} textAnchor="middle">{r.d}</text>
            ) : null
          )}

          {/* One invisible column per day, so the whole height is hoverable. */}
          {rows.map((r, i) => (
            <rect
              key={`h-${r.d}`}
              className="trend__hit"
              x={mid(i) - step / 2}
              y={0}
              width={step}
              height={H}
              onMouseEnter={() => setHover(i)}
              onMouseLeave={() => setHover(null)}
            />
          ))}
        </svg>
      </div>
    </ChartBox>
  );
}

/* A chart and what it comes to, in a box of its own. */
function ChartBox({ title, sum, actions, children }) {
  return (
    <div className="chartbox">
      <div className="chartbox__head">
        <b>{title}</b>
        <span>{sum}</span>
        {actions}
      </div>
      {children}
    </div>
  );
}

/* ---- what is waiting ------------------------------------------------------
   Up beside the month, not at the foot of the page: these are the things to
   DO, and a glance should end on them. The four lanes that ask for a decision
   are tiles; the four that are fine for now are one quiet line. The counts
   come from Moves, so the Dashboard and the Playbook cannot disagree. */
function WaitCard({ counts, onOpen }) {
  if (!counts) return null;
  const asking = LANES.filter((l) => WAITING.includes(l.key));
  const rest = LANES.filter((l) => !WAITING.includes(l.key));
  const n = waitingCount(counts);
  return (
    <div className={cx("ckwait", n && "has-work")}>
      <div className="ckwait__head">
        <span className="ckcard__title">Waiting on you</span>
        <span className={cx("ckwait__sum", n && "is-on")}>
          {n ? `${n} ad${n === 1 ? "" : "s"} need${n === 1 ? "s" : ""} a decision` : "Nothing needs a decision"}
        </span>
      </div>
      <div className="ckwait__grid">
        {asking.map((lane) => {
          const c = counts[lane.key] || 0;
          return (
            <button
              key={lane.key}
              type="button"
              className={cx("ckwait__tile", `ckwait__tile--${lane.tone}`, !c && "is-nil")}
              onClick={onOpen ? () => onOpen(lane.key) : undefined}
              disabled={!onOpen}
              title={`${lane.note} — open them on the Playbook`}
            >
              <b>{c}</b>
              <span className="ckwait__label">{lane.label}</span>
              <span className="ckwait__note">{lane.note}</span>
            </button>
          );
        })}
      </div>
      <div className="ckwait__rest">
        {rest.map((lane) => (
          <button
            key={lane.key}
            type="button"
            className={cx("ckwait__quiet", !(counts[lane.key] || 0) && "is-nil")}
            onClick={onOpen ? () => onOpen(lane.key) : undefined}
            disabled={!onOpen}
            title={lane.note}
          >
            <b>{counts[lane.key] || 0}</b> {lane.label}
          </button>
        ))}
      </div>
    </div>
  );
}

const spanArgs = (days, today) => {
  const r = spanRange(days, today || undefined);
  return [r.from, r.to];
};

const WINDOWS = [
  { key: "last7", days: 7, label: "7d", against: "prev7", weeks: 1 },
  { key: "last14", days: 14, label: "14d", against: "prev14", weeks: 2 },
  { key: "last30", days: 30, label: "30d", against: "prev30", weeks: 4 },
];

/* What the line under the title says the figures cover. A picked range
   names its last day, because "16 days" on its own does not tell you
   whether they are the sixteen just gone or a fortnight in August. */
function sinceLine(w, range) {
  if (w.key !== "pick") return `last ${w.days} days, against the ${w.days} before`;
  if (w.days === 1) return `${formatDay(range.from)}, against the day before`;
  return `${w.days} days to ${formatDay(range.to)}, against the ${w.days} before`;
}

export default function Cockpit({ snap, counts, onOpenLane, onTarget, range, onRange }) {
  /* THE RANGE SOMEBODY PICKED, AS A FOURTH WINDOW. The calendar writes a from/to up
     to the Dashboard, which rebuilds the snapshot with `pick` and `prevPick` in it;
     from here a picked range is a window like the other three: a key, a length, and
     the window of the same length before it. With no range (or only one end of one)
     there is no fourth window and the switch falls back to the week. */
  const picked = useMemo(() => {
    if (!range?.from || !range?.to) return null;
    const days = Math.max(1, countDays(range.from, range.to) || 1);
    return { key: "pick", days, against: "prevPick" };
  }, [range?.from, range?.to]);
  const w = picked || WINDOWS[0];

  /* Only the seven-day window has a like-for-like window behind it in the
     snapshot. The others show the figure without a change rather than
     inventing one. */
  const kpis = useMemo(() => tilesOf(snap, { window: w.key, against: w.against }), [snap, w]);
  const rows = useMemo(() => seriesOf(snap, w.days, w.key), [snap, w]);
  const pace = useMemo(() => paceOf(snap), [snap]);
  const today = useMemo(() => todayLine(snap), [snap]);

  const sparkFor = (key) => {
    // Every measure has a daily figure now, ROAS included.
    const vals = rows.map((r) => (r[key] != null ? r[key] : null));
    return vals.some((v) => v != null) ? <Spark values={vals} tone={kpis.find((k) => k.key === key)?.tone} /> : null;
  };

  return (
    <section className="cockpit">
      <div className="cockpit__head">
        <PageInfo page="dashboard" />
        {/* One line saying what the figures cover. The "The account" label that used to sit in front of
            it only repeated the page. */}
        <div className="cockpit__title">
          <span className="cockpit__since">{sinceLine(w, range || {})}</span>
        </div>
        {/* The same chips as Ads Data, Results and the rest: Today, 7, 14, 30 days, All time, and the
            calendar. All time arrives as an empty range from the chip; the page turns it into the whole
            history, so here it is shown as the empty range the chip expects. */}
        <SpanPicker
          from={range?.all ? "" : range?.from || ""}
          to={range?.all ? "" : range?.to || ""}
          bounds={{ max: snap?.today }}
          onChange={(from, to) => onRange?.(from, to)}
        />
        {/* Phones: the compact pair instead — a 7d / 14d / 30d switch and one "Pick dates" button. */}
        <div className="cockpit__phonepicks">
          <div className="cockpit__wins">
            {WINDOWS.map((x) => (
              <button
                key={x.key}
                type="button"
                className={cx("cockpit__win", !range?.all && w.days === x.days && "is-on")}
                onClick={() => onRange?.(...spanArgs(x.days, snap?.today))}
              >
                {x.label}
              </button>
            ))}
          </div>
          <DateRange
            className={cx("cal--pill", w.key === "pick" && !range?.all && ![7, 14, 30].includes(w.days) && "is-on")}
            from={range?.all || [7, 14, 30].includes(w.days) ? "" : range?.from || ""}
            to={range?.all || [7, 14, 30].includes(w.days) ? "" : range?.to || ""}
            allowAll={false}
            bounds={{ max: snap?.today }}
            onChange={(from, to) => onRange?.(from, to)}
          />
        </div>
      </div>

      <div className="kpis kpis--seven">
        {kpis.map((t) => (
          <Kpi key={t.key} tile={t} spark={sparkFor(t.key)} />
        ))}
      </div>

      {/* GLANCE, THEN ACT: the month and today beside what is waiting on a decision. */}
      <div className="ckact">
        <PaceCard pace={pace} today={today} onTarget={onTarget} />
        <WaitCard counts={counts} onOpen={onOpenLane} />
      </div>

      {/* The window day by day: spend as bars, leads and conversions as lines. */}
      <div className="cockpit__charts cockpit__charts--one">
        <ComboCard rows={rows} />
      </div>

      {/* What is working: which creative and which days bring the leads. */}
      <div className="ckwork">
        <Creative snap={snap} window={w.key} days={w.days} />
        <Weekdays snap={snap} days={w.days} window={w.key} />
      </div>

      {/* What is running, and what happens to a person from opt-in to programme. */}
      <CockpitPanels snap={snap} window={w.key} />
    </section>
  );
}
