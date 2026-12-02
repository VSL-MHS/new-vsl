import React, { useId, useState } from "react";
import { ChevronRight } from "lucide-react";
import { SCRIPT_ASKS } from "../lib/model.js";
import { cx } from "./bits.jsx";

/* The ad's script — hook, body and footer — asked beside the creative
   details, folded shut for the same reason: a batch of six ads is built by
   somebody who wants six names. Same three fields as the VSL admin's Ad
   Script page, stored on the ad. None of it reaches the ad's name. */
export default function ScriptFold({ value, onChange }) {
  const filled = SCRIPT_ASKS.filter((f) => String(value?.[f.key] || "").trim()).length;
  const [open, setOpen] = useState(() => filled > 0);
  const base = useId();

  return (
    <div className="bcreative">
      <button type="button" className="bcreative__fold" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <ChevronRight size={12} className={cx("bcreative__chev", open && "is-open")} />
        Ad script
        <span className="bcreative__count">{filled ? `${filled} of ${SCRIPT_ASKS.length} filled` : "hook, body and footer"}</span>
      </button>
      {open && (
        <div className="bcreative__grid bcreative__grid--one">
          {SCRIPT_ASKS.map((f) => (
            <label key={f.key} htmlFor={`${base}-${f.key}`}>
              <span className="bcreative__lab">{f.label}</span>
              <textarea
                id={`${base}-${f.key}`}
                className="textarea"
                rows={f.rows}
                maxLength={f.max}
                placeholder={f.placeholder}
                value={value?.[f.key] || ""}
                onChange={(e) => onChange({ [f.key]: e.target.value })}
              />
            </label>
          ))}
        </div>
      )}
    </div>
  );
}
