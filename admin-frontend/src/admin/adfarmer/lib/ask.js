/* ==========================================================================
   ASK — a question in, data out

   WHAT THIS IS, AND WHAT IT IS NOT

   It is a parser and a query engine over the account's own figures. It reads
   a typed question, works out what was being asked for, and answers from
   arithmetic. It does not write prose it has not computed, and it cannot
   invent a number, because there is nowhere for an invented number to come
   from — every figure in an answer is carried out of the same buckets the
   tables on the page are built from.

   That is a deliberate choice rather than a limitation to apologise for. The
   failure mode of a language model on this job is a confident, well-written,
   wrong figure, and a wrong figure about spend is worse than no answer: you
   cannot tell it from a right one, and it is the number a budget gets moved
   on. So the engine answers what it understands, SAYS how it read the
   question, and admits when it did not understand rather than guessing.

   HOW IT READS A QUESTION

   Five things are looked for, independently, and any of them may be missing:

     the INTENT    why · best/worst · which · how much · compare
     the MEASURE   any of the nineteen metrics, by name or by nickname
     the LEVEL     ad · ad set · campaign · headline · text · concept · format
     the ENTITY    AD056, AS009, C004, or a name to match
     the WINDOW    today · yesterday · 7 days · this month

   Nothing is required. "AD056" is a complete question, and so is "why".
   ========================================================================== */

import { addDays } from "./daterange.js";
import { METRICS, metricOf } from "./metrics.js";
import { LEVELS, bucketsFor, floorFor, metricAt, rank, valueOf } from "./entities.js";
import { STAGE_KEYS, stageOf } from "./stage.js";
import { carry, isFollowUp } from "./thread.js";
import { sayCompare, sayCount, sayEntity, sayNoneRed, sayRank, sayTally, sayValue } from "./say.js";
import { curves, dataHealth, factorSplit, findings, minuteNow, movers, pacePoint, setMix, setPace, splitWindows, totalsIn } from "./why.js";

const lower = (s) => String(s || "").toLowerCase();

/* -------------------------------------------------------------------------
   THE WORDS

   Every metric answers to its own name, and to whatever it actually gets
   called. Nobody types "cost per result" — they type CPL, and they mean cost
   per PAID result, which is metric 3.
   ------------------------------------------------------------------------- */

const ALIASES = {
  spend: ["spend", "spent", "budget", "amount spent", "cost", "money"],
  results: ["results", "purchases", "purchase199", "conversions199", "sales", "payments", "paid", "leads", "conversion", "conversions", "converted"],
  costPerResult: ["cpl", "cost per lead", "cost per result", "cost per purchase", "cpa", "cost per acquisition", "acquisition cost"],
  purchaseValue: ["purchase value", "revenue", "value", "returns"],
  roas: ["roas", "return on ad spend", "return", "profitability"],
  impressions: ["impressions", "views", "shown"],
  reach: ["reach", "unique", "people reached"],
  frequency: ["frequency", "freq", "fatigue"],
  cpm: ["cpm", "cost per 1000", "cost per thousand", "auction"],
  ctr: ["ctr", "click rate", "click through", "clickthrough", "click-through"],
  linkClicks: ["link clicks", "clicks", "traffic"],
  cpc: ["cpc", "cost per click"],
  lpViews: ["landing page views", "lp views", "page views", "visitors"],
  lpLoadRate: ["lp load", "load rate", "page load", "lp load rate"],
  optIn: ["opt in", "optin", "opt-in", "opt in rate", "landing page conversion", "page conversion", "conversion rate", "cvr"],
  hook: ["hook", "hook rate", "first seconds", "thumbstop"],
  hold: ["hold", "hold rate", "retention", "watch time"],
  costPerLpView: ["cost per landing page view", "cost per page view", "cost per visitor"],
  costPerPurchase: ["cost per purchase199", "cost per 199"],
};

// Words that name a level rather than a measure. Longest first, so "ad set"
// is never read as "ad".
const LEVEL_WORDS = [
  ["adset", ["ad sets", "ad set", "adsets", "adset", "audience", "audiences"]],
  ["campaign", ["campaigns", "campaign"]],
  ["headline", ["headlines", "headline", "title"]],
  ["text", ["primary text", "body text", "copy", "texts", "script", "hook text"]],
  ["concept", ["concepts", "concept", "angle", "angles"]],
  ["format", ["formats", "format"]],
  ["ad", ["creatives", "creative", "videos", "video", "ads", "ad"]],
];

/* WHAT A COUNT CAN BE ABOUT.

   Events, as opposed to the levels of the register. The 19-metric sheet has
   no row for a lead or for a programme conversion — one is the funnel step
   before the payment and the other is the ₹29,000 sale afterwards — but
   "how many leads today" is the most-asked question in the account, and it
   had no answer at all.

   Each one SAYS WHAT IT COUNTED. Purchase199 payments and programme
   conversions are both called "conversions" in conversation, and a count
   that does not name which it took is a number nobody can reconcile. */
