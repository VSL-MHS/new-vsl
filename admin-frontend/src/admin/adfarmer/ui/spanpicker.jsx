import React from "react";
import { CalendarDays } from "lucide-react";
import { SPANS, spanOf, todayIso, dateOf } from "../lib/daterange.js";
import DateRange from "./daterange.jsx";
import { cx } from "./bits.jsx";

/* ==========================================================================
   HOW FAR BACK

   The same date filter as the rest of the admin app: 1D · 7D · This month ·
   Last month as one segmented row, then Custom, which opens the calendar card (Yesterday ·
   This month · Last month · Maximum on top, two months below). All of them
   write the same from/to, so there is one answer to "what range is this
   screen showing".

   The Custom button names what is applied whenever it is not one of the four
   chips: the dates themselves ("Nov 1 – Nov 14, 2026"), or "Maximum" for all
   time (an empty from/to, which every screen reads as everything).

   Inclusive and ending TODAY. "7D" means today and the six before it —
   what the strip means by it, and what Ads Manager means by it.
   ========================================================================== */

const short = (iso) => dateOf(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" });
const nice = (iso) => dateOf(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
export function rangeLabel(from, to) {
  if (!from && !to) return "Max";
  if (from && to && from === to) return nice(from);
  if (from && to) return `${from.slice(0, 4) === to.slice(0, 4) ? short(from) : nice(from)} – ${nice(to)}`;
  return from ? `From ${nice(from)}` : `Until ${nice(to)}`;
}

export default function SpanPicker({ from, to, onChange, bounds, size = "sm" }) {
  const today = todayIso();
  const now = spanOf(from, to, today);
  const onChip = SPANS.some((sp) => sp.key === now);
  return (
    <div className={cx("row spanpicker spanseg", size === "sm" && "spanseg--sm")} role="group" aria-label="Date range">
      {SPANS.map((sp) => (
        <button
          key={sp.key}
          type="button"
          title={sp.title}
          className={cx("spanseg__btn", now === sp.key && "is-on")}
          onClick={() => {
            const r = sp.range(today);
            onChange(r.from, r.to);
          }}
        >
          {sp.label}
        </button>
      ))}
      <DateRange
        compact
        from={from}
        to={to}
        bounds={bounds}
        onChange={onChange}
        trigger={{
          on: !onChip,
          label: onChip ? "Custom" : rangeLabel(from, to),
          icon: <CalendarDays size={14} />,
        }}
      />
    </div>
  );
}
