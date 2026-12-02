/* ==========================================================================
   MODEL — naming, numbering, UTM and planning logic.

   Ported verbatim from the validated reference implementation
   (ads-library.jsx). These functions are ground truth: the pipe-delimited
   naming shapes, the UTM content/URL format and the "next number" counters
   have all been checked against the real ad account. Change them only with
   a matching change to test/naming.test.js.

   Plain ESM with no DOM or React dependency, so the Node test runner and the
   persistence server can both import it.
   ========================================================================== */

import { MESSAGE_CHANNEL } from "./messaging.js";
import { normalizeSplits, privateBase, splitLink } from "./splits.js";
import { funnelOfSet } from "./ladderfunnels.js";

export const STORAGE_KEY = "mhs_ads_library_v1";

/* Status answers one question only: is this ad running? A new ad is set up
   here before it exists in Meta, so "Not started" is the state it is born in.

   Graveyard is not a status — it is an ad set (AS008_Graveyard_Ads…, built by
   builder action E). An ad that has been retired lives in that ad set and
   reads as Inactive.

   "Inactive" rather than Meta's own word, "Paused". Meta pauses an ad, but it
   also rejects one, stops delivering another, and exhausts a third's budget —
   all of which arrive here as the same state, and none of which anyone
   paused. This register only claims to know whether an ad is running. */
export const STATUSES = ["Not started", "Active", "Inactive"];
export const NEW_AD_STATUS = "Not started";

// Class-name-safe form of a status ("Not started" -> "Not-started").
export function statusSlug(status) {
  return String(status || NEW_AD_STATUS).replace(/\s+/g, "-");
}

/* An ad set said once.

   Ad set names carry their own number — AS009_RW_Creative_Male_Broad — so
   printing the number beside the name reads "AS009 AS009_RW_Creative_Male_
   Broad", which is what every screen was doing. Stripping the prefix leaves
   the number where the eye looks for it and the description after it, said
   once: "AS009 RW_Creative_Male_Broad".

   Only ever strips its OWN number. A set named by hand, or one whose name
   starts with a different number because it was renumbered, keeps every
   character it has — losing part of a name is worse than repeating one. */
export function setLabel(adset) {
  const number = String(adset?.number || "").trim();
  const name = String(adset?.name || "").trim();
  if (!name) return number;
  if (!number) return name;
  const rest = name.startsWith(number) ? name.slice(number.length).replace(/^[_s-]+/, "") : name;
  return rest ? `${number} ${rest}` : number;
}

export const ADSET_TYPES = ["Prospect", "Retarget", "Testimonial", "Winner", "Graveyard", "Retest", "Mixed", "Other"];

export const IDEA_STATUSES = ["Idea", "Scripting", "Ready to test", "Testing", "Validated", "Parked"];

export const DEFAULT_CONCEPTS = [
  { code: "C1", label: "Root Cause Education", isCustom: false },
  { code: "C2", label: "Food Myths", isCustom: false },
  { code: "C3", label: "Lifestyle Habits", isCustom: false },
  { code: "C4", label: "Direct Ad", isCustom: false },
];

/* WHO THE AD IS TALKING TO, which is not what it says or how it looks.

   The angle and the format were the whole description of a creative, and
   two ads making the same argument in the same shape to a newly
   diagnosed patient and to the son deciding for his father are not the
   same ad. The one that pays tells you who to make the next one for, and
   until there was a code for it that fact had nowhere to live. */
export const DEFAULT_PERSONAS = [
  { code: "P1", label: "Newly diagnosed", isCustom: false },
  { code: "P2", label: "Long-term medicines", isCustom: false },
  { code: "P3", label: "Family decision-maker", isCustom: false },
  { code: "P4", label: "Busy professional", isCustom: false },
];

export const DEFAULT_FORMATS = [
  { code: "F1", label: "Clinic-table talking head", isCustom: false },
  { code: "F2", label: "Doctor talking with cell animation", isCustom: false },
  { code: "F3", label: "Walking doctor inside the office", isCustom: false },
  { code: "F4", label: "Doctor talking with fruit animation", isCustom: false },
];

// Seeded from the existing master sheet, imported verbatim.
export const SEED_CAMPAIGNS = [
  { id: "seed_camp_c001a", number: "C001", name: "C001_MHS_DR_Male25Plus_Prospect", type: "Prospect", createdAt: null },
  { id: "seed_camp_c001b", number: "C001", name: "C001_MHS_DR_Retarget_BookedBtn", type: "Retarget", createdAt: null },
  { id: "seed_camp_c002",  number: "C002", name: "C002_MHS_DR_Male35to45_NoAdvPlus", type: "Prospect", createdAt: null },
  { id: "seed_camp_c003",  number: "C003", name: "C003_MHS_DR_50Rs_VSL_Prospect", type: "Prospect", createdAt: null },
  { id: "seed_camp_c004",  number: "C004", name: "C004_ABO_MHS_Jul30", type: "Mixed", createdAt: null },
];

export const SEED_ADSETS = [
  { id: "seed_as_001", number: "AS001", name: "AS001_Male25Plus_ValueBid", campaignId: "seed_camp_c001a", type: "Prospect", createdAt: null, historicalAdRange: { start: "AD001", end: "AD005" } },
  { id: "seed_as_002", number: "AS002", name: "AS002_Retarget_BookedBtn", campaignId: "seed_camp_c001b", type: "Retarget", createdAt: null, historicalAdRange: { start: "AD006", end: "AD011" } },
  { id: "seed_as_003", number: "AS003", name: "AS003_Male35to45_NoAdvPlus", campaignId: "seed_camp_c002", type: "Prospect", createdAt: null, historicalAdRange: { start: "AD012", end: "AD016" } },
  { id: "seed_as_004", number: "AS004", name: "AS004_50Rs_VSL_Broad", campaignId: "seed_camp_c003", type: "Prospect", createdAt: null, historicalAdRange: { start: "AD017", end: "AD021" } },
  { id: "seed_as_005", number: "AS005", name: "AS005_Male_Broad_Audience", campaignId: "seed_camp_c004", type: "Prospect", createdAt: null, historicalAdRange: { start: "AD041", end: "AD050" } },
  { id: "seed_as_006", number: "AS006", name: "AS006_Male_Broad_Audience", campaignId: "seed_camp_c004", type: "Prospect", createdAt: null, historicalAdRange: { start: "AD041", end: "AD052" } },
  { id: "seed_as_007", number: "AS007", name: "AS007_Testimonial_Male_Broad", campaignId: "seed_camp_c004", type: "Testimonial", createdAt: null, historicalAdRange: { start: "AD052", end: "AD057" } },
  { id: "seed_as_008", number: "AS008", name: "AS008_Graveyard_Ads_Male_Broad", campaignId: "seed_camp_c004", type: "Graveyard", createdAt: null, historicalAdRange: { start: "AD058", end: "AD065" } },
  // Confirmed from live UTM_TERM values in the Leads CRM sheet — added after
  // AS001-008 (the original master sheet) turned out to be behind reality.
  // No clean historicalAdRange for these two: Winner/duplicate-type ad sets
  // hold ads *promoted* from other ad sets under their original numbers, not
  // a fresh sequential run, so a start/end range would misrepresent them.
  { id: "seed_as_009", number: "AS009", name: "AS009_RW_Creative_Male_Broad", campaignId: "seed_camp_c004", type: "Other", createdAt: null, historicalAdRange: null },
  { id: "seed_as_010", number: "AS010", name: "AS010_Winner_Male_Broad", campaignId: "seed_camp_c004", type: "Winner", createdAt: null, historicalAdRange: null },
];

/* The ticker's own settings, kept with the register rather than in the
   browser so the band reads the same on the laptop and the phone.

   "pace" is a plain multiplier on the scroll duration — above 1 is slower.
   It started life as a constant in the component and was changed by hand
   once, which is exactly the point at which a number belongs to the user
   rather than to the source. */
export const TICKER_DEFAULTS = {
  on: true,
  pace: 1.05,
  // "split" is two lanes side by side; "single" is one band across the
  // full width with both colours running through it.
  layout: "split",
  /* What the band is running. "rank" is Top and Poor; "sources" is which ads
     the window's leads came from and how many each, counted on paid leads or
     on every lead; "editors" is the Creative page's own editor rollup, best
     first; "streaks" is every ad paying days in a row, longest first. Only
     "rank" has two sides, so only "rank" offers a layout. */
  show: "rank",
  sourceMeasure: "paid",
  period: "today",
  count: 5,
  lanes: { best: true, poor: true },
  fields: { figures: true, rate: true, value: false },
};

/* The composable board on the Moves screen. Empty means "not arranged yet" —
   the screen builds a starting board from the register rather than opening
   on cards that could only be blank. */
export const BOARD_DEFAULTS = { cards: [] };

