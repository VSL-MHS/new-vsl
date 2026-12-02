import React, { useState } from "react";
import { ArrowDown, ArrowUp } from "lucide-react";
import { BUMP_ENDS, BUMP_LEVELS, BUMP_MEASURES, bumpSeries, spells } from "../lib/bump.js";
import { cx, useWidth } from "./bits.jsx";

/* ==========================================================================
   THE RUN-IN, DRAWN

   One line per ad, its height its rank on the day, so the crossings ARE the
   story: the day AD067 went past AD080 is a pixel you can point at, and no
   table has that in it.

   Curved, not stepped. A rank change happens somewhere between two days and
   nobody knows where, so a line that eases from one row to the next is the
   honest shape; a right-angled step claims the ad overtook at midnight.

   A line starts on the day its ad first has something to be ranked on, and
   stops if it never had any: an ad joins the table when it earns a place.
   ========================================================================== */

const ROW = 30;
/* The label column on the right, and the width below which there is not
   room for the long version of it. */
const NAMES = { wide: 210, narrow: 86 };
const TIGHT = 620;
const PAD = { top: 16, bottom: 26, left: 34 };
// Drawn at the column's own width; this is only what to use before the
// first measurement comes back.
const W_FALLBACK = 860;

/* `series` (rebuild phase 3): the lines worked out on the server (figures.js bumpFigures) —
   given, the rows are not read here at all. */
