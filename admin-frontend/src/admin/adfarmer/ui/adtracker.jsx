import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { BarChart3, ImageOff, Radio, Table2 } from "lucide-react";
import { TRACK_RANGES, bestColumn, columnsFor, mergeTracks, rangeOf, trackAds } from "../lib/adtracker.js";
import { FUNNELS, funnelOfSet } from "../lib/ladderfunnels.js";
import { todayIso } from "../lib/daterange.js";
import { CodeRail, Empty, cx, useLocalPick, useLocalToggle } from "./bits.jsx";
import { AdFilm } from "./adpanel.jsx";
import AdPreview from "./adpreview.jsx";

/* THE AD TRACKER, AS A PAGE.

   Every live ad, ranked by what it brought in over the window picked — paid
   leads, free leads (order created + payment failed), opt-ins or paid share —
   and, for the one picked, a column a day: paid at the bottom, order created
   above it, payment failed on top. So the day an ad got its leads, and whether
   they paid, are one look rather than a sheet to filter.

   The colours are the ones the Results page's Leads bar uses (green paid,
   amber created, red failed), checked for colour-blind separation; the 2px
   gaps, the fixed order, the legend, the hover readout and the table view
   carry the same facts without colour. Reads; changes nothing. */

const money = (n) => `₹${Math.round(n || 0).toLocaleString("en-IN")}`;
// 2026-11-19: two groups — Paid leads / Free leads (order created + payment
// failed share the amber "created" colour).
const SERIES = [
  { key: "paid", label: "Paid leads", v: (c) => c.paid || 0 },
  { key: "created", label: "Free leads", v: (c) => (c.created || 0) + (c.failed || 0) },
];
const SORTS = [
  { key: "paid", label: "Paid leads" },
  { key: "free", label: "Free leads" },
  { key: "leads", label: "Opt-ins" },
  { key: "rate", label: "Paid %" },
];
const FUNNEL_PICKS = [{ key: "all", label: "All" }, ...FUNNELS];
const dayShort = (iso) => new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
const dayLong = (iso) =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
const colLabel = (c, weekly) => (weekly ? `${dayShort(c.from)} – ${dayShort(c.to)}` : dayLong(c.from));
const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0);
const setName = (s) => String(s?.name || "").replace(new RegExp(`^${s?.number || "\\b"}[_\\s-]*`, "i"), "") || s?.name || "";

