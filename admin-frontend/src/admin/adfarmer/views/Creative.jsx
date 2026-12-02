import Select from '../../Select.jsx'
import React, { useMemo, useState } from "react";
import { ArrowDown, ArrowUp, ChevronRight, Info, LayoutGrid, Pencil, Play, Scissors, Search, Users } from "lucide-react";
import { aggregate, filterByDate } from "../lib/leads.js";
import { aggregateSpend, filterSpendByDate } from "../lib/spend.js";
import { makeIgnore } from "../lib/ignored.js";
import { adVerdict, wholeHistory } from "../lib/lifetime.js";
import { GROUPS, creativeMatches, creativeRows, families, groupCreatives, hasCreative, knownValues, thinness, valueOn } from "../lib/creative.js";
import { KIND_SEGMENTS, PLAIN_KIND, fillCreative, fillMany, kindLabel, setLabel } from "../lib/model.js";
import PickOrAdd from "../ui/pickoradd.jsx";
import { bandOf, metricOf } from "../lib/metrics.js";
import { buildPresets, todayIso } from "../lib/daterange.js";
import { CodeRail, Empty, StatusChip, cx, useLocalPick, useLocalRange, useLocalToggle } from "../ui/bits.jsx";
import Score from "../ui/score.jsx";
import { boxColourOf } from "../lib/score.js";
import ScoreGuide from "../ui/scoreguide.jsx";
import PageInfo from "../ui/pageinfo.jsx";
import SpanPicker from "../ui/spanpicker.jsx";
import CreativeCodes from "./CreativeCodes.jsx";
import CreativeGrid from "../ui/creativegrid.jsx";
import AdPreview from "../ui/adpreview.jsx";
import { roasFrom, ROAS_OK } from "../lib/roas.js";

/* ==========================================================================
   CREATIVE — who made it, and how it did

   This page replaces a spreadsheet. The spreadsheet listed every video with
   the editor who cut it, the agency that briefed it and what sort of thing
   it was; then five performance columns typed in beside them from Ads
   Manager by hand. A second sheet added those columns up by editor and by
   agency, also by hand, also every week.

   Half of that was never anybody's work: the register already knows what
   each ad spent, how many stopped to watch, how many stayed, how many
   bought and what came back. The only part a system cannot know is who made
   it — so that part is asked for once, in the Builder, and this page is the
   other half, worked out.

   TWO TABLES, BECAUSE THERE ARE TWO QUESTIONS. The scoreboard adds up by
   whichever dimension is chosen — the editors, the agencies, the personas,
   the angles. The table under it is the creatives themselves. The first is
   what you read to decide who to brief next week; the second is what you
   read to find out why.

   COUNTED BY CREATIVE AND NOT BY AD. One cut of film becomes three ads the
   moment it is promoted into a winner set and buried into a graveyard, and
   an editor who made one video would otherwise appear to have made three
   and to have spent three times the money. See families in lib/creative.js.
   ========================================================================== */

export const nil = (v) => cx("num", !v && "num--nil");

export const HOOK = metricOf("hook");
export const HOLD = metricOf("hold");

/* Unknown sorts last whichever way the column points. A creative with no
   score yet is not the worst one; it is the one nobody can judge, and
   putting it at the bottom of "worst first" would be an accusation. */
export function byMeasure(list, read, direction) {
  return [...list].sort((a, b) => {
    const av = read(a);
    const bv = read(b);
    const aKnown = av != null && Number.isFinite(av);
    const bKnown = bv != null && Number.isFinite(bv);
    if (!aKnown && !bKnown) return 0;
    if (!aKnown) return 1;
    if (!bKnown) return -1;
    return direction === "desc" ? bv - av : av - bv;
  });
}

/* A rate with its band, or a dash. Null is not nought: an ad whose video
   counts predate the sync has an unknown hook rate, and colouring that red
   is how a screen loses an argument it should have won. */
/* The published bands, as written — see HOOK AND HOLD ARE MEASURED ON THE
   SCROLL STOPPING in lib/metrics.js. Not a second set of thresholds: two
   screens that disagree about what a good hook rate is are worse than
   either of them alone. */
const TONE = { good: "num--good", watch: "num--watch", bad: "num--bad", none: "num--nil" };

export function Rate({ value, metric, label }) {
  const band = bandOf(metric, value);
  return (
    <td data-label={label} className={cx("num", TONE[band.key] || "num--nil")}>
      {value == null ? "—" : `${value.toFixed(0)}%`}
    </td>
  );
}

/* THE REVIEW WINDOW, WHICH THE TRACKER KEPT BY HAND.

   The spreadsheet had a "due week" column, typed in and then kept in step
   with reality by typing. It is not a fact anybody should be maintaining:
   an ad went live the first day Meta spent on it, and Meta says so. An ad
   with no spend against it has not run yet, which is a different thing
   from a creative that failed. */
export function Review({ review, published }) {
  if (!published) {
    return (
      <td
        data-label="Live from"
        className="cell--quiet"
        title="Meta has recorded no spend on this ad, so it has not been delivered yet."
      >
        not live yet
      </td>
    );
  }
  return (
    <td data-label="Live from" title={review.label}>
      <span className="mono-dim">{published}</span>
      <span className={cx("creview", review.state !== "waiting" && "creview--ready")}>
        {review.state === "waiting" ? `${review.left}d to go` : "judged"}
      </span>
    </td>
  );
}

/* ==========================================================================
   THE SCOREBOARD — a dimension, added up
   ========================================================================== */

export const MEASURES = [
  { key: "score", label: "Score", group: (g) => g.score, work: (r) => r.standing?.score },
  { key: "roas", label: "ROAS", group: (g) => g.roas, work: (r) => r.life?.roas },
  { key: "sales", label: "Sales", group: (g) => g.sales, work: (r) => r.leads?.converted },
  { key: "leads", label: "Leads", group: (g) => g.leads, work: (r) => r.leads?.paid },
  /* Cheaper is better, so the sign is turned over rather than the column
     being the one that reads backwards from the rest. */
  { key: "cpl", label: "CPL", group: (g) => (g.cpl == null ? null : -g.cpl), work: (r) => (r.cost?.cpl == null ? null : -r.cost.cpl) },
  { key: "hook", label: "Hook", group: (g) => g.hook, work: (r) => r.hook },
  { key: "hold", label: "Hold", group: (g) => g.hold, work: (r) => r.hold },
  { key: "spend", label: "Spend", group: (g) => g.spend, work: (r) => r.cost?.spend },
];