const COUNTABLE = [
  { key: "leads", words: ["opt-ins", "opt-in", "opt ins", "optins", "optin", "checkouts"], of: (t) => t.leads, one: "opt-in", many: "opt-ins", says: "opt-ins, every checkout started, paid or not" },
  { key: "paid", words: ["leads", "lead", "paid", "payments", "payment", "purchases", "purchase199", "results", "sales"], of: (t) => t.paid, one: "lead", many: "leads", says: "leads, the Purchase199 payments" },
  { key: "converted", words: ["programme", "program", "backend", "conversions", "conversion", "converted"], of: (t) => t.converted, one: "programme conversion", many: "programme conversions", says: "the programme sales recorded in the Leads CRM" },
];

/* TWO KINDS OF WORD, AND THEY ARE NOT THE SAME KIND.

   A QUALITY word — best, worst, poor, strong — asks for an end of the
   list and lets the metric decide which end that is. Best on a click rate
   is the highest and best on a cost is the lowest, and the sheet already
   says which way each metric wants to go.

   A MAGNITUDE word — highest, lowest, most, least — asks for a literal end
   of the number line, and whether that is good news depends entirely on
   the metric. Highest click rate is the best ad. Highest cost per lead is
   the WORST one.

   These were one list, with "highest" filed under best and "lowest" under
   worst, so "yesterday which is high CPL ad" came back with the cheapest
   ad in the account — the right arithmetic, run in the opposite direction,
   and nothing in the answer to give it away. */
const QUALITY_BEST = [
  "best", "top", "strongest", "winning", "winner",
  "good", "strong", "cheap", "cheapest", "profitable", "performing",
];
const QUALITY_WORST = [
  "worst", "bottom", "weakest", "losing", "poorest",
  "poor", "poorly", "bad", "weak", "worse", "expensive", "dear", "dearest", "costly",
  "underperforming", "failing", "struggling",
];
/* A DECISION TO STOP AN AD is a question about the worst live ads.

   "Top 5 poor ads to kill" came back with the five CHEAPEST ads: "top" was
   read as best, "poor" as worst, and best won the tie. "Top" before a number
   is how many, not which end — and "kill", "switch off", "pause" say which
   end outright, and that only a running ad can be stopped. */
const STOP_WORDS = /\b(kill|killing|turn off|turn it off|switch off|switch it off|shut off|shut down|stop|pause|cut)\b/;
const STOP_PHRASES = /\b(turn|switch|shut)\s+(it\s+)?off\b/g;
const HIGH = ["highest", "high", "largest", "biggest", "most", "maximum", "max"];
const LOW = ["lowest", "low", "smallest", "least", "minimum", "min"];

/* -------------------------------------------------------------------------
   THE WINDOW
   ------------------------------------------------------------------------- */

export function windowIn(text, today) {
  const t = lower(text);
  const named = (from, to, label) => ({ from, to, label, days: Math.round((Date.parse(to) - Date.parse(from)) / 86400000) + 1 });

  if (/\btoday\b/.test(t)) return named(today, today, "today");
  if (/\byesterday\b/.test(t)) return named(addDays(today, -1), addDays(today, -1), "yesterday");
  if (/\bthis month\b/.test(t)) return named(`${today.slice(0, 7)}-01`, today, "this month");

  const n = t.match(/\b(?:last|past)?\s*(\d{1,3})\s*days?\b/);
  if (n) {
    const days = Math.max(1, Math.min(365, Number(n[1])));
    return named(addDays(today, -(days - 1)), today, `the last ${days} days`);
  }
  if (/\b(fortnight|two weeks)\b/.test(t)) return named(addDays(today, -13), today, "the last 14 days");
  if (/\b(week|weekly)\b/.test(t)) return named(addDays(today, -6), today, "the last 7 days");
  if (/\b(month|monthly|30 days)\b/.test(t)) return named(addDays(today, -29), today, "the last 30 days");

  return { ...named(addDays(today, -6), today, "the last 7 days"), assumed: true };
}

/* -------------------------------------------------------------------------
   THE PARSE
   ------------------------------------------------------------------------- */

