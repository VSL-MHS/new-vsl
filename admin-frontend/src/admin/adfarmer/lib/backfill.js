/* ==========================================================================
   BACKFILL — reconstructing the register from what the leads sheet saw.

   An ad built directly in Ads Manager never passes through the Builder, so
   the register never learns about it. But every lead it produced carries the
   full truth: utm_campaign is the campaign's real name, utm_term the ad set's,
   and utm_content the ad's number and codes. That is enough to rebuild the
   missing rows exactly as Meta has them.

   Names are taken verbatim from the sheet rather than regenerated. The whole
   point is that the register match what is live — a tidier name here would be
   a name that no longer reconciles with the UTM data.
   ========================================================================== */

import { AD_KINDS, buildUtmContent, buildUtmUrl, kindFields, numPart, uid } from "./model.js";
import { withoutPage } from "./splits.js";

const CAMPAIGN_NUMBER = /^(C\d+)/i;
const ADSET_NUMBER = /^(AS\d+)/i;

function codeFrom(name, re) {
  const m = String(name || "").trim().match(re);
  return m ? m[1].toUpperCase() : null;
}

/*
  The ad name is rebuilt by swapping underscores for pipes and slotting the
  campaign and ad set numbers back in. utm_content is the ad name with those
  two segments removed, so putting them back reproduces the original — which
  means the regenerated utm_content matches the sheet character for character,
  including strings that never followed the naming convention (AD066_R1_V).
*/
export function adFromUtm({ utmContent, campaignNumber, adsetNumber }) {
  /* The page marker comes off first. A lead that arrived through a page test
     carries AD123_C4_V_PAGEA, and the loop below reads any segment it does
     not recognise as the ad's DESCRIPTION — so without this, backfilling from
     the sheet would rebuild the register with half its ads described as
     "PAGEA". The marker is about the landing page, not about the ad, and
     nothing in a name should carry it. See lib/splits.js. */
  const parts = String(withoutPage(utmContent) || "").split("_").filter(Boolean);
  if (!parts.length) return null;
  const [number, ...rest] = parts;

  const fields = {
    number: number.toUpperCase(),
    // Every kind the name carries, each with its version still to be found below.
    ...kindFields(Object.fromEntries(AD_KINDS.map((k) => [k.key, rest.includes(k.segment)]))),
    concept: "",
    format: "",
    mediaType: "V",
    description: "",
    duplicateOf: [],
  };

  rest.forEach((part, i) => {
    if (/^C\d+$/.test(part)) fields.concept = part;
    else if (/^F\d+$/.test(part)) fields.format = part;
    else if (/^[VI]$/.test(part)) fields.mediaType = part;
    else if (AD_KINDS.some((k) => k.segment === part)) {
      // The version is whatever follows, which may carry a copy marker
      // written by hand as V5(D56). Each kind keeps its own field, so a
      // Reels V1 is never mistaken for a testimonial that restarted.
      const kind = AD_KINDS.find((k) => k.segment === part);
      const next = rest[i + 1] || "";
      const version = next.match(/^([VI]\d+)/);
      if (version) fields[kind.versionField] = version[1];
      const marker = next.match(/D(\d+)/);
      if (marker) fields.duplicateOf = [`AD${String(marker[1]).padStart(3, "0")}`];
      if (/^[VI]\d/.test(next)) fields.mediaType = next[0];
    } else if (/^D\d+$/.test(part)) {
      fields.duplicateOf = [`AD${String(numPart(part)).padStart(3, "0")}`];
    } else if (!/^\d+$/.test(part) && !fields.description) {
      fields.description = part;
    }
  });

  return {
    ...fields,
    // Verbatim, so buildUtmContent returns exactly what the sheet holds.
    adName: [number, campaignNumber, adsetNumber, ...rest].join("|"),
  };
}

/*
  Groups every lead whose ad is missing from the register into the campaigns,
  ad sets and ads that would have to exist for it to be counted. Returns the
  plan without writing anything.
*/

/* ==========================================================================
   RUNNING IN ADS MANAGER, AND NOT HERE

   The other half of "built here, not in Ads Manager yet". An ad made
   straight in Ads Manager has no row in the register, so nothing counts it:
   a retest set holding twelve live ads read ten, and the step that fills at
   twelve would never have filled.

   The sync already knows about it — every ad in the account comes back with
   its name, its id, when it was made and whether it is on. All that was
   missing was somewhere to say so.

   IT IS BUILT FROM THE NAME, which carries everything: AD022|C005|AS012|
   Testimonial|V12|D106 is the number, the campaign, the ad set, the kind,
   the version and the ad it was copied from. An ad whose name does not
   follow the convention, or which names a campaign or an ad set the
   register does not have, is listed as skipped rather than guessed at —
   inventing a campaign to hang it on would be worse than the gap.
   ========================================================================== */

