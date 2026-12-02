/* ==========================================================================
   HOW SURE, NOT JUST WHICH IS AHEAD

   A page test hands you two numbers and an obvious temptation: the bigger
   one wins. On forty clicks the bigger one is a coin landing heads twice,
   and acting on it costs real money — the whole point of splitting one
   link was to make the comparison fair, and a fair comparison read too
   early is still read too early.

   So everything here answers one question: could a gap this big have
   turned up by luck? The maths is the ordinary two-proportion test every
   A/B tool runs. What is different is that none of it reaches the screen
   as a symbol. There is no p, no alpha, no 95% CI. The screen says "a gap
   this big would turn up by luck about 1 time in 20", because that is the
   sentence somebody can act on at seven in the morning.

   Everything is a plain function of counts. No state, no dates, no DOM.
   ========================================================================== */

/* The area under the normal curve to the left of z.

   Abramowitz and Stegun 26.2.17 — accurate to about seven decimals, which
   is six more than anything here prints. Written out rather than pulled in
   from a library because it is nine lines and this app ships no maths
   dependency. */
export function normalCdf(z) {
  const n = Number(z);
  if (!Number.isFinite(n)) return null;
  const sign = n < 0 ? -1 : 1;
  const x = Math.abs(n) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * x);
  const y =
    1 -
    ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) *
      t *
      Math.exp(-x * x);
  return 0.5 * (1 + sign * y);
}

/* The range a rate is really in, given how few things it was measured on.

   Wilson's interval rather than the textbook one, because the textbook one
   breaks exactly where this app lives: at 2 leads from 40 clicks it reaches
   below zero, and a lead rate of minus one per cent is not a thing anyone
   should be shown. */
export function wilson(part, whole, z = 1.959964) {
  const n = Number(whole) || 0;
  const k = Number(part) || 0;
  if (n <= 0) return null;
  const p = k / n;
  const zz = z * z;
  const d = 1 + zz / n;
  const centre = p + zz / (2 * n);
  const spread = z * Math.sqrt((p * (1 - p)) / n + zz / (4 * n * n));
  return { rate: p, low: Math.max(0, (centre - spread) / d), high: Math.min(1, (centre + spread) / d) };
}

/* Two rates, and whether the gap between them is worth believing.

   `odds` is the one figure the screen is built on: how often a gap at
   least this big would show up when the two pages are in truth identical.
   1 in 40 is worth acting on. 1 in 3 is a coin.

   Two-sided, deliberately. A one-sided test is how a test gets called the
   moment it happens to be ahead, and the question here is "are these two
   different", not "is my favourite winning". */
export function twoProportion(aPart, aWhole, bPart, bWhole) {
  const an = Number(aWhole) || 0;
  const bn = Number(bWhole) || 0;
  if (an <= 0 || bn <= 0) return null;
  const ak = Number(aPart) || 0;
  const bk = Number(bPart) || 0;
  const a = ak / an;
  const b = bk / bn;
  const pooled = (ak + bk) / (an + bn);
  const se = Math.sqrt(pooled * (1 - pooled) * (1 / an + 1 / bn));
  /* Both pages at nought, or both at a flat hundred per cent. There is no
     gap and no spread to measure one against, so there is nothing to say. */
  if (!se) return { a, b, absolute: 0, lift: 0, z: 0, luck: 1, sure: 0 };
  const z = (a - b) / se;
  const luck = 2 * (1 - normalCdf(Math.abs(z)));
  return {
    a,
    b,
    absolute: a - b,
    lift: b ? (a - b) / b : null,
    z,
    /* The probability of a gap this big by luck alone, and its complement.
       Kept as a number here; the words are put on it below. */
    luck,
    sure: 1 - luck,
  };
}

/* The odds as a sentence, because "p = 0.043" has never changed anybody's
   mind about a landing page. One in twenty, one in three, one in a
   thousand — the same figure in the form people bet in. */
export function luckWords(luck) {
  const l = Number(luck);
  if (!Number.isFinite(l)) return "";
  if (l <= 0.001) return "less than 1 time in 1,000";
  /* Above this the odds round to "1 time in 1", which is not English and
     not a number. There is no useful distinction up here anyway: a gap that
     turns up by luck seven times in ten is a gap that is not there. */
  if (l >= 0.6) return "more often than not";
  const one = Math.round(1 / l);
  return `about 1 time in ${one.toLocaleString("en-IN")}`;
}

/* Five rungs, and the top one is not called "proven".

   The rungs are the ordinary thresholds with the jargon taken off. CALL IT
   is 19 times in 20 — the line this trade has settled on — and nothing
   above it gets a louder word, because a test that is sure is sure and
   saying "certain" would only invite betting the account on it. */
export const RUNGS = [
  { at: 0.99, label: "Call it", tone: "good" },
  { at: 0.95, label: "Call it", tone: "good" },
  { at: 0.9, label: "Nearly", tone: "warn" },
  { at: 0.8, label: "Leaning", tone: "warn" },
  { at: 0, label: "Too early", tone: "quiet" },
];