export function parse(question, { today, data, last } = {}) {
  const raw = String(question || "");
  const t = lower(raw);

  /* WHOLE WORDS ONLY.

     A plain substring test finds "ad" inside "leads", so "why are leads
     slow" was read as a question about ADS, and the receipt under the answer
     said so. Every alias is matched on its own boundaries — and the aliases
     are plain words, so a fixed pattern is safer than escaping them. */
  const has = (word) => {
    let from = 0;
    for (;;) {
      const at = t.indexOf(word, from);
      if (at < 0) return false;
      const before = at === 0 ? "" : t[at - 1];
      const after = t[at + word.length] || "";
      if (!/[a-z0-9]/.test(before) && !/[a-z0-9]/.test(after)) return true;
      from = at + 1;
    }
  };

  // The measure, matched on the LONGEST alias that appears, so "cost per
  // click" is never answered as "cost".
  let measure = null;
  let best = 0;
  Object.entries(ALIASES).forEach(([key, words]) => {
    words.forEach((w) => {
      if (has(w) && w.length > best) {
        best = w.length;
        measure = key;
      }
    });
  });

  let level = null;
  LEVEL_WORDS.some(([key, words]) => words.some((w) => (has(w) ? ((level = key), true) : false)));

  /* The entity, by code first. AD56, AD056 and "ad 56" are the same ad, and
     somebody typing a question is not going to pad it. */
  const codes = [];
  const codeRe = /\b(ad|as|c)\s*[-_]?\s*0*(\d{1,4})\b/gi;
  let m;
  while ((m = codeRe.exec(raw)) !== null) {
    codes.push({ prefix: m[1].toUpperCase(), n: Number(m[2]) });
  }
  const entities = codes.map((c) => resolveCode(c, data)).filter(Boolean);

  // Failing a code, a name: "the testimonial set", "winner", "graveyard".
  if (!entities.length && data) {
    const named = resolveName(t, data);
    if (named) entities.push(named);
  }

  /* Live or paused, where the question says so. The register's own word is
     "Active"; everything else in it — Paused, Inactive, Not started — is a
     thing that is not currently running. */
  /* RUNNING OR NOT RUNNING, which is not the same as one status string.

     The register spells not-running three ways — "Paused" on the rows
     imported from Meta, "Inactive" on the ones the app owns, "Not started"
     on an ad nobody has switched on yet — so matching a literal missed two
     of the three. Not-Active is the test, and it is the question anybody
     actually asks.

     "inactive" also had to be its own word: the whole-word matcher
     correctly refuses to find "active" inside it, so the question came
     through with no status at all. */
  const wantsStop = STOP_WORDS.test(t);
  // "switch off" in "which ads should I switch off" is the decision, not a filter for ads already off.
  const offMeansStatus = has("off") && !STOP_PHRASES.test(t);
  STOP_PHRASES.lastIndex = 0;
  let status = has("inactive") || has("not active") || (has("paused") && !wantsStop) || offMeansStatus || has("stopped") || has("dead")
    ? "Inactive"
    : has("active") || has("live") || has("running") || wantsStop
      ? "Active"
      : null;

  /* A funnel stage, if the question names one. TOF, MOF and BOF are how
     they are typed; nobody writes "top of funnel" into a search box. */
  let stage = STAGE_KEYS.find((k) => has(k)) || null;

  const anyOf = (words) => words.some((w) => new RegExp(`\\b${w}\\b`).test(t));
  const qualityWorst = anyOf(QUALITY_WORST) || wantsStop;
  // "top" only means best when nothing else in the question says worst: "top 5 poor ads" is five of the poor ones.
  const qualityBest = anyOf(QUALITY_BEST.filter((w) => w !== "top")) || (anyOf(["top"]) && !qualityWorst);
  const high = anyOf(HIGH);
  const low = anyOf(LOW);

  /* WHAT THE LAST QUESTION STILL SAYS ABOUT THIS ONE.

     Placed exactly here: after everything this question said has been read,
     and before any of it is resolved. An inherited metric has to arrive
     before the magnitude words are settled, because high is the bad end of
     a cost and the good end of a click rate — carry the metric in after
     that and "and the highest?" following a question about CTR comes back
     with the worst ad in the account. */
  let win = windowIn(t, today);
  const said = {
    measure: !!measure,
    level: !!level,
    entity: !!entities.length,
    status: !!status,
    stage: !!stage,
    window: !win.assumed,
    magnitude: qualityBest || qualityWorst || high || low,
  };
  const from = isFollowUp(raw, said, last) ? carry(said, last, raw) : null;
  if (from) {
    if (from.measure) measure = from.measure;
    if (from.level) level = from.level;
    if (from.status) status = from.status;
    if (from.stage) stage = from.stage;
    if (from.window) win = from.window;
    if (from.entities) entities.push(...from.entities);
  }

  /* A magnitude word is resolved through the metric it is about. With no
     metric named the default is a cost, where high is the bad end — which
     is what "which is high" means when somebody types it about an ad. */
  const wantsLower = !metricOf(measure || DEFAULT_MEASURE)?.want?.startsWith("Higher");
  const magnitudeWorst = high ? wantsLower : low ? !wantsLower : null;

  const wantWorst =
    magnitudeWorst != null
      ? magnitudeWorst
      : qualityWorst && !qualityBest
        ? true
        : /* Nothing in this question says which end, so the last question
             still does. */
          (from?.worst ?? false);
  const wantBest = magnitudeWorst != null ? !magnitudeWorst : qualityBest;

  let intent = "help";
  if (/\b(why|reason|because|what happened|what.s wrong|explain)\b/.test(t)) intent = "why";
  else if (/\b(vs|versus|compare|against)\b/.test(t) && entities.length >= 2) intent = "compare";
  else if (qualityBest || qualityWorst || high || low) intent = "rank";
  else if (/\b(which|list|show me|show|find|any|all)\b/.test(t)) intent = "list";
  else if (said.entity) intent = "entity";
  /* A COUNT IS NOT A MEASUREMENT.

     "How many inactive ads" was answered with a cost per result: the
     phrase matched the value intent, no metric was named, and the default
     took over. Counting things in the register is its own question and it
     is the one most often asked first. */
  else if (/\b(how many|count of|number of)\b/.test(t) && (level || COUNTABLE.some((c) => c.words.some(has)))) intent = "count";
  /* `said.measure` and not `measure`: a metric carried over from the last
     question is not this question asking for one number. Read plainly it
     turned every "and last week?" after a ranking into a total. */
  else if (said.measure || /\b(how much|how many|what is|what.s|total)\b/.test(t)) intent = "value";

  /* A follow-up that produced no intent of its own is still doing whatever
     the last one was doing: "and last week?" after a ranking is a ranking.

     It goes in FRONT of the two fallbacks below, because a carried metric
     would otherwise trip the second of them and turn "and last week?" into
     a request for one number. And it stands down where the question named
     an ad of its own, since that is a question about the ad whatever the
     last one was about. */
  if (from?.intent && intent === "help" && !said.entity) intent = from.intent;

  // A bare "AD056" is a complete question and lands here rather than in help.
  if (intent === "help" && entities.length) intent = "entity";
  if (intent === "help" && measure) intent = "value";


  const limit = Number((t.match(/\btop\s*(\d{1,2})\b/) || t.match(/\b(\d{1,2})\s*(?:ads|ad sets|adsets|best|worst)\b/) || [])[1]) || 5;

  return {
    question: raw,
    intent,
    measure,
    // A diagnosis is about the whole account; naming a level on the receipt
    // would be claiming the question said something it did not.
    level: intent === "why" ? null : level || (entities[0]?.level ?? null),
    entities,
    status,
    stage,
    countable: COUNTABLE.find((c) => c.words.some(has)) || null,
    worst: wantWorst,
    window: win,
    limit: Math.max(1, Math.min(25, limit)),
    /* What was inherited rather than read, so the receipt under the answer
       can say so. A silent inheritance is a wrong answer waiting for the
       one time the reader meant to start again. */
    carried: from?.carried?.length ? from.carried : null,
  };
}

