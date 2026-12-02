import Select from '../../Select.jsx'
import React, { useEffect, useMemo, useState } from "react";
import {
  Ban,
  BarChart3,
  Check,
  ChevronDown,
  ChevronUp,
  Film,
  FlaskConical,
  Image as ImageIcon,
  ListTree,
  Layers,
  Play,
  Plus,
  Radio,
  RotateCcw,
  Search,
  Skull,
  SlidersHorizontal,
  Trophy,
  X,
} from "lucide-react";
import AdPreview from "../ui/adpreview.jsx";
import { aggregate, filterByDate } from "../lib/leads.js";
import {
  DECIDING,
  LADDER_RULES,
  BEST_NEEDS_LEADS,
  LANES,
  OFF_LADDER,
  rungsFor,
  assignmentOf,
  laneOf,
  bestAds,
  byPriority,
  clearKilled,
  destinationOf,
  ladderRows,
  ladderRungs,
  priorityRanks,
  rungOf,
  FORECAST_DAYS,
  whatHappensNext,
} from "../lib/ladder.js";
import { applyFromMeta, planFromMeta } from "../lib/backfill.js";
import { buildPresets, todayIso } from "../lib/daterange.js";
import { BEST_FROM, POOR_UNDER, adStanding, lastSaleOf, wholeHistory } from "../lib/lifetime.js";
import { suggestedTargetAdset } from "../lib/model.js";
import { costMetrics } from "../lib/spend.js";
import { makeIgnore } from "../lib/ignored.js";
import {
  KILL,
  KINDS,
  KIND_KEYS,
  STAY,
  VERDICTS,
  VERDICT_WORDS,
  WAIT,
  addRung,
  moveRung,
  normalizeLadder,
  nthOfKind,
  removeRung,
  renameRung,
  rungRemoval,
  rungSentence,
  setKind,
  setOverflow,
  setPromoteOnlyFromTesting,
  setRoute,
} from "../lib/ladderconfig.js";
import { CodeRail, Empty, StatusChip, cx, useLocalPick, useLocalRange, useLocalToggle } from "../ui/bits.jsx";
import {
  FUNNELS,
  FUNNEL_KEYS,
  LADDER_FIELD,
  assignFor,
  forgetSet as forgetPlacement,
  funnelLabel,
  funnelOfSet,
  isPlaced,
  ladderOf,
  placeSet,
  setOffBoth,
  STANDARD_STEPS,
} from "../lib/ladderfunnels.js";
import SpanPicker from "../ui/spanpicker.jsx";
import WinnerWatch from "../ui/winnerwatch.jsx";
import PageInfo from "../ui/pageinfo.jsx";
import CreativeTracker from "../ui/creativetracker.jsx";
import AdTracker from "../ui/adtracker.jsx";

/* ==========================================================================
   THE LADDER — the screen

   Decide on the left, watch the funnel on the right.

   The funnel is every rung of the ladder at once — testing at the top, the
   Level 1 lanes, the Level 2 lanes, and the way out — each with the ads
   standing on it and how many of them want a decision. Press a rung and its
   decisions load on the left. Pick any ad and the funnel marks the rung it is
   standing on and the one its decision sends it to, so "where is my ad" is
   answered by looking rather than by reading.

   The rules, the rungs and the prices all live in lib/ladder.js; this draws
   them, and hands every move to the Builder, which is the only thing in the
   app that writes an ad. Nothing here talks to Meta.

   WHY IT IS NOT THE MOVES SCREEN

   It is not a second opinion. It used to be — this screen judged on price
   and Moves judged on the score, and AD081 carried a green "Move to L1
   winner" here while sitting under "Doing their job" there. Both were right
   by their own rule, which is the one thing a set of numbers must never be.

   They reach the same verdict now. What differs is the QUESTION each shape
   answers: Moves asks "what should I do next", a short list of decisions;
   the ladder asks "where is every creative in its life", a funnel you can
   watch an ad climb. Same judgement, two views of it — which is why the card
   here carries the same Overall line the Moves card does, rather than making
   anybody cross the screen to check the two agree.
   ========================================================================== */

const MONEY = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 });

/* The prices, kept in this browser rather than in the register. They are a
   dial you turn while you work out what the account can pay, not a fact
   about the ads. Which set is what goes the other way — into the register —
   because that IS a fact about the account. */
/* One set per funnel: Video keeps the key the single funnel always used, so
   prices already turned in this browser carry over to it; Image has its own. */
const RULES_KEY = "adfarmer.ladderRules";
const RULES_KEYS = { video: RULES_KEY, image: `${RULES_KEY}.image` };

function useRules(storageKey = RULES_KEY) {
  const [rules, setRules] = useState(() => {
    try {
      const raw = localStorage.getItem(storageKey);
      return raw ? { ...LADDER_RULES, ...JSON.parse(raw) } : LADDER_RULES;
    } catch {
      return LADDER_RULES;
    }
  });
  const set = (key, value) => {
    const n = Math.max(0, Math.round(Number(value) || 0));
    const next = { ...rules, [key]: SCORE_KEYS.has(key) ? Math.min(100, n) : n };
    setRules(next);
    try {
      localStorage.setItem(storageKey, JSON.stringify(next));
    } catch {
      // Private mode: it still holds for this visit.
    }
  };
  const reset = () => {
    setRules(LADDER_RULES);
    try {
      localStorage.removeItem(storageKey);
    } catch {
      // Nothing to undo.
    }
  };
  /* Always over the defaults, so a rule added after this browser saved its
     prices (the score lines were) reads its default rather than a blank. */
  const merged = useMemo(() => ({ ...LADDER_RULES, ...rules }), [rules]);
  return [merged, set, reset];
}

// The rules that are points on the score, so they stop at 100.
const SCORE_KEYS = new Set(["bestFrom", "poorUnder", "winScore"]);

// One colour per kind, the same on the funnel, on a card's edge and on its button.
const TONE = { test: "blue", winner: "green", graveyard: "red", retest: "amber" };

/* THE SHAPE OF THE LADDER THIS SCREEN IS DRAWING.

   These were three functions over a written list of six. A funnel the
   reader shapes has no such list, and every one of them — what a rung is
   called, what colour it is, how it reads inside a sentence — is an
   answer about one particular ladder. They are handed down rather than
   looked up, so no part of this screen can be drawing a rung that another
   part has never heard of. */
const Shape = React.createContext(null);

function useShape() {
  const given = React.useContext(Shape);
  return given || shapeOf(null);
}

function shapeOf(ladder) {
  const rungs = rungsFor(ladder);
  const byKey = new Map(rungs.map((r) => [r.key, r]));
  const label = (key) => byKey.get(key)?.label || key;
  return {
    ladder,
    rungs,
    byKey,
    label,
    tone: (key) => {
      const rung = byKey.get(key);
      return rung?.kind ? TONE[rung.kind] : "dark";
    },
    // "L2 · Winner" as it reads inside a sentence: "L2 winner".
    words: (key) => {
      const [level, kind] = label(key).split(" · ");
      return kind ? `${level} ${kind.toLowerCase()}` : label(key);
    },
  };
}

const ordinal = (n) => {
  const tens = n % 100;
  if (tens >= 11 && tens <= 13) return `${n}th`;
  return `${n}${["th", "st", "nd", "rd"][n % 10] || "th"}`;
};

// How many cards a rung shows before "show the rest".
const PAGE = 8;

/* Priority first, and first by default — see WHICH ONE TO LOOK AT FIRST.
   The others are still here: a question about the cheapest lead is a real
   question, it is just not the one you open this screen with. */
const SORTS = [
  { key: "priority", label: "Priority", dir: "desc" },
  { key: "cpl", label: "Cost per lead", dir: "asc" },
  { key: "spent", label: "Spent", dir: "desc" },
  { key: "paid", label: "Leads", dir: "desc" },
];

/* Sorted with the rows that have no figure always last, in both directions:
   asking for the dearest ads first should not hand the top of the list to
   ads that have not bought a lead at all. */
function sortRows(list, key, dir) {
  if (key === "priority") return byPriority(list);
  const valueOf = (r) => (key === "cpl" ? r.cpl : key === "spent" ? r.spent || null : r.paid);
  return list.slice().sort((a, b) => {
    const av = valueOf(a);
    const bv = valueOf(b);
    if (av == null && bv == null) return 0;
    if (av == null) return 1;
    if (bv == null) return -1;
    return dir === "asc" ? av - bv : bv - av;
  });
}

function traceLine(sel, shape) {
  if (!sel) return "Pick an ad to see which step it is standing on, and where its decision sends it.";
  const from = rungOf(sel);
  const to = destinationOf(sel);
  const id = sel.ad.number;
  if (from === "killed") return `${id} is off the ladder — killed, and waiting to be switched off in Ads Manager.`;
  if (sel.step.key === "moved") return `${id} is on ${shape.words(from)}, and has already been dealt with — ${sel.why}.`;
  if (to === from) {
    return sel.step.key === "wait"
      ? `${id} is on ${shape.words(from)} — too early to say, so it stays on this step.`
      : `${id} is on ${shape.words(from)} — the rule keeps it where it is.`;
  }
  return `${id} is on ${shape.words(from)} — the rule sends it to ${to === "killed" ? "the way out" : shape.words(to)}.`;
}

/* WHERE IT CAME FROM.

   The ad it was copied out of, and the set that ad ran in — on a card, in a
   table row, beside the settled ones — with the whole journey back to the
   first run on hover. A first run says so rather than showing a dash that
   reads like missing data. */
/* A lane's name, safely. An ancestor whose set is OFF on this funnel — on the
   other funnel (an Image retest copied out of a Video set), or switched off —
   has no lane (role null), and LANES[null].label threw inside a card and
   blanked the whole Ad Farmer page (Image → L1 · Retest, 2026-11-23). */
const laneLabel = (lane) => LANES[lane]?.label || "off this funnel";

const journeyText = (row) =>
  [
    ...[...row.trail].reverse().map((s) => `${s.adset?.number || "—"} ${laneLabel(s.lane)} (${s.ad.number})`),
    `${row.adset?.number || "—"} ${laneLabel(row.lane)} (${row.ad.number}, now)`,
  ].join(" → ");

function Origin({ row, plain = false }) {
  if (!row.origin) return plain ? <span className="lorigin lorigin--first">first run</span> : null;
  return (
    <span className="lorigin" title={journeyText(row)}>
      {plain ? "" : "from "}
      <b>{row.origin.ad.number}</b> · {row.origin.adset?.number || "—"} <em>{laneLabel(row.origin.lane)}</em>
    </span>
  );
}

/* Which duplicate action each step is, and the icon that goes on its button.
   Hoisted out of the card because the forecast in the rail names the set the
   same move would open, and two copies of this would drift. */
const MOVE_KIND = { promote: ["D", Trophy], retire: ["E", Skull], retest: ["F", FlaskConical] };

/* ---- the left: one ad, one decision ------------------------------------ */

