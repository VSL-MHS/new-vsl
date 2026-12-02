/* ==========================================================================
   THE FOUR PANELS UNDER THE TILES

   The tiles say how the account is doing. These say where it is coming
   from: which ad sets took the money, what happens to a person between the
   opt-in and the programme, which days of the week work, and the ads
   themselves in a row you can read across.

   Every figure comes from lib/cockpit.js. Nothing here computes.
   ========================================================================== */

import React, { useState } from "react";
import { ArrowRight } from "lucide-react";
import { creative as creativeOf, funnel as funnelOf, liveByKind, weekdays as weekdaysOf } from "../lib/cockpit.js";
import { cx } from "./bits.jsx";

const money = (v) => (v == null ? "—" : `₹${Math.round(v).toLocaleString("en-IN")}`);
const short = (v) => {
  if (v == null) return "—";
  const n = Math.round(v);
  if (Math.abs(n) >= 100000) return `₹${(n / 100000).toFixed(1)}L`;
  if (Math.abs(n) >= 10000) return `₹${Math.round(n / 1000)}k`;
  return `₹${n.toLocaleString("en-IN")}`;
};
const pct = (v) => (v == null ? "—" : `${Math.round(v * 100)}%`);

/* Enough colours that two slices beside each other are never the same, and
   the same six the run-in uses, so an ad set is not one colour here and
   another there. */
const SLICE = ["--c-ring-1", "--c-ring-2", "--c-ring-3", "--c-ring-4", "--c-ring-5", "--c-ring-6", "--c-ring-rest"];

/* ---- what is running -----------------------------------------------------
   A donut rather than a bar chart: the question is what share of the live
   creatives each category holds, and a share is a thing with a whole.

   This card used to split the window's spend by ad set. The ad sets are
   already the spine of the Board below it and of the whole Playbook, and
   the one thing no screen said was what the account is actually running —
   how many testimonials, how many reels, how many plain OG ads — across
   every lane at once. See WHAT IS RUNNING, BY CATEGORY in lib/cockpit.js. */
