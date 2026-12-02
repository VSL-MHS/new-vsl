import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Flame, Scissors, Settings2, Skull, Snowflake, Trophy, Users, X } from "lucide-react";
import { MIN_STREAK, PERIODS, editorRanking, leadSources, tickerBoard } from "../lib/ticker.js";
import { boxColourOf } from "../lib/score.js";
import Score from "./score.jsx";
import { TICKER_DEFAULTS } from "../lib/model.js";
import { cx } from "./bits.jsx";

/* ==========================================================================
   TICKER STRIP

   A running band under the top bar, on every screen, split down the middle:
   what is winning on the left in green, what is losing on the right in red.

   The split is the point. Run as one stream the two lists were only told
   apart by a label that scrolled past — so whether a chip was good news
   depended on remembering which caption you last saw. Two lanes with their
   own grounds means the colour is the answer and nothing has to be read to
   get it. Each lane scrolls independently, so a short losers list is not
   padded out to match a long winners one.

   Everything about the band is a setting on the register rather than a
   constant in here: the speed, how many chips a lane holds, which figures a
   chip prints, which lanes run at all, and which window it opens on. It
   lives in data.settings.ticker, so it is the same band on the laptop and
   the phone.

   Three things it deliberately does NOT do:

   It does not scroll when the reader has asked for less motion. A band
   sliding permanently across the top of a working tool is a nuisance to
   anyone who finds movement hard to ignore, and prefers-reduced-motion is
   how they say so — the lanes stay still and wrap instead.

   It does not scroll when everything already fits.

   It does not keep moving while you are trying to read it. Hovering pauses.
   ========================================================================== */

const PCT = (n) => `${Math.round(n * 100)}%`;
const MONEY = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 });

/* Slow to fast, as multipliers on the scroll duration. Named rather than a
   free slider: the useful range is narrow, and a number nobody can picture
   ("1.35") is a worse control than a word they can. */
const PACES = [
  { key: 1.6, label: "Slowest" },
  { key: 1.3, label: "Slower" },
  { key: 1.05, label: "Normal" },
  { key: 0.85, label: "Faster" },
  { key: 0.7, label: "Fastest" },
];

const FIELDS = [
  { key: "figures", label: "Leads / opt-ins" },
  { key: "rate", label: "Lead rate" },
  { key: "value", label: "Revenue" },
];

/* A chip that opens its ad in Ads Data: a button to the keyboard and to a
   screen reader, a click to everyone else. The second copy a scrolling lane
   draws is taken out of the tab order, so each ad is one stop, not two. */
const openable = (open, tabIndex, label) =>
  open
    ? {
        role: "button",
        tabIndex: tabIndex ?? 0,
        title: label,
        onClick: open,
        onKeyDown: (e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            open();
          }
        },
      }
    : {};