function QueueCard({ row, rank, on, onSelect, onBuild, onKeep, onKill, onUndo }) {
  const shape = useShape();
  const { ad, adset, lane, level, step, why, cpl, spent, paid, leads } = row;
  const to = destinationOf(row);
  const tone = shape.tone(to);
  const move = MOVE_KIND[step.key];
  const MoveIcon = move?.[1];
  // A button inside a card that selects on click must not also select.
  const only = (fn) => (e) => {
    e.stopPropagation();
    fn();
  };

  return (
    <article
      className={cx("lq", `lq--${tone}`, on && "is-on")}
      onClick={() => onSelect(row)}
      onKeyDown={(e) => {
        if (e.key === "Enter" && e.target === e.currentTarget) onSelect(row);
      }}
      tabIndex={0}
      aria-current={on || undefined}
    >
      {/* WHERE TO START — see WHICH ONE TO LOOK AT FIRST in lib/ladder.js.
          The rank is of the whole rung, so it does not renumber itself when
          the list is filtered or sorted another way; it is the same answer
          to the same question however the page is arranged. */}
      <div className="lq__who">
        {/* INSIDE THE FIRST BLOCK, NOT A COLUMN OF ITS OWN.

            A fifth grid cell broke every narrow layout this card already
            had: at two columns the rank took one of them, and at one it
            took the whole width and left the ad in a fifty-pixel gutter.
            It is part of the ad's own block now, so the three breakpoints
            that were already here go on working untouched. */}
        <span className="lq__name">
          {rank != null && (
            <span className={cx("lq__rank", rank === 1 && "is-first")} title={`${ordinal(rank)} most money on this step`}>
              {rank}
            </span>
          )}
          <CodeRail name={ad.adName} size="sm" />
        </span>
        <div className="lq__meta">
          <StatusChip status={ad.status} />
          <span>
            {adset?.number || "—"} · {laneLabel(lane)} · L{level}
          </span>
          <Origin row={row} />
        </div>
      </div>

      <div className="lq__nums">
        <span>
          <b className={cx(cpl == null && "lq__nil")}>{cpl != null ? MONEY.format(cpl) : "—"}</b>
          <small>per lead</small>
        </span>
        <span>
          <b>
            {paid} <em>of {leads}</em>
          </b>
          <small>leads of opt-ins</small>
        </span>
        <span>
          <b className={cx(!spent && "lq__nil")}>{spent ? MONEY.format(spent) : "—"}</b>
          <small>spent</small>
        </span>
      </div>

      {/* ONE GRID CHILD, TWO LINES — the same fault the Moves card had an
          hour earlier and I did not think to look for here. `.lq` is a
          four-column grid; the Overall line arriving as a fifth child wrapped
          the row and ran the spend figure into the lead count, so AD120 read
          "10 of ₹7,035". */}
      <div className="lq__reading">
      <p className="lq__why">{why}</p>

      {/* THE SAME OVERALL LINE THE MOVES CARD CARRIES.

          The figures above it are the window's — what a lead cost in the
          dates picked, how many it bought, what it spent. These are the ad's
          own and do not move with the dates, and now that the rung is decided
          by the score it would be strange for the card to make you go to
          another screen to see it. */}
      {row.overall && (
        <p className="lq__overall">
          <span className="lq__band">Overall</span>
          score <b>{row.standing?.score ?? "—"}</b>
          {/* An ad that never sold reads "never sold" below; "0.00× ROAS"
              above it is the same fact in a shape that looks like a
              measurement. */}
          {row.overall.roas != null && row.overall.roas > 0 && (
            <>
              {" · "}
              <b className={row.overall.beatsRoas ? "lq__up" : "lq__down"}>{row.overall.roas.toFixed(2)}</b>
              {` ROAS vs ${row.overall.accountRoas.toFixed(2)}`}
            </>
          )}
          {row.overall.cpl != null && (
            <>
              {" · lifetime CPL "}
              <b className={row.overall.beatsCpl ? "lq__up" : "lq__down"}>{MONEY.format(row.overall.cpl)}</b>
              {` vs ${MONEY.format(row.overall.accountCpl)}`}
            </>
          )}
          {row.overall.sale
            ? ` · last sale ${row.overall.sale.days === 0 ? "today" : `${row.overall.sale.days}d ago`}`
            : " · never sold"}
        </p>
      )}
      </div>

      <div className="lq__do">
        {/* A MOVE THAT WAS NEVER TRIED IS NOT A MOVE TO OFFER AGAIN.

            The copy this ad was already sent away as never got going — it
            spent under the no-spend price and bought nothing, which is the
            same line every other ad here is judged by. Nothing about the
            creative was learned, so nothing about the creative is the
            answer: the budget is. Offering the same move with a green
            button would be the ladder advising a spend on evidence it does
            not have, and the money is real. See STOPPED AND NEVER STARTED
            ARE NOT THE SAME THING in lib/ladder.js. */}
        {move && row.stalled?.starved ? (
          <span className="lq__noadvice">
            It was sent here once and never spent — look at {shape.words(to)}&apos;s budget first
          </span>
        ) : null}
        {move && !row.stalled?.starved && (
          <button type="button" className={cx("lq__act", `lq__act--${tone}`)} onClick={only(() => onBuild(move[0], [ad], to))}>
            <MoveIcon size={12} /> Move to {shape.words(to)}
          </button>
        )}
        {step.key === "kill" && (
          <button
            type="button"
            className="lq__act lq__act--dark"
            title="Stop suggesting anything for this ad. Switch it off in Ads Manager yourself."
            onClick={only(() => onKill(ad))}
          >
            <Ban size={12} /> Kill
          </button>
        )}
        {DECIDING.includes(step.key) && (
          <button type="button" className="btn btn--quiet btn--sm" onClick={only(() => onKeep(ad))}>
            <Check size={12} /> Keep
          </button>
        )}
        {row.decision && (
          <button type="button" className="btn btn--quiet btn--sm" onClick={only(() => onUndo(ad))}>
            <RotateCcw size={12} /> Undo
          </button>
        )}
      </div>
    </article>
  );
}

/* ---- the right: the funnel, the best ads, the selected ad --------------- */

/* THE FUNNEL, DRAWN AS BOWLS.

   Same rungs, counts, decisions and "is here / goes here" marks as before —
   only the drawing changed: each rung is a 3D bowl in the admin Sales Board's
   style (rim, hollow, shaded body, a few drops falling in), stacked and
   narrowing down the ladder. Each bowl keeps its rung's own Playbook colour
   (--solid / --tint / --ink-rung from .lfunnel__rung--<tone>), so blue is
   still Testing, green Winner, red Graveyard, amber Retest, grey Out. */
const BOWL_DROPS = [-0.55, -0.2, 0.15, 0.48];

function Funnel({ rungs, openKey, onOpen, sel }) {
  const shape = useShape();
  const from = sel ? rungOf(sel) : null;
  const to = sel ? destinationOf(sel) : null;
  const moving = Boolean(sel) && to !== from;
  const n = Math.max(1, shape.rungs.length);

  return (
    <div className="lfunnel lfunnel--bowls">
      {shape.rungs.map((rung, i) => {
        const bucket = rungs.get(rung.key);
        const on = rung.key === openKey;
        const isFrom = sel && rung.key === from;
        const isTo = moving && rung.key === to;
        // Each bowl a little narrower than the one above it: a funnel, drawn.
        const width = 100 - (i * 34) / n;
        const gid = `lbowl-${rung.key}`;
        return (
          <button
            key={rung.key}
            type="button"
            className={cx(
              "lfunnel__rung",
              "lbowl",
              `lfunnel__rung--${shape.tone(rung.key)}`,
              rung.level === 2 && "lfunnel__rung--l2",
              on && "is-open",
              !bucket.rows.length && "is-empty"
            )}
            style={{ width: `calc(100% - ${i} * var(--bowl-step, ${(34 / n).toFixed(2)}%))`, zIndex: n - i }}
            onClick={() => onOpen(rung.key)}
            aria-pressed={on}
            title={`${bucket.rows.length} ad${bucket.rows.length === 1 ? "" : "s"} on ${rung.label}${
              bucket.decisions.length ? ` — ${bucket.decisions.length} to decide` : ""
            }`}
          >
            <svg className="lbowl__svg" viewBox="0 0 200 66" preserveAspectRatio="none" aria-hidden="true">
              <defs>
                <linearGradient id={`${gid}-body`} x1="0" y1="0" x2="1" y2="0">
                  <stop offset="0%" className="lbowl__stop--edge" />
                  <stop offset="48%" className="lbowl__stop--mid" />
                  <stop offset="100%" className="lbowl__stop--edge" />
                </linearGradient>
                <clipPath id={`${gid}-cav`}>
                  <ellipse cx="100" cy="15" rx="86" ry="9" />
                </clipPath>
              </defs>
              <path className="lbowl__body" d="M2,15 A98,13 0 0 0 198,15 L184,58 A84,8 0 0 1 16,58 Z" fill={`url(#${gid}-body)`} />
              <ellipse className="lbowl__rim" cx="100" cy="15" rx="98" ry="13" />
              <ellipse className="lbowl__cavity" cx="100" cy="15" rx="86" ry="9" />
              <g clipPath={`url(#${gid}-cav)`}>
                {BOWL_DROPS.map((f, k) => (
                  <circle key={k} className="lbowl__drop" cx={100 + f * 80} cy="4" r={k % 2 ? 1.6 : 2.1}
                    style={{ animationDelay: `${(i * 0.35 + k * 0.6).toFixed(2)}s` }} />
                ))}
              </g>
            </svg>
            <span className="lbowl__text">
              <span className="lfunnel__line">
                <b>{bucket.rows.length}</b>
                <span className="lfunnel__label">{rung.label}</span>
                {rung.key !== "killed" && bucket.decisions.length > 0 && (
                  <span className="lfunnel__todo">· {bucket.decisions.length} to decide</span>
                )}
              </span>
              {(isFrom || isTo) && (
                <span className="lfunnel__mark is-marked">
                  {isFrom ? `${sel.ad.number} is here` : `${sel.ad.number} goes here`}
                </span>
              )}
            </span>
          </button>
        );
      })}
    </div>
  );
}

function BestAds({ rows, sel, onPick }) {
  const best = bestAds(rows);
  return (
    <div className="panel lside">
      <div className="lside__head">
        <b>Best ads right now</b>
        <span>by score, on {BEST_NEEDS_LEADS}+ leads — lanes still in play, so no graveyard</span>
      </div>
      {best.length === 0 ? (
        <p className="lside__empty">Nothing has {BEST_NEEDS_LEADS} leads and a score in the scoring week yet.</p>
      ) : (
        best.map((r, i) => (
          <button
            key={r.ad.id}
            type="button"
            className={cx("lbest", sel?.ad.id === r.ad.id && "is-on")}
            onClick={() => onPick(r)}
          >
            <span className="lbest__rank">{String(i + 1).padStart(2, "0")}</span>
            <b className="lbest__ad">{r.ad.number}</b>
            <span className="lbest__where">
              {r.adset?.number || "—"} · {laneLabel(r.lane)}
            </span>
            {/* The score is what ranks it, so the score is what it shows.
                Its cost per lead is on the hover, where it is context rather
                than the argument. */}
            <span className="lbest__cpl" title={r.cpl != null ? `${MONEY.format(r.cpl)} a lead in this window` : "no paid lead in this window"}>
              {r.standing.score}
            </span>
          </button>
        ))
      )}
    </div>
  );
}

function SelectedAd({ sel, ladder, data, rules = LADDER_RULES }) {
  const shape = useShape();
  if (!sel) return null;
  const from = rungOf(sel);
  const to = destinationOf(sel);
  /* WHERE IT IS HEADING IF NOTHING CHANGES — see whatHappensNext. The
     panel already says where the ad IS; what a reader actually wants to
     know of an ad the ladder is saying nothing about is when it will start
     saying something. */
  const next = whatHappensNext(sel, { ladder, rules });
  /* AND WHICH SET IT LANDS IN. The rung is the rule's answer; the ad set is
     the one a reader has to act on, and looking it up on another screen is
     the step that put two ads in AS012 when the move said AS013. Resolved
     through the Builder's own chooser, so the name here and the set that
     opens are the same set. */
  const landing = (step, rung) => {
    const label = shape.label(rung);
    const kind = MOVE_KIND[step?.key]?.[0];
    const set = kind && data ? suggestedTargetAdset(data, kind, [sel.ad], rung) : null;
    return set?.number ? `${label} · ${set.number}` : label;
  };
  return (
    <div className="panel lside">
      <div className="lside__eyebrow">Selected ad</div>
      <CodeRail name={sel.ad.adName} size="sm" />
      <div className="lside__nums">
        <span>
          <b>{sel.cpl != null ? MONEY.format(sel.cpl) : "—"}</b>
          <small>per lead</small>
        </span>
        <span>
          <b>
            {sel.paid} <em>of {sel.leads}</em>
          </b>
          <small>leads of opt-ins</small>
        </span>
        <span>
          <b>{sel.spent ? MONEY.format(sel.spent) : "—"}</b>
          <small>spent</small>
        </span>
      </div>
      <div className="lside__route">
        <span className="lroute">{shape.label(from)}</span>
        <span className="lroute__arrow">→</span>
        <span className={cx("lroute", `lroute--${shape.tone(to)}`)}>{to === from ? "Stays where it is" : shape.label(to)}</span>
      </div>
      <p className="lside__why">{sel.why}</p>
      {next && (
        <div className={cx("lnext", next.days && `lnext--${next.step.tone}`)}>
          <span className="lnext__eyebrow">If it carries on like this</span>
          {next.days ? (
            <p>
              At {MONEY.format(Math.round(next.perDay))} a day, in <b>{next.days === 1 ? "a day" : `${next.days} days`}</b> the
              rule reads it as <b>{next.step.label.toLowerCase()}</b>
              {next.to !== from && next.step.verb ? <> — {landing(next.step, next.to)}</> : null}.
            </p>
          ) : next.heldByScore && next.score != null ? (
            /* NOT A DAY, BUT STILL A NUMBER — see SAYING WHICH SCORE, THOUGH
               in whatHappensNext. */
            <p>
              Spending will not move this one — its score will.{" "}
              {next.shortOf && next.shortOf.length ? (
                <>
                  At <b>{next.score}</b> the score is already past the winner line; what is missing is{" "}
                  {next.shortOf
                    .map((s) => (s.what === "leads" ? `${s.need} more paid lead${s.need === 1 ? "" : "s"} in 7 days` : `${s.need} more sale${s.need === 1 ? "" : "s"} in 14 days`))
                    .join(" and ")}
                  {next.ifBest ? <>, and it goes to <b>{landing(next.ifBest.step, next.ifBest.to)}</b></> : null}.
                </>
              ) : next.ceiling ? (
                /* The cap's own words, split at its colon: "held at 59" as the
                   claim, the rest as the reason it is held there. */
                <>
                  The score is <b>{next.ceiling.split(": ")[0]}</b> — {next.ceiling.split(": ").slice(1).join(": ")}.
                </>
              ) : next.near === "best" ? (
                <>
                  At <b>{next.score}</b> it is {next.toBest} short of the {rules.bestFrom ?? BEST_FROM} that would send it to{" "}
                  <b>{next.ifBest ? landing(next.ifBest.step, next.ifBest.to) : "a winner set"}</b>.
                </>
              ) : (
                <>
                  At <b>{next.score}</b> it is {next.overPoor} above the {rules.poorUnder ?? POOR_UNDER} that would send it to{" "}
                  <b>{next.ifPoor ? landing(next.ifPoor.step, next.ifPoor.to) : "the graveyard"}</b>.
                </>
              )}
            </p>
          ) : next.heldByScore ? (
            <p>Nothing changes on spend alone — this one moves when its score does.</p>
          ) : (
            <p>Nothing changes in the next {FORECAST_DAYS} days at this rate.</p>
          )}
        </div>
      )}
      {/* The journey, oldest first: every set this creative has run in, ending where it is now. */}
      <div className="lside__eyebrow">Journey</div>
      {sel.trail.length ? (
        <div className="ljourney">
          {[...sel.trail].reverse().map((s) => (
            <span key={s.ad.id} className={cx("ljourney__step", `ljourney__step--${TONE[s.lane]}`)}>
              <b>{s.adset?.number || "—"}</b> {laneLabel(s.lane)} · {s.ad.number}
            </span>
          ))}
          <span className={cx("ljourney__step", "is-now", `ljourney__step--${TONE[sel.lane]}`)}>
            <b>{sel.adset?.number || "—"}</b> {laneLabel(sel.lane)} · {sel.ad.number} · now
          </span>
        </div>
      ) : (
        <p className="lside__why">First run — not copied from another ad.</p>
      )}
    </div>
  );
}