export function planFromMeta(facts, data) {
  const known = new Set((data?.ads || []).map((a) => String(a.number).toUpperCase()));
  const campByNumber = new Map((data?.campaigns || []).map((c) => [String(c.number).toUpperCase(), c]));
  const setByNumber = new Map((data?.adsets || []).map((s) => [String(s.number).toUpperCase(), s]));
  const ads = [];
  const skipped = [];

  Object.entries(facts || {}).forEach(([number, fact]) => {
    const num = String(number).toUpperCase();
    if (known.has(num)) return;
    const name = String(fact?.name || "");
    const parts = name.split("|");
    const campaignNumber = String(parts[1] || "").trim().toUpperCase();
    const adsetNumber = String(parts[2] || "").trim().toUpperCase();
    const campaign = campByNumber.get(campaignNumber);
    const adset = setByNumber.get(adsetNumber);
    if (!campaign || !adset) {
      skipped.push({
        number: num,
        name,
        live: isLiveWord(fact?.status),
        why: name.includes("|") ? "names a campaign or ad set the register does not have" : "the name does not follow the convention",
      });
      return;
    }
    const fields = adFromUtm({ utmContent: buildUtmContent(name), campaignNumber, adsetNumber });
    if (!fields) {
      skipped.push({ number: num, name, live: isLiveWord(fact?.status), why: "nothing readable in the name" });
      return;
    }
    ads.push({
      ...fields,
      number: num,
      name,
      campaign,
      adset,
      status: isLiveWord(fact?.status) ? "Active" : "Inactive",
      created: fact?.created || null,
      creativeId: fact?.creativeId || null,
    });
  });

  ads.sort((a, b) => a.number.localeCompare(b.number));
  return { ads, skipped };
}

/* Meta's own words for on. Anything else — paused at any level, archived,
   disapproved — is not running, and an ad that is not running does not take
   a share of the set's budget. */
const isLiveWord = (status) => /^(active|delivering)/i.test(String(status || "").trim());

/* The register with them in it. Nothing else is touched: no campaign is
   created, no ad set, no name rewritten — these ads are named by Meta and
   the name is what everything joins on. */
export function applyFromMeta(data, plan) {
  const ads = (plan?.ads || []).map((a) => {
    const utmContent = buildUtmContent(a.name);
    return {
      id: uid("ad"),
      number: a.number,
      campaignId: a.campaign.id,
      adsetId: a.adset.id,
      ...kindFields(a),
      persona: a.persona || "",
      concept: a.concept,
      format: a.format,
      mediaType: a.mediaType,
      description: a.description,
      adName: a.name,
      primaryText: "",
      headline: "",
      status: a.status,
      utmContent,
      utmUrl: buildUtmUrl({
        websiteUrl: data.settings?.websiteUrl,
        metaIds: data.settings?.metaIds !== false,
        campaignName: a.campaign.name,
        campaignNumber: a.campaign.number,
        adsetName: a.adset.name,
        utmContent,
      }),
      notes: "Read back from Ads Manager — it was made there, not here.",
      creativeId: a.creativeId || uid("creative"),
      sourceAdId: null,
      duplicateOf: a.duplicateOf,
      createdAt: a.created || null,
      backfilled: true,
    };
  });
  return ads.length ? { ...data, ads: [...(data.ads || []), ...ads] } : data;
}