export function sureness(luck) {
  const sure = 1 - (Number(luck) || 0);
  const rung = RUNGS.find((r) => sure >= r.at) || RUNGS[RUNGS.length - 1];
  return { ...rung, sure, luck: Number(luck) || 0, words: luckWords(luck) };
}

/* Whether a gap this size is worth calling at all. 19 times in 20 is the
   line, and it is kept in one place so the screen and the tests cannot
   drift apart. */
export const CALL_AT = 0.95;
export const isCallable = (luck) => 1 - (Number(luck) || 0) >= CALL_AT;

/* How many clicks each page needs before a gap this size could be called.

   The ordinary sample-size formula at 19-in-20 confidence and an 8-in-10
   chance of catching the difference if it is really there. It is fed the
   rates ALREADY SEEN, so it answers the only question worth asking mid-test:
   if this gap is the true gap, how much longer?

   Returns null when there is nothing to size — no gap yet, or no rate to
   measure a gap against. A null here means "cannot say", and the screen
   says that rather than inventing a number. */
export function neededPerPage(aRate, bRate) {
  const p1 = Number(aRate);
  const p2 = Number(bRate);
  if (!Number.isFinite(p1) || !Number.isFinite(p2)) return null;
  if (p1 === p2) return null;
  if (p1 <= 0 && p2 <= 0) return null;
  const k = (1.959964 + 0.841621) ** 2;
  const n = (k * (p1 * (1 - p1) + p2 * (1 - p2))) / (p1 - p2) ** 2;
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.ceil(n);
}

/* What the winner is worth if it is shipped: the extra the losing page's
   share of the clicks would have produced had it gone to the winner. Said
   in whatever the rate counts — leads, sales — and left for the screen to
   put money on. */
export function worthShipping({ winnerRate, loserRate, loserClicks }) {
  const w = Number(winnerRate);
  const l = Number(loserRate);
  const clicks = Number(loserClicks) || 0;
  if (!Number.isFinite(w) || !Number.isFinite(l) || clicks <= 0) return null;
  const gained = (w - l) * clicks;
  return gained > 0 ? gained : 0;
}

/* ==========================================================================
   MORE THAN TWO PAGES

   A four-page test is not two tests twice. Compare every page with every
   other and you have made six comparisons, each allowed its own 1-in-20
   chance of a false winner — which across six is about one in four. The
   screen's whole job is to stop a gap that was luck from moving money, and
   a naive four-way quietly hands back worse odds than running no test.

   Two things fix it, and this app does both.

   FIRST: only the control is compared. Every page is measured against page
   A and never against each other, so four pages make three comparisons, not
   six. It is also the question actually being asked — "is this new page
   better than the one I am running" — rather than "rank these four".

   SECOND: what is left is corrected. Holm's method, which is the plain
   Bonferroni idea done in order and without throwing away the power that
   plain Bonferroni throws away: the strongest result must clear the bar for
   all three comparisons, the next must clear it for two, the last for one.
   No result can end up easier to call than one stronger than it, which is
   the monotone step below.

   Fed luck values, returns luck values, so everything downstream — the
   words, the rungs, the verdict — carries on unchanged and simply tells the
   truth about a family of comparisons instead of one.
   ========================================================================== */
export function holmAdjust(lucks) {
  /* A missing comparison is missing, not a perfect one. Number(null) is 0,
     which would read as the strongest possible result and would also count
     towards the size of the family — so a page with no data yet would make
     every other page harder to call. */
  const list = (lucks || []).map((l, i) => {
    if (l == null || l === "") return { i, p: null };
    const n = Number(l);
    return { i, p: Number.isFinite(n) ? n : null };
  });
  const live = list.filter((v) => v.p != null).sort((a, b) => a.p - b.p);
  const m = live.length;
  const out = (lucks || []).map(() => null);
  /* Monotone: once a comparison has been pushed to a given level of doubt,
     nothing weaker than it may come back easier to believe. */
  let floor = 0;
  live.forEach((v, rank) => {
    floor = Math.max(floor, Math.min(1, (m - rank) * v.p));
    out[v.i] = floor;
  });
  return out;
}

/* Whether a page can be turned off on the evidence so far.

   Turning a page off is a decision like shipping one, and it deserves the
   same bar — a page killed on forty clicks was killed on nothing, and the
   three left behind then carry a bias nobody can see. So: the page must be
   BEHIND the control, the gap must clear the floor on both pages, and it
   must be callable AFTER the correction above.

   Returns a reason when the answer is no, because "not yet" without a
   reason is the kind of advice people overrule. */
export function killable({ luck, behind, clicks, controlClicks, floor }) {
  const min = Number(floor) || 0;
  if (!behind) return { ok: false, why: "it is not behind the control" };
  if ((Number(clicks) || 0) < min || (Number(controlClicks) || 0) < min) {
    return { ok: false, why: "it is still under the click floor" };
  }
  if (!isCallable(luck)) return { ok: false, why: "the gap is still inside the noise" };
  return { ok: true, why: "" };
}