function resolveCode({ prefix, n }, data) {
  const same = (v) => Number(String(v || "").replace(/\D+/g, "")) === n;
  if (prefix === "AD") {
    const ad = (data?.ads || []).find((a) => same(a.number));
    return ad ? { level: "ad", key: ad.id, code: ad.number, label: ad.number, ad } : null;
  }
  if (prefix === "AS") {
    const set = (data?.adsets || []).find((s) => same(s.number));
    return set ? { level: "adset", key: set.id, code: set.number, label: [set.number, set.name].filter(Boolean).join(" ") } : null;
  }
  const camp = (data?.campaigns || []).find((c) => same(c.number));
  return camp ? { level: "campaign", key: camp.id, code: camp.number, label: [camp.number, camp.name].filter(Boolean).join(" ") } : null;
}

function resolveName(t, data) {
  const tryList = (list, level) => {
    let hit = null;
    (list || []).forEach((x) => {
      const name = lower(x.name || "");
      if (!name || name.length < 4) return;
      // Whole words out of the name, so "winner" finds Winner_Male_Broad.
      const parts = name.split(/[^a-z0-9]+/).filter((p) => p.length > 3);
      if (parts.some((p) => t.includes(p))) hit = hit || { level, key: x.id, code: x.number, label: [x.number, x.name].filter(Boolean).join(" ") };
    });
    return hit;
  };
  return tryList(data?.adsets, "adset") || tryList(data?.campaigns, "campaign");
}

/* -------------------------------------------------------------------------
   THE ANSWER
   ------------------------------------------------------------------------- */

const fmtDefault = (n) => String(Math.round(n));

export function showValue(metric, v, fmt = fmtDefault) {
  if (v == null || !Number.isFinite(v)) return "—";
  if (metric?.unit === "pct") return `${v.toFixed(v < 10 ? 2 : 1)}%`;
  if (metric?.unit === "x") return `${v.toFixed(2)}x`;
  if (metric?.unit === "ratio") return v.toFixed(2);
  if (metric?.unit === "money") return fmt(v);
  return Math.round(v).toLocaleString("en-IN");
}

/* The default measure for a level, when the question named none.

   Cost per result, because it is the figure every one of these questions is
   really about — "which ad is best" has never once meant "which ad had the
   most impressions". */
