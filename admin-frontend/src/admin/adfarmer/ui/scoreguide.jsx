import React, { useEffect, useRef, useState } from "react";
import { Info } from "lucide-react";
import Score from "./score.jsx";
import { Sheet, isPhone } from "./sheet.jsx";
import { cx } from "./bits.jsx";
import { BEST_SCORE } from "../lib/score.js";
import { LEADS_FOR_BEST } from "../lib/diagnose.js";

/* ==========================================================================
   HOW TO READ THE SCORE

   The badge carries a lot on very little: a number, a colour, and whether it
   is filled or drawn as an outline — and the last of those was explained
   only in a column heading's tooltip, which nobody hovers. This is the key,
   one click from every screen that prints a score, drawn with the real
   badges rather than a description of them.

   On a phone it opens as a sheet from the bottom (see sheet.jsx).
   ========================================================================== */

const RAMP = [5, 25, 45, 66, 85, 100];

function Guide() {
  return (
    <>
      <div className="scoreguide__row">
        <Score v={{ score: 90, label: "Filled", note: "12+ opt-ins and a 30%+ lead rate", leadRate: 0.35, optIns: 40 }} />
        <span>
          <b>Filled — 12+ opt-ins and a 30%+ lead rate</b>
          Both, over the ad's whole life: at least 12 opt-ins, and at least 30% of them became leads. This is about the evidence behind a creative, so it does not follow the 7-day window the number does.
        </span>
      </div>

      <div className="scoreguide__row">
        <Score v={{ score: 66, label: "Outlined", note: "under 12 opt-ins or under 30% lead rate", leadRate: 0.2, optIns: 40 }} />
        <span>
          <b>Outlined — either one missed</b>
          Fewer than 12 opt-ins, or under 30% of them became leads, or no opt-ins yet. The number is still its score
          against its set. The hover says which one it missed.
        </span>
      </div>

      <div className="scoreguide__row">
        <span className="score--none">Too early</span>
        <span>
          <b>No number — too early</b>
          Under 12 opt-ins. No score until it has twelve: an untested ad is not a bad one.
        </span>
      </div>

      <div className="scoreguide__ramp">
        {RAMP.map((n) => (
          <Score key={n} v={{ score: n, label: "Score", note: `${n} of 100` }} />
        ))}
      </div>
      <p className="scoreguide__line">
        <b>Red to green.</b> Under 40 is Poor, {BEST_SCORE} and over is Best, and the middle is ordinary — on neither list.
      </p>

      <p className="scoreguide__foot">
        <b>What the number is: four things, each against the rest of the account.</b>
      </p>

      <p className="scoreguide__foot">
        <b>Lead efficiency — 30%.</b> Can it get leads, and what are they costing? The lead rate and the CPL
        together, over the <b>last 7 days</b>. An ad that spends and buys nothing counts as a real zero here.
      </p>

      <p className="scoreguide__foot">
        <b>Sales per lead — 35%.</b> Do the leads actually buy the programme? Over the <b>last 14 days</b>, because
        sales are rare — nought to three a day across the whole account — and one sale ageing out of a seven-day
        window would swing a score forty points on a creative that had not changed. An ad with fewer leads than the
        account needs for one sale has not had its chance yet, so its nought is counted level rather than against it.
      </p>

      <p className="scoreguide__foot">
        <b>Sales consistency — 10%.</b> Does it keep selling, or did it get lucky once? The number of <b>days</b> it
        sold on out of the last 14 — sales on two days in five is full marks. Six sales on one Tuesday and six sales
        on six days are the same to the part above and very different here, which is the whole reason this exists.
      </p>

      <p className="scoreguide__foot">
        <b>Volume &amp; reliability — 25%.</b> Is there enough of this ad to trust? Its lead volume against the
        average ad's, how many of its days brought a lead at all, and what its whole record is worth — three readings
        of the same question, so none of them carries it alone. <b>This is where history lives now</b>, as a quarter
        of one component rather than as the score itself.
      </p>

      <p className="scoreguide__foot">
        The date filter moves the columns beside the score, never the score. And <b>a week that took no leads at all
        cannot read above 39</b>, whatever the fortnight of sales behind it says — spending and getting nothing is
        the plainest bad week there is.
      </p>

      <p className="scoreguide__foot">
        <b>Last sale</b> is how many days since the ad sold the programme, and is <b>not part of the score</b> — at
        about three sales a day across the whole account, a quiet fortnight is ordinary and no threshold would mean
        anything. It is there so a strong history cannot hide an ad that has stopped converting. A dash means it has
        never sold, which is a different thing from a drought. <b>▲ and ▼</b> on a badge are the only marks that mean
        direction: up or down against the period before the one picked above.
      </p>

      <p className="scoreguide__foot">
        A <b>grey badge marked off</b> is an ad switched off in Ads Manager, scored on its last 14 days before it stopped
        (28 if the fortnight was thin). <b>Proof first, measured on the week:</b> under 12 opt-ins in the 7 days nothing
        may read above 59, and {BEST_SCORE} and over needs {LEADS_FOR_BEST} leads in them. An ad with nothing at all in the week keeps its
        record, held at 59. Hover any badge for the figures it was worked out from.
      </p>

      {/* THESE TWO WERE ONE SENTENCE, AND IT TAUGHT THE WRONG THING.

          It read "the kill line holds its score under 40, so under 40 means
          switch it off", which runs a cause and a rule together and leaves
          the reader concluding that every under-40 ad carries a KILL mark.
          They do not. AD111 was asked about on sight — 17, the worst score
          on the board, no mark — while three ads at 39 wore one. */}
      <p className="scoreguide__foot">
        <b>Under 40 is the switch-off list,</b> however an ad got there. That is what Poor means, and the Playbook
        retires them whether they are marked or not.
      </p>

      <p className="scoreguide__foot">
        <b>KILL says why: its leads cost over ₹1,700</b> in its last 14 days, or it spent ₹1,700 and took no lead at
        all. It is a subset of Under 40, not the same list — an ad can be poor for simply having stopped delivering at
        a perfectly fair price. <b>And the mark is a ceiling, not a rank:</b> a killed ad reads 39 at most, so an
        unmarked ad scoring 17 is doing worse than a marked one scoring 39. Read the number for how bad, the mark for
        whether the price is the reason.
      </p>
    </>
  );
}

