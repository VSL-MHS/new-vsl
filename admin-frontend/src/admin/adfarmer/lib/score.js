/* ==========================================================================
   THE VERDICT AS A NUMBER

   "Strong", "Steady", "Watch", "Weak" are four buckets, and a column of them
   sorts into four heaps you still have to read one by one. A score out of a
   hundred puts them in order at a glance and says how far apart they are —
   the difference between 98 and 82 is real, and the word "Strong" hides it.

   DERIVED FROM THE VERDICT, NEVER BESIDE IT

   The score is a rendering of diagnose()'s own ratio, mapped onto the exact
   thresholds the words already use. That is the whole design: 1.3 is where
   Strong begins and it is where 80 begins, so a row can never read "Strong ·
   56" or "Weak · 91". Other screens still print the word, and a number that
   disagreed with it would leave nobody knowing which to believe.

   Each of the four words owns twenty points, and each band stops one short
   of the next one's floor — 39 is the highest a Weak ad can print, because
   40 is the number Watch starts at.

   NOTHING HERE HOLDS A DATE

   Deliberately. The ratio is scored over whatever totals it is handed, and
   choosing those totals is the caller's decision. Both screens now hand it
   the ad's whole history rather than the dates on show (lib/lifetime.js),
   because a score worked out over Today moved every hour and could not be
   tracked — but that is a decision about what to ask, not about how to
   score the answer.

   ANCHORED SO THAT AVERAGE IS SIXTY-SIX. An ad sitting exactly on its set's
   rate is doing the ordinary job properly and lands in the middle of the
   Steady band — a scale where average scores 40 quietly tells you most of
   the account is failing, which is both untrue and the kind of thing a
   screen should not say by accident.
   ========================================================================== */

// The same three numbers diagnose.js judges on, restated here as the points
// where the score crosses into the next word. Changing one without the other
// is how a row comes to read "Strong · 56".
const WEAK = 0.6;
const STEADY = 0.85;
const STRONG = 1.3;

/* Twice the set's rate is the top of the scale.

   Not the highest ratio anyone will ever see — an ad on a small denominator
   can post 4x — but the point past which more is not a better decision. You
   promote at 2x exactly as you promote at 4x, so the scale stops where the
   action stops changing. */
const TOP = 2;

/* Opt-ins an ad needs before it has a score at all. Kept here, the module with
   no imports, so diagnose.js can read it without the two importing each other. */
export const MIN_OPTINS = 12;

/* ==========================================================================
   WHERE BEST BEGINS

   Seventy-five, and it was eighty until 14 October.

   Eighty is where the Strong band starts if each of the four words owns
   twenty points of the scale, which is how this file was built — and as a
   DESCRIPTION of an ad that was right. As the line the account promotes on
   it was too high to be useful: of forty-two live scored ads exactly one
   stood at or above it, and a line that crowns one ad in forty-two is not
   sorting anything. Six more sat between 75 and 79 — AD171, AD184, AD131,
   AD067, AD116, AD010 — every one of them an ad worth putting money behind
   and none of them promotable.

   THE NUMBER ON AN AD DOES NOT MOVE. Nothing in ratioScore below changes: a
   ratio of 1.3 still prints 80, an ad that read 76 yesterday reads 76 today.
   What moves is the line drawn across the scale, so the Strong band is now
   twenty-five points wide and Steady fifteen.

   ONE NUMBER, READ EVERYWHERE. The word, the colour, the Playbook's
   promotion, the Moves "Best" box and the evidence gates all take the edge
   from here. It lived in four places under three names before this, and the
   whole argument of this file is that a row must never read "Strong · 56" —
   which is exactly what moving one of four and not the others produces. */
export const BEST_SCORE = 75;

/* And the number an ad is held AT when the evidence is too thin for Best:
   one below the line, wherever the line is. Hard-coded as 79 it was a cap
   that stopped capping the moment Best moved below it — the ten-lead rule
   would have switched itself off without anybody deciding to. */