const DEFAULT_MEASURE = "costPerResult";

export function answer(question, ctx = {}) {
  const today = ctx.today;
  const p = parse(question, { today, data: ctx.data, last: ctx.last });
  const fmt = ctx.fmt || fmtDefault;
  const base = { understood: p, kind: p.intent };

  /* The status filter rides along with every level, because "best ACTIVE
     ads" is a different question from "best ads" and the answer should not
     be a list you then have to check one at a time. */
  const wantStatus = p.status
    ? (ad) => (p.status === "Active" ? String(ad.status || "") === "Active" : String(ad.status || "") !== "Active")
    : null;
  const wantStage = p.stage ? (ad) => stageOf(ad, ctx.data).stage === p.stage : null;
  const only =
    wantStatus && wantStage
      ? (ad) => wantStatus(ad) && wantStage(ad)
      : wantStatus || wantStage;
  const build = (level, win, was) =>
    bucketsFor(level, {
      data: ctx.data,
      leadRows: ctx.leadRows,
      spendRows: ctx.spendRows,
      win,
      was,
      only,
    });

  if (p.intent === "why") return whyAnswer(p, ctx, base, fmt);

  if (p.intent === "compare") {
    const level = p.entities[0].level;
    const built = build(level, p.window);
    const rows = p.entities.map((e) => built.rows.find((r) => r.key === e.key)).filter(Boolean);
    if (rows.length < 2) return miss(base, "I could only find one of those in the register.");
    const keys = p.measure ? [p.measure] : ["spend", "results", "costPerResult", "ctr", "optIn", "roas"];
    return {
      ...base,
      kind: "compare",
      ...sayCompare({ rows, keys, p, fmt, valueOf }),
      table: {
        columns: ["Metric", ...rows.map((r) => r.label)],
        rows: keys.map((k) => {
          const met = metricOf(k);
          return [met.label, ...rows.map((r) => showValue(met, valueOf(r, k), fmt))];
        }),
      },
      window: p.window,
    };
  }

  if (p.intent === "entity" && p.entities.length) {
    const e = p.entities[0];
    const built = build(e.level, p.window);
    const row = built.rows.find((r) => r.key === e.key);
    if (!row) {
      return miss(base, `${e.label} is in the register but has no spend or opt-ins in ${p.window.label}.`);
    }
    /* THE TABLE SHOWS THE WINDOW, NOT A DAILY RATE.

       The panel divides volumes by the days in the window so two windows of
       different lengths can be compared. A question about one ad is not a
       comparison — "how did AD066 do this week" wants the week\u2019s spend —
       and the two together printed a headline saying \u20b92,789 spent above a
       row saying \u20b9398. */
    const shown = row.metrics
      .map((mm) => (mm.perDay && mm.total != null ? { ...mm, value: mm.total } : mm))
      .filter((mm) => mm.value != null);
    const flags = shown.filter((mm) => mm.band.key === "bad");
    return {
      ...base,
      kind: "entity",
      ...sayEntity({ row, p, shown, fmt }),
      table: { ...metricTable(shown, fmt), noun: "metrics" },
      entity: row,
      // The film itself, when the thing asked about is a single ad.
      play: row.ad || null,
      window: p.window,
    };
  }

  if (p.intent === "rank" || p.intent === "list") {
    const level = p.level || "ad";
    const measure = p.measure || DEFAULT_MEASURE;
    const met = metricOf(measure);
    if (!met) return miss(base, `I do not have a metric called that.`);
    const built = build(level, p.window);
    const spec = LEVELS[level];

    /* "Which ads are in the red" is a filter, not a ranking.

       And "which ads are NOT in the red" is the same filter turned round —
       which it was not, because the word `red` was matched and the `not` in
       front of it was never read. The question came back with exactly the
       ads it had asked to exclude, headed as though that were the answer.
       Every negation the engine could not see was a wrong answer it could
       not know it was giving. */
    const asked = lower(p.question);
    const redOnly = /\b(red|bad|failing|broken|problem)\b/.test(asked);
    const negated = /\b(not|isn'?t|aren'?t|except|excluding|other than|apart from|besides|without)\b/.test(asked);
    let pool = built.rows;
    if (redOnly) {
      pool = pool.filter((r) => {
        const inRed = metricAt(r, measure)?.band.key === "bad";
        return negated ? !inRed : inRed;
      });
    }

    /* An empty filter is a finding, not a failure. Sent on to the ranker it
       comes back as "nothing has enough behind it to judge", which is a
       sentence about missing evidence — said in the one case where the
       evidence is complete and the answer is none. */
    if (redOnly && !pool.length) {
      /* Judged means the metric has a band on it — an ad the line cannot be
         held against is neither in the red nor clear of it. */
      const judged = built.rows.filter((r) => {
        const key = metricAt(r, measure)?.band?.key;
        return key && key !== "none";
      });
      if (judged.length) {
        return {
          ...base,
          kind: "none",
          ...sayNoneRed({ p, spec, metric: met, judged: judged.length, negated }),
        };
      }
    }

    const { rows, thin } = rank(pool, measure, { best: !p.worst, minSpend: ctx.minSpend ?? 500 });
    if (!rows.length) {
      return miss(
        base,
        `Nothing at the ${spec.one} level has enough behind it to rank on ${met.label.toLowerCase()} in ${p.window.label}` +
          `${thin.length ? ` — ${thin.length} were too thin to judge.` : "."}`,
      );
    }

    const top = rows.slice(0, p.limit);
    const leader = top[0];
    return {
      ...base,
      kind: "rank",
      ...sayRank({
        p,
        spec,
        metric: met,
        top,
        thin,
        fmt,
        valueOf: (r) => valueOf(r, measure),
        bandKeyOf: (r) => metricAt(r, measure)?.band.key || "none",
        filtered: redOnly,
        negated,
        floor: floorFor(measure),
        /* The runner-up, so the writer can say whether the leader is actually
           ahead of it or merely printed above it. */
        runnerUp: top[1] || null,
      }),
      table: {
        columns: [spec.one === "ad" ? "Ad" : spec.one.replace(/^./, (c) => c.toUpperCase()), met.label, "Spend", "Opt-ins", "Leads"],
        rows: top.map((r) => [
          r.label,
          showValue(met, valueOf(r, measure), fmt),
          fmt(r.totals.spend),
          String(r.totals.leads),
          String(r.totals.paid),
        ]),
        bands: top.map((r) => metricAt(r, measure)?.band.key || "none"),
        // What the fold offers to open, in the reader's own nouns.
        noun: top.length === 1 ? spec.one : spec.many,
        /* The typed code for each row, so a follow-up can be offered that
           the parser will actually take back. */
        codes: top.map((r) => r.ad?.number || String(r.label).split(/s+/)[0] || null),
        /* The ad behind each row, where the row IS one. A headline or an
           ad set covers several and there is no single film to play. */
        plays: top.map((r) => r.ad || null),
      },
      window: p.window,
    };
  }

  /* A COUNT.

     Two quite different questions wear the same words. "How many ads have
     I got" is about the REGISTER and is answered whether or not anything
     spent; "how many leads today" is about the rows that arrived in a
     window. Both are counts and neither is a metric. */
  if (p.intent === "count") {
    if (p.countable) {
      const built = build("ad", p.window);
      const totals = built.rows.reduce(
        (acc, r) => {
          Object.keys(acc).forEach((k) => {
            if (r.totals[k] != null) acc[k] = (acc[k] || 0) + r.totals[k];
          });
          return acc;
        },
        { leads: 0, paid: 0, converted: 0, spend: 0 },
      );
      const n = p.countable.of(totals) || 0;
      return {
        ...base,
        kind: "count",
        ...sayCount({ p, n, totals, fmt }),
        table: null,
        window: p.window,
      };
    }

    /* The register's own tally. Deliberately NOT filtered by the window:
       "how many ads have I got" is a question about the account, and an ad
       that spent nothing this week is still an ad you own. */
    const level = p.level || "ad";
    const spec = LEVELS[level];
    const all = (ctx.data?.ads || []).filter((a) => !wantStage || wantStage(a));
    const live = all.filter((a) => String(a.status || "") === "Active");
    const chosen = p.status ? all.filter(wantStatus) : all;

    /* Levels above the ad are counted as themselves, not as their ads. */
    const universe =
      level === "adset"
        ? (ctx.data?.adsets || []).length
        : level === "campaign"
          ? (ctx.data?.campaigns || []).length
          : null;

    const spent = build(level, p.window).rows.length;
    return {
      ...base,
      kind: "count",
      ...sayTally({ p, spec, universe, all: all.length, chosen: chosen.length, live: live.length, spent }),
      table: null,
      window: p.window,
    };
  }

  if (p.intent === "value") {
    const measure = p.measure || DEFAULT_MEASURE;
    const met = metricOf(measure);

    /* ONE FIGURE, BUT WHOSE.

       "How much did it spend?" following a question about AD056 carried
       the ad on to the receipt and then answered for the whole account.
       The number was right about something nobody had asked about, which
       is the hardest kind of wrong answer to catch: every figure in it
       checks out. Where the question names a thing, the figure is that
       thing's. */
    const of = p.entities[0] || null;
    if (of) {
      const rows = build(of.level, p.window).rows;
      const row = rows.find((r) => r.key === of.key);
      if (!row) {
        return miss(base, `${of.label} is in the register but has no spend or opt-ins in ${p.window.label}.`);
      }
      return {
        ...base,
        kind: "value",
        ...sayValue({ metric: met, value: met.of(row.totals), totals: row.totals, p, fmt, of }),
        table: null,
        play: row.ad || null,
        window: p.window,
      };
    }

    const built = build("ad", p.window);
    const all = built.rows.reduce(
      (acc, r) => {
        Object.keys(acc).forEach((k) => {
          if (r.totals[k] != null) acc[k] = (acc[k] || 0) + r.totals[k];
        });
        return acc;
      },
      { spend: 0, impressions: 0, reach: 0, clicks: 0, linkClicks: null, lpViews: null, leads: 0, paid: 0, converted: 0, revenue: 0, value: 0, videoPlays: null, videoThruplays: null },
    );
    const v = met.of(all);
    return {
      ...base,
      kind: "value",
      ...sayValue({ metric: met, value: v, totals: all, p, fmt }),
      table: null,
      window: p.window,
    };
  }

  return miss(base, null);
}

