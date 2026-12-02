import React from "react";
import { cx } from "./bits.jsx";
import { basisOf, fillReason, isFilled, scoreOf, showScore } from "../lib/score.js";
import { placeCard } from "../lib/hovercard.js";

/* ==========================================================================
   THE VERDICT, SCORED OUT OF A HUNDRED

   Shared, because it is printed on two screens and a badge that means one
   thing on Ads Data and another on Results is worse than no badge at all.
   The number and its colour both come out of lib/score.js, which maps
   diagnose()'s own ratio onto the exact thresholds the words already use —
   so a row can never read "Strong · 56".

   The word is kept as the hover, not thrown away: "92" says how far ahead,
   and "Strong · 44% against the set's 21%" says what that is a measurement
   of, and the second one is what you need before acting on the first.

   THE COLOUR IS THE NUMBER, NOT ITS BAND

   Five painted classes put a hundred scores into five colours, so 61 and 79
   arrived identically dressed while 79 and 80 looked like different species.
   It is worked out from the score itself now, rust through to green, so a
   column can be read down its left edge without anyone reading a figure —
   which is what a score column is for.

   FILLED OR OUTLINED IS THE LEAD RATE — see FILLED_FROM in lib/score.js.
   What follows is how an early score used to be marked, before that:

   AN EARLY SCORE WAS MARKED AS ONE

   A row with too few leads to judge on payments is judged on click rate
   or cost per click instead — see diagnose.js — and that score is drawn
   as an outline rather than a solid. A 90 on click rate beside a 90 on
   payments, dressed identically, is how somebody scales an ad that clicks
   beautifully and never pays. The hover names the measure either way.

   AND IT IS A SCORE FOR THE AD, NOT FOR THE MORNING

   Both screens hand it the ad's whole history — see lib/lifetime.js — so it
   holds still while the date filter moves the columns beside it. Worked
   out over Today, an ad with no leads since midnight was scored on the
   handful of clicks it had managed since, and that is not a number anyone
   can track.
   ========================================================================== */

/* WHY THE NUMBER IS WHERE IT IS — AND NONE OF IT IS AN ARROW.

   These were ▲ and ▼: "held at a ceiling" and "held at a floor". They were
   read as "went up" and "went down", which is the one thing an arrow is for.
   AD117 sat at 59▲ — a score too thin to be called better — beside AD149 at
   89▲, and both looked like ads on their way up.

   So a limit is drawn as a limit. A bar across the top for a ceiling it could
   not rise past, a bar along the bottom for a floor it could not fall
   through, a minus for a score cut back for sales it never made, and the
   account's own kill line, which is a stop rather than a limit, keeps the
   word. The arrows are freed to mean the only thing anyone reads them as:
   which way the ad has moved since last time. Every reason stays on the
   hover, exactly as before. */
/* AND IN THE END ONLY THE KILL LINE KEPT A MARK.

   The bars and the minus lasted one afternoon. They were asked about on
   sight — "what does that dash mean" — which is the whole answer: a symbol
   somebody has to be taught is a symbol that will be misread by the next
   person, and this screen is read by more than one.

   Nothing is lost by dropping them. Every reason is still on the hover, and
   the SHOW · Unproven chip already lists exactly these ads — it is built on
   the same `hold` flag (see SCOPES in lib/adsdata.js), so "which of these
   scores is the app refusing to stand behind" is a click rather than a
   glossary.

   KILL stays, because it is a word rather than a puzzle, and because it is
   the one that ends in an ad being switched off. */
const HOLD_MARK = { kill: "kill" };

/* HOW FAR IT HAS TO MOVE BEFORE THE ARROW IS DRAWN.

   Three points, at first, on the reasoning that a score drifts a little on
   its own as the weighting rolls forward and an arrow on every row is worth
   what an arrow on none is. But the reader checking a column wants to know
   the direction of EVERY ad, and a missing arrow was being read as "no
   previous score" when it meant "moved less than three" — two very different
   things wearing the same blank.

   So any real difference is drawn. A score that has not moved at all still
   shows nothing, because there is no direction to show, and an ad with no
   reading last period shows nothing either — which is now the only thing a
   blank means. */
