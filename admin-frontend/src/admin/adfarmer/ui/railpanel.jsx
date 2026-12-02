import React, { useMemo } from "react";
import { ROAS_OK } from "../lib/roas.js";
import { X } from "lucide-react";
import { aggregate, filterByDate } from "../lib/leads.js";
import { aggregateSpend, costMetrics, filterSpendByDate } from "../lib/spend.js";
import { setVerdict, wholeHistory } from "../lib/lifetime.js";
import { addDays, formatDay, todayIso } from "../lib/daterange.js";
import { setLabel } from "../lib/model.js";
import Score from "./score.jsx";
import AdPanel from "./adpanel.jsx";
import { Empty, StatusChip, cx } from "./bits.jsx";

/* ==========================================================================
   THE DETAIL VIEW

   Whatever you press on the left opens on the right: an ad's line in the
   run-in, an ad set's row, a day's bar on the cost chart. One column, three
   subjects, and the same figures each time — so the rail is a habit rather
   than three different screens that happen to share a corner.

   Every list inside it is pressable too: an ad set names its ads, a day
   names the ads that carried it, and pressing one of those opens the ad.
   ========================================================================== */

const money = (fmt, v) => (v == null ? "—" : fmt ? fmt(v) : `₹${Math.round(v).toLocaleString("en-IN")}`);
const pct = (part, whole) => (whole ? `${((part / whole) * 100).toFixed(1)}%` : "—");

function Figures({ leads, cost, fmt }) {
  return (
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
  );
}

