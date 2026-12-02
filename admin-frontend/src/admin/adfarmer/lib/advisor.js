/* ==========================================================================
   THE ADVISOR — the questions that want a decision, not a figure

   The rule engine (ask.js) answers "what is": a ranking, a value, a
   comparison. This answers "what now", from the account snapshot
   (snapshot.js) and the account's own rules, with no outside service:

     projection  "can I reach 1,500 this month?"  — pace, projection, what it needs
     decide      "which ads should I kill / scale?", "should I kill AD061?"
     change      "what changed this week?", "why did CPL go up?"
     creative    "what should I shoot next?", "creative insights"
     plan        "what should I do today?"         — the four above, one line each

   Every call is the same rule the pages use: the ₹1,700 kill line, a score
   under the poor line, Best with a CPL at or under the account's to scale, and a new ad
   left alone for its first 7 days. Every figure quoted is one the snapshot
   carries, so the advice can be checked against the Dashboard and Results.
   ========================================================================== */

import { newAd } from "./moves.js";
import { BEST_FROM, POOR_UNDER } from "./lifetime.js";

/* Scale at the Best line and kill under the poor one — the same two numbers
   every other screen draws on, not a second opinion. Written out as 80 and
   40 they were a second opinion the moment Best moved to 75, and the Insights
   page would have gone on recommending a line nothing else used. */
export const SCALE_FROM = BEST_FROM;
export const KILL_UNDER = POOR_UNDER;
// A concept or format needs this many leads before its CPL is called a finding.
export const CREATIVE_MIN_LEADS = 5;

const money = (n) => (n == null || !Number.isFinite(n) ? "—" : `₹${Math.round(n).toLocaleString("en-IN")}`);
const num = (n) => Math.round(n).toLocaleString("en-IN");
const one = (n) => (Math.round(n * 10) / 10).toLocaleString("en-IN");
const pct = (n) => `${(n * 100).toFixed(1)}%`;
const plural = (n, word) => `${num(n)} ${word}${Math.round(n) === 1 ? "" : "s"}`;
const cplOf = (f) => (f?.leads ? f.spend / f.leads : null);

/* ---------------------------------------------------------------- routing */

const TOPICS = {
  projection:
    /\b(project(ion)?|forecast|predict|pace|target|goal|month\s*end|end\s+of\s+(the\s+)?month|this\s+month\s+(total|finish)|will\s+(i|we)\s+(get|hit|make|reach|cross)|can\s+(i|we)\s+(get|hit|make|reach|cross)|reach|achieve)\b/,
  decide:
    /\b(should\s+i|shall\s+i|scale|scaling|budget|kill\s+or\s+keep|keep\s+or\s+kill|decide|decision|what\s+(to|should\s+i)\s+(kill|pause|stop|scale|cut|turn\s+off)|which\s+(ads?|sets?|ad\s*sets?)\s+(to|should\s+i)\s+(kill|pause|stop|scale|cut|turn\s+off|keep))\b/,
  change:
    /\b(what\s+changed|changed|change|drop(ped)?|fell|falling|rose|rising|went\s+(up|down)|increase[ds]?|decrease[ds]?|worse|better|compared?)\b/,
  creative:
    /\b(creative\s+(insight|idea|learning)s?|insights?|ideas?|learnings?|what\s+(to|should\s+i)\s+(shoot|make|create|test|launch|try)|next\s+(ad|creative|test|video)s?|what\s+works|which\s+(concept|format|hook|angle)s?\s+(work|is\s+working|are\s+working))\b/,
  plan: /\b(what\s+should\s+i\s+do|what\s+do\s+i\s+do|suggest(ion)?s?|recommend(ation)?s?|advice|advise|plan\s+for|next\s+steps?|priorit(y|ies))\b/,
};