function useWidth(ref) {
  const [w, setW] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    setW(Math.round(el.getBoundingClientRect().width));
    if (typeof ResizeObserver === "undefined") return undefined;
    const ro = new ResizeObserver(([e]) => setW(Math.round(e.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return w;
}

// Clean axis steps: 1, 2, 5 × 10ⁿ, about four of them up the side.
function niceTicks(max) {
  if (!max) return { top: 4, step: 1 };
  const raw = max / 4;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((m) => m * mag).find((s) => s >= raw) || mag * 10;
  const unit = Math.max(1, Math.round(step));
  return { top: Math.ceil(max / unit) * unit, step: unit };
}

// A column segment with its top corners rounded (the data end); square at the bottom.
function topRounded(x, y, w, h, r) {
  const rr = Math.max(0, Math.min(r, w / 2, h));
  return `M${x},${y + h}V${y + rr}Q${x},${y} ${x + rr},${y}H${x + w - rr}Q${x + w},${y} ${x + w},${y + rr}V${y + h}Z`;
}

/* ONE COLUMN A DAY (a week, past 92 days), stacked paid → created → failed.
   Each column is its own hover and keyboard target, the whole band wide and
   the whole plot tall, so a reader aims at a day rather than at a sliver. */
function DailyChart({ cols, weekly }) {
  const box = useRef(null);
  const width = useWidth(box);
  const [hover, setHover] = useState(null);
  const H = 230;
  const M = { top: 20, right: 8, bottom: 26, left: 30 };
  const plotW = Math.max(0, width - M.left - M.right);
  const plotH = H - M.top - M.bottom;
  const max = Math.max(0, ...cols.map((c) => c.leads));
  const { top, step } = niceTicks(max);
  const band = cols.length ? plotW / cols.length : 0;
  const barW = Math.max(2, Math.min(24, band * 0.66));
  const y = (v) => M.top + plotH - (v / top) * plotH;
  const best = bestColumn(cols);
  const bestIdx = best ? cols.indexOf(best) : -1;
  // Every k-th column named along the bottom, counted back from the newest so today always is.
  const every = Math.max(1, Math.ceil(cols.length / Math.max(1, Math.floor(plotW / (weekly ? 84 : 48)))));
  const ticks = [];
  for (let v = 0; v <= top; v += step) ticks.push(v);
  const h = hover != null ? cols[hover] : null;

  return (
    <div className="adtrk__chart" ref={box} onMouseLeave={() => setHover(null)}>
      {width > 0 && (
        <svg width={width} height={H} role="img" aria-label={`Leads per ${weekly ? "week" : "day"}: paid leads and free leads`}>
          {ticks.map((v) => (
            <g key={v}>
              <line className={v === 0 ? "adtrk__base" : "adtrk__grid"} x1={M.left} x2={width - M.right} y1={y(v)} y2={y(v)} />
              <text className="adtrk__tick" x={M.left - 6} y={y(v) + 3.5} textAnchor="end">
                {v}
              </text>
            </g>
          ))}
          {cols.map((c, i) => {
            const cx0 = M.left + band * i;
            const x = cx0 + (band - barW) / 2;
            const parts = SERIES.map((s) => ({ key: s.key, v: s.v(c) })).filter((p) => p.v > 0);
            let base = y(0);
            const segs = parts.map((p, j) => {
              const hgt = (p.v / top) * plotH;
              const gap = j > 0 ? 2 : 0;
              const seg = { key: p.key, y: base - hgt, h: Math.max(0, hgt - gap), last: j === parts.length - 1 };
              base -= hgt;
              return seg;
            });
            return (
              <g key={c.from} className={cx("adtrk__col", hover === i && "is-hover")}>
                {hover === i && <rect className="adtrk__hoverband" x={cx0} y={M.top} width={band} height={plotH} />}
                {segs.map((s) =>
                  s.last ? (
                    <path key={s.key} className={`adtrk__seg adtrk__seg--${s.key}`} d={topRounded(x, s.y, barW, s.h, 4)} />
                  ) : (
                    <rect key={s.key} className={`adtrk__seg adtrk__seg--${s.key}`} x={x} y={s.y} width={barW} height={s.h} />
                  )
                )}
                {i === bestIdx && c.leads > 0 && (
                  <text className="adtrk__peak" x={x + barW / 2} y={y(c.leads) - 5} textAnchor="middle">
                    {c.leads}
                  </text>
                )}
                {(cols.length - 1 - i) % every === 0 && (
                  <text className="adtrk__tick" x={cx0 + band / 2} y={H - 8} textAnchor="middle">
                    {dayShort(c.from)}
                  </text>
                )}
                <rect
                  className="adtrk__hit"
                  x={cx0}
                  y={M.top}
                  width={Math.max(band, 1)}
                  height={plotH}
                  tabIndex={0}
                  aria-label={`${colLabel(c, weekly)}: ${c.paid} paid leads, ${(c.created || 0) + (c.failed || 0)} free leads`}
                  onMouseEnter={() => setHover(i)}
                  onFocus={() => setHover(i)}
                  onBlur={() => setHover(null)}
                />
              </g>
            );
          })}
        </svg>
      )}
      {h && (
        <div
          className="adtrk__tip"
          style={{
            left: Math.min(Math.max(M.left + band * hover + band / 2, 90), Math.max(90, width - 90)),
            top: Math.max(4, y(h.leads) - 8),
          }}
        >
          <div className="adtrk__tipdate">{colLabel(h, weekly)}</div>
          {SERIES.slice()
            .reverse()
            .map((s) => (
              <div key={s.key} className="adtrk__tiprow">
                <i className={`adtrk__key adtrk__key--${s.key}`} />
                <b>{s.v(h)}</b>
                <span>{s.label}</span>
              </div>
            ))}
          <div className="adtrk__tipfoot">
            {h.leads} opt-in{h.leads === 1 ? "" : "s"} · {money(h.spend)} spent
          </div>
        </div>
      )}
    </div>
  );
}

/* THE CREATIVE, beside its figures. With Meta connected it plays — the same
   film block Insights shows, one press from full size. Without it, the still
   Meta handed over at the last sync, if there is one. Either way the words
   the register holds for the ad (headline, primary text, concept, format) are
   under it, because they are the creative too and need no Meta to read. */
function Creative({ ad, fact, metaOn, onPlay }) {
  const text = String(ad.primaryText || fact?.body || "").trim();
  const headline = String(ad.headline || fact?.title || "").trim();
  return (
    <div className="adtrk__creative">
      <div className="adtrk__eyebrow">The creative</div>
      {metaOn ? (
        <AdFilm ad={ad} metaOn={metaOn} onOpen={onPlay} />
      ) : fact?.thumb ? (
        <img className="adtrk__still" src={fact.thumb} alt={`${ad.number} still`} loading="lazy" />
      ) : (
        <div className="adtrk__noshot">
          <ImageOff size={18} />
          <span>Meta isn't connected here, so the ad can't play. Its words are below.</span>
        </div>
      )}
      {headline && <b className="adtrk__headline">{headline}</b>}
      {text && <p className="adtrk__copy">{text}</p>}
      <div className="adtrk__chips">
        {ad.concept && <span>Concept {ad.concept}</span>}
        {ad.format && <span>Format {ad.format}</span>}
        <span>{String(ad.mediaType || "V").toUpperCase() === "I" ? "Image" : "Video"}</span>
      </div>
    </div>
  );
}

/* `server` / `onQuery` (rebuild phase 3): the native page is told the range (onQuery) and hands
   back { range, stats } from the server (figures.js adTrackFigures) — given, the rows are not read. */
export default function AdTrackerPage({ data, leadRows, spendRows, adFacts = null, metaOn = false, term = "", server = null, onQuery = null }) {
  // Ads or ad sets — the same figures, counted per ad or added up per set.
  const [level, setLevel] = useLocalPick("adfarmer.adTrackerLevel", ["ad", "set"]);
  const [rangeKey, setRangeKey] = useLocalPick("adfarmer.adTrackerRange", TRACK_RANGES.map((r) => r.key), "15");
  const [funnelKey, setFunnelKey] = useLocalPick("adfarmer.adTrackerFunnel", FUNNEL_PICKS.map((f) => f.key));
  const [sortKey, setSortKey] = useLocalPick("adfarmer.adTrackerSort", SORTS.map((s) => s.key));
  const [liveOnly, setLiveOnly] = useLocalToggle("adfarmer.adTrackerLive", true);
  const [picked, setPicked] = useState({ ad: null, set: null });
  const [asTable, setAsTable] = useState(false);
  const [playing, setPlaying] = useState(null);
  const today = todayIso();

  useEffect(() => { onQuery?.(rangeKey); }, [onQuery, rangeKey]);
  const range = useMemo(() => (server?.range && server.rangeKey === rangeKey ? server.range : rangeOf(rangeKey, today, leadRows, spendRows)), [server, rangeKey, today, leadRows, spendRows]);
  const stats = useMemo(() => (server?.stats && server.rangeKey === rangeKey
    ? new Map(Object.entries(server.stats).map(([k, v]) => [k, { ...v, byDay: new Map(Object.entries(v.byDay || {})) }]))
    : trackAds(leadRows, spendRows, range)), [server, rangeKey, leadRows, spendRows, range]);
  const setsById = useMemo(() => new Map((data?.adsets || []).map((s) => [s.id, s])), [data]);
  const recOf = (ad) => stats.get(String(ad.number).toUpperCase()) || null;
  const blankRec = { leads: 0, paid: 0, created: 0, failed: 0, spend: 0, byDay: new Map() };

  // Every row the list can show, at either level, with the figures to rank it by.
  const list = useMemo(() => {
    const want = term.trim().toLowerCase();
    const inFunnel = (set) => funnelKey === "all" || funnelOfSet(set, data) === funnelKey;
    const ads = data?.ads || [];
    let rows;
    if (level === "set") {
      rows = (data?.adsets || [])
        .map((set) => {
          const mine = ads.filter((a) => a.adsetId === set.id);
          const live = mine.filter((a) => a.status === "Active");
          return { key: set.id, set, ads: mine, live, s: mergeTracks(mine.map(recOf)) };
        })
        .filter((r) => r.ads.length && (!liveOnly || r.live.length) && inFunnel(r.set))
        .filter(
          (r) =>
            !want ||
            String(r.set.number).toLowerCase().includes(want) ||
            String(r.set.name || "").toLowerCase().includes(want) ||
            r.ads.some((a) => String(a.number).toLowerCase().includes(want))
        );
    } else {
      rows = ads
        .filter((a) => !liveOnly || a.status === "Active")
        .filter((a) => inFunnel(setsById.get(a.adsetId)))
        .filter((a) => !want || String(a.number).toLowerCase().includes(want) || String(a.adName || "").toLowerCase().includes(want))
        .map((a) => ({ key: a.id, ad: a, set: setsById.get(a.adsetId) || null, s: recOf(a) || blankRec }));
    }
    rows.forEach((r) => {
      r.free = r.s.created + r.s.failed;
      r.rate = r.s.leads ? r.s.paid / r.s.leads : -1;
    });
    const by = { paid: (r) => r.s.paid, free: (r) => r.free, leads: (r) => r.s.leads, rate: (r) => r.rate }[sortKey] || ((r) => r.s.paid);
    const name = (r) => String(r.ad?.number || r.set?.number || "");
    return rows.sort((a, b) => by(b) - by(a) || b.s.leads - a.s.leads || name(a).localeCompare(name(b)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, stats, setsById, level, liveOnly, funnelKey, sortKey, term]);

  const sel = list.find((r) => r.key === picked[level]) || list[0] || null;
  const { cols, weekly } = useMemo(() => columnsFor(sel?.s, range), [sel, range]);
  const best = bestColumn(cols);
  const sortValue = (r) =>
    sortKey === "free" ? r.free : sortKey === "leads" ? r.s.leads : sortKey === "rate" ? (r.s.leads ? `${pct(r.s.paid, r.s.leads)}%` : "—") : r.s.paid;
  const pick = (lvl, key) => setPicked((p) => ({ ...p, [lvl]: key }));
  // From an ad to its set, and from a set to one of its ads — the same page, the other level.
  const openSet = (set) => {
    if (!set) return;
    pick("set", set.id);
    setLevel("set");
  };
  const openAd = (ad) => {
    pick("ad", ad.id);
    setLevel("ad");
  };
  const fact = sel?.ad ? adFacts?.[String(sel.ad.number).toUpperCase()] || adFacts?.[sel.ad.number] || null : null;
  const unit = level === "set" ? "ad set" : "ad";

  // The ads inside the picked set, ranked the same way, for the set's side column.
  const setAds = useMemo(() => {
    if (level !== "set" || !sel) return [];
    return sel.ads
      .map((a) => {
        const s = recOf(a) || blankRec;
        return { ad: a, s, free: s.created + s.failed };
      })
      .sort((a, b) => b.s.paid - a.s.paid || b.s.leads - a.s.leads);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [level, sel, stats]);

  return (
    <div className="adtrk">
      {/* One row of filters, above everything they scope. */}
      <div className="adtrk__filters">
        <div className="adtrk__seg-group" role="group" aria-label="Ads or ad sets">
          <button type="button" className={cx("adtrk__pill", level === "ad" && "is-on")} onClick={() => setLevel("ad")}>
            Ads
          </button>
          <button type="button" className={cx("adtrk__pill", level === "set" && "is-on")} onClick={() => setLevel("set")}>
            Ad sets
          </button>
        </div>
        <div className="adtrk__seg-group" role="group" aria-label="Date range">
          {TRACK_RANGES.map((r) => (
            <button key={r.key} type="button" className={cx("adtrk__pill", rangeKey === r.key && "is-on")} onClick={() => setRangeKey(r.key)}>
              {r.label}
            </button>
          ))}
        </div>
        <div className="adtrk__seg-group" role="group" aria-label="Funnel">
          {FUNNEL_PICKS.map((f) => (
            <button key={f.key} type="button" className={cx("adtrk__pill", funnelKey === f.key && "is-on")} onClick={() => setFunnelKey(f.key)}>
              {f.label}
            </button>
          ))}
        </div>
        <button
          type="button"
          className={cx("btn btn--ghost", liveOnly && "btn--on")}
          onClick={() => setLiveOnly((v) => !v)}
          title={level === "set" ? "Only ad sets with an ad switched on" : "Only ads switched on in Ads Manager"}
        >
          <Radio size={13} /> {liveOnly ? "Live only" : "Everything"}
        </button>
        <span className="adtrk__range">
          {dayShort(range.from)} – {dayShort(range.to)}
        </span>
      </div>

      {!list.length ? (
        <Empty>
          {term.trim()
            ? `No ${liveOnly ? "live " : ""}${unit} matches “${term.trim()}”.`
            : `No ${liveOnly ? "live " : ""}${unit}s${funnelKey !== "all" ? ` in the ${funnelKey} funnel` : ""}. ${liveOnly ? "Turn Live only off to see the rest." : ""}`}
        </Empty>
      ) : (
        <div className="adtrk__cols">
          {/* THE LIST, ranked by whichever figure is picked above it. */}
          <section className="panel adtrk__list" aria-label={level === "set" ? "Ad sets" : "Ads"}>
            <div className="adtrk__listhead">
              <span>
                {list.length} {liveOnly ? "live " : ""}
                {unit}
                {list.length === 1 ? "" : "s"}
              </span>
              <div className="adtrk__sorts" role="group" aria-label="Rank by">
                {SORTS.map((s) => (
                  <button key={s.key} type="button" className={cx("adtrk__sort", sortKey === s.key && "is-on")} onClick={() => setSortKey(s.key)}>
                    {s.label}
                  </button>
                ))}
              </div>
            </div>
            <div className="adtrk__rows">
              {list.map((r) => (
                <button key={r.key} type="button" className={cx("adtrk__row", sel?.key === r.key && "is-on")} onClick={() => pick(level, r.key)}>
                  <span className="adtrk__rowmain">
                    {level === "set" ? (
                      <>
                        <b>{r.set.number}</b>
                        <i>{setName(r.set)}</i>
                      </>
                    ) : (
                      <>
                        <b>{r.ad.number}</b>
                        <i>{r.set?.number || "—"}</i>
                        {r.ad.status !== "Active" && <em className="adtrk__off">off</em>}
                      </>
                    )}
                  </span>
                  <span className="adtrk__rowval">{sortValue(r)}</span>
                  <span className="adtrk__mini" aria-hidden="true">
                    {r.s.paid > 0 && <i className="adtrk__mini--paid" style={{ flexGrow: r.s.paid }} />}
                    {r.free > 0 && <i className="adtrk__mini--created" style={{ flexGrow: r.free }} />}
                  </span>
                  <span className="adtrk__rowsub">
                    {level === "set" && `${r.live.length} live of ${r.ads.length} ad${r.ads.length === 1 ? "" : "s"} · `}
                    {r.s.leads ? `${r.s.paid} paid · ${r.free} free · ${r.s.leads} opt-ins` : "no opt-ins in these dates"}
                  </span>
                </button>
              ))}
            </div>
          </section>

          {/* THE PICKED ONE: its figures and its days, with the creative (an ad)
              or the ads inside it (a set) beside them. */}
          {sel && (
            <section className="panel adtrk__detail" aria-label={`${sel.ad?.number || sel.set?.number} in detail`}>
              <div className="adtrk__head">
                {level === "set" ? (
                  <>
                    <b className="adtrk__title">
                      {sel.set.number} <span>{setName(sel.set)}</span>
                    </b>
                    <span className="adtrk__headsub">
                      {sel.set.type || "Ad set"} · {funnelOfSet(sel.set, data) ? `${funnelOfSet(sel.set, data)} funnel` : "in neither funnel"} ·{" "}
                      {sel.live.length} live of {sel.ads.length} ad{sel.ads.length === 1 ? "" : "s"}
                    </span>
                  </>
                ) : (
                  <>
                    <CodeRail name={sel.ad.adName || String(sel.ad.number)} size="sm" />
                    <span className="adtrk__headsub">
                      {sel.set ? (
                        <button type="button" className="adtrk__link" onClick={() => openSet(sel.set)} title="See this ad set's days">
                          {sel.set.number} · {setName(sel.set)}
                        </button>
                      ) : (
                        "no ad set"
                      )}{" "}
                      · {sel.ad.status === "Active" ? "live" : "switched off"}
                    </span>
                  </>
                )}
              </div>

              <div className="adtrk__body">
                <div className="adtrk__main">
                  <div className="adtrk__tiles">
                    <div className="adtrk__tile">
                      <span>Opt-ins</span>
                      <b>{sel.s.leads}</b>
                    </div>
                    <div className="adtrk__tile">
                      <span>
                        <i className="adtrk__key adtrk__key--paid" /> Paid leads
                      </span>
                      <b>
                        {sel.s.paid}
                        <small>{pct(sel.s.paid, sel.s.leads)}%</small>
                      </b>
                    </div>
                    <div className="adtrk__tile">
                      <span>
                        <i className="adtrk__key adtrk__key--created" /> Free leads
                      </span>
                      <b>
                        {sel.free}
                        <small>
                          {sel.s.failed} payment failed · {sel.s.created} order created
                        </small>
                      </b>
                    </div>
                    <div className="adtrk__tile">
                      <span>Best {weekly ? "week" : "day"}</span>
                      <b className="adtrk__tilesm">
                        {best ? colLabel(best, weekly) : "—"}
                        <small>{best ? `${best.paid} paid of ${best.leads}` : "no opt-ins yet"}</small>
                      </b>
                    </div>
                    <div className="adtrk__tile">
                      <span>Spend</span>
                      <b>
                        {money(sel.s.spend)}
                        <small>{sel.s.paid ? `${money(sel.s.spend / sel.s.paid)} a paid lead` : "no paid lead"}</small>
                      </b>
                    </div>
                  </div>

                  <div className="adtrk__charthead">
                    <b>Leads per {weekly ? "week" : "day"}</b>
                    <span className="adtrk__legend">
                      {SERIES.map((s) => (
                        <span key={s.key}>
                          <i className={`adtrk__swatch adtrk__swatch--${s.key}`} /> {s.label}
                        </span>
                      ))}
                    </span>
                    <button type="button" className="btn btn--quiet btn--sm" onClick={() => setAsTable((v) => !v)}>
                      {asTable ? <BarChart3 size={12} /> : <Table2 size={12} />} {asTable ? "Chart" : "Table"}
                    </button>
                  </div>

                  {asTable ? (
                    <div className="adtrk__tablewrap">
                      <table className="adtrk__table">
                        <thead>
                          <tr>
                            <th>{weekly ? "Week" : "Day"}</th>
                            <th>Paid leads</th>
                            <th>Free leads</th>
                            <th>Opt-ins</th>
                            <th>Spend</th>
                          </tr>
                        </thead>
                        <tbody>
                          {cols
                            .slice()
                            .reverse()
                            .map((c) => (
                              <tr key={c.from} className={cx(!c.leads && "is-nil")}>
                                <td>{colLabel(c, weekly)}</td>
                                <td>{c.paid}</td>
                                <td>{(c.created || 0) + (c.failed || 0)}</td>
                                <td>{c.leads}</td>
                                <td>{money(c.spend)}</td>
                              </tr>
                            ))}
                        </tbody>
                      </table>
                    </div>
                  ) : sel.s.leads ? (
                    <DailyChart cols={cols} weekly={weekly} />
                  ) : (
                    <Empty>
                      No opt-ins from {sel.ad?.number || sel.set?.number} between {dayShort(range.from)} and {dayShort(range.to)}.
                    </Empty>
                  )}
                </div>

                <aside className="adtrk__aside">
                  {level === "set" ? (
                    <div className="adtrk__setads">
                      <div className="adtrk__eyebrow">Ads in this set</div>
                      {setAds.map((r) => (
                        <button key={r.ad.id} type="button" className="adtrk__setad" onClick={() => openAd(r.ad)} title="See this ad's days and its creative">
                          <span>
                            <b>{r.ad.number}</b>
                            {r.ad.status !== "Active" && <em className="adtrk__off">off</em>}
                          </span>
                          <span className="adtrk__setadfig">
                            {r.s.paid} paid · {r.free} free
                          </span>
                          <span className="adtrk__mini" aria-hidden="true">
                            {r.s.paid > 0 && <i className="adtrk__mini--paid" style={{ flexGrow: r.s.paid }} />}
                            {r.free > 0 && <i className="adtrk__mini--created" style={{ flexGrow: r.free }} />}
                          </span>
                        </button>
                      ))}
                    </div>
                  ) : (
                    <Creative ad={sel.ad} fact={fact} metaOn={metaOn} onPlay={setPlaying} />
                  )}
                </aside>
              </div>
            </section>
          )}
        </div>
      )}
      {playing && <AdPreview ad={playing} onClose={() => setPlaying(null)} />}
    </div>
  );
}
