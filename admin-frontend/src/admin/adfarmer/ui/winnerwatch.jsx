import React, { useMemo } from "react";
import { winnerWatch, watchBadge, watchLine, watchWhy, weekLine } from "../lib/winnerwatch.js";
import { LANES } from "../lib/ladder.js";
import { cx, useLocalToggle } from "./bits.jsx";

/* ==========================================================================
   NEXT IN LINE FOR WINNER

   The rail's other panel, Best ads right now, ranks what is good. This one
   answers a different question, and the one actually asked: WHICH OF THESE
   IS ABOUT TO BE PROMOTED, so a duplicate can be ready before the day it is
   wanted rather than built in a hurry on the morning the Winner set empties.

   Three things on each line, and nothing else:

     WHEN — a day count, worked out from the ad's own rate against the
     rolling window the score counts on. One day, two days. Where no day can
     honestly be put on it, how far off 80 it is instead.

     WHAT TO WATCH — the single figure the day count was worked out from,
     with the pace beside it: "9 of 10 paid leads a week — 1.3 a day". That
     is the number to glance at tomorrow, which is the whole use of the
     panel. The reader asked for exactly this: if this number holds for
     three days, it wins in three days.

     WHETHER IT IS FRESH — the reader's own word for a creative that has
     never been duplicated into a Winner set, and the reason it matters is
     that the two cases ask for opposite work. Fresh means build one. Not
     fresh means there is already a copy in the set, usually switched off,
     and funding that again is cheaper than making anything.

   Pressing a line selects the ad, the same as the leaderboard above it, so
   the card and the funnel follow.
   ========================================================================== */

/* The badge earns its colour from how near the thing is, not from whether it
   is good news — every ad on this list is good news. Today, this week, and
   no day yet. */
function toneOf(cand) {
  if (cand.days === 0) return "green";
  if (cand.days != null && cand.days <= 3) return "blue";
  if (cand.days != null) return "amber";
  return null;
}

export default function WinnerWatch({ rows, whole, data, assign, ladder, rules, today, sel, onPick }) {
  /* FRESH ONLY — the ads with work still to do on them.

     Half this list is creatives that have already been duplicated into the
     Winner set once, and on this account most of those copies were switched
     off inside a week. They are worth seeing: funding one again is cheaper
     than making anything. But when the question is "what do I need to BUILD
     before Thursday", they are the ads that need nothing built, and they sit
     between the ads that do.

     Remembered, because which of those two questions somebody is asking is a
     habit rather than a moment. */
  const [freshOnly, setFreshOnly] = useLocalToggle("adfarmer.winnerFresh", false);

  const all = useMemo(
    // The open funnel's own rules when the Playbook passes them; the defaults otherwise.
    () => winnerWatch(rows, { whole, data, assign, ladder, today, ...(rules ? { rules } : {}) }),
    [rows, whole, data, assign, ladder, rules, today]
  );
  const list = freshOnly ? all.filter((c) => c.fresh) : all;
  const done = all.length - all.filter((c) => c.fresh).length;

  return (
    <div className="panel lside">
      <div className="lside__head">
        <b>Next in line for Winner</b>
        {/* The button replaces the subtitle rather than sitting beside it:
            the panel is three lines deep per row already, and "at each ad's
            own pace" is said again by the note at the foot. */}
        {done > 0 ? (
          <button
            type="button"
            className={cx("btn btn--ghost btn--sm", freshOnly && "btn--on")}
            onClick={() => setFreshOnly((v) => !v)}
            title={
              freshOnly
                ? `${done} ${done === 1 ? "creative that has" : "creatives that have"} been duplicated to the Winner set already are hidden. Those need no new film — the copy is there to switch back on.`
                : `Hide the ${done} ${done === 1 ? "creative" : "creatives"} already duplicated to the Winner set, and leave the ones with a duplicate still to build.`
            }
          >
            {freshOnly ? `${done} done hidden` : "Fresh only"}
          </button>
        ) : (
          <span>at each ad&rsquo;s own pace</span>
        )}
      </div>
      {/* WHAT THE WHOLE LIST IS COUNTING TOWARDS, once, at the top.

          Without it every badge had to be asked about — one day until what,
          eighty of what — and a badge in a rail is three words wide. One
          sentence here and the rest of the panel can be short. */}
      {list.length > 0 && (
        <p className="lside__lead">
          How soon each one could be moved to the Winner set, if it keeps the pace it is on today.
        </p>
      )}
      {list.length === 0 ? (
        <p className="lside__empty">
          {freshOnly
            ? `Nothing fresh is within reach — all ${done} on this list have been in the Winner set before. Turn Fresh only off to see them.`
            : "Nothing is within reach of the Winner set on the numbers it is running now. The ads near the top are on the leaderboard below."}
        </p>
      ) : (
        list.map((cand) => (
          <button
            key={cand.ad.id}
            type="button"
            className={cx("lwin", sel?.ad.id === cand.ad.id && "is-on")}
            onClick={() => onPick?.(cand.row)}
            /* Why it is on the list, and — where the score is capping it —
               the score's own sentence about that, in the score's own words.
               Both on the hover rather than the line, because they are the
               reason behind the reason and the line is already three deep. */
            title={[watchWhy(cand), cand.held].filter(Boolean).join("\n")}
          >
            <span className="lwin__top">
              <b className="lwin__ad">{cand.ad.number}</b>
              <span className="lwin__where">
                {cand.row.adset?.number || "—"} · {LANES[cand.row.lane]?.label || cand.row.lane}
              </span>
              <span className={cx("lwin__when", toneOf(cand) && `lwin__when--${toneOf(cand)}`)}>
                {watchBadge(cand)}
              </span>
            </span>
            {/* The one figure the day count was worked out from — or, for a
                row with no day count, the two counts the ad is running at,
                which are what both routes are built out of and which differ
                for every ad on the list. */}
            <span className="lwin__watch">
              {cand.watching.length ? watchLine(cand.watching[0]) : weekLine(cand.week)}
            </span>
            <span className="lwin__foot">
              {cand.fresh ? (
                <em className="lwin__fresh">Fresh — never duplicated to Winner</em>
              ) : (
                <em className="lwin__copy">
                  Copy {cand.copy.ad.number} already in {cand.copy.adset.number}
                  {cand.copy.ad.status === "Active" ? ", running" : ", switched off"}
                </em>
              )}
              <i className="lwin__score">{cand.score}</i>
            </span>
          </button>
        ))
      )}
      <p className="lside__why">
        Nothing here moves an ad. You still make the copy yourself, in the Builder.
      </p>
    </div>
  );
}