export default function ScoreGuide() {
  const [open, setOpen] = useState(false);
  const phone = open && isPhone();
  const box = useRef(null);

  // Click-away for the pop-over only; a sheet closes from its own backdrop.
  useEffect(() => {
    if (!open || phone) return undefined;
    const away = (e) => {
      if (box.current && !box.current.contains(e.composedPath?.()[0] ?? e.target)) setOpen(false);
    };
    const key = (e) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("mousedown", away);
      document.removeEventListener("keydown", key);
    };
  }, [open, phone]);

  return (
    <span className="scoreguide" ref={box}>
      <button
        type="button"
        className={cx("btn btn--ghost btn--sm", open && "btn--on")}
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
      >
        <Info size={12} /> Score guide
      </button>

      {open && !phone && (
        <div className="scoreguide__panel" role="dialog" aria-label="How to read the score">
          <p className="scoreguide__title">How to read the score</p>
          <Guide />
        </div>
      )}

      {open && phone && (
        <Sheet label="How to read the score" onClose={() => setOpen(false)}>
          <div className="bsheet__head">
            <b className="bsheet__title">How to read the score</b>
            <button type="button" className="btn btn--quiet btn--sm" onClick={() => setOpen(false)}>
              Close
            </button>
          </div>
          <div className="scoreguide__sheet">
            <Guide />
          </div>
        </Sheet>
      )}
    </span>
  );
}
