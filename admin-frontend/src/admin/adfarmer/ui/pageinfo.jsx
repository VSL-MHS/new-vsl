import React, { useEffect, useRef, useState } from "react";

/* ==========================================================================
   THE "i" AT THE HEAD OF EVERY PAGE

   The title and the sentence under it were taken off the pages to save room, and with them went the
   one place that said what a page is for. This puts that back as a single round "i" at the left end
   of the head: hover it (or tap it on a phone) and a short, plain card says what the page does.
   Same idea as the little "i" beside the figures on the Marketing analytics page, just a bit bigger.
   ========================================================================== */

const PAGES = {
  dashboard:
    "The big picture: money spent, leads and sales this month, the shape of the last thirty days, and the ads waiting on a decision.",
  results:
    "How the ads are doing in the dates you pick: spend, opt-ins, leads, tripwire and programme sales, and ROAS. The table below breaks it down by campaign, ad set and ad. Update pulls the latest sheet.",
  adsdata:
    "Every ad ranked in one table. Pick the dates, switch between every ad and by ad set, and sort any column to see which ads earn and which only spend.",
  creative:
    "Who made each creative (editor and agency) beside how it performed. Add up by editor, agency or concept to see who makes the winners.",
  codes:
    "The angles (what an ad argues) and stories (who it speaks to), with how each one did in the dates you pick. The lists they come from are under “Codes and people”.",
  ladder:
    "Decide on the left, watch the funnel on the right. Press a step to load its decisions; pick any ad to see which step it stands on and where its verdict sends it.",
  tracker:
    "Type an ad number or part of its name to follow one creative's whole journey: every ad it became, the ad set each sits in and what each move was. The ad plays beside it.",
  moves:
    "Which ads to move next: every creative in a test set, measured against the set it runs in. Ads already copied into a Winner or Graveyard set show as done.",
  insights:
    "What changed, and why. Worked out from the rows already here, nothing new is pulled. Compare today with the same weekday, or this window with the last, and ask the bot about anything you see.",
  budget: "Type a budget to see the leads it buys, or the leads you want to see the budget they need.",
  library:
    "Every ad in the register, at three depths. Status follows Ads Manager on every sync; set it by hand only for an ad Meta has not been told about.",
  builder:
    "Issue new campaign, ad set and ad numbers with their UTM links. The numbers come from a counter, so they can never collide.",
  sheet:
    "One row per ad set, worked out from the ads logged here, never typed. Grey ranges come from the old history. Export CSV takes it out.",
};

export default function PageInfo({ page, text }) {
  const [pinned, setPinned] = useState(false);
  const box = useRef(null);
  const body = text || PAGES[page];

  useEffect(() => {
    if (!pinned) return undefined;
    const away = (e) => {
      const path = e.composedPath ? e.composedPath() : [];
      if (box.current && !path.includes(box.current)) setPinned(false);
    };
    const esc = (e) => e.key === "Escape" && setPinned(false);
    document.addEventListener("pointerdown", away, true);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("pointerdown", away, true);
      document.removeEventListener("keydown", esc);
    };
  }, [pinned]);

  if (!body) return null;
  return (
    <span className={`pginfo${pinned ? " is-pin" : ""}`} ref={box}>
      <button
        type="button"
        className="pginfo__btn"
        aria-label="About this page"
        aria-expanded={pinned}
        onClick={() => setPinned((v) => !v)}
      >
        i
      </button>
      <span className="pginfo__pop" role="tooltip">
        {body}
      </span>
    </span>
  );
}