export function planBackfill(rows, data) {
  const knownAd = new Set(data.ads.map((a) => String(a.number).toUpperCase()));
  const campaignByName = new Map(data.campaigns.map((c) => [c.name, c]));
  const adsetByName = new Map(data.adsets.map((a) => [a.name, a]));

  const campaigns = new Map();
  const adsets = new Map();
  const ads = new Map();
  const skipped = [];

  rows.forEach((row) => {
    if (!row.adNumber || knownAd.has(row.adNumber) || ads.has(row.adNumber)) return;

    const campaignName = (row.utmCampaign || "").trim();
    const adsetName = (row.utmTerm || "").trim();
    if (!campaignName || !adsetName) {
      // Without both names there is nowhere to put the ad, and inventing a
      // placeholder campaign would be worse than leaving the gap visible.
      if (!skipped.some((s) => s.adNumber === row.adNumber)) {
        skipped.push({ adNumber: row.adNumber, utmContent: row.utmContent, reason: "no campaign or ad set in the sheet" });
      }
      return;
    }

    const campaign = campaignByName.get(campaignName) || campaigns.get(campaignName);
    const campaignNumber = campaign?.number || codeFrom(campaignName, CAMPAIGN_NUMBER);
    if (!campaign && campaignNumber) {
      campaigns.set(campaignName, { number: campaignNumber, name: campaignName, type: "Other", leads: 0 });
    }

    const adset = adsetByName.get(adsetName) || adsets.get(adsetName);
    const adsetNumber = adset?.number || codeFrom(adsetName, ADSET_NUMBER);
    if (!adset && adsetNumber) {
      adsets.set(adsetName, { number: adsetNumber, name: adsetName, campaignName, type: "Other", leads: 0 });
    }

    if (!campaignNumber || !adsetNumber) {
      skipped.push({
        adNumber: row.adNumber,
        utmContent: row.utmContent,
        reason: !campaignNumber ? `no C-number in "${campaignName}"` : `no AS-number in "${adsetName}"`,
      });
      return;
    }

    const built = adFromUtm({ utmContent: row.utmContent, campaignNumber, adsetNumber });
    if (built) ads.set(row.adNumber, { ...built, campaignName, adsetName, leads: 0 });
  });

  // Attribute lead counts so the preview says how much each row is worth.
  rows.forEach((row) => {
    const ad = row.adNumber && ads.get(row.adNumber);
    if (!ad) return;
    ad.leads += 1;
    campaigns.get(ad.campaignName) && (campaigns.get(ad.campaignName).leads += 1);
    adsets.get(ad.adsetName) && (adsets.get(ad.adsetName).leads += 1);
  });

  const byNumber = (a, b) => numPart(a.number) - numPart(b.number);
  return {
    campaigns: [...campaigns.values()].sort(byNumber),
    adsets: [...adsets.values()].sort(byNumber),
    ads: [...ads.values()].sort(byNumber),
    skipped,
  };
}

/*
  Applies a plan. Back-filled ads are marked Inactive rather than Active: they
  exist in Meta, but nothing here knows whether they are still delivering, and
  claiming a dead ad is live is the more expensive mistake. An Ads Manager
  export corrects them all in one pass.
*/
export function applyBackfill(data, plan) {
  const campaigns = [...data.campaigns];
  const adsets = [...data.adsets];
  const ads = [...data.ads];

  const campaignIdByName = new Map(campaigns.map((c) => [c.name, c.id]));
  plan.campaigns.forEach((c) => {
    const id = uid("camp");
    campaigns.push({ id, number: c.number, name: c.name, type: c.type, createdAt: new Date().toISOString() });
    campaignIdByName.set(c.name, id);
  });

  const adsetIdByName = new Map(adsets.map((a) => [a.name, a.id]));
  plan.adsets.forEach((a) => {
    const id = uid("as");
    adsets.push({
      id,
      number: a.number,
      name: a.name,
      campaignId: campaignIdByName.get(a.campaignName),
      type: a.type,
      createdAt: new Date().toISOString(),
      historicalAdRange: null,
    });
    adsetIdByName.set(a.name, id);
  });

  const settings = data.settings || {};
  plan.ads.forEach((a) => {
    const campaignId = campaignIdByName.get(a.campaignName);
    const adsetId = adsetIdByName.get(a.adsetName);
    if (!campaignId || !adsetId) return;
    const utmContent = buildUtmContent(a.adName);
    ads.push({
      id: uid("ad"),
      number: a.number,
      campaignId,
      adsetId,
      ...kindFields(a),
      concept: a.concept,
      format: a.format,
      mediaType: a.mediaType,
      description: a.description,
      adName: a.adName,
      primaryText: "",
      headline: "",
      status: "Inactive",
      utmContent,
      utmUrl: buildUtmUrl({
        websiteUrl: settings.websiteUrl,
        metaIds: settings.metaIds !== false,
        campaignName: a.campaignName,
        campaignNumber: a.campaignNumber,
        adsetName: a.adsetName,
        utmContent,
      }),
      notes: "Rebuilt from the leads sheet — status unknown until an Ads Manager export is imported.",
      creativeId: uid("creative"),
      sourceAdId: null,
      duplicateOf: a.duplicateOf,
      createdAt: null,
      backfilled: true,
    });
  });

  return { ...data, campaigns, adsets, ads };
}
