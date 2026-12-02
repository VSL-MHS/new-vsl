import Select from '../../Select.jsx'
import PageInfo from "../ui/pageinfo.jsx";
import { shadowQuery } from "../lib/shadow.js";
import React, { useEffect, useId, useMemo, useRef, useState } from "react";
import { AlertTriangle, ArrowDown, ArrowUp, CheckCircle2, Info, Minus, Play, Search } from "lucide-react";
import { numPart, setLabel } from "../lib/model.js";
import { addDays, madeOn, todayIso } from "../lib/daterange.js";
import { detailCoverage, gridMetrics, metricOf, metricRows, metricTotals, sumTotals } from "../lib/metrics.js";
import { creativeFamilies, familyOf } from "../lib/creatives.js";
import { bucketsFor, metricAt, withCopy } from "../lib/entities.js";
import { STAGES, funnel } from "../lib/stage.js";
// The budget suggestion is decided on the account's own two numbers.
import { LADDER_RULES } from "../lib/ladder.js";
import { dailyCost,
  basisPhrase,
  clockOf,
  curves,
  dataHealth,
  factorSplit,
  findings,
  minuteNow,
  movers,
  WEEKDAY_WEEKS,
  pacePoint,
  projectDay,
  budgetSteps,
  setAverages,
  setMix,
  setPace,
  splitWindows,
  totalsIn,
} from "../lib/why.js";
import { Empty, Fold, cx, useLocalToggle, useMinute, useWidth } from "../ui/bits.jsx";
import { ChevronRight } from "lucide-react";
import BumpChart from "../ui/bumpchart.jsx";
import RailPanel from "../ui/railpanel.jsx";
import { Sheet, isPhone } from "../ui/sheet.jsx";
import AdPreview from "../ui/adpreview.jsx";
import { loadHourlySpend } from "../lib/store.js";

/* ==========================================================================
   WHY

   Every other screen reports a state. This one reports a DIFFERENCE, because
   the question that gets asked at ten in the morning — "yesterday I had more
   by now, what is wrong" — is a question about a difference and no state can
   answer it.

   THE ORDER OF THE PAGE IS THE ARGUMENT

   The answer comes first, in words, ranked by how much of the movement each
   finding explains. Everything below it is the working: the day's own shape,
   the split of the cost change, the ad sets. Somebody in a hurry reads the
   top and stops; somebody who does not believe it can follow every figure
   back to the rows it came from.

   AND IT SAYS WHEN IT CANNOT ANSWER

   A missing day of Meta spend reads exactly like a day that cost nothing, so
   a page like this can produce a confident, precise, completely wrong answer
   about cost. That warning ranks above every conclusion drawn from the same
   data, and the cost section hides itself rather than print a figure it does
   not believe.
   ========================================================================== */

export const money = (n, currency = "INR") => {
  if (n == null || !Number.isFinite(n)) return "—";
  const sign = n < 0 ? "-" : "";
  const v = Math.abs(n);
  const shown = v >= 1000 ? Math.round(v).toLocaleString("en-IN") : v >= 100 ? Math.round(v) : Math.round(v * 10) / 10;
  return `${sign}${currency === "INR" ? "₹" : ""}${shown}`;
};

const pct1 = (v) => `${v > 0 ? "+" : ""}${(v * 100).toFixed(v && Math.abs(v) < 0.1 ? 1 : 0)}%`;

/* The five things a budget suggestion can say, in the words the rest of the
   app uses for them. "Wait" rather than "no data": the set is running, it
   simply has not run long enough to size a budget on. */
export const BUDGET_WORD = { more: "Give it more", hold: "Leave it", wait: "Too early", trim: "Trim it", stop: "Turn it off" };

// A rate is read as a percentage and a cost as money, and the split carries
// which it is — so one formatter serves both rather than the caller guessing.
const shownAs = (kind, value, currency) =>
  kind === "rate" ? `${(value * 100).toFixed(value < 0.02 ? 2 : 1)}%` : money(value, currency);

/* HOW FAR DOWN THE STICKY RAIL HAS TO START.

   Measured, not written down. The app's header is itself sticky, and its
   height CHANGES — the ticker strip under the nav appears only once there
   are leads to tick — so any constant here is right on one screen and wrong
   on the next. The rail sat 14px from the top of the viewport, which is
   most of a hundred pixels above the bottom of the thing covering it, and
   the chat's own header was behind the nav for the whole of every scroll. */
export function useRailMetrics() {
  const ref = useRef(null);
  useEffect(() => {
    let frame = 0;
    const read = () => {
      frame = 0;
      const el = ref.current;
      if (!el) return;
      /* Re-queried every time. The header is React's to replace, and an
         observer holding the old element goes quietly stale — which showed up
         as fifty-five pixels of dead space above the chat once the ticker
         strip stopped rendering. */
      const bar = shadowQuery(".topbar");
      const split = el.querySelector(".why__split");
      el.style.setProperty("--rail-top", `${(bar ? Math.round(bar.getBoundingClientRect().bottom) : 99) + 14}px`);
      /* Where the rail sits BEFORE it starts sticking. At the top of the page
         the chat begins below the page's own padding, LOWER than the point it
         will later pin to — so a height worked out from the pinned point
         overshot the viewport by exactly that much, and the thing it pushed
         off the bottom was the input box. */
      el.style.setProperty("--rail-natural", `${split ? Math.round(split.getBoundingClientRect().top) : 0}px`);
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(read);
    };
    read();
    /* Written straight onto the node rather than held in state. This changes
       on every scrolled frame, and a state update per frame would re-render
       the whole page — four panels, a chart and a chat — to move one number
       that only CSS ever reads. */
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    return () => {
      if (frame) cancelAnimationFrame(frame);
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
    };
  }, []);
  return ref;
}


/* -------------------------------------------------------------------------
   THE DAY, CUMULATIVE

   Cumulative and not per-hour bars: "am I behind" is a distance between two
   running totals, and per-hour bars make you add them up in your head first.

   One colour on the whole chart. Today is the subject and everything else is
   context — the week's range as a wash, its middle as a dashed rule,
   yesterday as a thin grey line — so the eye has one thing to find. Each
   line is labelled where it ends rather than in a legend box, because a
   legend is a second place to look.
   ------------------------------------------------------------------------- */

/* BOTH CHARTS ON THIS ROW DRAW AT THE WIDTH THEY ARE GIVEN.

   They were drawn into a fixed 720 and left to the browser to scale, which
   is about right on a desktop and 41% in a phone's 296px column — so 10.5px
   figures landed at four pixels and the whole card read as a photograph of a
   chart rather than a chart. The same fault the run-in had, and the same
   answer: measure the column, draw at that size, and let the type be the
   size the stylesheet says it is.

   Only what to use before the first measurement comes back. */
const W_FALLBACK = 720;
// Fifteen per cent shorter. The shape was never the point — the DISTANCE
// between today and the band is, and that reads at any height.
const H = 188;
// No labels crowd the right edge any more — they read in the key below.
/* Left was thirty-four to hold a two-digit scale figure right-aligned
   against the plot — wide enough for a number twice the size of the one it
   ever draws. The figure sits against the edge now and the plot starts
   where the drawing does. */
const PAD = { top: 14, right: 16, bottom: 20, left: 18 };

// "6 Sep" — the best day, named where its line ends.
const shortDay = (iso) => {
  const d = new Date(`${iso}T00:00:00`);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString("en-IN", { day: "numeric", month: "short" });
};

/* SPEND, HOUR BY HOUR — drawn like the leads chart above it, and nothing else.

   One chart. Money spent so far through the day: yesterday's line (dashed, the whole day) and today's
   (solid, up to now), a dot where now is, and a reading underneath: how much was spent by this time
   yesterday, how much by now today, and the difference. Pointing at any hour reads that hour.

   Both are measured at the SAME moment — yesterday up to this time of day, not to the end of this
   hour — so a half-finished hour today is never set against a whole one yesterday. The hours are the
   ad account's own (the server works them out), read from Meta's hourly numbers.

   Meta's figure for the hour that is still running is ALREADY "spent so far in it", so today counts
   every rupee recorded; only yesterday, whose hours are complete, is read part-way through the hour.
   The moment itself — hour and minute — comes from the server with the figures, so the two can
   never disagree and the viewer's own time zone does not matter. */
