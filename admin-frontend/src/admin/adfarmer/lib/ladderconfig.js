/* ==========================================================================
   THE FUNNEL, AS DATA

   The ladder used to be a shape written into the code: four lanes, one rung
   each except Retest which had two, and a decision tree that named them.
   Adding a second Graveyard, or a third Retest, meant editing that tree —
   and the tree was the only place the shape existed, so nothing could be
   tried without a deploy.

   The shape now lives in the register, in `data.ladder`, and the engine
   reads it. The code knows what a KIND means — a Testing set is where a
   creative starts, a Graveyard is where a proven creative goes when it turns
   poor, a Retest is a budget of its own for a creative that was never funded
   enough to judge — and it knows nothing at all about how many of each there
   are, or what they are called, or where each verdict sends an ad.

   WHAT A KIND MEANS, AND WHY THE FOUR ARE NOT THREE

   Graveyard and Retest are different questions and must not be merged. An ad
   goes to the Graveyard having been tested enough to be judged and judged
   poor. An ad goes to Retest having never been funded enough to be judged at
   all — it is not a verdict on the creative, it is an admission that there
   isn't one yet. Collapsing them would throw away the distinction the whole
   ladder turns on.

   WHAT A ROUTE IS

   For each rung, where each of the five verdicts sends an ad. A destination
   is one of exactly four things:

     "<rung key>"  the ad is offered a move to that rung
     "stay"        it keeps its place, and the screen says so
     "wait"        it keeps its place because it is too early to say
     "kill"        it leaves the ladder

   There is no fifth, and nothing is implied by position or by name. A route
   that points at a rung which does not exist is the one way this can break,
   so removing a rung requires its routes to be repointed first — see
   `rungRemoval`.

   WHAT IS NOT HERE

   The verdicts themselves. Whether an ad is good, middle, poor, starved or
   has nothing to say comes from the score and from the prices, and this file
   has no opinion about any of it. This is the funnel's shape and nothing
   else.
   ========================================================================== */

/* The four kinds. A rung is one of these; the kind is what the engine's
   remaining rules are written against, so a second Graveyard behaves like a
   Graveyard without anything being told about it. */
export const KINDS = {
  test: { key: "test", label: "Testing", tone: "idle", one: "a Testing set" },
  winner: { key: "winner", label: "Winner", tone: "good", one: "a Winner set" },
  graveyard: { key: "graveyard", label: "Graveyard", tone: "bad", one: "a Graveyard set" },
  retest: { key: "retest", label: "Retest", tone: "idle", one: "a Retest set" },
};

export const KIND_KEYS = Object.keys(KINDS);

/* The five verdicts, in the order a rung's rules are read. The engine
   produces them; this is only the list a route must cover. */
export const VERDICTS = ["good", "middle", "poor", "starved", "none"];

export const VERDICT_WORDS = {
  good: "Good",
  middle: "In between",
  poor: "Poor",
  starved: "No spend",
  none: "Too early",
};

/* The way out. Not a rung you can configure, reorder or remove: it is where
   the ladder ends, and every ladder has one. */
export const OUT = { key: "killed", kind: null, label: "Out · Killed" };

// The destinations that are not a rung.
export const STAY = "stay";
export const WAIT = "wait";
export const KILL = "kill";
export const NOT_A_RUNG = [STAY, WAIT, KILL];

/* ==========================================================================
   THE LADDER AS IT STANDS TODAY

   Six rungs, and the routing table transcribed out of the decision tree this
   replaces. It is the default so that a register which has never been
   configured behaves exactly as it did — see the golden test.
   ========================================================================== */
