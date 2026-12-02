import React, { useId, useState } from "react";
import { ChevronRight } from "lucide-react";
import { CREATIVE_FIELDS, knownValues } from "../lib/creative.js";
import { cx } from "./bits.jsx";
import PickOrAdd from "./pickoradd.jsx";

/* ==========================================================================
   WHO MADE IT, ASKED WHERE THE AD IS REGISTERED

   This was a spreadsheet: one sheet for who cut which video, and beside it
   five columns of performance typed in by hand from Ads Manager — figures
   this app already held. Asking for the half it cannot know, here, at the
   moment the number is issued, is what makes the other half free.

   Folded shut by default. Somebody building a batch of six ads came for six
   names; the details can follow, and the fold says how many of them are in
   so a row can be read without being opened. Nothing in here reaches the
   ad's name, so none of it can change what is live in Meta.

   WHAT IS NOT HERE: the category. A testimonial is a testimonial because the
   name says Testimonial, and everything else is an OG ad — it is the kind,
   chosen at the top of the row, and asking for it twice is how two places
   come to disagree about one fact.

   The names are picked from a list that learns rather than typed: ten
   editors every week are the same ten names, and a box collects Rahul,
   rahul and Rahul. before anybody notices.
   ========================================================================== */

const CREATIVE_ASKS = [
  { key: "creativeNo", label: "Creative no.", mono: true, placeholder: "AD 115" },
  { key: "editor", label: "Editor", pick: true, none: "No editor", add: "Someone new…" },
  { key: "agency", label: "Agency", pick: true, none: "No agency", add: "Somewhere new…" },
  { key: "title", label: "Title", placeholder: "Best vs worst foods" },
  { key: "rawFile", label: "Raw file", mono: true, placeholder: "C0731.MP4" },
  { key: "creativeLink", label: "Creative link", mono: true, placeholder: "https://…" },
];

export default function CreativeFold({ value, data, onChange }) {
  const filled = CREATIVE_FIELDS.filter((k) => String(value?.[k] || "").trim()).length;
  /* Open if there is already something in it: an ad being edited should show
     what it says about itself rather than hiding it behind a chevron.

     Except the agency, which a new row arrives carrying — see THE ONE THAT
     HARDLY EVER CHANGES in model.js. Counting it would open this fold on
     every row ever built, which is the thing it was folded to avoid: a batch
     of six names should still be six names. The lid still says it is in. */
  const [open, setOpen] = useState(() => CREATIVE_FIELDS.some((k) => k !== "agency" && String(value?.[k] || "").trim()));
  const base = useId();

  return (
    <div className="bcreative">
      <button type="button" className="bcreative__fold" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <ChevronRight size={12} className={cx("bcreative__chev", open && "is-open")} />
        Creative details
        <span className="bcreative__count">
          {filled ? `${filled} of ${CREATIVE_FIELDS.length} filled` : "who made it, and what it is"}
        </span>
      </button>
      {open && (
        <div className="bcreative__grid">
          {CREATIVE_ASKS.map((f) => (
            <label key={f.key} htmlFor={`${base}-${f.key}`}>
              <span className="bcreative__lab">{f.label}</span>
              {f.pick ? (
                <PickOrAdd
                  className="select--sm"
                  value={value?.[f.key] || ""}
                  options={knownValues(data, f.key)}
                  none={f.none}
                  addLabel={f.add}
                  onChange={(v) => onChange({ [f.key]: v })}
                />
              ) : (
                <input
                  id={`${base}-${f.key}`}
                  className={cx("input", "input--sm", f.mono && "input--mono")}
                  placeholder={f.placeholder}
                  value={value?.[f.key] || ""}
                  onChange={(e) => onChange({ [f.key]: e.target.value })}
                />
              )}
            </label>
          ))}
        </div>
      )}
    </div>
  );
}