// The ads under whatever is being looked at, biggest first, each one a way in.
function AdList({ title, rows, fmt, onPick }) {
  if (!rows.length) return null;
  return (
    <div className="adpanel__block">
      <h4 className="adpanel__blocktitle">{title}</h4>
      <ul className="raillist">
        {rows.map((r) => (
          <li key={r.ad.id}>
            <button type="button" onClick={() => onPick?.(r.ad.number)}>
              <b>{r.ad.number}</b>
              <span>{r.leads.paid || 0} leads</span>
              <i>{r.cost.cpl == null ? "—" : money(fmt, r.cost.cpl)}</i>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function head(data, adset) {
  const campaign = data.campaigns?.find((c) => c.id === adset.campaignId) || null;
  return campaign?.number || "—";
}

function SetPanel({ subject, data, leadRows, spendRows, days, today, fmt, onPick, onClose, given = null }) {
  const adset = (data.adsets || []).find((s) => String(s.number).toUpperCase() === subject.code) || null;

  const read = useMemo(() => {
    if (!adset) return null;
    if (given) return given;
    const from = addDays(today, -(days - 1));
    const leadAgg = aggregate(filterByDate(leadRows, from, today).rows, data);
    const spendAgg = aggregateSpend(filterSpendByDate(spendRows, from, today), data);
    const leads = leadAgg.byAdset.get(adset.id) || {};
    const spend = spendAgg.byAdset.get(adset.id) || {};
    const ads = (data.ads || [])
      .filter((a) => a.adsetId === adset.id)
      .map((ad) => ({ ad, leads: leadAgg.byAd.get(ad.id) || {}, cost: costMetrics(spendAgg.byAd.get(ad.id), leadAgg.byAd.get(ad.id) || {}) }))
      .filter((r) => r.cost.spend || r.leads.leads)
      .sort((a, b) => (b.leads.paid || 0) - (a.leads.paid || 0));
    const whole = wholeHistory(leadRows, spendRows, data, null, today);
    return { leads, cost: costMetrics(spend, leads), ads, verdict: setVerdict(adset, whole), live: (data.ads || []).filter((a) => a.adsetId === adset.id && a.status === "Active").length };
  }, [adset, data, leadRows, spendRows, days, today, given]);

  if (!adset || !read) return <div className="adpanel adpanel--empty"><Empty>That ad set is not in the register.</Empty></div>;

  return (
    <div className="adpanel">
      <header className="adpanel__head">
        <div className="adpanel__who">
          <b className="rail__code">{adset.number}</b>
          <span className="rail__name">{setLabel(adset)}</span>
        </div>
        {onClose && (
          <button type="button" className="adpanel__close" onClick={onClose} aria-label="Close">
            <X size={14} />
          </button>
        )}
      </header>

      <div className="adpanel__meta">
        <Score v={read.verdict} />
        <span className="adpanel__where">
          {head(data, adset)} · {read.live} live of {(data.ads || []).filter((a) => a.adsetId === adset.id).length}
        </span>
      </div>

      <div className="adpanel__block">
        <h4 className="adpanel__blocktitle">Last {days} days</h4>
        <Figures leads={read.leads} cost={read.cost} fmt={fmt} />
      </div>

      <AdList title="Its ads" rows={read.ads.slice(0, 8)} fmt={fmt} onPick={onPick} />
    </div>
  );
}

function DayPanel({ subject, data, leadRows, spendRows, today, fmt, onPick, onClose, given = null }) {
  const iso = subject.iso;
  const read = useMemo(() => {
    if (given) return given;
    const leadAgg = aggregate(filterByDate(leadRows, iso, iso).rows, data);
    const spendAgg = aggregateSpend(filterSpendByDate(spendRows, iso, iso), data);
    const ads = (data.ads || [])
      .map((ad) => ({ ad, leads: leadAgg.byAd.get(ad.id) || {}, cost: costMetrics(spendAgg.byAd.get(ad.id), leadAgg.byAd.get(ad.id) || {}) }))
      .filter((r) => r.cost.spend || r.leads.leads)
      .sort((a, b) => (b.leads.paid || 0) - (a.leads.paid || 0) || (b.cost.spend || 0) - (a.cost.spend || 0));
    return { leads: leadAgg.totals, cost: costMetrics(spendAgg.totals, leadAgg.totals), ads };
  }, [iso, data, leadRows, spendRows, given]);

  return (
    <div className="adpanel">
      <header className="adpanel__head">
        <div className="adpanel__who">
          <b className="rail__code">{formatDay(iso)}</b>
          {iso === today && <StatusChip status="Active" />}
        </div>
        {onClose && (
          <button type="button" className="adpanel__close" onClick={onClose} aria-label="Close">
            <X size={14} />
          </button>
        )}
      </header>

      <p className="adpanel__note">{iso === today ? "Today, so far." : "That day, whole."}</p>

      <div className="adpanel__block">
        <h4 className="adpanel__blocktitle">The day</h4>
        <Figures leads={read.leads} cost={read.cost} fmt={fmt} />
      </div>

      <AdList title="The ads that ran" rows={read.ads.slice(0, 8)} fmt={fmt} onPick={onPick} />
    </div>
  );
}

/* `read` / `streak` (rebuild phase 3): the panel's figures worked out on the server
   (figures.js railFigures) — given, the rows are not read here at all. */
export default function RailPanel({ subject, data, leadRows, spendRows, adFacts, days = 14, today = todayIso(), fmt, metaOn, onPick, onOpenAd, onPlay, onClose, read = null, streak = null }) {
  if (!subject) {
    return (
      <div className="adpanel adpanel--empty">
        <Empty>Press anything on the left — an ad&rsquo;s line, an ad set&rsquo;s row, a day&rsquo;s bar — and it opens here.</Empty>
      </div>
    );
  }

  if (subject.kind === "adset") {
    return <SetPanel subject={subject} data={data} leadRows={leadRows} spendRows={spendRows} days={days} today={today} fmt={fmt} onPick={onPick} onClose={onClose} given={read} />;
  }
  if (subject.kind === "day") {
    return <DayPanel subject={subject} data={data} leadRows={leadRows} spendRows={spendRows} today={today} fmt={fmt} onPick={onPick} onClose={onClose} given={read} />;
  }

  const ad = (data.ads || []).find((a) => String(a.number).toUpperCase() === subject.code) || null;
  return (
    <AdPanel
      ad={ad}
      data={data}
      leadRows={leadRows}
      spendRows={spendRows}
      adFacts={adFacts}
      days={days}
      today={today}
      fmt={fmt}
      metaOn={metaOn}
      onOpenAd={onOpenAd}
      onPlay={onPlay}
      onClose={onClose}
      read={read}
      streak={streak}
    />
  );
}