export function SpendByHour({ currency }) {
  const [state, setState] = useState({ kind: "loading" });
  const [hover, setHover] = useState(null);
  const [wrap, wrapW] = useWidth();
  useEffect(() => {
    let live = true;
    loadHourlySpend()
      .then((body) => live && setState({ kind: "ok", body }))
      .catch((err) => live && setState({ kind: "error", message: String(err.message || err) }));
    return () => {
      live = false;
    };
  }, []);

  const sym = currency === "INR" ? "₹" : "";
  const money = (v) => `${sym}${Math.round(v || 0).toLocaleString("en-IN")}`;
  const compact = (v) => (v >= 100000 ? `${sym}${(v / 100000).toFixed(1)}L` : v >= 1000 ? `${sym}${(v / 1000).toFixed(1)}k` : `${sym}${Math.round(v)}`);
  const clock = (h) => (h === 0 || h === 24 ? "12am" : h === 12 ? "12pm" : h > 12 ? `${h - 12}pm` : `${h}am`);
  // "2:47pm" — a time of day with its minutes, for the moment the figures are as of.
  const stamp = (h, m) => `${h % 12 === 0 ? 12 : h % 12}:${String(m).padStart(2, "0")}${h < 12 ? "am" : "pm"}`;

  if (state.kind === "loading") return <Empty>Reading the hours from Meta…</Empty>;
  if (state.kind === "error") return <Empty>{state.message}</Empty>;

  const { body } = state;
  const now = Math.max(0, Math.min(23, body.nowHour ?? 23));
  // How far into the current hour, on the account's clock. The viewer's own minutes are only the fallback
  // for an answer from a server that does not send them yet.
  const minute = Number.isFinite(body.nowMinute) ? body.nowMinute : new Date().getMinutes();
  const frac = Math.min(0.999, Math.max(0, minute / 60));
  const asOf = stamp(now, minute);
  const W = wrapW || W_FALLBACK;
  // Taller on a phone, where the width is small and the line would otherwise be a thin strip.
  const Hh = W < 520 ? 230 : 188;
  const P = { top: 14, right: 16, bottom: 22, left: 18 };

  // Money spent by the END of hour h (h = -1 is midnight: nothing yet).
  const through = (arr, h) => arr.slice(0, h + 1).reduce((n, v) => n + (v || 0), 0);
  // By a moment inside hour h (fraction f of the way through it) — for a COMPLETE hour, i.e. yesterday's.
  const at = (arr, h, f) => through(arr, h - 1) + (arr[h] || 0) * f;
  const yNow = at(body.yesterday, now, frac);
  // Today's running hour is already only what has been spent so far, so all of it counts.
  const tNow = through(body.today, now);
  const diff = tNow - yNow;
  const pct = yNow > 0 ? Math.round((Math.abs(diff) / yNow) * 100) : null;

  const x = (hr) => P.left + (hr / 24) * (W - P.left - P.right);
  const top = Math.max(1, through(body.yesterday, 23), tNow);
  const y = (v) => Hh - P.bottom - (v / top) * (Hh - P.top - P.bottom);
  // A running total drawn at the end of each hour; today's last leg stops where now is.
  const yPts = [[0, 0], ...body.yesterday.map((_, h) => [h + 1, through(body.yesterday, h)])];
  const tPts = [[0, 0], ...body.today.slice(0, now).map((_, h) => [h + 1, through(body.today, h)]), [now + frac, tNow]];
  const path = (pts) => pts.map(([hr, v], i) => `${i ? "L" : "M"}${x(hr).toFixed(1)},${y(v).toFixed(1)}`).join(" ");

  const hr = hover; // hour index 0..23 being read, or null
  const reading = (() => {
    if (hr == null) return null;
    const ty = hr < now ? through(body.today, hr) : hr === now ? tNow : null;
    const yy = hr === now ? yNow : through(body.yesterday, hr);
    return {
      // The hour still running ends in the future: name the moment the figures are as of, not the hour's end.
      label: hr === now ? asOf : clock(hr + 1),
      t: ty,
      y: yy,
      d: ty == null ? null : ty - yy,
      hourT: hr <= now ? body.today[hr] || 0 : null,
      hourY: body.yesterday[hr] || 0,
    };
  })();

  return (
    <figure className="whychart whychart--flat" ref={wrap}>
      <svg
        viewBox={`0 0 ${W} ${Hh}`}
        className="whychart__svg"
        role="img"
        aria-label="Money spent so far through the day, today against yesterday"
        onMouseLeave={() => setHover(null)}
        onMouseMove={(e) => {
          const box = e.currentTarget.getBoundingClientRect();
          const px = ((e.clientX - box.left) / box.width) * W;
          const hrs = ((px - P.left) / (W - P.left - P.right)) * 24;
          setHover(Math.max(0, Math.min(23, Math.floor(hrs))));
        }}
      >
        {[0, 6, 12, 18, 24].map((h) => (
          <g key={h}>
            <line className="whychart__grid" x1={x(h)} x2={x(h)} y1={P.top} y2={Hh - P.bottom} />
            <text className="whychart__tick" x={x(h)} y={Hh - 6} textAnchor="middle">
              {clock(h)}
            </text>
          </g>
        ))}
        <text className="whychart__tick" x="0" y={P.top + 4} textAnchor="start">
          {compact(top)}
        </text>
        <path className="whychart__yesterday" d={path(yPts)} />
        <path className="whychart__today" d={path(tPts)} />
        <line className="whychart__now" x1={x(now + frac)} x2={x(now + frac)} y1={P.top - 6} y2={Hh - P.bottom} />
        <circle className="whychart__dot" cx={x(now + frac)} cy={y(tNow)} r="3.5" />
        {hr != null && <line className="whychart__cross" x1={x(hr + 0.5)} x2={x(hr + 0.5)} y1={P.top} y2={Hh - P.bottom} />}
        <text className="whychart__key whychart__key--today" x={Math.min(x(now + frac) + 7, W - P.right - 40)} y={y(tNow) - 7}>
          {compact(tNow)}
        </text>
      </svg>
      <div className="whychart__legend">
        <span className="whychart__legenditem">
          <i className="whychart__swatch whychart__swatch--today" aria-hidden="true" /> today
        </span>
        <span className="whychart__legenditem">
          <i className="whychart__swatch whychart__swatch--yest" aria-hidden="true" /> yesterday
        </span>
      </div>
      <figcaption className="whychart__read">
        {reading == null ? (
          <>
            <b>as of {asOf}</b>
            <span>
              today <b>{money(tNow)}</b>
            </span>
            <span>
              yesterday <b>{money(yNow)}</b>
            </span>
            <span>
              {diff === 0 ? "difference " : diff > 0 ? "more " : "less "}
              <b>{diff === 0 ? "none" : `${money(Math.abs(diff))}${pct != null ? ` · ${pct}%` : ""}`}</b>
            </span>
            <em>by this time · hover the chart to read any hour</em>
          </>
        ) : (
          <>
            <b>by {reading.label}</b>
            <span>
              today <b>{reading.t == null ? "—" : money(reading.t)}</b>
            </span>
            <span>
              yesterday <b>{money(reading.y)}</b>
            </span>
            <span>
              {reading.d == null ? "difference " : reading.d > 0 ? "more " : reading.d < 0 ? "less " : "difference "}
              <b>{reading.d == null ? "—" : reading.d === 0 ? "none" : money(Math.abs(reading.d))}</b>
            </span>
            <em>{`that hour: today ${reading.hourT == null ? "—" : money(reading.hourT)}, yesterday ${money(reading.hourY)}`}</em>
          </>
        )}
      </figcaption>
    </figure>
  );
}