// The advice a question asks for, or null when it is a question for the rules.
export function topicOf(question) {
  const t = String(question || "").toLowerCase();
  const code = /\b(ad|as)\s*0*\d{1,4}\b/.test(t);
  // "why" about a week, a trend, or a comparison is a change question; "why
  // are leads slow today" stays with the rules, which read the day hour by hour.
  if (/\bwhy\b/.test(t) && /\b(week|yesterday|vs|than|compared|last\s+\d+|lately|recently|cpl|cost)\b/.test(t) && !/\btoday\b/.test(t)) return "change";
  if (TOPICS.creative.test(t)) return "creative";
  if (TOPICS.projection.test(t)) return "projection";
  // "what should I do" asks for the whole plan, before "should I" reads as one decision.
  if (TOPICS.plan.test(t)) return "plan";
  if (TOPICS.decide.test(t) || (code && /\b(kill|pause|stop|scale|keep|turn\s+off|switch\s+off|off)\b/.test(t))) return "decide";
  if (TOPICS.change.test(t) && /\b(week|yesterday|vs|than|compared|last\s+\d+|lately|recently)\b/.test(t)) return "change";
  return null;
}

/* ------------------------------------------------------------ the calls */

const isNew = (ad, today) => !!newAd(ad.created, today);
const live = (ad) => ad.status === "Active";

/* The call on one ad, with its reason, on the account's own lines. */
export function callOn(ad, snap) {
  const today = snap.today;
  const score = ad.verdict?.score ?? null;
  const d14 = ad.last14;
  const d7 = ad.last7;
  const accountCpl = cplOf(snap.account.last14);
  const kill = snap.rules?.killCpl || 1700;

  if (!live(ad)) return { call: "off", why: "already switched off" };
  if (isNew(ad, today)) return { call: "new", why: `made ${ad.created} — give it its first 7 days before judging` };

  const cpl14 = cplOf(d14);
  if (d14 && !d14.leads && d14.spend >= kill) return { call: "kill", why: `${money(d14.spend)} spent in 14 days with no lead` };
  if (cpl14 != null && cpl14 > kill) return { call: "kill", why: `14-day CPL ${money(cpl14)} is over the ₹${num(kill)} line` };
  if (ad.verdict?.killLine) return { call: "kill", why: `held under 40 by the ₹${num(kill)} line` };
  if (score != null && score < KILL_UNDER) return { call: "kill", why: `score ${score}, under 40` };

  const cpl7 = cplOf(d7);
  if (score != null && score >= SCALE_FROM && d7?.leads >= 2 && accountCpl != null && cpl7 <= accountCpl) {
    return { call: "scale", why: `score ${score}, 7-day CPL ${money(cpl7)} at or under the account's ${money(accountCpl)}` };
  }
  if (cpl7 != null && accountCpl != null && cpl7 > accountCpl * 1.25) {
    return { call: "watch", why: `7-day CPL ${money(cpl7)} is well above the account's ${money(accountCpl)}` };
  }
  if (d7 && !d7.leads && d7.spend >= (accountCpl || kill)) {
    return { call: "watch", why: `${money(d7.spend)} this week with no lead yet` };
  }
  if (score == null) return { call: "keep", why: "too few opt-ins to score yet" };
  return { call: "keep", why: `score ${score}${cpl14 != null ? `, 14-day CPL ${money(cpl14)}` : ""}` };
}

const CALL_WORD = { kill: "Switch off", scale: "Scale", watch: "Watch", keep: "Keep", new: "Wait (new)", off: "Off" };

/* ------------------------------------------------------------- answers */

function adRow(ad, c) {
  return [ad.ad, ad.verdict?.score ?? "—", money(cplOf(ad.last14)), ad.last14?.leads ?? 0, CALL_WORD[c.call]];
}