export const BEST_CAP = BEST_SCORE - 1;

export const BEST = 100;
export const WORST = 1;

const band = (v, lo, hi, out0, out1) => out0 + ((v - lo) / (hi - lo)) * (out1 - out0);
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

/* The five steps, worst to best — the words for the hover, not a palette.
   The colour is worked out from the number itself now, so that two ads four
   points apart do not land in the same block of paint. */
export const SCORE_BANDS = [
  { key: "poor", min: 1, label: "Well behind the account" },
  { key: "low", min: 40, label: "Behind the account" },
  { key: "mid", min: 60, label: "About average for the account" },
  // Where Best begins, so the colour and the decision share one edge.
  { key: "high", min: BEST_SCORE, label: "Ahead of the account" },
  { key: "top", min: 90, label: "Well ahead of the account" },
];

export const bandOf = (score) => [...SCORE_BANDS].reverse().find((b) => score >= b.min) || SCORE_BANDS[0];

/* A verdict, scored.

   Returns null where the verdict itself refuses to judge — no data, too new,
   too few leads. Those must NOT score: a one would rank an untested creative
   below one that genuinely failed, and the whole point of the "say nothing
   when there is nothing to say" rule is that an untested ad is not a bad ad.
   The screen shows the reason instead. */
export function scoreOf(verdict) {
  /* A verdict may arrive already scored. The early ones do — a row judged
     on click rate rather than on payments is placed by how many standard
     errors it sits from its set, not by a ratio, because a ratio of two is
     ordinary for a payment rate and unheard of for a click rate. The same
     canvas, reached a different way; see diagnose.js. */
  if (verdict?.score != null && Number.isFinite(verdict.score)) {
    const given = Math.round(clamp(verdict.score, WORST, BEST));
    return { score: given, band: bandOf(given), colour: colourOf(given), ratio: verdict.ratio ?? null };
  }

  const ratio = verdict?.ratio;
  if (ratio == null || !Number.isFinite(ratio)) return null;
  const rounded = ratioScore(ratio);
  return { score: rounded, band: bandOf(rounded), colour: colourOf(rounded), ratio };
}

/* A multiple of the set's own level, on the hundred-point scale. */
export function ratioScore(ratio) {

  /* Each band STOPS one point below the next one's floor, and that point is
     the whole reason the promise holds. Rounding otherwise lets a ratio of
     0.599 — Weak by a hair — print as 40, which is the exact figure the
     Watch band starts at. Two ads a hair apart would show the same number
     under different words, which is precisely the confusion a single scale
     was meant to remove. */
  let score;
  if (ratio >= STRONG) score = band(Math.min(ratio, TOP), STRONG, TOP, 80, BEST);
  else if (ratio >= STEADY) score = band(ratio, STEADY, STRONG, 60, 79);
  else if (ratio >= WEAK) score = band(ratio, WEAK, STEADY, 40, 59);
  /* Below the Weak line the ratio can go to nought, and one is the floor the
     scale shows rather than nought — a score of nothing reads as "not
     scored", which is a different statement and one this ad has earned the
     opposite of. */
  else score = band(Math.max(ratio, 0), 0, WEAK, WORST, 39);

  return Math.round(clamp(score, WORST, BEST));
}

/* ==========================================================================
   RED THROUGH TO GREEN

   Five painted classes put a hundred numbers into five colours, so 61 and 79
   arrived identically dressed while 79 and 80 looked like different species.
   The colour is now worked out from the score, continuously, so the column
   can be read down its left edge without anyone reading a single figure.

   The stops sit ON the band floors, so the paint and the word change at the
   same number rather than a few points apart — and they are the app's own
   rust and green, because green already means money arrived everywhere else
   here and rust already means it did not.
   ========================================================================== */

const STOPS = [
  [1, [168, 50, 42]], // rust — well behind
  [40, [138, 81, 25]], // amber — behind
  [60, [100, 89, 29]], // olive — average, and average is not a warning
  [80, [61, 106, 44]], // green — ahead
  [100, [18, 101, 63]], // deep green — the colour of money arriving
];