function Chip({ entry, tone, rank, fields, onOpen, tabIndex }) {
  const { ad, leads, paid, rate, value, hot } = entry;
  const open = onOpen ? () => onOpen(ad.number) : null;
  return (
    <span className={cx("tick", `tick--${tone}`, open && "tick--open")} {...openable(open, tabIndex, `Open ${ad.number} in Ads Data`)}>
      <b className="tick__rank">{rank}</b>
      <b className="tick__ad">{ad.number}</b>
      {/* The same score as every page, so Top here means what Best means on a card. */}
      {entry.standing?.score != null && <Score v={entry.standing.verdict} />}
      {/* The same flame the board draws, on the strip that names the same
          ads. AD077 led this list with nothing to say it had paid every day
          for ten days running, which is the more useful half of why it is
          there at all. */}
      {tone === "good" && hot >= MIN_STREAK && (
        <span className="tick__hot" title={`A lead every day for ${hot} days running`}>
          <Flame size={9} />
          {hot}
        </span>
      )}
      {/* An ad that took nothing has no ratio and no rate to print, and 0/0
          0% reads as a measurement rather than an absence. Same words and
          same snowflake the cards use. */}
      {entry.silent ? (
        <span className="tick__none">
          no opt-ins
          {entry.spent > 0 && !entry.starved && <b className="tick__rate"> {MONEY.format(entry.spent)} spent</b>}
          {/* "never" beside an ad Meta barely served reads as a verdict on the
              creative, and at the top of the list that is exactly the wrong
              thing to say. The board names it; so does this. */}
          {entry.starved ? (
            <i
              className="tick__thin"
              title={`Meta served this one about ${Math.round(entry.spent || 0)} — less than a single opt-in costs here, so its zero says nothing about the ad`}
            >
              barely served
            </i>
          ) : (
            <i>
              <Snowflake size={9} />
              {entry.quiet === Infinity || entry.quiet == null ? "never" : entry.quiet}
            </i>
          )}
        </span>
      ) : (
        <>
          {fields.figures && (
            <span className="tick__fig">
              {paid}/{leads}
            </span>
          )}
          {/* What it was ranked on: its CPL in the window, or what it spent for no lead. */}
          {entry.cpl != null ? (
            <span className="tick__rate">{MONEY.format(entry.cpl)} CPL</span>
          ) : !paid && entry.spent > 0 ? (
            <span className="tick__rate">{MONEY.format(entry.spent)} spent</span>
          ) : (
            fields.rate && <span className="tick__rate">{PCT(rate)}</span>
          )}
          {fields.value && value > 0 && <span className="tick__val">{MONEY.format(value)}</span>}
        </>
      )}
    </span>
  );
}

/* An ad and how many leads came from it in the window. Nothing about whether
   that is good: this band only says where they came from. */
function SourceChip({ entry, rank, measure, onOpen, tabIndex }) {
  const main = entry[measure];
  const open = onOpen ? () => onOpen(entry.number) : null;
  const says = `${entry.number}: ${entry.leads} opt-in${entry.leads === 1 ? "" : "s"}, ${entry.paid} lead${entry.paid === 1 ? "" : "s"}`;
  return (
    <span
      className={cx("tick tick--src", open && "tick--open")}
      title={says}
      {...openable(open, tabIndex, `${says} — open in Ads Data`)}
    >
      <b className="tick__rank">{rank}</b>
      <b className="tick__ad">{entry.number}</b>
      <span className="tick__count">{main}</span>
      <span className="tick__unit">{measure === "paid" ? (main === 1 ? "lead" : "leads") : main === 1 ? "opt-in" : "opt-ins"}</span>
      {measure === "paid" ? (
        <span className="tick__of">of {entry.leads}</span>
      ) : (
        entry.paid > 0 && <span className="tick__of">{entry.paid} {entry.paid === 1 ? "lead" : "leads"}</span>
      )}
    </span>
  );
}

/* AN EDITOR, AND WHAT THEIR WORK IS WORTH.

   Not an ad, so nothing to open in Ads Data — the name is the subject here.
   The score comes off the same rollup the Creative page ranks on, which is
   spend-weighted, so a chip saying 66 is the 66 printed on that table.

   The creative count rides along because an editor's number is a claim about
   a body of work, and three creatives and thirty are not the same claim. */
function EditorChip({ group, rank }) {
  const says = `${group.label}: ${group.creatives} creative${group.creatives === 1 ? "" : "s"}, ${group.leads} lead${
    group.leads === 1 ? "" : "s"
  }${group.sales ? `, ${group.sales} sale${group.sales === 1 ? "" : "s"}` : ""}`;
  return (
    <span className="tick tick--editor" title={says}>
      <b className="tick__rank">{rank}</b>
      <b className="tick__who">{group.label}</b>
      {group.score != null && <b className="tick__escore" style={{ background: boxColourOf(group.score).fill }}>{group.score}</b>}
      <span className="tick__fig">
        {group.leads}/{group.optIns}
      </span>
      {group.sales > 0 && <span className="tick__val">{group.sales} sold</span>}
      <span className="tick__of">{group.creatives} made</span>
    </span>
  );
}