export const DEFAULT_LADDER = {
  version: 1,
  rungs: [
    { key: "test-1", kind: "test", label: "L1 · Testing" },
    { key: "winner-1", kind: "winner", label: "L1 · Winner" },
    { key: "graveyard-1", kind: "graveyard", label: "L1 · Graveyard" },
    /* A retest set is a budget being split, and split thirty ways it is not
       a retest, it is a queue. Full at twelve LIVE ads, and the next one
       opens on the rung named here. */
    { key: "retest-1", kind: "retest", label: "L1 · Retest", fullAt: 12, overflowTo: "retest-2", promoteOnlyFromTesting: true },
    { key: "retest-2", kind: "retest", label: "L2 · Retest", promoteOnlyFromTesting: true },
  ],
  routes: {
    "test-1": { good: "winner-1", middle: STAY, poor: "graveyard-1", starved: "retest-1", none: WAIT },
    "winner-1": { good: STAY, middle: STAY, poor: "graveyard-1", starved: "retest-1", none: WAIT },
    "graveyard-1": { good: "winner-1", middle: STAY, poor: KILL, starved: "retest-1", none: WAIT },
    "retest-1": { good: "winner-1", middle: STAY, poor: KILL, starved: KILL, none: WAIT },
    "retest-2": { good: "winner-1", middle: STAY, poor: KILL, starved: KILL, none: WAIT },
  },
};

/* The routes a newly added rung starts with, by kind — the same answers the
   standard six give, pointed at the first rung of each kind that exists. A
   starting point to adjust, never a rule applied behind the reader's back. */
const STARTER = {
  test: { good: "winner", middle: STAY, poor: "graveyard", starved: "retest", none: WAIT },
  winner: { good: STAY, middle: STAY, poor: "graveyard", starved: "retest", none: WAIT },
  graveyard: { good: "winner", middle: STAY, poor: KILL, starved: "retest", none: WAIT },
  retest: { good: "winner", middle: STAY, poor: KILL, starved: KILL, none: WAIT },
};

const clone = (v) => JSON.parse(JSON.stringify(v));
const isRung = (r) => r && typeof r.key === "string" && r.key && KIND_KEYS.includes(r.kind);

/* ==========================================================================
   READING A CONFIGURATION

   Every read goes through this. A register saved before the funnel was
   configurable has no `ladder` key at all and must come back with the
   standard six; one that has been edited comes back exactly as edited, with
   anything unreadable dropped rather than guessed at.
   ========================================================================== */
export function normalizeLadder(raw) {
  const given = raw && typeof raw === "object" ? raw : null;
  const rungs = (Array.isArray(given?.rungs) ? given.rungs : []).filter(isRung);
  if (!rungs.length) return clone(DEFAULT_LADDER);

  // Keys are how routes point at rungs, so two rungs cannot share one.
  const seen = new Set();
  const kept = [];
  rungs.forEach((r) => {
    if (seen.has(r.key) || r.key === OUT.key) return;
    seen.add(r.key);
    const out = { key: r.key, kind: r.kind, label: String(r.label || labelFor(r.kind, kept, r.key)) };
    const fullAt = Number(r.fullAt);
    if (Number.isFinite(fullAt) && fullAt > 0) out.fullAt = Math.round(fullAt);
    if (typeof r.overflowTo === "string" && r.overflowTo) out.overflowTo = r.overflowTo;
    /* Only a Retest has a promotion to restrict, so the flag is meaningless
       anywhere else and is not carried there — see promoteOnlyFromTesting. */
    if (r.kind === "retest") out.promoteOnlyFromTesting = r.promoteOnlyFromTesting !== false;
    kept.push(out);
  });

  const routes = {};
  kept.forEach((r) => {
    const given = raw?.routes?.[r.key] || {};
    routes[r.key] = routeFor(r, kept, given);
  });

  /* AN OVERFLOW POINTS AT THE NEXT RUNG OF ITS OWN KIND, OR AT NOTHING.

     "Full at twelve, then the next one opens" is a sentence about one
     kind of step: a retest that fills up opens a second retest. Pointed
     anywhere else it stops being an overflow and becomes a trapdoor — a
     register was found in the wild with L1 · Retest set to spill into
     L1 · Testing, which would have sent a rescued creative back to be
     tested again as though nothing had happened.

     It got there honestly: the editor offered the first rung that was not
     this one as the default target, and on a four-rung ladder that is
     Testing. Fixed there too, and repaired here so a register already
     carrying it is read right without anybody having to notice.

     A reference to a rung that is gone is no overflow either. Both drop
     the cap with the target: a number that no longer does anything is a
     number on the screen making a promise nothing keeps. */
  const kindOf = new Map(kept.map((r) => [r.key, r.kind]));
  kept.forEach((r) => {
    if (!r.overflowTo) return;
    if (!seen.has(r.overflowTo) || kindOf.get(r.overflowTo) !== r.kind) {
      delete r.overflowTo;
      delete r.fullAt;
    }
  });

  return { version: 1, rungs: kept, routes };
}

