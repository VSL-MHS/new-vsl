/* ==========================================================================
   FUNNELS — each one its own account

   A second funnel is not a filter on the first. It runs from a different ad
   account, sells at its own price, fills its own leads tab and has its own
   ads, so it is kept exactly as a separate account would be: its own ads
   register and numbering, its own leads, spend, programme sales, settings
   and chat log. Nothing is shared with the main funnel, and nothing is ever
   added together with it.

   HOW THAT IS KEPT TRUE

   Every document the app stores has a key — library, leads, spend,
   conversions, chats. The main funnel keeps the keys it has always had; any
   other funnel's documents live under `<key>@<funnel id>`. The server picks
   the key from the funnel a request names, and the browser names one funnel
   for the whole of a visit: switching funnels reloads the app, so nothing
   from one is ever still in memory when another is on screen.

   The list of funnels itself is the one thing kept once, above them all.
   ========================================================================== */

export const MAIN = "main";

// Colours a funnel can wear on the bar, so it is never unclear which account is open.
export const FUNNEL_COLOURS = ["#2f49d1", "#1b7a4b", "#b4512d", "#7a3fb0", "#b8871a", "#0f7f86"];

const ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
const HEX = /^#[0-9a-f]{6}$/i;

export const isFunnelId = (id) => ID.test(String(id || ""));

// Where one funnel's copy of a document is stored.
export const docKey = (base, funnel) => (!funnel || funnel === MAIN ? base : `${base}@${funnel}`);

// The same request, addressed to a funnel. The main funnel needs no address.
export const funnelQuery = (url, funnel) =>
  !funnel || funnel === MAIN ? url : `${url}${url.includes("?") ? "&" : "?"}funnel=${encodeURIComponent(funnel)}`;

// How a funnel's own token is named on the host: example-50 → META_ACCESS_TOKEN_EXAMPLE_50.
export const envSuffix = (id) => String(id || "").toUpperCase().replace(/[^A-Z0-9]/g, "_");

const accountOf = (v) =>
  String(v || "")
    .trim()
    .replace(/^act_/i, "")
    .replace(/\D/g, "");

/* The list as stored, cleaned: the main funnel always first and always
   there, every other funnel with a valid id and only once. */
export function normalizeFunnels(raw) {
  const list = Array.isArray(raw?.funnels) ? raw.funnels : [];
  const main = list.find((f) => f?.id === MAIN) || {};
  const out = [
    {
      id: MAIN,
      name: String(main.name || "").trim() || "Main funnel",
      colour: HEX.test(main.colour || "") ? main.colour : FUNNEL_COLOURS[0],
    },
  ];
  const seen = new Set([MAIN]);
  list.forEach((f) => {
    if (!f || !isFunnelId(f.id) || seen.has(f.id)) return;
    seen.add(f.id);
    out.push({
      id: f.id,
      name: String(f.name || "").trim() || f.id,
      colour: HEX.test(f.colour || "") ? f.colour : FUNNEL_COLOURS[out.length % FUNNEL_COLOURS.length],
      adAccountId: accountOf(f.adAccountId),
    });
  });
  return { funnels: out };
}

export function newFunnelId(name, taken = []) {
  const base =
    String(name || "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 32) || "funnel";
  const start = base === MAIN ? "funnel" : base;
  const used = new Set(taken);
  let id = start;
  for (let n = 2; used.has(id); n += 1) id = `${start}-${n}`;
  return id;
}

/* A new funnel's register: an empty account. No campaigns, sets, ads, ideas
   or decisions, so its numbering starts again at C001, AS001 and AD001 —
   its ads live in a different ad account, where those numbers are free. The
   naming vocabulary and the settings' defaults come with it. */
export function emptyRegister(seed) {
  return {
    ...seed,
    campaigns: [],
    adsets: [],
    ads: [],
    ideas: [],
    decisions: {},
    budgetPlan: null,
    settings: { ...seed.settings, adNumberFloor: "" },
  };
}