/* One running lane, whatever is in it.

   It takes a list of already-built nodes rather than one side's entries,
   which is what lets the same component be both halves of the split view
   AND the single full-width band with green and red running through it.
   The lane knows how to scroll; it does not know what it is scrolling. */
function Lane({ tone, items, pace, empty, label }) {
  const trackRef = useRef(null);
  const setRef = useRef(null);
  const [still, setStill] = useState(false);

  /* Motion only when there is something to reveal by moving.

     The Poor lane routinely holds two chips — 264px of them in a 567px
     track — and animating that slid the pair off to the left, showed an
     empty lane for most of the cycle, then snapped back. A ticker with
     nothing to scroll should simply sit there.

     Measured rather than counted, because it depends on the chips' rendered
     width: how many fields are switched on, how wide the lane is, whether
     the other lane is showing at all. */
  useLayoutEffect(() => {
    const track = trackRef.current;
    const set = setRef.current;
    if (!track || !set) return undefined;
    const measure = () => setStill(set.scrollWidth <= track.clientWidth);
    measure();
    if (typeof ResizeObserver === "undefined") return undefined;
    const ro = new ResizeObserver(measure);
    ro.observe(track);
    ro.observe(set);
    return () => ro.disconnect();
  }, [items]);

  const seconds = Math.max(14, items.length * 5) * pace;
  const copy = (suffix) =>
    items.map((node) => React.cloneElement(node, { key: `${node.key}${suffix}`, ...(suffix === "b" ? { tabIndex: -1 } : {}) }));

  return (
    <div className={cx("lane", `lane--${tone}`, still && "lane--still")}>
      {label}
      {items.length === 0 ? (
        <p className="lane__quiet">{empty}</p>
      ) : (
        <div className="lane__track" ref={trackRef} style={{ "--tick-seconds": `${seconds}s` }}>
          {/* Twice, so the tail of the first copy is followed seamlessly by
              the head of the second as the run translates by half its width.
              The duplicate is hidden from screen readers, and dropped
              entirely when the lane is standing still. */}
          <div className="lane__run">
            <span className="lane__set" ref={setRef}>
              {copy("a")}
            </span>
            {!still && (
              <span className="lane__set" aria-hidden="true">
                {copy("b")}
              </span>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

const Title = ({ tone, icon, text }) => (
  <span className={cx("lane__title", `lane__title--${tone}`)}>
    {icon}
    {text}
  </span>
);

function Panel({ settings, onChange, onClose }) {
  const ref = useRef(null);

  // Click-away and Escape, because a panel that can only be closed by the
  // button that opened it is a panel you close by reloading the page.
  useEffect(() => {
    const away = (e) => {
      if (ref.current && !ref.current.contains(e.composedPath?.()[0] ?? e.target)) onClose();
    };
    const key = (e) => e.key === "Escape" && onClose();
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("mousedown", away);
      document.removeEventListener("keydown", key);
    };
  }, [onClose]);

  const set = (patch) => onChange({ ...settings, ...patch });
  const lanes = settings.lanes;
  const fields = settings.fields;
  const sources = settings.show === "sources";
  /* Which rows the panel offers depends on what the band is showing. Top
     and Poor is the only mode with two sides, so it is the only one with a
     layout and side switches; the editor chips carry their own figures. */
  const ranked = settings.show === "rank";
  const onAds = ranked || settings.show === "streaks";

  return (
    <div className="tpanel" ref={ref}>
      <div className="tpanel__head">
        <b>Ticker</b>
        <button type="button" className="tpanel__x" onClick={onClose} aria-label="Close">
          <X size={13} />
        </button>
      </div>

      <div className="tpanel__row">
        <span className="tpanel__label">The band shows</span>
        <div className="tpanel__opts tpanel__opts--wrap">
          {[
            ["rank", "Top & poor ads"],
            ["sources", "Where leads came from"],
            ["editors", "Best editors"],
            ["streaks", "Hot streaks"],
          ].map(([key, label]) => (
            <button
              key={key}
              type="button"
              className={cx("tpanel__opt", settings.show === key && "tpanel__opt--on")}
              onClick={() => set({ show: key })}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {sources && (
        <div className="tpanel__row">
          <span className="tpanel__label">Count</span>
          <div className="tpanel__opts">
            {[
              ["paid", "Leads"],
              ["leads", "Opt-ins"],
            ].map(([key, label]) => (
              <button
                key={key}
                type="button"
                className={cx("tpanel__opt", settings.sourceMeasure === key && "tpanel__opt--on")}
                onClick={() => set({ sourceMeasure: key })}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      )}

      {ranked && (
      <div className="tpanel__row">
        <span className="tpanel__label">Layout</span>
        <div className="tpanel__opts">
          {[
            ["split", "Split view"],
            ["single", "One band"],
          ].map(([key, label]) => (
            <button
              key={key}
              type="button"
              className={cx("tpanel__opt", settings.layout === key && "tpanel__opt--on")}
              onClick={() => set({ layout: key })}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      )}

      <div className="tpanel__row">
        <span className="tpanel__label">Speed</span>
        <div className="tpanel__opts">
          {PACES.map((p) => (
            <button
              key={p.key}
              type="button"
              className={cx("tpanel__opt", settings.pace === p.key && "tpanel__opt--on")}
              onClick={() => set({ pace: p.key })}
            >
              {p.label}
            </button>
          ))}
        </div>
      </div>

      {onAds && (
      <>
      <div className="tpanel__row">
        <span className="tpanel__label">{ranked ? "Ads per side" : "Ads shown"}</span>
        <div className="tpanel__opts">
          {[3, 5, 10].map((n) => (
            <button
              key={n}
              type="button"
              className={cx("tpanel__opt", settings.count === n && "tpanel__opt--on")}
              onClick={() => set({ count: n })}
            >
              {n}
            </button>
          ))}
        </div>
      </div>

      {/* A streak band has one colour and no sides to switch off. */}
      {ranked && (
      <div className="tpanel__row">
        <span className="tpanel__label">Show</span>
        <div className="tpanel__opts tpanel__opts--wrap">
          <label className="tpanel__check">
            <input
              type="checkbox"
              checked={lanes.best}
              onChange={(e) => set({ lanes: { ...lanes, best: e.target.checked } })}
            />
            Green side
          </label>
          <label className="tpanel__check">
            <input
              type="checkbox"
              checked={lanes.poor}
              onChange={(e) => set({ lanes: { ...lanes, poor: e.target.checked } })}
            />
            Red side
          </label>
        </div>
      </div>
      )}

      <div className="tpanel__row">
        <span className="tpanel__label">On each chip</span>
        <div className="tpanel__opts tpanel__opts--wrap">
          {FIELDS.map((f) => (
            <label key={f.key} className="tpanel__check">
              <input
                type="checkbox"
                checked={!!fields[f.key]}
                onChange={(e) => set({ fields: { ...fields, [f.key]: e.target.checked } })}
              />
              {f.label}
            </label>
          ))}
        </div>
      </div>
      </>
      )}

      <div className="tpanel__foot">
        <button type="button" className="tpanel__reset" onClick={() => onChange({ ...TICKER_DEFAULTS })}>
          Reset
        </button>
        <button type="button" className="tpanel__reset" onClick={() => set({ on: false })}>
          Hide the band
        </button>
      </div>
    </div>
  );
}

/* `server` (rebuild phase 3): the band worked out on the server (figures.js tickerFigures) —
   given, the rows are not read here. */
export default function Ticker({ data, rows, spendRows, update, onOpenAd, server = null }) {
  const settings = { ...TICKER_DEFAULTS, ...(data?.settings?.ticker || {}) };
  const [open, setOpen] = useState(false);

  /* The window sticks.

     It was session state on the theory that it is a glance rather than a
     preference, and the panel carried a separate "Opens on" default beside
     it. Both halves of that were wrong: someone who works in the 7-day view
     went back to Today on every refresh, and two controls for one thing is
     one control too many. The buttons on the bar ARE the setting now, and
     the panel row that duplicated them is gone. */
  const period = settings.period;
  const show = settings.show;
  const sources = show === "sources";
  const editors = show === "editors";
  const streaks = show === "streaks";
  const onAds = !sources && !editors;
  const measure = settings.sourceMeasure === "leads" ? "leads" : "paid";
  /* Only the one the band is showing is worked out. The editor rollup is the
     heaviest of the three — it builds every creative row to get there — so it
     must not run for a reader who never picks it. */
  const board = useMemo(
    () => (server ? (onAds ? server.board : null) : data && onAds ? tickerBoard(rows, data, { period, top: settings.count, spendRows }) : null),
    [server, data, rows, spendRows, period, settings.count, onAds]
  );
  const origin = useMemo(
    () => (server ? (sources ? server.origin : null) : data && sources ? leadSources(rows, data, { period, measure }) : null),
    [server, data, rows, period, measure, sources]
  );
  const made = useMemo(
    () => (server ? (editors ? server.made : null) : data && editors ? editorRanking(rows, spendRows, data, { period, top: settings.count }) : null),
    [server, data, rows, spendRows, period, settings.count, editors]
  );

  const save = (next) =>
    update((prev) => ({ ...prev, settings: { ...prev.settings, ticker: next } }));

  if ((!board && !origin && !made) || !settings.on) return null;

  const totals = (board || origin || made).totals;
  // Only Top and Poor has two sides to split.
  const single = !board || streaks || settings.layout === "single";
  const chipsOf = (entries, tone) =>
    entries.map((e, i) => (
      <Chip key={`${tone}-${e.ad.id}`} entry={e} tone={tone} rank={i + 1} fields={settings.fields} onOpen={onOpenAd} />
    ));
  const quiet =
    totals.leads === 0 ? "No opt-ins in this window." : "Nothing has paid or fallen behind enough to rank yet.";

  return (
    <div className={cx("tickerbar", single && "tickerbar--single")}>
      <div className="tickerbar__periods" role="group" aria-label="Ticker period">
        {PERIODS.map((p) => (
          <button
            key={p.key}
            type="button"
            title={p.title}
            className={cx("tickerbar__period", period === p.key && "tickerbar__period--on")}
            onClick={() => save({ ...settings, period: p.key })}
          >
            {p.label}
          </button>
        ))}
      </div>

      <div className={cx("tickerbar__lanes", single && "tickerbar__lanes--single")}>
        {sources ? (
          <Lane
            tone="plain"
            items={[
              <Title key="t-src" tone="src" icon={<Users size={11} />} text={measure === "paid" ? "Leads from" : "Opt-ins from"} />,
              ...origin.list.map((e, i) => (
                <SourceChip key={`src-${e.number}`} entry={e} rank={i + 1} measure={measure} onOpen={onOpenAd} />
              )),
              ...(origin.untraced[measure] > 0
                ? [
                    <span key="untraced" className="tick tick--untraced" title={`${measure === "paid" ? "Leads" : "Opt-ins"} whose link carried no ad number`}>
                      {origin.untraced[measure]} with no ad number
                    </span>,
                  ]
                : []),
            ]}
            pace={settings.pace}
            empty={measure === "paid" ? "No leads in this window." : "No opt-ins in this window."}
          />
        ) : editors ? (
          <Lane
            tone="plain"
            items={[
              /* SAID TO BE EVERY AD. The Creative page can be filtered to
                 live ads only, and when it is, its scores are not these: on
                 the fortnight to 7 October it read Rahul B 69 on four
                 creatives where this reads 68 on five, the fifth being one
                 that ran and has since been switched off. Both are right
                 about different sets of ads, which is only confusing while
                 the band declines to say which set it means. */
              <Title key="t-ed" tone="made" icon={<Scissors size={11} />} text="Best editors · all ads" />,
              ...made.list.map((g, i) => <EditorChip key={`ed-${g.value}`} group={g} rank={i + 1} />),
              /* NAMED, NOT COUNTED — see NAMED, NOT JUST COUNTED in lib/ticker.js.
                 "4 more too thin to rank" withheld the only part of itself
                 anybody could act on. Leaving them out entirely would have the
                 band quietly disagree with a page that lists them. */
              ...made.thin.map((g) => (
                <span
                  key={`thin-${g.label}`}
                  className="tick tick--thin"
                  title={`${g.label}: ${g.creatives} creative${g.creatives === 1 ? "" : "s"} and ${g.leads} lead${
                    g.leads === 1 ? "" : "s"
                  } — too little to read a number off`}
                >
                  {g.label}
                  <i>too thin</i>
                </span>
              )),
            ]}
            pace={settings.pace}
            empty={made.named === 0 ? "No creative has an editor named yet." : "No editor has enough work to read yet."}
          />
        ) : streaks ? (
          <Lane
            tone="plain"
            items={[
              <Title key="t-hot" tone="hot" icon={<Flame size={11} />} text="On a streak" />,
              ...board.streaks.map((e, i) => (
                <Chip key={`hot-${e.ad.id}`} entry={e} tone="good" rank={i + 1} fields={settings.fields} onOpen={onOpenAd} />
              )),
            ]}
            pace={settings.pace}
            empty={`Nothing has paid ${MIN_STREAK} days running.`}
          />
        ) : single ? (
          /* One band the full width, both colours running through it. The
             titles ride along inside the scroll rather than sitting pinned
             at the left, so nothing is spent on a fixed label — which is
             what buys a single band its extra width in the first place. */
          <Lane
            tone="plain"
            items={[
              ...(settings.lanes.best && board.best.length
                ? [<Title key="t-best" tone="good" icon={<Trophy size={11} />} text="Top" />, ...chipsOf(board.best, "good")]
                : []),
              ...(settings.lanes.poor && board.poor.length
                ? [<Title key="t-poor" tone="bad" icon={<Skull size={11} />} text="Poor" />, ...chipsOf(board.poor, "bad")]
                : []),
            ]}
            pace={settings.pace}
            empty={quiet}
          />
        ) : (
          <>
            {settings.lanes.best && (
              <Lane
                tone="good"
                label={<Title tone="good" icon={<Trophy size={11} />} text="Top" />}
                items={chipsOf(board.best, "good")}
                pace={settings.pace}
                /* Never a blank lane. An empty one reads as broken, and the
                   reason it is empty is itself worth knowing — no leads in
                   the window is a different thing from no leads at all. */
                empty={totals.leads === 0 ? "No opt-ins in this window." : "Nothing has paid enough to rank yet."}
              />
            )}
            {settings.lanes.poor && (
              <Lane
                tone="bad"
                label={<Title tone="bad" icon={<Skull size={11} />} text="Poor" />}
                items={chipsOf(board.poor, "bad")}
                pace={settings.pace}
                empty={totals.leads === 0 ? "No opt-ins in this window." : "Nothing is far enough behind to flag."}
              />
            )}
          </>
        )}
      </div>

      <span className="tickerbar__count">
        {totals.paid}/{totals.leads} leads
      </span>

      <div className="tickerbar__gear">
        <button
          type="button"
          className={cx("tickerbar__gearbtn", open && "tickerbar__gearbtn--on")}
          onClick={() => setOpen((v) => !v)}
          title="Ticker settings"
          aria-expanded={open}
        >
          <Settings2 size={13} />
        </button>
        {open && <Panel settings={settings} onChange={save} onClose={() => setOpen(false)} />}
      </div>
    </div>
  );
}