/* One rung's five answers, each of them pointing somewhere real. An answer
   that names a rung which is not on the ladder falls back to the starting
   answer for its kind, because a route into nothing is the one state the
   engine cannot act on. */
function routeFor(rung, rungs, given) {
  const keys = new Set(rungs.map((r) => r.key));
  const starter = STARTER[rung.kind] || STARTER.test;
  const out = {};
  VERDICTS.forEach((v) => {
    const want = given?.[v];
    if (NOT_A_RUNG.includes(want)) {
      out[v] = want;
      return;
    }
    if (typeof want === "string" && keys.has(want)) {
      out[v] = want;
      return;
    }
    // Not given, or pointing nowhere: the starting answer for this kind.
    const fallback = starter[v];
    if (NOT_A_RUNG.includes(fallback)) {
      out[v] = fallback;
      return;
    }
    const first = rungs.find((r) => r.kind === fallback && r.key !== rung.key);
    /* No rung of that kind on this ladder — a funnel with no Graveyard, say.
       The ad keeps its place rather than being sent to a rung that is not
       there; the Rungs panel says so, because this is a shape the reader
       made and should be able to see. */
    out[v] = first ? first.key : STAY;
  });
  return out;
}

/* A name for a rung the reader did not name: "L3 · Retest" where two retests
   already exist. Only a starting point — the label is theirs to change. */
export function labelFor(kind, rungs = [], ignoreKey = null) {
  const n = rungs.filter((r) => r.kind === kind && r.key !== ignoreKey).length + 1;
  return `L${n} · ${KINDS[kind]?.label || kind}`;
}

/* A key nothing else is using. Keys are never shown; they are what routes
   and ad-set assignments point at, so they must be stable and unique. */
export function keyFor(kind, rungs = []) {
  const used = new Set(rungs.map((r) => r.key));
  let n = rungs.filter((r) => r.kind === kind).length + 1;
  let key = `${kind}-${n}`;
  while (used.has(key) || key === OUT.key) {
    n += 1;
    key = `${kind}-${n}`;
  }
  return key;
}

/* ==========================================================================
   READING THE LADDER
   ========================================================================== */

export const rungsOf = (ladder) => normalizeLadder(ladder).rungs;

/* Every rung, with the way out last — what the funnel draws and what the
   screen tabs through. The way out is always there and never configured. */
export function rungsWithOut(ladder) {
  return [...rungsOf(ladder), { ...OUT }];
}

export const rungAt = (ladder, key) => rungsOf(ladder).find((r) => r.key === key) || null;

export const kindOf = (ladder, key) => rungAt(ladder, key)?.kind || null;

/* The first rung of a kind — where an ad lands when nothing more specific is
   known about it, and what an unassigned ad set falls back to. */
export const firstOfKind = (ladder, kind) => rungsOf(ladder).find((r) => r.kind === kind) || null;

/* The rungs of one kind in order, which is what "the second Graveyard" means
   when an ad's history says it has been rescued twice. */
export const ofKind = (ladder, kind) => rungsOf(ladder).filter((r) => r.kind === kind);

/* HOW MANY RESCUES DEEP, TURNED INTO A RUNG.

   An unassigned ad set is placed by its history: a creative copied out of a
   Graveyard or a Retest has been rescued, and each rescue is one rung
   further along its kind. With one Winner rung every winner is on it; with
   three, a twice-rescued winner stands on the third. Capped at what exists,
   because there is no rung beyond the last one. */
export function nthOfKind(ladder, kind, n) {
  const list = ofKind(ladder, kind);
  if (!list.length) return null;
  const at = Math.max(1, Math.round(Number(n) || 1));
  return list[Math.min(at, list.length) - 1];
}

