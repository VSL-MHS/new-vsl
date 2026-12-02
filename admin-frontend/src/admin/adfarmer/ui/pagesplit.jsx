import React from "react";
import { cx } from "./bits.jsx";

/* ==========================================================================
   WHICH PAGE THE LEADS CAME FROM, ON THE AD'S OWN ROW

   Results and Ads Data rank ads, and an ad in a page test is still one ad on
   one budget — so its row adds the two pages together and its score is a
   blend of them. That is the right row to print and the wrong thing to read
   without knowing.

   So an ad in a test carries its split beside its number: the Leads each page
   produced, over exactly the dates the row is showing. A creative is looked
   up by ad number; the leads underneath it are not one number any more.

   Leads and not opt-ins, because Leads is what is being tracked — a page can
   win the opt-in and lose the money. The opt-ins are on the hover, with the
   page's own name.

   And when one of those leads went on to buy the programme, the sale is
   printed on the page that produced it. A sale is rare enough that the count
   is almost always 1, and that one figure is the whole reason the test was
   run — a page can win the leads and still not be the page that sold.
   ========================================================================== */

export default function PageSplit({ ad, split, counts }) {
  const code = ad?.splitCode;
  if (!code) return null;

  const keys = (split?.pages || []).map((p) => p.key);
  const pages = keys.length ? keys : ["A", "B"];
  const got = counts?.get(String(ad.number || "").toUpperCase()) || null;

  const labelOf = (key) => (split?.pages || []).find((p) => p.key === key)?.label || "";
  const cell = (key) => got?.[key] || { optIns: 0, leads: 0, conversions: 0 };

  /* Before a single lead has come back, the chip is the code alone: the ad
     is in a test and nothing has been learned yet, which is a different
     thing from A nil and B nil. */
  const any = pages.some((key) => cell(key).optIns > 0);

  const title = [
    `Page test ${code}`,
    ...pages.map((key) => {
      const c = cell(key);
      const name = labelOf(key);
      const sold = c.conversions ? `, ${c.conversions} programme sale${c.conversions === 1 ? "" : "s"}` : "";
      return `${key}${name ? ` (${name})` : ""}: ${c.leads} lead${c.leads === 1 ? "" : "s"} from ${c.optIns} opt-in${c.optIns === 1 ? "" : "s"}${sold}`;
    }),
    "Over the dates picked above",
  ].join(" · ");

  return (
    <span className={cx("pagesplit", !any && "is-quiet")} title={title}>
      <b className="pagesplit__code">{code}</b>
      {any
        ? pages.map((key) => (
            <span key={key} className="pagesplit__page">
              {key} <b>{cell(key).leads}</b>
              {cell(key).conversions ? (
                <em className="pagesplit__sale">
                  {cell(key).conversions === 1 ? "1 sale" : `${cell(key).conversions} sales`}
                </em>
              ) : null}
            </span>
          ))
        : <span className="pagesplit__page">no leads yet</span>}
    </span>
  );
}
