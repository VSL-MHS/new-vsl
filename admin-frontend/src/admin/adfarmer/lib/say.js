/* ==========================================================================
   SAY — turning computed facts into English somebody wants to read

   The engine's answers were assembled rather than written. A headline, then
   a comma-separated dump of totals, then a note about what was excluded:
   three true fragments sitting next to each other, none of them referring to
   any of the others. That reads like a database with a sentence wrapped round
   it, because that is what it was.

   WHAT MAKES AN ANSWER FEEL ANSWERED

   Four things, and none of them is more data:

     1. A NUMBER IS NOT AN ANSWER UNTIL IT HAS SOMETHING TO SIT AGAINST.
        "AD046 costs 1,181" is a fact. "AD046 costs 1,181, against 840 at the
        other end of the same list, and your own line is 1,000" is an answer,
        and the reader has stopped needing to ask the next question.

     2. THE SENTENCES HAVE TO KNOW ABOUT EACH OTHER. The second one picks up
        where the first left off — "it has taken", "that is", "the one to look
        at first" — rather than restating the subject and starting again.

     3. THE SHAPE OF THE DATA CHOOSES THE WORDS. A runaway leader and a
        photo-finish are different findings and cannot share a sentence; one
        ad in the red and nine in the red are different mornings.

     4. IT SAYS WHAT IT LEFT OUT, in the same voice as the rest, rather than
        as a footnote in a smaller font.

   AND EVERY FIGURE IS STILL COMPUTED. This file chooses words, never numbers.
   Nothing in here can arrive at a value that the engine did not hand it,
   which is the whole reason the app can put its answers next to its tables
   and let you check.
   ========================================================================== */

import { bandOf, metricOf } from "./metrics.js";
import { evidenceName, needsAbout, separation } from "./confidence.js";

/* -------------------------------------------------------------------------
   THE SMALL WORDS

   English needs these and template strings do not have them: a list that
   ends in "and", a plural that agrees, a comparison that knows it is talking
   about a fall rather than a rise.
   ------------------------------------------------------------------------- */

export const listOf = (items, join = "and") => {
  const list = (items || []).filter(Boolean).map(String);
  if (!list.length) return "";
  if (list.length === 1) return list[0];
  if (list.length === 2) return `${list[0]} ${join} ${list[1]}`;
  return `${list.slice(0, -1).join(", ")} ${join} ${list[list.length - 1]}`;
};

export const count = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// Small numbers read as words in prose and as digits in a table. "Three ads"
// is a sentence; "3 ads" is a cell that wandered into one.
const WORDS = [
  "no", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten",
  "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen", "twenty",
];
export const spell = (n) => (Number.isInteger(n) && n >= 0 && n <= 20 ? WORDS[n] : String(n));

// A sentence that opens with a numeral reads as a fragment of a table.
// Past twenty the digits are clearer, so the sentence gets a word in front.
export const opens = (n) => (Number.isInteger(n) && n >= 0 && n <= 20 ? sentence(WORDS[n]) : `Another ${n}`);

/* A METRIC'S NAME IN THE MIDDLE OF A SENTENCE.

   `label.toLowerCase()` gave "ctr (link) at 0.68%" and "your cpm this
   month", which is the app mispronouncing its own vocabulary. An acronym
   is a name and keeps its capitals wherever it lands; the ordinary words
   around it come down. */
export const inline = (label) =>
  String(label || "")
    .split(" ")
    .map((word) => {
      const bare = word.replace(/[^A-Za-z0-9]/g, "");
      /* All-caps is an acronym (CTR, ROAS); a capital with digits in it is a
         coined name (Purchase199). Both keep their shape mid-sentence. */
      const acronym = bare.length >= 2 && bare === bare.toUpperCase() && /[A-Z]/.test(bare);
      const coined = /[A-Z]/.test(bare) && /[0-9]/.test(bare);
      return acronym || coined ? word : word.toLowerCase();
    })
    .join(" ");

/* WHEN, AS IT GOES INTO A SENTENCE.

   "over the last 7 days" reads; "over this month" and "over today" do
   not. The windows that already name themselves as a period need no
   preposition in front of them. */
export const when = (label) => (String(label || "").startsWith("the ") ? `over ${label}` : label);

