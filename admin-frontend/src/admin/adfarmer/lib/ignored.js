/* ==========================================================================
   IGNORED ADS — the ones that were never this register's business.

   The Meta sync reads the whole ad account, and the account runs more than
   the VSL funnel: hiring campaigns for a video editor and a health coach, a
   local-radius test, whatever else gets tried. None of it belongs to the
   register, so none of it has a row — and the app was doing the honest thing
   by saying so, over and over, in a warning that could be dismissed and came
   straight back the next time the list changed.

   Which is right for an ad that has gone missing, and wrong for one that was
   never meant to be there. Those are two different facts and the app could
   only express one of them. This is the second: a list of keys the register
   has looked at and decided are not its own.

   IGNORING TAKES THE MONEY OUT TOO

   Not just the warning. A hiring campaign's spend sitting in the total is
   the more expensive half of the problem — it makes CPL and ROAS read worse
   than the funnel is actually doing, because the money is counted and the
   leads it bought were never trying to be VSL leads. So an ignored row is
   dropped before aggregation rather than hidden after it, and the screen
   says how much was set aside so the figure is never quietly smaller than
   it looks.

   IT ONLY EVER APPLIES TO ROWS THAT DO NOT JOIN

   A key is only ignorable while nothing in the register answers to it. Put
   that ad in the library tomorrow and it rejoins on its own, whatever the
   list still says — so this can hide an unknown, never a real ad.
   ========================================================================== */

const upper = (v) => String(v ?? "").toUpperCase();

export function ignoredList(data) {
  const raw = data?.settings?.ignoredAds;
  return Array.isArray(raw) ? raw.map((k) => String(k)).filter(Boolean) : [];
}

/* The keys below have to match the ones aggregate() and aggregateSpend()
   file a miss under, or ignoring a chip would tick nothing off the warning
   it came from. They are duplicated deliberately rather than exported from
   there: the aggregators build them mid-loop from local maps, and threading
   a predicate through both of them to save nine lines would put the ignore
   rule inside the thing it is meant to sit in front of. */
export function makeIgnore(data) {
  const keys = new Set(ignoredList(data));
  const ads = new Set((data?.ads || []).map((a) => upper(a.number)));
  const adsets = new Set((data?.adsets || []).map((s) => upper(s.number)));

  const leadKey = (row) => {
    if (row.adNumber && ads.has(upper(row.adNumber))) return null;
    return row.adNumber || row.utmContent || "(no utm_content)";
  };

  const spendKey = (row) => {
    if (row.adNumber) return ads.has(upper(row.adNumber)) ? null : row.adNumber;
    if (row.adsetNumber) return adsets.has(upper(row.adsetNumber)) ? null : row.adsetNumber;
    return row.adsetName || row.adName || "(unnamed)";
  };

  const dropped = (key) => key != null && keys.has(key);

  return {
    keys,
    any: keys.size > 0,
    leadKey,
    spendKey,
    keepLead: (row) => !dropped(leadKey(row)),
    keepSpend: (row) => !dropped(spendKey(row)),
  };
}

/* What ignoring is costing you to not see. Shown next to the totals, because
   a number that silently excludes things is worse than one that includes
   the wrong things — at least the second kind can be argued with. */
export function ignoredTally(leadRows, spendRows, data) {
  const ig = makeIgnore(data);
  if (!ig.any) return { leads: 0, spend: 0, keys: [] };

  let leads = 0;
  let spend = 0;
  const seen = new Set();

  (leadRows || []).forEach((row) => {
    const key = ig.leadKey(row);
    if (key == null || !ig.keys.has(key)) return;
    leads += 1;
    seen.add(key);
  });

  (spendRows || []).forEach((row) => {
    const key = ig.spendKey(row);
    if (key == null || !ig.keys.has(key)) return;
    spend += Number(row.spend) || 0;
    seen.add(key);
  });

  return { leads, spend, keys: [...seen].sort() };
}

export function addIgnored(data, key) {
  const next = new Set(ignoredList(data));
  next.add(String(key));
  return { ...data, settings: { ...data.settings, ignoredAds: [...next].sort() } };
}

export function removeIgnored(data, key) {
  const next = ignoredList(data).filter((k) => k !== String(key));
  return { ...data, settings: { ...data.settings, ignoredAds: next } };
}