function projection(snap, question) {
  const m = snap.month;
  const acct = snap.account;
  const asked = Number((String(question).match(/\b(\d{3,5})\b/) || [])[1]) || null;
  const target = asked || m.targets?.[0]?.target || null;
  const left = m.daysLeftAfterToday + 1; // today is still open
  const soFar = m.leads;

  // Two paces: the month so far, and the last 6 closed days — the second says where it is heading now.
  const monthPace = m.leadsPerClosedDay;
  const recentClosed = Math.max(0, (acct.last7?.leads || 0) - (acct.today?.leads || 0));
  const recentPace = recentClosed / 6;
  const atMonthPace = m.atThisPaceByMonthEnd;
  const atRecentPace = Math.round(soFar - m.leadsToday + recentPace * (m.daysInMonth - (m.daysGone - 1)));
  const cpl = cplOf(acct.last7) || m.cpl;

  const detail = [
    `So far this month: ${plural(soFar, "lead")} in ${m.daysGone} days (${m.leadsToday} today, still running), ${money(m.spend)} spent at ${money(m.cpl)} a lead.`,
    `At the month's pace (${one(monthPace)} a day) you finish near ${num(atMonthPace)}. At the last week's pace (${one(recentPace)} a day) near ${num(atRecentPace)}.`,
  ];
  let headline;
  if (target) {
    const need = Math.max(0, target - soFar);
    const perDay = need / Math.max(1, left);
    const best = Math.max(atMonthPace, atRecentPace);
    const spendNeeded = cpl ? need * cpl : null;
    headline =
      best >= target
        ? `Yes — at this pace you reach ${num(target)}: about ${num(best)} by month end.`
        : `Not at this pace — you land near ${num(best)}, ${num(target - best)} short of ${num(target)}.`;
    detail.push(
      `${num(target)} needs ${plural(need, "more lead")} in ${left} days: ${one(perDay)} a day${perDay > Math.max(monthPace, recentPace) ? `, against ${one(Math.max(monthPace, recentPace))} now` : ""}.`,
    );
    if (spendNeeded && need) {
      detail.push(`At this week's ${money(cpl)} a lead that is about ${money(spendNeeded)} more spend, ${money(spendNeeded / Math.max(1, left))} a day.`);
    }
  } else {
    headline = `At this pace you finish the month near ${num(Math.max(atMonthPace, atRecentPace))} leads.`;
    detail.push("Set a target card on the Dashboard, or ask with a number (\"can I reach 1500\"), and I will say what it needs.");
  }
  return { headline, detail };
}

function decide(snap, question) {
  const code = (String(question).toUpperCase().match(/\b(AD|AS)\s*0*(\d{1,4})\b/) || []).slice(1);
  if (code.length) {
    const wanted = `${code[0]}${String(code[1]).padStart(3, "0")}`;
    if (code[0] === "AD") {
      const ad = snap.ads.find((a) => a.ad === wanted);
      if (!ad) return { headline: `${wanted} has no spend or opt-ins in the last 60 days and is not live — nothing to decide.`, detail: [] };
      const c = callOn(ad, snap);
      const d14 = ad.last14;
      return {
        headline: `${wanted}: ${CALL_WORD[c.call]} — ${c.why}.`,
        detail: [
          d14 ? `Last 14 days: ${money(d14.spend)} spent, ${plural(d14.optIns, "opt-in")}, ${plural(d14.leads, "lead")}${d14.leads ? ` at ${money(cplOf(d14))}` : ""}, ${plural(d14.sales, "sale")}.` : "No spend in the last 14 days.",
          ad.last7 && ad.prev7
            ? `This week ${plural(ad.last7.leads, "lead")} at ${money(cplOf(ad.last7))}, the week before ${plural(ad.prev7.leads, "lead")} at ${money(cplOf(ad.prev7))}.`
            : null,
          ad.verdict?.score != null ? `Score ${ad.verdict.score} (${ad.verdict.word}) in ${ad.set}.` : null,
        ].filter(Boolean),
        table: { columns: ["Ad", "Score", "14d CPL", "14d leads", "Call"], rows: [adRow(ad, c)], codes: [ad.ad] },
      };
    }
    const set = snap.sets.find((s) => s.set === wanted);
    if (!set) return { headline: `${wanted} has no spend or opt-ins yet.`, detail: [] };
    const inside = snap.ads.filter((a) => a.set === wanted).map((a) => ({ ad: a, c: callOn(a, snap) }));
    const kills = inside.filter((x) => x.c.call === "kill");
    const scales = inside.filter((x) => x.c.call === "scale");
    const acctCpl = cplOf(snap.account.last7);
    const setCpl = cplOf(set.last7);
    return {
      headline:
        setCpl != null && acctCpl != null && setCpl <= acctCpl && (set.verdict?.score ?? 0) >= SCALE_FROM
          ? `${wanted}: scale it — score ${set.verdict.score}, ${money(setCpl)} a lead this week against the account's ${money(acctCpl)}.`
          : setCpl != null && setCpl > (snap.rules?.killCpl || 1700)
            ? `${wanted}: cut it back — ${money(setCpl)} a lead this week is over the ₹1,700 line.`
            : `${wanted}: keep it, and prune inside it.`,
      detail: [
        set.last7 ? `This week: ${money(set.last7.spend)}, ${plural(set.last7.leads, "lead")}${setCpl != null ? ` at ${money(setCpl)}` : ""}; ${set.liveAds} live ads.` : "No spend this week.",
        kills.length ? `Switch off inside it: ${kills.map((x) => `${x.ad.ad} (${x.c.why})`).join("; ")}.` : "Nothing inside it is over the kill line.",
        scales.length ? `Its ads to push: ${scales.map((x) => x.ad.ad).join(", ")}.` : null,
      ].filter(Boolean),
      table: { columns: ["Ad", "Score", "14d CPL", "14d leads", "Call"], rows: inside.map((x) => adRow(x.ad, x.c)), codes: inside.map((x) => x.ad.ad) },
    };
  }

  const calls = snap.ads.filter(live).map((ad) => ({ ad, c: callOn(ad, snap) }));
  const kills = calls.filter((x) => x.c.call === "kill").sort((a, b) => (b.ad.last14?.spend || 0) - (a.ad.last14?.spend || 0));
  const scales = calls.filter((x) => x.c.call === "scale").sort((a, b) => (b.ad.verdict?.score || 0) - (a.ad.verdict?.score || 0));
  const watch = calls.filter((x) => x.c.call === "watch");
  const fresh = calls.filter((x) => x.c.call === "new");
  const wasted = kills.reduce((n, x) => n + (x.ad.last7?.spend || 0), 0);
  const rows = [...kills, ...scales, ...watch];
  return {
    headline:
      kills.length || scales.length
        ? [
            kills.length ? `Switch off ${plural(kills.length, "ad")}` : "Nothing to switch off",
            scales.length ? `scale ${plural(scales.length, "ad")}` : "nothing to scale yet",
            watch.length ? `watch ${watch.length}` : null,
          ]
            .filter(Boolean)
            .join(", ") + "."
        : "Nothing is over the kill line and nothing has earned a scale-up yet — keep the account as it is.",
    detail: [
      kills.length ? `Switch off: ${kills.slice(0, 6).map((x) => `${x.ad.ad} (${x.c.why})`).join("; ")}.` : null,
      kills.length && wasted ? `Those took ${money(wasted)} this week.` : null,
      scales.length ? `Scale: ${scales.slice(0, 5).map((x) => `${x.ad.ad} (${x.c.why})`).join("; ")}. Raise their sets 20% at a time and check CPL after 3 days.` : null,
      watch.length ? `Watch: ${watch.slice(0, 5).map((x) => `${x.ad.ad} (${x.c.why})`).join("; ")}.` : null,
      fresh.length ? `Left alone for their first week: ${fresh.map((x) => x.ad.ad).join(", ")}.` : null,
    ].filter(Boolean),
    table: rows.length ? { columns: ["Ad", "Score", "14d CPL", "14d leads", "Call"], rows: rows.map((x) => adRow(x.ad, x.c)), codes: rows.map((x) => x.ad.ad), noun: "ads" } : null,
  };
}