function metricTable(rows, fmt) {
  return {
    columns: ["Metric", "Value", "Band"],
    rows: rows.map((mm) => [mm.label, showValue(mm, mm.value, fmt), mm.band.key === "none" ? "—" : mm.band.label]),
    bands: rows.map((mm) => mm.band.key),
  };
}

/* "Why" hands the question to the diagnosis the page already runs, rather
   than to a second opinion that could disagree with the panel above it. */
function whyAnswer(p, ctx, base, fmt) {
  const today = ctx.today;
  const minute = ctx.minute ?? minuteNow();
  const pace = pacePoint(ctx.leadRows, { today, minute, days: 7 });
  const sets = setPace(ctx.leadRows, ctx.data, { today, minute, days: 7 });
  const wins = splitWindows(today, { recent: 3, prior: 7 });
  const prior = totalsIn(ctx.leadRows, ctx.spendRows, wins.prior);
  const recent = totalsIn(ctx.leadRows, ctx.spendRows, wins.recent);
  const split = factorSplit(prior, recent, { through: "paid" });
  const list = findings({
    pace,
    sets,
    split: split.ok ? split : null,
    mix: setMix(ctx.leadRows, ctx.spendRows, ctx.data, wins.prior, wins.recent),
    freq: { before: prior.frequency, now: recent.frequency },
    health: dataHealth(ctx.leadRows, ctx.spendRows, today),
    moved: movers(ctx.leadRows, ctx.spendRows, ctx.data, wins.prior, wins.recent),
    totals: { recent, prior },
    bands: ctx.bands,
    setLabelOf: ctx.setLabelOf,
    fmt,
  });

  if (!list.length) return miss(base, "Nothing has moved enough to explain.");
  return {
    ...base,
    kind: "why",
    headline: list[0].headline,
    detail: [list[0].detail, ...list.slice(1, 3).map((f) => `${f.headline} — ${f.detail}`)],
    findings: list.slice(0, 5),
    curve: curves(ctx.leadRows, { today, days: 7 }),
    window: { ...wins.recent, label: `${wins.recent.from} to ${wins.recent.to}` },
  };
}