export function seedData() {
  return {
    campaigns: SEED_CAMPAIGNS.map((c) => ({ ...c })),
    adsets: SEED_ADSETS.map((a) => ({ ...a })),
    // Left empty on purpose: AD066-070 were briefly seeded as sample rows, but
    // real Meta activity already uses those exact numbers with different
    // content, so they were removed rather than risk a collision with real
    // ads. Add real ads from here on through the Library or Builder screens.
    ads: [],
    personas: DEFAULT_PERSONAS.map((p) => ({ ...p })),
    concepts: DEFAULT_CONCEPTS.map((c) => ({ ...c })),
    formats: DEFAULT_FORMATS.map((f) => ({ ...f })),
    /* THE PEOPLE, WHICH ARE A LIST AND NOT A HABIT. See NAMES THE
       REGISTER KEEPS below. Empty to begin with: who cuts the films is
       not something this app can guess, and a seeded name would be a
       stranger in somebody's list. */
    editors: [],
    agencies: [],
    ideas: [],
    decisions: {},
    // Which ad set is Testing, Winner, Graveyard or Retest, and on which rung —
    // see lib/ladder.js. Keyed by ad set id; anything unassigned is read from
    // the set type and from what the ad was copied out of.
    ladderSets: {},
    /* ONE LINK, TWO LANDING PAGES — see lib/splits.js. Empty until a page
       test is set up, which is the honest state of it: the register has no
       business inventing a test of two pages it has never been told about. */
    splits: [],
    // Given names whose gender was corrected by hand on Results — see lib/gender.js.
    nameGenders: {},
    // The Strategy page's budget plan — null until one is made.
    budgetPlan: null,
    settings: {
      websiteUrl: "https://consult.doctorfarmer.org/",
      // Confirmed floor from the campaign-content field in a live screenshot of
      // the Google Campaign URL Builder (AD084_C4_F3_V). The real number could
      // be higher if more ads were created after that — adjust via the
      // "Known latest ad #" field.
      adNumberFloor: "AD084",
      // No conversionValue: a programme sale is worth the Paid amount the
      // health coach recorded on the 1:1 form (hc_data.paid_amount), never a
      // flat list price.
      // The front-end checkout price. Each funnel is its own register, so a
      // ₹50 funnel says ₹50 on its tripwire card rather than the main ₹199.
      frontPrice: 199,
      // Meta substitutes {{ad.id}} and {{campaign.id}} at serve time. Off if
      // the landing page or CRM cannot cope with the extra parameters.
      metaIds: true,
      /* Where a page test's link is answered from — see lib/splits.js. Empty
         means this app's own address, which is what it is until the redirect
         is worth moving somewhere with no cold start. It is a setting and not
         a constant because the ads carry it: moving the redirect must be one
         field here rather than a re-edit of every live ad URL. */
      splitBase: "",
      // The running band under the top bar. See TICKER_DEFAULTS.
      ticker: { ...TICKER_DEFAULTS },
      // The Moves board. See BOARD_DEFAULTS.
      board: { ...BOARD_DEFAULTS, cards: [] },
    },
  };
}

/* -------------------------------------------------------------------------
   Small helpers
   ------------------------------------------------------------------------- */