export const sentence = (s) => {
  const t = String(s || "").trim();
  if (!t) return "";
  return t[0].toUpperCase() + t.slice(1);
};

/* How much bigger one figure is than another, in the direction that is worth
   saying. Returns null when the comparison would be noise. */
export function gapBetween(a, b) {
  if (!Number.isFinite(a) || !Number.isFinite(b) || !b) return null;
  const ratio = a / b;
  if (ratio > 1.08) return { word: "more", times: ratio, pct: Math.round((ratio - 1) * 100) };
  if (ratio < 0.92) return { word: "less", times: 1 / ratio, pct: Math.round((1 - ratio) * 100) };
  return null;
}

/* -------------------------------------------------------------------------
   WHERE A FIGURE SITS AGAINST THE ACCOUNT'S OWN LINE

   The bands are what turn a measurement into a judgement, so the phrase that
   names them is the most re-used sentence fragment in the file. It says the
   THRESHOLD, not just the colour: "over your ₹1,000 line" tells you what to
   aim at, where "in the red" only tells you to worry.
   ------------------------------------------------------------------------- */

const LINES = {
  costPerResult: { bad: 1700, dir: "under" }, // the account's kill line — see metrics.js
  costPerPurchase: { bad: 1000, dir: "under" },
  ctr: { bad: 1, dir: "over" },
  cpc: { bad: 20, dir: "under" },
  cpm: { bad: 400, dir: "under" },
  lpLoadRate: { bad: 70, dir: "over" },
  optIn: { bad: 1, dir: "over" },
  hook: { bad: 20, dir: "over" },
  hold: { bad: 30, dir: "over" },
  costPerLpView: { bad: 20, dir: "under" },
  roas: { bad: 1, dir: "over" }, // below 1.00 the ad cost is not paid back - higher is better, see lib/roas.js
  frequency: { bad: 4, dir: "under" },
};

export function againstLine(metricKey, value, fmt = String) {
  const metric = metricOf(metricKey);
  if (!metric || value == null || !Number.isFinite(value)) return null;
  const band = bandOf(metric, value);
  if (band.key === "none") return null;

  const line = LINES[metricKey];
  const at = line
    ? metric.unit === "money"
      ? fmt(line.bad)
      : metric.unit === "pct"
        ? `${line.bad}%`
        : metric.unit === "x"
          ? `${line.bad}x`
          : String(line.bad)
    : null;

  if (band.key === "good") return line ? `comfortably ${line.dir} your ${at} line` : "inside your own band";
  if (band.key === "watch") return line ? `close to your ${at} line` : "in the watch band";
  return line ? `the wrong side of your ${at} line` : "in the red";
}

/* -------------------------------------------------------------------------
   THE ANSWERS
   ------------------------------------------------------------------------- */

const show = (metric, value, fmt) => {
  if (value == null || !Number.isFinite(value)) return "—";
  if (metric.unit === "pct") return `${value.toFixed(value < 10 ? 2 : 1)}%`;
  if (metric.unit === "x") return `${value.toFixed(2)}x`;
  if (metric.unit === "ratio") return value.toFixed(2);
  if (metric.unit === "money") return fmt(value);
  return Math.round(value).toLocaleString("en-IN");
};

/* A RANKING.

   The sentence people actually want is "which one, how much, and how far
   from the rest" — so the spread between the two ends is in the headline
   rather than buried under the table, and the second sentence is the
   leader's own story rather than a repeat of the first. */
/* A metric the reader did not name has to say so.

   "Which ads has best conversion" was answered on cost per result — right
   arithmetic, wrong question — and the only place that was admitted was a
   chip in the receipt underneath. The default is a reasonable guess and it
   is still a guess, so it introduces itself and says how to override it. */
export const assumedMetric = (p, metric) =>
  p.measure
    ? null
    : `You did not name a metric, so this is on ${inline(metric.label)} — say the one you want and I will rank on that instead.`;

/* THE WORD FOR THE END OF A LIST, in the units the metric is in.

   "Worst on cost per result" is true and reads like a school report. The
   thing a dear ad IS, is dear — and somebody who asked for the high one
   should see their own word come back rather than have to translate. */
/* A metric with no better direction — amount spent above all — has no
   cheapest or best end, only a high one and a low one. Ranked in rupees it
   used to come back as "your cheapest ad on amount spent" for the ad that
   had spent the MOST, which is the opposite of what "burning money" asked. */
