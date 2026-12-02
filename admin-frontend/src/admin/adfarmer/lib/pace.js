/* ==========================================================================
   TODAY, AGAINST THE CLOCK

   The board says how many leads arrived today. It cannot say whether that is
   a good number at half past eleven, because the answer depends entirely on
   what time it is: eleven leads is behind at noon and ahead at half nine, and
   the same figure on the screen means opposite things four hours apart.

   So the day's target is spread across the clock and the question becomes
   "how many should be in by now" rather than "how many by tonight".

   WHY THE WHOLE 24 HOURS

   Leads arrive at every hour — the funnel runs while nobody is watching it —
   so the day is divided by 24 and not by an office day. It also makes the
   arithmetic something you can check in your head, which is most of why
   anyone trusts a pace figure: on a target of 24 the expected count is
   simply the hour. Ten o'clock, ten leads. Eleven o'clock, eleven.

   EXPECTED IS FLOORED, AND THAT IS THE POINT

   Half past eleven on a target of 24 works out at 11.5, and a screen that
   demanded 11.5 leads would call you behind while holding eleven and stay
   red until noon — for half an hour there would be nothing you could do
   about it, because leads do not arrive in halves. Floored, eleven leads
   clears half past eleven the moment it lands, which is the honest reading:
   you are behind when a WHOLE lead is missing.
   ========================================================================== */

export const DAY_TARGET_DEFAULT = 24;
const HOURS = 24;

/* How far through the day it is, as a fraction.

   Taken from the local clock, deliberately. The register's dates are the ad
   account's own days and this is a question about the wall in front of you —
   "am I behind right now" is asked by somebody in the room, not in UTC. */
export function dayFraction(now = new Date()) {
  const mins = now.getHours() * 60 + now.getMinutes();
  return Math.min(1, mins / (HOURS * 60));
}

/*
  target — leads wanted by midnight
  actual — leads in so far today
*/
export function pace(target, actual, now = new Date()) {
  const wanted = Math.max(0, Number(target) || 0);
  const got = Math.max(0, Number(actual) || 0);
  const through = dayFraction(now);

  // See the header: a whole lead is the unit, so the bar is a whole lead too.
  const expected = Math.floor(wanted * through);
  const behind = Math.max(0, expected - got);
  const ahead = Math.max(0, got - expected);
  const remaining = Math.max(0, wanted - got);

  /* Hours left as a real number, so "3.5 hours" does not round to 4 and
     quietly flatter the rate you need. Never below a token sliver, because
     dividing the remainder by nought at 23:59 is an infinity on the screen. */
  const hoursLeft = Math.max(0.05, HOURS * (1 - through));

  return {
    target: wanted,
    actual: got,
    expected,
    behind,
    ahead,
    remaining,
    onTrack: got >= expected,
    through,
    hoursLeft,
    // What the rest of the day has to bring, per hour, to still land on it.
    needPerHour: remaining / hoursLeft,
    // Where the day ends up if the rest of it goes like the part already
    // gone. Undefined before anything has happened, rather than nought:
    // nobody can forecast a day from an empty first minute.
    projected: through > 0.02 ? Math.round(got / through) : null,
  };
}

/* Red when a whole lead is missing, green otherwise.

   Only two states on purpose. An amber "nearly" band would be a third thing
   to interpret on a strip meant to be read without stopping, and the
   decision it feeds — push more budget at it or leave it alone — has two
   answers, not three. */
export const paceTone = (p) => (p.onTrack ? "good" : "bad");

/* WHAT THE MONTH ASKS OF TODAY

   The month's own figure, and nothing else. The target card counts PAID
   leads from top to bottom — 1400 wanted, 244 taken, 50.3 a day still
   needed — so the day under it counts payments too.

   It briefly did not. The day strip counted LEADS and derived its target by
   dividing the paid-per-day by the share of leads that pay, which put 155 on
   a card whose every other figure was a payment. The conversion was
   defensible and completely invisible, and an invisible assumption behind a
   number that prominent is worse than a blunter number: nobody could tell
   whether the 155 was wrong, or the 50.3 was, or neither.

   One unit on one card. What the month still wants, over the days that are
   left, which is the same figure the card already prints as "paid a day".
*/
export function suggestedDayTarget({ needPerDay } = {}) {
  const perDay = Number(needPerDay) || 0;
  if (!perDay) return DAY_TARGET_DEFAULT;
  return Math.max(1, Math.round(perDay));
}