/* WHICH SET IS WHAT.

   Said once here, and read by every card and every rung afterwards. Until
   something is said the type on the ad set stands and the rung is worked out
   from what each ad was copied out of, so this panel is a correction rather
   than a form to fill in before the screen works at all. */
/* ==========================================================================
   THE RUNGS — the shape of the funnel, edited where it is read

   Everything about the ladder that used to be in the code: how many rungs
   there are, what they are called, what kind each one is, the order they are
   drawn in, and where each of the five verdicts sends an ad.

   The only change here that can lose something is removing a rung, and it
   loses nothing: it asks where the ads standing there should go and where
   the rules that named it should point, and does nothing at all until both
   are answered. See rungRemoval.
   ========================================================================== */

function RemoveRung({ config, rungKey, ads, sets, onCancel, onRemove }) {
  const ask = rungRemoval(config, rungKey, { adsOn: ads, setsOn: sets });
  const others = ask.others;
  const [moveTo, setMoveTo] = useState(others[0]?.key || "");
  const [pointAt, setPointAt] = useState(others[0]?.key || KILL);
  if (!ask.canRemove) {
    return (
      <div className="rungrow__ask">
        <p>A ladder needs at least one step. Add another before taking this one away.</p>
        <button type="button" className="btn btn--quiet btn--sm" onClick={onCancel}>
          Never mind
        </button>
      </div>
    );
  }
  return (
    <div className="rungrow__ask">
      {ask.needsAds && (
        <label>
          <b>
            {ask.ads} ad{ask.ads === 1 ? "" : "s"} {ask.ads === 1 ? "is" : "are"} currently on this rung.
          </b>{" "}
          Where should they go?
          <Select className="input input--sm" value={moveTo} onChange={(e) => setMoveTo(e.target.value)}>
            {others.map((r) => (
              <option key={r.key} value={r.key}>
                {r.label}
              </option>
            ))}
          </Select>
        </label>
      )}
      {ask.needsRoutes && (
        <label>
          <b>
            {ask.routes.length} rule{ask.routes.length === 1 ? "" : "s"} send{ask.routes.length === 1 ? "s" : ""} ads here.
          </b>{" "}
          Where should they point?
          <Select className="input input--sm" value={pointAt} onChange={(e) => setPointAt(e.target.value)}>
            <option value={KILL}>Killed</option>
            <option value={STAY}>Stays where it is</option>
            {others.map((r) => (
              <option key={r.key} value={r.key}>
                {r.label}
              </option>
            ))}
          </Select>
          <em className="rungrow__which">{ask.routes.map((r) => `${r.label} · ${r.verdict}`).join(" · ")}</em>
        </label>
      )}
      <div className="row" style={{ gap: 7 }}>
        <button type="button" className="btn btn--sm" onClick={() => onRemove({ moveAdsTo: moveTo, pointRoutesAt: pointAt })}>
          Remove it
        </button>
        <button type="button" className="btn btn--quiet btn--sm" onClick={onCancel}>
          Never mind
        </button>
      </div>
    </div>
  );
}

/* The "Full at N" box. It used to be fully controlled and coerced every keystroke to a number of at least 1, so clearing the box
   snapped it straight back to 1 and a new value could not be typed. It keeps what is being typed, saves each valid whole number
   (1 or more) as it is typed, and puts the saved value back on blur if the box was left empty or invalid. */
function CapInput({ value, disabled, onCommit }) {
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(value)), [value]);
  return (
    <input
      className="input input--sm rungrow__n"
      type="number"
      min="1"
      step="1"
      inputMode="numeric"
      value={draft}
      disabled={disabled}
      onChange={(e) => {
        setDraft(e.target.value);
        const n = Math.floor(Number(e.target.value));
        if (e.target.value !== "" && Number.isFinite(n) && n >= 1) onCommit(n);
      }}
      onBlur={() => setDraft(String(value))}
    />
  );
}

/* THE OPEN FUNNEL'S RULES, ON ONE GRID.

   Steps down the side, the five verdicts across the top. The head of each
   column says what that verdict IS — the score and the prices that decide
   it, typed into where they are read — and every cell under it says where
   that verdict sends an ad from that step. It used to be a step editor a
   screen and a half long with a prices panel beside it, and they were always
   two halves of one sentence: "an ad scoring 75 or more on L1 · Testing
   moves to L1 · Winner".

   The steps and where they send ads are the register's, shared by everyone;
   the numbers are this browser's (see useRules). The settings that are set
   once and then read — a Retest's promotion rule, a step's cap — stay behind
   the ⚙ on their row. */
const VERDICT_TONE = { good: "green", middle: "", poor: "red", starved: "amber", none: "" };
const DEST_TONE = { [KILL]: "red", [STAY]: "", [WAIT]: "" };

function RuleNum({ value, onChange, unit, max, label }) {
  return (
    <span className="frules__numwrap">
      {unit === "₹" && <i>₹</i>}
      <input
        className="frules__num"
        type="number"
        min="0"
        max={max}
        value={value ?? ""}
        aria-label={label}
        onChange={(e) => onChange(e.target.value)}
      />
      {unit && unit !== "₹" && <i>{unit}</i>}
    </span>
  );
}