const neutral = (metric) => !/^(Lower|Higher)/.test(metric.want || "");

const end = (metric, worst, leaderHigher) =>
  neutral(metric)
    ? leaderHigher
      ? "highest"
      : "lowest"
    : metric.unit === "money"
      ? worst
        ? "dearest"
        : "cheapest"
      : worst
        ? "worst"
        : "best";

const compared = (metric, worst, leaderHigher) =>
  neutral(metric)
    ? leaderHigher
      ? "more"
      : "less"
    : // Money compares as money: 91% cheaper, not 91% better.
      metric.unit === "money"
      ? worst
        ? "dearer"
        : "cheaper"
      : worst
        ? "worse"
        : "better";

export function sayRank({ p, spec, metric, top, thin, fmt, valueOf, bandKeyOf, filtered, negated, floor, runnerUp }) {
  const leader = top[0];
  const tail = top[top.length - 1];
  const lead = valueOf(leader);
  const last = valueOf(tail);
  const worst = p.worst;
  const lowerWins = metric.want.startsWith("Lower");
  const leaderHigher = !(lead < last);

  const which = [p.stage ? p.stage.toUpperCase() : null, p.status ? p.status.toLowerCase() : null, spec.one]
    .filter(Boolean)
    .join(" ");

  /* A runaway and a photo-finish are different findings, and which one this
     is used to be settled by an eight per cent rule.

     Eight per cent between two ads with half a million impressions behind
     them is a real difference; eight per cent between two with two payments
     each is a coin landing twice. The threshold could not tell them apart
     because it never looked at how much evidence there was, which is the
     only thing that decides it. Now the leader is compared with the runner-
     up properly, and the per-cent gap is kept only for the metrics where
     that comparison cannot be made. */
  const sep = runnerUp ? separation(leader, runnerUp, metric.key) : null;
  const spread = top.length > 1 ? gapBetween(Math.max(lead, last), Math.min(lead, last)) : null;
  const close = top.length > 1 && (sep ? !sep.clear : !spread);

  /* "Which ads are in the red" is a filter, and its answer is HOW MANY
     came back — not which of them happens to sit at the top of a list
     every member of which failed the same test. */
  const headline = filtered
    ? `${opens(top.length)} ${top.length === 1 ? spec.one : spec.many} ${top.length === 1 ? "is" : "are"} ` +
      `${negated ? "clear of the red" : "in the red"} on ` +
      `${inline(metric.label)} ${when(p.window.label)}: ${listOf(top.map((r) => r.label))}. ` +
      `${leader.label} is the ${end(metric, p.worst, leaderHigher)} of them at ${show(metric, lead, fmt)}.`
    : close
      ? /* Named, but not crowned. The leader really is at the top of the list;
           what it is not is distinguishable from the one under it, and saying
           so is the difference between a ranking and a reading of noise. */
        `${leader.label} is ${end(metric, worst, leaderHigher)} on ${inline(metric.label)} ${when(p.window.label)} at ` +
        `${show(metric, lead, fmt)}, but not by enough to call — ` +
        `${runnerUp ? `${runnerUp.label} at ${show(metric, valueOf(runnerUp), fmt)} is ` : "the rest are "}` +
        `inside the noise of the counts behind ${runnerUp ? "them" : "it"}.`
    : `${leader.label} is your ${end(metric, worst, leaderHigher)} ${which} on ${inline(metric.label)} ` +
      `${when(p.window.label)}, at ${show(metric, lead, fmt)}${
        spread ? ` — ${spread.pct}% ${compared(metric, worst, leaderHigher)} than ${tail.label} at the other end of this list` : ""
      }.`;

  const detail = [];

  /* What it would take to settle it.

     "Too close to call" leaves the reader holding a refusal, and the next
     question is always how much longer to wait. Both standard errors scale
     as one over the root of the count, so the shortfall squares — which is
     a number the engine can work out and a reader cannot. */
  /* Not on a filtered list. There the headline counts what came back and
     crowns nobody, so a sentence about whether the top two can be told
     apart is answering a question the reader was never asked. */
  if (close && sep && !filtered) {
    const about = needsAbout(sep);
    const need = about && {
      have: sep.thinnest.toLocaleString("en-IN"),
      want: about.wanted.toLocaleString("en-IN"),
    };
    if (need) {
      detail.push(
        `The thinner of the two has ${need.have} ${evidenceName(sep.on)} behind it; it would take something ` +
          `nearer ${need.want} before a gap this size stood up.`,
      );
    }
  }

  // The leader's own story, picking up from the headline rather than restating it.
  const line = againstLine(metric.key, lead, fmt);
  const money = `It has taken ${fmt(leader.totals.spend)}`;
  const turned = leader.totals.leads
    ? ` and turned ${count(leader.totals.leads, "opt-in")} into ${count(leader.totals.paid, "lead")}`
    : " and brought nothing in yet";
  detail.push(`${money}${turned}.`);

  /* The band belongs to the RANKED metric and gets its own sentence.
     Hung on the end of the spend-and-payments one it read as "1 payment,
     which puts it comfortably over your 20% line" — and the 20% line is
     the hook rate's. A clause has to sit next to the thing it is about. */
  if (line) detail.push(`Its ${inline(metric.label)} is ${line}.`);

  // How much of the list is in trouble, which is a different question from
  // which one is worst.
  /* On a FILTERED list every row is red by construction and the headline
     has already counted them, so saying it again is the answer repeating
     itself in a smaller voice. */
  const reds = filtered ? [] : top.filter((r) => bandKeyOf(r) === "bad");
  if (reds.length && reds.length === top.length) {
    // Every one of them. Saying "five of the five" makes the reader do the
    // subtraction to find out that the answer is none left over.
    detail.push(`All ${spell(top.length)} shown are in the red on this.`);
  } else if (reds.length > 1) {
    detail.push(
      `${opens(reds.length)} of the ${spell(top.length)} shown are in the red on this: ${listOf(reds.map((r) => r.label))}.`,
    );
  } else if (reds.length === 1 && reds[0] !== leader) {
    detail.push(`${reds[0].label} is the only other one in the red on this.`);
  }

  /* THE ONES THAT LOOK WORSE AND ARE NOT IN THE LIST.

     A ranking excludes rows with too little evidence behind them, which is
     right — one payment on ₹242 is a cost per result of ₹242 and it means
     nothing. But "ten ads are not in this list" hid the fact that four of
     them looked DEARER than the ad the headline had just crowned, and the
     reader who knows their own account sees the answer name the wrong ad
     and has no way to find out why.

     So the near misses are named, with their figures and with the rule that
     kept them out. The floor is still enforced — the difference is that the
     reader can now see what it cost them. */
  const beats = (v) =>
    Number.isFinite(v) && (worst ? (lowerWins ? v > lead : v < lead) : lowerWins ? v < lead : v > lead);
  const missed = (thin || [])
    .map((r) => ({ r, v: valueOf(r), why: r.why }))
    .filter((x) => beats(x.v))
    .sort((a, b) => (worst ? (lowerWins ? b.v - a.v : a.v - b.v) : lowerWins ? a.v - b.v : b.v - a.v));

  if (missed.length) {
    const named = missed.slice(0, 3);
    const one = named.length === 1;
    /* The counts come off the row rather than out of the reason string, so
       the noun is written once at the end and agrees with itself. Three
       reasons spliced together gave "4 payments, 2 payments and 2 payments",
       and one of them was "1 payments". */
    const behind = floor ? named.map((x) => Math.round(x.r.totals[floor.field] ?? 0)) : [];
    const evidence = floor
      ? ` but ${one ? "has" : "have"} ${listOf(behind.map(String))} ` +
        `${behind.length === 1 && behind[0] === 1 ? floor.of.replace(/s$/, "") : floor.of} behind ${one ? "it" : "them"}` +
        ` — ${inline(metric.label)} needs ${spell(floor.min)} before it means anything`
      : "";
    detail.push(
      `${listOf(named.map((x) => `${x.r.label} at ${show(metric, x.v, fmt)}`))} ` +
        `${one ? "looks" : "look"} ${worst ? "worse" : "better"} still,${evidence}.`,
    );
  }

  const rest = (thin?.length || 0) - missed.length;
  if (rest > 0) {
    detail.push(
      `${opens(rest)} other ${rest === 1 ? spec.one : spec.many} ${rest === 1 ? "is" : "are"} ` +
        `not in this list — too little behind ${rest === 1 ? "it" : "them"} to judge yet.`,
    );
  }

  const assumed = assumedMetric(p, metric);
  if (assumed) detail.push(assumed);

  return { headline, detail };
}