/* A DAY ASKED ABOUT IS ANSWERED ON THAT DAY.

   "Why is my CPL high from yesterday" was routed here — the router reads
   "why" and "yesterday" and knows it is a change question — and then got the
   week, because the week was the only comparison this had. The figures were
   right and the question was not the one asked.

   A day is read against two things, because neither will do on its own. The
   same weekday a week before, since a Tuesday is not a Saturday and the
   account's days are not alike. And the seven days leading up to it as a
   daily average, because one day against one day is two small numbers whose
   difference is mostly weather. Where those two disagree, the answer says
   so, which is itself the finding: a day that beats its weekday and loses to
   the week's average is a day that was normal in a week that was good. */
function changeDay(snap) {
  const a = snap.account.yesterday;
  const same = snap.account.weekBefore;
  const run = snap.account.runUp;
  const perDay = run && run.spend != null ? { spend: run.spend / 7, leads: run.leads / 7, optIns: run.optIns / 7, sales: run.sales / 7 } : null;
  const cA = cplOf(a);
  const cSame = cplOf(same);
  const cRun = cplOf(run); // a rate, so the seven days give it directly
  const diff = (x, y) => `${x >= y ? "+" : "−"}${num(Math.abs(x - y))}`;

  const dearer = (c) => (cA != null && c != null ? (cA > c * 1.05 ? "dearer" : cA < c * 0.95 ? "cheaper" : "level") : null);
  const vsSame = dearer(cSame);
  const vsRun = dearer(cRun);

  /* What actually lifts a day's CPL: money that went out without a lead
     coming back. Ranked on yesterday's own spend, not on the change. */
  const burn = (snap.ads || [])
    .map((r) => ({ key: r.ad, spend: r.yesterday?.spend || 0, leads: r.yesterday?.leads || 0 }))
    .filter((x) => x.spend > 0 && !x.leads)
    .sort((x, y) => y.spend - x.spend)
    .slice(0, 3);
  const dear = (snap.ads || [])
    .map((r) => ({ key: r.ad, spend: r.yesterday?.spend || 0, leads: r.yesterday?.leads || 0 }))
    .filter((x) => x.leads > 0 && x.spend / x.leads > (cA || 0))
    .sort((x, y) => y.spend / y.leads - x.spend / x.leads)
    .slice(0, 3);

  const headline =
    cA == null
      ? `Yesterday: ${plural(a?.leads || 0, "lead")} on ${money(a?.spend || 0)} — no cost per lead to compare.`
      : `Yesterday: CPL ${money(cA)} on ${plural(a.leads, "lead")}` +
        (cSame != null ? `, ${vsSame} than the same weekday a week before (${money(cSame)})` : "") +
        (cRun != null ? ` and ${vsRun} than the seven days before it (${money(cRun)} a lead)` : "") +
        ".";

  return {
    window: "yesterday, against the same weekday and the week before it",
    headline,
    detail: [
      `Spend ${money(a?.spend || 0)} against ${money(same?.spend || 0)} the same weekday and ${money(perDay?.spend || 0)} a day over the week before; ` +
        `opt-ins ${num(a?.optIns || 0)} against ${num(same?.optIns || 0)} and ${num(Math.round(perDay?.optIns || 0))}; ` +
        `leads ${num(a?.leads || 0)} against ${num(same?.leads || 0)} and ${num(Math.round(perDay?.leads || 0))}.`,
      vsSame && vsRun && vsSame !== vsRun
        ? `It reads ${vsSame} against the weekday and ${vsRun} against the week, so treat one day on its own lightly — the week is the steadier of the two.`
        : null,
      burn.length ? `Spent with no lead back yesterday: ${burn.map((x) => `${x.key} (${money(x.spend)})`).join(", ")}.` : null,
      dear.length
        ? `Dearest leads yesterday: ${dear.map((x) => `${x.key} (${money(x.spend / x.leads)})`).join(", ")}.`
        : null,
      same && a ? `Against the same weekday: ${diff(a.leads || 0, same.leads || 0)} leads.` : null,
    ].filter(Boolean),
    table: {
      columns: ["", "Yesterday", "Same weekday", "A day, week before"],
      rows: [
        ["Spend", money(a?.spend || 0), money(same?.spend || 0), money(perDay?.spend || 0)],
        ["Opt-ins", num(a?.optIns || 0), num(same?.optIns || 0), num(Math.round(perDay?.optIns || 0))],
        ["Leads", num(a?.leads || 0), num(same?.leads || 0), num(Math.round(perDay?.leads || 0))],
        ["CPL", cA == null ? "—" : money(cA), cSame == null ? "—" : money(cSame), cRun == null ? "—" : money(cRun)],
      ],
      noun: "figures",
    },
  };
}

