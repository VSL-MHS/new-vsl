import { shadowHost } from "../lib/shadow.js";
import React, { useEffect, useRef, useState } from "react";
import {
  BarChart3,
  BookOpen,
  FileSpreadsheet,
  Hammer,
  Layers,
  LayoutDashboard,
  Lightbulb,
  Scissors,
  Shuffle,
  SplitSquareHorizontal,
  Table2,
  Target,
} from "lucide-react";
import { cx } from "./bits.jsx";

/* ==========================================================================
   THE DOCK — the pages, on a phone

   A floating bar at the bottom of the screen with a symbol for every page,
   in place of the menu button. Only the page you are on carries its name, in
   a dark pill that slides open around its symbol; the rest are symbols
   alone, so the bar stays short enough for a phone. If it still runs wider
   than the room it has it scrolls sideways and brings the page you are on to
   the middle whenever it changes. Only on a phone: a desktop keeps the pages
   across the top.

   IT GETS OUT OF THE WAY WHILE YOU READ

   Reading on down the page slides it away; heading back up brings it back,
   the way a phone's own browser bars behave. Neither happens the instant the
   page moves. It goes only once you have kept reading down for a moment, and
   it comes back only after a longer pause heading up — so a flick, a wobble
   or nudging back a line does not throw it on and off the screen over what
   you were reading — and it slides both ways slowly. It is always there at
   the very top of a page and whenever the page changes. The chat button
   leaves and returns with it.
   ========================================================================== */

const ICONS = {
  dashboard: LayoutDashboard,
  builder: Hammer,
  library: BookOpen,
  performance: BarChart3,
  adsdata: Table2,
  creative: Scissors,
  insights: Lightbulb,
  abtest: SplitSquareHorizontal,
  moves: Shuffle,
  ladder: Layers,
  budget: Target,
  sheet: FileSpreadsheet,
};

// Words short enough to sit beside a symbol.
const SHORT = {
  dashboard: "Home",
  builder: "Build",
  library: "UTM Library",
  performance: "Results",
  adsdata: "Ads data",
  creative: "Creative",
  insights: "Insights",
  abtest: "A/B Testing",
  moves: "Playbook",
  ladder: "Playbook",
  budget: "Budget",
  sheet: "Sheet",
};

// How far the page has to move before the bar reacts — a jittery thumb should not flicker it.
const NUDGE = 10;

// How long the page has to keep going one way before the bar follows, in milliseconds.
const HIDE_AFTER = 300;
const SHOW_AFTER = 650;

/* `split`: the chat button is on this page, so the bar takes the left four
   fifths of the bottom edge and leaves the last fifth for Ask beside it. */
export default function Dock({ items, tab, onPick, split = false }) {
  const trackRef = useRef(null);
  const [hidden, setHidden] = useState(false);
  // The scroll watcher's own "call off whatever is waiting", so a page change can use it.
  const settle = useRef(() => {});

  /* The bar only slides sideways when the page you picked is not already in
     full view. Pressing a symbol you can see leaves everything where it is —
     re-centring on every press moved the very thing under your thumb. */
  useEffect(() => {
    const track = trackRef.current;
    const on = track?.querySelector('[aria-current="page"]');
    if (!track || !on || track.scrollWidth <= track.clientWidth) return;
    const edge = 16;
    const inView =
      on.offsetLeft >= track.scrollLeft + edge &&
      on.offsetLeft + on.offsetWidth <= track.scrollLeft + track.clientWidth - edge;
    if (inView) return;
    track.scrollTo({ left: on.offsetLeft - (track.clientWidth - on.offsetWidth) / 2, behavior: "smooth" });
  }, [tab]);

  /* A new page starts with the bar showing, and nothing left over from the
     last one: a hide still waiting from a scroll just before the press would
     otherwise drop the bar a moment after you picked a page. */
  useEffect(() => {
    settle.current();
    setHidden(false);
  }, [tab]);

  /* Read on every scroll event. It is a subtraction and a comparison, and
     React ignores a setHidden that changes nothing, so there is nothing to
     save by waiting for the next frame — and waiting meant a tab that was not
     painting never hid the bar at all.

     Each way waits its own time, and turning round before the wait is up
     calls it off: down then straight back up leaves the bar where it was. */
  useEffect(() => {
    let last = window.scrollY;
    let timer = null;
    let pending = null;
    const cancel = () => {
      clearTimeout(timer);
      timer = null;
      pending = null;
    };
    settle.current = () => {
      cancel();
      last = window.scrollY;
    };
    const later = (want) => {
      if (pending === want) return;
      cancel();
      pending = want;
      timer = setTimeout(
        () => {
          timer = null;
          pending = null;
          setHidden(want === "hide");
        },
        want === "hide" ? HIDE_AFTER : SHOW_AFTER,
      );
    };
    const onScroll = () => {
      const y = Math.max(0, window.scrollY);
      if (y < 40) {
        cancel();
        setHidden(false);
        last = y;
        return;
      }
      // At the foot of the page there is nowhere further to read, so it comes back — after the same pause.
      if (window.innerHeight + y >= document.documentElement.scrollHeight - 4) {
        later("show");
        last = y;
        return;
      }
      if (Math.abs(y - last) < NUDGE) return;
      later(y > last ? "hide" : "show");
      last = y;
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      cancel();
      window.removeEventListener("scroll", onScroll);
    };
  }, []);

  // The chat button reads this to leave with the bar.
  useEffect(() => {
    const host = shadowHost();
    host.classList.toggle("dock-hidden", hidden);
    return () => host.classList.remove("dock-hidden");
  }, [hidden]);

  return (
    <nav className={cx("dock", split && "dock--split", hidden && "is-hidden")} aria-label="Pages">
      <div className="dock__track" ref={trackRef}>
        {items.filter((item) => !item.desktopOnly).map((item) => {
          const Icon = ICONS[item.id] || LayoutDashboard;
          const on = tab === item.id;
          const name = SHORT[item.id] || item.label;
          return (
            <button
              key={item.id}
              type="button"
              className={cx("dock__item", on && "is-on")}
              aria-current={on ? "page" : undefined}
              aria-label={name}
              title={name}
              tabIndex={hidden ? -1 : undefined}
              onClick={() => onPick(item.id)}
            >
              <span className="dock__icon">
                <Icon size={17} strokeWidth={on ? 2.3 : 1.9} />
              </span>
              <span className="dock__label" aria-hidden="true">
                {name}
              </span>
            </button>
          );
        })}
      </div>
    </nav>
  );
}
