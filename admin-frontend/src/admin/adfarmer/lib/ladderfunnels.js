/* ==========================================================================
   TWO FUNNELS: VIDEO AND IMAGE

   Videos and images are tested in ad sets of their own, and each kind climbs
   its own ladder — its own steps, its own routes, its own prices. Mixing them
   on one funnel put a poster's ₹1,200 lead beside a video's ₹600 one and
   judged both on one price, and a move out of a video set could land in the
   image Graveyard because it was the first Graveyard set on the register.

   WHERE EACH FUNNEL LIVES

   Video keeps `data.ladder`, the key the single funnel always used, so an
   account's existing steps ARE its Video funnel and nothing has to be
   migrated. Image lives in `data.imageLadder`, and starts as Testing, Winner
   and Retest with no Graveyard (see IMAGE_DEFAULT_LADDER), under keys of its
   own ("img-test-1"), so a step key on its own names one funnel's step and
   never the other's.

   WHICH FUNNEL AN AD SET FEEDS

   Said in the register, in `data.ladderSets[setId]`, as `{ funnel, rung }`:
   the funnel and the step on it. `{ rung: "off" }` takes the set out of both.
   A set placed before there were two funnels carries a rung and no funnel —
   it was placed on the only funnel there was, which is Video now. A set
   nobody has placed goes to the funnel most of its ads belong to (an ad is
   an image when its name's media segment is I), on the step its own type
   implies, and the setup panel says so.

   HOW THE ENGINE SEES IT

   lib/ladder.js knows one funnel. Each funnel's page is that engine run with
   its own steps and with every set that is not on it marked off — the "off
   the ladder" it already understands — so nothing inside the engine has to
   know there are two.
   ========================================================================== */

import { DEFAULT_LADDER, KILL, STAY, WAIT, normalizeLadder } from "./ladderconfig.js";

export const FUNNELS = [
  { key: "video", label: "Video", one: "video" },
  { key: "image", label: "Image", one: "image" },
];
export const FUNNEL_KEYS = FUNNELS.map((f) => f.key);
export const funnelLabel = (key) => FUNNELS.find((f) => f.key === key)?.label || "Video";

/* The same word as OFF_LADDER in lib/ladder.js. Kept here as well so model.js
   can ask which funnel a set feeds without importing the ladder engine, which
   itself imports model.js. */
const OFF = "off";

// The register field each funnel's steps are kept in.
export const LADDER_FIELD = { video: "ladder", image: "imageLadder" };

/* THE IMAGE FUNNEL'S STANDARD STEPS: Testing, Winner, Retest — no Graveyard.
   Images are cheap to make again, so a poor one is switched off (Killed)
   rather than kept in a set of its own; add a Graveyard step under Steps &
   rules and Poor is pointed at it (see addStep in views/Ladder.jsx). Keys
   carry an "img-" so a step key on its own names one funnel's step. */
export const IMAGE_DEFAULT_LADDER = {
  version: 1,
  rungs: [
    { key: "img-test-1", kind: "test", label: "L1 · Testing" },
    { key: "img-winner-1", kind: "winner", label: "L1 · Winner" },
    { key: "img-retest-1", kind: "retest", label: "L1 · Retest", promoteOnlyFromTesting: true },
  ],
  routes: {
    "img-test-1": { good: "img-winner-1", middle: STAY, poor: KILL, starved: "img-retest-1", none: WAIT },
    "img-winner-1": { good: STAY, middle: STAY, poor: KILL, starved: "img-retest-1", none: WAIT },
    "img-retest-1": { good: "img-winner-1", middle: STAY, poor: KILL, starved: KILL, none: WAIT },
  },
};
// What the standard steps of each funnel are, said in words (the reset button's hover).
export const STANDARD_STEPS = {
  video: DEFAULT_LADDER.rungs.map((r) => r.label).join(", "),
  image: IMAGE_DEFAULT_LADDER.rungs.map((r) => r.label).join(", "),
};