function Donut({ snap, window }) {
  const [hover, setHover] = useState(null);
  const { live, slices, totals } = liveByKind(snap, { window });

  /* An empty panel, not no panel. Returning null took the card out of the
     row and left the one beside it stranded at half width — which is how a
     missing window looked like a layout bug rather than missing data. */
  if (!slices.length) {
    return (
      <div className="panel-ck">
        <div className="panel-ck__head">
          <h3 className="panel-ck__title">What is running</h3>
          <span className="panel-ck__note">live ads by category</span>
        </div>
        <div className="ckcreative__none">No ad is switched on.</div>
      </div>
    );
  }

  const R = 54;
  const HOLE = 34;
  const C = 2 * Math.PI * R;
  let run = 0;
  const arcs = slices.map((s, i) => {
    const len = s.share * C;
    const arc = { ...s, at: run, len, colour: `var(${SLICE[i % SLICE.length]})` };
    run += len;
    return arc;
  });
  const at = hover != null ? arcs[hover] : null;

  return (
    <div className="panel-ck">
      <div className="panel-ck__head">
        <h3 className="panel-ck__title">What is running</h3>
        <span className="panel-ck__note">live ads by category</span>
        {/* THE WHOLE, BESIDE THE PARTS. Five rows of money with no total is
            five figures a reader adds up to find out whether the categories
            account for what was spent. Set in the same columns as the rows
            below it, so the eye runs straight down to it. */}
        {/* And said to be the LIVE ads' total. Over thirty days it is ₹9.6L
            against the account's ₹10.5L, and the difference is ads that have
            since been switched off — which is a fact about the account, not
            a figure that disagrees with the tile above it. */}
        <span
          className="donut__total"
          title={`The ${live} live ads only — switched-off ads spent too, so this sits under the account's own total. ${totals.optIns} opt-ins and ${totals.sales} programme sale${
            totals.sales === 1 ? "" : "s"
          } in this window.`}
        >
          <em>Total</em>
          <b>{live} live</b>
          <b>{short(totals.spend)}</b>
          <b>{totals.leads} leads</b>
          <b>{totals.cpl ? `${money(totals.cpl)} CPL` : "no lead"}</b>
        </span>
      </div>
      <div className="donut">
        <div className="donut__dial">
          <svg viewBox="0 0 130 130" role="img" aria-label="Live ads by category">
            <circle className="donut__hole" cx="65" cy="65" r={HOLE} />
            {arcs.map((a, i) => (
              <circle
                key={a.kind}
                className={cx("donut__arc", hover === i && "is-on")}
                cx="65"
                cy="65"
                r={R}
                fill="none"
                stroke={a.colour}
                strokeWidth={hover === i ? 22 : 18}
                strokeDasharray={`${a.len.toFixed(2)} ${(C - a.len).toFixed(2)}`}
                strokeDashoffset={(-a.at).toFixed(2)}
                transform="rotate(-90 65 65)"
                onMouseEnter={() => setHover(i)}
                onMouseLeave={() => setHover(null)}
              />
            ))}
          </svg>
          <div className="donut__middle">
            <b>{at ? at.live : live}</b>
            <span>{at ? `live ${at.kind}` : `live creative${live === 1 ? "" : "s"}`}</span>
          </div>
        </div>

        <ul className="donut__key">
          {arcs.map((a, i) => (
            <li key={a.kind}>
              {/* Nothing to open: a category is not a place, the way an ad set
                  was. The row reports and does not offer. */}
              <span
                className={cx("donut__row", hover === i && "is-on")}
                onMouseEnter={() => setHover(i)}
                onMouseLeave={() => setHover(null)}
                title={`${a.sets.map((s) => `${s.live} in ${s.set}`).join(", ") || "no ad set"} · ${a.optIns} opt-ins, ${a.leads} leads, ${
                  a.sales
                } sale${a.sales === 1 ? "" : "s"} in this window`}
              >
                <span className="donut__dot" style={{ background: a.colour }} />
                <span className="donut__code">{a.kind}</span>
                {/* WHERE THEY ARE SITTING. The category says what the ads are;
                    this says where, which is the question asked next. The set
                    number and its count are told apart by weight rather than
                    by a mark between them — a mark there would need a key. */}
                <span className="donut__sets">
                  {a.sets.map((s) => (
                    <span key={s.set} className="donut__set">
                      <b>{s.set}</b>
                      <i>{s.live}</i>
                    </span>
                  ))}
                </span>
                <span className="donut__share">{pct(a.share)}</span>
                <span className="donut__live">{a.live} live</span>
                <span className="donut__spend">{short(a.spend)}</span>
                <span className="donut__cpl">{a.cpl ? `${money(a.cpl)} CPL` : "no lead"}</span>
              </span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

/* ---- what happens to a person -------------------------------------------
   Three steps and the two rates between them. The bar widths are the share
   of the top step, so the shape of the drop is the point. */
function Funnel({ snap, window }) {
  const f = funnelOf(snap, { window });
  if (!f) return null;
  const top = f.steps[0].value || 1;

  return (
    <div className="panel-ck">
      <div className="panel-ck__head">
        <h3 className="panel-ck__title">Opt-in to programme</h3>
        <span className="panel-ck__note">what happens to a person</span>
      </div>

      <div className="funnel">
        {f.steps.map((s, i) => (
          <div className="funnel__step" key={s.key}>
            <div className="funnel__row">
              <span className="funnel__label">{s.label}</span>
              <b className={cx("funnel__n", `funnel__n--${s.key}`)}>{s.value.toLocaleString("en-IN")}</b>
              <span className="funnel__note">{s.note}</span>
            </div>
            <div className="funnel__track">
              <div className={cx("funnel__fill", `funnel__fill--${s.key}`)} style={{ width: `${Math.max(1.5, (s.value / top) * 100)}%` }} />
            </div>
            {i < f.steps.length - 1 && (
              <div className="funnel__gap">
                <ArrowRight size={10} />
                {i === 0 ? pct(f.leadRate) : pct(f.saleRate)} carry on
              </div>
            )}
          </div>
        ))}
      </div>

      <div className="funnel__foot">
        <span>
          <b>{money(f.costPerSale)}</b> a programme sale
        </span>
        {f.earned != null && (
          <span>
            <b>{short(f.earned)}</b> earned
          </span>
        )}
      </div>
    </div>
  );
}

/* ---- which creative works ------------------------------------------------
   The idea an ad is built on, and the shape it was cut into. Nothing else
   on this page asks that: the ad sets say where the money went and the ads
   say which ones, but neither says whether it is the testimonial or the
   reel doing the work. */
export function Creative({ snap, window, days }) {
  const [kind, setKind] = useState("concept");
  const { rows, window: used, count, coded } = creativeOf(snap, { kind, window });
  // 7 days or 30 for the fixed windows, and its own length for a picked
  // range — the rollup has one of each, so the foot can say which it read.
  const over = used === "pick" ? `${days} days` : used === "last7" ? "7 days" : "30 days";

  return (
    <div className="panel-ck">
      <div className="panel-ck__head">
        <h3 className="panel-ck__title">Which creative works</h3>
        {/* Three dimensions, the same three the Creative page groups by and
            the same rollup behind all of them — see codeRollup, which has
            always known persona and was only never asked. */}
        <div className="ckswitch" role="tablist" aria-label="Angle, format or persona">
          {[
            ["concept", "Angle"],
            ["format", "Format"],
            ["persona", "Person"],
          ].map(([k, label]) => (
            <button
              key={k}
              type="button"
              role="tab"
              aria-selected={kind === k}
              className={cx(kind === k && "is-on")}
              onClick={() => setKind(k)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {!rows.length ? (
        <div className="ckcreative__none">No {kind} has spent in this window.</div>
      ) : !coded ? (
        /* Every row here is a bucket codeRollup fell back to, so the panel
           would be showing the categories under somebody else's heading —
           see NOTHING TO GROUP BY in lib/cockpit.js. */
        <div className="ckcreative__none">
          No ad carries {kind === "persona" ? "a person" : kind === "format" ? "a format" : "an angle"} yet. Set them on
          Creative and this fills in by itself.
        </div>
      ) : (
        <ul className="ckcreative">
          {rows.map((r) => (
            <li
              key={r.code}
              className="ckcreative__row"
              title={`${r.name} — ${r.ads} ad${r.ads === 1 ? "" : "s"}, ${money(r.spend)} spent`}
            >
              <span className="ckcreative__code">{r.code}</span>
              <span className="ckcreative__bar">
                <span style={{ width: `${Math.max(2, r.share * 100)}%` }} />
              </span>
              <b className="ckcreative__n">{r.leads}</b>
              <span className="ckcreative__cpl">{r.cpl ? money(r.cpl) : "no lead"}</span>
            </li>
          ))}
        </ul>
      )}

      {/* The snapshot rolls these up over 7 days and 30 and nothing in
          between, so a fortnight is answered with the month and says so. */}
      <div className="ckcreative__foot">
        leads over {over}
        {count > rows.length ? ` · ${count - rows.length} more` : ""}
      </div>
    </div>
  );
}

/* ---- which days work -----------------------------------------------------
   Averaged per weekday, because four weeks holds four of some days and five
   of others — see weekdays(). */
export function Weekdays({ snap, days = 28, window = "last7" }) {
  const { bars, best } = weekdaysOf(snap, { days, window });
  const top = Math.max(1, ...bars.map((b) => b.leads || 0));
  /* It follows the window now. It was pinned to 28 days and sat there
     while the 7d, 14d and 30d buttons were pressed, which reads as a
     panel that has stopped working.

     And it says how many of each weekday it is standing on. Over one week
     a Monday bar IS last Monday, not an average of anything, and calling
     that an average would be the panel lying about how much it knows. */
  const weeks = Math.round(days / 7);
  /* A picked range is counted in days, not in weeks: 23 days is three weeks
     and two days, and rounding that to "3 weeks" would be the panel
     mis-stating what it stood on. Under a week there is nothing to average
     at all and it says so. */
  const note =
    window === "pick"
      ? days <= 7
        ? `leads, over the ${days} days picked`
        : `leads a day, averaged over ${days} days`
      : weeks <= 1
        ? "leads, over the last week"
        : `leads a day, averaged over ${weeks} weeks`;

  return (
    <div className="panel-ck">
      <div className="panel-ck__head">
        <h3 className="panel-ck__title">Which days work</h3>
        <span className="panel-ck__note">{note}</span>
      </div>
      <div className="wdays">
        {bars.map((b) => (
          <div key={b.name} className={cx("wday", best === b.name && "is-best", !b.days && "is-none")} title={b.days ? `${b.name}: ${b.leads} leads a day, ${money(b.spend)} spent, ${b.cpl ? `${money(b.cpl)} CPL` : "no lead"}` : `No ${b.name} in this window yet`}>
            <div className="wday__col">
              <div className="wday__bar" style={{ height: `${((b.leads || 0) / top) * 100}%` }} />
            </div>
            <b className="wday__n">{b.leads == null ? "—" : b.leads}</b>
            <span className="wday__name">{b.name}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

/* Which days work has gone up beside the month card — it is a question
   about time, like the month and today are, and it filled the space the
   compact card left on that row. Which leaves these two half the width
   each, which both of them wanted: the donut's key was cramped and the
   funnel's bars were short. */
export default function CockpitPanels({ snap, window }) {
  return (
    <div className="ckgrid">
      <Donut snap={snap} window={window} />
      <Funnel snap={snap} window={window} />
    </div>
  );
}