export const TREND_FROM = 1;

/* ==========================================================================
   THE HOVER CARD

   The reason was a `title` attribute: one unstyled sentence of about forty
   words, every clause separated by a middot, with the four parts of the
   score, the adjustments and the ceilings all run into each other. It said
   everything and showed nothing — the figures that matter were buried in
   prose, and the browser drew it in whatever grey it felt like.

   The same facts, laid out: the four parts one to a line with YOUR figure
   against the account's, then whatever moved the number afterwards. The
   title stays for anyone without a pointer and for the accessibility tree,
   so nothing is lost by the card being decorative.
   ========================================================================== */
/* ONE BLOCK PER PART, WHERE THERE WERE TWO LISTS OF THE SAME FOUR NAMES.

   The card printed the four parts with their figures, and then printed the
   same four names again underneath with their weights. Two tables of one
   thing, each squeezed into three columns of a 244-pixel card — which is why
   "Sales consistency" came out as a column of single letters on a phone: the
   label column is what gives way when "10 of 14 days" and "vs 40% is full
   marks" will not.

   A part is one thing, so it is one block. Its name and its score on a line,
   a bar for the score so the shape reads before any figure does, then what
   it was measured on and what it is worth to the total. Four blocks, no
   duplication, and nothing that has to fight for width. */
/* WHAT EACH PART IS ASKING, IN ONE LINE.

   The four names are the app's words, not everybody's: a reader who has
   not been told what "Volume & reliability" weighs cannot tell whether a
   25 on it is bad news or barely news. The figures beside each name say
   what it scored; these say what it was scoring.

   Written from the arithmetic in lib/diagnose.js and kept to one short
   line each, because a card nobody finishes reading explains nothing. */
const ASKS = {
  efficiency: "Do people who see it become leads, and what does a lead cost",
  sales: "How many of those leads go on to buy the programme",
  consistency: "How many days it actually sold on, not how much",
  volume: "How much it brought, how steadily, and what it has done before",
};

function Part({ p, total }) {
  const share = Math.round((p.weight / total) * 100);
  const adds = Math.round((p.weight / total) * p.score * 10) / 10;
  return (
    <span className={cx("spart", p.score >= 66 ? "is-ahead" : "is-behind")}>
      <span className="spart__head">
        <em>{p.label}</em>
        <b>{p.score}</b>
      </span>
      {ASKS[p.key] && <span className="spart__asks">{ASKS[p.key]}</span>}
      {/* The score as a length. A reader who takes nothing else from this
          card can still see which of the four is the short one. */}
      <span className="spart__bar" aria-hidden="true">
        <i style={{ width: `${Math.max(2, Math.min(100, p.score))}%` }} />
      </span>
      {/* The reading and what it is worth to the total on one line: the
         figures on the left, the weight on the right. Three lines a part
         made a card half the height of a phone. */}
      {/* THREE KINDS OF NUMBER, AND ONLY ONE OF THEM WAS LABELLED.

          A row carried the part's own score, a reading against something,
          and what the part was worth — and the last two said neither what
          the something was nor what the figures meant. "vs 29% at ₹885"
          names nothing to compare against, and "30% → 19.5" is two
          unlabelled numbers and an arrow for "this part is worth 30 of
          the 100 and earned 19.5 of them".

          The same figures, said: the comparison names the account (or
          the set, wherever the card is read from), and the weight is a
          phrase. Nothing about the arithmetic moves — see the note on
          V21_WEIGHTS. */}
      <span className="spart__read">
        <span className="spart__mine">{p.mine}</span>
        {p.theirs ? <span className="spart__theirs">{p.theirs}</span> : null}
        <span className="spart__worth">
          {adds} of {share} points
        </span>
      </span>
    </span>
  );
}