/* ONE THING, LOOKED AT.

   The old version led with a comma-separated dump and then listed every red
   metric with equal weight. Nine reds is not nine problems — it is usually
   one problem and eight symptoms, and the one worth naming is the highest-
   priority metric furthest up the funnel, because everything below it
   inherits the fault. */
/* NOTHING CAME BACK, AND NOTHING IS AN ANSWER

   "Which ads are not in the red" asked of a list where every ad is in the
   red came back as "nothing has enough behind it to rank" — a sentence
   about missing evidence, offered where the evidence was complete and the
   answer was none. The reader is left thinking the register is short of
   data when what it is short of is good ads. */
export function sayNoneRed({ p, spec, metric, judged, negated }) {
  const them = judged === 1 ? spec.one : spec.many;
  return {
    headline: negated
      ? `Every ${spec.one} I can judge is in the red on ${inline(metric.label)} ${when(p.window.label)} — ` +
        `all ${spell(judged)} of them. Not one is clear of your line.`
      : `No ${spec.one} is in the red on ${inline(metric.label)} ${when(p.window.label)}. ` +
        `All ${spell(judged)} ${them} I can judge are the right side of your line.`,
    detail: [],
    table: null,
  };
}

export function sayEntity({ row, p, shown, fmt }) {
  const cost = shown.find((m) => m.key === "costPerResult");
  const line = cost ? againstLine("costPerResult", cost.value, fmt) : null;

  const headline =
    `${row.label} has taken ${fmt(row.totals.spend)} ${when(p.window.label)}` +
    (row.totals.leads
      ? ` and turned ${count(row.totals.leads, "opt-in")} into ${count(row.totals.paid, "lead")}` +
        (cost?.value != null ? ` at ${fmt(cost.value)} each${line ? `, ${line}` : ""}` : "")
      : " and has brought nothing in yet") +
    ".";

  const detail = [];
  const reds = shown.filter((m) => m.band.key === "bad").sort((a, b) => b.stars - a.stars || a.n - b.n);

  if (!reds.length) {
    detail.push("Nothing on it is in the red against your own thresholds.");
  } else if (reds.length === 1) {
    const r = reds[0];
    detail.push(`One thing is in the red: ${inline(r.label)} at ${show(r, r.value, fmt)}, where you want ${r.want.toLowerCase()}.`);
  } else {
    const first = reds[0];
    detail.push(
      `${sentence(spell(reds.length))} things on it are in the red: ${listOf(
        reds.slice(0, 4).map((r) => `${inline(r.label)} at ${show(r, r.value, fmt)}`),
      )}${reds.length > 4 ? `, and ${spell(reds.length - 4)} more` : ""}.`,
    );
    /* The one to look at first is the highest-priority metric nearest the top
       of the funnel: a click rate under the line makes everything downstream
       of it look bad whether or not anything downstream is wrong. */
    detail.push(
      `${first.label} is where to start — it is ${first.stars === 5 ? "one of your five-star metrics" : "the highest-priority one here"}, ` +
        `and every step below it inherits whatever it is doing.`,
    );
  }

  if (row.ads?.length > 1) {
    detail.push(`This covers ${count(row.ads.length, "ad")}: ${listOf(row.ads)}.`);
  }

  return { headline, detail };
}

