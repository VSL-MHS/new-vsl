/* ==========================================================================
   THE CREATIVE TRACKER — where has this ad been?

   Type an ad number and get the whole life of its creative: the ad it was first
   made as, every copy taken from it, which ad set each copy went into, and what
   that set is (Testing, Winner, Graveyard or Retest). A creative is not one ad —
   it is the film, copied from set to set as the Playbook moves it — so the
   answer is a family tree, not a single row.

   Nothing here is new data. It reads the same three things the rest of the
   app already reads: which ads are the same creative (creativeFamilies), which
   ad each copy came from (sourceOf), and which lane a set is in (assignmentOf).
   ========================================================================== */

import { assignmentOf, sourceOf } from "./ladder.js";
import { creativeFamilies, familyOf } from "./creatives.js";
import { createdOf } from "./moves.js";

const upper = (v) => String(v || "").trim().toUpperCase();

/* "109", "ad109", "AD 109", "AD-109" all mean AD109. Numbers are padded to
   three digits the way the register issues them. */
export function normaliseNumber(raw) {
  const digits = String(raw || "").replace(/\D/g, "");
  if (!digits) return "";
  return `AD${digits.padStart(3, "0")}`;
}

export const LANE_LABEL = { test: "Testing", winner: "Winner", graveyard: "Graveyard", retest: "Retest" };

/* What happened to the creative on this hop, in words, from where it was to
   where it is now. */
function howIt(fromRole, toRole, sameSet) {
  if (!fromRole) return "";
  if (sameSet) return "copied within the same ad set";
  if (toRole === "winner") return fromRole === "graveyard" || fromRole === "retest" ? "rescued into a Winner set" : "promoted to a Winner set";
  if (toRole === "graveyard") return "retired to a Graveyard set";
  if (toRole === "retest") return "sent to a Retest set";
  if (toRole === "test") return "copied into a Testing set";
  return "copied";
}

export function trackCreative(rawNumber, { data, assign = {}, ladder = null, adFacts = null, whole = null } = {}) {
  const number = normaliseNumber(rawNumber);
  if (!number) return { state: "empty" };
  const ads = data?.ads || [];
  const ad = ads.find((a) => upper(a.number) === number);
  if (!ad) return { state: "missing", number };

  const family = familyOf(creativeFamilies(data), number);
  const members = family?.ads?.length ? family.ads : [ad];
  const ids = new Set(members.map((a) => a.id));

  const byId = new Map(ads.map((a) => [a.id, a]));
  const byNumber = new Map(ads.map((a) => [upper(a.number), a]));
  const bySet = new Map((data?.adsets || []).map((s) => [s.id, s]));
  const byCampaign = new Map((data?.campaigns || []).map((c) => [c.id, c]));

  const parentOf = (a) => {
    const p = sourceOf(a, byId, byNumber);
    return p && ids.has(p.id) ? p : null;
  };
  const bornOf = (a) => createdOf(a, adFacts) || "";
  const order = (a, b) => (bornOf(a) || "9999").localeCompare(bornOf(b) || "9999") || upper(a.number).localeCompare(upper(b.number));

  const kids = new Map(members.map((m) => [m.id, []]));
  const roots = [];
  members.forEach((m) => {
    const p = parentOf(m);
    if (p) kids.get(p.id).push(m);
    else roots.push(m);
  });
  roots.sort(order);
  kids.forEach((list) => list.sort(order));

  const standing = (a) => {
    const set = bySet.get(a.adsetId) || null;
    const place = assignmentOf(set, assign, ladder);
    return { set, role: place.role, level: place.level, off: !!place.off };
  };

  const nodes = [];
  const seen = new Set();
  const walk = (a, depth, from) => {
    if (seen.has(a.id)) return;
    seen.add(a.id);
    const at = standing(a);
    const lead = whole?.leads?.byAd?.get(a.id);
    const money = whole?.spend?.byAd?.get(a.id);
    nodes.push({
      ad: a,
      depth,
      from: from ? from.ad : null,
      how: from ? howIt(from.role, at.role, from.set?.id === at.set?.id) : "",
      set: at.set,
      campaign: at.set ? byCampaign.get(at.set.campaignId) || null : null,
      role: at.role,
      level: at.level,
      laneLabel: at.role ? `${LANE_LABEL[at.role]}${at.level && at.level > 1 ? ` L${at.level}` : ""}` : "Off the ladder",
      status: a.status || "",
      live: a.status === "Active",
      created: bornOf(a),
      spend: money?.spend || 0,
      leads: lead?.leads || 0,
      paid: lead?.paid || 0,
      sales: lead?.converted || 0,
      searched: a.id === ad.id,
    });
    (kids.get(a.id) || []).forEach((k) => walk(k, depth + 1, { ad: a, role: at.role, set: at.set }));
  };
  roots.forEach((r) => walk(r, 0, null));
  // Anything the links did not reach (a loop in the register) is still listed.
  members.filter((m) => !seen.has(m.id)).sort(order).forEach((m) => walk(m, 0, null));

  return {
    state: "ok",
    number,
    ad,
    nodes,
    ads: nodes.length,
    live: nodes.filter((n) => n.live).length,
    sets: new Set(nodes.map((n) => n.set?.id).filter(Boolean)).size,
    spend: nodes.reduce((n, x) => n + x.spend, 0),
    sales: nodes.reduce((n, x) => n + x.sales, 0),
  };
}
