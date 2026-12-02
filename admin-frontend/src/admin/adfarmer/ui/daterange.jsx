import React, { useEffect, useMemo, useRef, useState } from "react";
import { CalendarDays, ChevronLeft, ChevronRight } from "lucide-react";
import {
  WEEKDAYS,
  addMonths,
  buildPresets,
  countDays,
  describeRange,
  matchPreset,
  monthGrid,
  monthLabel,
  nextSelection,
  startOfMonth,
  todayIso,
} from "../lib/daterange.js";
import { Sheet, isPhone } from "./sheet.jsx";
import { cx } from "./bits.jsx";

/* ==========================================================================
   DATE RANGE

   Two bare date inputs asked you to know the answer before you could ask the
   question — to work out for yourself which Monday started last week, and to
   type both ends of it correctly. This is the shape Ads Manager uses, because
   this screen gets read side by side with that one: named ranges down the
   left, two months of calendar on the right, and nothing applied until you
   say so.

   Nothing is applied until Update. A date picker that reloads the figures on
   the first of your two clicks shows you a day of data you never asked for
   and makes you watch it redraw twice.
   ========================================================================== */

function Month({ anchor, from, to, hovering, min, max, onPick, onHover }) {
  const weeks = useMemo(() => monthGrid(anchor), [anchor]);
  // While one end is open, the range previews against wherever the cursor is.
  const end = to || (from && hovering && hovering > from ? hovering : to);

  return (
    <div className="cal__month">
      <div className="cal__caption">{monthLabel(anchor)}</div>
      <div className="cal__grid cal__grid--head">
        {WEEKDAYS.map((d) => (
          <span key={d} className="cal__wd">
            {d}
          </span>
        ))}
      </div>
      <div className="cal__grid">
        {weeks.flat().map((cell) => {
          const disabled = (min && cell.iso < min) || (max && cell.iso > max);
          const isFrom = cell.iso === from;
          const isTo = cell.iso === end;
          const inside = from && end && cell.iso > from && cell.iso < end;
          return (
            <button
              key={cell.iso}
              type="button"
              disabled={disabled}
              className={cx(
                "cal__day",
                cell.outside && "cal__day--outside",
                inside && "cal__day--inside",
                (isFrom || isTo) && "cal__day--edge",
                isFrom && end && end !== from && "cal__day--start",
                isTo && from && end !== from && "cal__day--end"
              )}
              onClick={() => onPick(cell.iso)}
              onMouseEnter={() => onHover(cell.iso)}
            >
              {cell.day}
            </button>
          );
        })}
      </div>
    </div>
  );
}

/* The two months shown when the panel opens. The selection — or the last day
   there is data for — belongs in the RIGHT pane, so the month you care about
   is the one nearest the days before it. Anchoring on it directly puts a
   month of greyed-out future on screen and the interesting weeks off the left
   edge. */
function openingAnchor(from, to, bounds) {
  const focus = from || to || bounds.max || todayIso();
  return addMonths(startOfMonth(focus), -1);
}

/* ALL TIME IS NOT ALWAYS ON OFFER.

   On the lists it is the right answer and the usual one: show me every ad I
   ever ran. On the Dashboard it is not an answer at all — every figure there
   is one window held against the window before it, and there is nothing
   before all time. So the Dashboard asks for the button to be left off
   rather than offering a range it cannot draw. */
/* `compact` + `trigger` (SpanPicker's Custom button): the button is drawn as the
   last segment of the 1D · 7D · 15D · 30D row ({ on, label, icon }), and the card
   puts Yesterday · This month · Last month · Maximum in a row on top instead of
   the long list down the left. */