/* A SINGLE FIGURE.

   Nobody asks "what is my CPM" wanting only the number — they are asking
   whether it is a problem, so the band comes first and the arithmetic second.
   The formula stays because a figure you cannot reproduce is a figure you
   end up arguing with. */
export function sayValue({ metric, value, totals, p, fmt, of }) {
  /* WHOSE FIGURE IT IS.

     "How much did it spend?" asked straight after "AD056" carried the ad
     forward on the receipt and then answered for the whole account — a
     wrong number under a heading that named the right ad. A figure about
     one ad has to say the ad in the sentence, so that the one thing the
     reader checks is the one thing that can go wrong. */
  const whose = of ? of.label : null;
  const line = againstLine(metric.key, value, fmt);
  /* "Your amount spent over the last 14 days is ₹2,10,689" is a label read
     aloud. Spend is a thing you did, and it has a verb. */
  const headline =
    metric.key === "spend"
      ? `${whose || "You"} spent ${show(metric, value, fmt)} ${when(p.window.label)}.`
      : `${whose ? `${whose}'s` : "Your"} ${inline(metric.label)} ${when(p.window.label)} is ` +
        `${show(metric, value, fmt)}${line ? `, ${line}` : ""}.`;

  const detail = [];
  if (metric.formula && metric.formula !== "—") {
    detail.push(`${metric.tells}, worked out as ${metric.formula.toLowerCase()}.`);
  }

  /* The context line names the OTHER two figures. Asked about spend, it was
     printing the same rupee total twice in three lines — the second time
     introduced as though it were new. */
  detail.push(
    metric.key === "spend"
      ? `That bought ${count(totals.leads, "opt-in")} and ${count(totals.paid, "lead")}.`
      : `${whose ? `Over that window ${whose} took` : "Across the account that window is"} ` +
        `${fmt(totals.spend)}${whose ? "" : " of spend"}, ${count(totals.leads, "opt-in")} ` +
        `and ${count(totals.paid, "lead")}.`,
  );
  return { headline, detail };
}