export function uid(prefix) {
  return `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
}

export function numPart(code) {
  const m = String(code || "").match(/(\d+)/);
  return m ? parseInt(m[1], 10) : 0;
}

export function padCode(prefix, n) {
  return prefix + String(n).padStart(3, "0");
}

export function sanitizeSegment(str) {
  return String(str || "").trim().replace(/[|_\s]+/g, "");
}

/* -------------------------------------------------------------------------
   Numbering
   ------------------------------------------------------------------------- */

export function getCounters(data) {
  const campNums = data.campaigns.map((c) => numPart(c.number));
  const asNums = data.adsets.map((a) => numPart(a.number));
  const liveAdNums = data.ads.map((a) => numPart(a.number));
  const histAdNums = data.adsets.flatMap((as) => (as.historicalAdRange ? [numPart(as.historicalAdRange.end)] : []));
  // Manual floor for when real Meta/Sheet activity has moved ahead of what is
  // recorded here (e.g. ads created outside the app) — see "Known latest ad #".
  // Keeps auto-suggested next-numbers from colliding with ads that already
  // exist in the real ad account.
  const floorNum = numPart(data.settings?.adNumberFloor);
  const adNums = [...liveAdNums, ...histAdNums, floorNum];
  return {
    lastCampaign: Math.max(0, ...campNums),
    lastAdSet: Math.max(0, ...asNums),
    lastAd: Math.max(0, ...adNums),
  };
}

/* A NUMBER NOBODY IS USING IS THE NEXT NUMBER.

   The counter only ever went up, so an ad deleted from the register left
   its number behind for good: AD179 to AD183 sat empty on the number line
   while the Builder offered AD185. Five numbers burned to no purpose, and
   a sequence with holes in it that nothing would ever fill.

   So a free number is used before a new one is minted, lowest first, and
   the count goes on from the top only once there are none left.

   NOT EVERY HOLE IS FREE. Two kinds of number are missing from the
   register and only one of them is going spare:

     · an ad set's historical range covers it — those ads ran before this
       app and were never logged one by one;
     · it is at or under the Known latest ad # — the floor that says Meta
       itself has already gone this far without this app hearing about it.

   Both are numbers that exist in the ad account. Handing one out again
   would put two ads in Meta under one name, which is the one thing the
   number line is for. Only a hole ABOVE the floor is free, and the way to
   free the ones under it is to lower the floor, which is a thing somebody
   says on purpose. */
export function adNumbersInUse(data) {
  const taken = new Set();
  (data.ads || []).forEach((a) => taken.add(numPart(a.number)));
  (data.adsets || []).forEach((as) => {
    if (!as.historicalAdRange) return;
    const from = numPart(as.historicalAdRange.start);
    const to = numPart(as.historicalAdRange.end);
    for (let n = from; n <= to; n += 1) taken.add(n);
  });
  return taken;
}

// The free numbers, lowest first. Empty is the ordinary case.
export function freeAdNumbers(data) {
  const taken = adNumbersInUse(data);
  const floor = numPart(data.settings?.adNumberFloor);
  const last = getCounters(data).lastAd;
  const out = [];
  for (let n = floor + 1; n <= last; n += 1) if (!taken.has(n)) out.push(n);
  return out;
}

/* Hands out numbers one at a time: the free ones first, then on from the
   top. One issuer per batch, so ten ads built at once take ten different
   numbers rather than ten copies of the first free one. */
export function adNumberIssuer(data) {
  const free = freeAdNumbers(data);
  let i = 0;
  let running = getCounters(data).lastAd;
  return () => {
    if (i < free.length) {
      i += 1;
      return free[i - 1];
    }
    running += 1;
    return running;
  };
}

// The one the screens print as what comes next.
export function nextAdNumber(data) {
  return padCode("AD", adNumberIssuer(data)());
}

/* THE HOLES THE FLOOR IS HOLDING SHUT.

   Nothing in the register holds these numbers, and they are not free
   either: they are under the Known latest ad #, the line that says Meta
   went this far without this app hearing about it. Ten of them here —
   AD022 to AD031 — which look for all the world like numbers going spare,
   and are the reason somebody asks where to pick one.

   Whether they are really spare is not something the register can know.
   It is something the account holder knows, so the screen says what they
   are and offers to let them go. */
/* THE NUMBERS A HISTORICAL RANGE IS HOLDING, AND WHAT THE RANGE IS FOR.

   An ad set that predates this app records its ads as a range rather than
   one by one — AS002 ran AD006 to AD011 and none of the six was ever
   logged. The number line greys them, the Builder will not issue them,
   and from the outside they look exactly like numbers going spare.

   A range does two jobs, and only one of them is always still needed.
   It RESERVES the numbers, so nothing is issued twice; and where the set
   has no ads logged, it is also the only RECORD that the set ran at all.
   A set whose ads are all logged needs no record — the ads are it — so
   its range is reserving numbers and nothing else.

   So each one is reported with which of the two it is, and the screen can
   say what letting it go would cost. */
export function heldByRanges(data) {
  const held = new Set((data.ads || []).map((a) => numPart(a.number)));
  const out = [];
  (data.adsets || []).forEach((set) => {
    if (!set.historicalAdRange) return;
    const from = numPart(set.historicalAdRange.start);
    const to = numPart(set.historicalAdRange.end);
    const numbers = [];
    for (let n = from; n <= to; n += 1) if (!held.has(n)) numbers.push(n);
    if (!numbers.length) return;
    const logged = (data.ads || []).some((a) => a.adsetId === set.id);
    out.push({ set, numbers, onlyRecord: !logged });
  });
  return out;
}

export function heldByTheFloor(data) {
  const used = adNumbersInUse(data);
  const floor = numPart(data.settings?.adNumberFloor);
  const out = [];
  for (let n = 1; n <= floor; n += 1) if (!used.has(n)) out.push(n);
  return out;
}

/* 22,23,24,25,26,27,28,29,30,31 as "AD022-AD031", and a scattered set as
   the runs it is made of. A list of ten codes is not a thing anybody
   reads. */
export function numberRuns(list = []) {
  const ns = [...list].sort((a, b) => a - b);
  const runs = [];
  ns.forEach((n) => {
    const last = runs[runs.length - 1];
    if (last && n === last[1] + 1) last[1] = n;
    else runs.push([n, n]);
  });
  return runs.map(([a, b]) => (a === b ? padCode("AD", a) : `${padCode("AD", a)}–${padCode("AD", b)}`));
}

/* -------------------------------------------------------------------------
   Naming + UTM
   ------------------------------------------------------------------------- */

/* -------------------------------------------------------------------------
   Duplicate lineage marker

   An ad copied from AD045 carries a trailing `D45`. If that copy (say AD085)
   is itself copied again, the new ad carries `D45|85` — the whole ancestry,
   oldest first, so any name says where the creative came from without a
   lookup. Numbers are written unpadded, the way they are written by hand.

   `duplicateOf` on an ad holds the same chain as full codes
   (["AD045", "AD085"]); the marker is just its rendering.
   ------------------------------------------------------------------------- */

export function dupSegments(duplicateOf) {
  const nums = (duplicateOf || []).map((c) => numPart(c)).filter((n) => n > 0);
  if (!nums.length) return [];
  return [`D${nums[0]}`, ...nums.slice(1).map(String)];
}

// Reads the chain back out of a name. Only looks past the campaign/ad set
// segments, so a description could never be mistaken for a marker.
export function parseDupChain(adName) {
  const parts = String(adName || "").split("|");
  const start = parts.findIndex((p, i) => i >= 3 && /^D\d+$/.test(p));
  if (start === -1) return [];
  const nums = [numPart(parts[start])];
  for (let i = start + 1; i < parts.length; i += 1) {
    if (!/^\d+$/.test(parts[i])) break;
    nums.push(parseInt(parts[i], 10));
  }
  return nums.map((n) => padCode("AD", n));
}

// The chain a new copy of `source` should carry: everything the source
// already descends from, then the source itself. Copying a copy therefore
// keeps the whole ancestry rather than just the last hop.
export function chainFrom(source) {
  if (!source) return [];
  const prior = source.duplicateOf?.length ? source.duplicateOf : parseDupChain(source.adName);
  return [...prior, source.number];
}

// Implements the 5 ad-naming scenarios exactly as specified, plus the
// duplicate marker appended to whichever shape results.
/* ==========================================================================
   KIND

   Some ads are not described by a concept and a format at all. A testimonial
   is a person telling their story; a reel is a cut made for the placement
   rather than for an argument. Both take a KIND segment and a version of
   their own instead of C-and-F codes:

     AD112|C004|AS007|Testimonial|V18
     AD116|C004|AS009|Reels|V1

   Carousels and image posts joined them later, for the same reason: a set of
   swipeable cards and a single still are ways of making an ad, not arguments
   an ad makes, so they take the KIND slot too —

     AD135|C004|AS009|Carousel|I1
     AD136|C004|AS009|Post|I1

   — and each counts its own versions, so the first carousel is I1 however
   many testimonials came before it.

   Stored as one boolean per kind rather than one `kind` string, deliberately.
   `isTestimonial` is already written on 105 ads in the register and read in
   ten files; swapping it for a string would be a migration of live data to
   buy tidiness. The booleans are the storage — everything below reasons
   through adKind(), versionOf() and kindFields(), so the LOGIC is
   single-sourced even though the fields are not, and another kind is one line
   in the list below.

   They are mutually exclusive: the name has one KIND slot, so an ad claiming
   two would have to lose one silently. The forms enforce it by unticking the
   others, and adKind resolves any register that manages two anyway.
   ========================================================================== */

/* `media` is a kind's natural media type, picked for you as it is ticked: a
   post is a still by definition, and a carousel almost always is. A starting
   point rather than a rule — the media menu stays beside it. `short` is what
   the concept and format tables print where a C or F code would go. */
export const AD_KINDS = [
  { key: "isTestimonial", segment: "Testimonial", versionField: "testimonialVersion", label: "Testimonial", short: "TEST" },
  { key: "isReels", segment: "Reels", versionField: "reelsVersion", label: "Reels", short: "REEL" },
  { key: "isCarousel", segment: "Carousel", versionField: "carouselVersion", label: "Carousel", short: "CARO", media: "I" },
  { key: "isPost", segment: "Post", versionField: "postVersion", label: "Post (image)", short: "POST", media: "I" },
];

/* Every kind field on an ad, and nothing else: each flag as a true boolean and
   each version or null. The one place a copy, a rebuild or an import says
   "carry the kind across" — so a new kind cannot be forgotten by one of them,
   which is exactly how renaming a set once stopped renaming its reels. */
export function kindFields(src) {
  const out = {};
  AD_KINDS.forEach((k) => {
    out[k.key] = Boolean(src?.[k.key]);
    out[k.versionField] = src?.[k.versionField] || null;
  });
  return out;
}

// Ticking one kind unticks every other: there is one KIND slot in the name.
export function onlyKind(key, on) {
  const out = {};
  AD_KINDS.forEach((k) => {
    out[k.key] = Boolean(on) && k.key === key;
  });
  return out;
}

export const KIND_SEGMENTS = AD_KINDS.map((k) => k.segment);

/* ==========================================================================
   WHAT KIND OF THING THE AD IS, WHICH HAS ONE NAME AND NOT TWO

   The tracker kept a Category column and it read OG Ads on every row that
   was not a testimonial or a reel — which is to say it was the kind,
   written out again by hand in a second place. The register has had the
   kind since the beginning: it is the slot in the name.

   So there is no Category field. An ad with no kind is an OG ad, because
   that is what an ad with no kind is, and naming the absence is what lets
   a scoreboard add it up beside the others. */
export const PLAIN_KIND = "OG Ads";

export const kindLabel = (ad) => adKind(ad)?.segment || PLAIN_KIND;

/* The categories, in the order the picker offers them: the plain one
   first, because it is what most ads are and what a new row starts as. */
export const KIND_CHOICES = [{ key: "", label: PLAIN_KIND }, ...AD_KINDS.map((k) => ({ key: k.key, label: k.label, media: k.media }))];

// Testimonial wins if both are somehow set — it is the older field, so an
// ad carrying both is far likelier to be a testimonial that was re-ticked.
export function adKind(ad) {
  return AD_KINDS.find((k) => ad?.[k.key]) || null;
}

export function versionOf(ad) {
  const kind = adKind(ad);
  if (!kind) return null;
  return ad[kind.versionField] || versionFromName(ad?.adName);
}

/* The version out of an ad's own name — the segment after its KIND, with any
   copy marker stripped ("V5(D56)" is V5).

   Needed because the register has been filled from two directions: ads built
   here carry the version as a field, ads reconstructed from their Meta names
   may carry it only inside adName. Reading one and not the other would let a
   whole run of versions go uncounted. */
export function versionFromName(adName) {
  const parts = String(adName || "").split("|").map((p) => p.trim());
  const at = parts.findIndex((p) => KIND_SEGMENTS.includes(p));
  if (at < 0) return null;
  const m = String(parts[at + 1] || "").match(/^([VI]\d+)/i);
  return m ? m[1].toUpperCase() : null;
}

export function buildAdName(fields) {
  const { adNumber, campaignNumber, adsetNumber, persona, concept, format, mediaType, description, duplicateOf } = fields;
  const base = [adNumber, campaignNumber, adsetNumber];
  const tail = dupSegments(duplicateOf);
  // Every kind's flag and version arrive by name, so the kind is read off all of them at once.
  const kind = adKind(fields);
  if (kind) {
    const version = fields[kind.versionField] || `${mediaType === "I" ? "I" : "V"}1`;
    return [...base, kind.segment, version, ...tail].join("|");
  }
  const desc = sanitizeSegment(description);

  /* Whichever codes were chosen, in order — concept then format.

     This used to demand BOTH before writing either, so picking F1 on its own
     produced AD099|C004|AS006|V and the choice vanished with nothing said
     about it. A form that quietly discards what you typed into it is worse
     than one that refuses.

     The five original shapes are untouched: C1|F1|V|desc, C1|F1|V, V|desc, V
     and the testimonial above all come out exactly as before. What is new is
     that C1|V and F1|V are now possible, and they read unambiguously — the C
     and F prefixes say which is which, so nothing downstream has to guess
     from position. */
  /* PERSONA FIRST, because that is the order the plan is written in: who
     it is for, what it argues, how it looks. The prefixes say which is
     which, so nothing downstream reads position — an ad made before there
     were personas is AD099|C1|F1|V and still reads exactly as it did. */
  const codes = [persona, concept, format].filter(Boolean);
  if (codes.length) return [...base, ...codes, mediaType, ...(desc ? [desc] : []), ...tail].join("|");
  if (desc) return [...base, mediaType, desc, ...tail].join("|");
  return [...base, mediaType, ...tail].join("|");
}

// Campaign Content = ad number + whatever codes are in the ad name (the
// campaign/ad set segments stripped out), joined with underscores.
export function buildUtmContent(adName) {
  const parts = adName.split("|");
  return [parts[0], ...parts.slice(3)].join("_");
}

/* NO fbclid HERE, deliberately, and this used to say the opposite.

   The app appended a literal `&fbclid={{fbclid}}` on the belief that Meta
   substituted it at serve time and that leaving it off killed click-ID
   capture. Both halves were wrong.

   Meta substitutes exactly eight macros — {{ad.id}}, {{ad.name}},
   {{adset.id}}, {{adset.name}}, {{campaign.id}}, {{campaign.name}},
   {{placement}}, {{site_source_name}}. There is no {{fbclid}} among them, so
   an unrecognised macro travels to the landing page as the literal text
   `fbclid=%7B%7Bfbclid%7D%7D`.

   And it was never needed: Facebook appends its own real fbclid to outbound
   ad clicks. In this account, 1,652 of 1,689 tracked leads arrived carrying
   one, every single one of them through a URL that never mentioned fbclid.
   Adding the macro would have put a second, fake fbclid in front of the real
   one — breaking the capture it was supposed to protect.

   utm_id carries the campaign number, matching the 1,689 URLs already
   running in this account and populating GA4's Campaign ID.
*/
/* Two macros Meta really does substitute, appended raw.

   The braces have to survive as braces — percent-encoded to %7B%7B they are
   just text, and Meta leaves them alone — so these go on outside
   URLSearchParams, which is the technique the broken fbclid line was using
   for a macro that did not exist.

   What they are for is narrower than it looks, and worth being exact about.
   They do NOT protect against renaming an ad: utm_content is literal text in
   a static destination URL, so renaming an ad in Ads Manager cannot change
   it. What they protect against is DUPLICATION — which is how half the work
   in this app gets done. Copy AD046 to make AD092 and Meta copies its URL
   too, utm_content and all. Forget to edit it and every AD092 lead is filed
   under AD046, silently and forever. ad_id comes from Meta at serve time, so
   it cannot be copied wrong, and the disagreement between it and utm_content
   is the evidence that something was.
*/
export const META_ID_PARAMS = "&ad_id={{ad.id}}&campaign_id={{campaign.id}}";

/* THE PRE-FILLED MESSAGE, WHICH IS A CLICK-TO-WHATSAPP AD'S UTM.

   A CTWA ad has no landing page, so there is no URL to hang utm_content on
   and nothing survives the jump into WhatsApp. What DOES survive is the
   message Meta puts in the person's box before they send it — so the ad
   number rides in there, in brackets, and the setter reading the chat can
   see which ad it came from and write it against the reschedule or the sale.

   The number is the same AD067 the register and the spend both use, so
   nothing new has to be invented to join them up. */
export const GREETING_DEFAULT = "Hi, I saw your ad and I have a question";

export function buildGreeting({ template = GREETING_DEFAULT, adNumber, adsetNumber } = {}) {
  /* An emptied field falls back to the default wording, so the message is
     never just a bracketed number. Any brackets already on the end are
     dropped first, so building twice does not stack them. */
  const typed = String(template ?? "").trim().replace(/\s*\([^)]*\)\s*$/, "").trim();
  const words = typed || GREETING_DEFAULT;
  const code = [adsetNumber, adNumber].filter(Boolean).join("-");
  return code ? `${words} (${code})` : words;
}

export function buildUtmUrl({ websiteUrl, campaignName, adsetName, utmContent, campaignNumber, metaIds = true }) {
  if (!websiteUrl) return "";
  let base = websiteUrl.trim();
  if (!/^https?:\/\//i.test(base)) base = "https://" + base;
  base = base.replace(/\/+$/, "");
  const params = {
    utm_source: "facebook",
    utm_medium: "paid_social",
    utm_campaign: campaignName || "",
  };
  if (campaignNumber) params.utm_id = campaignNumber;
  params.utm_term = adsetName || "";
  params.utm_content = utmContent || "";
  return `${base}/?${new URLSearchParams(params).toString()}${metaIds ? META_ID_PARAMS : ""}`;
}

/* ONE LINK IN FRONT OF TWO PAGES, AND WHY THE ORIGIN IS READ BACK OFF THE AD.

   A split ad's URL points at the rotator — https://…/go/SP1 — and not at a
   landing page. Everything that rebuilds an ad's URL rebuilds it from
   settings.websiteUrl, which for a split ad is the wrong destination: renaming
   a campaign would have quietly repointed every live split ad at the website
   and ended a running test without saying anything.

   So the destination is read back off the ad when it has a split code, with
   the setting only as the fallback for an ad whose URL has not been built yet.
   An ad carries where it actually points; a setting carries where the next
   one will. See lib/splits.js. */
/* VSL: the redirect answers under the admin app's /af mount, so the base can
   carry a path ("https://admin.example/af") — read everything before /go/. */
export function splitBaseOf(utmUrl) {
  const m = String(utmUrl || "").match(/^(https?:\/\/[^?#]+?)\/go\/[A-Za-z0-9]+/);
  return m ? m[1] : "";
}

export function adDestination(ad, settings = {}) {
  if (!ad?.splitCode) return settings.websiteUrl;
  return splitLink(splitBaseOf(ad.utmUrl) || settings.splitBase, ad.splitCode) || settings.websiteUrl;
}

/* MOVING A LIVE AD INTO A PAGE TEST, OR BACK OUT OF ONE.

   The Builder makes ads; it has never changed one. So an ad already uploaded
   to Meta could only be put into a page test by editing its link by hand over
   there — which works, and leaves the register believing the ad still goes
   straight to the website. That belief is not harmless:

     the Page Tests card counts the ads in a test by splitCode, so the test
     under-reports how many ads are feeding it;

     and a duplicate made later inherits its source's splitCode, so an ad the
     register thinks is out of the test quietly produces copies that are out
     of it too — pointed at the website, with nothing on any screen saying so.

   This changes the one thing that has to change and leaves everything else
   exactly as it was: number, name, UTM content, creative, status, ancestry.
   The point is that the ad in Meta and the ad in here stay the same ad.

   The ad's own base beats the setting, for the reason given above
   adDestination: an ad carries where it actually points, and moving an ad
   between tests must not quietly move it to a different redirect as well. */
export function repointAd(ad, { campaign, adset, settings = {}, splitCode = "", splitBase = "" } = {}) {
  /* A click-to-WhatsApp ad has no landing page to split. */
  if (!ad || ad.channel === MESSAGE_CHANNEL) return ad;

  const code = String(splitCode || "").trim().toUpperCase();
  /* The ad's own base wins, unless it is an address only one computer can
     reach — a link built before the Builder started refusing those must not
     survive the repair by being treated as what the ad "carries". */
  const own = splitBaseOf(ad.utmUrl);
  const base =
    (own && !privateBase(own) ? own : "") || String(splitBase || "").trim() || settings.splitBase || "";
  const destination = code ? splitLink(base, code) : settings.websiteUrl;

  /* No destination to build from — a missing website setting, or a code with
     nowhere to answer it. The link it already carries is better than an empty
     one, and the code is still recorded, which is what the card reads. */
  const utmUrl =
    destination && ad.adName && campaign && adset
      ? buildUtmUrl({
          websiteUrl: destination,
          metaIds: settings.metaIds !== false,
          campaignName: campaign.name,
          campaignNumber: campaign.number,
          adsetName: adset.name,
          utmContent: ad.utmContent || buildUtmContent(ad.adName),
        })
      : ad.utmUrl || "";

  return { ...ad, splitCode: code, utmUrl };
}

/* LINKS THAT POINTED AT NOWHERE, REPAIRED ONCE THERE IS SOMEWHERE.

   An ad can be put into a page test before the redirect has an address — on
   this laptop, the address this app resolves to IS this laptop. That is
   allowed: the record of which ads are in which test is worth keeping either
   way, and nothing is live until a link is pasted into Meta by hand.

   The danger is the link still being wrong after the address exists. So the
   moment a reachable Redirect address is saved, every ad carrying a rotator
   link that only one computer could reach is rebuilt against the real one.
   AD201 — built before any of this existed, carrying
   http://localhost:5173/go/SP1 — is repaired by the same sweep.

   Ads pointed at a reachable rotator are never touched: those are live tests,
   and moving a running ad to a different address would end one. */
export function repairSplitLinks(data, base) {
  const root = String(base || "").trim();
  if (!root || privateBase(root)) return { ads: data?.ads || [], fixed: [] };

  const fixed = [];
  const ads = (data?.ads || []).map((ad) => {
    if (!ad?.splitCode) return ad;
    const own = splitBaseOf(ad.utmUrl);
    /* No rotator in the link at all, or one that already answers from a real
       address. Neither is this sweep's business. */
    if (!own || !privateBase(own)) return ad;

    const next = repointAd(ad, {
      campaign: (data.campaigns || []).find((c) => c.id === ad.campaignId),
      adset: (data.adsets || []).find((a) => a.id === ad.adsetId),
      settings: { ...(data.settings || {}), splitBase: root },
      splitCode: ad.splitCode,
      splitBase: root,
    });
    if (next.utmUrl === ad.utmUrl) return ad;
    fixed.push(ad.number);
    return next;
  });

  return { ads, fixed };
}

/* -------------------------------------------------------------------------
   Creative grouping
   ------------------------------------------------------------------------- */

// Counts how many ads share each creativeId, so duplicated/re-numbered
// creatives (e.g. a winner copied into a new ad set) can be flagged even
// though each copy carries its own AD number. Ads with no creativeId are
// skipped entirely — otherwise undefined === undefined would group every
// unlinked ad into one bogus family.
export function creativeGroupSizes(ads) {
  const counts = {};
  ads.forEach((a) => {
    if (a.creativeId) counts[a.creativeId] = (counts[a.creativeId] || 0) + 1;
  });
  return counts;
}

export function creativeSiblings(ads, ad) {
  if (!ad || !ad.creativeId) return [];
  return ads.filter((a) => a.creativeId && a.creativeId === ad.creativeId && a.id !== ad.id);
}

/* -------------------------------------------------------------------------
   Ad-name segmentation (drives the code rail in the UI)
   ------------------------------------------------------------------------- */

// Splits a pipe-delimited ad name into typed segments so each part can be
// typeset and labelled by the role it plays in the naming convention.
export function segmentAdName(adName) {
  if (!adName) return [];
  let inChain = false;
  return String(adName).split("|").map((value, i) => {
    if (i === 0) return { value, role: "ad", label: "AD" };
    if (i === 1) return { value, role: "campaign", label: "CAMP" };
    if (i === 2) return { value, role: "adset", label: "SET" };
    if (/^D\d+$/.test(value)) {
      inChain = true;
      return { value, role: "dup", label: "COPY OF" };
    }
    if (inChain && /^\d+$/.test(value)) return { value, role: "dup", label: "THEN" };
    inChain = false;
    if (KIND_SEGMENTS.includes(value)) return { value, role: "kind", label: "KIND" };
    if (/^[VI]\d+$/.test(value)) return { value, role: "version", label: "VER" };
    if (/^P\d+$/.test(value)) return { value, role: "persona", label: "WHO" };
    if (/^C\d+$/.test(value)) return { value, role: "concept", label: "CPT" };
    if (/^F\d+$/.test(value)) return { value, role: "format", label: "FMT" };
    if (/^[VI]$/.test(value)) return { value, role: "media", label: value === "V" ? "VIDEO" : "IMAGE" };
    return { value, role: "desc", label: "DESC" };
  });
}

/* -------------------------------------------------------------------------
   Builder planner
   ------------------------------------------------------------------------- */

/* The three actions that copy an existing ad into a destination set, and
   the ad set type each one lands in. Kept in one place because six separate
   `=== "D" || === "E"` tests is how a third destination gets half-added. */
export const DESTINATION_TYPE = { D: "Winner", E: "Graveyard", F: "Retest" };

export const isDuplicateAction = (actionType) => Object.hasOwn(DESTINATION_TYPE, actionType);

/* The value destCampaignId takes when the destination is a campaign that does
   not exist yet. A sentinel rather than a separate flag, because it is the
   same question — which campaign does this set belong to — and two pieces of
   state answering one question drift apart. Safe against collision: real ids
   are minted by uid() and always carry a prefix. */
export const NEW_CAMPAIGN = "__new__";

// Shared by A and by the duplicate actions, so a campaign minted from the
// Builder is named the same way whichever door it came through.
function mintCampaign(counters, desc, type) {
  const num = padCode("C", counters.lastCampaign + 1);
  return { number: num, name: `${num}_ABO_MHS_${sanitizeSegment(desc) || "NewCampaign"}`, type };
}

/* ==========================================================================
   THE CREATIVE'S OWN SIX

   Who cut it, who briefed it, what it is called, what kind of thing it is,
   which file it came from and where it can be watched. None of them reach
   the ad's name and none of them feed a rule: they are what the register
   knows about the thing somebody made, as opposed to the thing Meta
   delivered. Named here because the register owns its own field list, and
   read back out of lib/creative.js, which is where they are reasoned about.
   ========================================================================== */
/* THE CREATIVE'S OWN NUMBER comes first because it is the one somebody
   says out loud. The register numbers ads — AD155 — and the people making
   the films number the films, and the two have never lined up: one cut
   becomes three ads, and an ad that was replaced keeps its number while
   the film does not. Written here, the two can be said in one breath.
   It is an identifier and not a dimension, so nothing groups by it. */
export const CREATIVE_FIELDS = ["creativeNo", "editor", "agency", "title", "rawFile", "creativeLink"];

/* THE CREATIVE'S NUMBER, READ THE SAME WAY EVERY TIME.

   Somebody types 98 on one row and AD 98 on the next, and means the same
   film both times. A key that told those apart would split a creative in
   two on a typing habit, which is the opposite of what the number is for.

   Anything that is a number, with or without the AD and with or without
   the padding, reads as that number. Anything else is squashed and
   upper-cased and kept as it is — a studio's own code is not ours to
   interpret, only to match. */
export function creativeNoKey(value) {
  const s = String(value ?? "").trim();
  if (!s) return "";
  const n = s.match(/^(?:AD)?\s*0*(\d+)$/i);
  return n ? n[1] : s.toUpperCase().replace(/[^A-Z0-9]+/g, "");
}

/* The ad's script, the same three fields as the VSL admin's Ad Script page. */
export const SCRIPT_ASKS = [
  { key: "scriptHook", label: "Hook", placeholder: "The opening line that stops the scroll…", max: 300, rows: 2 },
  { key: "scriptBody", label: "Body", placeholder: "The main message — problem, proof, offer…", max: 1000, rows: 4 },
  { key: "scriptFooter", label: "Footer", placeholder: "The closing line / call to action…", max: 300, rows: 2 },
];
export const scriptFrom = (src) => ({ avatar: src?.avatar || "", ...Object.fromEntries(SCRIPT_ASKS.map((f) => [f.key, src?.[f.key] || ""])) });

export const blankCreative = () => Object.fromEntries(CREATIVE_FIELDS.map((k) => [k, ""]));

/* Carried from a source ad to its copy. A duplicate is the same piece of
   film with a new number on it, so the editor who made it made this one
   too; dropping these on the way through would have an editor's week of
   work vanish the moment one of their ads was promoted. */
export const creativeFrom = (src) => Object.fromEntries(CREATIVE_FIELDS.map((k) => [k, src?.[k] || ""]));

/* ==========================================================================
   RECORDING A FACT ABOUT AN AD WITHOUT RENAMING IT

   The persona, the angle and the format are segments of the ad's name, so
   the Builder puts them in the name as it issues the number. An ad that is
   already running is the other way round: its name is a string living in
   Meta, it is what every spend row joins on, and it cannot be edited from
   here. Rebuilding AD098|C004|AS006|V as AD098|C004|AS006|P1|C1|F1|V would
   leave the register describing an ad that does not exist.

   So this writes the fields and leaves the name exactly as it is. The ad
   then reads as hand-named — see refreshAds — which is true, and means a
   campaign rename later will not quietly rebuild it either.

   ACROSS THE FAMILY, because a copy is the same piece of film: the editor
   who cut it cut all of them, and they argue the same angle at the same
   person. An ad that already says something different for itself keeps
   saying it. */
export function fillCreative(data, adId, patch) {
  const ad = (data?.ads || []).find((a) => a.id === adId);
  if (!ad) return data;
  const family = ad.creativeId || ad.id;
  /* ...and anything already carrying the same creative number, which is
     the other way two ads are known to be one piece of film — see A
     SHARED NUMBER IS AN EDGE in lib/creatives.js. An ad made straight in
     Meta has a creativeId of its own and no link to anything; the number
     somebody types on it is what says otherwise. */
  const no = creativeNoKey(ad.creativeNo) || creativeNoKey(patch.creativeNo);
  const kin = (a) => (a.creativeId || a.id) === family || (no && creativeNoKey(a.creativeNo) === no);
  return {
    ...data,
    ads: data.ads.map((a) => {
      if (!kin(a)) return a;
      const own = {};
      Object.entries(patch).forEach(([k, v]) => {
        if (a.id === adId || !String(a[k] || "").trim()) own[k] = v;
      });
      return Object.keys(own).length ? { ...a, ...own } : a;
    }),
  };
}

/* ==========================================================================
   NAMES THE REGISTER KEEPS

   The angles and the formats are codes with a list behind them, kept on
   Strategy, because a code typed into an ad name is a code every screen
   then has to agree about. Editors and agencies are the same thing with
   the spelling as the key instead of a letter and a number: ten people
   hand in work every week, their names are the same ten names, and a
   box that merely remembers what has been typed into it will hold Rahul,
   rahul and Rahul. by the end of the month.

   So they get a list of their own, somewhere a person can look at them
   all at once — which also makes them renameable, and that is the point:
   fixing a spelling on one screen fixes it on every ad carrying it, and
   a scoreboard that was reading as two editors becomes one.

   PEOPLE_LISTS names the field on the ad beside the list in the register,
   because two of these behave identically and a third would be a third
   copy of the same four functions.
   ========================================================================== */

export const PEOPLE_LISTS = [
  {
    key: "editor",
    list: "editors",
    title: "Editors",
    blank: "New editor…",
    one: "editor",
    hint: "Nobody yet. Add the people who cut the films, and every picker in the app offers them.",
  },
  {
    key: "agency",
    list: "agencies",
    title: "Agencies",
    blank: "New agency…",
    one: "agency",
    hint: "Nothing yet. Add whoever briefs the work — in-house counts — and every picker in the app offers them.",
  },
];

export const peopleListOf = (key) => PEOPLE_LISTS.find((p) => p.key === key) || null;

/* The names on the list, in the order they were added. A name is a string
   and nothing else: there is no code to mint and nothing downstream reads
   anything but the spelling. */
export function namesIn(data, key) {
  const spec = peopleListOf(key);
  if (!spec) return [];
  return (data?.[spec.list] || []).map((n) => String(n?.name ?? n ?? "").trim()).filter(Boolean);
}

export function addName(data, key, name) {
  const spec = peopleListOf(key);
  const v = String(name || "").trim();
  if (!spec || !v) return data;
  /* The same name twice is one name, however it was capitalised the
     second time — which is the whole reason this list exists. */
  if (namesIn(data, key).some((n) => n.toLowerCase() === v.toLowerCase())) return data;
  return { ...data, [spec.list]: [...(data[spec.list] || []), { name: v }] };
}

export function removeName(data, key, name) {
  const spec = peopleListOf(key);
  if (!spec) return data;
  const v = String(name || "").trim().toLowerCase();
  return {
    ...data,
    [spec.list]: (data[spec.list] || []).filter((n) => String(n?.name ?? n ?? "").trim().toLowerCase() !== v),
  };
}

/* A SPELLING CORRECTED EVERYWHERE AT ONCE.

   Renaming on the list alone would leave every ad still carrying the old
   spelling, and the scoreboard would show the editor twice — once with
   their work and once with their name. So the ads come with it. Nothing
   else on an ad changes, and no name is rebuilt: these have never been
   part of one. */
export function renameName(data, key, from, to) {
  const spec = peopleListOf(key);
  const was = String(from || "").trim();
  const now = String(to || "").trim();
  if (!spec || !was || !now || was === now) return data;
  const same = (v) => String(v ?? "").trim().toLowerCase() === was.toLowerCase();
  const list = (data[spec.list] || []).map((n) => (same(n?.name ?? n) ? { ...(typeof n === "object" ? n : {}), name: now } : n));
  /* Merged rather than duplicated where the new spelling is already on
     the list, which is exactly what correcting a typo looks like. */
  const seen = new Set();
  const merged = list.filter((n) => {
    const k = String(n?.name ?? n ?? "").trim().toLowerCase();
    if (!k || seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  return {
    ...data,
    [spec.list]: merged,
    ads: (data.ads || []).map((a) => (same(a[spec.key]) ? { ...a, [spec.key]: now } : a)),
  };
}

/* THE SAME ANSWER, GIVEN ONCE, FOR EVERYTHING THAT WAS SELECTED.

   A week of work is one editor and eight films, and typing the name eight
   times is the spreadsheet again. Folded rather than written in one pass so
   that every ad still goes through fillCreative — the family rule, the ad
   keeping its own answer, and the name being left alone are all there, and
   a second implementation of them is a second set of them to get wrong. */
export function fillMany(data, adIds, patch) {
  return (adIds || []).reduce((out, id) => fillCreative(out, id, patch), data);
}

/* THE ONE THAT HARDLY EVER CHANGES, ALREADY ANSWERED.

   The editor is a different person most weeks; the agency is the same
   one for months at a time, and asking for it again on every row is a
   question whose answer is already written down two hundred times. So a
   new row starts on the last agency used — the one on the most recently
   registered ad that names one — and it is a default rather than a rule:
   it is sitting in the box, visible, and one click changes it.

   Read off the ads rather than off the list on Strategy, because the
   list is in the order somebody typed it and this is a question about
   what is being done now. */
export function lastUsedName(data, key) {
  let best = null;
  let when = null;
  (data?.ads || []).forEach((ad) => {
    const v = String(ad?.[key] || "").trim();
    if (!v) return;
    /* An ad with no createdAt predates the field entirely, so it loses to
       anything dated and wins only against nothing at all. */
    const at = ad.createdAt || "";
    if (when == null || at >= when) {
      best = v;
      when = at;
    }
  });
  return best;
}

export function makeBlankRow(data) {
  return {
    rid: uid("row"),
    ...onlyKind(null, false),
    persona: "",
    concept: "",
    format: "",
    mediaType: "V",
    description: "",
    primaryText: "",
    headline: "",
    ...blankCreative(),
    agency: lastUsedName(data, "agency") || "",
  };
}

export const ACTION_TYPES = [
  { id: "A", campaign: "New", adset: "New", label: "New campaign, new ad set, new ads", blurb: "Brand-new campaign, ad set and one or more ads." },
  { id: "B", campaign: "Existing", adset: "New", label: "Existing campaign, new ad set", blurb: "A new ad set (and its ads) inside a campaign you already run." },
  { id: "C", campaign: "Existing", adset: "Existing", label: "Existing ad set, new ads only", blurb: "Add one or more fresh ads to an ad set that is already live." },
  { id: "D", campaign: "From source", adset: "New / existing", label: "Duplicate winners into a Winner set", blurb: "Same creative, new ad numbers. Stays linked to the source ad." },
  { id: "E", campaign: "From source", adset: "New / existing", label: "Move losers into a Graveyard set", blurb: "Same mechanism as D, into a Graveyard ad set. The copies land inactive." },
  /* The third destination, and the only one that is not a verdict.

     D and E are both judgements — this creative earned more budget, this one
     is finished. An ad that Meta never served has earned neither, and until
     this existed the only way to clear it off the Moves screen was to bury
     it, which throws away a creative nobody has actually seen fail.

     So the copies land Not started rather than Inactive: a Graveyard copy is
     switched off because the decision is made, and a Retest copy is switched
     off because you have not made it yet. */
  { id: "F", campaign: "From source", adset: "New / existing", label: "Give starved ads a set of their own", blurb: "Same mechanism as D, into a Retest ad set with its own budget, so delivery cannot starve them again." },
];

// Central planner used by the UTM Builder — resolves campaign/ad set/ad numbers
// for every action type (A-E) from current data + form state.
export function computePlan({ data, actionType, campaignId, destCampaignId, adsetId, newCampaignDesc, newCampaignType, newAdSetDesc, newAdSetType, adSetMode, rows, sourceAdIds, websiteUrl, messaging = false, greetingText = "", splitCode = "", splitBase = "" }) {
  const counters = getCounters(data);
  let campaign = null;
  let adset = null;
  let isNewCampaign = false;
  let isNewAdSet = false;
  let sourceAds = [];

  if (actionType === "A") {
    isNewCampaign = true;
    campaign = mintCampaign(counters, newCampaignDesc, newCampaignType);
  } else if (isDuplicateAction(actionType)) {
    sourceAds = data.ads.filter((a) => sourceAdIds.includes(a.id));
    /* Where a NEW destination set is born.

       Following the source ad is the right default and was, for a while, the
       only behaviour — which quietly made a rule Meta does not have. An ad
       set lives in whatever campaign you build it in, and a Retest set
       collecting starved creatives is exactly the case where that campaign is
       deliberately not the one that starved them: the point of the move is a
       budget the old campaign was never going to give.

       It also silently decided the awkward case. Duplicating ads picked from
       two campaigns at once took the FIRST one and said nothing, so half the
       batch was filed under a campaign it had nothing to do with. An explicit
       choice is the only honest answer there, and destCampaignId is it.

       Only consulted for a new set. An existing set already belongs to a
       campaign, and that one wins — see the AD091 note below. */
    if (destCampaignId === NEW_CAMPAIGN) {
      /* A duplicate can start a campaign of its own. Without this the only
         campaigns on offer were the ones already running, so moving a batch
         of starved creatives somewhere genuinely new meant leaving the
         Builder, making the campaign through A, and coming back — and the
         numbers issued in between are exactly what the counter exists to
         stop anyone doing by hand. */
      isNewCampaign = true;
      campaign = mintCampaign(counters, newCampaignDesc, newCampaignType);
    } else {
      const chosen = destCampaignId ? data.campaigns.find((c) => c.id === destCampaignId) : null;
      const firstSrc = sourceAds[0];
      const srcCampaign = firstSrc ? data.campaigns.find((c) => c.id === firstSrc.campaignId) : null;
      const owner = chosen || srcCampaign;
      campaign = owner ? { id: owner.id, number: owner.number, name: owner.name, type: owner.type } : null;
    }
  } else {
    const sel = data.campaigns.find((c) => c.id === campaignId);
    campaign = sel ? { id: sel.id, number: sel.number, name: sel.name, type: sel.type } : null;
  }

  if (actionType === "A" || actionType === "B") {
    isNewAdSet = true;
    const num = padCode("AS", counters.lastAdSet + 1);
    adset = { number: num, name: `${num}_${sanitizeSegment(newAdSetDesc) || "NewAdSet"}`, type: newAdSetType };
  } else if (actionType === "C") {
    const sel = data.adsets.find((a) => a.id === adsetId);
    adset = sel ? { id: sel.id, number: sel.number, name: sel.name, type: sel.type } : null;
  } else if (isDuplicateAction(actionType)) {
    if (adSetMode === "existing") {
      /* An existing ad set already belongs to a campaign, so nothing above
         can have minted one — including a stale "new campaign" choice left
         behind by flipping this radio after picking it. */
      isNewCampaign = false;
      const sel = data.adsets.find((a) => a.id === adsetId);
      adset = sel ? { id: sel.id, number: sel.number, name: sel.name, type: sel.type } : null;
      /* An ad belongs to the campaign its AD SET belongs to — always. D and E
         take the campaign from the source ad, which is right when the copy
         lands in a new set under that campaign and wrong the moment it lands
         in an existing set belonging to a different one.

         It produced AD091: duplicated out of AS007 under C004 into AS011,
         which is a C005 set. The register filed it under C004 while it sat in
         a C005 ad set, and its URL went out reading
         utm_campaign=C004…&utm_term=AS011_Z01_Central… — a combination that
         cannot exist. Every campaign rollup that ad touched would have been
         wrong, in both directions at once. */
      if (sel) {
        const owner = data.campaigns.find((c) => c.id === sel.campaignId);
        if (owner) campaign = { id: owner.id, number: owner.number, name: owner.name, type: owner.type };
      }
    } else {
      isNewAdSet = true;
      const num = padCode("AS", counters.lastAdSet + 1);
      const label = DESTINATION_TYPE[actionType];
      const desc = sanitizeSegment(newAdSetDesc);
      adset = { number: num, name: `${num}_${label}${desc ? "_" + desc : ""}`, type: label };
    }
  }

  let ads = [];
  /* Where this batch sends people: the website, or a page test's link in
     front of two of them. One decision for the whole batch, because a split
     is a comparison of pages and a batch half in it would not be one.

     A code with no base to answer it is not a destination, so it falls back
     to the website rather than building an ad URL that goes nowhere. */
  const splitTo = splitCode ? splitLink(splitBase, splitCode) : "";
  const destination = splitTo || websiteUrl;
  const splitting = Boolean(splitTo);
  // See A NUMBER NOBODY IS USING IS THE NEXT NUMBER.
  const nextNum = adNumberIssuer(data);
  /* The highest testimonial version already issued, per media type, so
     videos run V1, V2… independently of images I1, I2…

     The HIGHEST, not the count. Counting rows was the first version and it
     drifted badly: a testimonial promoted into a Winner set or retired into
     a Graveyard keeps its own version — AD056 and its copy AD077 are both
     Testimonial|V5 — so every copy ever made added one to the tally without
     adding a version. With nine versions live in AS007 and eleven copies of
     them scattered across AS008 and AS010, the Builder was offering V21 for
     the tenth testimonial. */
  const highest = Object.fromEntries(AD_KINDS.map((k) => [k.segment, { V: 0, I: 0 }]));
  data.ads.forEach((a) => {
    const kind = adKind(a);
    if (!kind) return;
    const m = String(versionOf(a) || "").match(/^([VI])(\d+)$/i);
    if (!m) return;
    const media = m[1].toUpperCase();
    const n = parseInt(m[2], 10);
    if (n > highest[kind.segment][media]) highest[kind.segment][media] = n;
  });

  if (actionType === "A" || actionType === "B" || actionType === "C") {
    ads = rows.map((r) => {
      const adNumber = padCode("AD", nextNum());
      /* Each kind runs its own sequence, and each media type within it —
         so a Reels V1 can exist alongside a Testimonial V18 without either
         knowing about the other. Incremented as the batch is built, so ten
         reels added at once come out V1..V10 rather than ten copies of V1. */
      const kinds = kindFields(r);
      const kind = adKind(r);
      if (kind) {
        const media = r.mediaType === "I" ? "I" : "V";
        highest[kind.segment][media] += 1;
        kinds[kind.versionField] = media + highest[kind.segment][media];
      }
      const adName = campaign && adset ? buildAdName({
        adNumber, campaignNumber: campaign.number, adsetNumber: adset.number, ...kinds,
        persona: r.persona, concept: r.concept, format: r.format, mediaType: r.mediaType, description: r.description,
      }) : "";
      const utmContent = adName ? buildUtmContent(adName) : "";
      const utmUrl = messaging || !adName || !campaign || !adset ? "" : buildUtmUrl({ websiteUrl: destination, campaignName: campaign.name, campaignNumber: campaign.number, adsetName: adset.name, utmContent });
      const greeting = messaging ? buildGreeting({ template: greetingText, adNumber, adsetNumber: adset?.number }) : "";
      return { ...r, number: adNumber, ...kinds, adName, utmContent, utmUrl, greeting, channel: messaging ? MESSAGE_CHANNEL : null, splitCode: splitting && !messaging ? splitCode : "" };
    });
  } else if (isDuplicateAction(actionType)) {
    ads = sourceAds.map((src) => {
      const adNumber = padCode("AD", nextNum());
      // Carries the source's own ancestry forward, so a copy of a copy reads
      // D45|85 rather than losing the original.
      const duplicateOf = chainFrom(src);
      const adName = campaign && adset ? buildAdName({
        adNumber, campaignNumber: campaign.number, adsetNumber: adset.number, ...kindFields(src),
        persona: src.persona, concept: src.concept, format: src.format, mediaType: src.mediaType, description: src.description,
        duplicateOf,
      }) : "";
      const utmContent = adName ? buildUtmContent(adName) : "";
      const isMessage = messaging || src.channel === MESSAGE_CHANNEL;
      /* A copy keeps the page test the ad it came from was in, unless this
         batch names one of its own. Promoting a winner out of a split and
         forgetting to say so would otherwise take it out of the test — and
         its leads would stop carrying a page. */
      const code = splitting ? splitCode : src.splitCode || "";
      const to = code && !isMessage ? splitLink(splitBaseOf(src.utmUrl) || splitBase, code) || destination : destination;
      const utmUrl = isMessage || !adName || !campaign || !adset ? "" : buildUtmUrl({ websiteUrl: to, campaignName: campaign.name, campaignNumber: campaign.number, adsetName: adset.name, utmContent });
      const greeting = isMessage ? buildGreeting({ template: greetingText || src.greeting, adNumber, adsetNumber: adset?.number }) : "";
      return {
        channel: isMessage ? MESSAGE_CHANNEL : null,
        greeting,
        sourceAdId: src.id, creativeId: src.creativeId, duplicateOf, number: adNumber, ...kindFields(src),
        persona: src.persona, concept: src.concept, format: src.format, mediaType: src.mediaType, description: src.description,
        primaryText: src.primaryText, headline: src.headline, ...creativeFrom(src), ...scriptFrom(src),
        adName, utmContent, utmUrl, splitCode: isMessage ? "" : code,
      };
    });
  }

  return { campaign, adset, ads, isNewCampaign, isNewAdSet, valid: !!(campaign && adset && ads.length > 0) };
}

/* -------------------------------------------------------------------------
   Re-deriving ads after a campaign or ad set is renamed / renumbered

   A rename changes utm_campaign and utm_term for every ad underneath it, and
   a renumber changes their names too. Both are recomputed here — except for a
   name that was set by hand: if the stored name is not what the convention
   would have generated (AD067_R2_V, AD011_RT_General_Wide), it is left
   exactly as it is, because that string is what is live in Meta.
   ------------------------------------------------------------------------- */

export function refreshAds(nextData, prevData) {
  const prevCamp = Object.fromEntries((prevData?.campaigns || []).map((c) => [c.id, c]));
  const prevSet = Object.fromEntries((prevData?.adsets || []).map((a) => [a.id, a]));
  const camp = Object.fromEntries(nextData.campaigns.map((c) => [c.id, c]));
  const set = Object.fromEntries(nextData.adsets.map((a) => [a.id, a]));

  return nextData.ads.map((ad) => {
    const c = camp[ad.campaignId];
    const s = set[ad.adsetId];
    if (!c || !s) return ad;
    const pc = prevCamp[ad.campaignId] || c;
    const ps = prevSet[ad.adsetId] || s;

    const fields = {
      /* Every kind, not only the testimonial. With the reels flag left out, a
         reel's name no longer matched what the convention would build from
         these fields, so it was taken for a hand-written name and never
         renamed along with its campaign or set. */
      ...kindFields(ad),
      persona: ad.persona,
      concept: ad.concept,
      format: ad.format,
      mediaType: ad.mediaType,
      description: ad.description,
      duplicateOf: ad.duplicateOf?.length ? ad.duplicateOf : parseDupChain(ad.adName),
    };
    const wasGenerated =
      ad.adName === buildAdName({ adNumber: ad.number, campaignNumber: pc.number, adsetNumber: ps.number, ...fields });
    const adName = wasGenerated
      ? buildAdName({ adNumber: ad.number, campaignNumber: c.number, adsetNumber: s.number, ...fields })
      : ad.adName;
    const utmContent = buildUtmContent(adName);
    return {
      ...ad,
      adName,
      utmContent,
      utmUrl: buildUtmUrl({
        websiteUrl: adDestination(ad, nextData.settings || {}),
        metaIds: nextData.settings?.metaIds !== false,
        campaignName: c.name,
        campaignNumber: c.number,
        adsetName: s.name,
        utmContent,
      }),
    };
  });
}

/* -------------------------------------------------------------------------
   Roll-ups for the campaign and ad set views
   ------------------------------------------------------------------------- */

export function statusBreakdown(ads) {
  const out = Object.fromEntries(STATUSES.map((s) => [s, 0]));
  ads.forEach((a) => {
    out[a.status] = (out[a.status] || 0) + 1;
  });
  return out;
}

export function adRangeLabel(ads, adset) {
  if (ads.length) {
    const nums = ads.map((a) => numPart(a.number)).sort((x, y) => x - y);
    return nums.length > 1 ? `${padCode("AD", nums[0])}–${padCode("AD", nums[nums.length - 1])}` : padCode("AD", nums[0]);
  }
  if (adset?.historicalAdRange) return `${adset.historicalAdRange.start}–${adset.historicalAdRange.end}`;
  return "—";
}

/* -------------------------------------------------------------------------
   Number sequence

   Every ad number from AD001 to the current max, marked as: an ad logged
   here, a number covered by a legacy historicalAdRange, or a gap. This is the
   "where are we up to" view — gaps are real (numbers burned outside the app)
   and worth seeing.
   ------------------------------------------------------------------------- */

/* ==========================================================================
   THE NUMBER IS AT THE FRONT — UNTIL SOMETHING IS PUT IN FRONT OF IT

   Everything joins on the code at the start of the name, and for an ad
   built here that is where it is. Two things write in front of it:

     Test - AD155|C004|AS006|V      Meta, starting an A/B test
     |X|Cancel|X|AD066|C004|…       the marker put on a cancelled ad

   Anchored at the start, neither matched, so those ads did not exist as
   far as this app was concerned: no spend, no status, no delivery. AD155
   read Inactive on every screen while Meta was running it and spending
   ₹5,565 on it, because the copy the app could see was the paused one.

   So the front is tried first and nothing about a well-formed name
   changes; failing that, the first code anywhere in the string wins.

   TWO DIGITS, AND NO SPACE AFTER THE LETTERS. This account still runs ads
   named "MHSXTFS AD 2 | Stop Scrollig" and "MHS VSL - Diabetes Ad [12/06]"
   from before the convention. Reading AD002 out of the first would attach
   a stranger's spend to a real ad, which is worse than not matching at
   all — so the digits must follow the letters immediately and there must
   be at least two of them, which is what the convention writes and what
   those older names never do.
   ========================================================================== */

function codeIn(value, atFront, anywhere) {
  const s = String(value || "").trim();
  const head = s.match(atFront);
  if (head) return head[1].toUpperCase();
  const found = s.match(anywhere);
  return found ? found[0].toUpperCase() : null;
}

export function adNumberOf(utmContent) {
  return codeIn(utmContent, /^(AD\d+)/i, /AD\d{2,}/i);
}

/* Ad set names differ between systems — AS011_Z01_Central_Premium in a UTM,
   "AS011 | Z01 | Central Premium" in Ads Manager. The number in front is the
   part that never changes, so that is what everything joins on.

   STILL ONLY AT THE FRONT, unlike the ad above. Nothing writes in front of
   an ad set name — of the 358 spend rows whose set this could not place,
   not one carries an AS code anywhere. And an ad's name has its set code
   inside it by design, so reading a set out of anywhere in a string would
   quietly answer for an ad name handed to it by mistake. */
export function adsetNumberOf(name) {
  const m = String(name || "").trim().match(/^(AS\d+)/i);
  return m ? m[1].toUpperCase() : null;
}

export function numberSequence(data) {
  const counters = getCounters(data);
  const used = new Map();
  data.ads.forEach((a) => used.set(numPart(a.number), { kind: "ad", ad: a }));
  data.adsets.forEach((as) => {
    if (!as.historicalAdRange) return;
    const from = numPart(as.historicalAdRange.start);
    const to = numPart(as.historicalAdRange.end);
    for (let n = from; n <= to; n += 1) {
      if (!used.has(n)) used.set(n, { kind: "legacy", adset: as });
    }
  });
  /* A hole the next ad will actually be given, as against one that is
     missing because Meta got there first — see A NUMBER NOBODY IS USING
     IS THE NEXT NUMBER. */
  const free = new Set(freeAdNumbers(data));
  const cells = [];
  for (let n = 1; n <= counters.lastAd; n += 1) {
    cells.push({ n, code: padCode("AD", n), ...(used.get(n) || { kind: free.has(n) ? "free" : "gap" }) });
  }
  return {
    cells,
    next: nextAdNumber(data),
    logged: data.ads.length,
    legacy: cells.filter((c) => c.kind === "legacy").length,
    gaps: cells.filter((c) => c.kind === "gap").length,
    free: cells.filter((c) => c.kind === "free").length,
  };
}

/* -------------------------------------------------------------------------
   Master sheet rollup
   ------------------------------------------------------------------------- */

export function masterSheetRows(data) {
  return data.adsets.map((as) => {
    const campaign = data.campaigns.find((c) => c.id === as.campaignId);
    const liveAds = data.ads.filter((a) => a.adsetId === as.id);
    let adsDisplay;
    let adsCount = liveAds.length;
    if (liveAds.length) {
      const nums = liveAds.map((a) => numPart(a.number)).sort((x, y) => x - y);
      adsDisplay = nums.length > 1 ? `${padCode("AD", nums[0])}–${padCode("AD", nums[nums.length - 1])}` : padCode("AD", nums[0]);
    } else if (as.historicalAdRange) {
      adsDisplay = `${as.historicalAdRange.start}–${as.historicalAdRange.end}`;
      adsCount = numPart(as.historicalAdRange.end) - numPart(as.historicalAdRange.start) + 1;
    } else {
      adsDisplay = "—";
      adsCount = 0;
    }
    return {
      id: as.id,
      campaignNumber: campaign?.number || "—",
      campaignName: campaign?.name || "—",
      adsetNumber: as.number,
      adsetName: as.name,
      type: as.type,
      adsDisplay,
      adsCount,
      isHistorical: !liveAds.length && !!as.historicalAdRange,
    };
  });
}

/* -------------------------------------------------------------------------
   Normalisation — makes any loaded or imported blob safe to render
   ------------------------------------------------------------------------- */

/* Statuses that used to exist and no longer do, mapped to what they became.
   A register or backup written before a rename opens without strays:
   "Unknown" became "Not started", "Graveyard" became a property of the ad set
   rather than of the ad, and "Paused" became "Inactive".

   These entries stay here permanently. The register in Postgres still holds
   the old word on every ad saved before today, and a JSON backup exported
   last month may be imported next year. */
const RETIRED_STATUS = { Unknown: NEW_AD_STATUS, Graveyard: "Inactive", Paused: "Inactive" };

function migrateStatus(ad) {
  if (!ad.status) return { ...ad, status: NEW_AD_STATUS };
  const next = RETIRED_STATUS[ad.status];
  return next ? { ...ad, status: next } : ad;
}

function mergeSettings(base, raw) {
  const merged = { ...base, ...(raw || {}) };
  const t = (raw && raw.ticker) || {};
  merged.ticker = {
    ...base.ticker,
    ...t,
    lanes: { ...base.ticker.lanes, ...(t.lanes || {}) },
    fields: { ...base.ticker.fields, ...(t.fields || {}) },
  };
  const b = (raw && raw.board) || {};
  merged.board = { ...base.board, ...b, cards: Array.isArray(b.cards) ? b.cards : [] };
  return merged;
}

/* WHICH EDIT OF THE REGISTER THIS IS.

   The register is saved whole: every edit sends the entire document and
   the server writes it over whatever was there. Two tabs open on it is
   therefore two people writing the same page, and the slower one wins —
   a tab loaded this morning saves a stray toggle this evening and every
   ad built in between is gone, with nothing said. It happened: AD011 and
   AD022 were built here, named correctly, created in Meta, and were not
   in the register an hour later, while their numbers still showed as
   free.

   So each saved copy carries the number of the edit it is. A tab sends
   back the number it loaded, and the server refuses a write whose number
   is not the current one. Losing one edit loudly is worth any number of
   ads lost quietly. */
const revOf = (raw) => (Number.isInteger(raw?.rev) && raw.rev >= 0 ? raw.rev : 0);

export function normalizeData(raw) {
  const base = seedData();
  if (!raw || typeof raw !== "object") return { ...base, rev: 0 };
  return {
    rev: revOf(raw),
    campaigns: Array.isArray(raw.campaigns) ? raw.campaigns : base.campaigns,
    adsets: Array.isArray(raw.adsets) ? raw.adsets : base.adsets,
    // Retired statuses are migrated on load, so an older backup opens without
    // strays: "Unknown" became "Not started", and "Graveyard" became a
    // property of the ad set rather than of the ad.
    ads: Array.isArray(raw.ads) ? raw.ads.map(migrateStatus) : [],
    /* THE SHAPE OF THE FUNNEL — see lib/ladderconfig.js. Kept verbatim when
       it is there and left out when it is not, because normalizeLadder is
       what turns absence into the standard six and there is only one place
       that should know what the standard six are. */
    ...(raw.ladder && typeof raw.ladder === "object" ? { ladder: raw.ladder } : {}),
    // The Image funnel's steps, kept the same way — see lib/ladderfunnels.js.
    ...(raw.imageLadder && typeof raw.imageLadder === "object" ? { imageLadder: raw.imageLadder } : {}),
    personas: Array.isArray(raw.personas) && raw.personas.length ? raw.personas : base.personas,
    concepts: Array.isArray(raw.concepts) && raw.concepts.length ? raw.concepts : base.concepts,
    formats: Array.isArray(raw.formats) && raw.formats.length ? raw.formats : base.formats,
    /* Not defaulted to the seed when empty, unlike the code lists: empty
       is the honest state of these until somebody says a name, and an
       older register that predates them opens with nothing in them. */
    editors: Array.isArray(raw.editors) ? raw.editors : [],
    agencies: Array.isArray(raw.agencies) ? raw.agencies : [],
    ideas: Array.isArray(raw.ideas) ? raw.ideas : [],
    // Decisions on the Moves screen — keyed by ad id, so an ad you have looked
    // at and chosen to leave alone stops being suggested every week.
    decisions: raw.decisions && typeof raw.decisions === "object" ? raw.decisions : {},
    // The ladder’s own reading of the account: which set is Testing, which is
    // a Winner set, and which rung each one stands on.
    ladderSets: raw.ladderSets && typeof raw.ladderSets === "object" ? raw.ladderSets : {},
    /* The page tests. Normalized rather than kept verbatim because a code is
       live in an ad URL the moment it is saved: a split with no code, or a
       second one claiming a code already taken, would be a click that cannot
       be answered. See lib/splits.js normalizeSplits. */
    splits: normalizeSplits(raw.splits),
    // Hand corrections to the gender read off a lead's first name, keyed by that name.
    nameGenders: raw.nameGenders && typeof raw.nameGenders === "object" ? raw.nameGenders : {},
    // The budget plan on Strategy: the target, the step cap, held sets, budgets and phases.
    budgetPlan: raw.budgetPlan && typeof raw.budgetPlan === "object" ? raw.budgetPlan : null,
    /* Nested one level for the ticker, because a shallow spread would let a
       register saved before a new ticker option existed drop that option's
       default and render the band with it undefined. */
    settings: mergeSettings(base.settings, raw.settings),
  };
}

/* ==========================================================================
   INTEGRITY

   The register is the thing every number in this app is computed from, so a
   quiet inconsistency in it does not stay quiet — it becomes a wrong CPL, a
   wrong campaign total, a wrong recommendation, and a decision made on all
   three. These are the invariants that have to hold, checked in one place
   and asserted by the test suite.

   Written after three of them turned out to be broken at once: an ad filed
   in the set it was built in rather than the one it lives in, an ad set
   filed under the wrong campaign since the seed data, and a Builder path
   that could put an ad under one campaign and its ad set under another.
   ========================================================================== */

export function auditData(data) {
  const problems = [];
  const sets = new Map(data.adsets.map((s) => [s.id, s]));
  const camps = new Map(data.campaigns.map((c) => [c.id, c]));
  const say = (kind, ref, detail) => problems.push({ kind, ref, detail });

  data.ads.forEach((ad) => {
    if (!sets.has(ad.adsetId)) say("orphan-ad", ad.number, "points at an ad set that does not exist");
    if (!camps.has(ad.campaignId)) say("orphan-ad", ad.number, "points at a campaign that does not exist");

    // The one that produced a URL claiming C004 while sitting in a C005 set.
    const set = sets.get(ad.adsetId);
    if (set && set.campaignId !== ad.campaignId) {
      say(
        "crossed-campaign",
        ad.number,
        `filed under ${camps.get(ad.campaignId)?.number || "?"} but ${set.number} belongs to ${camps.get(set.campaignId)?.number || "?"}`
      );
    }

    // The name records where an ad was BUILT; placement records where it
    // lives now. They may differ — an ad moved to the Graveyard keeps its
    // old name in Meta — so this is reported, never corrected automatically.
    const named = adsetNumberOf(String(ad.adName || "").split("|")[2] || "");
    if (named && set && named !== set.number) {
      say("name-vs-placement", ad.number, `name says ${named}, filed in ${set.number}`);
    }
  });

  data.adsets.forEach((s) => {
    if (!camps.has(s.campaignId)) say("orphan-adset", s.number, "points at a campaign that does not exist");
  });

  const dupeAds = data.ads.map((a) => a.number).filter((n, i, all) => all.indexOf(n) !== i);
  [...new Set(dupeAds)].forEach((n) => say("duplicate-number", n, "more than one ad carries this number"));

  return problems;
}

/* Where an ad really ran, according to the leads themselves. utm_term carries
   the ad set name at click time, so it outranks both the register and the ad's
   own name — it is the only record written by the ad actually serving. */
export function placementFromLeads(rows) {
  const byAd = new Map();
  rows.forEach((r) => {
    if (!r.adNumber) return;
    const set = adsetNumberOf(r.utmTerm);
    if (!set) return;
    if (!byAd.has(r.adNumber)) byAd.set(r.adNumber, new Map());
    const counts = byAd.get(r.adNumber);
    counts.set(set, (counts.get(set) || 0) + 1);
  });
  const out = new Map();
  byAd.forEach((counts, adNumber) => {
    const [top] = [...counts.entries()].sort((a, b) => b[1] - a[1]);
    out.set(adNumber, { adset: top[0], leads: top[1], split: counts.size > 1 });
  });
  return out;
}

/* Where a duplicate should land by default.

   Actions D, E and F move ads into a Winner, a Graveyard or a Retest set,
   and an account that has been running a while already has one — this one
   has AS008 and AS010, both under C004. Defaulting to "new" makes a second
   Graveyard on the first click, which is how AS012_Graveyard appeared
   alongside AS008: the ad set exists twice, the spend splits across both,
   and every rollup that groups by set is quietly wrong afterwards.

   The set in the SAME campaign as the ads being moved wins, because an ad set
   belongs to exactly one campaign and moving an ad across campaigns is a
   different decision from retiring it. Only when there is genuinely no such
   set does a new one get minted. */
/* WHICH SET A MOVE IS ACTUALLY GOING TO.

   The type alone cannot answer it once there is more than one set of a
   kind. AS012 and AS013 are both Retest sets; the ladder sends an ad to
   L2 · Retest, which is AS013, and this handed back AS012 every time —
   the first Retest set in the register — so every L2 move had to be
   corrected by hand in the dropdown, and one forgotten correction puts
   the ad in the step it was being moved OUT of.

   The ladder knows the rung, so the rung is asked first: the set standing
   on it, if one does. The type is the fallback, for a move made from a
   screen that has no rung in mind — Moves asks for a Graveyard, not for
   L1 · Graveyard. */
/* AND IN THE SAME FUNNEL. Videos and images climb ladders of their own (see
   lib/ladderfunnels.js), so a video moved to the Graveyard goes to the Video
   funnel's Graveyard set, never the Image one — whichever came first on the
   register. A set placed on the step by hand is taken whatever its type,
   because placing it there is what said what it is for. */
export function suggestedTargetAdset(data, actionType, sourceAds = [], toRung = null) {
  const want = DESTINATION_TYPE[actionType] || null;
  if (!want) return null;
  const bySet = new Map(data.adsets.map((s) => [s.id, s]));
  const fromSet = sourceAds.map((a) => bySet.get(a.adsetId)).find(Boolean) || null;
  const funnel = fromSet ? funnelOfSet(fromSet, data) : null;
  const sameFunnel = (s) => !funnel || funnelOfSet(s, data) === funnel;
  const campaigns = new Set(sourceAds.map((a) => a.campaignId));
  if (toRung) {
    const onTheRung = data.adsets.filter((s) => data.ladderSets?.[s.id]?.rung === toRung && sameFunnel(s));
    if (onTheRung.length) return onTheRung.find((s) => campaigns.has(s.campaignId)) || onTheRung[0];
  }
  /* Only this funnel's sets. A funnel with no set of the kind yet gets none
     back — the Builder then makes a new one — rather than the other
     funnel's, which is exactly the mix-up two funnels exist to stop. */
  const candidates = data.adsets.filter((s) => s.type === want && sameFunnel(s));
  if (!candidates.length) return null;
  return candidates.find((s) => campaigns.has(s.campaignId)) || candidates[0];
}
