/* ==========================================================================
   SAMPLE ADS

   Reconstructed from the real ad numbers visible in the Leads CRM sheet and
   the Ads Campaign report, so the app looks like the actual account on first
   open. The numbers, ad sets, concept/format codes and testimonial versions
   are real; the primary text and headlines are placeholders.

   Every row is flagged `isSample: true` and can be wiped in one click, so
   nothing here has to be untangled from real data later.
   ========================================================================== */

import { buildAdName, buildUtmContent, buildUtmUrl } from "./model.js";

const C004 = "seed_camp_c004";
const NOTE = "Sample row — replace the primary text and headline with the real copy.";

// { number, adsetId, concept, format, media, description, testimonial version,
//   status, headline, primaryText, creative family, source }
const ROWS = [
  // AS006 — Male_Broad_Audience
  { n: "AD042", set: "seed_as_006", c: "C1", f: "F2", v: "V", status: "Inactive",
    headline: "Diabetes is not a sugar problem",
    text: "Most people are told to cut sugar and nothing changes. The real cause sits one level deeper." },
  { n: "AD045", set: "seed_as_006", c: "C2", f: "F4", v: "V", status: "Inactive",
    headline: "The fruit myth costing you control",
    text: "Bananas, mangoes, dates — the list of 'forbidden' fruit is mostly wrong, and it keeps people stuck." },
  { n: "AD046", set: "seed_as_006", c: "C3", f: "F1", v: "V", status: "Active",
    headline: "The 20 minutes that change your readings",
    text: "One small habit after each meal moves the number more than most medication adjustments." },
  { n: "AD048", set: "seed_as_006", c: "C4", f: "F1", v: "V", status: "Inactive",
    headline: "Book a call with Doctor Farmer",
    text: "A 15-minute consultation to see whether reversal is realistic in your case." },
  { n: "AD049", set: "seed_as_006", c: "C3", f: "F1", v: "V", status: "Inactive",
    headline: "Your evening routine is the problem",
    text: "What happens between dinner and sleep decides your morning reading." },
  { n: "AD082", set: "seed_as_006", c: "C3", f: "F1", v: "V", status: "Active",
    headline: "Walk after dinner, not before",
    text: "The timing matters more than the distance. Here is why." },
  { n: "AD084", set: "seed_as_006", c: "C4", f: "F3", v: "V", status: "Active",
    headline: "Reversal starts with one call",
    text: "See exactly what a reversal plan would look like for your numbers." },

  // AS007 — Testimonial_Male_Broad
  { n: "AD056", set: "seed_as_007", t: "V5", v: "V", status: "Inactive", creative: "cr_testi_v5",
    headline: "From 320 to 110 in four months",
    text: "He had been on insulin for six years. This is what the last four months looked like." },
  { n: "AD057", set: "seed_as_007", t: "V6", v: "V", status: "Inactive", creative: "cr_testi_v6",
    headline: "My doctor cut my dose in half",
    text: "Nothing exotic. Food, timing, and someone checking in every week." },
  { n: "AD080", set: "seed_as_007", t: "V8", v: "V", status: "Active", creative: "cr_testi_v8",
    headline: "10 years of tablets, off in 5 months",
    text: "He did not believe reversal was possible at 58. Here is his reading now." },
  { n: "AD081", set: "seed_as_007", t: "V9", v: "V", status: "Active", creative: "cr_testi_v9",
    headline: "She stopped waking up at 3am",
    text: "The first thing that changed was not the sugar level — it was the sleep." },

  // AS008 — Graveyard
  { n: "AD061", set: "seed_as_008", c: "C3", f: "F1", v: "V", description: "10YearsDiabetes",
    status: "Inactive",
    headline: "10 years of diabetes, one change",
    text: "Moved here after it stopped delivering — kept for the record." },

  // AS009 — RW_Creative. Real name in Meta is AD067_R2_V, which is not one of
  // the five naming shapes (R2 sits in the concept slot with no format), so
  // the real string is preserved verbatim rather than regenerated.
  { n: "AD067", set: "seed_as_009", v: "V", status: "Active",
    rawName: "AD067|C004|AS009|R2|V",
    headline: "Rewritten hook — round 2",
    text: "Second rewrite of the winning script.",
    note: "Created outside this app. Real name is AD067_R2_V — R2 sits where a concept goes but has no format, so it does not match any of the five naming shapes. Ask about adding a sixth shape if this is a real pattern." },

  // AS010 — Winner. Both are the testimonial creatives promoted out of AS007,
  // which is why they carry the same V5 / V6 version numbers.
  { n: "AD077", set: "seed_as_010", t: "V5", v: "V", status: "Active", creative: "cr_testi_v5", source: "AD056",
    headline: "From 320 to 110 in four months",
    text: "He had been on insulin for six years. This is what the last four months looked like.",
    note: "Promoted from AD056 — same creative, inferred from the shared V5 version. Unlink from the edit form if that is wrong." },
  { n: "AD078", set: "seed_as_010", t: "V6", v: "V", status: "Active", creative: "cr_testi_v6", source: "AD057",
    headline: "My doctor cut my dose in half",
    text: "Nothing exotic. Food, timing, and someone checking in every week.",
    note: "Promoted from AD057 — same creative, inferred from the shared V6 version. Unlink from the edit form if that is wrong." },

  // AS002 — Retarget, under C001. Also created outside the app.
  { n: "AD011", set: "seed_as_002", campaign: "seed_camp_c001b", v: "V", status: "Inactive",
    rawName: "AD011|C001|AS002|RT|General|Wide",
    headline: "You started — finish the booking",
    text: "Retargeting anyone who tapped the booking button and stopped.",
    note: "Created outside this app. Real name is AD011_RT_General_Wide, which does not match the five naming shapes." },
];