function ScoreCard({ v, r, move, was, cardRef }) {
  const parts = (v.parts || []).filter((p) => p.label);
  const lines = v.lines || [];
  const model = v.model || null;
  const scored = parts.filter((p) => p.score != null);
  const total = scored.reduce((n, p) => n + p.weight, 0) || 100;
  if (!parts.length && !lines.length && !model) return null;
  return (
    <span className="scorecard" aria-hidden="true" ref={cardRef}>
      <span className="scorecard__top">
        <b>{v.label}</b>
        <i>{r.band.label}</i>
      </span>
      {/* WHICH DAYS THE PARTS BELOW WERE READ OVER. Sales get their own
          longer frame, so it is named separately rather than glossed. */}
      {model && !model.quiet && parts.length > 0 && (
        <span className="scorecard__window">
          Last {model.days} days · sales over {model.salesDays}
        </span>
      )}
      {model && model.quiet && (
        <span className="scorecard__quiet">Nothing in the last {model.days} days — held at its record</span>
      )}
      {!model?.quiet && scored.length > 0 && (
        <span className="scorecard__parts">
          {scored.map((p) => (
            <Part key={p.key} p={p} total={total} />
          ))}
        </span>
      )}
      {/* A part with no score of its own still has a reading worth printing;
          it simply has nothing to weigh. */}
      {!model?.quiet &&
        parts
          .filter((p) => p.score == null)
          .map((p) => (
            <span key={p.key} className="spart spart--plain">
              <span className="spart__head">
                <em>{p.label}</em>
              </span>
              <span className="spart__read">
                <span className="spart__mine">{p.mine}</span>
                {p.theirs ? <span className="spart__theirs">{p.theirs}</span> : null}
              </span>
            </span>
          ))}
      {lines.length > 0 && (
        <span className="scorecard__lines">
          {lines.map((line) => (
            <span key={line} className="scorecard__line">
              {line}
            </span>
          ))}
        </span>
      )}
      <span className="scorecard__sum">
        <em>Animus score</em>
        <b>{r.score}</b>
      </span>
      {move != null && (
        <span className="scorecard__moved">
          {move > 0 ? "Up" : "Down"} <b>{Math.abs(move)}</b> from {was} last period
        </span>
      )}
    </span>
  );
}

