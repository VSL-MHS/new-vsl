import React, { useMemo } from "react";
import { Flame, Snowflake } from "lucide-react";
import { MIN_STREAK, silenceIndex, streakIndex } from "../lib/board.js";
import { todayIso } from "../lib/daterange.js";

/* ==========================================================================
   THE TWO STREAKS, ON A TABLE ROW

   The flame and the snowflake the Dashboard board and the strip already use,
   from the same two counts: a lead every day for N days running, and no
   opt-in for N days. Counted over the whole history, not the dates picked,
   for the reason the board gives — a streak that began before the window is
   still a streak.

   Only on a live ad. A switched-off ad is silent because it was switched
   off, and a flame on it would be a streak that has already ended. Only one
   shows: an ad on a paying streak is not silent.
   ========================================================================== */

// Yesterday is normal and the day before can be a weekend; past that, silence is worth a mark.
export const COLD_AFTER = 2;

export function useStreaks(leadRows, data, asOf) {
  return useMemo(() => {
    if (!data?.ads) return { hot: () => 0, quiet: () => null };
    const today = asOf || todayIso();
    return { hot: streakIndex(leadRows || [], data, today), quiet: silenceIndex(leadRows || [], data, today) };
  }, [leadRows, data, asOf]);
}

export function AdStreak({ ad, streaks }) {
  if (!ad || !streaks || ad.status !== "Active") return null;
  const hot = streaks.hot(ad.id);
  if (hot >= MIN_STREAK) {
    return (
      <span className="adstreak adstreak--hot" title={`A lead every day for ${hot} days running`}>
        <Flame size={10} />
        {hot}
      </span>
    );
  }
  const quiet = streaks.quiet(ad.id);
  if (quiet != null && quiet > COLD_AFTER) {
    return (
      <span className="adstreak adstreak--cold" title={`No opt-in for ${quiet} days`}>
        <Snowflake size={10} />
        {quiet}
      </span>
    );
  }
  return null;
}