function FunnelRules({ config, rows, onChange, funnelName, standardSteps, rules, setRule, resetRules }) {
  const [removing, setRemoving] = useState(null);
  // Which step has its settings showing, if any.
  const [open, setOpen] = useState(null);
  const [adding, setAdding] = useState(false);
  const onRung = (key) => rows.filter((r) => r.rung === key && r.step.key !== "killed").length;
  const setsOn = (key) => [...new Set(rows.filter((r) => r.rung === key && r.adset).map((r) => r.adset.id))];
  const kindOf = new Map(config.rungs.map((r) => [r.key, r.kind]));
  const hasGraveyard = config.rungs.some((r) => r.kind === "graveyard");

  /* ADDING A STEP. A funnel without a Graveyard sends Poor to Killed (the
     Image funnel's standard shape). Adding its first Graveyard points every
     Testing and Winner step's Poor at it — what the standard funnel does —
     and puts it straight after the last of them, so it works the moment it
     exists rather than waiting for five dropdowns to be changed by hand. Any
     cell can still be pointed elsewhere afterwards. */
  const addStep = (kind) => {
    let next = addRung(config, kind);
    if (kind === "graveyard" && !hasGraveyard) {
      const grave = next.rungs.find((r) => r.kind === "graveyard");
      next.rungs
        .filter((r) => r.kind === "test" || r.kind === "winner")
        .forEach((r) => {
          if (next.routes[r.key]?.poor === KILL) next = setRoute(next, r.key, "poor", grave.key);
        });
      const lastFeeder = Math.max(...next.rungs.map((r, i) => (r.kind === "test" || r.kind === "winner" ? i : -1)));
      for (let i = next.rungs.findIndex((r) => r.key === grave.key); i > lastFeeder + 1; i -= 1) {
        next = moveRung(next, grave.key, -1);
      }
    }
    onChange(next);
  };
  const num = (key, unit, label) => (
    <RuleNum value={rules[key]} unit={unit} max={SCORE_KEYS.has(key) ? 100 : undefined} label={label} onChange={(v) => setRule(key, v)} />
  );
  const rupees = (n) => `₹${Math.round(Number(n) || 0).toLocaleString("en-IN")}`;

  // What each verdict IS, at the head of its column.
  const heads = {
    good: (
      <>
        <span>Score ≥ {num("bestFrom", "", "Winner: score at or above")}</span>
        <span>No score: lead ≤ {num("winCpl", "₹", "Winner: a lead at or under")}</span>
        <span className="frules__proven" title="A proven seller: this score, with this many paid leads in 7 days and sales in 14 days, all at once">
          Proven seller: score ≥ {num("winScore", "", "Proven seller: score at or above")}
        </span>
        <span className="frules__proven" title="A proven seller: this score, with this many paid leads in 7 days and sales in 14 days, all at once">
          with {num("winLeads7", "leads/7d", "Proven seller: paid leads in 7 days")} + {num("winSales14", "sales/14d", "Proven seller: sales in 14 days")}
        </span>
      </>
    ),
    middle: (
      <span className="frules__said">
        Score {rules.poorUnder}–{Math.max(rules.poorUnder, rules.bestFrom - 1)}, or a lead between {rupees(rules.winCpl)} and{" "}
        {rupees(rules.poorCpl)}
      </span>
    ),
    poor: (
      <>
        <span>Score &lt; {num("poorUnder", "", "Graveyard: score under")}</span>
        <span>No score: lead &gt; {num("poorCpl", "₹", "Graveyard: a lead over")}</span>
        {!hasGraveyard && (
          <span className="frules__said">No Graveyard step here, so a poor ad is killed — add one to keep them.</span>
        )}
      </>
    ),
    starved: (
      <>
        <span>No lead, spent ≤ {num("noSpendUpTo", "₹", "Retest: spent up to")}</span>
        <span>or after {num("noLeadDays", "days", "Retest: no lead after this many days")}</span>
      </>
    ),
    none: <span className="frules__said">No score yet, and not past either price</span>,
  };

  return (
    <div className="panel panel--pad stack frules">
      <div className="frules__top">
        <div className="section-title" style={{ margin: 0 }}>
          The {funnelName} funnel's rules
        </div>
        <span className="frules__note">
          With a paid lead an ad is judged on its <b>score</b>, before that on what a lead <b>costs</b>. Steps and where
          they send ads are saved for everyone; the numbers are kept in this browser. Other pages keep the app's 75 / 40.
        </span>
      </div>

      {rules.bestFrom <= rules.poorUnder && (
        <p className="lrules__warn">
          The Winner score ({rules.bestFrom}) has to be above the Graveyard score ({rules.poorUnder}) — as it stands, every
          scored ad reads as a winner.
        </p>
      )}

      <div className="frules__scroll">
        <div className="frules__grid" role="table" aria-label={`The ${funnelName} funnel's rules`}>
          <div className="frules__corner" role="columnheader">
            Step
          </div>
          {VERDICTS.map((v) => (
            <div key={v} role="columnheader" className={cx("frules__head", VERDICT_TONE[v] && `frules__head--${VERDICT_TONE[v]}`)}>
              <b>{VERDICT_WORDS[v]}</b>
              {heads[v]}
            </div>
          ))}
          <div className="frules__corner" role="columnheader" aria-label="Actions" />

          {config.rungs.map((rung, i) => {
            /* The other steps of this kind, which are the only places a full one
               can open into — see IT CAN ONLY OPEN ANOTHER OF ITS OWN KIND. */
            const sameKind = config.rungs.filter((r) => r.key !== rung.key && r.kind === rung.kind);
            const tone = TONE[rung.kind] || "dark";
            const ads = onRung(rung.key);
            return (
              <React.Fragment key={rung.key}>
                <div className={cx("frules__step", `frules__step--${tone}`)} role="rowheader">
                  <input
                    className="frules__name"
                    value={rung.label}
                    onChange={(e) => onChange(renameRung(config, rung.key, e.target.value))}
                    aria-label={`Name for ${rung.label}`}
                  />
                  <span className="frules__meta">
                    <Select
                      className={cx("frules__kind", `frules__kind--${tone}`)}
                      value={rung.kind}
                      onChange={(e) => onChange(setKind(config, rung.key, e.target.value))}
                      aria-label={`Kind of ${rung.label}`}
                    >
                      {KIND_KEYS.map((k) => (
                        <option key={k} value={k}>
                          {KINDS[k].label}
                        </option>
                      ))}
                    </Select>
                    <span>
                      {ads} ad{ads === 1 ? "" : "s"}
                    </span>
                  </span>
                </div>
                {VERDICTS.map((v) => {
                  const dest = config.routes[rung.key]?.[v] ?? STAY;
                  const destTone = dest in DEST_TONE ? DEST_TONE[dest] : TONE[kindOf.get(dest)] || "";
                  return (
                    <div key={v} className="frules__cell" role="cell">
                      <Select
                        className={cx("input input--sm frules__dest", destTone && `frules__dest--${destTone}`)}
                        value={dest}
                        onChange={(e) => onChange(setRoute(config, rung.key, v, e.target.value))}
                        aria-label={`${rung.label}: where ${VERDICT_WORDS[v].toLowerCase()} goes`}
                      >
                        <option value={STAY}>Stays</option>
                        <option value={WAIT}>Stays · too early</option>
                        <option value={KILL}>Killed</option>
                        {config.rungs
                          .filter((r) => r.key !== rung.key)
                          .map((r) => (
                            <option key={r.key} value={r.key}>
                              {r.label}
                            </option>
                          ))}
                      </Select>
                    </div>
                  );
                })}
                <div className="frules__acts" role="cell">
                  <button type="button" className="frules__icon" disabled={i === 0} title="Move it up" onClick={() => onChange(moveRung(config, rung.key, -1))}>
                    <ChevronUp size={13} />
                  </button>
                  <button
                    type="button"
                    className="frules__icon"
                    disabled={i === config.rungs.length - 1}
                    title="Move it down"
                    onClick={() => onChange(moveRung(config, rung.key, 1))}
                  >
                    <ChevronDown size={13} />
                  </button>
                  {/* The settings under a step — the promotion rule and the cap —
                      are set once and then read, so they wait behind this. */}
                  <button
                    type="button"
                    className={cx("frules__icon", open === rung.key && "is-on", (rung.fullAt || rung.kind === "retest") && "has-dot")}
                    title="The promotion rule and the cap on this step"
                    onClick={() => setOpen(open === rung.key ? null : rung.key)}
                  >
                    <SlidersHorizontal size={12} />
                  </button>
                  <button
                    type="button"
                    className="frules__icon frules__icon--danger"
                    title="Take this step off the funnel"
                    onClick={() => setRemoving(removing === rung.key ? null : rung.key)}
                  >
                    <X size={13} />
                  </button>
                </div>

                {(open === rung.key || removing === rung.key) && (
                  <div className="frules__more">
                    {/* A Retest's promotion rule, said out loud on the step it belongs to. */}
                    {open === rung.key && rung.kind === "retest" && (
                      <label className="rungrow__flag">
                        <input
                          type="checkbox"
                          checked={rung.promoteOnlyFromTesting !== false}
                          onChange={(e) => onChange(setPromoteOnlyFromTesting(config, rung.key, e.target.checked))}
                        />
                        Only a creative that has never been in a Winner set may be promoted from here — a proven seller is
                        the one exception.
                      </label>
                    )}
                    {/* Full at N, then the next one opens — and only ever onto
                        another step of its own kind. See IT CAN ONLY OPEN
                        ANOTHER OF ITS OWN KIND. */}
                    {open === rung.key && (
                      <label className={cx("rungrow__flag", !sameKind.length && "is-nil")}>
                        <input
                          type="checkbox"
                          checked={Boolean(rung.fullAt && rung.overflowTo)}
                          disabled={!sameKind.length}
                          onChange={(e) =>
                            onChange(
                              setOverflow(
                                config,
                                rung.key,
                                e.target.checked
                                  ? {
                                      fullAt: rung.fullAt || 12,
                                      overflowTo: sameKind.some((r) => r.key === rung.overflowTo) ? rung.overflowTo : sameKind[0].key,
                                    }
                                  : {}
                              )
                            )
                          }
                        />
                        Full at
                        <CapInput
                          value={rung.fullAt || 12}
                          disabled={!sameKind.length}
                          onCommit={(n) =>
                            onChange(
                              setOverflow(config, rung.key, {
                                fullAt: n,
                                overflowTo: sameKind.some((r) => r.key === rung.overflowTo) ? rung.overflowTo : sameKind[0]?.key,
                              })
                            )
                          }
                        />
                        live ads, then the next one opens on
                        <Select
                          className="input input--sm"
                          value={rung.overflowTo || sameKind[0]?.key || ""}
                          disabled={!sameKind.length}
                          onChange={(e) => onChange(setOverflow(config, rung.key, { fullAt: rung.fullAt || 12, overflowTo: e.target.value }))}
                        >
                          {sameKind.map((r) => (
                            <option key={r.key} value={r.key}>
                              {r.label}
                            </option>
                          ))}
                        </Select>
                        {!sameKind.length && (
                          <em className="rungrow__none">— add a second {(KINDS[rung.kind]?.label || rung.kind).toLowerCase()} step first</em>
                        )}
                      </label>
                    )}
                    {removing === rung.key && (
                      <RemoveRung
                        config={config}
                        rungKey={rung.key}
                        ads={ads}
                        sets={setsOn(rung.key)}
                        onCancel={() => setRemoving(null)}
                        onRemove={(answers) => {
                          const done = removeRung(config, rung.key, { ...answers, adsOn: ads, setsOn: setsOn(rung.key) });
                          if (!done.ok) return;
                          onChange(done.ladder, done.moved);
                          setRemoving(null);
                        }}
                      />
                    )}
                  </div>
                )}
              </React.Fragment>
            );
          })}
        </div>
      </div>

      <div className="frules__foot">
        {adding ? (
          <>
            <span className="frules__note">A step of which kind?</span>
            {KIND_KEYS.map((k) => (
              <button
                key={k}
                type="button"
                className="btn btn--quiet btn--sm"
                onClick={() => {
                  addStep(k);
                  setAdding(false);
                }}
              >
                {KINDS[k].label}
              </button>
            ))}
            <button type="button" className="btn btn--quiet btn--sm" onClick={() => setAdding(false)}>
              Never mind
            </button>
          </>
        ) : (
          <>
            <button type="button" className="btn btn--quiet btn--sm" onClick={() => setAdding(true)}>
              <Plus size={12} /> Add a step
            </button>
            <span className="frules__spacer" />
            <button type="button" className="btn btn--quiet btn--sm" onClick={() => onChange(null)} title={standardSteps}>
              <RotateCcw size={12} /> Standard steps
            </button>
            <button
              type="button"
              className="btn btn--quiet btn--sm"
              onClick={resetRules}
              title="Score 75 / 40 · proven seller 70 with 10 leads and 10 sales · ₹600 / ₹1,700 · ₹500 or 14 days"
            >
              <RotateCcw size={12} /> Standard numbers
            </button>
          </>
        )}
      </div>
    </div>
  );
}

/* WHICH AD SET IS WHICH STEP OF WHICH FUNNEL — see lib/ladderfunnels.js.

   Two columns, Video and Image, each listing its own steps and, under each
   step, the ad sets standing on it. A set placed here by hand is a solid
   chip. A set nobody has placed stands where its ads and its type put it —
   the funnel most of its ads belong to, the step its set type implies — and
   shows as a dashed chip marked auto, with a tick to fix it there.

   "Add ad set" on a step puts any set on it, moving it off wherever it was,
   the other funnel included. × takes a set out of both funnels; those
   gather at the foot, where ↺ hands one back to the automatic reading. */
const setName = (s) => String(s?.name || "").replace(new RegExp(`^${s?.number || "\\b"}[_\\s-]*`, "i"), "") || s?.name || "";