function miss(base, why) {
  return {
    ...base,
    kind: "miss",
    headline: why || "I did not understand that one.",
    detail: [
      "I answer questions about the figures in this register. Name a metric, a level, an ad or ad set number, and a period — any of them, in any order.",
    ],
    table: null,
    examples: EXAMPLES,
  };
}

export const EXAMPLES = [
  "why are leads slow today",
  "best ads by CTR last 14 days",
  "worst ad sets by cost per lead",
  "AD056",
  "which headline has the best opt-in rate",
  "AS009 vs AS010",
  "what is my CPM this month",
  "which ads are in the red on frequency",
];

// Every metric the engine will answer to, for the help panel — built from the
// table itself so it can never drift from what is actually answerable.
export const ANSWERABLE = METRICS.map((m) => ({ key: m.key, label: m.label, aliases: ALIASES[m.key] || [] }));

/* ==========================================================================
   WHAT IT CAN ANSWER TODAY, WHICH IS NOT WHAT IT COULD ANSWER LAST WEEK

   The engine's reach is a function of the data underneath it, not of what was
   written into it. A level with one bucket cannot be ranked; a metric whose
   denominator has never been pulled cannot be asked about at all. So both are
   worked out from the rows that are actually there, and the panel says which
   — an account that has just had landing page views arrive for the first time
   should be TOLD that two new questions are now answerable, not left to
   discover it by typing one and being refused.

   The suggestions are built the same way, and out of the account's own names.
   "worst ad sets by cost per lead" is a manual; "AS006 is your dearest set —
   ask about it" is the thing you were going to do next anyway.
   ========================================================================== */

const CAPABILITY = [
  { key: "video", label: "video hook and hold", needs: (t) => t.videoPlays > 0, asks: ["best ads by hold rate", "worst ads by hook rate"] },
  { key: "page", label: "the landing page steps", needs: (t) => t.lpViews > 0, asks: ["worst ads by lp load rate", "best headline by opt-in rate"] },
  { key: "clicks", label: "click rate and cost per click", needs: (t) => t.linkClicks > 0, asks: ["best ads by ctr last 14 days", "worst ad sets by cpc"] },
  { key: "auction", label: "the auction — CPM and frequency", needs: (t) => t.impressions > 0, asks: ["which ads are in the red on frequency"] },
];

