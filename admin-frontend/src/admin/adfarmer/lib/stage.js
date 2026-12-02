/* ==========================================================================
   THE CREATIVE FUNNEL — which job each ad is doing

   An account is usually judged as one pile of ads on one measure, and that is
   the mistake the whole idea of a creative funnel exists to fix: a top-of-
   funnel education piece and a bottom-of-funnel offer ad are not competing at
   the same thing, and ranking them against each other on cost per result will
   always kill the education one first. It is not worse. It is earlier.

   SO EACH STAGE IS JUDGED ON WHAT THAT STAGE IS FOR

   Top of funnel buys attention: did people stop, did they watch, what did the
   attention cost. Middle earns belief: did they stay to the end, did they go
   to the page. Bottom closes: did they pay, and what did the payment cost.
   The same nineteen metrics, three different shortlists — which is the part
   of this the app can actually do something with, rather than just drawing a
   triangle.

   HOW AN AD LANDS IN A STAGE

   Whatever the register can be sure of, in order of how sure it is, and it
   SAYS which rule caught each ad. An inferred stage that cannot explain
   itself is one nobody will trust enough to act on, and one nobody can
   correct — so every row carries its reason, and any row can be overridden by
   hand. The override is stored on the ad and always wins.
   ========================================================================== */

const lower = (v) => String(v || "").toLowerCase();

export const STAGES = [
  {
    key: "tof",
    label: "TOF",
    name: "Top of funnel",
    job: "Educate",
    tells: "Buy the attention of people who have never heard of you.",
    // What belongs here, as a checklist against what is actually running.
    types: ["Product demo", "Problem–solution", "Viral hooks", "Short form", "Storytelling / educational"],
    /* Judged on getting SEEN and getting STOPPED, and on what that cost —
       never on cost per result, which is the measure that kills a working
       top-of-funnel ad for doing its job. */
    metrics: ["hook", "ctr", "cpm", "costPerLpView"],
  },
  {
    key: "mof",
    label: "MOF",
    name: "Middle of funnel",
    job: "Engage",
    tells: "Earn belief from people who now know who you are.",
    types: ["Us vs them", "Testimonials", "Customer call-outs", "Social proof", "Before and after", "Benefits"],
    metrics: ["hold", "lpLoadRate", "optIn", "cpc"],
  },
  {
    key: "bof",
    label: "BOF",
    name: "Bottom of funnel",
    job: "Convert",
    tells: "Close the people who already believe you.",
    types: ["Offer statics", "Risk reversal and guarantees", "Scarcity and urgency", "UGC", "Meme / trending statics"],
    metrics: ["costPerResult", "roas", "optIn", "frequency"],
  },
];

export const STAGE_KEYS = STAGES.map((s) => s.key);
export const stageSpec = (key) => STAGES.find((s) => s.key === key) || null;

/* The rules, in the order they are trusted.

   Each returns a stage and the reason, and the first one that fires wins. The
   reason is not decoration: it is what makes a wrong answer correctable
   instead of merely annoying. */
const RULES = [
  {
    key: "set",
    of: (ad, ctx) => {
      const name = lower(ctx.setName);
      if (/retarget|remarket|\brt\b|warm|booked/.test(name)) return { stage: "bof", why: `the ad set is retargeting` };
      if (/testimonial|proof|review/.test(name)) return { stage: "mof", why: `the ad set is testimonials` };
      return null;
    },
  },
  {
    key: "campaign",
    of: (ad, ctx) => {
      const name = lower(ctx.campaignName);
      if (/retarget|remarket|\brt\b|booked/.test(name)) return { stage: "bof", why: "the campaign is retargeting" };
      return null;
    },
  },
  {
    key: "testimonial",
    of: (ad) => (ad?.isTestimonial ? { stage: "mof", why: "it is a testimonial" } : null),
  },
  {
    key: "concept",
    of: (ad, ctx) => {
      if (!ad?.concept) return null;
      const label = lower(ctx.conceptLabel);
      // "Direct Ad" is an offer, whatever it is dressed as.
      if (/direct|offer|price|discount/.test(label)) return { stage: "bof", why: `the concept is ${ctx.conceptLabel}` };
      if (/education|educat|myth|habit|cause|story/.test(label)) return { stage: "tof", why: `the concept is ${ctx.conceptLabel}` };
      return null;
    },
  },
  {
    key: "cold",
    of: (ad, ctx) => {
      const name = `${lower(ctx.setName)} ${lower(ctx.campaignName)}`;
      if (/prospect|broad|cold|lookalike|\blal\b|interest/.test(name)) return { stage: "tof", why: "it is running to a cold audience" };
      return null;
    },
  },
];