export function DayCurve({ curve, minute, label, tone = "flat", pace, proj }) {
  const [hover, setHover] = useState(null);
  const [wrap, wrapW] = useWidth();
  const W = wrapW || W_FALLBACK;
  /* One id per chart instance. Two of these on a page would otherwise
     share a gradient id and the second would take the first's colours. */
  const gid = useId();
  // Today at this very minute — the same figure as the sentence above the chart.
  const nowValue = pace ? pace.today : curve.today[Math.min(24, Math.floor(minute / 60))];

  const top = Math.max(
    4,
    ...curve.high,
    ...curve.today.slice(0, Math.floor(minute / 60) + 1),
    nowValue,
    curve.yesterday ? Math.max(...curve.yesterday) : 0,
    proj ? proj.end : 0,
  );
  const x = (m) => PAD.left + (m / (24 * 60)) * (W - PAD.left - PAD.right);
  const y = (v) => H - PAD.bottom - (v / top) * (H - PAD.top - PAD.bottom);

  const line = (series, upto = 24 * 60) =>
    curve.marks
      .map((m, i) => (m > upto ? null : `${i === 0 ? "M" : "L"}${x(m).toFixed(1)},${y(series[i]).toFixed(1)}`))
      .filter(Boolean)
      .join(" ");

  const band = [
    ...curve.marks.map((m, i) => `${i === 0 ? "M" : "L"}${x(m).toFixed(1)},${y(curve.high[i]).toFixed(1)}`),
    ...[...curve.marks].reverse().map((m, i) => {
      const j = curve.marks.length - 1 - i;
      return `L${x(m).toFixed(1)},${y(curve.low[j]).toFixed(1)}`;
    }),
    "Z",
  ].join(" ");

  const todayUpto = Math.floor(minute / 60) * 60;
  const nowIndex = Math.min(curve.marks.length - 1, Math.floor(minute / 60));
  const at = hover == null ? nowIndex : hover;
  // Today's line runs to the minute, not to the last whole hour.
  const todayPath = `${line(curve.today, todayUpto)} L${x(minute).toFixed(1)},${y(nowValue).toFixed(1)}`;
  const projPath = proj
    ? [`M${x(minute).toFixed(1)},${y(nowValue).toFixed(1)}`, ...proj.points.map((p) => `L${x(p.m).toFixed(1)},${y(p.v).toFixed(1)}`)].join(" ")
    : null;

  /* The key. Three labels stacked in the top right corner printed over each
     other whenever two lines ended near each other, and a date read there
     as part of the line rather than as a note about it. Each line is named
     once, under the chart, beside the mark that draws it. */
  const keys = [
    { key: "today", text: "today", swatch: "today" },
    proj && { key: "pace", text: `day total ~${proj.end}`, swatch: "proj" },
    curve.yesterday && { key: "yest", text: "yesterday", swatch: "yest" },
    curve.days > 0 && { key: "median", text: "usual", swatch: "median" },
    curve.days > 0 && {
      key: "band",
      /* Best of the days compared — on a weekday basis the best of the last
         few Saturdays, which yesterday (a Friday) is not one of. Saying which
         weekday stops it being read as the best day of all. */
      text: curve.best
        ? `range · best ${curve.best.iso === curve.yesterdayIso ? "yesterday" : `${curve.basis === "weekday" ? `${curve.weekday.slice(0, 3)} ` : ""}${shortDay(curve.best.iso)}`}`
        : "range",
      swatch: "band",
    },
  ].filter(Boolean);

  return (
    <figure className={cx("whychart", `whychart--${tone}`)} ref={wrap}>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="whychart__svg"
        role="img"
        aria-label={`${label} through the day, today against ${curve.basis === "weekday" ? `the last ${curve.days} ${curve.weekday}s` : `the last ${curve.days} days`}`}
        onMouseLeave={() => setHover(null)}
        onMouseMove={(e) => {
          const box = e.currentTarget.getBoundingClientRect();
          const px = ((e.clientX - box.left) / box.width) * W;
          const m = ((px - PAD.left) / (W - PAD.left - PAD.right)) * 24 * 60;
          setHover(Math.max(0, Math.min(24, Math.round(m / 60))));
        }}
      >
        {[0, 6, 12, 18, 24].map((h) => (
          <g key={h}>
            <line className="whychart__grid" x1={x(h * 60)} x2={x(h * 60)} y1={PAD.top} y2={H - PAD.bottom} />
            <text className="whychart__tick" x={x(h * 60)} y={H - 6} textAnchor="middle">
              {h === 0 || h === 24 ? "12am" : h === 12 ? "12pm" : h > 12 ? `${h - 12}pm` : `${h}am`}
            </text>
          </g>
        ))}
        {/* The scale figure, tucked against the left edge rather than
            right-aligned against the plot. Right-aligning it meant the left
            margin had to be as wide as the widest number it could ever be,
            and it was a third wider than the number it actually is. */}
        <text className="whychart__tick" x="0" y={PAD.top + 4} textAnchor="start">
          {Math.round(top)}
        </text>

        <defs>
          <linearGradient id={`fill-${gid}`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="currentColor" stopOpacity="0.26" />
            <stop offset="100%" stopColor="currentColor" stopOpacity="0.02" />
          </linearGradient>
        </defs>

        {/* The usual day, shaded from nothing up to its middle line, so the chart
            reads as a day rather than as lines floating over white. */}
        {curve.days > 0 && (
          <path
            className="whychart__usual"
            d={`${line(curve.median)} L${x(24 * 60).toFixed(1)},${(H - PAD.bottom).toFixed(1)} L${x(0).toFixed(1)},${(H - PAD.bottom).toFixed(1)} Z`}
          />
        )}
        {curve.days > 0 && <path className="whychart__band" d={band} />}
        {curve.days > 0 && <path className="whychart__median" d={line(curve.median)} />}
        {curve.yesterday && <path className="whychart__yesterday" d={line(curve.yesterday)} />}
        {/* The area under today, which is what makes the distance to the
            band read as a GAP rather than as two lines near each other. */}
        <path
          className="whychart__fill"
          fill={`url(#fill-${gid})`}
          d={`${todayPath} L${x(minute).toFixed(1)},${(H - PAD.bottom).toFixed(1)} L${x(0).toFixed(1)},${(H - PAD.bottom).toFixed(1)} Z`}
        />
        <path className="whychart__today" d={todayPath} />
        {/* Where today is heading if the rest of it goes like the usual day. */}
        {/* The rest of the day, shaded lighter than what has happened — so the
            day reads whole, and the expected part reads as expected. */}
        {projPath && proj.points.length > 0 && (
          <path
            className="whychart__projfill"
            fill={`url(#fill-${gid})`}
            d={`${projPath} L${x(proj.points[proj.points.length - 1].m).toFixed(1)},${(H - PAD.bottom).toFixed(1)} L${x(minute).toFixed(1)},${(H - PAD.bottom).toFixed(1)} Z`}
          />
        )}
        {projPath && <path className="whychart__proj" d={projPath} />}

        {/* Where the clock is. Everything to the right of it is a day that
            has not happened yet, and drawing today's line into it would be
            drawing a nought as though it were a result. */}
        <line className="whychart__now" x1={x(minute)} x2={x(minute)} y1={PAD.top - 6} y2={H - PAD.bottom} />
        <circle className="whychart__dot" cx={x(minute)} cy={y(nowValue)} r="3.5" />

        {hover != null && (
          <line className="whychart__cross" x1={x(hover * 60)} x2={x(hover * 60)} y1={PAD.top} y2={H - PAD.bottom} />
        )}

        <text className="whychart__key whychart__key--today" x={Math.min(x(minute) + 7, W - PAD.right - 30)} y={y(nowValue) - 7}>
          {nowValue}
        </text>
      </svg>

      <div className="whychart__legend">
        {keys.map((k) => (
          <span key={k.key} className="whychart__legenditem">
            <i className={`whychart__swatch whychart__swatch--${k.swatch}`} aria-hidden="true" />
            {k.text}
          </span>
        ))}
      </div>

      <figcaption className="whychart__read">
        {hover == null && pace ? (
          <>
            <b>{clockOf(minute)}</b>
            <span>
              today <b>{pace.today}</b>
            </span>
            <span>
              usually <b>{pace.median}</b>
            </span>
            <span>
              range <b>{pace.low}–{pace.high}</b>
            </span>
            {pace.yesterday != null && (
              <span>
                yesterday <b>{pace.yesterday}</b>
              </span>
            )}
            {proj && (
              <span>
                day total likely <b>~{proj.end}</b>
              </span>
            )}
            <em>now · hover the chart to read any hour</em>
          </>
        ) : (
          <>
            <b>{clockOf(at * 60 === 0 ? 1 : at * 60)}</b>
            <span>
              today <b>{at * 60 <= minute ? curve.today[at] : "—"}</b>
            </span>
            <span>
              usually <b>{curve.median[at]}</b>
            </span>
            <span>
              range <b>{curve.low[at]}–{curve.high[at]}</b>
            </span>
            {curve.yesterday && (
              <span>
                yesterday <b>{curve.yesterday[at]}</b>
              </span>
            )}
            {/* Carried into this reading too. It is the day's figure, not the
                hour's, so it is as true at 9am as it is now — and dropping it
                on hover took a field out of the caption, which on a narrow
                card took a whole row with it and moved the chart. */}
            {proj && (
              <span>
                day total likely <b>~{proj.end}</b>
              </span>
            )}
            <em>{`at ${clockOf(at * 60 === 0 ? 1 : at * 60)}`}</em>
          </>
        )}
      </figcaption>
    </figure>
  );
}

/* -------------------------------------------------------------------------
   WHAT A PAID LEAD COST, DAY BY DAY

   Beside the clock rather than under it, because the two are read together:
   are the payments arriving, and what are they costing. Day by day and not
   hour by hour, because Meta reports spend by the day — an hourly cost would
   be an hourly guess. Today is the last bar and is marked as so far: its
   spend usually has not finished arriving, so it reads cheap until it has.

   A bar over the usual is drawn in rust and one under it in green, the same
   language as the score: dearer is the bad direction for a cost.
   ------------------------------------------------------------------------- */

const CW_FALLBACK = 720;
/* THE HEIGHT IS WHATEVER THE CARD HAS SPARE.

   The clock beside this carries a legend block under its chart that this one
   has no need of, so it is the taller of the two and the grid stretches both
   to match it. Left at a fixed height, the cost card was padded out with a
   band of nothing inside its own border; hugging its content instead made
   the two cards plainly different sizes, which is no better.

   So the chart takes the room rather than leaving it: the cards stay level
   and the space goes where it is useful, into the bars, which are the one
   thing this chart is for. This is only the floor — what a phone gets, where
   the cards are stacked and there is no neighbour to match. */
/* The same three the rest of the app offers, so a fortnight here is the
   same fortnight as on the Dashboard and in Ads Data. */
export const GRID_DAYS = [7, 14, 30];

/* How many rows of the metric grid stand on the page before it starts
   scrolling inside itself. */
export const SHOW_ROWS = 20;

const CH_FALLBACK = 200;
/* Fifty-two pixels were held on the left for scale figures this chart does
   not draw and says so — every bar carries its own. That was a twelfth of
   the width kept empty for nothing, and on a phone it read as the chart
   having slipped sideways. */
/* Top holds the value printed over the tallest bar and nothing else: at
   12px that glyph rises about nine pixels from a baseline three above the
   bar, so fourteen is the floor and sixteen is it with room to spare.
   Bottom holds the dates. */
/* Right was forty-eight, a twelfth of the chart, held outside the plot so
   the word "usual" could sit beyond the last bar. Thirty pixels of word was
   costing fifty of bars. The word sits over its own line now, inside the
   plot, and the bars have the width back. */
const CPAD = { top: 16, right: 12, bottom: 18, left: 12 };

export function CostByDay({ cost, currency, onPick, picked }) {
  const [hover, setHover] = useState(null);
  const [wrap, wrapW] = useWidth();
  /* The plot is a box the flex layout sizes; the svg inside it is taken out
     of the flow, so the chart draws to whatever height it is given and can
     never be the reason that height changed. */
  const [plot, , plotH] = useWidth();
  const CW = wrapW || CW_FALLBACK;
  const CH = plotH || CH_FALLBACK;
  const days = cost.days;
  const values = days.map((d) => d.cpp).filter((v) => v != null);
  if (!values.length) {
    return <p className="whycost__empty">No days yet with both spend and a lead, so there is no cost per lead to draw.</p>;
  }

  /* THE TALLEST BAR REACHES THE TOP.

     This scaled to a twelfth above the highest cost, so the tallest bar
     could only ever be 89% of the plot and the remaining eighth was blank —
     on top of the padding already held for the figure above it, which is
     what that headroom was for. Two lots of room for one label.

     The scale ends at the highest figure on the chart now, and the label
     lives in the padding. Bars are about a fifth taller for it. */
  const top = Math.max(...values, cost.median || 0);
  const slot = (CW - CPAD.left - CPAD.right) / days.length;
  /* WHETHER THERE IS ROOM TO PRINT THEM ALL.

     "1,245" at 10.5px wants about thirty pixels. A fortnight across a
     phone's column gives each day seventeen, so every figure would sit on
     its neighbours — drawing the chart at its true size is what made this a
     question at all; scaled down to 41% they fitted and were unreadable,
     which is not the same as fitting. Where they do not fit, the day being
     read keeps its figure and the rest go: the shape is still the shape, and
     the row underneath still reads any day you touch. */
  /* EVERY BAR KEEPS ITS FIGURE FOR AS LONG AS ONE CAN BE READ.

     A flat "is there room at full size" hid all thirteen the moment the card
     was a little narrow — a fortnight in a half-width panel is about thirty
     pixels a day, and "1,245" at 10.5px wants thirty-one. One pixel short
     and the whole chart lost its numbers, which is a poor trade for a pixel.

     So the type is sized to the day instead: the widest figure on the chart
     decides, and it never grows past the size the stylesheet sets. Only when
     that would fall under eight — a phone's column, where a fortnight leaves
     seventeen pixels a day — do the others go and the day being read keep
     its own.

     EM_PER_CHAR is measured, not guessed. Martian Mono advances 0.704em a
     character; the 0.62 I first assumed is a tenth narrow, which is exactly
     the tenth by which the figures would have sat on each other. */
  const EM_PER_CHAR = 0.71;
  /* NO THOUSANDS SEPARATOR ON A BAR.

     "1,205" is five characters where "1205" is four, and at these sizes that
     comma is a fifth of the room — the difference between every bar carrying
     its figure and none of them doing it. Nobody misreads a four-digit cost
     per lead without it, and the caption underneath still prints the day
     being read in full, comma and currency and all. */
  const label = (v) => String(Math.round(v));
  const widest = Math.max(...days.filter((d) => d.cpp != null).map((d) => label(d.cpp).length), 1);
  /* What the type may be if each printed figure is allowed `slots` days of
     room, never larger than the size the stylesheet sets. */
  const sizeFor = (slots) => Math.min(10.5, (slot * slots * 0.92) / (widest * EM_PER_CHAR));
  const FLOOR = 7.5;
  /* THE FIGURES THIN OUT BEFORE THEY GO.

     This asked one question — is there room for all of them at a readable
     size — and when the answer was no it kept only the day being read. On a
     half-width card that is thirteen bars with no numbers at all, which is
     what happened: every bar bare but today's.

     Now it steps. All of them if they fit; failing that every other day,
     which has twice the room and nearly always fits; only then the read one
     alone. */
  const every = sizeFor(1) >= FLOOR ? 1 : sizeFor(2) >= FLOOR ? 2 : 0;
  const valueSize = sizeFor(every || 2);
  /* The dates thin out on the same principle. Every other day is right on a
     desktop and ran "18/9 20/9 22/9today" together on a phone, where the
     same fortnight has a third of the room. */
  const tickEvery = Math.max(2, Math.ceil(36 / slot));
  const x = (i) => CPAD.left + i * slot;
  const y = (v) => CH - CPAD.bottom - (v / top) * (CH - CPAD.top - CPAD.bottom);
  const last = days.length - 1;
  const at = hover == null ? last : hover;
  const d = days[at];
  const short = (iso) => {
    const [, m, dd] = iso.split("-");
    return `${Number(dd)}/${Number(m)}`;
  };

  /* Which bars print their figure. The day being read always does. At half
     spacing its neighbours stand down, so the one in full ink never has a
     quiet number sitting on it. */
  const printed = (i) => {
    if (at === i) return true;
    if (!every || (last - i) % every !== 0) return false;
    return every === 1 || Math.abs(i - at) > 1;
  };

  // Which bar a pointer is over, in the chart's own coordinates.
  const barAt = (e) => {
    const box = e.currentTarget.getBoundingClientRect();
    const px = ((e.clientX - box.left) / box.width) * CW;
    return Math.max(0, Math.min(last, Math.floor((px - CPAD.left) / slot)));
  };

  return (
    <figure className="whychart whycost" ref={wrap}>
      <div className="whycost__plot" ref={plot}>
      <svg
        viewBox={`0 0 ${CW} ${CH}`}
        className="whychart__svg"
        role="img"
        aria-label={`CPL for each of the last ${days.length} days, today so far`}
        /* A PHONE HAS NO HOVER, SO A TAP HAS TO READ A BAR.

           This listened for mousemove alone. On a phone that never fires
           reliably, so no bar could be read and only the last day ever
           carried its figure — which is why the CPL was missing from the
           top of every other bar.

           Pointer events cover both. A tap reads the bar under it and the
           reading stays; only a mouse tracks as it moves, because tracking
           a finger would rewrite the figure while the page is being
           scrolled past the chart. */
        onMouseLeave={() => setHover(null)}
        onPointerDown={(e) => setHover(barAt(e))}
        onPointerMove={(e) => {
          if (e.pointerType === "mouse") setHover(barAt(e));
        }}
      >
        {/* No scale figure at the top-left: it is the height of the chart,
            not a day's CPL, and read as one. Every bar carries its own CPL. */}
        <line className="whychart__grid" x1={CPAD.left} x2={CW - CPAD.right} y1={CH - CPAD.bottom} y2={CH - CPAD.bottom} />

        {days.map((day, i) => {
          if (day.cpp == null) return null;
          const tone = day.today ? "today" : cost.median != null && day.cpp > cost.median ? "high" : "low";
          return (
            <g key={day.iso} onClick={onPick ? () => onPick(day.iso) : undefined} className={cx(onPick && "is-pickable")}>
              <rect
                className={cx("whycost__bar", `is-${tone}`, hover === i && "is-hover", picked === day.iso && "is-picked")}
                x={x(i) + slot * 0.18}
                y={y(day.cpp)}
                width={slot * 0.64}
                height={Math.max(1, CH - CPAD.bottom - y(day.cpp))}
                rx="2"
              />
              {/* EVERY DAY KEEPS ITS FIGURE; ONLY ONE OF THEM IS LOUD.

                  These were printed in the bar's own colour, so fourteen
                  numbers argued in red and green over the bars already
                  saying it — the same fact told twice, in the same two
                  colours, at two sizes. The direction is the bar's job. The
                  numbers are quiet and all alike now, and the day being read
                  is the one in full ink. */}
              {printed(i) && (
                <text
                  className={cx("whycost__value", at === i && "is-at")}
                  x={x(i) + slot / 2}
                  y={y(day.cpp) - 3}
                  textAnchor="middle"
                  /* Set here rather than in the stylesheet because it depends
                     on how wide this chart came out, and as a STYLE rather
                     than the SVG attribute because the stylesheet's own
                     font-size beats a presentation attribute — as an
                     attribute this computed correctly and changed nothing,
                     and the figures went on overlapping at the size they had
                     always been. The read one stays a step larger, as it is
                     when they are all full size. */
                  style={{ fontSize: `${(at === i ? Math.min(12, valueSize + 1.5) : valueSize).toFixed(2)}px` }}
                >
                  {label(day.cpp)}
                </text>
              )}
            </g>
          );
        })}

        {/* THE WORD SITS ON ITS OWN LINE, NOT BESIDE THE CHART.

            It used to stand in a margin of its own past the last bar, which
            cost every bar a twelfth of its width to label one dotted line.
            Over the line's right-hand end it costs nothing — except where
            the usual and the last day are close enough that the word would
            land on that bar's figure, and then it goes under the line
            instead. Eleven pixels apart is the two type sizes touching. */}
        {cost.median != null &&
          (() => {
            const my = y(cost.median);
            const lastValue = days.at(-1)?.cpp;
            const clash = lastValue != null && Math.abs(my - 5 - (y(lastValue) - 3)) < 11;
            return (
              <>
                <line className="whychart__median" x1={CPAD.left} x2={CW - CPAD.right} y1={my} y2={my} />
                <text className="whychart__key" x={CW - CPAD.right} y={clash ? my + 13 : my - 5} textAnchor="end">
                  usual
                </text>
              </>
            );
          })()}

        {days.map((day, i) =>
          (last - i) % tickEvery === 0 ? (
            <text key={`t-${day.iso}`} className="whychart__tick" x={x(i) + slot / 2} y={CH - 6} textAnchor="middle">
              {day.today ? "today" : short(day.iso)}
            </text>
          ) : null,
        )}
      </svg>
      </div>

      <figcaption className="whychart__read">
        <b>{d.today ? "today so far" : short(d.iso)}</b>
        <span>
          CPL <b>{d.cpp == null ? "—" : money(d.cpp, currency)}</b>
        </span>
        <span>
          spent <b>{money(d.spend, currency)}</b>
        </span>
        <span>
          leads <b>{d.paid}</b>
        </span>
        {cost.median != null && (
          <span>
            usually <b>{money(cost.median, currency)}</b>
          </span>
        )}
        {/* THE HINT KEEPS ITS SPACE WHEN IT GOES QUIET.

            It used to be emptied on hover. On a narrow screen it sits on a
            line of its own, so emptying it collapsed that line and the whole
            caption — and everything under it — jumped up the moment the
            pointer touched a bar, then back down when it left. Hidden rather
            than removed, and the layout holds still. */}
        <em className={cx("whychart__hint", hover != null && "is-quiet")}>hover a bar to read that day</em>
      </figcaption>
    </figure>
  );
}

/* -------------------------------------------------------------------------
   THE SPLIT

   Bars either side of a zero line, because the question is not "how big is
   each factor" but "which way did it push, and how hard". Sorted by size, so
   the top bar is the answer and the ones under it are the rest of the story.
   ------------------------------------------------------------------------- */

function SplitBars({ split, currency }) {
  const widest = Math.max(...split.parts.map((p) => Math.abs(p.money)), 1e-9);
  return (
    <div className="whysplit">
      {split.parts.map((p) => {
        const share = Math.abs(p.money) / widest;
        return (
          <div className="whysplit__row" key={p.key}>
            <i className="whysplit__name">{p.label}</i>
            <div className="whysplit__track">
              <span className="whysplit__zero" />
              {/* Anchored at the zero rule by the edge that faces it: a
                  worse link hangs its RIGHT edge on the centre and grows
                  left, a better one hangs its LEFT edge there and grows
                  right. Both were anchored the same way at first, which
                  drew every bar to the left and left the side of the line
                  saying the opposite of the colour on it. */}
              <span
                className={cx("whysplit__bar", p.worse ? "whysplit__bar--worse" : "whysplit__bar--better")}
                style={{ width: `${share * 50}%`, [p.worse ? "right" : "left"]: "50%" }}
              />
            </div>
            <b className={cx("whysplit__money", p.worse ? "is-worse" : "is-better")}>
              {p.worse ? "+" : ""}
              {money(p.money, currency)}
            </b>
            <span className="whysplit__from">
              {shownAs(p.kind, p.from, currency)} → {shownAs(p.kind, p.to, currency)}
            </span>
          </div>
        );
      })}
      <p className="whysplit__foot" title="Each bar is that link's share of the move, worked out from how much it changed. They come to the whole of it — nothing is left over.">
        Each bar is its share of the {money(Math.abs(split.delta), currency)} move.
      </p>
    </div>
  );
}

const TONE_ICON = { bad: AlertTriangle, warn: AlertTriangle, good: CheckCircle2, info: Info };

export function Finding({ f, currency }) {
  const Icon = TONE_ICON[f.tone] || Info;
  return (
    <article className={cx("whyfind", `whyfind--${f.tone}`)}>
      <header className="whyfind__head">
        <Icon size={14} />
        <h3>{f.headline}</h3>
        {f.money != null && Number.isFinite(f.money) && (
          <b className={cx("whyfind__money", f.money > 0 ? "is-worse" : "is-better")}>
            {f.money > 0 ? "+" : ""}
            {money(f.money, currency)}
          </b>
        )}
      </header>
      <p className="whyfind__detail">{f.detail}</p>
      {!!f.evidence?.length && (
        <ul className="whyfind__ev">
          {f.evidence.map((e) => (
            <li key={e.label}>
              <i>{e.label}</i>
              <b>{typeof e.value === "number" ? Math.round(e.value * 100) / 100 : e.value}</b>
            </li>
          ))}
        </ul>
      )}
      {f.action && <p className="whyfind__do">{f.action}</p>}
    </article>
  );
}

const Move = ({ v, good = "down" }) => {
  if (v == null || !Number.isFinite(v) || Math.abs(v) < 0.005) return <Minus size={11} />;
  const up = v > 0;
  const bad = good === "down" ? up : !up;
  const Icon = up ? ArrowUp : ArrowDown;
  return (
    <span className={cx("whymove", bad ? "whymove--bad" : "whymove--good")}>
      <Icon size={11} />
      {pct1(v)}
    </span>
  );
};

/* -------------------------------------------------------------------------
   THE NINETEEN

   Every metric the account is judged on, with the band it falls in — and
   the band is the whole reason the panel exists. Ads Manager will give you
   the same nineteen numbers and no opinion about any of them: "CTR 1.21%"
   is a fact, "CTR 1.21%, and under 2% is where this account stops working"
   is the same fact with the decision attached.

   Ordered as the account's own sheet orders them, numbers and all, so the
   two can be read side by side without hunting.
   ------------------------------------------------------------------------- */

function Metrics({ rows, currency }) {
  const fmt = (m, v = m.value) => {
    if (v == null || !Number.isFinite(v)) return "—";
    if (m.unit === "pct") return `${v.toFixed(v < 10 ? 2 : 1)}%`;
    if (m.unit === "x") return `${v.toFixed(2)}x`;
    if (m.unit === "ratio") return v.toFixed(2);
    if (m.unit === "money") return money(v, currency);
    return Math.round(v).toLocaleString("en-IN");
  };

  return (
    <div className="whymet">
      {rows.map((m) => (
        <article
          key={m.key}
          className={cx("whymet__row", `is-${m.band.key}`, m.crossed && "is-crossed")}
          title={[
            m.tells,
            `${m.formula}.`,
            m.perDay && m.total != null
              ? `Shown as a daily rate so windows of different lengths can be compared; ${fmt(m, m.total)} over the whole window.`
              : null,
            `You want: ${m.want}.`,
          ].filter(Boolean).join(" ")}
        >
          <span className="whymet__n">{m.n}</span>
          <span className="whymet__label">
            {m.label}
            <i>{m.perDay ? `${m.use} · a day` : m.use}</i>
          </span>
          <b className="whymet__value">{fmt(m)}</b>
          <span className="whymet__was">{m.before == null ? "" : `was ${fmt(m, m.before)}`}</span>
          {m.change == null ? (
            <span className="whymet__move" />
          ) : (
            /* The arrow points the way the NUMBER went and the colour says
               whether that is good news — they are two different facts. Tied
               together, a cost per result rising 7.9% drew a DOWN arrow
               beside the text +7.9%, which is a card arguing with itself. */
            <span
              className={cx("whymet__move", m.better === true && "is-better", m.better === false && "is-worse")}
            >
              {m.change > 0 ? <ArrowUp size={10} /> : <ArrowDown size={10} />}
              {pct1(m.change)}
            </span>
          )}
          <span className={cx("whyband", `whyband--${m.band.key}`)}>
            {m.band.key === "none" ? "—" : m.band.label}
          </span>
          <span className="whymet__stars" aria-label={`${m.stars} of 5`}>
            {"\u2605".repeat(m.stars)}
          </span>
        </article>
      ))}
    </div>
  );
}

/* -------------------------------------------------------------------------
   EVERY AD, EVERY METRIC

   The panels above answer a question. This one answers none: it is the
   whole grid, one ad per row and all nineteen across, for the times when
   what you want is not an answer but a LOOK — the thing a spreadsheet is
   for, and the reason people keep going back to one.

   It defaults to the ads that are actually RUNNING, because a table of
   forty of which eight are live is a table you have to filter in your head
   before you can read a single row of it.
   ------------------------------------------------------------------------- */

export function Matrix({ rows, currency, onPlay, onPick, picked, query = "", total = 0, adFacts = null }) {
  /* WHEN THE AD WAS MADE, IN FRONT OF WHAT IT SPENT.

     Every figure across this table is a reading of a window, and the same
     reading means different things from an ad three days old and one that
     has been running two months. The date was on Ads Data and nowhere near
     the grid people actually read the morning's figures off.

     Meta's own creation date where Meta has given one; otherwise the day
     the number was issued here, which is what the Builder knows and is
     usually the same day. The hover says which of the two it is rather
     than presenting a plan date as a birthday. */
  const thisYear = new Date().getFullYear();
  const madeFor = (ad) => {
    if (!ad) return { iso: "", fromMeta: false };
    const fact = adFacts?.[String(ad.number || "").toUpperCase()] || null;
    return {
      iso: fact?.created || (ad.createdAt ? String(ad.createdAt).slice(0, 10) : ""),
      fromMeta: Boolean(fact?.created),
    };
  };
  const fmt = (m, v) => {
    if (v == null || !Number.isFinite(v)) return "—";
    if (m.unit === "pct") return `${v.toFixed(v < 10 ? 1 : 0)}%`;
    if (m.unit === "x") return `${v.toFixed(1)}x`;
    if (m.unit === "ratio") return v.toFixed(2);
    if (m.unit === "money") return money(v, currency);
    return Math.round(v).toLocaleString("en-IN");
  };

  /* A search that matches nothing and a window that holds nothing are
     different problems, and telling you the wrong one sends you to fix the
     wrong thing. */
  /* Built once for the table rather than per row, and each row's metrics
     looked up by key — the rows come back in the sheet's order and are
     drawn in the reading one. */
  const cols = gridMetrics();
  rows.forEach((r) => {
    if (!r.byKey) r.byKey = new Map(r.metrics.map((m) => [m.key, m]));
  });
  /* TWENTY DEEP, THEN IT SCROLLS.

     Fifty-seven rows of twenty-two columns pushed everything under this
     table a screen and a half down the page, and nobody reads past the
     first dozen anyway — they are sorted by spend, so the rows that matter
     are at the top. The rest are still here and still scroll to; the box
     just stops growing. The header stays put while they do, because a row
     you have scrolled twenty deep is unreadable once you cannot see which
     column is which. */
  const deep = rows.length > SHOW_ROWS;

  if (!rows.length) {
    return query.trim() ? (
      <Empty>
        Nothing matching &ldquo;{query.trim()}&rdquo; among the {total} ads in this window.
      </Empty>
    ) : (
      <Empty>No ads with any spend or opt-ins in this window.</Empty>
    );
  }

  return (
    <div className={cx("whygrid", deep && "whygrid--deep")}>
      <table>
        <thead>
          <tr>
            <th className="whygrid__ad">Ad</th>
            <th className="whygrid__made" title="The day the ad was made — Meta's own date where it has given one">
              Made
            </th>
            {/* The table's own order, not the sheet's: money in, leads
                out, sales out, then whether the creative earned the
                attention. The sheet's numbering is still in the title. */}
            {cols.map((m) => (
              <th key={m.key} title={`${m.n}. ${m.label} — ${m.tells}`}>
                {m.short}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr
              key={r.key}
              className={cx(
                r.ad && onPick && "is-pickable",
                r.ad && picked === String(r.ad.number).toUpperCase() && "is-picked",
                r.copy && "is-copy",
                r.together && "is-together",
              )}
              onClick={r.ad && onPick ? () => onPick(r.ad.number) : undefined}
            >
              <th className="whygrid__ad" title={r.together ? r.together.join(" + ") : r.ad?.adName || r.label}>
                {r.ad && (
                  <button type="button" className="askbot__play" onClick={() => onPlay(r.ad)} aria-label={`Play ${r.label}`}>
                    <Play size={9} />
                  </button>
                )}
                {r.label}
                {/* Which of these rows is the one you asked for, and which
                    came along because they are the same creative. */}
                {r.copy && <em className="whygrid__copy">copy</em>}
                {/* Why a copy's row is empty, said on the row rather than in
                    a footnote under the total. */}
                {r.absent && (
                  <em className="whygrid__copy is-quiet" title="Part of this creative, but with no spend or opt-ins inside the window — widen it and it fills in">
                    none in this window
                  </em>
                )}
                {r.together && <em className="whygrid__copy is-sum">{r.together.join(" + ")}</em>}
                {/* WHETHER IT IS STILL RUNNING.

                    On "All" this table mixes live ads with ones switched
                    off weeks ago and read identically, so a good row could
                    be an ad you cannot buy any more of. A dot rather than a
                    word: fifty-seven rows of "Inactive" is a column of
                    noise, and the title says it for anyone who needs it. */}
                {r.ad && (
                  <i
                    className={cx("whygrid__live", String(r.ad.status || "") === "Active" ? "is-on" : "is-off")}
                    title={String(r.ad.status || "") === "Active" ? "Active" : `Not running${r.ad.status ? ` — ${r.ad.status}` : ""}`}
                  >
                    <span className="sr-only">{String(r.ad.status || "") === "Active" ? "Active" : "Not running"}</span>
                  </i>
                )}
              </th>
              {(() => {
                const made = madeFor(r.ad);
                return (
                  <td
                    className={cx("num", "whygrid__made", !made.iso && "num--nil")}
                    title={
                      made.iso && !made.fromMeta
                        ? `Meta has not said when this one was made; ${made.iso} is the day its number was issued here`
                        : undefined
                    }
                  >
                    {madeOn(made.iso, thisYear)}
                  </td>
                );
              })()}
              {cols.map((c) => {
                const m = r.byKey.get(c.key);
                if (!m) return <td key={c.key}>—</td>;
                const raw = m.perDay && m.total != null ? m.total : m.value;
                const v = fmt(m, raw);
                /* THE TWO FIGURES THE ROW IS READ FOR.

                   Twenty-two columns of the same grey number is a table you
                   have to count across to use. Sales wear the purple bubble
                   they wear on Results and Ads Data — the same mark for the
                   same thing, on every screen that shows it — and the leads
                   beside them are inked rather than left at the weight of a
                   frequency reading. An empty bubble says nothing, so a
                   nought is left as a nought. */
                const sold = c.key === "sales" && Number.isFinite(raw) && raw > 0;
                return (
                  <td
                    key={c.key}
                    className={cx(`is-${m.band.key}`, c.key === "results" && "whygrid__leads")}
                    title={`${m.label}: ${v}`}
                  >
                    {sold ? <span className="salepill">{v}</span> : v}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/* -------------------------------------------------------------------------
   THE CREATIVE FUNNEL

   Three stages, and each judged on what that stage is FOR. A top-of-funnel
   education piece and a bottom-of-funnel offer ad are not competing at the
   same thing, and ranking them together on cost per result kills the
   education one first — not because it is worse, because it is earlier.

   The stage each ad is in carries its own REASON, and any of them can be
   set by hand. An inferred stage that cannot explain itself is one nobody
   trusts enough to act on and nobody can correct.
   ------------------------------------------------------------------------- */

function Stage({ stage, currency, onPlay, onSet }) {
  const show = (m) => {
    if (!m || m.value == null || !Number.isFinite(m.value)) return "—";
    if (m.unit === "pct") return `${m.value.toFixed(m.value < 10 ? 1 : 0)}%`;
    if (m.unit === "x") return `${m.value.toFixed(1)}x`;
    if (m.unit === "ratio") return m.value.toFixed(2);
    if (m.unit === "money") return money(m.value, currency);
    return Math.round(m.value).toLocaleString("en-IN");
  };

  return (
    <article className={cx("stage", `stage--${stage.key}`)}>
      <header className="stage__head">
        <b className="stage__tag">{stage.label}</b>
        <div>
          <h4>{stage.job}</h4>
          <i>{stage.tells}</i>
        </div>
        <span className="stage__spend">
          {money(stage.totals.spend, currency)}
          <em>
            {stage.ads.length} {stage.ads.length === 1 ? "ad" : "ads"}
          </em>
        </span>
      </header>

      {!!stage.types.length && (
        <p className="stage__types">
          {stage.types.join(" · ")}
        </p>
      )}

      {stage.ads.length === 0 ? (
        <p className="stage__empty">Nothing running here.</p>
      ) : (
        <table className="stage__table">
          <thead>
            <tr>
              <th>Ad</th>
              {stage.metrics.map((key) => {
                const m = metricOf(key);
                return (
                  <th key={key} className="num" title={m.tells}>
                    {m.short}
                  </th>
                );
              })}
              <th />
            </tr>
          </thead>
          <tbody>
            {stage.ads.map((row) => (
              <tr key={row.key}>
                <td title={row.stage ? `In ${stage.label} because ${row.stage.why}.` : undefined}>
                  {row.ad && (
                    <button type="button" className="askbot__play" onClick={() => onPlay(row.ad)} aria-label={`Play ${row.label}`}>
                      <Play size={9} />
                    </button>
                  )}
                  {row.label}
                  {row.stage?.source === "manual" && <em className="stage__byhand">set</em>}
                </td>
                {stage.metrics.map((key) => {
                  const m = metricAt(row, key);
                  return (
                    <td key={key} className={cx("num", m && `is-${m.band.key}`)}>
                      {show(m)}
                    </td>
                  );
                })}
                <td className="stage__move">
                  <Select
                    value={row.ad?.funnelStage || ""}
                    onChange={(e) => onSet(row.ad, e.target.value)}
                    aria-label={`Stage for ${row.label}`}
                    title={row.stage ? `${row.stage.why}` : undefined}
                  >
                    <option value="">auto</option>
                    {STAGES.map((sp) => (
                      <option key={sp.key} value={sp.key}>
                        {sp.label}
                      </option>
                    ))}
                  </Select>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </article>
  );
}

export const COMPARES = [
  { key: "3v7", label: "last 3 days vs the 7 before", recent: 3, prior: 7 },
  { key: "7v7", label: "last 7 days vs the 7 before", recent: 7, prior: 7 },
  { key: "7v14", label: "last 7 days vs the 14 before", recent: 7, prior: 14 },
];

export default function Why({ data: raw, leadRows, spendRows, adFacts, budgets, update, currency = "INR", metaOn, onOpenAd }) {
  /* Topped up with whatever the Meta sync knows about each ad's copy, so
     the headline and primary-text levels cover the ads built in Ads Manager
     as well as the ones built here. */
  const data = useMemo(() => withCopy(raw, adFacts), [raw, adFacts]);
  const now = useMinute();
  const railRef = useRailMetrics();
  const today = todayIso();
  const minute = minuteNow(now);

  /* Paid leads only. The switch to every checkout row is gone: order_created
     and payment_failed are not leads in this business, and a card that could
     count them was a card that, by default, did. */
  const of = "paid";
  /* What today is judged against. The same weekday is the default — a
     Saturday against Saturdays — and the plain run of days is there for
     when yesterday belongs in the comparison. The choice used to offer only
     "the last 7 days" and then compare against Saturdays anyway. */
  const [against, setAgainstState] = useState(() => {
    try {
      return localStorage.getItem("adfarmer.insightsAgainst") || "weekday";
    } catch {
      return "weekday";
    }
  });
  const setAgainst = (v) => {
    setAgainstState(v);
    try {
      localStorage.setItem("adfarmer.insightsAgainst", v);
    } catch {
      // Private mode: it still works for this visit.
    }
  };
  const days = against === "14" ? 14 : 7;
  // No same-weekday lookback, so the baseline is the plain run of days.
  const weeks = against === "weekday" ? WEEKDAY_WEEKS : 0;
  const [compare, setCompare] = useState("3v7");
  // The running ads by default: a grid of forty of which eight are live is
  // one you filter in your head before you can read a row of it.
  const [liveOnly, setLiveOnly] = useState(true);
  /* The grid's own window and its own search. Both belong to the table
     rather than the page: you narrow to one ad to read its row, and you
     widen to a fortnight to see whether it has sold anything. */
  const [gridSpan, setGridSpan] = useState(14);
  const [gridQuery, setGridQuery] = useState("");
  const [playing, setPlaying] = useState(null);
  /* Closed on arrival, and remembered. It opened every time, so every visit
     began by closing twelve findings to reach the charts under them. The
     tab still carries the count and the top finding's headline, so closed
     is not hidden — and whichever way you leave it is how it opens next. */
  const [answerOpen, setAnswerOpen] = useLocalToggle("adfarmer.insightsAnswerOpen", false);
  // The run-in: what the table looked like day by day. Its own three picks.
  const [bumpLevel, setBumpLevel] = useState("ad");
  const [bumpMeasure, setBumpMeasure] = useState("paid");
  const [bumpDays, setBumpDays] = useState(14);
  const [bumpEnd, setBumpEnd] = useState("top");
  /* What the rail is showing: an ad, an ad set, or a day. Insights is where
     you find out an ad is running away with the month; the next question is
     what it is doing, and it should not cost you the page you are on. */
  const [subject, setSubject] = useState(null);
  const pickAd = (code) => setSubject(code ? { kind: "ad", code: String(code).toUpperCase() } : null);
  const pickSet = (code) => setSubject(code ? { kind: "adset", code: String(code).toUpperCase() } : null);
  const pickDay = (iso) => setSubject(iso ? { kind: "day", iso } : null);

  const chosen = COMPARES.find((c) => c.key === compare) || COMPARES[0];

  const model = useMemo(() => {
    if (!data || !leadRows?.length) return null;

    const pace = pacePoint(leadRows, { today, minute, days, of, weeks });
    const curve = curves(leadRows, { today, days, of, weeks });
    const sets = setPace(leadRows, data, { today, minute, days, of, weeks, budgets });
    const health = dataHealth(leadRows, spendRows, today);
    const cost = dailyCost(leadRows, spendRows, { today, days: 14 });
    /* What a normal day is worth per ad set — the figure you budget on, and
       a different question from the pacing table above it. Whole days only,
       so it does not move as today fills in. */
    const perDay = budgetSteps(setAverages(leadRows, spendRows, data, { today, days: 7 }), LADDER_RULES);

    const wins = splitWindows(today, { recent: chosen.recent, prior: chosen.prior });
    const prior = totalsIn(leadRows, spendRows, wins.prior);
    const recent = totalsIn(leadRows, spendRows, wins.recent);

    const inWindow = (w) => (spendRows || []).filter((r) => r.iso >= w.from && r.iso <= w.to);
    const metrics = metricRows(
      metricTotals(inWindow(wins.recent), recent),
      metricTotals(inWindow(wins.prior), prior),
      { days: wins.recent.days, wasDays: wins.prior.days },
    );
    const coverage = detailCoverage(inWindow(wins.recent));

    /* THE WHOLE GRID, over a window of its own.

       Deliberately the RECENT window and not the comparison pair: this
       table is a look at how things stand, and a column that silently
       meant "the three days before yesterday" would be read as "now".

       AND NOW A WINDOW YOU PICK. It took whatever the page was set to,
       which on a three-day range made every figure here a three-day total
       — enough spend to read, rarely enough sales. Seven, fourteen and
       thirty are the same three the rest of the app offers, so a fortnight
       here is the same fortnight as everywhere else. */
    const gridDays = GRID_DAYS.includes(gridSpan) ? gridSpan : 14;
    const gridTo = wins.recent.to;
    const gridWin = { from: addDays(gridTo, -(gridDays - 1)), to: gridTo, days: gridDays };
    const grid = bucketsFor("ad", {
      data,
      leadRows,
      spendRows,
      win: gridWin,
      only: liveOnly ? (a) => String(a.status || "") === "Active" : null,
    }).rows.sort((a, b) => b.totals.spend - a.totals.spend);

    /* EVERY AD, WHATEVER THE ACTIVE TOGGLE SAYS.

       Only used to answer a search: a creative's copies are the point of
       searching for it, and one of them being switched off is a fact about
       the creative rather than a reason to hide it. AD089 is a paused copy
       of AD067 and the toggle would have dropped it from the family,
       leaving a total that was silently short of one ad. The rows are
       still marked as not running, so nothing pretends otherwise. */
    const gridAll = liveOnly
      ? bucketsFor("ad", { data, leadRows, spendRows, win: gridWin }).rows
      : grid;

    /* The funnel reads the SAME buckets as the grid above it, so a figure
       in a stage and the same figure in the grid are one computation. */
    const stages = funnel(grid, data);


    const splitPaid = factorSplit(prior, recent, { through: "paid" });
    const mix = setMix(leadRows, spendRows, data, wins.prior, wins.recent);
    const moved = movers(leadRows, spendRows, data, wins.prior, wins.recent);

    const list = findings({
      pace,
      sets,
      split: splitPaid.ok ? splitPaid : null,
      mix,
      freq: { before: prior.frequency, now: recent.frequency },
      health,
      moved,
      totals: { recent, prior },
      bands: metrics,
      setLabelOf: (s) => (s ? setLabel(s) : "Leads with no ad"),
      fmt: (n) => money(n, currency),
    });

    // Where today ends if the rest of it runs like the usual day.
    const proj = projectDay(curve, pace);

    return { pace, curve, proj, cost, sets, perDay, health, wins, prior, recent, splitPaid, mix, moved, list, metrics, coverage, grid, gridAll, gridWin, stages };
  }, [data, leadRows, spendRows, today, minute, days, weeks, of, chosen, currency, liveOnly, gridSpan]);

  const gridDays = GRID_DAYS.includes(gridSpan) ? gridSpan : 14;
  const needle = gridQuery.trim().toLowerCase();

  /* THE COPIES COME WITH IT, AND SO DOES THE SUM.

     An ad promoted and then duplicated is running under three numbers, so
     asking about one of them shows a third of what that creative did.
     Searching AD067 brings its copies with it and adds a row for all of
     them together: read the one number, or read the creative.

     The family is lib/creatives.js's — a shared creative id, a sourceAdId,
     or the (D67) marker in a name, any of which is an edge — so typing any
     number in a family finds the whole of it.

     The combined row is the totals SUMMED and the rates computed once from
     the sum. A family's cost per lead is its spend over its leads, never
     the mean of three costs per lead, which would weight a row that spent
     a hundred rupees the same as one that spent fifty thousand. */
  const gridRows = useMemo(() => {
    if (!needle) return model?.grid || [];
    const rows = model?.grid || [];
    const text = (r) => `${r.ad?.number || ""} ${r.ad?.adName || ""} ${r.label || ""}`.toLowerCase();

    /* A NUMBER MEANS THAT AD, NOT EVERY AD CONTAINING IT.

       Typing 67 matched AD067 and AD1_67_ alike, so a search for one
       creative came back with a second family stapled underneath it —
       different ads, different copies, its own total, all of it noise.

       Digits are read as the ad number now: 67 is AD067 and nothing else.
       Only when no ad carries that number does it fall back to matching
       the text, so typing 67 can still find AD167 if there is no AD067. */
    const asNumber = /^\d+$/.test(needle) ? Number(needle) : null;
    const byNumberExact = asNumber == null ? [] : rows.filter((r) => r.ad && numPart(r.ad.number) === asNumber);
    const hits = byNumberExact.length ? byNumberExact : rows.filter((r) => text(r).includes(needle));
    const families = creativeFamilies(data);
    const byNumber = new Map((model?.gridAll || model?.grid || []).filter((r) => r.ad).map((r) => [String(r.ad.number).toUpperCase(), r]));
    // Every ad in the register, so a copy with no figures in the window can
    // still be given a row rather than a footnote.
    const adsByNumber = new Map((data?.ads || []).map((a) => [String(a.number || "").toUpperCase(), a]));
    const out = [];
    const seen = new Set();
    const doneFamily = new Set();

    hits.forEach((hit) => {
      const family = hit.ad ? familyOf(families, hit.ad.number) : null;
      const numbers = family?.numbers?.length ? family.numbers : [String(hit.ad?.number || "").toUpperCase()];
      const key = numbers.join("|");
      if (doneFamily.has(key)) return;
      doneFamily.add(key);

      /* Gathered by NUMBER, not by object. The row that matched comes from
         the filtered set and the family comes from the unfiltered one, so
         the same ad is two different objects — deduping on identity put
         AD067 in its own family twice and doubled the total. */
      const hitNumber = String(hit.ad?.number || "").toUpperCase();
      const kin = [];
      const took = new Set();
      [hitNumber, ...numbers].forEach((n) => {
        if (!n || took.has(n)) return;
        took.add(n);
        const row = byNumber.get(n);
        if (row) {
          kin.push(row);
          return;
        }
        /* A COPY WITH NOTHING IN THE WINDOW IS STILL ONE OF THE COPIES.

           It was named in a footnote and left out of the count, so a
           creative running under three numbers read "2 copies together" —
           which is a statement about the window dressed up as a statement
           about the creative. It gets a row of its own now, empty, and the
           count is the family's. The figures do not move, because nothing
           is what it contributed; only the honesty of the label does. */
        const ad = adsByNumber.get(n);
        if (!ad) return;
        const empty = metricTotals([], {});
        kin.push({
          key: `absent:${n}`,
          label: n,
          ad,
          totals: empty,
          metrics: metricRows(empty, null, { days: gridDays }),
          absent: true,
        });
      });
      kin.forEach((r) => {
        if (seen.has(r.key)) return;
        seen.add(r.key);
        out.push({ ...r, copy: String(r.ad?.number || "").toUpperCase() !== hitNumber });
      });

      if (kin.length > 1) {
        const totals = sumTotals(kin.map((r) => r.totals));
        out.push({
          key: `together:${key}`,
          label: `All ${kin.length} copies`,
          ad: null,
          together: kin.map((r) => r.label),
          totals,
          metrics: metricRows(totals, null, { days: gridDays }),
        });
      }
    });
    return out;
  }, [needle, model, data, gridDays]);

  if (!data) return null;
  if (!model) {
    return (
      <section className="why">
        <Empty>Import the leads sheet and this page can tell you what changed.</Empty>
      </section>
    );
  }

  const { pace, curve, proj, cost, sets, perDay, health, wins, prior, recent, splitPaid, mix, list, metrics, coverage, grid, gridWin, stages } = model;

  /* THE SEARCH FILTERS THE ROWS, NOT THE FIGURES.

     It narrows what is listed and nothing else: each row still holds the
     window's own totals, so finding one ad shows you that ad as it
     stands, not as a share of a smaller table. Number or name, either
     way, because AD067 and "Reels" are both how an ad gets called.

     It runs outside the memo above on purpose. Typing would otherwise
     rebuild every bucket on the page for each keystroke. */

  /* Everything the bot needs, and nothing it does not. The same rows, the
     same conversion value and the same minute the panels are drawn from, so
     a figure it quotes and a figure on the page are the same figure rather
     than two computations that agree today. */
  /* The three worth acting on, and the rest behind a click. The pace
     finding is pinned into the three because it is the question the page
     was built to answer, whatever it scores on a good morning. */
  const pinned = list.filter((f) => f.key === "pace");
  const others = list.filter((f) => f.key !== "pace");
  const shown = [...pinned, ...others.slice(0, 3 - pinned.length)];
  const rest = others.slice(Math.max(0, 3 - pinned.length));

  const costUsable = health.hasSpend && recent.spend > 0 && prior.spend > 0;

  /* A metric earns its place on screen by being off its mark or by having
     just moved off it. On a morning where nothing is wrong the five-star
     ones stand in, so the panel is never simply empty — "all nineteen are
     where you want them" is itself a thing worth being told. */
  const needsEye = (m) => m.band.key === "bad" || m.band.key === "watch" || m.crossed;
  const flagged = metrics.some(needsEye) ? metrics.filter(needsEye) : metrics.filter((m) => m.stars === 5);
  const calm = metrics.filter((m) => !flagged.includes(m));

  /* The detail panel, built once and put in one of two places: the rail
     beside the page, or — on a phone, where there is no rail — a sheet up
     from the bottom. Asked at render rather than remembered, so a window
     resized between picks answers with where it is now. */
  const rail = (
    <RailPanel
      subject={subject}
      data={data}
      leadRows={leadRows}
      spendRows={spendRows}
      adFacts={adFacts}
      days={bumpDays}
      today={today}
      metaOn={metaOn}
      fmt={(v) => `${currency === "INR" ? "₹" : ""}${Math.round(v).toLocaleString("en-IN")}`}
      onPlay={setPlaying}
      onOpenAd={onOpenAd}
      onPick={pickAd}
      onClose={() => setSubject(null)}
    />
  );
  const railSheet = Boolean(subject) && isPhone();

  return (
    /* --rail-top is measured off the LIVE header — its bottom edge in viewport
       coordinates — so the sticky chat clears it whether or not the ticker
       strip happens to be showing. */
    <section className="why" ref={railRef}>
      {/* THE PAGE IS TWO COLUMNS FROM HERE DOWN.

          The analysis on the left is what the app decided to tell you; the
          bot on the right is what you decided to ask. They read the same
          buckets, so they can never disagree — and the reason they are side
          by side rather than on two screens is that half the questions you
          ask are prompted by something you just read three inches to the
          left of the box you type into. */}
      <div className="why__split">
        <div className="why__main">
      <header className="page-head">
        <PageInfo page="insights" />
        <div>
          <h2 className="page-head__title">Insights</h2>
          <p className="page-head__sub whyline1" title="What changed, worked out from the rows already in the register — nothing here is a new pull.">
            Worked out from the register · read at {clockOf(minute)}
          </p>
        </div>
        <div className="why__controls">
          {/* Two filters, two different jobs, so each says which part of the page
             it moves rather than leaving the reader to find out by clicking. */}
          <label className="whypick" title="What today's hour-by-hour chart is compared with: the same weekday, or the plain run of days. It also moves the ad set table under the chart.">
            <span>today vs</span>
            <Select value={against} onChange={(e) => setAgainst(e.target.value)}>
              <option value="weekday">the same weekday</option>
              <option value="7">the last 7 days</option>
              <option value="14">the last 14 days</option>
            </Select>
          </label>
          <label className="whypick" title="The two windows the What changed section, the metric table and the movers are worked out from. It does not touch the hour-by-hour chart.">
            <span>changes vs</span>
            <Select value={compare} onChange={(e) => setCompare(e.target.value)}>
              {COMPARES.map((c) => (
                <option key={c.key} value={c.key}>
                  {c.label}
                </option>
              ))}
            </Select>
          </label>
        </div>
      </header>


      {/* THE ANSWER. Ranked, and in words. */}
      {/* THREE, THEN THE REST PUT AWAY.

          Eight findings at once is a wall, and a wall is a thing you scan
          rather than read. Three is what fits above the fold and what a
          person will actually act on in one morning; the rest are one click
          away and the count says whether that click is worth making. */}
      {/* ------------------------------------------------------------------
          THE RUN-IN: the table, day by day
          ------------------------------------------------------------------ */}
      <div className="panel panel--pad stack why__panel">
        <div>
          <h3 className="section-title">The run-in</h3>
          <p className="whynote" title="Every ad a line, its height its place in the table on that day, counted up from the start of the window. The crossings are the point: where one ad went past another, and when.">
            Each ad is a line; where two cross, one ad passed the other.
          </p>
        </div>
        <BumpChart
          leadRows={leadRows}
          spendRows={spendRows}
          data={data}
          today={today}
          only={liveOnly ? (a) => String(a.status || "") === "Active" : null}
          days={bumpDays}
          measure={bumpMeasure}
          level={bumpLevel}
          onDays={setBumpDays}
          onMeasure={setBumpMeasure}
          onLevel={setBumpLevel}
          end={bumpEnd}
          onEnd={setBumpEnd}
          onPick={(code) => (bumpLevel === "adset" ? pickSet(code) : pickAd(code))}
          picked={subject && (subject.kind === "ad" || subject.kind === "adset") ? subject.code : null}
          fmt={(v) => `${currency === "INR" ? "₹" : ""}${Math.round(v).toLocaleString("en-IN")}`}
        />
      </div>

      {/* ------------------------------------------------------------------
          THE WORKING, PART ONE: TODAY
          ------------------------------------------------------------------ */}
      <div className="panel panel--pad stack why__panel">
        <div>
          <h3 className="section-title">Today, hour by hour</h3>
          <p className="whynote" title="Against the same minute on each of the comparison days — not against their totals, which is what makes a normal morning look like a disaster. Cost is day by day: Meta reports spend by the day, not the hour.">
            Compared with the same minute on {basisPhrase(pace)}.
          </p>
        </div>

        <div className="whyline">
          <span className="whyline__big">{pace.today}</span>
          <span className="whyline__unit">
            {pace.label} by {clockOf(minute)}
          </span>
          <span className={cx("whyline__verdict", `is-${pace.verdict}`)}>
            {pace.verdict === "slowest"
              ? `slowest of ${basisPhrase(pace)}`
              : pace.verdict === "behind"
                ? `${pace.gap} behind the usual`
                : pace.verdict === "best"
                  ? `best of ${basisPhrase(pace)}`
                  : pace.verdict === "ahead"
                    ? `${Math.abs(pace.gap)} ahead of the usual`
                    : "exactly the usual"}
          </span>
          <span className="whyline__band">
            {/* Whatever the baseline turned out to be. Calling it "the week"
                when it is four Thursdays describes the wrong comparison. */}
            usually <b>{pace.median}</b> by now · {basisPhrase(pace)} ran <b>{pace.low}</b>–<b>{pace.high}</b> · yesterday{" "}
            <b>{pace.yesterday ?? "—"}</b>
            {proj && (
              <>
                {" "}
                · likely to end the day with <b>~{proj.end}</b> in total
              </>
            )}
          </span>
        </div>

        {/* TWO CHARTS, SIDE BY SIDE.

            Paid leads through the day on the left, and what a paid lead has
            cost on the right — the two questions a slow morning raises, read
            at the same glance. */}
        <div className="whycharts">
          <div className="whycharts__cell">
            <h4 className="whycharts__title">Leads, hour by hour</h4>
            <DayCurve
              curve={curve}
              minute={minute}
              label={pace.label}
              pace={pace}
              proj={proj}
              /* Coloured by the verdict rather than for decoration: the line is
                 green when the day is ahead and red when it is behind, which is
                 the same test the badge beside the figure above it uses. */
              tone={["slowest", "behind"].includes(pace.verdict) ? "bad" : ["ahead", "best"].includes(pace.verdict) ? "good" : "flat"}
            />
          </div>
          <div className="whycharts__cell">
            <h4 className="whycharts__title">CPL, day by day</h4>
            <CostByDay cost={cost} currency={currency} onPick={pickDay} picked={subject?.kind === "day" ? subject.iso : null} />
          </div>
          <div className="whycharts__cell">
            <h4 className="whycharts__title">Spend, hour by hour</h4>
            <SpendByHour currency={currency} />
          </div>
        </div>

        {!!sets.length && (
          <Fold label="Ad set by ad set" count={sets.length}>
          <table className="whytable">
            <thead>
              <tr>
                <th>Ad set</th>
                <th className="num">By now</th>
                <th className="num">Usually</th>
                <th className="num">Short by</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {sets.slice(0, 8).map((s) => (
                <tr
                  key={s.key}
                  className={cx(s.gap > 0 && s.median >= 1 && "is-short", s.set && "is-pickable", s.set && subject?.kind === "adset" && subject.code === String(s.set.number).toUpperCase() && "is-picked")}
                  onClick={s.set ? () => pickSet(s.set.number) : undefined}
                >
                  <td className="whytable__name">{s.set ? setLabel(s.set) : "Leads naming no ad"}</td>
                  <td className="num" data-label="By now">{s.today}</td>
                  <td className="num" data-label="Usually">{s.median}</td>
                  <td className="num" data-label="Short by">{s.gap > 0 ? s.gap : "—"}</td>
                  <td className="whytable__spark">
                    <span
                      className="whytable__fill"
                      style={{ width: `${Math.min(100, (s.today / Math.max(1, s.median || s.today)) * 100)}%` }}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          </Fold>
        )}

        {/* WHAT A NORMAL DAY IS WORTH, SET BY SET.

            The fold above answers "is today keeping up". This answers "what
            does a day of this set cost and bring", which is the figure you
            budget on and the one that was nowhere on the page. Whole days
            only, so it holds still while today fills in — and each row says
            how many days it is an average of, because three days and thirty
            are very different claims to make with one number. */}
        {!!perDay.length && (
          <Fold label="A day, ad set by ad set" count={perDay.length}>
            <table className="whytable">
              <thead>
                <tr>
                  <th>Ad set</th>
                  <th className="num">Leads a day</th>
                  <th className="num">Opt-ins a day</th>
                  <th className="num">Spend a day</th>
                  <th className="num">Its CPL</th>
                  <th className="num">Days</th>
                  <th>Do next</th>
                </tr>
              </thead>
              <tbody>
                {perDay.slice(0, 10).map((s) => (
                  <tr
                    key={s.key}
                    className={cx(
                      s.set && "is-pickable",
                      s.set && subject?.kind === "adset" && subject.code === String(s.set.number).toUpperCase() && "is-picked",
                    )}
                    onClick={s.set ? () => pickSet(s.set.number) : undefined}
                  >
                    <td className="whytable__name">{s.set ? setLabel(s.set) : "Leads naming no ad"}</td>
                    <td className="num" data-label="Leads a day">{s.leadsPerDay}</td>
                    <td className="num" data-label="Opt-ins a day">{s.optInsPerDay}</td>
                    <td className="num" data-label="Spend a day">{money(s.spendPerDay, currency)}</td>
                    {/* No lead behind the money is not a cost of nothing. */}
                    <td className={cx("num", s.cpl == null && "num--nil")} data-label="Its CPL">{s.cpl == null ? "—" : money(s.cpl, currency)}</td>
                    <td className="num" data-label="Days" title={`Averaged over the ${s.days} day${s.days === 1 ? "" : "s"} this set ran in the last 7`}>
                      {s.days}
                    </td>
                    {/* The suggestion and the money it means, on one line,
                        because "give it more" without a number is not a
                        suggestion. The reason is the hover: it is the same
                        sentence every time and would be a wall of text down
                        the column. */}
                    <td className="whybudget" data-label="Do next" title={s.why}>
                      <span className={cx("whybudget__chip", `is-${s.action}`)}>{BUDGET_WORD[s.action]}</span>
                      {s.action === "stop" ? (
                        <b className="whybudget__to">off</b>
                      ) : s.nextPerDay !== s.spendPerDay ? (
                        <>
                          <b className="whybudget__to">{money(s.nextPerDay, currency)}</b>
                          <i className="whybudget__note">
                            a day{s.extraLeads ? ` · about ${s.extraLeads} more leads` : ""}
                          </i>
                        </>
                      ) : (
                        <i className="whybudget__note">as it is</i>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p
              className="whynote"
              title={`The last seven whole days, today left out. Each figure is that set's own total over the days it ran. What to do next is your own rule — under ${money(LADDER_RULES.winCpl, currency)} a lead is a winner, over ${money(LADDER_RULES.poorCpl, currency)} is not worth running. A quarter more at a time on purpose: cost per lead rises as a set is pushed, so the figures beside it are the best case, not a forecast.`}
            >
              Last seven whole days, today left out · winner under {money(LADDER_RULES.winCpl, currency)}, poor over{" "}
              {money(LADDER_RULES.poorCpl, currency)} a lead.
            </p>
          </Fold>
        )}
      </div>

      <div className="panel panel--pad stack why__panel">
        <div className="whygrid__head">
          <div>
            <h3 className="section-title">Every ad, every metric</h3>
            <p className="whynote" title="Totals for the window, not a daily rate — a look at how things stand rather than a comparison. Every cell is coloured against your own bands.">
              {gridWin.from} to {gridWin.to} · window totals
            </p>
          </div>
          {/* The toggle lives here now. It governed this grid from inside
              the creative funnel above, which was fine while that panel was
              always open — folded away, its control went with it. */}
          <div className="whygrid__tools">
            <label className="whygrid__search">
              <Search size={12} aria-hidden="true" />
              <input
                type="search"
                value={gridQuery}
                placeholder="Find an ad"
                aria-label="Find an ad by number or name"
                onChange={(e) => setGridQuery(e.target.value)}
              />
            </label>
            {/* Its own window. Fifty-seven ads over three days is mostly
                blank cells; over a fortnight it is a table. */}
            <div className="whyseg" role="group" aria-label="Window">
              {GRID_DAYS.map((d) => (
                <button key={d} type="button" className={cx("whyseg__b", gridDays === d && "is-on")} onClick={() => setGridSpan(d)}>
                  {d}d
                </button>
              ))}
            </div>
            <div className="whyseg" role="group" aria-label="Which ads">
              {[
                { k: true, label: "Active" },
                { k: false, label: "All" },
              ].map((o) => (
                <button
                  key={String(o.k)}
                  type="button"
                  className={cx("whyseg__b", liveOnly === o.k && "is-on")}
                  onClick={() => setLiveOnly(o.k)}
                >
                  {o.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        <Matrix
          rows={gridRows}
          currency={currency}
          onPlay={setPlaying}
          onPick={pickAd}
          picked={subject?.kind === "ad" ? subject.code : null}
          query={gridQuery}
          total={grid.length}
          adFacts={adFacts}
        />
      </div>

      {/* ------------------------------------------------------------------
          WHAT CHANGED — at the foot, folded

          It was the first thing on the page and the last thing read: the
          charts above answer the question it opens with, and three
          paragraphs of prose between the heading and them was three
          paragraphs in the way. Still here, still complete, one click down.
          ------------------------------------------------------------------ */}
      {/* The whole answer folds away. On a morning when you already know
          what is wrong, three paragraphs of the app telling you is three
          paragraphs between you and the charts. */}
      <div className="whyanswer">
        <button type="button" className="whyanswer__tab" onClick={() => setAnswerOpen(!answerOpen)} aria-expanded={answerOpen}>
          <ChevronRight size={13} />
          {answerOpen ? "Hide what changed" : "What changed"}
          <b>{list.length}</b>
          {!answerOpen && list[0] && <i>{list[0].headline}</i>}
        </button>
      </div>

      <div className="why__findings" hidden={!answerOpen}>
        {list.length ? (
          <>
            {shown.map((f) => (
              <Finding key={f.key} f={f} currency={currency} />
            ))}
            {!!rest.length && (
              <Fold label="More that moved" count={rest.length}>
                <div className="why__findings">
                  {rest.map((f) => (
                    <Finding key={f.key} f={f} currency={currency} />
                  ))}
                </div>
              </Fold>
            )}
          </>
        ) : (
          <Empty>Nothing has moved enough to be worth reporting.</Empty>
        )}
      </div>

      {playing && <AdPreview ad={playing} onClose={() => setPlaying(null)} />}
        </div>

        {/* On a phone the rail has nowhere to be: it is hidden there, so
            pressing a line in the run-in picked an ad and showed nothing.
            The same panel comes up as a sheet instead — where the thumb
            already is, the way the calendar and the score guide do. */}
        {railSheet ? (
          <Sheet label="The ad" onClose={() => setSubject(null)}>
            {rail}
          </Sheet>
        ) : (
          <aside className={cx("why__rail", !subject && "is-empty")}>{rail}</aside>
        )}
      </div>
    </section>
  );
}