export function capabilities(ctx = {}) {
  const today = ctx.today;
  const win = windowIn("last 14 days", today);
  const built = bucketsFor("ad", {
    data: ctx.data,
    leadRows: ctx.leadRows,
    spendRows: ctx.spendRows,
    win,
  });

  const totals = built.rows.reduce(
    (acc, r) => {
      ["impressions", "linkClicks", "lpViews", "videoPlays", "spend", "paid"].forEach((k) => {
        if (r.totals[k] != null) acc[k] = (acc[k] || 0) + r.totals[k];
      });
      return acc;
    },
    { impressions: 0, linkClicks: 0, lpViews: 0, videoPlays: 0, spend: 0, paid: 0 },
  );

  // A level is only answerable once there is more than one of it to compare.
  const levels = Object.keys(LEVELS).filter((key) => {
    const rows = bucketsFor(key, {
      data: ctx.data,
      leadRows: ctx.leadRows,
      spendRows: ctx.spendRows,
      win,
    }).rows;
    return rows.length > 1;
  });

  const have = CAPABILITY.filter((c) => c.needs(totals));
  const missing = CAPABILITY.filter((c) => !c.needs(totals));
  return { totals, levels, have, missing, ads: built.rows.length };
}

/* Suggestions out of the account itself.

   Every one of them is a question this engine will actually answer — they are
   generated from the same parse the answers use, so a suggestion can never be
   a promise the engine then breaks. */
export function suggest(ctx = {}, { limit = 5 } = {}) {
  const today = ctx.today;
  const out = [];
  const add = (q) => {
    if (q && !out.includes(q) && out.length < limit) out.push(q);
  };

  add("why are leads slow today");

  const win = windowIn("last 7 days", today);
  const build = (level) =>
    bucketsFor(level, {
      data: ctx.data,
      leadRows: ctx.leadRows,
      spendRows: ctx.spendRows,
      win,
    }).rows;

  // The dearest ad set, by name, because that is the next thing anybody asks.
  const sets = build("adset");
  const dearSet = rank(sets, "costPerResult", { best: false }).rows[0];
  if (dearSet) add(String(dearSet.label).split(/\s+/)[0]);

  const ads = build("ad");
  const dearAd = rank(ads, "costPerResult", { best: false }).rows[0];
  const cheapAd = rank(ads, "costPerResult", { best: true }).rows[0];
  if (dearAd && cheapAd && dearAd.key !== cheapAd.key) add(`${cheapAd.label} vs ${dearAd.label}`);

  const cap = capabilities(ctx);
  cap.have.forEach((c) => c.asks.forEach(add));
  if (cap.levels.includes("headline")) add("best headline by cost per lead");
  add("worst ad sets by cost per lead");

  return out.slice(0, limit);
}

/* The next question, off the back of the answer just given.

   A chat whose every reply is a dead end gets used twice. These are the
   questions the answer itself raises — and, like the suggestions, they are
   only ever ones the engine can take. */
export function followUps(reply) {
  /* One of these is deliberately a fragment. The engine now answers
     continuations — "and last week?" keeps the metric, the level and the
     direction of the question above it — and nobody discovers that by
     being told. They discover it by clicking one and watching it work. */
  const out = [];
  const add = (q) => {
    if (q && !out.includes(q) && out.length < 3) out.push(q);
  };
  const codes = reply?.table?.codes || [];
  // Advice names its own next questions (see advisor.js).
  if (reply?.kind === "advice") return (reply.next || []).slice(0, 3);

  if (reply?.kind === "rank") {
    add("and last week?");
    if (codes[0]) add(codes[0]);
    if (codes[0] && codes[1]) add(`${codes[0]} vs ${codes[1]}`);
    const m = reply.understood?.measure;
    if (m && m !== "costPerResult") add("worst ads by cost per lead");
    else add("best ads by ctr last 14 days");
  }

  if (reply?.kind === "entity") {
    const code = reply.understood?.entities?.[0]?.code;
    add("how much did it spend?");
    if (code) add(`${code} last 30 days`);
    // What it is worst on, so the next question is the useful one.
    const worst = (reply.entity?.metrics || []).filter((m) => m.band.key === "bad").sort((a, b) => b.stars - a.stars)[0];
    if (worst) add(`worst ads by ${worst.label.toLowerCase()}`);
    add("worst ad sets by cost per lead");
  }

  if (reply?.kind === "why") {
    add("worst ad sets by cost per lead");
    add("which ads are in the red on frequency");
    add("best ads by ctr last 14 days");
  }

  return out;
}