function change(snap, question) {
  // The day the question actually asked about, where it named one.
  if (/\byesterday\b/i.test(String(question || "")) && snap.account?.yesterday) return changeDay(snap);
  const a = snap.account.last7;
  const b = snap.account.prev7;
  const cA = cplOf(a);
  const cB = cplOf(b);
  const rate = (f) => (f?.optIns ? f.leads / f.optIns : null);
  const diff = (x, y) => `${x >= y ? "+" : "−"}${num(Math.abs(x - y))}`;

  const moved = (list, key) =>
    list
      .map((r) => ({ r, d: (r.last7?.leads || 0) - (r.prev7?.leads || 0), s: (r.last7?.spend || 0) - (r.prev7?.spend || 0) }))
      .filter((x) => x.d || x.s)
      .map((x) => ({ ...x, key: x.r[key] }));
  const ads = moved(snap.ads, "ad");
  const sets = moved(snap.sets, "set");
  const up = [...ads].sort((x, y) => y.d - x.d).filter((x) => x.d > 0).slice(0, 3);
  const down = [...ads].sort((x, y) => x.d - y.d).filter((x) => x.d < 0).slice(0, 3);
  // Spend that rose without leads is what lifts a CPL.
  const burn = [...ads].filter((x) => x.s > 0 && x.d <= 0).sort((x, y) => y.s - x.s).slice(0, 3);
  const setsDown = [...sets].sort((x, y) => x.d - y.d).filter((x) => x.d < 0).slice(0, 2);

  const leadsLine = `${plural(a.leads, "lead")} against ${num(b.leads)} (${diff(a.leads, b.leads)})`;
  const cplLine = cA != null && cB != null ? `CPL ${money(cA)} against ${money(cB)}` : null;
  const worse = (cA != null && cB != null && cA > cB * 1.05) || a.leads < b.leads * 0.95;
  const better = (cA != null && cB != null && cA < cB * 0.95) || a.leads > b.leads * 1.05;

  return {
    headline: `Last 7 days vs the 7 before: ${leadsLine}${cplLine ? `, ${cplLine}` : ""}${worse && !better ? " — worse." : better && !worse ? " — better." : "."}`,
    detail: [
      `Spend ${money(a.spend)} against ${money(b.spend)}; opt-ins ${num(a.optIns)} against ${num(b.optIns)}; lead rate ${rate(a) != null ? pct(rate(a)) : "—"} against ${rate(b) != null ? pct(rate(b)) : "—"}. Today is still running, so this week reads a little low.`,
      rate(a) != null && rate(b) != null && Math.abs(rate(a) - rate(b)) >= 0.03
        ? rate(a) < rate(b)
          ? "Fewer opt-ins are paying — look at the checkout and the traffic quality, not just the ads."
          : "More opt-ins are paying than last week."
        : null,
      down.length ? `Down most: ${down.map((x) => `${x.key} (${diff(x.r.last7?.leads || 0, x.r.prev7?.leads || 0)} leads)`).join(", ")}.` : null,
      up.length ? `Up most: ${up.map((x) => `${x.key} (${diff(x.r.last7?.leads || 0, x.r.prev7?.leads || 0)} leads)`).join(", ")}.` : null,
      burn.length && cA != null && cB != null && cA > cB ? `CPL rose where spend grew without leads: ${burn.map((x) => `${x.key} (+${money(x.s)})`).join(", ")}.` : null,
      setsDown.length ? `Ad sets that lost the most: ${setsDown.map((x) => `${x.key} (${diff(x.r.last7?.leads || 0, x.r.prev7?.leads || 0)})`).join(", ")}.` : null,
    ].filter(Boolean),
    table: {
      columns: ["", "Last 7", "7 before"],
      rows: [
        ["Spend", money(a.spend), money(b.spend)],
        ["Opt-ins", num(a.optIns), num(b.optIns)],
        ["Leads", num(a.leads), num(b.leads)],
        ["CPL", money(cA), money(cB)],
        ["Sales", num(a.sales), num(b.sales)],
      ],
      noun: "figures",
    },
  };
}