export default function DateRange({ from, to, onChange, bounds = {}, allowAll = true, className, compact = false, trigger = null }) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState({ from, to, picking: false });
  const [hovering, setHovering] = useState(null);
  const [anchor, setAnchor] = useState(() => openingAnchor(from, to, bounds));
  const box = useRef(null);
  /* On a phone the calendar is a sheet from the bottom with one month at a
     time and bigger days to tap (see sheet.jsx). Drawn beside its button it
     was clipped to a strip inside the swipeable row of page controls. */
  const phone = open && isPhone();

  const presets = useMemo(() => buildPresets(todayIso(), bounds), [bounds.min, bounds.max]);
  const active = matchPreset(draft.from, draft.to, presets);

  // Re-open showing what is currently applied, not where you left off last
  // time — the panel should always agree with the button that opened it.
  useEffect(() => {
    if (!open) return undefined;
    setDraft({ from, to, picking: false });
    setHovering(null);
    setAnchor(openingAnchor(from, to, bounds));
    // A sheet closes from its own backdrop; only the pop-over needs click-away.
    if (phone) return undefined;

    function onAway(e) {
      if (!box.current?.contains(e.composedPath?.()[0] ?? e.target)) setOpen(false);
    }
    function onKey(e) {
      if (e.key === "Escape") setOpen(false);
    }
    document.addEventListener("mousedown", onAway);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onAway);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, from, to, bounds.max, phone]);

  function apply(next) {
    onChange(next.from || "", next.to || "");
    setOpen(false);
  }

  const days = countDays(draft.from, draft.to);
  const incomplete = draft.picking && draft.from && !draft.to;
  /* Nothing picked, and no all time to call it: the foot says what to do
     rather than naming a range that is not on offer here. */
  const blank = !draft.from && !draft.to && !allowAll;

  const pick = (key) => presets.find((p) => p.key === key);
  const presetButtons = compact ? (
    <>
      {["yesterday", "thisMonth", "lastMonth"].map(pick).filter(Boolean).map((p) => (
        <button
          key={p.key}
          type="button"
          className={cx("cal__preset", active === p.key && "cal__preset--on")}
          onClick={() => apply(p)}
        >
          {p.label}
        </button>
      ))}
      {allowAll && (
        <button
          type="button"
          className={cx("cal__preset", active === "all" && "cal__preset--on")}
          onClick={() => apply({ from: "", to: "" })}
        >
          Maximum
        </button>
      )}
    </>
  ) : (
    <>
      {allowAll && (
        <button
          type="button"
          className={cx("cal__preset", active === "all" && "cal__preset--on")}
          onClick={() => apply({ from: "", to: "" })}
        >
          All time
        </button>
      )}
      {!phone && allowAll && <div className="cal__rule" />}
      {presets.map((p) => (
        <button
          key={p.key}
          type="button"
          className={cx("cal__preset", active === p.key && "cal__preset--on")}
          onClick={() => apply(p)}
        >
          {p.label}
        </button>
      ))}
    </>
  );

  const foot = (
    <div className="cal__foot">
      <span className="cal__read">
        {incomplete ? "Pick the second date" : blank ? "Pick a range, or a name on the left" : describeRange(draft.from, draft.to)}
        {!incomplete && days > 1 && <span className="cal__days"> · {days} days</span>}
      </span>
      <div className="row" style={{ gap: 6 }}>
        <button type="button" className="btn btn--quiet" onClick={() => setOpen(false)}>
          Cancel
        </button>
        <button type="button" className="btn btn--primary" disabled={incomplete || blank} onClick={() => apply(draft)}>
          Update
        </button>
      </div>
    </div>
  );

  // The month the phone shows: the right-hand one of the desktop pair.
  const phoneMonth = addMonths(anchor, 1);

  return (
    <div className={cx("cal", compact && "cal--compact", className)} ref={box}>
      {trigger ? (
        <button
          type="button"
          className={cx("spanseg__btn spanseg__custom", (trigger.on || open) && "is-on")}
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
        >
          {trigger.icon}
          <span>{trigger.label}</span>
        </button>
      ) : (
      <button
        type="button"
        className={cx("btn btn--ghost cal__trigger", open && "btn--on")}
        onClick={() => setOpen((v) => !v)}
      >
        <CalendarDays size={13} />
        {/* With all time not on offer, an empty range is not "all time" —
            it is nothing picked yet, and the button has to say that rather
            than naming a range the screen is not showing. */}
        {from || to || allowAll ? describeRange(from, to) : "Pick dates"}
      </button>
      )}

      {open && phone && (
        <Sheet label="Choose dates" onClose={() => setOpen(false)}>
          <div className="calsheet">
            <div className="bsheet__head">
              <b className="bsheet__title">Dates</b>
              <button type="button" className="btn btn--quiet btn--sm" onClick={() => setOpen(false)}>
                Close
              </button>
            </div>
            <div className="calsheet__presets">{presetButtons}</div>
            <div className="calsheet__nav">
              <button type="button" className="btn btn--ghost" aria-label="Previous month" onClick={() => setAnchor(addMonths(anchor, -1))}>
                <ChevronLeft size={16} />
              </button>
              <b>{monthLabel(phoneMonth)}</b>
              <button type="button" className="btn btn--ghost" aria-label="Next month" onClick={() => setAnchor(addMonths(anchor, 1))}>
                <ChevronRight size={16} />
              </button>
            </div>
            <Month
              anchor={phoneMonth}
              from={draft.from}
              to={draft.to}
              hovering={null}
              min={bounds.min}
              max={bounds.max}
              onPick={(iso) => setDraft((d) => nextSelection(d, iso))}
              onHover={() => {}}
            />
            {foot}
          </div>
        </Sheet>
      )}

      {open && !phone && (
        <div className={cx("cal__panel", compact && "cal__panel--compact")}>
          <div className="cal__presets">{presetButtons}</div>

          <div className="cal__body">
            <div className="cal__nav">
              <button type="button" className="btn btn--ghost btn--sm" onClick={() => setAnchor(addMonths(anchor, -1))}>
                <ChevronLeft size={14} />
              </button>
              <button type="button" className="btn btn--ghost btn--sm" onClick={() => setAnchor(addMonths(anchor, 1))}>
                <ChevronRight size={14} />
              </button>
            </div>

            <div className="cal__months" onMouseLeave={() => setHovering(null)}>
              {[anchor, addMonths(anchor, 1)].map((m) => (
                <Month
                  key={m}
                  anchor={m}
                  from={draft.from}
                  to={draft.to}
                  hovering={hovering}
                  min={bounds.min}
                  max={bounds.max}
                  onPick={(iso) => setDraft((d) => nextSelection(d, iso))}
                  onHover={setHovering}
                />
              ))}
            </div>

            {foot}
          </div>
        </div>
      )}
    </div>
  );
}