export default function Score({ v, was }) {
  /* The card is fixed-positioned to escape the tables' scroll boxes, so it
     is placed against this badge the moment the pointer arrives. Refs and a
     direct style write rather than state: the card's position is not
     something the rest of the row needs to re-render for. */
  const badge = React.useRef(null);
  const card = React.useRef(null);
  const place = () => placeCard(badge.current, card.current);
  // Named on the hover, because a score that ignores the date filter has to
  // say so where the reader is looking. See basisOf.
  const basis = basisOf(v);
  if (!v) return null;
  const r = scoreOf(v);
  /* What the number means in plain terms. Two ads can both read 100 at very
     different ROAS, because the score is how far ahead of its own set an ad
     is, and it stops at 100 once that is twice the set's rate. Saying the
     multiple on the hover is what tells a 2.1x from a 3.5x. */
  /* The multiple as measured, and what the evidence let it count as when the
     two differ — one conversion can be 2.2x its set and count as 1.2x. */
  const raw = v.rawRatio ?? r?.ratio;
  const counted = r?.ratio;
  const multiple =
    r && raw != null && Number.isFinite(raw) && raw > 0 && !v.early && v.score == null
      ? ` · ${raw.toFixed(1)}x its peers` +
        (counted != null && Math.abs(counted - raw) / raw > 0.05 ? `, counted as ${counted.toFixed(1)}x on the evidence` : "") +
        (counted >= 2 ? " (100 is 2x or better)" : "")
      : "";

  /* A verdict that refuses to judge — too new, too few leads — shows its
     reason instead of a score. Scoring it one would put an untested ad below
     one that genuinely failed, and an untested ad is not a bad ad.

     Its own class, not a modifier on the badge: sharing `.score` left it
     inheriting a pill and a shadow, then relying on an undefined gradient to
     fail and take the background with it. It is a reason, not a mark, and it
     is styled as one. */
  /* A refusal to judge has no card, so its reason stays a title — there is
     nothing else drawing it, and so no second tooltip to double up with. */
  if (!r) {
    return (
      <span className="score--none" title={`${basis}${v.note}`}>
        {v.label}
      </span>
    );
  }

  /* `was` is this ad's score as it stood one period back — see AdsData. Null
     when there was nothing to compare with: an ad too new to have a previous
     reading shows no arrow, rather than an arrow measured from nought. */
  const drift = was == null ? null : r.score - was;
  const move = drift != null && Math.abs(drift) >= TREND_FROM ? drift : null;
  const moved = move == null ? "" : ` · ${move > 0 ? "up" : "down"} ${Math.abs(move)} from ${was} last period`;

  return (
    <span
      ref={badge}
      className={cx("score", !isFilled(v) && "score--early", v.off && "score--off")}
      style={{ "--rate": r.colour.fill, "--rate-lift": r.colour.lift, "--rate-glow": r.colour.glow }}
      /* PLACED ON EVERY WAY THE CARD CAN BE OPENED, not only on a pointer
         arriving. A phone has no hover: the tap raises the card through the
         stylesheet and onMouseEnter either never fires or fires without the
         geometry, so the card was drawn at the stylesheet default — the top
         left of the window, across whatever was there. */
      onMouseEnter={place}
      onPointerEnter={place}
      onPointerDown={place}
      onTouchStart={place}
      onFocus={place}
    >
      {showScore(r.score)}
      {/* THE SENTENCE STAYS, THE BROWSER'S TOOLTIP DOES NOT.

          Keeping `title` alongside the card drew both: the designed card in
          one corner and the browser's own forty-word grey box under the
          pointer, saying the same thing worse. A title cannot be styled and
          cannot be suppressed while it exists.

          So the sentence moves in here, where a screen reader still reads
          it and nothing draws it. The card carries the same facts for
          anyone with a pointer, which is why it is aria-hidden. */}
      <span className="sr-only">
        {`${v.off ? "Switched off — not a reason to keep it · " : ""}${v.label} · ${basis}${v.note}${multiple} — ${r.band.label} · ${fillReason(v)}${moved}`}
      </span>
      <ScoreCard v={v} r={r} move={move} was={was} cardRef={card} />
      {/* A NUMBER THAT WAS STOPPED SAYS SO.

          Forty, fifty-nine and thirty-nine are a floor, a ceiling and a kill
          line, and on screen they read exactly like a measured forty-one. A
          column of them could not be told apart: "this is what it is worth"
          looked the same as "I will not judge this yet", which is the more
          important of the two to notice. The mark is the kind of stop it was;
          the hover has always had the reason. */}
      {v.hold && HOLD_MARK[v.hold] && <small className={cx("score__hold", `score__hold--${v.hold}`)}>{HOLD_MARK[v.hold]}</small>}
      {/* WHICH WAY IT HAS MOVED SINCE LAST TIME.

          The score answers "how good is this ad". It does not answer "is it
          getting better", and those are different decisions: a 61 on its way
          down from 78 is an ad to look at today, and a 61 that has climbed
          from 44 is an ad to leave alone. The figure is the same either way,
          so the direction has to be drawn. */}
      {move != null && (
        <small className={cx("score__move", move > 0 ? "score__move--up" : "score__move--down")}>{move > 0 ? "▲" : "▼"}</small>
      )}
      {v.off && <small className="score__off">off</small>}
    </span>
  );
}