function creative(snap) {
  const label = (kind, code) => snap.labels?.[kind]?.find((c) => c.code === code)?.label;
  const judged = (rows) => (rows || []).filter((r) => r.leads >= CREATIVE_MIN_LEADS && r.cpl != null).sort((x, y) => x.cpl - y.cpl);
  const concepts = judged(snap.concepts?.last30);
  const formats = judged(snap.formats?.last30);

  // Concept × format pairs, from each ad's last 14 days.
  const pairs = new Map();
  snap.ads.forEach((ad) => {
    if (!ad.concept || !ad.format || !ad.last14) return;
    const key = `${ad.concept}×${ad.format}`;
    const p = pairs.get(key) || { key, concept: ad.concept, format: ad.format, spend: 0, leads: 0, sales: 0, ads: 0 };
    p.spend += ad.last14.spend;
    p.leads += ad.last14.leads;
    p.sales += ad.last14.sales;
    p.ads += 1;
    pairs.set(key, p);
  });
  const combos = [...pairs.values()].filter((p) => p.leads >= CREATIVE_MIN_LEADS).sort((x, y) => x.spend / x.leads - y.spend / y.leads);
  const bestAd = snap.ads.filter((a) => a.verdict?.score != null && a.verdict.score >= SCALE_FROM).sort((x, y) => y.verdict.score - x.verdict.score)[0];

  const name = (kind, r) => `${r.code}${label(kind, r.code) ? ` ${label(kind, r.code)}` : r.label && r.label !== r.code ? ` ${r.label}` : ""}`;
  const conv = (r) => (r.leads ? ` · ${pct(r.sales / r.leads)} convert` : "");

  if (!concepts.length && !formats.length && !combos.length) {
    return {
      headline: `No concept or format has ${CREATIVE_MIN_LEADS}+ leads in the last 30 days yet — too early to call a creative winner.`,
      detail: ["Give the ads concept and format codes in the Library so they can be compared."],
    };
  }
  const topC = concepts[0];
  const lowC = concepts.length > 1 ? concepts[concepts.length - 1] : null;
  const topF = formats[0];
  const lowF = formats.length > 1 ? formats[formats.length - 1] : null;
  const topPair = combos[0];

  return {
    headline: topPair
      ? `Make more ${topPair.concept} × ${topPair.format}: ${money(topPair.spend / topPair.leads)} a lead over ${plural(topPair.leads, "lead")} in 14 days.`
      : `Your cheapest concept is ${name("concepts", topC || formats[0])}.`,
    detail: [
      topC ? `Best concept (30 days): ${name("concepts", topC)} — ${money(topC.cpl)} a lead over ${plural(topC.leads, "lead")}${conv(topC)}.` : null,
      lowC ? `Dearest concept: ${name("concepts", lowC)} — ${money(lowC.cpl)} a lead. Test fewer of these.` : null,
      topF ? `Best format: ${name("formats", topF)} — ${money(topF.cpl)} a lead${conv(topF)}.` : null,
      lowF ? `Dearest format: ${name("formats", lowF)} — ${money(lowF.cpl)} a lead.` : null,
      bestAd ? `Your top-scoring ad is ${bestAd.ad} (${bestAd.verdict.score}${bestAd.concept ? `, ${bestAd.concept}${bestAd.format ? ` × ${bestAd.format}` : ""}` : ""}) — write the next versions off its hook.` : null,
    ].filter(Boolean),
    table: combos.length
      ? {
          columns: ["Concept × format", "Ads", "14d leads", "CPL"],
          rows: combos.slice(0, 8).map((p) => [p.key, p.ads, p.leads, money(p.spend / p.leads)]),
          noun: "pairs",
        }
      : null,
  };
}