const hex = (rgb) => `#${rgb.map((c) => clamp(Math.round(c), 0, 255).toString(16).padStart(2, "0")).join("")}`;

/* ==========================================================================
   THE ROLLUP'S OWN BOX — RED THROUGH TO BLUE

   A separate scale from the badge above, and deliberately so. The badge
   paints one AD against the account and uses the colours money already has
   here: rust for did not pay, green for did. A rollup row is a person or a
   category rather than an ad, and asking "was this editor's work ahead or
   behind" is a colder question than "did this ad make money".

   Two ends and the blend between them, which is what was asked for: the
   middle is genuinely half of each rather than a third colour, so a 50
   looks like neither and says so.
   ========================================================================== */

/* MIXED ON THE WHEEL, NOT IN THE PAINT POT.

   Blending red into blue through their numbers walks the mix through grey:
   the halfway point came out #6b446d, a brown-purple with no life in it, and
   the whole middle of the table went dull.

   Turning the hue instead keeps every step as saturated as the two ends. Red
   to blue is shorter going DOWN through magenta than up through green, so
   the scale runs red, rose, magenta, violet, blue and every one of them is a
   colour rather than a muddle.

   Lightness dips slightly in the middle, where magenta is at its brightest,
   so white keeps its 4.5:1 the whole way across — there is a test that walks
   all hundred scores and checks exactly that. */
const BOX_POOR = { h: 2, s: 0.68, l: 0.46 }; // vivid rust
const BOX_GOOD = { h: 222, s: 0.74, l: 0.5 }; // vivid blue

function fromHsl(h, s, l) {
  const k = (n) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return [f(0) * 255, f(8) * 255, f(4) * 255];
}

export function boxColourOf(score) {
  const t = (clamp(score, WORST, BEST) - WORST) / (BEST - WORST);
  /* Down through magenta: 2 degrees to 222 the short way is 140 degrees of
     turn, against 220 the other way through yellow and green. */
  const h = (BOX_POOR.h - (360 - BOX_GOOD.h + BOX_POOR.h) * t + 360) % 360;
  const sat = BOX_POOR.s + (BOX_GOOD.s - BOX_POOR.s) * t;
  // A shallow dip where magenta is brightest, so the ink keeps its contrast.
  const dip = Math.sin(Math.PI * t) * 0.05;
  const lit = BOX_POOR.l + (BOX_GOOD.l - BOX_POOR.l) * t - dip;
  return { fill: hex(fromHsl(h, sat, lit)), ink: "#ffffff" };
}

/* The badge is a solid with a lighter top edge, which is what gives it its
   shape at eleven pixels. The lift is the same colour walked a seventh of
   the way to white rather than a second colour to choose. */
const lift = (rgb) => rgb.map((c) => c + (255 - c) * 0.14);

/* The same colour again, far enough towards white to be read AS TEXT on a
   dark panel. An outlined badge paints the score's colour as ink rather
   than as a fill, and the middle of this scale — the olive that means
   average — is 1.6:1 on slate: the number disappears exactly where the
   scale says there is nothing to worry about.

   It has a second job now. The board cards are darker and far more
   saturated than any panel — teal is #0c5b60 — and on those the badge's
   RING is drawn in this rather than its text. A ring is a meaningful bit
   of interface, so it wants 3:1, and 40% to white only reached 2.7 on the
   worst card. 55% clears 3.6 there and 7:1 on the app's own dark panel,
   and the five stops are still told apart.

   The fill is untouched: a solid badge carries white text and was never
   the problem. */
const glow = (rgb) => rgb.map((c) => c + (255 - c) * 0.55);