/* ==========================================================================
   THE ROUTE AN AD TAKES

   One question, asked of the configuration: this rung, this verdict, where
   does the ad go? Everything the old decision tree decided by name is
   decided here by lookup.
   ========================================================================== */
export function routeOf(ladder, rungKey, verdict) {
  const config = normalizeLadder(ladder);
  const route = config.routes[rungKey];
  if (!route) return STAY;
  return route[verdict] ?? STAY;
}

/* WHERE A STARVED AD ACTUALLY LANDS, which is a fact about the board rather
   than about the ad.

   A rung with `fullAt` set only takes so many LIVE ads. Full, and the next
   one goes to the rung named in `overflowTo` instead — which is what "the
   next retest opens in L2" was, written as a rule about the board rather
   than as two lines of code naming L1 and L2.

   Only one hop: a chain of full rungs stops at the last one it can name
   rather than walking for ever. */
export function landingFor(ladder, destKey, { counts = {} } = {}) {
  const rung = rungAt(ladder, destKey);
  if (!rung || !rung.fullAt || !rung.overflowTo) return destKey;
  const on = Number(counts[destKey]) || 0;
  if (on < rung.fullAt) return destKey;
  return rungAt(ladder, rung.overflowTo) ? rung.overflowTo : destKey;
}

/* THE RUNGS THAT ARE ONLY EVER REACHED BY OVERFLOW.

   A rung somebody else overflows into is not a rung an ad arrives at on
   its own account: it exists because the one in front of it filled up.
   L2 · Retest is the only one in the standard six, and its whole meaning
   is "the retest set opened after the first was full".

   Worth naming, because an ad's RANK and an ad's HISTORY are two
   different things and the ladder was reading one as the other — see
   A FULL RUNG IS WHAT OPENS THE NEXT ONE in lib/ladder.js. */
export function overflowRungs(ladder) {
  const config = normalizeLadder(ladder);
  const out = new Set();
  config.rungs.forEach((r) => {
    if (r.overflowTo && rungAt(config, r.overflowTo)) out.add(r.overflowTo);
  });
  return out;
}

/* ==========================================================================
   CHANGING THE LADDER

   Each of these returns a new configuration rather than editing one, so a
   caller can show what a change would do before it does it.
   ========================================================================== */

export function addRung(ladder, kind, label = null) {
  const config = normalizeLadder(ladder);
  if (!KIND_KEYS.includes(kind)) return config;
  const key = keyFor(kind, config.rungs);
  const rung = { key, kind, label: label || labelFor(kind, config.rungs) };
  if (kind === "retest") rung.promoteOnlyFromTesting = true;
  const rungs = [...config.rungs, rung];
  return normalizeLadder({ ...config, rungs, routes: { ...config.routes, [key]: routeFor(rung, rungs, null) } });
}

export function renameRung(ladder, key, label) {
  const config = normalizeLadder(ladder);
  return normalizeLadder({
    ...config,
    rungs: config.rungs.map((r) => (r.key === key ? { ...r, label: String(label || r.label) } : r)),
  });
}

/* Changing a kind keeps the rung's key, so every route and every ad set
   pointing at it still points at it. What the kind decides — the colour, the
   promotion rule, which system behaviours apply — changes with it. */
export function setKind(ladder, key, kind) {
  const config = normalizeLadder(ladder);
  if (!KIND_KEYS.includes(kind)) return config;
  return normalizeLadder({
    ...config,
    rungs: config.rungs.map((r) => {
      if (r.key !== key) return r;
      const next = { key: r.key, kind, label: r.label };
      if (r.fullAt) next.fullAt = r.fullAt;
      if (r.overflowTo) next.overflowTo = r.overflowTo;
      if (kind === "retest") next.promoteOnlyFromTesting = r.promoteOnlyFromTesting !== false;
      return next;
    }),
  });
}

export function setRoute(ladder, key, verdict, dest) {
  const config = normalizeLadder(ladder);
  if (!VERDICTS.includes(verdict)) return config;
  const route = { ...(config.routes[key] || {}), [verdict]: dest };
  return normalizeLadder({ ...config, routes: { ...config.routes, [key]: route } });
}

