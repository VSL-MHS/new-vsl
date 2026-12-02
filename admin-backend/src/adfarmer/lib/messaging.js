/* ==========================================================================
   MESSAGING ADS — the ones whose result is a conversation

   A click-to-WhatsApp ad has no landing page and no ₹199 checkout. Nobody
   opts in, so it can never take a lead, and measured on leads it is the
   worst ad in the account for ever: no opt-ins, no CPL, bottom of every
   list, dragging the averages with it.

   It is not a bad ad. It is a different ad, with a different result — a
   conversation — and after that a reschedule or a programme sale that
   happens in WhatsApp days later, for somebody who paid their ₹199 long
   ago. So they are marked, kept out of the lead-based judgements, and
   judged on what they are for.

   WHAT MARKS ONE. Meta says so: an ad set optimising for CONVERSATIONS, or
   pointed at WhatsApp, Messenger or Instagram Direct. That covers a
   retargeting set built from a no-show list and a cold set sending
   strangers to WhatsApp alike — it is about where the ad sends people, not
   about who it is shown to. An ad can also be marked by hand
   (`ad.channel = "message"`) for an account whose Meta read is older than
   this field.
   ========================================================================== */

export const MESSAGE_CHANNEL = "message";

// What Meta calls the places a messaging ad sends people.
const MESSAGE_DESTINATIONS = new Set(["WHATSAPP", "MESSENGER", "INSTAGRAM_DIRECT", "MESSAGING_APPS"]);
const MESSAGE_GOALS = new Set(["CONVERSATIONS", "MESSAGING_PURCHASE_CONVERSION", "MESSAGING_APPOINTMENT_CONVERSION"]);

// One ad set's facts, as the Meta sync files them (see budgetsFrom in server/meta.js).
export function isMessagingSet(fact) {
  if (!fact) return false;
  return MESSAGE_DESTINATIONS.has(String(fact.destination || "").toUpperCase()) || MESSAGE_GOALS.has(String(fact.goal || "").toUpperCase());
}

/* Every ad set number Meta says is a messaging one, plus any marked by hand
   on the set itself. */
export function messagingSets(data, adsetFacts) {
  const out = new Set();
  Object.entries(adsetFacts || {}).forEach(([number, fact]) => {
    if (isMessagingSet(fact)) out.add(String(number).toUpperCase());
  });
  (data?.adsets || []).forEach((s) => {
    if (s.channel === MESSAGE_CHANNEL) out.add(String(s.number).toUpperCase());
  });
  return out;
}

/*
  Whether one ad is a messaging ad: marked on the ad, marked on its set, or
  Meta saying so about the set it runs in.
*/
export function isMessagingAd(ad, data, adsetFacts, sets = messagingSets(data, adsetFacts)) {
  if (!ad) return false;
  if (ad.channel === MESSAGE_CHANNEL) return true;
  const set = (data?.adsets || []).find((s) => s.id === ad.adsetId);
  return set ? sets.has(String(set.number).toUpperCase()) : false;
}

/* A test for the pages, made once and asked many times: every judgement that
   is about leads asks this first. */
export function messagingIndex(data, adsetFacts) {
  const sets = messagingSets(data, adsetFacts);
  const ids = new Set((data?.ads || []).filter((ad) => isMessagingAd(ad, data, adsetFacts, sets)).map((ad) => ad.id));
  return {
    any: ids.size > 0,
    sets,
    ads: ids,
    isAd: (ad) => (ad ? ids.has(ad.id) : false),
    isAdId: (id) => ids.has(id),
    isSet: (adset) => (adset ? sets.has(String(adset.number).toUpperCase()) : false),
  };
}

/*
  What a messaging ad did, over whatever aggregates the caller already has.

  Conversations come from Meta and cost is the only rate that means anything
  until the outcomes are recorded: a conversation is not a sale, and calling
  it one would be the same mistake as calling a checkout a payment.
*/
export function messagingRows(data, spendAgg, index = null, { level = "ad" } = {}) {
  const mark = index || messagingIndex(data, {});
  const rows = [];

  if (level === "adset") {
    (data?.adsets || []).forEach((adset) => {
      if (!mark.isSet(adset)) return;
      const spend = spendAgg?.byAdset?.get(adset.id);
      if (!spend) return;
      rows.push({ key: adset.id, code: adset.number, label: adset.name || adset.number, adset, ...tally(spend) });
    });
  } else {
    (data?.ads || []).forEach((ad) => {
      if (!mark.isAd(ad)) return;
      const spend = spendAgg?.byAd?.get(ad.id);
      if (!spend) return;
      rows.push({ key: ad.id, code: ad.number, label: ad.adName || ad.number, ad, ...tally(spend) });
    });
  }

  return rows.sort((a, b) => b.conversations - a.conversations || b.spend - a.spend);
}

function tally(spend) {
  const conversations = spend.conversations || 0;
  return {
    spend: spend.spend || 0,
    conversations,
    // What one conversation cost. Null rather than zero: an ad that has
    // spent and started none has no rate, and drawing one as ₹0 would read
    // as free rather than as nothing yet.
    costPer: conversations ? spend.spend / conversations : null,
    clicks: spend.clicks || 0,
    impressions: spend.impressions || 0,
  };
}

// The account's messaging totals, for the line above the table.
export function messagingTotals(rows) {
  const spend = rows.reduce((n, r) => n + r.spend, 0);
  const conversations = rows.reduce((n, r) => n + r.conversations, 0);
  return { spend, conversations, costPer: conversations ? spend / conversations : null, ads: rows.length };
}

/* What the sync would change: the ads whose set Meta now says is a messaging
   one, and the ads no longer in such a set. Reported rather than silent, the
   same way a status change is — the register never changes without saying so.
   An ad marked by hand is left alone: a person beats a read. */
export function channelChanges(data, adsetFacts) {
  const sets = messagingSets(data, adsetFacts);
  const changes = [];
  (data?.ads || []).forEach((ad) => {
    const set = (data.adsets || []).find((s) => s.id === ad.adsetId);
    if (!set || set.channel === MESSAGE_CHANNEL) return;
    const should = sets.has(String(set.number).toUpperCase());
    const has = ad.channel === MESSAGE_CHANNEL;
    if (should !== has) changes.push({ id: ad.id, number: ad.number, channel: should ? MESSAGE_CHANNEL : null });
  });
  return changes;
}

export function applyChannelChanges(ads, changes) {
  if (!changes?.length) return ads;
  const by = new Map(changes.map((c) => [c.id, c.channel]));
  return (ads || []).map((ad) => (by.has(ad.id) ? { ...ad, channel: by.get(ad.id) || undefined } : ad));
}