export function colourOf(score) {
  const s = clamp(score, WORST, BEST);
  let lo = STOPS[0];
  let hi = STOPS[STOPS.length - 1];
  for (let i = 0; i < STOPS.length - 1; i += 1) {
    if (s >= STOPS[i][0] && s <= STOPS[i + 1][0]) {
      lo = STOPS[i];
      hi = STOPS[i + 1];
      break;
    }
  }
  const t = hi[0] === lo[0] ? 0 : (s - lo[0]) / (hi[0] - lo[0]);
  const rgb = lo[1].map((c, i) => c + (hi[1][i] - c) * t);
  return { fill: hex(rgb), lift: hex(lift(rgb)), glow: hex(glow(rgb)) };
}

/* A whole number, always. A hundred-point scale with a decimal on it is
   claiming a precision the leads behind it do not have. */
export const showScore = (score) => String(Math.round(score));

/* FILLED OR OUTLINED: ENOUGH OPT-INS, AND A GOOD LEAD RATE

   The badge's fill used to say which evidence the number stood on — filled
   on payments, outlined on clicks under twelve opt-ins. The account asked
   for it to say something it reads faster, and both halves have to hold:
   at least MIN_OPTINS opt-ins (twelve), AND at least 30% of them became
   leads, over the same whole history as the number. Miss either and the
   badge is outlined. The number itself is untouched —
   it still waits for twelve opt-ins, and an early read on clicks still
   cannot be Best; the hover says which it is. */
export const FILLED_FROM = 0.3;

export const isFilled = (verdict) =>
  verdict?.leadRate != null && verdict.leadRate >= FILLED_FROM && (verdict.optIns || 0) >= MIN_OPTINS;

// Which half an outlined badge missed, for its hover.
export function fillReason(verdict) {
  const optIns = verdict?.optIns || 0;
  if (!optIns || verdict?.leadRate == null) return "no opt-ins yet";
  const rate = `${(verdict.leadRate * 100).toFixed(1)}% lead rate`;
  const few = optIns < MIN_OPTINS;
  const low = verdict.leadRate < FILLED_FROM;
  if (!few && !low) return `${optIns} opt-ins, ${rate} — filled`;
  const missed = [few && `${optIns} of ${MIN_OPTINS} opt-ins`, low && `${rate}, under ${FILLED_FROM * 100}%`].filter(Boolean);
  return `outlined: ${missed.join(" and ")}`;
}

/* ==========================================================================
   WHAT THE NUMBER IS A READING OF, IN ONE CLAUSE

   This was a prop — `over="all dates"` — hardcoded at nine call sites, and
   it said "across all dates, recent days weighing more". That described the
   score exactly until V2, and then described nothing: the number is 90% a
   rolling week now. Nine copies of a sentence about the scoring model is
   nine places to forget when the model changes, and all nine were forgotten.

   So it is derived from the verdict instead, and from the verdict's own
   parts rather than a second copy of the model: change the weights and this
   sentence changes with them. Every surface hands Score the same verdict,
   so every surface necessarily says the same thing, and a verdict with no
   window behind it — the aggregate-only path behind Destinations and the
   Ask bot — claims nothing rather than claiming a week it never read.

   It lives here rather than in score.jsx because a .jsx file cannot be
   imported by a test, and a sentence that describes the scoring model is
   exactly the sort of thing that should have had one.
   ========================================================================== */
export function basisOf(v) {
  const m = v?.model;
  /* Silent where the verdict's own note already answers it: a switched-off
     ad names the days it closed over, and an ad with nothing in the week
     opens its note with exactly that. Both were being said twice on the
     badge, in two different wordings, which reads as two different facts. */
  if (!m || v?.closedOn || m.quiet) return "";
  const parts = (v.parts || []).filter((p) => p.score != null);
  if (!parts.length) return "";
  const total = parts.reduce((n, p) => n + p.weight, 0) || 100;
  const said = parts.map((p) => `${Math.round((p.weight / total) * 100)}% ${p.label.toLowerCase()}`).join(", ");
  return `${said}, over the last ${m.days} days and ${m.salesDays} for sales · `;
}