function plan(snap, question) {
  const p = projection(snap, question);
  const d = decide(snap, "");
  const c = change(snap);
  const k = creative(snap);
  return {
    headline: "Today's plan, from your figures:",
    detail: [`Target: ${p.headline}`, `Ads: ${d.headline}`, `This week: ${c.headline}`, `Creative: ${k.headline}`],
    table: d.table,
  };
}

const WINDOW_LABEL = { projection: "this month", decide: "last 14 days", change: "last 7 days vs the 7 before", creative: "last 30 days", plan: "this month" };
const ANSWERS = { projection, decide, change, creative, plan };
const FOLLOW = {
  projection: ["which ads should I kill or scale", "what changed this week"],
  decide: ["what changed this week", "what should I shoot next"],
  change: ["which ads should I kill or scale", "can I reach my target this month"],
  creative: ["which ads should I kill or scale", "can I reach my target this month"],
  plan: ["what changed this week", "what should I shoot next"],
};

/* The reply, in the shape the chat panel draws — or null when the question is
   not one for advice, and the rules should answer it. */
export function advise(question, snap, { topic = topicOf(question), ads = [] } = {}) {
  if (!topic || !snap) return null;
  const out = ANSWERS[topic](snap, question);
  const byNumber = new Map(ads.map((a) => [String(a.number).toUpperCase(), a]));
  const table = out.table ? { ...out.table, plays: (out.table.codes || []).map((c) => byNumber.get(c) || null) } : null;
  return {
    kind: "advice",
    topic,
    headline: out.headline,
    detail: out.detail,
    table,
    next: FOLLOW[topic],
    /* The answer names its own window where it chose one — a day question is
       answered on the day — and the topic's usual one otherwise. Saying "last
       7 days vs the 7 before" over an answer about yesterday is how the panel
       came to disagree with itself. */
    understood: { intent: "advice", topic, window: { label: out.window || WINDOW_LABEL[topic] } },
  };
}
