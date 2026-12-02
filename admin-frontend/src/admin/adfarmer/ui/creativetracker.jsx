import PageInfo from "./pageinfo.jsx";
import React, { useEffect, useMemo, useState } from "react";
import { ArrowRight, CornerDownRight, Search } from "lucide-react";
import { normaliseNumber, trackCreative } from "../lib/track.js";
import { setLabel } from "../lib/model.js";
import { todayIso } from "../lib/daterange.js";
import { makeIgnore } from "../lib/ignored.js";
import { wholeHistory } from "../lib/lifetime.js";
import AdPanel from "./adpanel.jsx";
import AdPreview from "./adpreview.jsx";
import { CodeRail, Empty, cx } from "./bits.jsx";

const money = (n) => `₹${Math.round(n || 0).toLocaleString("en-IN")}`;
const dayOf = (iso) =>
  iso ? new Date(`${iso}T00:00:00`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "2-digit" }) : "date unknown";

const looksLikeNumber = (q) => /^\s*(ad)?[\s-]*\d+\s*$/i.test(q);

/* THE CREATIVE TRACKER, AS A PAGE.

   One search box — an ad number or a piece of its name — and nothing else.
   What comes back is the creative's whole journey (every ad it became, the ad set
   each sits in, what that set is, and what each hop was), and beside it, fixed in
   place while the page scrolls, the ad itself playing and the same figures card the
   Insights page shows. Pressing any ad in the journey puts that ad in the panel.
   Reads the register as it is; changes nothing. */
/* `server` / `onQuery` (rebuild phase 3): the native page is told which creative and which ad
   panel are wanted (onQuery) and hands back { track: { number, result }, panel: { number, read,
   streak } } from the server — given, the rows are not read here. */
