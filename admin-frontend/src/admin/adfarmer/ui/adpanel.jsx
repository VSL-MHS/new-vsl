import React, { useEffect, useMemo, useState } from "react";
import { ROAS_OK } from "../lib/roas.js";
import { AlertTriangle, ChevronRight, ExternalLink, Maximize2, X } from "lucide-react";
import { loadAdPreview } from "../lib/store.js";
import AdCard from "./adcard.jsx";
import { aggregate, filterByDate } from "../lib/leads.js";
import { aggregateSpend, costMetrics, filterSpendByDate } from "../lib/spend.js";
import { adVerdict, wholeHistory } from "../lib/lifetime.js";
import { addDays, madeOn, todayIso } from "../lib/daterange.js";
import { setLabel } from "../lib/model.js";
import { createdOf } from "../lib/moves.js";
import Score from "./score.jsx";
import { AdStreak, useStreaks } from "./streak.jsx";
import { CodeRail, Empty, StatusChip, cx, useLocalToggle } from "./bits.jsx";

/* ==========================================================================
   ONE AD, BESIDE THE PAGE

   Insights is where you find out that AD067 is running away with the month.
   The next question is always "what is it doing", and until now the answer
   was on another screen: leave the page, find the ad, come back, lose your
   place.

   So the column that used to hold the chat holds the ad instead. Same
   figures as Ads Data, same score out of the same module — a reading, not a
   second opinion — over the window the chart beside it is drawn on, with
   this week against the one before it underneath.
   ========================================================================== */

/* THE AD ITSELF, AT THE TOP OF THE PANEL

   The figures say what it did; the film says what it is. Meta renders it and
   hands back a frame — nothing is copied here, so what plays is what is
   running in the account right now. Only asked for when Meta is connected,
   and a refusal is said plainly rather than left as a grey box. */
export function AdFilm({ ad, metaOn, onOpen }) {
  const [state, setState] = useState({ status: "idle" });
  /* Folded or not is a habit, not a question asked once an ad: somebody
     reading the figures all morning should not have to fold the film on
     every ad they open. */
  const [open, setOpen] = useLocalToggle("adfarmer.insightsFilm", true);

  useEffect(() => {
    // Nothing is asked of Meta while the card is folded away.
    if (!metaOn || !open) return undefined;
    let alive = true;
    setState({ status: "loading" });
    loadAdPreview(ad.number)
      .then((p) => alive && setState({ status: "ok", ...p }))
      .catch((err) => alive && setState({ status: "error", message: String(err.message || err) }));
    return () => {
      alive = false;
    };
  }, [ad.number, metaOn, open]);

  if (!metaOn) return null;

  return (
    <div className={cx("adpanel__film", !open && "is-folded")}>
      <button type="button" className="adpanel__filmfold" aria-expanded={open} onClick={() => setOpen(!open)}>
        <ChevronRight size={12} className={cx("adpanel__foldchev", open && "is-open")} />
        The ad
      </button>
      {open && state.status === "loading" && <p className="adpanel__filmnote">Asking Meta for the ad…</p>}
      {open && state.status === "error" && (
        <p className="adpanel__filmnote is-warn">
          <AlertTriangle size={12} /> Meta would not render this one. {state.message}
        </p>
      )}
      {open && state.status === "ok" && (
        <>
          {/* THE FRAME WENT BLANK ON A PHONE. Meta renders a fixed-width
              card into it and authenticates the whole thing; with no Meta
              session and 260 pixels of height to work in, what arrived was
              an empty white box. The card is drawn here instead, round the
              creative's own file, exactly as the modal draws it — see THE
              AD AS SOMEBODY SCROLLING MEETS IT. An ad with no video Meta
              will hand over still gets the frame. */}
          {state.video?.source ? (
            <AdCard video={state.video} number={ad.number} />
          ) : (
            <iframe
              title={`${ad.number} preview`}
              src={state.src}
              className="adpanel__frame"
              /* Meta's frame runs its own player, and has no business reaching
                 back into this page. */
              sandbox="allow-scripts allow-same-origin allow-popups allow-presentation"
              allow="autoplay; fullscreen; encrypted-media; picture-in-picture"
              referrerPolicy="no-referrer"
            />
          )}
          {onOpen && (
            <button type="button" className="adpanel__bigger" onClick={() => onOpen(ad)} title="Watch it full size">
              <Maximize2 size={12} />
            </button>
          )}
        </>
      )}
    </div>
  );
}