/* TWO THINGS, SIDE BY SIDE.

   The answer to "A or B" is not two columns of figures — it is which one,
   and by how much, on the measure that decides it. */
export function sayCompare({ rows, keys, p, fmt, valueOf }) {
  const decider = metricOf(p.measure || "costPerResult");
  const values = rows.map((r) => ({ row: r, v: valueOf(r, decider.key) }));
  const known = values.filter((x) => Number.isFinite(x.v));
  const lowerWins = decider.want.startsWith("Lower");

  let headline = `${listOf(rows.map((r) => r.label), "against")}, ${when(p.window.label)}.`;
  const detail = [];

  if (known.length === 2) {
    const sorted = [...known].sort((a, b) => (lowerWins ? a.v - b.v : b.v - a.v));
    const [win, lose] = sorted;
    const gap = gapBetween(Math.max(win.v, lose.v), Math.min(win.v, lose.v));
    headline =
      `${win.row.label} is ahead of ${lose.row.label} on ${inline(decider.label)} ${when(p.window.label)} — ` +
      `${show(decider, win.v, fmt)} against ${show(decider, lose.v, fmt)}` +
      `${gap ? `, a ${gap.pct}% difference` : ", though barely"}.`;

    const spendGap = gapBetween(Math.max(win.row.totals.spend, lose.row.totals.spend), Math.min(win.row.totals.spend, lose.row.totals.spend));
    if (spendGap && spendGap.pct > 40) {
      const bigger = win.row.totals.spend > lose.row.totals.spend ? win.row : lose.row;
      detail.push(
        `They have not had the same run at it: ${bigger.label} has taken ${fmt(bigger.totals.spend)} against ` +
          `${fmt(bigger === win.row ? lose.row.totals.spend : win.row.totals.spend)}, so the thinner one is the less settled figure.`,
      );
    }
  }

  /* WHO WINS WHAT, rather than the table typed out again.

     The old second line listed three metrics with both figures under each,
     which is exactly what the table beneath it already shows — so the
     reader gets the same information twice and a decision from neither.
     Naming the metrics each one leads on is the sentence a comparison is
     actually for: an ad that wins on cost and loses on everything above it
     is a different proposition from one that wins on all of them. */
  const wins = new Map(rows.map((r) => [r.key, []]));
  keys.forEach((k) => {
    const met = metricOf(k);
    if (!met) return;
    const vals = rows.map((r) => ({ r, v: valueOf(r, k) })).filter((x) => Number.isFinite(x.v));
    if (vals.length < 2) return;
    /* Only metrics the sheet gives a direction to. Spend wants whatever the
       test wants and frequency wants a band, so "AD067 leads on amount
       spent" is the writer inventing an opinion it was not given — and
       spending more is not winning. */
    const low = met.want.startsWith("Lower");
    const high = met.want.startsWith("Higher");
    if (!low && !high) return;
    const sorted = [...vals].sort((a, b) => (low ? a.v - b.v : b.v - a.v));
    // A dead heat belongs to nobody.
    if (!gapBetween(Math.max(sorted[0].v, sorted[1].v), Math.min(sorted[0].v, sorted[1].v))) return;
    wins.get(sorted[0].r.key)?.push(inline(met.label));
  });

  const scored = rows.map((r) => ({ r, on: wins.get(r.key) || [] })).filter((x) => x.on.length);
  if (scored.length === 1) {
    detail.push(
      `${scored[0].r.label} leads on everything worth comparing here: ${listOf(scored[0].on)}.`,
    );
  } else if (scored.length > 1) {
    detail.push(
      `${listOf(scored.map((x) => `${x.r.label} leads on ${listOf(x.on)}`), "while")}.`,
    );
  }

  return { headline, detail: detail.filter(Boolean) };
}

