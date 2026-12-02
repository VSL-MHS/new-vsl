import React, { useEffect } from "react";
import { createPortal } from "react-dom";
import { portalTarget } from "../lib/shadow.js";

/* ==========================================================================
   SHEETS, ON A PHONE

   Anything that hangs off a button — the calendar, the Score guide — opens
   on a phone as a sheet up from the bottom of the screen instead: where a
   thumb already is, the full width, and drawn into <body> rather than beside
   its button. That last part is the fix. Inside a row that scrolls sideways,
   iPhone Safari clipped the calendar to a single strip of dates, whatever
   its CSS said about being fixed to the screen.
   ========================================================================== */

export const PHONE = "(max-width: 640px)";

/* Asked at the moment a panel opens, not remembered from when the page
   loaded. A window can be resized in between and not every browser says so:
   a width remembered from a narrow window opened the calendar as a sheet on a
   wide screen, and the reverse left a pop-over clipped on a phone. */
export const isPhone = (query = PHONE) => typeof window !== "undefined" && !!window.matchMedia?.(query).matches;

export function Sheet({ label, onClose, children }) {
  // The page underneath stays put while the sheet is up, and Escape closes it.
  useEffect(() => {
    const before = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const key = (e) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", key);
    return () => {
      document.body.style.overflow = before;
      document.removeEventListener("keydown", key);
    };
  }, [onClose]);

  return createPortal(
    <div className="bsheet" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="bsheet__panel" role="dialog" aria-modal="true" aria-label={label}>
        <span className="bsheet__grip" aria-hidden="true" />
        {children}
      </div>
    </div>,
    portalTarget(),
  );
}
