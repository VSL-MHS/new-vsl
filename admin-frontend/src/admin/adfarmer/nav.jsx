import React from "react";
import { ChevronDown } from "lucide-react";
import { cx } from "./ui/bits.jsx";

/* Ad Farmer's tabs — moved out of App.jsx unchanged (rebuild phase 4, 2026-11-26) so the native
   shell (afnative/AdFarmerShell.jsx) and App.jsx read one list. See App.jsx for the history
   behind each entry. */
export const NAV = [
  /* Moved here from Marketing, in front of the Dashboard. Drawn by the admin shell (`external`), like Meta Campaigns below. */
  { id: "analytics", label: "Analytics", external: true },
  { id: "dashboard", label: "Dashboard", external: true },
  { id: "performance", label: "Results", external: true },
  /* Rebuilt as a native admin page (phase 3, 2026-11-26): afnative/AdsDataPage.jsx. */
  { id: "adsdata", label: "Ads Data", external: true },
  /* WHO MADE IT. Ads Data ranks the ads; this ranks the people and the
     choices behind them — the editor, the agency, the angle — which is a
     different question and was a spreadsheet until now. */
  { id: "creative", label: "Creative", external: true },
  { id: "ladder", label: "Playbook", also: ["moves"], external: true },
  /* EVERY AD, EVERY COLUMN (the user's call, 2026-11-23): Results, Creative
     and Ads Data side by side on one row per ad — see views/MarketingBoard.jsx. */
  { id: "board", label: "Marketing Board", external: true },
  { id: "insights", label: "Insights", more: true, external: true },
  /* THE PAGE TEST, READ PROPERLY. Page Tests (under UTM Library) is where a
     test is built and shows a headline; this is the whole of it — every step
     of the funnel, how sure each one is, and what to do. */
  { id: "abtest", label: "A/B Testing", more: true, external: true },
  /* THE BUDGET PLAN, AND NOTHING ELSE. Strategy was two screens behind
     one word — a budget plan and the creative codes — and the codes have
     gone to Creative, beside the editors, which is the same subject.
     What is left is named after what it is. */
  { id: "budget", label: "Budget", more: true, external: true },
  // Not on phones: the register and the builder are desk work.
  /* Page tests sit with the Library and the Builder because that is where a
     link is made — see views/Splits.jsx. */
  { id: "library", label: "UTM Library", also: ["builder", "splits"], desktopOnly: true, more: true, external: true },
  /* Rebuilt as a native admin page (phase 3, 2026-11-26): afnative/SheetPage.jsx, drawn by the admin shell. */
  { id: "sheet", label: "Sheet", more: true, external: true },
  /* Two admin pages moved here from Marketing. They are drawn by the admin shell (it reports the open tab through
     `onTabChange` and shows them under this bar), so this app has no screen of its own for them: `external`. */
  { id: "registry", label: "Lead registry", more: true, external: true },
  { id: "meta", label: "Meta Campaigns", more: true, external: true },
  { id: "comparing", label: "Comparing", more: true, external: true },
  /* New page (the user's call, 2026-11-27): afnative/WhatsAppRetargetingPage.jsx, drawn by the admin shell. */
  { id: "waretarget", label: "WhatsApp Retargeting", more: true, external: true },
  /* New page (the user's call, 2026-11-30): afnative/MetaRetargetingPage.jsx — Cancelled / Not converted leads
     whose status has not changed for 15 days. Drawn by the admin shell. */
  { id: "metaretarget", label: "Meta Retargeting", more: true, external: true },
  /* New page (the user's call, 2026-12-03): afnative/InactiveLeadsPage.jsx — upload INACTIVE leads, kept out of
     Sales → Leads and every lead count. Drawn by the admin shell. */
  { id: "retarget", label: "Retargeting", more: true, external: true },
];

export const ON_BAR = NAV.filter((n) => !n.more);
export const BEHIND_MORE = NAV.filter((n) => n.more);

export const TAB_IDS = NAV.flatMap((n) => [n.id, ...(n.also || [])]);

// Where a cold open lands. Analytics sits first on the bar but the Dashboard is still the home screen.
export const DEFAULT_TAB = "dashboard";

// The nav entry an address belongs to: #/builder lights up LIBRARY.
export const navOf = (tab) => NAV.find((n) => n.id === tab || n.also?.includes(tab))?.id || tab;

export const MOVED = { why: "insights", strategy: "budget" };

export const DESKTOP_ONLY = NAV.filter((n) => n.desktopOnly).flatMap((n) => [n.id, ...(n.also || [])]);

export function NavMore({ tab, onPick, items = BEHIND_MORE }) {
  const [open, setOpen] = React.useState(false);
  const box = React.useRef(null);
  const here = items.find((n) => n.id === tab) || null;

  React.useEffect(() => {
    if (!open) return undefined;
    const away = (e) => {
      if (!box.current?.contains(e.composedPath?.()[0] ?? e.target)) setOpen(false);
    };
    const esc = (e) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", away);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);

  return (
    <div className="navmore" ref={box}>
      <button
        type="button"
        className="nav__item navmore__btn"
        aria-expanded={open}
        aria-haspopup="true"
        aria-current={Boolean(here)}
        onClick={() => setOpen((v) => !v)}
      >
        {here ? here.label : "More"}
        <ChevronDown size={11} className={cx("navmore__chev", open && "is-open")} />
      </button>
      {open && (
        <div className="navmore__menu">
          {items.map((item) => (
            <button
              key={item.id}
              type="button"
              className={cx("navmore__item", tab === item.id && "is-on")}
              onClick={() => {
                onPick(item.id);
                setOpen(false);
              }}
            >
              {item.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