const money = (fmt, v) => (v == null ? "—" : fmt ? fmt(v) : `₹${Math.round(v).toLocaleString("en-IN")}`);
const pct = (part, whole) => (whole ? `${((part / whole) * 100).toFixed(1)}%` : "—");

function Figures({ title, leads, cost, fmt }) {
  return (
    <div className={cx(title && "adpanel__block")}>
      {title && <h4 className="adpanel__blocktitle">{title}</h4>}
      <dl className="adpanel__figs">
        <div>
          <dt>Spend</dt>
          <dd>{money(fmt, cost.spend || 0)}</dd>
        </div>
        <div>
          <dt>Opt-ins</dt>
          <dd>{leads.leads || 0}</dd>
        </div>
        <div>
          <dt>Leads</dt>
          <dd className={cx(leads.paid && "is-good")}>{leads.paid || 0}</dd>
        </div>
        <div>
          <dt>CPL</dt>
          <dd>{cost.cpl == null ? "—" : money(fmt, cost.cpl)}</dd>
        </div>
        <div>
          <dt>Lead rate</dt>
          <dd>{pct(leads.paid || 0, leads.leads || 0)}</dd>
        </div>
        <div>
          <dt>Conv</dt>
          <dd className={cx(!leads.converted && "is-nil")}>
            {leads.converted ? <span className="salepill">{leads.converted}</span> : 0}
          </dd>
        </div>
        <div>
          <dt>Conv %</dt>
          <dd>{pct(leads.converted || 0, leads.paid || 0)}</dd>
        </div>
        <div>
          <dt>ROAS</dt>
          <dd className={cx(cost.roas != null && (cost.roas >= ROAS_OK ? "is-good" : "is-bad"))}>
            {cost.roas == null ? "—" : cost.roas.toFixed(2)}
          </dd>
        </div>
      </dl>
    </div>
  );
}

/* `read` / `streak` (rebuild phase 3): worked out on the server (figures.js railFigures) —
   given, the rows are not read here at all. */