/* One funnel's steps, read the way every screen reads them. An Image funnel
   that was never set up — or was reset — is the standard six under its own
   keys, not Video's. */
export function ladderOf(data, funnel) {
  if (funnel === "image") {
    const raw = data?.imageLadder;
    return normalizeLadder(Array.isArray(raw?.rungs) && raw.rungs.length ? raw : IMAGE_DEFAULT_LADDER);
  }
  return normalizeLadder(data?.ladder);
}

export const isImageAd = (ad) => String(ad?.mediaType || "").toUpperCase() === "I";

/* A set nobody has placed: the funnel most of its ads belong to. A set with
   no ads yet, or as many of each, reads as Video — the funnel there always
   was. */
export function guessFunnel(set, data) {
  let images = 0;
  let videos = 0;
  (data?.ads || []).forEach((a) => {
    if (a.adsetId !== set?.id) return;
    if (isImageAd(a)) images += 1;
    else videos += 1;
  });
  return images > videos ? "image" : "video";
}

// Whatever the register says about a set, if it says anything.
const savedOf = (set, data) => (set ? data?.ladderSets?.[set.id] || null : null);

/* Placed by hand — on a funnel, on a step, or off both — rather than left to
   the guess. */
export function isPlaced(set, data) {
  const saved = savedOf(set, data);
  return Boolean(saved && (saved.funnel || saved.rung || saved.role || saved.level));
}

/* WHICH FUNNEL A SET FEEDS: "video", "image", or null for a set taken off
   both. */
export function funnelOfSet(set, data) {
  if (!set) return null;
  const saved = savedOf(set, data);
  if (saved?.rung === OFF) return null;
  if (FUNNEL_KEYS.includes(saved?.funnel)) return saved.funnel;
  // Placed before there were two funnels: on the one there was, which is Video.
  if (saved && (saved.rung || saved.role || saved.level)) return "video";
  return guessFunnel(set, data);
}

/* THE ASSIGNMENTS ONE FUNNEL'S ENGINE IS GIVEN: its own sets as the register
   has them (a set placed on the funnel with no step works its step out from
   its type, as an unplaced set always has), and every other set off. */
export function assignFor(data, funnel) {
  const saved = data?.ladderSets || {};
  const config = ladderOf(data, funnel);
  const kinds = new Set(config.rungs.map((r) => r.kind));
  const out = {};
  (data?.adsets || []).forEach((s) => {
    if (funnelOfSet(s, data) !== funnel) {
      out[s.id] = { rung: OFF };
      return;
    }
    const entry = saved[s.id];
    const { funnel: _funnel, ...rest } = entry || {};
    if (rest.rung || rest.role || rest.level) {
      out[s.id] = rest;
      return;
    }
    /* Nobody placed it, so its set type picks the step — unless this funnel
       has no step of that kind (a Graveyard set in an Image funnel with no
       Graveyard). Then it stands on the funnel's first step rather than on
       nothing, which would take its ads off the screen without a word; the
       Ad sets panel shows it there, marked auto, to be moved. */
    if (!kinds.has(kindOfSetType(s)) && config.rungs[0]) out[s.id] = { rung: config.rungs[0].key };
  });
  return out;
}

// The kind of step a set's own type implies — the same reading as laneOf in lib/ladder.js.
function kindOfSetType(set) {
  if (set?.type === "Winner") return "winner";
  if (set?.type === "Graveyard") return "graveyard";
  if (set?.type === "Retest") return "retest";
  return "test";
}

/* Writing a placement. Each returns the next `ladderSets`, never edits the one
   it was given. */
export const placeSet = (sets, setId, funnel, rung) => ({ ...(sets || {}), [setId]: { funnel, rung } });
export const setOffBoth = (sets, setId) => ({ ...(sets || {}), [setId]: { rung: OFF } });
export function forgetSet(sets, setId) {
  const next = { ...(sets || {}) };
  delete next[setId];
  return next;
}
