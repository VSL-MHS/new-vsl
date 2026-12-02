import React, { useEffect, useRef, useState } from "react";
import { matchPreset } from "../lib/daterange.js";
import { X, Copy, Check, ChevronRight } from "lucide-react";
import { NEW_AD_STATUS, STATUSES, segmentAdName, statusSlug } from "../lib/model.js";

export function cx(...parts) {
  return parts.filter(Boolean).join(" ");
}

/* ==========================================================================
   CODE RAIL — the signature element.

   A pipe-delimited ad name, split into its segments and typeset one cell at a
   time with the role it plays in the naming convention printed above it. The
   pipes are drawn rules rather than glyphs so they read as structure.
   ========================================================================== */

export function CodeRail({ name, labels = false, size, dim, empty = "—", plainKind = null }) {
  const segs = segmentAdName(name);
  /* Display only: an ad with no KIND in its name still has one, so the rail
     can show it (OG Ads) in the slot a Testimonial would fill. The name is
     not changed. */
  if (plainKind && segs.length >= 3 && !segs.some((s) => s.role === "kind")) {
    segs.splice(3, 0, { value: plainKind, role: "kind", label: "KIND" });
  }
  if (!segs.length) return <span className="rail rail--empty">{empty}</span>;
  return (
    <span
      className={cx("rail", labels && "rail--labelled", size === "lg" && "rail--lg", size === "sm" && "rail--sm", dim && "rail--dim")}
      title={name}
    >
      {segs.map((seg, i) => (
        <React.Fragment key={i}>
          {i > 0 && <span className="rail__pipe" aria-hidden="true" />}
          <span className={cx("rail__seg", `rail__seg--${seg.role}`)}>
            {labels && <span className="rail__key">{seg.label}</span>}
            <span className="rail__val">{seg.value}</span>
          </span>
        </React.Fragment>
      ))}
    </span>
  );
}

/* ==========================================================================
   URL — utm_content is highlighted, because it is the segment every join in
   this app hangs off. It used to highlight an `&fbclid={{fbclid}}` suffix
   that should never have been in the URL at all.
   ========================================================================== */

export function UtmUrl({ url, className }) {
  if (!url) return null;
  const idx = url.indexOf("&utm_content=");
  if (idx === -1) return <code className={className}>{url}</code>;
  return (
    <code className={className}>
      {url.slice(0, idx)}
      <b>{url.slice(idx)}</b>
    </code>
  );
}

/* ========================================================================== */

export function Field({ label, auto, hint, children }) {
  return (
    <label className="field">
      <span className="field__label">
        <span>{label}</span>
        {auto && <span className="field__auto">{auto}</span>}
      </span>
      {children}
      {hint && <span className="field__hint">{hint}</span>}
    </label>
  );
}

export function StatusChip({ status, onClick, title }) {
  const s = status || NEW_AD_STATUS;
  const cls = cx("status", `status--${statusSlug(s)}`);
  if (!onClick) {
    return (
      <span className={cls}>
        <span className="status__dot" />
        {s}
      </span>
    );
  }
  return (
    <button
      type="button"
      className={cls}
      title={title || `Click to cycle: ${STATUSES.join(" → ")}`}
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
    >
      <span className="status__dot" />
      {s}
    </button>
  );
}

export function CopyButton({ value, label, className, title }) {
  const [done, setDone] = useState(false);
  useEffect(() => {
    if (!done) return undefined;
    const t = setTimeout(() => setDone(false), 1400);
    return () => clearTimeout(t);
  }, [done]);
  if (!value) return null;
  return (
    <button
      type="button"
      className={className || "icon-btn icon-btn--light"}
      title={title || "Copy"}
      onClick={(e) => {
        e.stopPropagation();
        navigator.clipboard?.writeText(value).then(() => setDone(true)).catch(() => {});
      }}
    >
      {done ? <Check size={14} /> : <Copy size={14} />}
      {label && <span>{done ? "Copied" : label}</span>}
    </button>
  );
}