export function setOverflow(ladder, key, { fullAt = null, overflowTo = null } = {}) {
  const config = normalizeLadder(ladder);
  return normalizeLadder({
    ...config,
    rungs: config.rungs.map((r) => {
      if (r.key !== key) return r;
      const next = { ...r };
      delete next.fullAt;
      delete next.overflowTo;
      if (fullAt && overflowTo) {
        next.fullAt = fullAt;
        next.overflowTo = overflowTo;
      }
      return next;
    }),
  });
}

export function setPromoteOnlyFromTesting(ladder, key, on) {
  const config = normalizeLadder(ladder);
  return normalizeLadder({
    ...config,
    rungs: config.rungs.map((r) => (r.key === key && r.kind === "retest" ? { ...r, promoteOnlyFromTesting: !!on } : r)),
  });
}

/* Order is display order: what the funnel draws top to bottom and what the
   screen tabs through. It decides nothing about routing. */
export function moveRung(ladder, key, by) {
  const config = normalizeLadder(ladder);
  const at = config.rungs.findIndex((r) => r.key === key);
  if (at < 0) return config;
  const to = Math.max(0, Math.min(config.rungs.length - 1, at + (Number(by) || 0)));
  if (to === at) return config;
  const rungs = [...config.rungs];
  const [moved] = rungs.splice(at, 1);
  rungs.splice(to, 0, moved);
  return normalizeLadder({ ...config, rungs });
}

/* ==========================================================================
   REMOVING A RUNG, WHICH IS THE ONLY CHANGE THAT CAN LOSE SOMETHING

   Two things can be standing on a rung when it goes: ADS, which would be
   left pointing at a place that does not exist, and ROUTES, which would send
   the next ad into the same hole. Neither is guessed at.

   This reports both and does nothing. The caller shows what it found, takes
   an answer for each, and calls removeRung with them — so nothing is moved
   without somebody having said where to.
   ========================================================================== */
export function rungRemoval(ladder, key, { adsOn = 0, setsOn = [] } = {}) {
  const config = normalizeLadder(ladder);
  const rung = rungAt(config, key);
  const others = config.rungs.filter((r) => r.key !== key);
  const routesHere = [];
  config.rungs.forEach((r) => {
    if (r.key === key) return;
    VERDICTS.forEach((v) => {
      if (config.routes[r.key]?.[v] === key) routesHere.push({ rung: r.key, label: r.label, verdict: v });
    });
    if (r.overflowTo === key) routesHere.push({ rung: r.key, label: r.label, verdict: "overflow" });
  });
  return {
    rung,
    /* The last rung cannot go: a ladder with no rungs is not a ladder, and
       every ad in the register would be standing nowhere. */
    canRemove: Boolean(rung) && others.length > 0,
    ads: Math.max(0, Number(adsOn) || 0),
    sets: setsOn,
    needsAds: Boolean(rung) && (Number(adsOn) || 0) > 0,
    needsRoutes: routesHere.length > 0,
    routes: routesHere,
    others,
  };
}

/* Takes the answers rungRemoval asked for. `moveAdsTo` is where the ad sets
   standing there go; `pointRoutesAt` is where the rules that named it now
   point. Refuses rather than guesses if either is needed and missing. */