/* Which stage an ad is in, and why.

   `set` beats `campaign` beats the creative's own nature, because where an ad
   is POINTED matters more than what it is made of: a testimonial running to a
   retargeting audience is doing a bottom-of-funnel job however it was shot. */
export function stageOf(ad, data) {
  if (!ad) return { stage: null, why: "no ad", source: "none" };

  // An answer somebody typed on purpose beats every rule here.
  if (ad.funnelStage && STAGE_KEYS.includes(ad.funnelStage)) {
    return { stage: ad.funnelStage, why: "set by hand", source: "manual" };
  }

  const set = (data?.adsets || []).find((s) => s.id === ad.adsetId);
  const campaign = (data?.campaigns || []).find((c) => c.id === ad.campaignId);
  const concept = (data?.concepts || []).find((c) => lower(c.code) === lower(ad.concept));
  const ctx = {
    setName: [set?.number, set?.name].filter(Boolean).join(" "),
    campaignName: [campaign?.number, campaign?.name].filter(Boolean).join(" "),
    conceptLabel: concept?.label || ad.concept || "",
  };

  for (const rule of RULES) {
    const hit = rule.of(ad, ctx);
    if (hit) return { ...hit, source: rule.key };
  }
  /* Unassigned, and said so. A guess dressed as an answer would put ads in a
     stage they are then judged by, which is worse than an empty column. */
  return { stage: null, why: "nothing in the register says which", source: "none" };
}

// One call for the whole register, keyed by ad id.
export function stagesFor(data) {
  const out = new Map();
  (data?.ads || []).forEach((ad) => out.set(ad.id, stageOf(ad, data)));
  return out;
}

/* The ads of each stage, with the stage's own totals.

   `rows` are the buckets built elsewhere — this only sorts them into three
   piles and adds up what is in each, so the funnel and every other panel are
   reading the same arithmetic. */
export function funnel(rows, data) {
  const stages = stagesFor(data);
  const piles = new Map([...STAGE_KEYS, "none"].map((k) => [k, []]));

  (rows || []).forEach((row) => {
    const id = row.ad?.id;
    const stage = id ? stages.get(id)?.stage : null;
    piles.get(stage || "none").push({ ...row, stage: id ? stages.get(id) : null });
  });

  const sum = (list) => {
    const t = { spend: 0, impressions: 0, reach: 0, clicks: 0, linkClicks: null, lpViews: null, videoPlays: null, videoThruplays: null, leads: 0, paid: 0, converted: 0, revenue: 0, hcRevenue: 0, hcMissing: 0 };
    list.forEach((r) => {
      Object.keys(t).forEach((k) => {
        const v = r.totals[k];
        if (v == null) return;
        t[k] = (t[k] || 0) + v;
      });
    });
    // Programme value = the Paid amounts coaches recorded; the 199s are not added in.
    t.value = t.hcRevenue;
    return t;
  };

  return STAGES.map((spec) => {
    const list = piles.get(spec.key).sort((a, b) => b.totals.spend - a.totals.spend);
    return { ...spec, ads: list, totals: sum(list) };
  }).concat({
    key: "none",
    label: "—",
    name: "Not placed yet",
    job: "Unassigned",
    tells: "Nothing in the register says which job these are doing. Set one and they join a stage.",
    types: [],
    metrics: ["costPerResult", "ctr", "optIn"],
    ads: piles.get("none").sort((a, b) => b.totals.spend - a.totals.spend),
    totals: sum(piles.get("none")),
  });
}