export function Modal({ title, onClose, wide, form, children, sticky, foot }) {
  useEffect(() => {
    function onKey(e) {
      if (e.key === "Escape") onClose();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        className={cx("modal", wide && "modal--wide", form && "modal--form")}
        role="dialog"
        aria-modal="true"
        aria-label={title}
      >
        <div className="modal__head">
          <h3 className="modal__title">{title}</h3>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close">
            <X size={16} />
          </button>
        </div>
        <div className="modal__body">{children}</div>
        {sticky && <div className="modal__sticky">{sticky}</div>}
        {foot && <div className="modal__foot">{foot}</div>}
      </div>
    </div>
  );
}

export function Confirm({ message, confirmLabel = "Confirm", onCancel, onConfirm }) {
  return (
    <Modal
      title="Confirm"
      onClose={onCancel}
      foot={
        <>
          <span />
          <div className="row">
            <button type="button" className="btn btn--ghost" onClick={onCancel}>
              Cancel
            </button>
            <button type="button" className="btn btn--primary" onClick={onConfirm}>
              {confirmLabel}
            </button>
          </div>
        </>
      }
    >
      <p style={{ margin: 0, fontSize: 13.5, color: "var(--ink-soft)" }}>{message}</p>
    </Modal>
  );
}

export function Empty({ children }) {
  return <div className="empty">{children}</div>;
}

/* -------------------------------------------------------------------------
   A notice you can put away

   Both notices on the Results screen are true and worth reading once. After
   that they are two paragraphs sitting between the page title and the
   numbers, every single visit, saying the same thing.

   So they close, and stay closed. The `signature` is what "the same thing"
   means: pass a fixed string and it is gone for good; pass something derived
   from the content — the list of unknown ad numbers, say — and closing it
   hides THAT warning, while a new one still gets your attention. Dismissing
   should quiet a message you have read, never blind you to the next one.

   Kept in localStorage rather than the register: this is one person deciding
   what they want on their own screen, not a fact about the account.
   ------------------------------------------------------------------------- */

const HUSH_KEY = "adfarmer.hushed";

function readHushed() {
  try {
    return new Set(JSON.parse(localStorage.getItem(HUSH_KEY) || "[]"));
  } catch {
    return new Set();
  }
}

export function Notice({ id, signature = "", tone, icon, children }) {
  const key = signature ? `${id}:${signature}` : id;
  const [hushed, setHushed] = useState(() => readHushed().has(key));

  // A different signature is a different message, so it starts unread.
  useEffect(() => setHushed(readHushed().has(key)), [key]);

  if (hushed) return null;

  function hush() {
    setHushed(true);
    try {
      const all = readHushed();
      all.add(key);
      localStorage.setItem(HUSH_KEY, JSON.stringify([...all].slice(-40)));
    } catch {
      // Private mode or a full quota: it closes for this visit either way.
    }
  }

  return (
    <div className={cx("notice", tone === "warn" && "notice--warn", "notice--hushable")}>
      {icon}
      <div className="notice__body">{children}</div>
      <button type="button" className="notice__hush" onClick={hush} title="Hide this" aria-label="Hide this notice">
        <X size={13} />
      </button>
    </div>
  );
}

/* A toggle that remembers itself. localStorage rather than the register: how
   somebody prefers to read a screen is not a fact about the ad account, and
   should not travel to anyone else who opens it. */
/* A remembered date range.

   The range resets to All time on every reload, which on a screen you open
   several times a day means re-picking the same window every time.

   It stores the PRESET where the range is one — "today", "last7" — and the
   literal dates only when it is not. That distinction is the whole point: a
   range saved as 3 Sept is still 3 Sept tomorrow morning, which is not what
   anybody means by choosing Today. The preset is re-resolved against the
   current date on load, so Today stays today.

   An unknown preset falls back to All time rather than throwing: preset keys
   can be renamed, and a stored one that no longer exists must not leave the
   screen unable to open. */
export function useLocalRange(key, presetsFor) {
  const read = () => {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) return { from: "", to: "" };
      const saved = JSON.parse(raw);
      if (saved.preset === "all") return { from: "", to: "" };
      if (saved.preset) {
        const found = presetsFor().find((p) => p.key === saved.preset);
        return found ? { from: found.from, to: found.to } : { from: "", to: "" };
      }
      return { from: saved.from || "", to: saved.to || "" };
    } catch {
      return { from: "", to: "" };
    }
  };

  const [range, setRange] = useState(read);

  const set = (from, to) => {
    setRange({ from, to });
    try {
      const preset = matchPreset(from, to, presetsFor());
      localStorage.setItem(key, JSON.stringify(preset ? { preset } : { from, to }));
    } catch {
      // Private mode: it still works for this visit.
    }
  };

  return [range, set];
}