export const measureOf = (key) => MEASURES.find((m) => m.key === key) || MEASURES[0];

export function Scoreboard({ groups, label, fmt, picked, onPick }) {
  return (
    <div className="ledger scroll-x" style={{ marginBottom: 22 }}>
      <table className="sheet sheet--perf sheet--cards sheet--metrics sheet--creative sheet--board">
        <thead>
          <tr>
            <th>{label}</th>
            <th className="num" title="Pieces of work, not ads: a creative copied into a winner set is still one creative.">
              Made
            </th>
            <th className="num" title="Ads running now. More than Made wherever a creative was copied into another set.">
              Live
            </th>
            <th className="num">Spend</th>
            <th className="num">Hook</th>
            <th className="num">Hold</th>
            <th className="num">Opt-in</th>
            <th className="num">Leads</th>
            <th className="num">CPL</th>
            <th className="num">Sales</th>
            <th className="num" title="Of the leads this work brought, the share that bought the programme.">
              Per lead
            </th>
            <th className="num">ROAS</th>
            <th className="num" title="The mean of the scores of the ads here that have earned one. Not moved by the dates above.">
              Score
            </th>
          </tr>
        </thead>
        <tbody>
          {groups.length === 0 && (
            <tr>
              <td colSpan={13}>
                <Empty>Nothing to add up yet.</Empty>
              </td>
            </tr>
          )}
          {groups.map((g) => {
            const thin = thinness(g);
            const on = picked === g.value;
            return (
              <tr key={g.value || "__none"} className={cx("crow", on && "crow--on")}>
                <td className="cell--name">
                  <button
                    type="button"
                    className="cgroup"
                    aria-pressed={on}
                    onClick={() => onPick(on ? null : g.value)}
                    title={on ? "Show every creative again" : `Show only ${g.label}`}
                  >
                    {g.said ? <b>{g.label}</b> : <span className="cell--quiet">Not said</span>}
                  </button>
                  {/* A figure that cannot carry an argument says so here,
                      rather than sitting in a ranking dressed as proof. */}
                  {thin && <span className="cthin">{thin}</span>}
                </td>
                <td data-label="Made" className="num">
                  {g.creatives}
                </td>
                <td data-label="Live" className={nil(g.live)}>
                  {g.live || 0}
                </td>
                <td data-label="Spend" className={nil(g.spend)}>
                  {g.spend ? fmt.format(g.spend) : "—"}
                </td>
                <Rate value={g.hook} metric={HOOK} label="Hook" />
                <Rate value={g.hold} metric={HOLD} label="Hold" />
                <td data-label="Opt-in" className={cx("num", g.optIns ? "num--lead" : "num--nil")}>
                  {g.optIns || 0}
                </td>
                <td data-label="Leads" className={cx("num", g.leads ? "num--good" : "num--nil")}>
                  {g.leads || 0}
                </td>
                <td data-label="CPL" className={nil(g.cpl)}>
                  {g.cpl == null ? "—" : fmt.format(g.cpl)}
                </td>
                <td data-label="Sales" className={cx("num", !g.sales && "num--nil")}>
                  {g.sales ? <span className="salepill">{g.sales}</span> : 0}
                </td>
                <td data-label="Per lead" className={nil(g.salesPerLead)}>
                  {g.salesPerLead == null ? "—" : `${g.salesPerLead.toFixed(1)}%`}
                </td>
                <td
                  data-label="ROAS"
                  className={cx("num", g.roas == null ? "num--nil" : g.roas >= ROAS_OK ? "num--good" : "num--bad")}
                >
                  {g.roas == null ? "—" : g.roas.toFixed(2)}
                </td>
                <td
                  data-label="Score"
                  className={nil(g.score)}
                  title={
                    g.score == null
                      ? "None of these ads has enough evidence for a score yet."
                      : `the mean of ${g.scoredAds} scored ad${g.scoredAds === 1 ? "" : "s"}, weighted by what each one spent`
                  }
                >
                  {/* Painted rather than printed: a column of bare numbers has
                      to be read one at a time, and the whole point of a rollup
                      is the shape of the column. See THE ROLLUP'S OWN BOX. */}
                  {g.score == null ? (
                    "—"
                  ) : (
                    <b className="cscorebox" style={{ background: boxColourOf(g.score).fill }}>
                      {g.score}
                    </b>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/* ==========================================================================
   FILLING IT IN, AN AD AT A TIME

   A hundred and seventy ads are already running and nothing in the register
   says who made them. The ad form will take all of it, one modal at a time,
   and nobody is going to open a hundred and seventy modals.

   So the same list, in writing mode: the number somebody says out loud, who
   cut it, and the three codes the ad was always supposed to carry. Five
   fields across, one row per piece of film, no save button — a change is
   written where you leave the box.

   ONE ROW IS THE WHOLE FAMILY. A creative promoted into a winner set is two
   or three ads, and the editor who cut it cut all of them; typing the name
   three times would be the spreadsheet again. An ad that already says
   something different for itself keeps saying it — see fillCreative.

   THE NAME IS NEVER TOUCHED. The persona, the angle and the format are
   segments of an ad's name when the Builder issues the number; for an ad
   that is already running the name is a string living in Meta that every
   spend row joins on. These are recorded beside it, and the panel says so.
   ========================================================================== */

const CODES = [
  { key: "persona", label: "Persona", list: "personas", none: "No persona" },
  { key: "concept", label: "Angle", list: "concepts", none: "No angle" },
  { key: "format", label: "Format", list: "formats", none: "No format" },
];

/* Typed into for as long as somebody is typing, and written where they leave
   it. The register is debounced anyway, but a keystroke that re-sorts a
   hundred and ten rows underneath the cursor is its own kind of wrong. */
function Say({ value, onCommit, ...rest }) {
  const [text, setText] = React.useState(value || "");
  const seen = React.useRef(value || "");
  if ((value || "") !== seen.current) {
    seen.current = value || "";
    if ((value || "") !== text) setText(value || "");
  }
  const commit = () => {
    const next = text.trim();
    if (next !== (value || "")) onCommit(next);
  };
  /* Written while typing, not only on leaving the box: a refresh (or a closed tab) while
     the cursor was still in the field used to throw the typed text away, because it was
     only ever committed on blur. Half a second after the last keystroke it goes. */
  React.useEffect(() => {
    const next = text.trim();
    if (next === (value || "")) return undefined;
    const t = setTimeout(() => onCommit(next), 500);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text]);
  return (
    <input
      {...rest}
      value={text}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur();
        if (e.key === "Escape") setText(value || "");
      }}
    />
  );
}

function FillRow({ row, data, update, picked, onPick }) {
  const ad = row.ad;
  const put = (patch) => update((prev) => fillCreative(prev, ad.id, patch));
  const said = (key) => (CODES.some((c) => c.key === key) ? ad[key] || "" : row.meta?.[key] || "");

  return (
    <tr className={picked ? "is-picked" : undefined}>
      <td className="cell--name">
        <label className="fillpick">
          <input
            type="checkbox"
            checked={picked}
            onChange={(e) => onPick(ad.id, e.target.checked)}
            aria-label={`Select ${ad.number}`}
          />
        </label>
        <CodeRail name={ad.adName} size="sm" />
        <span className="cwork__under">
          {row.copies > 0 && (
            <span>
              {row.kin.length} ads · {row.live} live{copyNumbers(row) ? ` · with ${copyNumbers(row)}` : ""}
            </span>
          )}
          {row.meta?.title && <span>{row.meta.title}</span>}
        </span>
      </td>
      <td data-label="Creative no.">
        <Say
          className="input input--sm input--mono"
          placeholder="AD 115"
          value={said("creativeNo")}
          onCommit={(v) => put({ creativeNo: v })}
        />
      </td>
      <td data-label="Editor">
        <PickOrAdd
          className="select--sm"
          none="No editor"
          addLabel="Someone new…"
          value={said("editor")}
          options={knownValues(data, "editor")}
          onChange={(v) => put({ editor: v })}
        />
      </td>
      {CODES.map((c) => (
        <td key={c.key} data-label={c.label}>
          <Select
            className="select select--sm"
            value={said(c.key)}
            onChange={(e) => put({ [c.key]: e.target.value })}
          >
            <option value="">{c.none}</option>
            {(data[c.list] || []).map((o) => (
              <option key={o.code} value={o.code}>
                {o.code} — {o.label}
              </option>
            ))}
          </Select>
        </td>
      ))}
    </tr>
  );
}

/* ==========================================================================
   THE SAME ANSWER FOR A WEEK OF WORK

   One editor hands in eight films and typing their name eight times is the
   spreadsheet again. Tick the rows, answer once, and it goes on all of
   them — through the same fillCreative as a single row, so the family rule
   and the untouched name hold here too.

   The bar is only there while something is ticked: a page of input boxes
   does not also need a toolbar waiting for a selection that may never
   come. What it sets, it sets; what it leaves alone, it leaves alone, so
   the editor can be given to twelve rows without their angles being
   flattened to whatever the dropdown happened to be showing.
   ========================================================================== */

function FillBar({ ids, data, update, onClear }) {
  const n = ids.length;
  const set = (patch) => {
    update((prev) => fillMany(prev, ids, patch));
    onClear();
  };
  return (
    <div className="fillbar">
      <b>{n} selected</b>
      <PickOrAdd
        className="select--sm"
        none="Set editor…"
        addLabel="Someone new…"
        value=""
        options={knownValues(data, "editor")}
        onChange={(v) => v && set({ editor: v })}
      />
      {CODES.map((c) => (
        <Select
          key={c.key}
          className="select select--sm"
          value=""
          onChange={(e) => e.target.value && set({ [c.key]: e.target.value })}
        >
          <option value="">Set {c.label.toLowerCase()}…</option>
          {(data[c.list] || []).map((o) => (
            <option key={o.code} value={o.code}>
              {o.code} — {o.label}
            </option>
          ))}
        </Select>
      ))}
      <button type="button" className="btn btn--quiet btn--sm" onClick={onClear}>
        Clear
      </button>
    </div>
  );
}

export function FillIn({ rows, data, update }) {
  const [picked, setPicked] = useState(() => new Set());
  /* A row that scrolls out of the filter should not stay selected in
     secret: what the bar acts on is always what is on the screen. */
  const here = new Set(rows.map((r) => r.ad.id));
  const ids = [...picked].filter((id) => here.has(id));
  const pick = (id, on) =>
    setPicked((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  const allOn = rows.length > 0 && ids.length === rows.length;

  return (
    <>
      <div className="notice notice--sample" style={{ marginBottom: 12 }}>
        <Info size={14} />
        <span>
          Written as you go, across every copy of the same film. The ad&rsquo;s <b>name is not changed</b> — it is what
          is live in Meta and what every spend row joins on. Rename one in the register from its own form, where you can
          see what you are doing.
        </span>
      </div>

      {ids.length > 0 && (
        <FillBar ids={ids} data={data} update={update} onClear={() => setPicked(new Set())} />
      )}

      <div className="ledger scroll-x">
        <table className="sheet sheet--cards sheet--fill">
          <thead>
            <tr>
              <th>
                <label className="fillpick">
                  <input
                    type="checkbox"
                    checked={allOn}
                    onChange={(e) => setPicked(e.target.checked ? new Set(here) : new Set())}
                    aria-label={allOn ? "Deselect every row shown" : "Select every row shown"}
                  />
                </label>
                Creative
              </th>
              <th title="What the people making the films call it. The register's own AD number is on the left, and the two have never lined up.">
                Creative no.
              </th>
              <th>Editor</th>
              <th>Persona</th>
              <th>Angle</th>
              <th>Format</th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 && (
              <tr>
                <td colSpan={6}>
                  <Empty>Nothing matches that.</Empty>
                </td>
              </tr>
            )}
            {rows.map((r) => (
              <FillRow key={r.key} row={r} data={data} update={update} picked={picked.has(r.ad.id)} onPick={pick} />
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

/* ==========================================================================
   THE PAGE
   ========================================================================== */

/* TWO QUESTIONS, TWO TABS.

   Who made it — the editors, the agencies, and every piece of work with
   what it did beside it. And what it argues — the persona, the angle and
   the format, the testimonials, the lists those codes come from.

   The second was the Creative half of Strategy, which left Strategy as
   nothing but the budget plan; it belongs here, beside the other half of
   the same subject. Both read their own dates, because one is a window
   on performance and the other is a window on performance — but not
   necessarily the same one, and both were picked before this move.
   ========================================================================== */

/* allLeads and allSpend are the whole account, handed down for the other
   tab to fall back on when no span is picked there. Named apart from the
   leadAgg this page works out for its own dates, which is a different
   window and was the same word. */
/* WHICH ADS THE ROW IS ADDING UP.

   "3 ads · 0 live" says there are two more of this film somewhere and
   leaves the reader to go and find them. The numbers are the whole of what
   is useful: AD114's copies are AD130 and AD161, and knowing that is the
   difference between trusting the row and going to look.

   The original is already in the rail above, so only the copies are named.
   A film that has been copied many times gets the first few and a count of
   the rest rather than a paragraph. */
const SHOW_COPIES = 4;

export function copyNumbers(row) {
  const others = (row.kin || []).map((r) => r.ad?.number).filter((n) => n && n !== row.ad?.number);
  if (!others.length) return null;
  if (others.length <= SHOW_COPIES) return others.join(", ");
  return `${others.slice(0, SHOW_COPIES).join(", ")} and ${others.length - SHOW_COPIES} more`;
}

/* A family's whole-life figures: the money it brought in over every day its
   copies ran, over the spend of those same days. Falls back to the window's
   own figures for a copy with no life bucket, so a family is never part
   lifetime and part fortnight. */
export function lifeOf(fam, add) {
  const value = add((r) => r.life?.value ?? r.leads?.value);
  const spent = add((r) => r.life?.spend ?? r.cost?.spend);
  const tripwire = add((r) => r.life?.revenue ?? r.leads?.revenue);
  const programme = add((r) => r.life?.backend ?? r.leads?.backend);
  return { ...fam.root.life, value, spend: spent, revenue: tripwire, backend: programme, roas: roasFrom(spent, tripwire, programme) };
}
export default function Creative({ data, update, askConfirm, allLeads, allSpend, leadRows, spendRows, adFacts, metaOn, onOpenAd, onExplore }) {
  const [tab, setTab] = useLocalPick("adfarmer.creativeTab", ["work", "wall", "codes"], "work");
  /* The ad being watched. One player for the whole page, as on Ads Data:
     Meta authenticates the frame, so opening a hundred of them is a
     hundred requests and a page that never settles. */
  const [playing, setPlaying] = useState(null);
  const presetsFor = () => buildPresets(todayIso());
  const [{ from, to }, setRange] = useLocalRange("adfarmer.creativeRange", presetsFor);
  const [group, setGroup] = useState("editor");
  const [picked, setPicked] = useState(null);
  const [term, setTerm] = useState("");
  const [measure, setMeasure] = useState("score");
  const [direction, setDirection] = useState("desc");
  /* Creatives nobody has named yet, shown or left out. Remembered, because
     whether you are filling the register in or reading it is a mood that
     lasts longer than one visit. */
  const [unnamed, setUnnamed] = useLocalToggle("adfarmer.creativeUnnamed", true);
  /* WHAT THE PAGE IS LOOKING AT, AS OPPOSED TO HOW IT IS SORTED.

     Live only and one ad set are not the same kind of thing as the search
     box or a name picked off the scoreboard: they decide which ads the page
     is about at all, so they are applied before anything is added up. A
     scoreboard of editors over every ad ever made, above a list showing
     only the live ones, would be two answers to one question.

     Both are remembered. Somebody who works on the live ads works on them
     tomorrow too. */
  const [live, setLive] = useLocalToggle("adfarmer.creativeLive", false);
  const [set, setSet] = useLocalPick("adfarmer.creativeSet", ["", ...(data.adsets || []).map((a) => a.id)], "");
  /* WHAT KIND OF THING IT IS — testimonial, reels, carousel, post, or the plain OG ad, which is
     what an ad with no kind IS rather than a fifth thing somebody forgot to tick. Kept by the
     kind's SEGMENT (the word in the ad's own name), so it is the same string kindLabel prints in
     the table. The empty string is every kind. */
  const [kind, setKind] = useLocalPick("adfarmer.creativeKind", ["", PLAIN_KIND, ...KIND_SEGMENTS], "");
  /* The filter row, open or folded away. Closed to begin with: how the page is sorted is read
     every visit, which ads it is about is set once and then lived with. */
  const [openFilters, setOpenFilters] = useLocalToggle("adfarmer.creativeFilters", false);
  /* THE PAGE IS THE EDITORS, AND THE ADS ARE WHAT YOU OPEN.

     A hundred and ten rows sitting under the six that are the point make
     the six look like a heading. They go behind a tab that says which list
     it holds and how long it is, and a name on the scoreboard opens them
     already filtered to that name — which is the only reason anybody goes
     looking for them. Remembered, because whether this page is read at the
     top or all the way down is a habit rather than a question. */
  const [showAds, setShowAds] = useLocalToggle("adfarmer.creativeShowAds", false);
  /* Reading the list or writing into it. Not remembered: writing is a
     sitting somebody does once, and coming back to a page of input boxes
     a week later is not what they asked for. */
  const [filling, setFilling] = useState(false);

  const fmt = useMemo(
    () => new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 }),
    []
  );

  /* The ignore list is honoured here for the same reason it is everywhere
     else: a set the register has been told not to answer for should not
     reappear at the top of a ranking. */
  const ignore = useMemo(() => makeIgnore(data), [data]);
  const leadAgg = useMemo(() => {
    const { rows } = filterByDate(leadRows || [], from, to);
    return aggregate(ignore.any ? rows.filter(ignore.keepLead) : rows, data);
  }, [leadRows, from, to, ignore, data]);
  const spendAgg = useMemo(() => {
    const rows = filterSpendByDate(spendRows || [], from, to);
    return aggregateSpend(ignore.any ? rows.filter(ignore.keepSpend) : rows, data);
  }, [spendRows, from, to, ignore, data]);
  /* The score's own totals: every day the register holds, not the dates
     picked above — see lib/lifetime.js. A score read over today alone is a
     reading of the morning, not of the creative. */
  const whole = useMemo(() => wholeHistory(leadRows, spendRows, data, ignore), [leadRows, spendRows, data, ignore]);

  const rows = useMemo(() => {
    const all = creativeRows(data, {
      leadAgg,
      spendAgg,
      adFacts,
      whole,
      spendRows,
      standing: (ad) => adVerdict(ad, whole),
    });
    if (!live && !set && !kind) return all;
    return all.filter(
      (r) =>
        (!live || r.ad.status === "Active") &&
        (!set || r.ad.adsetId === set) &&
        (!kind || kindLabel(r.ad) === kind)
    );
  }, [data, leadAgg, spendAgg, adFacts, whole, spendRows, live, set, kind]);

  /* WHAT THE FOLDED ROW IS DOING, said on the button that opens it — so a list of eleven
     creatives never has an invisible reason for being eleven. It only says "Filters" when
     there is nothing to report. */
  const filterNote = useMemo(() => {
    const on = [];
    if (live) on.push("Live only");
    if (set) on.push(setLabel((data.adsets || []).find((a) => a.id === set)) || "one ad set");
    if (kind) on.push(kind);
    return on.length ? `Filters · ${on.join(", ")}` : "Filters";
  }, [live, set, kind, data.adsets]);

  /* The kinds anything has been made in, and how many — so a category with nothing in it is not
     offered, and one with four ads says four before it is pressed. Counted off the whole
     register rather than off the filtered rows. */
  const kindChoices = useMemo(() => {
    const n = new Map();
    (data.ads || []).forEach((ad) => {
      if (live && ad.status !== "Active") return;
      if (set && ad.adsetId !== set) return;
      const label = kindLabel(ad);
      n.set(label, (n.get(label) || 0) + 1);
    });
    return [PLAIN_KIND, ...KIND_SEGMENTS].filter((k) => n.get(k)).map((k) => ({ key: k, ads: n.get(k) }));
  }, [data.ads, live, set]);

  /* The sets with something in them, and how much, so picking one is a
     choice between answers rather than a list of names to try. */
  const setChoices = useMemo(() => {
    const n = new Map();
    (data.ads || []).forEach((ad) => n.set(ad.adsetId, (n.get(ad.adsetId) || 0) + 1));
    return (data.adsets || [])
      .filter((a) => n.get(a.id))
      .map((a) => ({ id: a.id, label: setLabel(a), ads: n.get(a.id) }));
  }, [data.ads, data.adsets]);

  /* ONE ROW PER PIECE OF WORK. The family's facts come from its original —
     the ad somebody actually registered — and its figures from every copy,
     so promoting a winner does not turn one video into three. */

  const works = useMemo(
    () =>
      families(rows).map((fam) => {
        const add = (read) => fam.kin.reduce((t, r) => t + (Number(read(r)) || 0), 0);
        const spend = add((r) => r.cost?.spend);
        const paid = add((r) => r.leads?.paid);
        const value = add((r) => r.leads?.value);
        return {
          ...fam.root,
          key: fam.key,
          kin: fam.kin,
          copies: fam.kin.length - 1,
          live: fam.kin.filter((r) => r.ad.status === "Active").length,
          cost: { ...fam.root.cost, spend, cpl: paid ? spend / paid : null },
          leads: {
            ...fam.root.leads,
            leads: add((r) => r.leads?.leads),
            paid,
            converted: add((r) => r.leads?.converted),
            value,
          },
          /* The return is read over the family's whole life, like everywhere
             else, and added across the copies for the same reason the spend
             is: they are one piece of film.

             BOTH HALVES OVER THE SAME LIFE. The money was summed over every
             day the copies ever ran and divided by the spend of the DATES ON
             SCREEN, so the AD114 creative — ₹796 earned across its life,
             ₹1,751 spent in the last fortnight — printed 0.45x where its
             return is 0.24x. An ad that has slowed down reads better the
             longer it has been quiet, which is exactly backwards. */
          life: lifeOf(fam, add),
        };
      }),
    [rows]
  );

  const groups = useMemo(() => {
    const g = GROUPS.find((x) => x.key === group);
    /* The three dimensions that live in the ad's name are codes — P1, C004,
       F1 — and a scoreboard of codes is unreadable. The register's own list
       says what each one means. */
    const labels = g?.list
      ? Object.fromEntries((data[g.list] || []).map((o) => [o.code, `${o.code} — ${o.label}`]))
      : null;
    return groupCreatives(rows, group, { labels });
  }, [rows, group, data]);

  const sortedGroups = useMemo(
    () => byMeasure(groups, measureOf(measure).group, direction),
    [groups, measure, direction]
  );

  const shown = useMemo(() => {
    const q = term.trim().toLowerCase();
    let list = works;
    if (picked != null) list = list.filter((r) => valueOn(r, group) === picked);
    if (!unnamed) list = list.filter((r) => hasCreative(r.ad));
    if (q) {
      /* The creative's own number searches too — it is what joins two ads
         into one piece of work, so it is what somebody types looking for that
         piece of work. The fields live in lib/creative.js, because the note
         under the box asks the same question of the ads this list drops. */
      list = list.filter((r) => creativeMatches(r.ad, q, r.meta));
    }
    return byMeasure(list, measureOf(measure).work, direction);
  }, [works, picked, group, term, unnamed, measure, direction]);

  /* WHAT THE FILTERS ARE KEEPING FROM A SEARCH.

     Typing "114" looking for AD114 can return AD176 instead and look like a
     broken search: AD114 is switched off, the list is on Live only, so it
     never reaches the search at all — and AD176, whose CREATIVE number is
     114, is the only thing left that matches. Both halves are right and the
     screen said neither.

     A filter silently withholding the exact thing somebody typed is the one
     case where a filter has to speak. This names what is being held back and
     offers the one press that shows it; it does not reach past the filters
     on its own, because the filters are the reader's and not ours. */
  const held = useMemo(() => {
    const q = term.trim().toLowerCase();
    if (!q) return [];
    const seen = new Set(shown.flatMap((r) => (r.kin || [r]).map((k) => k.ad.id)));
    return (data.ads || []).filter((ad) => {
      if (seen.has(ad.id)) return false;
      return creativeMatches(ad, q);
    });
  }, [data.ads, term, shown]);

  const missing = useMemo(() => works.filter((r) => !hasCreative(r.ad)).length, [works]);

  const sort = (key) => {
    if (key === measure) setDirection((d) => (d === "desc" ? "asc" : "desc"));
    else {
      setMeasure(key);
      setDirection("desc");
    }
  };

  if (!data.ads.length) {
    return <Empty>No ads in the register yet — build some in the Builder first.</Empty>;
  }

  const groupLabel = GROUPS.find((g) => g.key === group)?.label || "Editor";
  const pickedLabel = picked == null ? null : sortedGroups.find((g) => g.value === picked)?.label || picked;

  /* Which filter is doing it, so the button can say what it will undo. An ad
     can be held by more than one; the first that applies is the one named,
     because a sentence listing three filters is a sentence nobody finishes. */
  const heldBy = useMemo(() => {
    if (!held.length) return null;
    if (live && held.some((ad) => ad.status !== "Active")) return { key: "live", says: "switched off", undo: "Show all ads" };
    if (set && held.some((ad) => ad.adsetId !== set)) return { key: "set", says: "in another ad set", undo: "Show every ad set" };
    if (kind && held.some((ad) => kindLabel(ad) !== kind)) return { key: "kind", says: `not ${kind}`, undo: "Show every category" };
    if (picked != null) return { key: "picked", says: `not ${pickedLabel || "in this group"}`, undo: "Show all" };
    if (!unnamed) return { key: "unnamed", says: "not named yet", undo: "Show unnamed" };
    return null;
  }, [held, live, set, kind, picked, pickedLabel, unnamed]);

  const strip = (
    <div className="stabs" role="tablist" aria-label="Creative">
      {[
        ["work", "Who made it"],
        ["wall", "Ads library"],
        ["codes", "Angles & stories"],
      ].map(([key, label]) => (
        <button
          key={key}
          type="button"
          role="tab"
          aria-selected={tab === key}
          className={cx(tab === key && "is-on")}
          onClick={() => setTab(key)}
        >
          {label}
        </button>
      ))}
    </div>
  );

  if (tab === "codes") {
    return (
      <div>
        {strip}
        <CreativeCodes
          data={data}
          update={update}
          askConfirm={askConfirm}
          leadAgg={allLeads}
          spendAgg={allSpend}
          leadRows={leadRows}
          spendRows={spendRows}
          onExplore={onExplore}
        />
      </div>
    );
  }

  /* The title, the dates and the two control panels are the same whichever
     shape the page is in: the same window, the same ranking, the same
     filter. Only what they are applied to changes. */
  const head = (
    <>
      <div className="page-head page-head--tight">
        <PageInfo page="creative" />
        <div>
          <div className="eyebrow">Who made it, and how it did</div>
          <h1
            className="page-head__title"
            title="Every piece of work with the editor and the agency behind it, beside what the register already knows it did. The half nobody can know is asked for once in the Builder; this is the other half, worked out."
          >
            Creative
          </h1>
        </div>
        <div className="row page-head__tools">
          <div className="row page-head__group">
          {/* The view switch (Who made it · Ads library · Angles & stories) leads this line, so the
              head is one line: views and page buttons on the left, the dates on the right. */}
          {strip}
          <ScoreGuide />
          {missing > 0 && (
            <button
              type="button"
              className={cx("btn btn--ghost btn--sm", !unnamed && "btn--on")}
              onClick={() => setUnnamed((v) => !v)}
              title={
                unnamed
                  ? `${missing} ${missing === 1 ? "creative has" : "creatives have"} nobody named against them. Turn this on to leave them out.`
                  : `Showing only the ${works.length - missing} that say who made them.`
              }
            >
              <Scissors size={13} /> {unnamed ? `${missing} unnamed` : "Named only"}
            </button>
          )}
          </div>
          <div className="row page-head__group page-head__dates">
            <SpanPicker from={from} to={to} onChange={(a, b) => setRange(a, b)} />
          </div>
        </div>
      </div>

      {/* WHICH DIMENSION, AND THEY ARE NOT INTERCHANGEABLE. The first three
          are what somebody wrote down about the work; the last three are
          segments of the ad's own name and were here all along. */}
      <div className="panel panel--pad stack rankpanel" style={{ marginBottom: 18 }}>
        <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
          <div className="rankpanel__group">
            <span className="bentorow__title">
              <Users size={12} /> Add up by
            </span>
            <div className="rankseg" role="group" aria-label="Add up by">
            {GROUPS.map((g) => (
              <button
                key={g.key}
                type="button"
                className={cx("btn btn--ghost btn--sm", group === g.key && "btn--on")}
                onClick={() => {
                  setGroup(g.key);
                  setPicked(null);
                }}
              >
                {g.label}
              </button>
            ))}
            </div>
          </div>
          <div className="rankpanel__group">
            <span className="bentorow__title">Rank by</span>
            <div className="rankseg" role="group" aria-label="Rank by">
            {MEASURES.map((m) => (
              <button
                key={m.key}
                type="button"
                className={cx("btn btn--ghost btn--sm", measure === m.key && "btn--on")}
                onClick={() => sort(m.key)}
                title={`Rank both tables by ${m.label.toLowerCase()}`}
              >
                {m.label}
                {measure === m.key && (direction === "desc" ? <ArrowDown size={12} /> : <ArrowUp size={12} />)}
              </button>
            ))}
            </div>
          </div>

          {/* THE PRESS THAT OPENS THE FILTERS, at the end of the row that stays. It carries the
              filters when they are closed — "Filters · Live only, Testimonial" — so nothing is
              ever hidden without saying so. */}
          <button
            type="button"
            className={cx("rankfold", openFilters && "is-open")}
            aria-expanded={openFilters}
            onClick={() => setOpenFilters((v) => !v)}
            title={openFilters ? "Close the filters" : "Open the filters — which ads this page is about"}
          >
            <ChevronRight size={13} />
            <span>{openFilters ? "Filters" : filterNote}</span>
          </button>
        </div>

        <div className="row rankpanel__more" hidden={!openFilters} style={{ gap: 8, flexWrap: "wrap" }}>
          {/* WHICH ADS, which is a different question from how to sort them
              — see WHAT THE PAGE IS LOOKING AT. */}
          <div className="rankpanel__group">
            <span className="bentorow__title">Show</span>
            <div className="rankseg" role="group" aria-label="Show">
            <button
              type="button"
              className={cx("btn btn--ghost btn--sm", !live && "btn--on")}
              onClick={() => setLive(false)}
            >
              All ads
            </button>
            <button
              type="button"
              className={cx("btn btn--ghost btn--sm", live && "btn--on")}
              onClick={() => setLive(true)}
              title="Only the ads Meta has running right now"
            >
              Live only
            </button>
            </div>
            <Select
              className="select select--sm"
              value={set}
              onChange={(e) => setSet(e.target.value)}
              title="One ad set, or all of them"
            >
              <option value="">Every ad set</option>
              {setChoices.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label} · {c.ads}
                </option>
              ))}
            </Select>
          </div>

          {/* ONE KIND OF THING, the other half of "which ads". Buttons rather than a menu: there
              are five, and the count on each is half the reason to press it. A kind nothing has
              been made in is not offered. */}
          {kindChoices.length > 1 && (
            <div className="rankpanel__group">
              <span className="bentorow__title">Category</span>
              <div className="rankseg" role="group" aria-label="Category">
              <button type="button" className={cx("btn btn--ghost btn--sm", !kind && "btn--on")} onClick={() => setKind("")} title="Every kind of ad">
                All
              </button>
              {kindChoices.map((c) => (
                <button
                  key={c.key}
                  type="button"
                  className={cx("btn btn--ghost btn--sm", kind === c.key && "btn--on")}
                  onClick={() => setKind(kind === c.key ? "" : c.key)}
                  title={`Only the ${c.ads} ${c.ads === 1 ? "ad" : "ads"} named ${c.key}${live ? " that are running" : ""}`}
                >
                  {c.key} <i className="ckind__n">{c.ads}</i>
                </button>
              ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </>
  );

  const player = playing && <AdPreview ad={playing} onClose={() => setPlaying(null)} />;

  /* WHAT THE FILTERS ARE KEEPING FROM THIS SEARCH — see the `held` memo.
     One note, used by both heads: the wall and the list each draw their own,
     and a second copy of this is a second copy to forget. */
  const heldNote = heldBy && (
    <p className="cheld">
      <b>{held.slice(0, 3).map((ad) => ad.number).join(", ")}</b>
      {held.length > 3 ? ` and ${held.length - 3} more` : ""} also {held.length === 1 ? "matches" : "match"} — {heldBy.says}, and
      this list is filtered.
      <button
        type="button"
        className="btn btn--ghost btn--sm"
        onClick={() => {
          if (heldBy.key === "live") setLive(false);
          else if (heldBy.key === "set") setSet("");
          else if (heldBy.key === "kind") setKind("");
          else if (heldBy.key === "picked") setPicked(null);
          else setUnnamed(true);
        }}
      >
        {heldBy.undo}
      </button>
    </p>
  );

  /* The count and the search, which both shapes put over the list. */
  const listHead = (
    <div className="page-head page-head--tight" style={{ marginBottom: 10 }}>
      <div>
        <div className="eyebrow">{pickedLabel ? `${groupLabel} · ${pickedLabel}` : "Every piece of work"}</div>
        <h2 className="page-head__title page-head__title--sub">
          {shown.length} creative{shown.length === 1 ? "" : "s"}
        </h2>
      </div>
      <div className="row">
        {picked != null && (
          <button type="button" className="btn btn--ghost btn--sm" onClick={() => setPicked(null)}>
            Show all
          </button>
        )}
        <label className="search">
          <Search size={13} />
          <input
            className="input input--sm"
            placeholder="Number, creative no., editor, title…"
            value={term}
            onChange={(e) => setTerm(e.target.value)}
          />
        </label>
      </div>
      {heldNote}
    </div>
  );

  /* THE WALL. The same rows in the same order under the same filters,
     drawn as what they are rather than as figures about them — see
     ui/creativegrid.jsx. */
  if (tab === "wall") {
    return (
      <div>
        {head}
        {listHead}
        {shown.length === 0 ? (
          <Empty>Nothing matches that.</Empty>
        ) : (
          <CreativeGrid
            rows={shown}
            data={data}
            fmt={fmt}
            facts={adFacts}
            metaOn={metaOn}
            onPlay={setPlaying}
            onOpenAd={onOpenAd}
          />
        )}
        {player}
      </div>
    );
  }

  return (
    <div>
      {head}

      <Scoreboard
        groups={sortedGroups}
        label={groupLabel}
        fmt={fmt}
        picked={picked}
        onPick={(v) => {
          setPicked(v);
          if (v != null) setShowAds(true);
        }}
      />

      {/* THE ADS, WHEN THEY ARE ASKED FOR. The tab says which list it will
          open and how long it is, so opening it is never a surprise. */}
      <div className={cx("fold", "fold--page", showAds && "is-open")}>
        <button
          type="button"
          className="fold__tab"
          aria-expanded={showAds}
          onClick={() => setShowAds((v) => !v)}
        >
          <ChevronRight size={13} />
          {pickedLabel ? `${pickedLabel} — every ad` : `All ads with ${groupLabel.toLowerCase()} name`}
          <b>{shown.length}</b>
        </button>
        {showAds && (
          <div className="fold__body">
            <div className="page-head page-head--tight" style={{ marginBottom: 10 }}>
              <div>
                <div className="eyebrow">{pickedLabel ? `${groupLabel} · ${pickedLabel}` : "Every piece of work"}</div>
                <h2 className="page-head__title page-head__title--sub">
                  {shown.length} creative{shown.length === 1 ? "" : "s"}
                </h2>
              </div>
              <div className="row">
                {/* READING OR WRITING. The same list either way, and the same
                    filters above it, so the ads somebody is looking at are
                    the ads they fill in. */}
                <div className="stabs stabs--inline" role="tablist" aria-label="Read the list or fill it in">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={!filling}
                    className={!filling ? "is-on" : undefined}
                    onClick={() => setFilling(false)}
                  >
                    Figures
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={filling}
                    className={filling ? "is-on" : undefined}
                    onClick={() => setFilling(true)}
                  >
                    <Pencil size={12} /> Fill in
                  </button>
                </div>
                {picked != null && (
                  <button type="button" className="btn btn--ghost btn--sm" onClick={() => setPicked(null)}>
                    Show all
                  </button>
                )}
                <label className="search">
                  <Search size={13} />
                  <input
                    className="input input--sm"
                    placeholder="Number, creative no., editor, title…"
                    value={term}
                    onChange={(e) => setTerm(e.target.value)}
                  />
                </label>
              </div>
              {heldNote}
            </div>

            {filling ? (
              <FillIn rows={shown} data={data} update={update} />
            ) : (
              <div className="ledger scroll-x">
                <table className="sheet sheet--perf sheet--cards sheet--metrics sheet--creative">
                  <thead>
                    <tr>
                      <th>Creative</th>
                      <th>Editor</th>
                      <th>Agency</th>
                      <th>Category</th>
                      <th title="The first day Meta recorded spend on it, which is when it went live — not the day the number was issued here.">
                        Live from
                      </th>
                      <th>Status</th>
                      <th className="num">Spend</th>
                      <th className="num">Hook</th>
                      <th className="num">Hold</th>
                      <th className="num">Opt-in</th>
                      <th className="num">Leads</th>
                      <th className="num">Sales</th>
                      <th className="num">ROAS</th>
                      <th>Score</th>
                    </tr>
                  </thead>
                  <tbody>
                    {shown.length === 0 && (
                      <tr>
                        <td colSpan={14}>
                          <Empty>Nothing matches that.</Empty>
                        </td>
                      </tr>
                    )}
                    {shown.map((r) => (
                      <tr key={r.key}>
                        <td className="cell--name">
                          {/* Shown only where Meta can answer — a button that
                              can only fail is worse than none. */}
                          {metaOn && (
                            <button
                              type="button"
                              className="playbtn"
                              title={`Watch ${r.ad.number} as it runs`}
                              onClick={() => setPlaying(r.ad)}
                            >
                              <Play size={11} />
                            </button>
                          )}
                          <button
                            type="button"
                            className="cwork"
                            onClick={() => onOpenAd?.(r.ad)}
                            title={`Open ${r.ad.number} in the register`}
                          >
                            <CodeRail name={r.ad.adName} size="sm" />
                          </button>
                          {r.meta?.title && <span className="cwork__title">{r.meta.title}</span>}
                          <span className="cwork__under">
                            {r.copies > 0 && (
                              <span title={`${r.kin.length} ads from this one piece of film, added up on this row`}>
                                {r.kin.length} ads · {r.live} live
                                {copyNumbers(r) ? ` · with ${copyNumbers(r)}` : ""}
                              </span>
                            )}
                            {r.meta?.rawFile && <span className="mono-dim">{r.meta.rawFile}</span>}
                            {r.meta?.creativeLink && (
                              <a href={r.meta.creativeLink} target="_blank" rel="noreferrer noopener">
                                watch
                              </a>
                            )}
                          </span>
                        </td>
                        <td data-label="Editor" className={r.meta?.editor ? undefined : "cell--quiet cell--unsaid"}>
                          {r.meta?.editor || "—"}
                        </td>
                        <td data-label="Agency" className={r.meta?.agency ? undefined : "cell--quiet cell--unsaid"}>
                          {r.meta?.agency || "—"}
                        </td>
                        {/* Not a field anybody filled in: a testimonial is a
                            testimonial because the name says so, and everything
                            else is an OG ad. It can never be blank. */}
                        <td data-label="Category">{kindLabel(r.ad)}</td>
                        <Review review={r.review} published={r.published} />
                        <td data-label="Status">
                          <StatusChip status={r.ad.status} />
                        </td>
                        <td data-label="Spend" className={nil(r.cost.spend)}>
                          {r.cost.spend ? fmt.format(r.cost.spend) : "—"}
                        </td>
                        <Rate value={r.hook} metric={HOOK} label="Hook" />
                        <Rate value={r.hold} metric={HOLD} label="Hold" />
                        <td data-label="Opt-in" className={cx("num", r.leads.leads ? "num--lead" : "num--nil")}>
                          {r.leads.leads || 0}
                        </td>
                        <td data-label="Leads" className={cx("num", r.leads.paid ? "num--good" : "num--nil")}>
                          {r.leads.paid || 0}
                        </td>
                        <td data-label="Sales" className={cx("num", !r.leads.converted && "num--nil")}>
                          {r.leads.converted ? <span className="salepill">{r.leads.converted}</span> : 0}
                        </td>
                        <td
                          data-label="ROAS"
                          className={cx("num", r.life?.roas == null ? "num--nil" : r.life.roas >= ROAS_OK ? "num--good" : "num--bad")}
                        >
                          {r.life?.roas == null ? "—" : r.life.roas.toFixed(2)}
                        </td>
                        <td data-label="Score">
                          <Score v={r.standing} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </div>
      {player}
    </div>
  );
}