function FunnelSetup({ data, onPlace, onOff, onForget }) {
  const ladders = useMemo(() => Object.fromEntries(FUNNEL_KEYS.map((f) => [f, ladderOf(data, f)])), [data]);
  const assigns = useMemo(() => Object.fromEntries(FUNNEL_KEYS.map((f) => [f, assignFor(data, f)])), [data]);

  const adsIn = useMemo(() => {
    const m = new Map();
    data.ads.forEach((a) => {
      const c = m.get(a.adsetId) || { all: 0, live: 0 };
      c.all += 1;
      if (a.status === "Active") c.live += 1;
      m.set(a.adsetId, c);
    });
    return m;
  }, [data.ads]);

  // Where each set stands now: its funnel and step, and whether that was said or worked out.
  const where = useMemo(() => {
    const m = new Map();
    data.adsets.forEach((s) => {
      const funnel = funnelOfSet(s, data);
      if (!funnel) {
        m.set(s.id, { off: true });
        return;
      }
      const config = ladders[funnel];
      const now = assignmentOf(s, assigns[funnel], config);
      const rung = now.rung || nthOfKind(config, laneOf(s), 1)?.key || config.rungs[0]?.key;
      m.set(s.id, { funnel, rung, auto: !isPlaced(s, data) });
    });
    return m;
  }, [data, ladders, assigns]);

  const describe = (s) => {
    const w = where.get(s.id);
    if (!w || w.off) return "in neither funnel";
    const label = ladders[w.funnel].rungs.find((r) => r.key === w.rung)?.label || w.rung;
    return `${funnelLabel(w.funnel)} · ${label}${w.auto ? " (auto)" : ""}`;
  };

  const chip = (s, w, funnel, rungKey) => {
    const n = adsIn.get(s.id) || { all: 0, live: 0 };
    return (
      <span
        key={s.id}
        className={cx("fsetup__chip", w.auto && "fsetup__chip--auto")}
        title={`${s.name} · ${n.all} ad${n.all === 1 ? "" : "s"}, ${n.live} live${w.auto ? " · placed automatically from its ads and its set type" : ""}`}
      >
        <b>{s.number}</b>
        <span className="fsetup__chipname">{setName(s)}</span>
        <em>{n.live} live</em>
        {w.auto && <i className="fsetup__auto">auto</i>}
        {w.auto && (
          <button type="button" className="fsetup__x" title="Fix it on this step" onClick={() => onPlace(s, funnel, rungKey)}>
            <Check size={11} />
          </button>
        )}
        <button type="button" className="fsetup__x" title="Take it out of both funnels" onClick={() => onOff(s)}>
          <X size={11} />
        </button>
      </span>
    );
  };

  const off = data.adsets.filter((s) => where.get(s.id)?.off);

  return (
    <div className="panel panel--pad stack fsetup">
      <div>
        <div className="section-title" style={{ margin: 0 }}>
          Set up the two funnels
        </div>
        <p className="ladder__blurb">
          Put each ad set on a step of the <b>Video</b> or the <b>Image</b> funnel. A set you haven't placed sits where
          its ads and its set type put it (<i>auto</i>) — press ✓ to fix it there. × takes a set out of both funnels.
          Each funnel's own steps and prices are under <b>Steps</b> and <b>Prices</b> while that funnel is open.
        </p>
      </div>
      <div className="fsetup__cols">
        {FUNNELS.map((f) => {
          const Icon = f.key === "image" ? ImageIcon : Film;
          const count = data.adsets.filter((s) => where.get(s.id)?.funnel === f.key).length;
          return (
            <section key={f.key} className={cx("fsetup__col", `fsetup__col--${f.key}`)}>
              <header className="fsetup__head">
                <span className="fsetup__icon">
                  <Icon size={14} />
                </span>
                <b>{f.label} funnel</b>
                <span>
                  {count} ad set{count === 1 ? "" : "s"}
                </span>
              </header>
              {ladders[f.key].rungs.map((rung) => {
                const here = data.adsets.filter((s) => {
                  const w = where.get(s.id);
                  return w && !w.off && w.funnel === f.key && w.rung === rung.key;
                });
                const others = data.adsets.filter((s) => {
                  const w = where.get(s.id);
                  return !(w && !w.off && !w.auto && w.funnel === f.key && w.rung === rung.key);
                });
                return (
                  <div className="fsetup__step" key={rung.key}>
                    <span className={cx("fsetup__name", `fsetup__name--${TONE[rung.kind] || "dark"}`)}>{rung.label}</span>
                    <div className="fsetup__sets">
                      {here.map((s) => chip(s, where.get(s.id), f.key, rung.key))}
                      <Select
                        className="input input--sm fsetup__add"
                        value=""
                        onChange={(e) => {
                          const s = data.adsets.find((x) => x.id === e.target.value);
                          if (s) onPlace(s, f.key, rung.key);
                        }}
                        aria-label={`Add an ad set to ${f.label} · ${rung.label}`}
                      >
                        <option value="">+ Add ad set</option>
                        {others.map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.number} · {setName(s)} — now {describe(s)}
                          </option>
                        ))}
                      </Select>
                    </div>
                  </div>
                );
              })}
            </section>
          );
        })}
      </div>
      {off.length > 0 && (
        <div className="fsetup__off">
          <i>In neither funnel</i>
          {off.map((s) => (
            <span key={s.id} className="fsetup__chip fsetup__chip--off" title={s.name}>
              <b>{s.number}</b>
              <span className="fsetup__chipname">{setName(s)}</span>
              <button type="button" className="fsetup__x" title="Back to automatic" onClick={() => onForget(s)}>
                <RotateCcw size={11} />
              </button>
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

/* `server` / `onQuery` (rebuild phase 3): the native page reads the dates and this browser's
   prices from onQuery and hands back the engine's rows from the server (figures.js
   ladderFigures) — given, the rows are not read here. */
function LadderBoard({ data, update, leadRows, spendRows, adFacts, onBuild, lane, onClearLane, term = "", setTerm = () => {}, server = null, onQuery = null }) {
  /* ADS META IS RUNNING THAT THE REGISTER HAS NEVER HEARD OF.

     Every count on this page is of ads the register holds, so one made
     straight in Ads Manager is worth nothing here: a retest set holding
     twelve live ads read ten, and the step that fills at twelve would
     never have filled. The sync already knows about them — this is where
     they get said. */
  const unregistered = useMemo(() => server?.unregistered || planFromMeta(adFacts, data), [server, adFacts, data]);
  /* Only the running ones are said out loud. An ad named before the
     convention existed and paused in August takes no share of a budget and
     fills no step, so a line about it would never stop being there and
     never mean anything. */
  const unreadable = unregistered.skipped.filter((s) => s.live).length;
  const [{ from, to }, setRange] = useLocalRange("adfarmer.ladderRange", () => buildPresets(todayIso()));
  /* WHICH FUNNEL IS OPEN: Video or Image — see lib/ladderfunnels.js. Each has
     its own steps, its own prices and its own ad sets, and everything below
     this line is about the open one. Remembered, like Live only. */
  const [funnel, setFunnel] = useLocalPick("adfarmer.ladderFunnel", FUNNEL_KEYS);
  const videoRules = useRules(RULES_KEYS.video);
  const imageRules = useRules(RULES_KEYS.image);
  const rulesOf = { video: videoRules[0], image: imageRules[0] };
  const [rules, setRule, resetRules] = funnel === "image" ? imageRules : videoRules;
  useEffect(() => {
    onQuery?.({ from, to, rules: { video: videoRules[0], image: imageRules[0] } });
  }, [onQuery, from, to, videoRules[0], imageRules[0]]); // eslint-disable-line react-hooks/exhaustive-deps
  /* THE LADDER THIS SCREEN IS DRAWING — see lib/ladderconfig.js. Read once
     from the register, handed to the engine and to every part of the
     screen, so no two of them can be drawing different funnels. */
  const ladders = useMemo(
    () => Object.fromEntries(FUNNEL_KEYS.map((f) => [f, ladderOf(data, f)])),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [data.ladder, data.imageLadder]
  );
  const config = ladders[funnel];
  const shape = useMemo(() => shapeOf(config), [config]);
  // The open funnel's ad sets as the engine sees them: its own, and every other set off.
  const assigns = useMemo(() => Object.fromEntries(FUNNEL_KEYS.map((f) => [f, assignFor(data, f)])), [data]);
  const assign = assigns[funnel];

  const [showSets, setShowSets] = useState(false);
  const [showRungs, setShowRungs] = useState(false);
  const [showRunning, setShowRunning] = useLocalToggle("adfarmer.ladderRunning", false);
  /* The ad being watched, and which set the still-running list is narrowed
     to. Neither is remembered: both are about the minute somebody is
     having, not about how they like to read this page. */
  const [playing, setPlaying] = useState(null);
  const [runSet, setRunSet] = useState("");
  // Only ads switched on in Ads Manager, unless asked otherwise. Remembered.
  const [liveOnly, setLiveOnly] = useLocalToggle("adfarmer.ladderLiveOnly", true);
  // Which rung is open (null: the first one with decisions waiting), which ad is picked.
  const [rungPick, setRungPick] = useState(null);
  const [selId, setSelId] = useState(null);
  const [sortKey, setSortKey] = useState("priority");
  const [sortDir, setSortDir] = useState("desc");
  const [setPick, setSetPick] = useState("");
  const [showAll, setShowAll] = useState(false);
  // Whether Clear has been pressed once and is asking.
  const [clearing, setClearing] = useState(false);

  /* A fortnight to begin with, not all time. The ladder asks what an ad is
     doing NOW — a creative carried by a good month in July is exactly the
     one this screen exists to catch. */
  useEffect(() => {
    if (from || to) return;
    if (localStorage.getItem("adfarmer.ladderRange") != null) return;
    const fortnight = buildPresets(todayIso()).find((p) => p.key === "last14");
    if (fortnight) setRange(fortnight.from, fortnight.to);
    // Once, on the first visit: after that the window is the reader's own.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const windowed = useMemo(() => {
    const { rows: kept } = filterByDate(leadRows || [], from, to);
    return aggregate(kept, data);
  }, [from, to, leadRows, data]);

  /* Spend per ad over the same dates as the leads above it. Two windows on
     one card would put a fortnight's spend over a month's paid leads and
     call the answer a CPL. */
  const spent = useMemo(() => {
    const byNumber = new Map(data.ads.map((a) => [String(a.number).toUpperCase(), a.id]));
    const byAd = new Map();
    /* The days it actually spent on, counted in the same pass — what a rate
       is divided by. See HOW LONG IT WILL SIT THERE in lib/ladder.js. */
    const days = new Map();
    (spendRows || []).forEach((r) => {
      const amount = Number(r.spend) || 0;
      if (!amount || !r.adNumber) return;
      if ((from || to) && (!r.iso || (from && r.iso < from) || (to && r.iso > to))) return;
      const id = byNumber.get(String(r.adNumber).toUpperCase());
      if (!id) return;
      byAd.set(id, (byAd.get(id) || 0) + amount);
      if (!days.has(id)) days.set(id, new Set());
      days.get(id).add(r.iso);
    });
    return { byAd, days: new Map([...days].map(([id, set]) => [id, set.size])) };
  }, [spendRows, data, from, to]);
  const spentIn = spent.byAd;
  const spendDays = spent.days;

  /* WHAT CAME IN ON THESE DATES, whenever the lead that paid it arrived.

     Everything else here is bucketed by the lead's own day, so a sale paid
     on the 26th against a lead from the 16th falls outside a fortnight that
     holds both. The spend is dated the day it went out, so the window shows
     an ad's cost in full and its revenue late. AD081 was offered the
     graveyard for spending ₹2,241 and buying no lead, in a fortnight that
     contained a ₹29,000 sale of its own. */
  const soldIn = useMemo(() => {
    const byNumber = new Map(data.ads.map((a) => [String(a.number).toUpperCase(), a.id]));
    const out = new Map();
    (leadRows || []).forEach((r) => {
      if (!r.converted || !r.convIso || !r.adNumber) return;
      if ((from && r.convIso < from) || (to && r.convIso > to)) return;
      const id = byNumber.get(String(r.adNumber).toUpperCase());
      if (!id) return;
      const seen = out.get(id) || { sales: 0, value: 0 };
      seen.sales += 1;
      seen.value += Number(r.amount) || 0;
      out.set(id, seen);
    });
    return out;
  }, [leadRows, data, from, to]);

  /* NOT ONE RUPEE AGAINST A FORTNIGHT OF LEADS.

     Every price on this page is spend over leads, so with the spend
     document missing every card is arithmetic on a nought. The individual
     cards no longer claim anything — see A LEAD THAT COST NOTHING in
     lib/ladder.js — but a page of ads that have all gone quiet looks much
     like a page of ads nobody has funded, and the difference matters. So
     the page says which it is.

     Leads and no spend AT ALL, rather than a threshold: one ad with a
     missing row is an ad, and the whole document absent is an outage. */
  const noSpendAtAll = useMemo(
    () => (server ? server.noSpendAtAll : !(spendRows || []).length && (leadRows || []).length > 0),
    [server, spendRows, leadRows]
  );

  /* The same whole history every other screen scores on — so the rung an ad
     is sent to and the box it sits in on Moves are one decision, not two. */
  /* THE DAY THE DATA RUNS TO - the clock only while the database is up to date. Days-since figures (last sale, a
     run of days, how soon an ad reaches the Winner line) are counted back from the newest lead or spend day we
     hold, so a database that has not been fed for a few days does not read as a long silence. */
  const dataDay = useMemo(() => {
    const today = todayIso();
    let newest = "";
    [leadRows, spendRows].forEach((rows) => (rows || []).forEach((r) => {
      const d = r.iso ? String(r.iso).slice(0, 10) : "";
      if (d > newest && d <= today) newest = d;
    }));
    return newest || today;
  }, [leadRows, spendRows]);
  const whole = useMemo(() => wholeHistory(leadRows, spendRows, data, makeIgnore(data), dataDay), [leadRows, spendRows, data, dataDay]);

  /* The ad's own figures, against the account's own — the same pair the
     Moves card prints, so the two screens show one set of facts. Whole-life
     on both sides: a benchmark taken over the window would shift under the
     ad every time the dates moved. */
  const overallOf = useMemo(() => {
    const acc = costMetrics(whole.spend.totals, whole.leads.totals);
    const accountCpl = whole.leads.totals?.paid ? (whole.spend.totals?.spend || 0) / whole.leads.totals.paid : null;
    return (ad) => {
      const lead = whole.leads.byAd.get(ad.id);
      const money = whole.spend.byAd.get(ad.id);
      if (!lead && !money) return null;
      const own = costMetrics(money || null, lead || {});
      return {
        roas: own.roas,
        cpl: own.cpl,
        accountRoas: acc.roas,
        accountCpl,
        beatsRoas: own.roas != null && acc.roas != null && own.roas >= acc.roas,
        beatsCpl: own.cpl != null && accountCpl != null && own.cpl <= accountCpl,
        sale: lastSaleOf(whole, ad.id),
      };
    };
  }, [whole]);

  /* BOTH FUNNELS, EACH THROUGH THE ENGINE WITH ITS OWN STEPS, PRICES AND SETS.
     The open one draws the page; the other is worked out too, so its switch
     can say how many decisions are waiting there and a search can find an ad
     on either. Each row says which funnel it was read on. */
  const videoPrices = rulesOf.video;
  const imagePrices = rulesOf.image;
  const rowsByFunnel = useMemo(
    () =>
      server?.rowsByFunnel ||
      Object.fromEntries(
        FUNNEL_KEYS.map((f) => [
          f,
          ladderRows(data, {
            leadAgg: windowed,
            spentIn,
            spendDays,
            soldIn,
            rules: f === "image" ? imagePrices : videoPrices,
            decisions: data.decisions || {},
            assign: assigns[f],
            adFacts,
            standing: (ad) => adStanding(ad, whole),
            /* WHAT A PROMOTED COPY DID OVER ITS WHOLE RUN — the one figure on
               this screen that must not move when the dates do. Whether a copy
               was ever funded is a fact about its life, and read off the window
               it changed answer with every press of the date picker. */
            copyLife: (id) => ({
              spent: whole.spend.byAd.get(id)?.spend || 0,
              paid: whole.leads.byAd.get(id)?.paid || 0,
              days: [...(whole.daily.get(id)?.values() || [])].filter((d) => (d.spend || 0) > 0).length,
            }),
            ladder: ladders[f],
          }).map((r) => ({ ...r, overall: overallOf(r.ad), funnel: f })),
        ])
      ),
    [server, data, windowed, spentIn, spendDays, soldIn, videoPrices, imagePrices, assigns, ladders, adFacts, whole, overallOf]
  );
  const rows = rowsByFunnel[funnel];
  const otherFunnel = funnel === "image" ? "video" : "image";
  const isShown = (r) => !liveOnly || r.ad.status === "Active" || r.step.key === "killed" || r.isNew;
  /* Decisions waiting on each funnel, counted the way the open funnel's own
     steps count them — on the ads Live only shows — so the number on a
     switch is the number of cards it opens on. */
  const waitingBy = useMemo(() => {
    const out = {};
    FUNNEL_KEYS.forEach((f) => {
      let n = 0;
      ladderRungs(rowsByFunnel[f].filter(isShown), ladders[f]).forEach((v, key) => {
        if (key !== "killed") n += v.decisions?.length || 0;
      });
      const live = rowsByFunnel[f].filter((r) => r.step.key !== "killed" && r.ad.status === "Active").length;
      const sets = new Set(rowsByFunnel[f].map((r) => r.adset?.id).filter(Boolean)).size;
      out[f] = { waiting: n, live, sets };
    });
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rowsByFunnel, ladders, liveOnly]);
  /* LIVE ONLY.

     A switched-off ad is not waiting on this screen: it has already been
     stopped, and a funnel full of them buries the ads that are spending
     money today. So the ladder draws only the ads that are on — every rung,
     every count, every ad set button and the best-ads list — until Live only
     is turned off, which is how the Graveyard's buried, switched-off ads are
     looked at when that is the question. */
  /* EXCEPT THE KILLED AND THE JUST-MADE, WHICH LIVE ONLY MUST NOT HIDE.

     A kill on this screen is an instruction: switch it off in Ads
     Manager. Do that and the ad stops being Active — and Live only, which
     is on by default, then hid it. The list telling you what to switch
     off emptied itself as you obeyed it, and the record of what the ad
     had cost by the time it was stopped went with it.

     So the way out keeps everything that has been sent down it. They
     gather at the foot of the funnel and stay there until the list is
     cleared by hand, which is the only thing that should empty it. */
  /* AND AN AD MADE HERE THIS WEEK, WHICH HAS NEVER BEEN SWITCHED ON AT ALL.

     Move AD158 to the Graveyard and the Builder writes AD182 into the
     Graveyard set — switched off, because it does not exist in Ads Manager
     yet and will not until you build it there. Live only then hid it, so
     the move landed on a rung the reader could not see it on, at the exact
     moment they were looking to check that it had.

     Switched OFF and never switched ON are not the same thing. This filter
     is here to stop stopped ads burying the ads spending money today, and
     an ad made an hour ago is burying nothing — it is the newest thing on
     the board. It shows for its first week, which is the window in which it
     is still a plan you are carrying out; after that an ad still not
     switched on is a stale plan and drops back out of the live view.

     Four ads on the register today, all four built this afternoon. */
  /* Every count on this page — the funnel, its rungs, the creatives number,
     Winner Watch, Best ads — is drawn from the open funnel's rows, so they
     all talk about the same funnel. (This used to be a Video / Poster filter
     on the ad's own media; the funnel an ad set feeds replaced it.) */
  const shownRows = useMemo(() => rows.filter(isShown), [rows, liveOnly]); // eslint-disable-line react-hooks/exhaustive-deps
  // Switched-off ads hidden by Live only, in the open funnel.
  const hiddenCount = rows.length - shownRows.length;
  // Everything on the way out, kept or not: what the Clear button acts on.
  const killedRows = useMemo(() => rows.filter((r) => r.step.key === "killed"), [rows]);
  const killedOff = killedRows.filter((r) => r.ad.status !== "Active").length;
  // Live creatives are the ones still in play; the way out is not a rung of them.
  /* "Live creatives" is what is RUNNING, so it counts neither the killed
     nor an ad that has not been built in Ads Manager yet. Those two are on
     the board for other reasons — see the note on shownRows. */
  const liveCount = shownRows.filter((r) => r.step.key !== "killed" && r.ad.status === "Active").length;
  const rungs = useMemo(() => ladderRungs(shownRows, config), [shownRows, config]);

  // The rung the screen opens on: wherever decisions are waiting, testing first.
  /* The rung the screen opens on: wherever decisions are waiting, in the
     order the ladder is drawn. Falls back to the first rung there is rather
     than to a rung named in the code. */
  const autoRung = shape.rungs.find((r) => r.key !== "killed" && rungs.get(r.key)?.decisions.length)?.key || shape.rungs[0]?.key;
  // A step picked on the other funnel is not a step on this one.
  const openKey = rungPick && rungs.has(rungPick) ? rungPick : autoRung;
  const open = rungs.get(openKey);

  /* THE SETS FEEDING THIS STEP, AND HOW MANY EACH HAS STILL RUNNING.

     Counted off the step's own list rather than off the register, so a
     button offers a number this table can actually show — a set with nine
     ads in it and none of them waiting here would otherwise sit in the row
     promising nine and filter to nothing. */
  const runningSets = useMemo(() => {
    const n = new Map();
    (open?.running || []).forEach((r) => {
      if (!r.adset) return;
      const seen = n.get(r.adset.id) || { id: r.adset.id, number: r.adset.number, n: 0 };
      seen.n += 1;
      n.set(r.adset.id, seen);
    });
    return [...n.values()].sort((a, b) => String(a.number).localeCompare(String(b.number)));
  }, [open]);

  /* A set picked on one step is not a set that exists on the next, so the
     choice is dropped rather than quietly filtering a list to nothing. */
  useEffect(() => {
    if (runSet && !runningSets.some((s) => s.id === runSet)) setRunSet("");
  }, [runSet, runningSets]);

  const runningRows = useMemo(
    () => (runSet ? (open?.running || []).filter((r) => r.adset?.id === runSet) : open?.running || []),
    [open, runSet]
  );
  const isOut = openKey === "killed";

  /* What the left column lists. On a lane, the ads wanting a decision; on
     the way out, the ads already killed, each with its Undo. */
  const queue = isOut ? open.rows : open.decisions;
  const setsHere = useMemo(() => {
    const seen = new Map();
    queue.forEach((r) => {
      if (r.adset) seen.set(r.adset.id, { set: r.adset, n: (seen.get(r.adset.id)?.n || 0) + 1 });
    });
    return [...seen.values()].sort((a, b) => a.set.number.localeCompare(b.set.number));
  }, [queue]);
  const activeSet = setsHere.some((s) => s.set.id === setPick) ? setPick : "";
  /* The rank is of the whole rung, not of whatever an ad-set filter has
     left on the screen: #3 is the third most expensive decision on this
     rung, and it stays #3 when the list beside it is narrowed. */
  const ranks = useMemo(() => priorityRanks(queue), [queue]);
  const listed = sortRows(activeSet ? queue.filter((r) => r.adset?.id === activeSet) : queue, sortKey, sortDir);
  const visible = showAll ? listed : listed.slice(0, PAGE);
  const more = listed.length - visible.length;

  const sel = shownRows.find((r) => r.ad.id === selId) || visible[0] || open.running[0] || null;
  /* What this rung does, read off its own rules. The six hand-written
     sentences could say things a routing table cannot know; a rung somebody
     made this morning has no such sentence, and a generated one cannot
     drift out of step with what the rung actually does. */
  const rule = {
    title: shape.label(openKey),
    body: openKey === "killed"
      ? "Switch these off in Ads Manager — Undo puts one back. Nothing leaves this list but Clear the list."
      : rungSentence(config, openKey, {
          money: (n) => `₹${Math.round(n).toLocaleString("en-IN")}`,
          prices: rules,
          /* Both halves, because an ad is judged on one or the other — see
             the note on the Prices panel. */
          scores: { best: rules.bestFrom ?? BEST_FROM, poor: rules.poorUnder ?? POOR_UNDER },
        }),
  };

  /* Where is this ad? Typed as a number — AD045 — and answered by opening
     the rung it is standing on with it picked, so the funnel marks it. */
  /* Searched on the open funnel first and then the other, so an ad is found
     wherever it stands. */
  const found = useMemo(() => {
    const want = term.trim().toUpperCase();
    if (!want) return null;
    const pick = (list) =>
      list.find((r) => String(r.ad.number).toUpperCase() === want) ||
      list.find((r) => String(r.ad.adName || "").toUpperCase().includes(want)) ||
      null;
    return pick(rowsByFunnel[funnel]) || pick(rowsByFunnel[otherFunnel]);
  }, [term, rowsByFunnel, funnel, otherFunnel]);
  // A search that names an ad on neither funnel — its set was taken off both — says so.
  const foundOff = useMemo(() => {
    const want = term.trim().toUpperCase();
    if (!want || found) return null;
    const ad = data.ads.find((a) => String(a.number).toUpperCase() === want);
    return ad ? { ad, set: data.adsets.find((s) => s.id === ad.adsetId) || null } : null;
  }, [term, found, data]);

  // A step's name on whichever funnel the row was read on.
  const rungLabelOf = (row) => shapeOf(ladders[row.funnel] || config).label(rungOf(row));

  /* Opening an ad opens its funnel too: a row from the other funnel switches
     the page across before its step is opened. */
  const focus = (row) => {
    if (row.funnel && row.funnel !== funnel) setFunnel(row.funnel);
    setRungPick(rungOf(row));
    setSelId(row.ad.id);
    setSetPick("");
    setShowAll(true);
  };

  const openFunnel = (f) => {
    if (f === funnel) return;
    setFunnel(f);
    setRungPick(null);
    setSelId(null);
    setSetPick("");
    setShowAll(false);
    setRunSet("");
  };

  // A search still finds a switched-off ad, to say where it is — but only a shown one is opened.
  const foundHidden = Boolean(found) && liveOnly && found.ad.status !== "Active";

  /* THE LANE A DASHBOARD TILE WAS PRESSED ON.

     "2 to retire" is a question about two particular ads, and the tile used
     to answer it by opening Moves — a screen nobody can reach any more. So
     it opens here instead, and it brings the ads with it rather than their
     number: the rows are the ones the tile counted, found by id, so the
     count on the Dashboard and the list on this screen cannot disagree.

     Kept in the order the ladder already sorts by, not the order they
     arrived in, so reading down the bar and reading down the rungs are the
     same walk. */
  // From both funnels: the tile counted the whole register, and pressing one opens its own funnel.
  const laneRows = useMemo(() => {
    if (!lane?.adIds?.length) return [];
    const want = new Set(lane.adIds);
    return FUNNEL_KEYS.flatMap((f) => rowsByFunnel[f]).filter((r) => want.has(r.ad.id));
  }, [lane, rowsByFunnel]);
  /* Live only can hide an ad the tile counted, because the tile counts the
     whole register. Said out loud rather than quietly showing fewer ads
     than the number next to them. */
  const laneShown = laneRows.filter((r) => !liveOnly || r.ad.status === "Active");
  const laneHidden = laneRows.length - laneShown.length;

  /* Opened on, once, when a lane arrives: the first of its ads, on its own
     rung, picked — which is what "show me which ads" means on this screen.
     Not on every render, or picking a second ad from the bar would snap
     back to the first. */
  useEffect(() => {
    if (laneShown.length) focus(laneShown[0]);
    // Only when a different lane arrives.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lane]);

  useEffect(() => {
    if (found && !foundHidden) focus(found);
    // Only when a different ad is found; focus itself is stable enough.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [found?.ad.id, foundHidden]);

  const openRung = (key) => {
    setRungPick(key);
    setSelId(null);
    setSetPick("");
    setShowAll(false);
  };

  const pickSort = (key) => {
    const choice = SORTS.find((s) => s.key === key);
    setSortKey(key);
    setSortDir(choice.dir);
  };

  const decide = (ad, decision, note) =>
    update((prev) => ({
      ...prev,
      decisions: { ...(prev.decisions || {}), [ad.id]: { decision, at: new Date().toISOString(), note: note || "" } },
    }));

  /* An assignment is a fact about the account, so it goes into the register.
     The prices are the opposite — a dial this browser turns — and they live
     the other side of that line on purpose. */
  /* A funnel and a step key on it — see lib/ladderfunnels.js. Off both
     funnels is its own word, and forgetting a set hands it back to the
     automatic reading (its ads' kind, its set type). */
  const placeOn = (set, f, rungKey) =>
    update((prev) => ({ ...prev, ladderSets: placeSet(prev.ladderSets, set.id, f, rungKey) }));
  const takeOff = (set) => update((prev) => ({ ...prev, ladderSets: setOffBoth(prev.ladderSets, set.id) }));
  const forgetSet = (set) => update((prev) => ({ ...prev, ladderSets: forgetPlacement(prev.ladderSets, set.id) }));

  /* CLEARING THE WAY OUT.

     The killed gather at the foot of the funnel and nothing takes them
     off it but this, which is the point: a list you did not empty is a
     list you can still read.

     It clears the ads that have actually been switched off in Ads
     Manager, and leaves the ones still running. Those are the whole
     reason the list exists — clearing an ad that is still spending would
     throw away the only reminder that it is, and the ad would come
     straight back up its old rung to be killed again.

     Two presses, because it is the one thing here that acts on several
     ads at once. Undo on a single card remains the way to take one back. */
  const clearTheList = () =>
    update((prev) => ({ ...prev, decisions: clearKilled(prev.decisions, killedRows).decisions }));

  const handlers = {
    onBuild,
    onKeep: (ad) => decide(ad, "keep", "you decided to leave this one"),
    onKill: (ad) => decide(ad, "kill", "killed — switch it off in Ads Manager"),
    onUndo: (ad) =>
      update((prev) => {
        const next = { ...(prev.decisions || {}) };
        delete next[ad.id];
        return { ...prev, decisions: next };
      }),
  };

  if (server?.loading) return <Empty>Reading the ladder…</Empty>;
  if (server ? !server.hasLeads : !leadRows?.length) {
    return (
      <div>
        <div className="page-head">
          <PageInfo page="ladder" />
          <div>
            <div className="eyebrow">Iteration</div>
            <h1 className="page-head__title">The ladder</h1>
          </div>
        </div>
        <Empty>Import the leads sheet on the Results screen — this reads the same figures.</Empty>
      </div>
    );
  }

  if (noSpendAtAll) {
    return (
      <div>
        <div className="page-head">
          <PageInfo page="ladder" />
          <div>
            <div className="eyebrow">Iteration</div>
            <h1 className="page-head__title">The ladder</h1>
          </div>
        </div>
        <Empty>
          No spend has come through for these dates, and every reading on this page is spend over leads. Nothing is
          decided until it arrives — press Update, or reload if the server was slow to answer.
        </Empty>
      </div>
    );
  }

  const title = isOut
    ? "Killed — off the ladder"
    : queue.length
      ? `${open.rung.label} — ${queue.length} decision${queue.length === 1 ? "" : "s"} waiting`
      : `${open.rung.label} — nothing to decide`;
  /* NOT "in this window" — it never was. A kill is a decision on the
     register, not a figure read off a fortnight, so it stands whatever
     dates are picked. What is worth saying instead is how many of them
     are still waiting to be switched off, because that is the work. */
  const killedWaiting = killedRows.length - killedOff;
  const sub = isOut
    ? open.rows.length === 0
      ? "nothing on the way out"
      : `${open.rows.length} on the way out · ${killedWaiting ? `${killedWaiting} still to switch off in Ads Manager` : "all switched off"}`
    : `${open.rows.length} ad${open.rows.length === 1 ? "" : "s"} on this step · ${open.running.length} still running${
        open.pending.length ? ` · ${open.pending.length} built, not in Ads Manager yet` : ""
      }`;

  return (
    <Shape.Provider value={shape}>
    <div className="ladderx">
      <div className="page-head page-head--split">
        <PageInfo page="ladder" />
        <div>
          {/* The instruction was two lines under the title on every visit,
              and it is read once. The funnel beside it already says "Press a
              rung to load its decisions", which is the half that matters, so
              the rest moves to the title's own hover. */}
          <div className="eyebrow">Iteration</div>
          <h1
            className="page-head__title"
            title="Decide on the left, watch the funnel on the right. Pick any ad to see which step it is standing on and where its decision sends it."
          >
            The ladder
          </h1>
        </div>
        <div className="row page-head__tools">
          <div className="row page-head__group page-head__dates">
            <SpanPicker from={from} to={to} onChange={(a, b) => setRange(a, b)} />
          </div>
          <div className="row page-head__group">
            {/* WHICH FUNNEL: Video or Image, each with its own steps, prices and
                ad sets (see lib/ladderfunnels.js). A small pill switch first in
                the toolbar, because everything after it is about the funnel it
                picks. A number on a funnel is the decisions waiting there, so
                the one that needs you shows from the other; its live ads and
                ad sets are on the hover. */}
            <div className="lfun" role="tablist" aria-label="Video or image funnel">
              {FUNNELS.map((f) => {
                const Icon = f.key === "image" ? ImageIcon : Film;
                const w = waitingBy[f.key];
                const on = funnel === f.key;
                return (
                  <button
                    key={f.key}
                    type="button"
                    role="tab"
                    aria-selected={on}
                    className={cx("lfun__tab", `lfun__tab--${f.key}`, on && "is-on")}
                    onClick={() => openFunnel(f.key)}
                    title={`${f.label} funnel · ${w.live} live ad${w.live === 1 ? "" : "s"} · ${w.sets} ad set${w.sets === 1 ? "" : "s"} · ${
                      w.waiting ? `${w.waiting} waiting` : "nothing waiting"
                    }`}
                  >
                    <Icon size={13} />
                    {f.label}
                    {w.waiting > 0 && <span className="lfun__wait">{w.waiting}</span>}
                  </button>
                );
              })}
            </div>
            <button
              type="button"
              className={cx("btn btn--ghost", liveOnly && "btn--on")}
              onClick={() => setLiveOnly((v) => !v)}
              title={
                liveOnly
                  ? `Showing only ads switched on in Ads Manager. ${hiddenCount} switched-off ${hiddenCount === 1 ? "ad" : "ads"} hidden.`
                  : "Show only the ads that are switched on"
              }
            >
              <Radio size={13} /> {liveOnly ? `Live only · ${hiddenCount} hidden` : "Live only"}
            </button>
            <button
              type="button"
              className={cx("btn btn--ghost", showSets && "btn--on")}
              onClick={() => setShowSets((v) => !v)}
              title="Which ad set is which step of the Video and the Image funnel"
            >
              <SlidersHorizontal size={13} /> Ad sets
            </button>
            <button
              type="button"
              className={cx("btn btn--ghost", showRungs && "btn--on")}
              onClick={() => setShowRungs((v) => !v)}
              title={`The ${funnelLabel(funnel)} funnel's steps, what each verdict means, and where it sends an ad`}
            >
              <ListTree size={13} /> Steps & rules
            </button>
          </div>
        </div>
      </div>

      {unregistered.ads.length > 0 && (
        <div className="panel panel--pad lstray">
          <div className="lstray__head">
            <b>Running in Ads Manager, not here</b>
            <span className="ladder__count">{unregistered.ads.length}</span>
          </div>
          <p className="ladder__blurb">
            Made in Ads Manager rather than built here, so the register has no row for them and nothing on this
            page counts them — not the step they stand on, not the cap it fills at. Adding them changes nothing
            in Meta: it writes down what is already running.
          </p>
          <div className="lstray__list">
            {unregistered.ads.map((a) => (
              <span key={a.number} className="lstray__ad" title={a.name}>
                {/* The rail opens with the ad number, so printing it again beside
                    the rail said AD011 twice on one line. */}
                <CodeRail name={a.name} size="sm" />
                <em className={cx(a.status !== "Active" && "is-off")}>{a.status === "Active" ? "live" : "off"}</em>
              </span>
            ))}
          </div>
          <div className="row">
            <button
              type="button"
              className="btn btn--primary btn--sm"
              onClick={() => update((prev) => applyFromMeta(prev, server ? server.unregistered : planFromMeta(adFacts, prev)))}
            >
              Add {unregistered.ads.length === 1 ? "it" : `all ${unregistered.ads.length}`} to the register
            </button>
            {unreadable > 0 && (
              <span className="ladder__blurb" style={{ margin: 0 }}>
                {unreadable} more {unreadable === 1 ? "is" : "are"} running whose name cannot be read.
              </span>
            )}
          </div>
        </div>
      )}

      {lane && (
        <div className="ladder__lane">
          <div className="ladder__lanehead">
            <b>
              {laneRows.length} {lane.label}
            </b>
            <span>
              {lane.note ? `${lane.note} · ` : ""}from the Dashboard{laneShown.length ? " — press one to see where it is standing" : ""}
            </span>
          </div>
          {laneShown.length ? (
            <div className="ladder__lanelist">
              {laneShown.map((r) => (
                <button
                  key={r.ad.id}
                  type="button"
                  className={cx("ladder__lanead", sel?.ad.id === r.ad.id && "is-on")}
                  onClick={() => focus(r)}
                  title={r.why}
                >
                  <b>{r.ad.number}</b>
                  <span>
                    {r.adset?.number || "—"} · {r.funnel !== funnel ? `${funnelLabel(r.funnel)} · ` : ""}
                    {rungLabelOf(r)}
                  </span>
                  <em>{r.step.label}</em>
                </button>
              ))}
            </div>
          ) : (
            <p className="ladder__lanenone">
              {laneRows.length
                ? "Every one of them is switched off in Ads Manager. Turn Live only off to see them."
                : "Nothing is waiting in this lane."}
            </p>
          )}
          {laneHidden > 0 && laneShown.length > 0 && (
            <p className="ladder__lanenone">
              {laneHidden} more {laneHidden === 1 ? "is" : "are"} switched off and hidden by Live only.
            </p>
          )}
          <button type="button" className="btn btn--quiet btn--sm" onClick={onClearLane}>
            Done
          </button>
        </div>
      )}

      {term.trim() && (
        <div className={cx("ladder__answer", !found && "ladder__answer--none")}>
          {found && foundHidden ? (
            <span>
              <b>{found.ad.number}</b> is in <b>{found.adset?.number || "no set"}</b> on the{" "}
              <b>{funnelLabel(found.funnel)} funnel</b> and switched off, so Live only hides it. Turn <b>Live only</b>{" "}
              off to see it on the ladder.
            </span>
          ) : found ? (
            <span>
              <b>{found.ad.number}</b> is in <b>{found.adset?.number || "no set"}</b> · {funnelLabel(found.funnel)} ·{" "}
              {rungLabelOf(found)} — {found.step.label.toLowerCase()}. {found.why}.
            </span>
          ) : foundOff ? (
            <span>
              <b>{foundOff.ad.number}</b> is in <b>{foundOff.set?.number || "no set"}</b>, which is in neither funnel. Put
              the set on a step under <b>Ad sets</b> to see it here.
            </span>
          ) : (
            <span>No ad in the register matches “{term.trim()}”.</span>
          )}
          <button type="button" className="btn btn--quiet btn--sm" onClick={() => setTerm("")}>
            Clear
          </button>
        </div>
      )}

      {showRungs && (
        <FunnelRules
          config={config}
          rows={rows}
          funnelName={funnelLabel(funnel)}
          standardSteps={STANDARD_STEPS[funnel]}
          rules={rules}
          setRule={setRule}
          resetRules={resetRules}
          onChange={(next, moved) =>
            update((prev) => {
              /* A removal that reassigns ad sets does both in one write, so
                 the register can never hold a ladder without the rung an ad
                 set is standing on. */
              /* Written to the open funnel's own steps — Video's in `ladder`,
                 Image's in `imageLadder` — and a set moved off a removed step
                 stays on this funnel. */
              let sets = { ...(prev.ladderSets || {}) };
              if (moved) (moved.sets || []).forEach((id) => { sets = placeSet(sets, id, funnel, moved.to); });
              return { ...prev, [LADDER_FIELD[funnel]]: next ? normalizeLadder(next) : undefined, ladderSets: sets };
            })
          }
        />
      )}

      {showSets && <FunnelSetup data={data} onPlace={placeOn} onOff={takeOff} onForget={forgetSet} />}

      <div className="ladderx__cols">
        <div className="ladderx__main">
          <div className="lqhead">
            <h2>{title}</h2>
            <span>{sub}</span>
            {/* See CLEARING THE WAY OUT. Only on the way out, and only
                when there is something on it that is finished with. */}
            {isOut && killedOff > 0 && (
              <span className="lqhead__do">
                {clearing ? (
                  <>
                    <span className="lqhead__ask">
                      Clear {killedOff} switched off?
                      {killedWaiting > 0 &&
                        ` ${killedWaiting} still running ${killedWaiting === 1 ? "stays" : "stay"}.`}
                    </span>
                    <button
                      type="button"
                      className="btn btn--sm"
                      onClick={() => {
                        clearTheList();
                        setClearing(false);
                      }}
                    >
                      Clear
                    </button>
                    <button type="button" className="btn btn--quiet btn--sm" onClick={() => setClearing(false)}>
                      Keep them
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    className="btn btn--quiet btn--sm"
                    onClick={() => setClearing(true)}
                    title="Take the ads already switched off in Ads Manager off this list. The ones still running stay."
                  >
                    <Ban size={12} /> Clear the list
                  </button>
                )}
              </span>
            )}
          </div>

          <div className={cx("lrule", `lrule--${shape.tone(openKey)}`)}>
            <b>{rule.title}</b> — {rule.body}
          </div>

          {/* Sort and Ad set share a line. Stacked, they were two rows of
              chips above the first card, each with a screen of empty space
              beside it -- and this page is here to show the cards. */}
          <div className="lqfilters">
          {queue.length > 1 && (
            <div className="lqtools">
              <span className="bentorow__title">Sort</span>
              <div className="stabs stabs--inline" role="tablist" aria-label="Sort the decisions">
                {SORTS.map((s) => (
                  <button
                    key={s.key}
                    type="button"
                    role="tab"
                    aria-selected={sortKey === s.key}
                    className={sortKey === s.key ? "is-on" : undefined}
                    onClick={() => pickSort(s.key)}
                  >
                    {s.label}
                  </button>
                ))}
              </div>
              <button
                type="button"
                className="btn btn--ghost btn--sm"
                onClick={() => setSortDir((d) => (d === "asc" ? "desc" : "asc"))}
              >
                {sortDir === "asc" ? "↑ Low to high" : "↓ High to low"}
              </button>
            </div>
          )}

          {setsHere.length > 1 && (
            <div className="setchips-row">
              <span className="bentorow__title">Ad set</span>
              <div className="setchips setchips--open" role="toolbar" aria-label="Show one ad set">
                <button
                  type="button"
                  className={cx("setchip", !activeSet && "setchip--on")}
                  aria-pressed={!activeSet}
                  onClick={() => setSetPick("")}
                >
                  All <span className="setchip__n">{queue.length}</span>
                </button>
                {setsHere.map(({ set, n }) => (
                  <button
                    key={set.id}
                    type="button"
                    className={cx("setchip", activeSet === set.id && "setchip--on")}
                    aria-pressed={activeSet === set.id}
                    onClick={() => setSetPick(activeSet === set.id ? "" : set.id)}
                    title={set.name}
                  >
                    {set.number} <span className="setchip__n">{n}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          </div>

          {/* MOVED, AND THE COPY STOPPED.

              In front of the ordinary decisions, because it is not a fresh
              judgement: it is a job this screen reported as finished and
              that did not finish. AD098 is the best-scoring ad on the
              account, still in a testing set, with a winner copy that took
              331 rupees in eight days and went quiet — and until now the
              ladder said "copied to AS010 as AD143" and nothing else, for
              three weeks. See A MOVE IS DONE WHILE THE COPY IT MADE IS
              ALIVE in lib/ladder.js. */}
          {!isOut && open.stalled.length > 0 && (
            <div className="lstalled">
              <div className="lstalled__head">
                <b>Moved, but the copy stopped</b>
                <span className="ladder__count">{open.stalled.length}</span>
                <span>
                  The move was made and the copy it made is not running, and nobody decided it should stop. The
                  move is offered again — or Keep settles it for good.
                </span>
              </div>
              <div className="lqlist">
                {open.stalled.map((row) => (
                  <QueueCard
                    key={row.ad.id}
                    row={row}
                    on={sel?.ad.id === row.ad.id}
                    onSelect={(r) => setSelId(r.ad.id)}
                    {...handlers}
                  />
                ))}
              </div>
            </div>
          )}

          {listed.length === 0 ? (
            <div className="lempty">
              <b>{isOut ? "Nothing has been killed in this window" : "Nothing on this step needs a decision"}</b>
              <span>Pick another step in the funnel to see its decisions.</span>
            </div>
          ) : (
            <div className="lqlist">
              {visible.map((row) => (
                <QueueCard
                  key={row.ad.id}
                  row={row}
                  rank={ranks.get(row.ad.id)}
                  on={sel?.ad.id === row.ad.id}
                  onSelect={(r) => setSelId(r.ad.id)}
                  {...handlers}
                />
              ))}
            </div>
          )}

          {more > 0 && (
            <button type="button" className="btn btn--ghost lqmore" onClick={() => setShowAll(true)}>
              Show the rest of this step · {more} more
            </button>
          )}

          {!isOut && open.running.length > 0 && (
            <div className="panel lrunning">
              <button type="button" className="lrunning__toggle" onClick={() => setShowRunning((v) => !v)}>
                <b>Still running on {open.rung.label}</b>
                <span className="ladder__count">{open.running.length}</span>
                <span className="lrunning__hint">{showRunning ? "Hide" : "Show"}</span>
              </button>
              {showRunning && (
                <>
                  <p className="ladder__blurb">
                    Between the two prices, or too little spent to say. Nothing the ladder wants to do — listed so the
                    step accounts for every ad rather than only the loud ones, and so you can stop one anyway.
                  </p>
                  {/* ONE AD SET AT A TIME.

                      A step holds ads from every set that feeds it — twenty
                      two on L1 Testing, out of AS006, AS007 and AS009 — and
                      the question in front of somebody reading it is almost
                      always about one of them. The sets are buttons rather
                      than a menu because there are three, each carries its
                      own count, and a menu would hide both. */}
                  {runningSets.length > 1 && (
                    <div className="lrunning__sets">
                      <button
                        type="button"
                        className={cx("btn btn--ghost btn--sm", !runSet && "btn--on")}
                        onClick={() => setRunSet("")}
                      >
                        All
                      </button>
                      {runningSets.map((s) => (
                        <button
                          key={s.id}
                          type="button"
                          className={cx("btn btn--ghost btn--sm", runSet === s.id && "btn--on")}
                          onClick={() => setRunSet(runSet === s.id ? "" : s.id)}
                          title={`Only the ${s.n} still running out of ${s.number}`}
                        >
                          {s.number} <i className="ckind__n">{s.n}</i>
                        </button>
                      ))}
                    </div>
                  )}
                  {/* ON A PHONE EACH ROW IS A CARD — see PHONES, the big
                      tables as cards, in styles.css. Seven columns on a
                      390px screen made a table 729 pixels wide that had to
                      be scrolled sideways, and every row 184 pixels tall
                      because the ad's name wrapped inside a column a third
                      of its length. Nine of those is a screen and a half of
                      almost nothing. */}
                  <div className="ledger scroll-x">
                    <table className="sheet sheet--perf sheet--cards">
                      <thead>
                        <tr>
                          <th>Ad</th>
                          <th>Set</th>
                          <th title="The ad this one was copied from, and the set it ran in — the whole journey on hover">
                            Came from
                          </th>
                          <th className="num">Spend</th>
                          <th className="num">Leads</th>
                          <th className="num">CPL</th>
                          <th>Reading</th>
                        </tr>
                      </thead>
                      <tbody>
                        {runningRows.map((r) => (
                          <tr
                            key={r.ad.id}
                            className={cx("lrunning__row", sel?.ad.id === r.ad.id && "is-found")}
                            onClick={() => setSelId(r.ad.id)}
                          >
                            <td className="cell--name">
                              {/* WATCH IT, FROM THE ROW THAT IS JUDGING IT.
                                  A line of figures about a film is a hard
                                  thing to have an opinion about without
                                  seeing the film, and the ad was three
                                  screens away. Stops the row being selected
                                  as well, because opening the player and
                                  picking the ad are two different wants. */}
                              <button
                                type="button"
                                className="lrunning__play"
                                title={`Play ${r.ad.number}`}
                                aria-label={`Play ${r.ad.number}`}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setPlaying(r.ad);
                                }}
                              >
                                <Play size={11} />
                              </button>
                              <CodeRail name={r.ad.adName} size="sm" />
                            </td>
                            {/* The set is already in the name rail, so the phone
                                has it twice and room for neither. */}
                            <td className="cell--wide">{r.adset?.number || "—"}</td>
                            <td data-label="Came from" className="cell--prose">
                              <Origin row={r} plain />
                            </td>
                            <td data-label="Spend" className={cx("num", !r.spent && "num--nil")}>{r.spent ? MONEY.format(r.spent) : "—"}</td>
                            <td data-label="Leads" className={cx("num", !r.paid && "num--nil")}>{r.paid}</td>
                            <td data-label="CPL" className={cx("num", r.cpl == null && "num--nil")}>
                              {r.cpl == null ? "—" : MONEY.format(r.cpl)}
                            </td>
                            <td data-label="Reading" className="cell--prose">
                              {r.why}
                              {/* THE BLIND SPOT, SAID OUT LOUD — see HOW LONG IT
                                  WILL SIT THERE. A wait of two days and a wait of
                                  six weeks read identically without this. */}
                              {r.pace && (
                                <em className={cx("lrunning__pace", r.pace.days > 14 && "is-far")}>
                                  {" · at "}
                                  {MONEY.format(r.pace.perDay)} a day that is {r.pace.days} day
                                  {r.pace.days === 1 ? "" : "s"} away
                                </em>
                              )}
                            </td>
                            {/* NO KILL HERE.

                                This table is everything the ladder is NOT asking
                                about, and a column of Kill buttons down the side
                                of it asked anyway — on every row, on every rung,
                                in the one place whose whole purpose is to say
                                there is nothing to do. A reading is not a
                                prompt. The rung's own cards are where a decision
                                is offered, and an ad can still be stopped there
                                once the rule has something to say about it. */}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </div>
          )}

          {/* BUILT HERE, NOT IN ADS MANAGER YET — see AN AD BUILT HERE AND
              NOT YET IN ADS MANAGER in lib/ladder.js.

              These used to sit in the Still running table, which made the
              rung claim more live ads than the account has. They are a job
              of work rather than a reading, so they are listed as one: what
              to go and make, and what each was made from. */}
          {!isOut && open.pending.length > 0 && (
            <div className="panel lrunning lrunning--todo">
              <div className="lrunning__toggle lrunning__toggle--flat">
                <b>Built here, not in Ads Manager yet</b>
                <span className="ladder__count">{open.pending.length}</span>
              </div>
              <p className="ladder__blurb">
                The move has been recorded on this rung and the ad does not exist in Meta until you make it there.
                Nothing is spending and nothing is counted as running until it does.
              </p>
              <div className="ledger scroll-x">
                <table className="sheet sheet--perf sheet--cards">
                  <thead>
                    <tr>
                      <th>Ad</th>
                      <th>Set</th>
                      <th title="The ad this one was copied from, and the set it ran in — the whole journey on hover">
                        Came from
                      </th>
                      <th>Made</th>
                    </tr>
                  </thead>
                  <tbody>
                    {open.pending.map((r) => (
                      <tr
                        key={r.ad.id}
                        className={cx("lrunning__row", sel?.ad.id === r.ad.id && "is-found")}
                        onClick={() => setSelId(r.ad.id)}
                      >
                        <td className="cell--name">
                          <CodeRail name={r.ad.adName} size="sm" />
                        </td>
                        <td className="cell--wide">{r.adset?.number || "—"}</td>
                        <td data-label="Came from" className="cell--prose">
                          <Origin row={r} plain />
                        </td>
                        <td data-label="When" className="cell--prose">{r.why}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
          {!isOut && open.settled.length > 0 && (
            <div className="lsettled">
              <div className="lsettled__head">
                {/* NOT "SETTLED" — a heading that needs the line under it to
                    explain it has already failed. These five outcomes have one
                    thing in common a reader can check: there is nothing here
                    left to answer. */}
                <b>Already dealt with</b>
                <span className="ladder__count">{open.settled.length}</span>
                <span>Moved, decided or switched off — here so the step adds up</span>
              </div>
              <div className="lsettled__grid">
                {open.settled.map((r) => (
                  <div key={r.ad.id} className="lsettled__card">
                    <CodeRail name={r.ad.adName} size="sm" />
                    <Origin row={r} />
                    <p>{r.why}</p>
                    {r.decision && (
                      <button type="button" className="btn btn--quiet btn--sm" onClick={() => handlers.onUndo(r.ad)}>
                        <RotateCcw size={12} /> Undo
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        <aside className="ladderx__side">
          <div className="panel lfunnelbox">
            <div className="lfunnelbox__head">
              <span className="lfunnelbox__eyebrow">The {funnelLabel(funnel).toLowerCase()} funnel</span>
              {/* The killed are shown but they are not live creatives, and
                  counting them here made the number climb as ads were
                  switched off. */}
              <span>
                {liveCount} {liveOnly ? "live " : ""}ad{liveCount === 1 ? "" : "s"}
              </span>
            </div>
            <p className="lfunnelbox__trace">{traceLine(sel, shape)}</p>
            <p className="lfunnelbox__hint">Press a step to load its decisions.</p>
            <Funnel rungs={rungs} openKey={openKey} onOpen={openRung} sel={sel} />
          </div>
          {/* The ad in hand before the leaderboard: the reader pressed a card
              to see this one, and it was two scrolls below the list of ads
              they had not pressed. */}
          <SelectedAd sel={sel} ladder={config} data={data} rules={rules} />
          {/* WHO IS COMING, above what is already good.

              The leaderboard below ranks the ads that are winning. This ranks
              the ads about to BE promoted, which is the one the reader can act
              on before the day: a duplicate wanted on Thursday is work to have
              ready on Tuesday, and the only way to know is a day count.

              Given every row rather than shownRows, so Live only cannot hide a
              candidate — the forecast is about ads that are running, and it
              checks that itself. */}
          <WinnerWatch
            rows={rows}
            whole={whole}
            data={data}
            assign={assign}
            ladder={config}
            rules={rules}
            today={dataDay}
            sel={sel}
            onPick={focus}
          />
          <BestAds rows={shownRows} sel={sel} onPick={focus} />
        </aside>
      </div>
      {/* Meta's own frame, over the page, closed by its own button — the
          same player the Ads library uses, so an ad looks the same wherever
          it is watched from. */}
      {playing && <AdPreview ad={playing} onClose={() => setPlaying(null)} />}
    </div>
    </Shape.Provider>
  );
}

/* TWO PAGES UNDER ONE TAB: the Ladder, and the Creative tracker.

   A switch at the top of the Playbook. The Ladder keeps its own state while the tracker
   is open (it is only hidden, not unmounted), so coming back finds the filters as left. */

export default function Ladder(props) {
  const [view, setView] = useState("ladder");
  /* ONE SEARCH, AT THE TOP OF THE PAGE, beside the page tabs: on the Ladder
     it finds where an ad is standing; on the Ad tracker it narrows the list.
     The Creative tracker has its own search box, so it is hidden there. */
  const [term, setTerm] = useState("");
  const tab = (key, Icon, label) => (
    <button type="button" role="tab" aria-selected={view === key} className={cx("ladderview__tab", view === key && "is-on")} onClick={() => setView(key)}>
      <Icon size={13} /> {label}
    </button>
  );
  return (
    <div className="ladderview">
      <div className="ladderview__bar">
        <div className="ladderview__tabs" role="tablist" aria-label="Playbook pages">
          {tab("ladder", Layers, "Ladder")}
          {tab("tracker", Search, "Creative tracker")}
          {tab("ads", BarChart3, "Ad tracker")}
          <span className="ladderview__info">
            <PageInfo page="ladder" />
          </span>
        </div>
        {view !== "tracker" && (
          <label className="ladder__find ladderview__find">
            <Search size={13} />
            <input
              className="input input--code"
              value={term}
              onChange={(e) => setTerm(e.target.value)}
              placeholder={view === "ads" ? "Find an ad — AD045 or part of its name" : "Where is AD045?"}
            />
          </label>
        )}
      </div>
      <div hidden={view !== "ladder"}>
        <LadderBoard {...props} term={term} setTerm={setTerm} />
      </div>
      {view === "tracker" && (
        <CreativeTracker
          server={props.trackServer}
          onQuery={props.onTrackQuery}
          data={props.data}
          assign={props.data.ladderSets || {}}
          ladder={props.data.ladder}
          adFacts={props.adFacts}
          leadRows={props.leadRows}
          spendRows={props.spendRows}
          metaOn={props.metaOn}
          onOpenAd={props.onOpenAd}
        />
      )}
      {view === "ads" && (
        <AdTracker data={props.data} leadRows={props.leadRows} spendRows={props.spendRows} adFacts={props.adFacts} metaOn={props.metaOn} term={term} server={props.adTrackServer} onQuery={props.onAdTrackQuery} />
      )}
    </div>
  );
}