export function useLocalToggle(key, initial = false) {
  const [on, setOn] = useState(() => {
    try {
      const raw = localStorage.getItem(key);
      return raw == null ? initial : raw === "1";
    } catch {
      return initial;
    }
  });

  const set = (next) => {
    const value = typeof next === "function" ? next(on) : next;
    setOn(value);
    try {
      localStorage.setItem(key, value ? "1" : "0");
    } catch {
      // Private mode: it still works for this visit.
    }
  };

  return [on, set];
}

/* The same, for a choice of more than two — which tab of a page somebody
   was last on. Anything not on the list falls back to the first, so a key
   left behind by a tab that no longer exists does not strand the page. */
export function useLocalPick(key, choices, initial = choices[0]) {
  const [pick, setPick] = useState(() => {
    try {
      const raw = localStorage.getItem(key);
      return choices.includes(raw) ? raw : initial;
    } catch {
      return initial;
    }
  });

  const set = (next) => {
    const value = choices.includes(next) ? next : initial;
    setPick(value);
    try {
      localStorage.setItem(key, value);
    } catch {
      // Private mode: it still works for this visit.
    }
  };

  return [pick, set];
}

/* ==========================================================================
   FOLD — the second half of a panel, put away until it is wanted

   A screen that shows everything it knows is a screen you stop reading. The
   rule applied throughout the Why page: the FINDING is always visible and
   the TABLE behind it is not, because the table is what you open when you
   have decided not to believe the finding — which is a deliberate act and
   deserves a deliberate click.

   The count is in the label on purpose. "Ad set by ad set" tells you nothing
   about whether it is worth opening; "Ad set by ad set · 6" does.
   ========================================================================== */

export function Fold({ label, count, children, open: initial = false }) {
  const [open, setOpen] = useState(initial);
  return (
    <div className={cx("fold", open && "is-open")}>
      <button type="button" className="fold__tab" onClick={() => setOpen(!open)} aria-expanded={open}>
        <ChevronRight size={13} />
        {label}
        {count != null && <b>{count}</b>}
      </button>
      {open && <div className="fold__body">{children}</div>}
    </div>
  );
}

/* A clock that ticks on the minute.

   Aligned to the top of the next minute, so a figure that depends on the
   time changes when the clock does rather than a random number of seconds
   after it. Three screens now read the time of day — the board's target
   card, Insights, and the Dashboard's ring — and they should all agree
   about what minute it is.
*/
export function useMinute() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    let timer;
    const tick = () => {
      setNow(new Date());
      timer = setTimeout(tick, 60000 - (Date.now() % 60000));
    };
    timer = setTimeout(tick, 60000 - (Date.now() % 60000));
    return () => clearTimeout(timer);
  }, []);
  return now;
}

/* The width a box actually has, followed as it changes.

   A chart drawn into a fixed viewBox and scaled to fit does not get
   smaller, it gets FARTHER AWAY: an 860-wide drawing in a 366px column
   is at 42%, and its 11.5px labels land at under five pixels. Measuring
   the box and drawing at that size keeps the type the size it says it
   is. */
/* Returns the height too, for a chart that has to fill a box rather than set
   one. The caller must make sure its own height cannot feed the box it is
   measuring, or the two will chase each other — see .whycost__plot, where the
   svg is taken out of the flow entirely so the box's height is the flex
   layout's business and never the chart's. */
export function useWidth() {
  /* A callback ref, not a ref object: a chart that is not on screen yet (still loading, then drawn) has no element when
     the component first mounts, and an effect that ran once at mount would then never measure it - the chart stayed on
     its fallback width and was drawn far too wide, then squeezed. Taking the element through state measures it the
     moment it appears, and again whenever it changes size. */
  const [el, setEl] = useState(null);
  const [w, setW] = useState(0);
  const [h, setH] = useState(0);
  useEffect(() => {
    if (!el) return undefined;
    const read = () => {
      setW(el.clientWidth);
      setH(el.clientHeight);
    };
    read();
    if (typeof ResizeObserver !== "function") {
      window.addEventListener("resize", read);
      return () => window.removeEventListener("resize", read);
    }
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, [el]);
  return [setEl, w, h];
}