/* A COUNT OF EVENTS.

   "How many leads today" is the most-asked question in this account and had
   no answer at all — the phrase matched the value intent, no metric was
   named, and a cost per result came back. It is not a measurement, and the
   thing that makes it an ANSWER rather than a number is the other two
   figures beside it: leads mean nothing without what they became. */
export function sayCount({ p, n, totals, fmt }) {
  const c = p.countable;
  const headline = `${sentence(spell(n))} ${n === 1 ? c.one : c.many} ${when(p.window.label)}.`;

  const detail = [];
  const rate =
    c.key === "paid" && totals.leads
      ? `That is ${Math.round((totals.paid / totals.leads) * 100)}% of the ${count(totals.leads, "opt-in")} that arrived`
      : c.key === "leads" && totals.leads
        ? `${count(totals.paid, "lead")} came out of them, a ${Math.round((totals.paid / totals.leads) * 100)}% lead rate`
        : c.key === "converted" && totals.paid
          ? `out of ${count(totals.paid, "lead")}`
          : null;

  if (rate) detail.push(sentence(`${rate}, on ${fmt(totals.spend)} of spend.`));
  else detail.push(`On ${fmt(totals.spend)} of spend.`);

  // Which of the two things people call a conversion this one was.
  detail.push(`Counted as ${c.says}.`);
  return { headline, detail };
}

/* A TALLY OF THE REGISTER.

   Not filtered by the window, deliberately: an ad that spent nothing this
   week is still an ad you own, and "how many ads have I got" is a question
   about the account rather than about a period. What the window is good for
   is the second sentence — how many of them actually did anything. */
export function sayTally({ p, spec, universe, all, chosen, live, spent }) {
  const noun = (n) => (n === 1 ? spec.one : spec.many);

  if (universe != null && !p.status) {
    return {
      headline: `There ${universe === 1 ? "is" : "are"} ${spell(universe)} ${noun(universe)} in the register.`,
      detail: [
        spent
          ? `${opens(spent)} of ${spell(universe)} had spend or opt-ins against ${spent === 1 ? "it" : "them"} ${when(p.window.label)}.`
          : `None of them had spend or opt-ins against them ${when(p.window.label)}.`,
      ],
    };
  }

  /* "32 of your 40 ads are not running" opens on a numeral, which reads as
     a fragment of a table. Turning the sentence round puts a word in front
     of it and needs no spelling-out of a number nobody wants spelled. */
  const headline = p.status
    ? `Of your ${spell(all)} ads, ${chosen} ${chosen === 1 ? "is" : "are"} ` +
      `${p.status === "Active" ? "running" : "not running"}${p.stage ? ` in ${p.stage.toUpperCase()}` : ""}.`
    : `There ${all === 1 ? "is" : "are"} ${spell(all)} ${noun(all)} in the register${p.stage ? `, in ${p.stage.toUpperCase()}` : ""}.`;

  const detail = [];
  if (p.status === "Inactive") {
    detail.push(`${opens(live)} ${live === 1 ? "is" : "are"} switched on.`);
  } else if (p.status === "Active") {
    detail.push(`${opens(all - live)} ${all - live === 1 ? "is" : "are"} paused, retired or never started.`);
  }
  detail.push(
    spent
      ? `${opens(spent)} ${noun(spent)} had spend or opt-ins against ${spent === 1 ? "it" : "them"} ${when(p.window.label)}.`
      : `None had spend or opt-ins against them ${when(p.window.label)}.`,
  );
  return { headline, detail };
}