export default function CreativeTrackerPage({ data, assign, ladder, adFacts, leadRows, spendRows, metaOn, onOpenAd, server = null, onQuery = null }) {
  const [q, setQ] = useState("");
  const [chosen, setChosen] = useState(null); // ad number picked from name matches
  const [shown, setShown] = useState(null); // ad number in the side panel
  const [playing, setPlaying] = useState(null);
  const today = todayIso();

  const whole = useMemo(() => wholeHistory(leadRows, spendRows, data, makeIgnore(data)), [leadRows, spendRows, data]);

  // Name search: a number goes straight through, words list the ads that match.
  const matches = useMemo(() => {
    const text = q.trim();
    if (!text || looksLikeNumber(text)) return [];
    const want = text.toLowerCase();
    return (data?.ads || [])
      .filter((a) => String(a.adName || "").toLowerCase().includes(want) || String(a.number || "").toLowerCase().includes(want))
      .slice(0, 12);
  }, [q, data]);

  const target = looksLikeNumber(q) ? normaliseNumber(q) : chosen || (matches.length === 1 ? String(matches[0].number) : "");
  const result = useMemo(
    () => (!target ? { state: "empty" } : server ? (server.track?.number === target ? server.track.result : { state: "empty" }) : trackCreative(target, { data, assign, ladder, adFacts, whole })),
    [server, target, data, assign, ladder, adFacts, whole]
  );

  // The panel follows the search; pressing an ad in the journey overrides it.
  useEffect(() => {
    setShown(result.state === "ok" ? result.number : null);
  }, [result.state, result.number]);

  useEffect(() => { onQuery?.({ target, shown }); }, [onQuery, target, shown]);
  const panelRead = server && server.panel?.number && shown && server.panel.number === String(shown).toUpperCase() ? server.panel : null;
  const panelAd = shown ? (data?.ads || []).find((a) => String(a.number).toUpperCase() === String(shown).toUpperCase()) : null;
  const fmt = (v) => money(v);

  return (
    <div className={cx("trkpage", panelAd && "has-panel")}>
      <div className="trkpage__main">
        <div className="trk__top">
        <PageInfo page="tracker" />
        <label className="trk__find">
          <Search size={15} />
          <input
            className="input input--code"
            autoFocus
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setChosen(null);
            }}
            placeholder="Search an ad number or name — AD109, or part of its name"
          />
        </label>
        </div>

        {!q.trim() && (
          <Empty>
            Type an ad number or name to follow its creative: the ad it started as, every copy made from it, and the ad set each one
            went into.
          </Empty>
        )}

        {!!matches.length && matches.length > 1 && !chosen && (
          <div className="trk__picks">
            <span>{matches.length} ads match — pick one:</span>
            {matches.map((a) => (
              <button key={a.id} type="button" className="trk__pick" onClick={() => setChosen(String(a.number))}>
                <b>{a.number}</b> <i>{a.adName}</i>
              </button>
            ))}
          </div>
        )}
        {q.trim() && !looksLikeNumber(q) && !matches.length && <Empty>No ad matches “{q.trim()}”.</Empty>}
        {result.state === "missing" && <Empty>No ad numbered {result.number} in the register.</Empty>}

        {result.state === "ok" && (
          <>
            <div className="trk__head">
              <b>{result.number}</b>
              <span>
                {result.ads} ad{result.ads === 1 ? "" : "s"} · {result.sets} ad set{result.sets === 1 ? "" : "s"} · {result.live} live ·{" "}
                {money(result.spend)} spent · {result.sales} sale{result.sales === 1 ? "" : "s"}
              </span>
            </div>

            <div className="trk__route" aria-label="Route">
              {result.nodes.map((n, i) => (
                <React.Fragment key={n.ad.id}>
                  {i > 0 && <ArrowRight size={14} className="trk__arrow" />}
                  <button
                    type="button"
                    className={cx("trk__stop", `trk__stop--${n.role || "off"}`, String(shown) === String(n.ad.number) && "is-me", n.live && "is-live")}
                    onClick={() => setShown(String(n.ad.number))}
                  >
                    <b>{n.ad.number}</b>
                    <i>
                      {n.set?.number || "no set"} · {n.laneLabel}
                    </i>
                  </button>
                </React.Fragment>
              ))}
            </div>

            <div className="trk__tree">
              {result.nodes.map((n) => (
                <div
                  key={n.ad.id}
                  className={cx("trk__node", String(shown) === String(n.ad.number) && "is-me")}
                  style={{ marginLeft: Math.min(n.depth, 6) * 22, "--d": n.depth }}
                >
                  {n.from && (
                    <div className="trk__how">
                      <CornerDownRight size={13} /> from {n.from.number} — {n.how}
                    </div>
                  )}
                  <button type="button" className="trk__row" onClick={() => setShown(String(n.ad.number))}>
                    <span className="trk__num">{n.ad.number}</span>
                    <CodeRail name={n.ad.adName} size="sm" />
                    <span className={cx("trk__lane", `trk__lane--${n.role || "off"}`)}>{n.laneLabel}</span>
                    <span className="trk__set" title={n.campaign ? `${n.campaign.number || ""} ${n.campaign.name || ""}` : ""}>
                      {n.set ? setLabel(n.set) : "not in an ad set"}
                    </span>
                    <span className={cx("trk__live", n.live && "is-on")}>{n.status || "no status"}</span>
                    <span className="trk__meta">
                      made {dayOf(n.created)} · {money(n.spend)} · {n.leads} lead{n.leads === 1 ? "" : "s"} · {n.sales} sale
                      {n.sales === 1 ? "" : "s"}
                    </span>
                  </button>
                </div>
              ))}
            </div>
          </>
        )}
      </div>

      {panelAd && (
        <aside className="trkpage__side">
          <AdPanel
            ad={panelAd}
            data={data}
            leadRows={leadRows}
            spendRows={spendRows}
            adFacts={adFacts}
            days={14}
            today={today}
            fmt={fmt}
            metaOn={metaOn}
            onOpenAd={onOpenAd}
            onPlay={setPlaying}
            onClose={() => setShown(null)}
            read={panelRead?.read || null}
            streak={panelRead?.streak || null}
          />
        </aside>
      )}

      {playing && <AdPreview ad={playing} onClose={() => setPlaying(null)} />}
    </div>
  );
}
