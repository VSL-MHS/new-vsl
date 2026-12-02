/* -------------------------------------------------------------------------
   WHICH DAYS THE LAST META PULL ACTUALLY ASKED FOR

   Meta reports spend by the ad ACCOUNT's day, in the account's own
   timezone. A window that ends yesterday and one that ends today look
   identical on screen, and they are the difference between "Meta has not
   reported today's spend yet" and "nothing ever asked for it" — which cost
   two nights of guessing before the line existed at all.

   THE LINE ITSELF WAS THEN WRONG IN THE HOURS IT MATTERED MOST.

   It compared the window's last day — a date in the ACCOUNT's calendar —
   against the BROWSER's today. Two calendars. Near midnight they disagree,
   and near midnight is precisely when anyone reads this line, so it would
   announce a mismatch that did not exist, or hide one that did.

   And it said the same flat thing whether the window was short because a
   sync had genuinely failed to ask for today, or because the clock had
   simply passed midnight and no sync had run yet. The scheduler runs from
   seven in the morning until midnight, so every night there is a seven-hour
   stretch where the window is one day behind and nothing whatever is wrong.
   Reading that as a fault for seven hours a night is worse than saying
   nothing.

   Both dates are read in the account's calendar now, and the two cases are
   told apart by when the last pull ran: a pull that ran TODAY and still
   stopped at yesterday is the real fault, and one that last ran yesterday
   is just a night that has not got to seven o'clock yet.
   ------------------------------------------------------------------------- */

import { dayIn, daysBetween } from "./daterange.js";

/* Fields the sync asked Meta for and got nothing back for, said in the
   words the screen uses rather than in Meta's. A field that comes back
   empty is invisible otherwise — the row carries null, which reads exactly
   like an ad that had none of it. */
const FIELD_WORDS = {
  video_continuous_2_sec_watched_actions: "2-second views",
  video_play_actions: "video plays",
  video_thruplay_watched_actions: "ThruPlays (hold)",
  video_p25_watched_actions: "quarter watched",
  video_p50_watched_actions: "half watched",
  video_p75_watched_actions: "three quarters watched",
  video_p100_watched_actions: "watched to the end",
  actions: "landing page views and purchases",
  inline_link_clicks: "link clicks (CTR and CPC)",
};

export function missingFields(meta) {
  const list = meta?.fieldsMissing;
  if (!Array.isArray(list) || !list.length) return null;
  return list.map((f) => ({ field: f, says: FIELD_WORDS[f] || f }));
}

export function readWindow(meta, now = new Date()) {
  if (!meta?.until) return null;
  const timezone = meta.timezone || null;
  const today = dayIn(timezone, now);
  const behind = daysBetween(meta.until, today);
  const ranOn = meta.at ? dayIn(timezone, new Date(meta.at)) : null;
  const base = { since: meta.since, until: meta.until, timezone, today, behind, ranOn };

  if (behind == null) return { ...base, state: "unknown", says: "the window's dates cannot be read" };

  /* The window reaches today. Nothing to explain — today's spend has been
     asked for, whether or not Meta has filled it in yet. */
  if (behind <= 0) return { ...base, state: "current", says: null };

  /* A pull ran today in the account's calendar and the window still stops
     short of today. That is the fault this line was put here to catch. */
  if (ranOn && ranOn >= today) {
    return {
      ...base,
      state: "missed",
      says:
        behind === 1
          ? "a sync ran today and still stopped at yesterday — today's spend was never asked for"
          : `a sync ran today and still stopped ${behind} days back — those days were never asked for`,
    };
  }

  /* Nothing has run since the day turned. Normal between midnight and
     whenever the scheduler starts, and it fixes itself. */
  return {
    ...base,
    state: "waiting",
    says:
      behind === 1
        ? "nothing has synced since the day turned — today is asked for on the next sync"
        : `nothing has synced for ${behind} days — press Update, or check the scheduler`,
  };
}

/* How loudly to say it. A night waiting for seven o'clock is not a warning;
   a pull that ran and missed today is. */
export const WINDOW_TONE = { current: "", waiting: "quiet", missed: "warn", unknown: "warn" };