export function sampleAds(data) {
  const adsetById = Object.fromEntries(data.adsets.map((a) => [a.id, a]));
  const campaignById = Object.fromEntries(data.campaigns.map((c) => [c.id, c]));
  const idFor = (n) => `sample_ad_${n.toLowerCase()}`;

  return ROWS.map((r) => {
    const adset = adsetById[r.set];
    const campaign = campaignById[r.campaign || C004];
    if (!adset || !campaign) return null;

    const adName =
      r.rawName ||
      buildAdName({
        adNumber: r.n,
        campaignNumber: campaign.number,
        adsetNumber: adset.number,
        isTestimonial: !!r.t,
        testimonialVersion: r.t,
        concept: r.c,
        format: r.f,
        mediaType: r.v,
        description: r.description,
      });
    const utmContent = buildUtmContent(adName);

    return {
      id: idFor(r.n),
      number: r.n,
      campaignId: campaign.id,
      adsetId: adset.id,
      isTestimonial: !!r.t,
      testimonialVersion: r.t || null,
      concept: r.c || "",
      format: r.f || "",
      mediaType: r.v,
      description: r.description || "",
      adName,
      primaryText: r.text,
      headline: r.headline,
      status: r.status,
      utmContent,
      utmUrl: buildUtmUrl({
        websiteUrl: data.settings.websiteUrl,
        metaIds: data.settings.metaIds !== false,
        campaignName: campaign.name,
        campaignNumber: campaign.number,
        adsetName: adset.name,
        utmContent,
      }),
      notes: r.note ? `${r.note} ${NOTE}` : NOTE,
      creativeId: r.creative || `sample_cr_${r.n.toLowerCase()}`,
      sourceAdId: r.source ? idFor(r.source) : null,
      createdAt: null,
      isSample: true,
    };
  }).filter(Boolean);
}

export function withSampleAds(data) {
  const existing = new Set(data.ads.map((a) => a.id));
  const fresh = sampleAds(data).filter((a) => !existing.has(a.id));
  return { ...data, ads: [...data.ads, ...fresh] };
}

/* Clearing the samples must not clear the account.

   These rows were invented as scaffolding, but the account caught up with
   them: fourteen of the sixteen were later confirmed by the UTM workbook and
   they carry 1,476 real leads between them — 84% of everything the Results
   screen knows. A button labelled "clear samples" that deleted those would be
   deleting the evidence, and the leads would go on arriving with nowhere to
   land.

   So a sample with real leads is ADOPTED rather than removed: the flag goes,
   the invented copy goes, the ad and its history stay. Only rows nothing has
   ever pointed at are actually deleted.

   `confirmed` is the set of ad numbers with leads against them. */
export function withoutSampleAds(data, confirmed = new Set()) {
  const ads = [];
  data.ads.forEach((ad) => {
    if (!ad.isSample) {
      ads.push(ad);
      return;
    }
    if (!confirmed.has(ad.number)) return;
    const { isSample, ...kept } = ad;
    ads.push({
      ...kept,
      headline: "",
      primaryText: "",
      notes: kept.notes === NOTE ? "" : kept.notes,
    });
  });
  return { ...data, ads };
}

// Split for the confirmation message, so it can say what will actually happen
// rather than one number covering two different fates.
export function sampleFates(data, confirmed = new Set()) {
  const samples = data.ads.filter((a) => a.isSample);
  return {
    adopted: samples.filter((a) => confirmed.has(a.number)).length,
    removed: samples.filter((a) => !confirmed.has(a.number)).length,
  };
}

export function sampleCount(data) {
  return data.ads.filter((a) => a.isSample).length;
}