export default function AdPanel({ ad, data, leadRows, spendRows, adFacts, days = 14, today = todayIso(), fmt, onOpenAd, onPlay, onClose, metaOn, read: given = null, streak = null }) {
  const ownStreaks = useStreaks(streak ? null : leadRows, data);
  const streaks = useMemo(() => (streak ? { hot: () => streak.hot || 0, quiet: () => streak.quiet ?? null } : ownStreaks), [streak, ownStreaks]);
  // The whole of an ad's history is the reference, not the reading.
  const [allOpen, setAllOpen] = useLocalToggle("adfarmer.insightsAllDates", false);

  const read = useMemo(() => {
    if (!ad) return null;
    if (given) return given;
    const win = (from, to) => {
      const leads = aggregate(filterByDate(leadRows, from, to).rows, data).byAd.get(ad.id) || {};
      const spend = aggregateSpend(filterSpendByDate(spendRows, from, to), data).byAd.get(ad.id) || {};
      return { leads, cost: costMetrics(spend, leads) };
    };
    const whole = wholeHistory(leadRows, spendRows, data, null, today);
    return {
      window: win(addDays(today, -(days - 1)), today),
      week: win(addDays(today, -6), today),
      before: win(addDays(today, -13), addDays(today, -7)),
      all: win(null, null),
      verdict: adVerdict(ad, whole),
      lastDay: whole.lastDay?.get(ad.id) || null,
    };
  }, [ad, data, leadRows, spendRows, days, today, given]);

  if (!ad) {
    return (
      <div className="adpanel adpanel--empty">
        <Empty>Pick an ad — a line in the run-in, or a row in a table below — and its figures land here.</Empty>
      </div>
    );
  }

  const set = data.adsets?.find((s) => s.id === ad.adsetId) || null;
  const campaign = data.campaigns?.find((c) => c.id === ad.campaignId) || null;
  const moved = (now, was) => {
    if (was == null || now == null) return null;
    const d = now - was;
    return { d, up: d > 0 };
  };
  const leadsMove = moved(read.week.leads.paid || 0, read.before.leads.paid || 0);
  /* Meta's own date where Meta has sent one, because that is when the ad
     actually started; otherwise the day its number was issued here, which
     is close but not the same thing, so it wears an asterisk and says so on
     hover — the way Ads Data and the move cards do. The panel used to read
     only the register's createdAt, so every ad Meta knew about and the
     register did not showed a dash. */
  const born = createdOf(ad, adFacts);
  const fromMeta = Boolean(adFacts?.[String(ad.number || "").toUpperCase()]?.created);

  return (
    <div className="adpanel">
      <header className="adpanel__head">
        <div className="adpanel__who">
          <CodeRail name={ad.adName} size="sm" />
          <AdStreak ad={ad} streaks={streaks} />
        </div>
        {onClose && (
          <button type="button" className="adpanel__close" onClick={onClose} aria-label="Close">
            <X size={14} />
          </button>
        )}
      </header>

      <div className="adpanel__meta">
        <StatusChip status={ad.status} />
        <Score v={read.verdict} />
        <span className="adpanel__where">
          {campaign?.number || "—"} · {set ? setLabel(set) : "—"}
        </span>
      </div>

      <p className="adpanel__note">
        <span
          title={
            !born
              ? "Nobody has said when this ad was made"
              : fromMeta
                ? `Created in Meta on ${born}`
                : `Meta has not said when this one was made; ${born} is the day its number was issued here`
          }
        >
          Made {madeOn(born)}
          {born && !fromMeta && "*"}
        </span>
        {read.lastDay ? ` · last active ${read.lastDay}` : ""}
      </p>

      <AdFilm ad={ad} metaOn={metaOn} onOpen={onPlay} />

      <Figures title={`Last ${days} days`} leads={read.window.leads} cost={read.window.cost} fmt={fmt} />

      <div className="adpanel__block">
        <h4 className="adpanel__blocktitle">This week against the one before</h4>
        <table className="adpanel__vs">
          <tbody>
            <tr>
              <th>Leads</th>
              <td>{read.week.leads.paid || 0}</td>
              <td className="adpanel__was">{read.before.leads.paid || 0}</td>
              <td className={cx("adpanel__move", leadsMove && (leadsMove.up ? "is-good" : leadsMove.d < 0 && "is-bad"))}>
                {leadsMove ? `${leadsMove.d > 0 ? "+" : ""}${leadsMove.d}` : "—"}
              </td>
            </tr>
            <tr>
              <th>CPL</th>
              <td>{read.week.cost.cpl == null ? "—" : money(fmt, read.week.cost.cpl)}</td>
              <td className="adpanel__was">{read.before.cost.cpl == null ? "—" : money(fmt, read.before.cost.cpl)}</td>
              <td className="adpanel__move" />
            </tr>
            <tr>
              <th>Spend</th>
              <td>{money(fmt, read.week.cost.spend || 0)}</td>
              <td className="adpanel__was">{money(fmt, read.before.cost.spend || 0)}</td>
              <td className="adpanel__move" />
            </tr>
          </tbody>
        </table>
      </div>

      <div className="adpanel__block">
        <button type="button" className="adpanel__filmfold" aria-expanded={allOpen} onClick={() => setAllOpen(!allOpen)}>
          <ChevronRight size={12} className={cx("adpanel__foldchev", allOpen && "is-open")} />
          All dates
        </button>
        {allOpen && <Figures title={null} leads={read.all.leads} cost={read.all.cost} fmt={fmt} />}
      </div>

      <div className="adpanel__acts">
        {onOpenAd && (
          <button type="button" className="btn btn--quiet btn--sm" onClick={() => onOpenAd(ad.number)}>
            <ExternalLink size={12} /> Open in Ads Data
          </button>
        )}
      </div>
    </div>
  );
}
