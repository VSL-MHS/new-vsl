import React, { useEffect, useRef, useState } from "react";
import { Sparkles, X } from "lucide-react";
import AskBot from "./askbot.jsx";
import { cx } from "./bits.jsx";

/* ==========================================================================
   THE BUBBLE — the bot, reachable from anywhere

   The chat lives in a rail on the Why page, which is the right home for it:
   half the questions you ask are prompted by something you just read three
   inches to the left of the box you type into. But the question does not only
   arrive there. It arrives while you are naming an ad in the Builder, or
   looking at a row in the Library, or halfway through the Sheet — and until
   now answering it meant leaving the thing that prompted it.

   So the same bot, on every screen, behind one button in the corner.

   IT IS THE SAME COMPONENT, NOT A SECOND ONE

   AskBot is mounted here exactly as it is mounted in the rail, reading the
   same ctx. A second implementation would drift within a week: the rail would
   learn a new intent and the bubble would not, and the two would start giving
   different answers to the same question — which is the one thing this app
   cannot afford, since the whole argument for the bot is that it can never
   disagree with the tables.

   AND IT IS NOT ON THE WHY PAGE

   The rail is already open there. A floating button offering to open a second
   copy of the panel you are looking at is the app not knowing what it is
   showing you.
   ========================================================================== */

export default function AskBubble({ ctx, hidden, remote = null }) {
  const [open, setOpen] = useState(false);
  const panelRef = useRef(null);
  const buttonRef = useRef(null);

  /* Escape closes, and focus goes back to the button that opened it — a
     floating panel you can open with the keyboard and not close with it is
     a trap for anyone not using a mouse. */
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => {
      if (e.key === "Escape") {
        setOpen(false);
        buttonRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  /* A click anywhere else closes it too. The panel is an aside, not a mode:
     it should get out of the way the moment you go back to the work it was
     asked about. */
  useEffect(() => {
    if (!open) return undefined;
    const onDown = (e) => {
      if (panelRef.current?.contains(e.composedPath?.()[0] ?? e.target) || buttonRef.current?.contains(e.composedPath?.()[0] ?? e.target)) return;
      setOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    return () => window.removeEventListener("mousedown", onDown);
  }, [open]);

  if (hidden) return null;

  return (
    <div className={cx("bubble", open && "is-open")}>
      {open && (
        <div className="bubble__panel" ref={panelRef} role="dialog" aria-label="Animus AI">
          <AskBot ctx={ctx} remote={remote} />
          <button type="button" className="bubble__close" onClick={() => setOpen(false)} aria-label="Close">
            <X size={13} />
          </button>
        </div>
      )}

      <button
        type="button"
        ref={buttonRef}
        className="bubble__btn"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        title={open ? "Close Animus AI" : "Ask Animus AI"}
      >
        {open ? <X size={17} /> : <Sparkles size={17} />}
        {!open && <span>Ask</span>}
      </button>
    </div>
  );
}