export function removeRung(ladder, key, { moveAdsTo = null, pointRoutesAt = null, adsOn = 0, setsOn = [] } = {}) {
  const config = normalizeLadder(ladder);
  const ask = rungRemoval(config, key, { adsOn, setsOn });
  if (!ask.canRemove) return { ladder: config, moved: null, ok: false, why: "a ladder needs at least one step" };
  if (ask.needsAds && !rungAt(config, moveAdsTo)) {
    return { ladder: config, moved: null, ok: false, why: `${ask.ads} ads are on this step — say where they go` };
  }
  if (ask.needsRoutes && !rungAt(config, pointRoutesAt) && !NOT_A_RUNG.includes(pointRoutesAt)) {
    return { ladder: config, moved: null, ok: false, why: `${ask.routes.length} rules send ads here — say where they point` };
  }

  const rungs = config.rungs.filter((r) => r.key !== key);
  const routes = {};
  rungs.forEach((r) => {
    const was = config.routes[r.key] || {};
    const next = {};
    VERDICTS.forEach((v) => {
      next[v] = was[v] === key ? pointRoutesAt : was[v];
    });
    routes[r.key] = next;
  });
  /* A ROUTE AND AN OVERFLOW ARE NOT THE SAME THING. A route is "an ad
     judged poor here goes there", and pointing it somewhere else when its
     target is deleted is right. An overflow is "this step is full, so the
     next one of these opens" — there is no sensible other answer, so it
     is dropped rather than aimed at whatever the routes were aimed at.
     normalizeLadder would undo the aim anyway, since the new target is
     the wrong kind; doing it here keeps the cap from surviving a moment
     longer than the thing it pointed at. */
  const cleaned = rungs.map((r) => (r.overflowTo === key ? { ...r, overflowTo: null, fullAt: null } : r));
  return {
    ladder: normalizeLadder({ version: 1, rungs: cleaned, routes }),
    moved: ask.needsAds ? { sets: setsOn, to: moveAdsTo } : null,
    ok: true,
    why: "",
  };
}

/* ==========================================================================
   WHAT A RUNG DOES, IN WORDS

   The six hand-written sentences this replaces could say things the routing
   table cannot know — "buried, but not gone". A rung somebody made this
   morning has no such sentence, so it is read off its own rules instead.
   Plainer, and it cannot drift out of step with what the rung actually does.
   ========================================================================== */
export function rungSentence(ladder, key, { money = (n) => `₹${n}` , prices = null, scores = null } = {}) {
  const config = normalizeLadder(ladder);
  const rung = rungAt(config, key);
  if (!rung) return "";
  const route = config.routes[key] || {};
  const name = (dest) => {
    if (dest === KILL) return "it is killed";
    if (dest === STAY || dest === WAIT) return "it stays where it is";
    return `it moves to ${rungAt(config, dest)?.label || "another step"}`;
  };
  /* An ad with a paid lead is judged on its SCORE, and one without on the
     PRICES, so the sentence says both — see the note above. */
  /* THE PROVEN SELLER, named first because it is the one a reader can act
     on — see AN AD THAT IS DEMONSTRABLY SELLING in lib/ladder.js. Said on
     every rung that routes a good verdict to a winner, which is every rung
     but the winner itself. */
  const proven =
    prices?.winScore && rung.kind !== "winner"
      ? `${prices.winSales14} sales in a fortnight on ${prices.winLeads7} paid leads a week, with a score of ${prices.winScore} or more, or s`
      : "S";
  const good = scores
    ? `${proven}coring ${scores.best} or more${prices ? `, or a lead at or under ${money(prices.winCpl)} before it has a score` : ""}`
    : "Paying well";
  const poor = scores
    ? `scoring under ${scores.poor}${prices ? `, or a lead over ${money(prices.poorCpl)}` : ""}`
    : "poor";
  const bits = [];
  bits.push(`${good}, ${name(route.good)}`);
  if (route.middle !== STAY) bits.push(`in between, ${name(route.middle)}`);
  bits.push(`${poor}, ${name(route.poor)}`);
  const starved = prices ? `still running on ${money(prices.noSpendUpTo)} or less with no lead` : "barely spending";
  bits.push(`${starved}, ${name(route.starved)}`);
  if (rung.fullAt && rung.overflowTo) {
    bits.push(`full at ${rung.fullAt} live ads, and the next one opens on ${rungAt(config, rung.overflowTo)?.label}`);
  }
  if (rung.kind === "retest" && rung.promoteOnlyFromTesting) {
    /* The rule and its one exception. It used to say "came from a Testing
       set", which was the question this asked before a creative tested,
       buried and rescued was told apart from one that had already been
       crowned. */
    bits.push(
      prices?.winScore
        ? "apart from a proven seller, only a creative that has never been in a Winner set may be promoted from here"
        : "only a creative that has never been in a Winner set may be promoted from here"
    );
  }
  return `${bits.join("; ")}.`;
}