export default function BumpChart({ leadRows, spendRows, data, today, only, days = 14, measure = "paid", level = "ad", end = "top", onDays, onMeasure, onLevel, onEnd, onPick, picked, fmt, series: given = null }) {
  const [hover, setHover] = useState(null);
  const [box, boxW] = useWidth();
  const W = boxW || W_FALLBACK;
  const tight = W < TIGHT;
  const padRight = tight ? NAMES.narrow : NAMES.wide;
  const series = given || bumpSeries(leadRows, spendRows, data, { today, days, level, measure, end, only, top: 10 });
  const { isos, rows, measure: m } = series;
  const H = PAD.top + PAD.bottom + Math.max(1, rows.length) * ROW;
  /* The chart has as many rows as it draws lines. A line ranked below the
     last of them has no row to sit on — it used to be drawn under the panel
     altogether — so it simply is not on the table that day, and appears the
     day it climbs into it. */
  const onTable = (rank) => (rank == null || rank > rows.length ? null : rank);
  const x = (i) => PAD.left + (i / Math.max(1, isos.length - 1)) * (W - PAD.left - padRight);
  const y = (rank) => PAD.top + (rank - 0.5) * ROW;

  /* The curve: flat across each day, easing across the gap between them, so
     an overtake reads as one move rather than a diagonal through the week.

     Drawn a SPELL at a time. An ad that was on the table early, dropped off
     for a week and climbed back is two spells — joined up, the line sailed
     smoothly across days the ad was nowhere near the table, with no dots on
     it, which is exactly how it was caught. */
  const path = (ranks) =>
    spells(ranks, rows.length)
      .map(({ from, to }) => {
        let d = `M${x(from).toFixed(1)},${y(ranks[from]).toFixed(1)}`;
        for (let i = from + 1; i <= to; i += 1) {
          const ly = y(ranks[i - 1]);
          const px = x(i);
          const py = y(ranks[i]);
          const mid = (x(i - 1) + px) / 2;
          d +=
            ly === py
              ? ` L${px.toFixed(1)},${py.toFixed(1)}`
              : ` C${mid.toFixed(1)},${ly.toFixed(1)} ${mid.toFixed(1)},${py.toFixed(1)} ${px.toFixed(1)},${py.toFixed(1)}`;
        }
        return d;
      })
      .join(" ");

  const money = (v) => (fmt ? fmt(v) : `₹${Math.round(v).toLocaleString("en-IN")}`);
  const show = (v) => (v == null ? "—" : m.money ? money(v) : m.fmt ? m.fmt(v) : String(v));
  const dayLabel = (iso) => Number(iso.slice(8, 10));

  return (
    <div className="bump" ref={box}>
      <div className="bump__picks">
        <span className="bump__pickset" role="tablist" aria-label="Ads or ad sets">
          {BUMP_LEVELS.map((l) => (
            <button key={l.key} type="button" role="tab" aria-selected={l.key === level} className={cx(l.key === level && "is-on")} onClick={() => onLevel?.(l.key)}>
              {l.label}
            </button>
          ))}
        </span>
        <span className="bump__pickset" role="tablist" aria-label="Ranked on">
          {BUMP_MEASURES.map((one) => (
            <button key={one.key} type="button" role="tab" aria-selected={one.key === measure} className={cx(one.key === measure && "is-on")} onClick={() => onMeasure?.(one.key)}>
              {one.label}
            </button>
          ))}
        </span>
        <span className="bump__pickset" role="tablist" aria-label="Which end of the table">
          {BUMP_ENDS.map((e) => (
            <button
              key={e.key}
              type="button"
              role="tab"
              aria-selected={e.key === end}
              className={cx("bump__endbtn", e.key === end && "is-on")}
              onClick={() => onEnd?.(e.key)}
              /* The arrow says which way the table is being read, which is the
                 part "top" and "bottom" leave to the reader. */
              title={e.key === "top" ? "The best of them, best first" : "The last of them, least first"}
            >
              {e.key === "top" ? <ArrowUp size={11} /> : <ArrowDown size={11} />}
              {e.label}
            </button>
          ))}
        </span>
        <span className="bump__pickset" role="tablist" aria-label="Days">
          {[7, 14, 30].map((d) => (
            <button key={d} type="button" role="tab" aria-selected={d === days} className={cx(d === days && "is-on")} onClick={() => onDays?.(d)}>
              {d}d
            </button>
          ))}
        </span>
      </div>

      {!rows.length ? (
        <p className="bump__empty">
          Nothing has {m.best === "low" ? "a cost per lead" : m.label.toLowerCase()} in these {days} days yet, so there is no table to run.
        </p>
      ) : (
        <>
          <svg viewBox={`0 0 ${W} ${H}`} className="bump__svg" role="img" aria-label={`${series.level.label} ranked on ${m.label}, day by day`}>
            {rows.map((_, i) => (
              <g key={i}>
                <line className="bump__rowline" x1={PAD.left} x2={W - padRight} y1={y(i + 1)} y2={y(i + 1)} />
                <text className="bump__rank" x={PAD.left - 10} y={y(i + 1) + 4} textAnchor="end">
                  {i + 1}
                </text>
              </g>
            ))}

            {isos.map((iso, i) =>
              i % Math.ceil(isos.length / 15) === 0 || i === isos.length - 1 ? (
                <text key={iso} className="bump__day" x={x(i)} y={H - 8} textAnchor="middle">
                  {dayLabel(iso)}
                </text>
              ) : null,
            )}

            {rows.map((r) => (
              <g
                key={r.key}
                // A line is the thing: pressing it opens that ad, or that ad set.
                className={cx(
                  "bump__line",
                  hover && hover !== r.key && "is-dim",
                  hover === r.key && "is-on",
                  picked && picked === String(r.code).toUpperCase() && "is-picked",
                  onPick && "is-pickable",
                )}
                onMouseEnter={() => setHover(r.key)}
                onMouseLeave={() => setHover(null)}
                onClick={onPick ? () => onPick(r.code) : undefined}
              >
                <path d={path(r.ranks)} stroke={r.colour} />
                {r.ranks.map(onTable).map((rank, i) =>
                  rank == null ? null : <circle key={i} cx={x(i)} cy={y(rank)} r={i === isos.length - 1 ? 4.5 : 2.6} fill={r.colour} />,
                )}
                {r.final.rank != null && (
                  <>
                    <line className="bump__tail" x1={x(isos.length - 1)} x2={W - padRight + 14} y1={y(r.final.rank)} y2={y(r.final.rank)} stroke={r.colour} />
                    <text className="bump__name" x={W - padRight + 20} y={y(r.final.rank) - 1} fill={r.colour}>
                      {r.code}
                    </text>
                    {/* The figure and the rank are the first thing to go
                        when the column is narrow: the name is the part
                        that cannot be read off the picture, and the rank
                        is already the height of the line. */}
                    {!tight && (
                      <text className="bump__value" x={W - padRight + 20} y={y(r.final.rank) + 11}>
                        {show(r.final.value)} · #{r.final.rank}
                      </text>
                    )}
                  </>
                )}
              </g>
            ))}
          </svg>

          <p className="bump__note" title={`${series.level.label} ranked on ${m.label.toLowerCase()} since ${isos[0]}, counted up day by day — a line crosses where one went past another.`}>
            {series.level.label} ranked on {m.label.toLowerCase()} since {isos[0]}
            {series.total > series.shown &&
              (end === "bottom"
                ? ` · last ${series.shown} of ${series.total}`
                : ` · top ${series.shown} of ${series.total}`)}
          </p>
        </>
      )}
    </div>
  );
}
