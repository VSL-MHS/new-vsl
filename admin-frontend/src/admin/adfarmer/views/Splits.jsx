import React, { useEffect, useMemo, useRef, useState } from "react";
import { ChevronRight, Plus, Trash2 } from "lucide-react";
import { CopyButton, Empty, Field, Fold, Modal, UtmUrl, cx } from "../ui/bits.jsx";
import {
  MIN_CLICKS,
  MIN_LEADS,
  PAGE_KEYS,
  addPage,
  codesByAd,
  dropPage,
  emptySplit,
  freeKey,
  isSplitCode,
  nextSplitCode,
  privateBase,
  redirectBase,
  setPageLive,
  setShare,
  splitCall,
  splitLink,
  splitResults,
  splitTitle,
} from "../lib/splits.js";
import { repairSplitLinks, uid } from "../lib/model.js";
import { todayIso } from "../lib/daterange.js";

/* ==========================================================================
   PAGE TESTS — which landing page earns more, asked properly.

   The register compares ads. This compares the page an ad sends people to,
   which until now could only be done by running two ads and hoping the two
   audiences were alike. Here one ad points at one link, the link hands every
   other click to the other page, and the only difference between the two
   groups is the page.

   The screen is in two halves, deliberately on one page: the setup, which is
   two URLs and a percentage, and the result, which is the only reason to set
   it up. Putting the result on its own screen would mean the thing you check
   daily lives somewhere other than the thing you made.

   WHAT IT WILL NOT SAY

   It does not call a winner on nine clicks. Below the floor it says how far
   off it is, which is a more useful sentence than a percentage computed on
   nothing — and the same floor applies to both pages, because a comparison
   is only as good as its smaller half.
   ========================================================================== */

const pct = (v, digits = 1) => (v == null ? "—" : `${(v * 100).toFixed(digits)}%`);
const num = (v) => (v || 0).toLocaleString("en-IN");

/* The destination the new links will carry. Empty in the settings means this
   app's own address, which is where the redirect answers from unless it has
   been moved. */
const baseOf = (settings) => redirectBase(settings);

/* ==========================================================================
   WHAT THE TEST IS SAYING, IN ONE SENTENCE

   This card used to rank the pages on paid leads per opt-in and announce
   whichever came top. Two things were wrong with that. It was the one rate
   that cannot see a page winning the opt-in and losing the money, and it was
   a different answer from the one the A/B Testing screen gave about the same
   clicks — which is the worse of the two faults, because a reader holding
   two answers has none.

   The verdict now comes from splitCall in lib/splits.js, which is the same
   arithmetic the other screen runs. This decides only how to say it.
   ========================================================================== */
function Verdict({ result, call }) {
  const { totals } = result;
  const named = (key) => {
    const page = result.pages.find((x) => x.key === key);
    return page?.label ? `${key} · ${page.label}` : `Page ${key}`;
  };

  if (call.state === "empty") {
    return <p className="pagetest__note">No clicks yet. The link starts splitting the moment the first person uses it.</p>;
  }

  /* Said before everything else, because every other sentence this card
     can print is about a comparison that is no longer running. */
  if (call.only) {
    const off = result.pages.filter((p) => !p.weight);
    return (
      <p className="pagetest__note">
        Only <b>{named(call.only)}</b> is on — every click goes there. {off.map((p) => named(p.key)).join(", ")}{" "}
        {off.length === 1 ? "is off and keeps" : "are off and keep"} everything already earned, and the ads carry the same
        link. Switch {off.length === 1 ? "it" : "one"} back on to start the test again.
      </p>
    );
  }

  if (call.state === "thin") {
    const needed = call.need.map((n) => `${n.key} needs ${num(n.more)} more`).join(", ");
    return (
      <p className="pagetest__note">
        Too early to call. {num(totals.clicks)} clicks so far{needed ? ` — ${needed}` : ""}. Nothing is being decided on
        numbers this small.
      </p>
    );
  }

  const leading = named(call.leader);
  const against = named(call.control);
  const controlLeads = call.leader === call.control;

  return (
    <div className="pagetest__say">
      <p className="pagetest__verdict">
        {call.called ? (
          <>
            <b>{leading}</b> is winning on {call.measure} — {pct(call.rate)} against {pct(call.controlRate)} for {against}. A
            gap this big would turn up by luck {call.words}.
          </>
        ) : controlLeads ? (
          <>
            Nothing has beaten <b>{leading}</b> yet on {call.measure}. It is still the page to run.
          </>
        ) : (
          <>
            <b>{leading}</b> is ahead on {call.measure} — {pct(call.rate)} against {pct(call.controlRate)} for {against} — but a
            gap that size turns up by luck {call.words}, so it is not a result yet. Keep them all running.
          </>
        )}
      </p>

      {/* The one instruction worth printing on a card: a page that can be
          switched off. It is the decision that saves money today, and it is
          the one most people will not make unless told it is safe. */}
      {call.kill.length ? (
        <p className="pagetest__kill">
          <b>KILL</b> {call.kill.map(named).join(", ")} — far enough behind {against} that the gap is not luck. Switch it off below
          and the link carries on with the pages that are left.
        </p>
      ) : null}

      {call.on === "optIns" ? (
        <p className="pagetest__note">
          Read on opt-ins, not money: {num(totals.leads)} paid leads so far, and this starts reading the money from{" "}
          {num(MIN_LEADS)}.
        </p>
      ) : null}
    </div>
  );
}

/* The numbers, with the ones that answer the question in front and the rest
   a click away.

   Eleven columns was the complaint and it was a fair one: the eye has to
   find the two that matter among nine that do not, every time, and most
   readings of this card are somebody checking whether anything has changed.
   So the default is the funnel in order — clicks, leads, what a lead cost,
   sales — and "All the numbers" opens the opt-in rates and the money behind
   them, for the reading where that is the question. */
const CORE = ["page", "share", "clicks", "leads", "leadRate", "sales", "cpl"];

/* THE NUMBER BESIDE THE SLIDER, TYPEABLE.

   Dragging is quick for "a bit more to B" and slow for "make it 37". So a
   double-click on the figure turns it into a box: type the share, Enter (or
   click away) to apply it, Escape to leave it as it was. What the typed
   number does is exactly what the slider does — it goes through the same
   onShare → setShare, so the other pages still give way in the proportion
   they had and the total is still a hundred. setShare also keeps every other
   live page at 1% or more, so an over-large number is trimmed, not refused. */
function SharePct({ value, disabled, label, onCommit }) {
  const [draft, setDraft] = useState(null);
  const cancelled = useRef(false);
  if (draft == null) {
    return (
      <b
        className={cx("share__pct", !disabled && "share__pct--edit")}
        onDoubleClick={() => {
          if (disabled) return;
          cancelled.current = false;
          setDraft(String(value));
        }}
        title={disabled ? undefined : "Double-click to type a share"}
      >
        {value}%
      </b>
    );
  }
  const commit = () => {
    if (cancelled.current) return;
    const n = Math.round(Number(draft));
    if (draft.trim() !== "" && Number.isFinite(n) && n !== Number(value)) onCommit(Math.min(99, Math.max(1, n)));
    setDraft(null);
  };
  return (
    <span className="share__pct share__pct--typing">
      <input
        type="text"
        inputMode="numeric"
        maxLength={2}
        autoFocus
        value={draft}
        onFocus={(e) => e.target.select()}
        onChange={(e) => setDraft(e.target.value.replace(/[^0-9]/g, ""))}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.currentTarget.blur();
          if (e.key === "Escape") {
            cancelled.current = true;
            setDraft(null);
          }
        }}
        aria-label={label}
      />
      %
    </span>
  );
}

/* THE TABLE IS THE CONTROL PANEL.

   The sliders used to live above the table in a block of their own: four
   coloured rows naming four pages, directly above four table rows naming the
   same four pages and carrying a Share column that could only be read. Half
   the height of an open test was that duplicate, and the one thing it had
   that the table did not was the handle.

   So the handle is in the Share column, and the duplicate is gone. One row
   per page, everywhere. */
function PageTable({ result, call, fmt, anySpend, full, onShare, onLive, locked }) {
  const show = (col) => full || CORE.includes(col);
  const mark = (key) => call.marks[key] || null;
  const tint = (key) => `var(--c-ring-${PAGE_KEYS.indexOf(key) + 1})`;
  const live = result.pages.filter((pg) => Number(pg.weight) > 0).length;
  /* Said on hover, in full, because the tick is the one control on this
     screen that can stop traffic. The sentence changes with the state, so
     it never describes a thing the click will not do. */
  const hint = (p) => {
    if (locked) return "Another funnel answers this link, so nothing here changes where anybody lands.";
    if (!p.weight) return `Page ${p.key} is off. Switch it on to start sending clicks there again.`;
    if (live <= 1) return "A link needs one page behind it. This is the last page on.";
    return `Page ${p.key} is on. Switch it off to stop sending anyone there — it keeps every click and lead it already earned.`;
  };
  return (
    <table className="sheet sheet--cards">
      <thead>
        <tr>
          <th>Page</th>
          <th className="num">Share</th>
          <th className="num">Clicks</th>
          {show("optIns") ? <th className="num">Opt-ins</th> : null}
          {show("optInRate") ? <th className="num">Opt-in %</th> : null}
          <th className="num">Leads</th>
          <th className="num">Leads / click</th>
          {show("paidRate") ? <th className="num">Leads / opt-in</th> : null}
          <th className="num">Sales</th>
          {show("spend") && anySpend ? <th className="num">Spend</th> : null}
          {anySpend ? <th className="num">Cost / lead</th> : null}
          {show("revenue") ? <th className="num">Revenue</th> : null}
        </tr>
      </thead>
      <tbody>
        {result.pages.map((p) => (
          <tr
            key={p.key}
            className={cx(
              mark(p.key) === "up" && "pagetest__row--ahead",
              mark(p.key) === "kill" && "pagetest__row--kill",
              !p.weight && "pagetest__row--off"
            )}
          >
            <td data-label="Page">
              {/* ON OR OFF, AND THE COLOUR KEY, IN ONE THING.

                  A switch is the one control nobody has to be taught. On,
                  the page takes clicks and the track wears the colour of the
                  slice it owns in the bar above; off, it takes none and owns
                  no slice, so the colour going away is the fact rather than
                  a decoration. It is still a checkbox underneath, so it is
                  still one tab and one space bar away.

                  The last page on cannot be switched off: the code is in a
                  live ad, and a link with no page behind it is a click paid
                  for and thrown away. */}
              {onLive ? (
                <input
                  type="checkbox"
                  className="share__switch"
                  checked={Boolean(p.weight)}
                  disabled={locked || (Boolean(p.weight) && live <= 1)}
                  onChange={(e) => onLive(p.key, e.target.checked)}
                  style={{ "--tint": tint(p.key) }}
                  title={hint(p)}
                  aria-label={`Page ${p.key} is ${p.weight ? "on" : "off"}`}
                />
              ) : (
                <i className="share__dot" style={{ background: tint(p.key) }} aria-hidden="true" />
              )}
              <b>{p.key}</b>
              {p.label ? <span className="pagetest__label"> {p.label}</span> : null}
              {/* Two marks and no key. Up means this is the page in front;
                  KILL means it is far enough behind to turn off. Anything
                  that would need a legend has been cut. */}
              {mark(p.key) === "up" ? (
                <span className="pagetest__up" title="Ahead on the figure the test is read on">
                  {" "}
                  ▲
                </span>
              ) : null}
              {mark(p.key) === "kill" ? <span className="pagetest__killtag"> KILL</span> : null}
              {p.weight ? null : <span className="pagetest__off"> off</span>}
            </td>
            {/* A page that is off keeps the cell and loses the handle:
                there is no share to set on a page taking no clicks, and an
                enabled slider reading nought would invite one. */}
            <td className="share" data-label="Share">
              {p.weight && live > 1 ? (
                <span className="share__cell">
                  <input
                    type="range"
                    min={5}
                    max={90}
                    step={5}
                    value={Math.min(90, Math.max(5, p.weight))}
                    onChange={(e) => onShare?.(p.key, e.target.value)}
                    disabled={locked}
                    aria-label={`Share of the clicks going to page ${p.key}`}
                    style={{ "--tint": tint(p.key) }}
                  />
                  <SharePct
                    value={p.weight}
                    disabled={locked || !onShare}
                    label={`Type the share of the clicks going to page ${p.key}`}
                    onCommit={(n) => onShare?.(p.key, n)}
                  />
                </span>
              ) : (
                <span className="share__pct share__pct--off">{p.weight ? `${p.weight}%` : "—"}</span>
              )}
            </td>
            <td className="num" data-label="Clicks">
              {num(p.clicks)}
            </td>
            {show("optIns") ? (
              <td className="num" data-label="Opt-ins">
                {num(p.optIns)}
              </td>
            ) : null}
            {show("optInRate") ? (
              <td className="num" data-label="Opt-in %">
                {pct(p.optInRate)}
              </td>
            ) : null}
            <td className="num num--lead" data-label="Leads">
              {num(p.leads)}
            </td>
            <td className="num" data-label="Leads / click">
              {pct(p.leadRate)}
            </td>
            {show("paidRate") ? (
              <td className="num" data-label="Leads / opt-in">
                {pct(p.paidRate)}
              </td>
            ) : null}
            <td className={cx("num", !p.conversions && "num--nil")} data-label="Sales">
              {num(p.conversions)}
            </td>
            {show("spend") && anySpend ? (
              <td className="num" data-label="Spend">
                {fmt(p.spend)}
              </td>
            ) : null}
            {anySpend ? (
              <td className="num" data-label="Cost / lead">
                {p.cpl == null ? "—" : fmt(p.cpl)}
              </td>
            ) : null}
            {show("revenue") ? (
              <td className="num" data-label="Revenue">
                {fmt(p.revenue)}
              </td>
            ) : null}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/* The same question per ad. "Page B wins" and "page B wins on one ad out of
   six" are different findings, and the second one is a creative that suits a
   page rather than a page that is better. */
function AdTable({ result, keys }) {
  if (!result.ads.length) return <p className="pagetest__note">No clicks have been attributed to an ad yet.</p>;
  /* Four columns per page, so this is the one table here that outgrows the
     panel. It scrolls inside its own box rather than widening the page. */
  return (
    <div className="scroll-x">
      <table className="sheet sheet--cards">
        <thead>
          <tr>
            <th>Ad</th>
            {keys.map((k) => (
              <th key={k} className="num" colSpan={4}>
                Page {k}
              </th>
            ))}
          </tr>
          <tr>
            <th />
            {keys.map((k) => (
              <React.Fragment key={k}>
                <th className="num">Clicks</th>
                <th className="num">Opt-ins</th>
                <th className="num">Leads</th>
                <th className="num">Sales</th>
              </React.Fragment>
            ))}
          </tr>
        </thead>
        <tbody>
          {result.ads.map((row) => (
            <tr key={row.adNumber}>
              <td data-label="Ad">
                <code className="sheet__code">{row.adNumber}</code>
              </td>
              {keys.map((k) => {
                const cell = row.pages.find((p) => p.key === k) || {
                  clicks: 0,
                  optIns: 0,
                  leads: 0,
                  conversions: 0,
                };
                return (
                  <React.Fragment key={k}>
                    <td className="num" data-label={`${k} clicks`}>
                      {num(cell.clicks)}
                    </td>
                    <td className="num" data-label={`${k} opt-ins`}>
                      {num(cell.optIns)}
                    </td>
                    <td className="num num--lead" data-label={`${k} leads`}>
                      {num(cell.leads)}
                    </td>
                    {/* The sale is the point of the whole exercise, so it is
                        printed per ad as well as per page: one page winning
                        the leads and the other taking the sale is a finding,
                        not a rounding error. */}
                    <td className={cx("num", !cell.conversions && "num--nil")} data-label={`${k} sales`}>
                      {num(cell.conversions)}
                    </td>
                  </React.Fragment>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/* ==========================================================================
   THE ONE PLACE A PAGE TEST IS SET UP

   Exported, because the UTM Builder opens this same dialog. It used to have
   its own pair of URL boxes, which meant two editors for one thing and a
   build-time editor that only understood two pages. There is one editor and
   it is this.

   ranKeys is which pages have already taken a click, and null means "not
   known here" — the Builder has no click tally. Unknown is treated as
   "it ran", so Remove is simply not offered rather than offered wrongly: a
   letter freed from a page with history would hand a second landing page
   that page's leads.
   ========================================================================== */
/* One example per page rather than the same two repeated. Page C showing
   page B's placeholder reads as a filled-in field at a glance, which is the
   one thing a placeholder must never do. */
const URL_HINTS = ["https://consult.doctorfarmer.org/", "https://care.myhealthschool.in/", "https://", "https://"];
const NAME_HINTS = ["199 call", "Free quiz", "Video first", "Long form"];

export function SplitForm({ split, taken, ranKeys = null, onClose, onSave }) {
  const [draft, setDraft] = useState(() => ({
    ...split,
    pages: split.pages.map((p) => ({ ...p })),
  }));
  const code = draft.code.toUpperCase();
  const clash = taken.includes(code);
  const pages = draft.pages;
  const live = pages.filter((p) => p.weight > 0);
  /* Only the pages that are on have to be filled in. A page that is off keeps whatever
     it had — that is the point of retiring rather than deleting — and a
     half-written page nobody is sending clicks to is no reason to refuse
     the save. */
  const blank = live.filter((p) => !p.url.trim());
  const floor = split.id ? 1 : 2;
  const ok = isSplitCode(code) && !clash && live.length >= floor && !blank.length;
  /* A form nobody has typed in yet is not a form with mistakes in it. The
     empty dialog used to open with "A live page needs a URL" already in red
     under page A, which is a telling-off for having pressed New. The warning
     waits until there is something to be inconsistent with. */
  const started = Boolean(split.id) || pages.some((p) => p.url.trim() || p.label.trim()) || Boolean(draft.name.trim());
  /* And when Create is refused, it says which thing is missing rather than
     leaving a grey button and a guess. */
  const why = ok
    ? ""
    : !isSplitCode(code)
      ? "The code goes in the link, so it needs at least two letters or numbers."
      : clash
        ? "That code is already answering a link somewhere."
        : live.length < floor
          ? live.length
            ? "A test needs two pages on to compare."
            : "Every page is off. A link needs one page behind it."
          : `Page ${blank.map((p) => p.key).join(" and ")} still ${blank.length === 1 ? "needs a link" : "need links"}.`;
  /* The control is the first page still on, which is page A until page A
     is turned off. Every comparison on the result screen is against it. */
  const control = live[0] || null;

  const setPage = (key, patch) =>
    setDraft((d) => ({
      ...d,
      pages: d.pages.map((p) => (p.key === key ? { ...p, ...patch } : p)),
    }));

  /* Nobody types a set of numbers that happens to add to a hundred. One
     share is moved and the rest give way in the proportion they already
     had, so the total is a hundred by construction rather than by
     arithmetic. The maths lives in lib/splits.js, so the editor and the
     redirect cannot drift apart. */
  const onShare = (key, raw) => setDraft((d) => setShare(d, key, raw));
  const onLive = (key, on) => setDraft((d) => setPageLive(d, key, on));
  const onAdd = () => setDraft((d) => addPage(d));
  const onDrop = (key) => setDraft((d) => dropPage(d, key));
  /* The next letter going spare, which is also what the button says. */
  const room = freeKey(draft);

  return (
    <Modal
      title={split.id ? `Page test ${split.code}` : "New page test"}
      onClose={onClose}
      wide
      foot={
        <>
          <button type="button" className="btn btn--ghost" onClick={onClose}>
            Cancel
          </button>
          {why && started ? <span className="pagetest__sharehint">{why}</span> : null}
          <button type="button" className="btn btn--primary" disabled={!ok} onClick={() => onSave({ ...draft, code, pages })}>
            {split.id ? "Save" : "Create"}
          </button>
        </>
      }
    >
      <div className="grid-2">
        <Field label="Code" hint="Goes in the link — /go/SP1. Letters and numbers, no spaces.">
          <input
            value={draft.code}
            onChange={(e) =>
              setDraft((d) => ({
                ...d,
                code: e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ""),
              }))
            }
            placeholder="SP1"
            maxLength={12}
          />
          {draft.code && !isSplitCode(code) ? <p className="field__warn">Start with a letter, two characters or more.</p> : null}
          {clash ? (
            <p className="field__warn">
              Another page test already answers /go/{code} — in this funnel or another one. One link, one owner.
            </p>
          ) : null}
        </Field>
        <Field label="What is being tested" hint="For you, not for the link.">
          <input
            value={draft.name}
            onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))}
            placeholder="199 call page vs free quiz"
          />
        </Field>
      </div>

      {pages.map((p, i) => {
        const on = p.weight > 0;
        /* A page that has taken a click is never removed, only turned off. Its
           letter is already on leads in the sheet, and freeing that letter
           for a different page would give two landing pages one history. */
        const ran = ranKeys == null || ranKeys.includes(p.key);
        return (
          <div key={p.key} className={cx("pagetest__pageform", !on && "pagetest__pageform--off")}>
            <div className="pagetest__pagehead">
              <div className="section-title">
                Page {p.key}
                {control && p.key === control.key ? <span className="pagetest__control"> · control</span> : null}
              </div>
              <div className="row pagetest__pagetools">
                {on ? <b className="pagetest__sharenum">{p.weight}%</b> : <span className="pagetest__off">off</span>}
                <button
                  type="button"
                  className="btn btn--sm btn--quiet"
                  disabled={on && live.length <= 1}
                  title={on && live.length <= 1 ? "A link needs one page behind it" : ""}
                  onClick={() => onLive(p.key, !on)}
                >
                  {on ? "Turn off" : "Turn on"}
                </button>
                {!ran && pages.length > 2 ? (
                  <button type="button" className="btn btn--sm btn--quiet" onClick={() => onDrop(p.key)}>
                    Remove
                  </button>
                ) : null}
              </div>
            </div>
            <div className="grid-2">
              <Field label="Landing page URL">
                <input
                  value={p.url}
                  onChange={(e) => setPage(p.key, { url: e.target.value })}
                  placeholder={URL_HINTS[i] || "https://"}
                />
              </Field>
              <Field label="Name it" hint="Shown on the result instead of a bare letter.">
                <input
                  value={p.label}
                  onChange={(e) => setPage(p.key, { label: e.target.value })}
                  placeholder={NAME_HINTS[i] || `Page ${p.key}`}
                />
              </Field>
            </div>
            {on && live.length > 1 ? (
              <div className="row pagetest__weights">
                <input
                  type="range"
                  min={5}
                  max={90}
                  step={5}
                  value={Math.min(90, Math.max(5, p.weight))}
                  onChange={(e) => onShare(p.key, e.target.value)}
                  aria-label={`Share to page ${p.key}`}
                />
                <span className="pagetest__sharehint">share of the clicks</span>
              </div>
            ) : null}
            {on && started && !p.url.trim() ? <p className="field__warn">A live page needs a URL.</p> : null}
          </div>
        );
      })}

{/* A test opens as A against B, which is the test almost everybody
          means. The third and fourth are offered one at a time and by name,
          so the next step is a letter somebody can picture rather than "add
          a page" and a surprise. */}
      <div className="pagetest__addrow">
        {room ? (
          <button type="button" className="btn btn--ghost" onClick={onAdd}>
            <Plus size={12} /> Add page {room}
          </button>
        ) : (
          <span className="pagetest__sharehint">Four pages is the most.</span>
        )}
        <b className="pagetest__sharesum">{live.map((p) => `${p.key} ${p.weight}%`).join("  /  ")}</b>
      </div>
      <p className="pagetest__note">
        People are dealt in rounds, not by a coin toss: A's turns first, then B's, then C's. At 80/10/10 that is A eight
        times, then B, then C, and again — so every 20 people match the share.
      </p>
      <p className="pagetest__note">
        Turning a page off stops new people reaching it and keeps everything it already earned. The link in the ad never
        changes — only the pages behind it do.
      </p>

      <Field label="Notes">
        <textarea rows={2} value={draft.notes} onChange={(e) => setDraft((d) => ({ ...d, notes: e.target.value }))} />
      </Field>
    </Modal>
  );
}

/* ==========================================================================
   ONE TEST ON THE SCREEN

   Lifted out of the list so it can hold its own column state. A toggle per
   card rather than one for the whole screen: somebody opening the money on
   the test they are deciding today does not want it opened on the four they
   are not.
   ========================================================================== */
/* ==========================================================================
   HOW THE CLICKS ARE SHARED, AND THE HANDLE THAT CHANGES IT

   The share used to be settable only inside the Edit dialog, which meant
   opening a form, moving a slider, and pressing Save to do the one thing
   somebody does to a running test more often than anything else: send more
   of the traffic to the page that is working.

   So it is on the card, and it moves the moment it is dragged. One slider
   per live page, and the others give way in the proportion they already had
   — the arithmetic is setShare in lib/splits.js, the same function the
   dialog uses, so the two cannot drift apart and the total is always a
   hundred by construction.

   The bar above the sliders is the same numbers as a picture. It is there
   because "A 40% B 30% C 30%" is three numbers to add up and a bar is not.
   Colour is by LETTER, not by position, so retiring a page never repaints
   the ones that are left.
   ========================================================================== */
function ShareBar({ pages, locked = false }) {
  const live = pages.filter((p) => Number(p.weight) > 0);
  if (live.length < 2) return null;
  return (
    <div
      className={cx("sharebar", locked && "is-locked")}
      role="img"
      aria-label={live.map((p) => `${p.key} ${p.weight} per cent`).join(", ")}
    >
      {live.map((p) => (
        <div
          key={p.key}
          className="sharebar__seg"
          style={{ width: `${p.weight}%`, background: `var(--c-ring-${PAGE_KEYS.indexOf(p.key) + 1})` }}
        />
      ))}
    </div>
  );
}

/* The verdict as three or four words, for the closed row. Enough to know
   whether this test wants opening, and never enough to act on — acting on it
   needs the figures, and the figures are one click away. */
function chipOf(call) {
  if (call.only) return { text: `${call.only} only`, tone: "quiet" };
  if (call.state === "empty") return { text: "No clicks yet", tone: "quiet" };
  if (call.state === "thin") return { text: "Too early", tone: "quiet" };
  if (call.kill.length) return { text: `KILL ${call.kill.join(" ")}`, tone: "bad" };
  if (call.called) return { text: `${call.leader} wins`, tone: "good" };
  return { text: `${call.leader} ahead`, tone: "quiet" };
}

/* ==========================================================================
   ONE TEST, SHUT UNTIL IT IS WANTED

   Six tests on the old screen was six full tables stacked down the page, and
   finding the one that had changed meant scrolling past five that had not.
   So a test is a single line until it is opened: code, name, how much of it
   there is, and what it currently says. One open at a time, because two open
   tables is the thing this was built to stop.
   ========================================================================== */
/* "A 10% · B 80% · C 10%", live pages only. */
const sharesText = (pages) =>
  pages
    .filter((p) => Number(p.weight) > 0)
    .map((p) => `${p.key} ${p.weight}%`)
    .join(" · ");

function SplitRow({ result, base, ads, fmt, shadowed, open, onOpen, onEdit, onToggle, onRemove, onSaveShares }) {
  const [full, setFull] = useState(false);
  const split = result.split;
  const link = splitLink(base, split.code);
  /* The same link with sp_try=1: the redirect then picks a page by the shares
     as they are set right now — a fresh pick every time, not counted and not
     remembered — so you can try the link without the 30-day "same page as
     last time" rule, and without your own clicks landing in the numbers. */
  const tryLink = `${link}${link.includes("?") ? "&" : "?"}sp_try=1`;
  const anySpend = result.totals.spend > 0;
  const usedBy = (ads || []).filter((a) => a.splitCode === split.code);
  const call = splitCall(result);
  const chip = chipOf(call);
  const live = result.pages.filter((p) => p.weight > 0);

  /* SHARES AND ON/OFF ARE A DRAFT UNTIL SAVE.

     They used to apply the moment a slider moved, which on a live ad means a
     half-dragged slider was already steering paid clicks. Now the sliders,
     the typed figures and the switches change this card only — the bar and
     the table show what it will be — and nothing reaches the link until
     Save. Discard, closing the card or leaving the page drops the draft. */
  const [draft, setDraft] = useState(null);
  const [saved, setSaved] = useState("");
  useEffect(() => {
    if (!open) setDraft(null);
  }, [open]);
  const weightOf = (pages, key) => Number(pages.find((p) => p.key === key)?.weight) || 0;
  const dirty = Boolean(draft) && split.pages.some((p) => weightOf(draft, p.key) !== (Number(p.weight) || 0));
  const stage = (change) => {
    setSaved("");
    setDraft((d) => change({ ...split, pages: d || split.pages }).pages);
  };
  const onShare = (key, share) => stage((s) => setShare(s, key, share));
  const onLive = (key, on) => stage((s) => setPageLive(s, key, on));
  const discard = () => setDraft(null);
  const save = () => {
    if (!dirty) return setDraft(null);
    onSaveShares(Object.fromEntries(draft.map((p) => [p.key, Number(p.weight) || 0])));
    setSaved(sharesText(draft));
    setDraft(null);
  };
  /* Closing the tab or reloading with a draft open asks first. */
  useEffect(() => {
    if (!dirty) return undefined;
    const warn = (e) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);
  /* What the card shows: the saved test with the draft's shares laid over it. */
  const shown = useMemo(
    () =>
      draft
        ? { ...result, pages: result.pages.map((p) => ({ ...p, weight: weightOf(draft, p.key) })) }
        : result,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [draft, result],
  );

  return (
    <section className={cx("ptest", open && "is-open", !split.active && "is-paused")}>
      <button type="button" className="ptest__bar" onClick={onOpen} aria-expanded={open}>
        <ChevronRight size={14} className="ptest__chev" aria-hidden="true" />
        <code className="sheet__code">{split.code}</code>
        <b className="ptest__name">{splitTitle(split)}</b>
        <span className="ptest__facts">
          {live.length} page{live.length === 1 ? "" : "s"}
          <i>·</i>
          {num(result.totals.clicks)} clicks
          <i>·</i>
          {num(result.totals.leads)} leads
        </span>
        {split.active ? null : <span className="pagetest__off">paused</span>}
        <span className={cx("ptest__chip", `ptest__chip--${shadowed ? "bad" : chip.tone}`)}>
          {shadowed ? "Code taken" : chip.text}
        </span>
      </button>

      {open ? (
        <div className="ptest__body">
          {/* THE LINE THAT SAYS WHERE AND WHO.

              The link, the ads carrying it and the three buttons that change
              the test, all on one row. They were three stacked blocks and a
              bordered footer, which is four horizontal rules around eleven
              words. The buttons are here rather than on the closed line
              because none of them is a thing to press while scanning. */}
          <div className="ptest__top">
            <div className="pagetest__link">
              <UtmUrl url={link} />
              <CopyButton value={link} className="icon-btn" title="Copy the link" />
              <a
                className="btn btn--sm btn--quiet ptest__try"
                href={tryLink}
                target="_blank"
                rel="noreferrer"
                title="Opens the link by the shares saved now: a fresh pick each time, not counted in the clicks, and not remembered — unlike a real visitor, who is sent back to the same page for 30 days."
              >
                Try it
              </a>
            </div>
            <span className="ptest__ads" title={usedBy.map((a) => a.number).join(", ")}>
              {usedBy.length
                ? `${usedBy.length} ad${usedBy.length === 1 ? "" : "s"}: ${usedBy.map((a) => a.number).join(", ")}`
                : "no ads point here yet"}
            </span>
            <div className="row ptest__tools">
              <button type="button" className="btn btn--sm btn--ghost" onClick={onEdit}>
                Edit links &amp; pages
              </button>
              <button type="button" className="btn btn--sm btn--quiet" onClick={onToggle}>
                {split.active ? "Pause" : "Resume"}
              </button>
              <button type="button" className="btn btn--sm btn--quiet" onClick={onRemove} title="Delete this page test">
                <Trash2 size={13} />
              </button>
            </div>
          </div>

          {shadowed ? (
            <p className="ptest__shadow">
              <b>This link is answered by another funnel.</b> <code>/go/{split.code}</code> was claimed by a page test in a
              different funnel, and one link can only have one owner. Clicks on it go to that test's pages, so nothing below
              changes where anybody lands. Give this test a code no other funnel is using — under Edit links &amp; pages — and
              rebuild the ads that carry it.
            </p>
          ) : null}

          <Verdict result={result} call={call} />

          {/* The shares as a picture, directly above the rows that set them.
              No letters on it: the rows underneath carry the same colours
              and say the names in full. */}
          <ShareBar pages={shown.pages} locked={shadowed} />

          <PageTable
            result={shown}
            call={call}
            fmt={fmt}
            anySpend={anySpend}
            full={full}
            onShare={onShare}
            onLive={onLive}
            locked={shadowed}
          />

          {dirty ? (
            <div className="ptest__pending" role="status">
              <span>
                <b>Not saved.</b> The link still sends people <b>{sharesText(split.pages)}</b>. Save to change it to{" "}
                <b>{sharesText(draft)}</b> — leaving without saving discards this.
              </span>
              <span className="row ptest__pending-btns">
                <button type="button" className="btn btn--sm btn--ghost" onClick={discard}>
                  Discard
                </button>
                <button type="button" className="btn btn--sm btn--primary" onClick={save}>
                  Save
                </button>
              </span>
            </div>
          ) : saved ? (
            <p className="ptest__saved" role="status">
              Saved — new visitors are now sent <b>{saved}</b>, from the next click. Someone who already came through this link
              (you included) goes back to the same page for 30 days; use <b>Try it</b> to see the new shares.
            </p>
          ) : null}

          {/* Everything else this card can show, on one line rather than
              three. Each is a door, and a door is a word wide. */}
          <div className="ptest__foot">
            <button type="button" className="btn btn--sm btn--quiet" onClick={() => setFull((v) => !v)}>
              {full ? "Fewer columns" : "All the numbers"}
            </button>
            <Fold label="By ad" count={result.ads.length}>
              <AdTable result={result} keys={split.pages.map((p) => p.key)} />
            </Fold>
            <span className="ptest__footnote">
              {shadowed
                ? "Shares are locked while another funnel owns this code."
                : "Drag or double-click a share and the others give way; switch a page off and they take up its share. Nothing changes on the link until you press Save."}{" "}
              Step by step on A/B Testing.
              {full && anySpend ? " Spend is split between the pages by the clicks each one took." : ""}
            </span>
          </div>
        </div>
      ) : null}
    </section>
  );
}

export default function Splits({
  data,
  update,
  leadRows = [],
  spendRows = [],
  clicks = null,
  fmt = (n) => String(n),
  askConfirm,
  foreignCodes = null,
  /* `server` (rebuild phase 3): every test's result worked out on the server (figures.js
     splitsFigures) — given, the rows and clicks are not read here. */
  server = null,
}) {
  const [editing, setEditing] = useState(null);
  const splits = data.splits || [];
  const base = baseOf(data.settings);
  /* The resolved address, not the setting: an empty setting is answered by
     this browser tab, and that is the case worth catching. */
  const baseHost = privateBase(base);
  /* Which ads the last change of address repaired, so the screen can name
     them. Held rather than derived: afterwards there is nothing left to see. */
  const [repaired, setRepaired] = useState(null);
  /* Which test is open. The first one on load, because a screen that opens
     entirely shut is a screen that asks for a click before it says anything.
     Clicking the open one shuts it, so all-shut is reachable. */
  const [openId, setOpenId] = useState(() => splits[0]?.id || null);

  /* The card's Save: the shares it drafted (setShare / setPageLive, the same
     functions the dialog uses), written to the register in one go. Only the
     weights are taken, so a URL or name changed elsewhere meanwhile is kept.
     A page set to nought is off, not deleted — it keeps its clicks, its leads
     and its letter. publish() puts the new shares in front of the redirect on
     the same save, so they hold from the next click. */
  const saveShares = (split, weights) =>
    update((prev) => ({
      ...prev,
      splits: (prev.splits || []).map((s) =>
        s.id === split.id
          ? { ...s, pages: s.pages.map((p) => (p.key in weights ? { ...p, weight: weights[p.key] } : p)) }
          : s,
      ),
    }));

  /* Spend by ad NUMBER rather than by id: a click reports the number, which
     is the only thing the redirect ever sees of an ad. */
  const spendByAd = useMemo(() => {
    const map = new Map();
    (spendRows || []).forEach((r) => {
      if (!r.adNumber) return;
      const key = String(r.adNumber).toUpperCase();
      map.set(key, (map.get(key) || 0) + (Number(r.spend) || 0));
    });
    return map;
  }, [spendRows]);

  const results = useMemo(
    () =>
      server?.results ||
      splitResults(splits, {
        leads: leadRows,
        tally: clicks,
        spendByAd,
        codeByAd: codesByAd(data.ads),
        conversionValue: Number(data.settings?.conversionValue) || 0,
      }),
    [server, splits, leadRows, clicks, spendByAd, data.ads, data.settings],
  );

  const save = (split) =>
    update((prev) => {
      const list = prev.splits || [];
      const row = {
        ...split,
        id: split.id || uid("split"),
        created: split.created || todayIso(),
      };
      return {
        ...prev,
        splits: list.some((s) => s.id === row.id) ? list.map((s) => (s.id === row.id ? row : s)) : [...list, row],
      };
    });

  const remove = (split) =>
    askConfirm(`Delete page test ${split.code}? Any ad still pointing at /go/${split.code} will stop working.`, () =>
      update((prev) => ({
        ...prev,
        splits: (prev.splits || []).filter((s) => s.id !== split.id),
      })),
    );

  const toggle = (split) =>
    update((prev) => ({
      ...prev,
      splits: (prev.splits || []).map((s) => (s.id === split.id ? { ...s, active: !s.active } : s)),
    }));

  return (
    <div>
      <div className="page-head page-head--tight">
        <div>
          <h1 className="page-head__title">Page Tests</h1>
          <p className="page-head__sub">
            One link in the ad, up to four landing pages behind it. Every lead comes back carrying the page it came from, so the
            sheet can say which page earned it — and a page can be turned off without touching the link.
          </p>
        </div>
      </div>

      {/* New page test sits directly above the list it adds to, on the right,
          so the button and the place the new test appears are one glance.
          The next code is issued here as it is in the Builder — nobody has an
          opinion about whether this test is SP3 or SP4. */}
      <div className="ptest__actions">
        <button type="button" className="btn btn--primary" onClick={() => setEditing(emptySplit(nextSplitCode(splits, foreignCodes)))}>
          <Plus size={13} /> New page test
        </button>
      </div>

      {!splits.length ? (
        <Empty>
          No page tests yet. Make one, then pick it as the destination in the UTM Builder instead of the website — the ad gets a
          /go/ link and the split starts on the first click.
        </Empty>
      ) : null}

      <div className="ptest__list">
        {results.map((result) => (
          <SplitRow
            key={result.split.id}
            result={result}
            base={base}
            ads={data.ads}
            fmt={fmt}
            open={openId === result.split.id}
            onOpen={() => setOpenId((id) => (id === result.split.id ? null : result.split.id))}
            onEdit={() => setEditing(result.split)}
            onToggle={() => toggle(result.split)}
            onRemove={() => remove(result.split)}
            onSaveShares={(weights) => saveShares(result.split, weights)}
            shadowed={Boolean(foreignCodes?.has(String(result.split.code).toUpperCase()))}
          />
        ))}
      </div>

      <section className="panel panel--pad pagetest__base">
        <div className="section-title">Where the link is answered</div>
        <Field
          label="Redirect address"
          hint="Blank means wherever this app is open — which is this computer while you are building here. Whatever is resolved goes into the ad's link, so it has to be an address a stranger's phone can reach, and one that never sleeps: a click that waits for a sleeping server is a click you paid for twice."
        >
          <input
            value={data.settings?.splitBase || ""}
            onChange={(e) =>
              update((prev) => ({
                ...prev,
                settings: {
                  ...prev.settings,
                  splitBase: e.target.value.trim(),
                },
              }))
            }
            /* On blur, not on change: every keystroke of a half-typed
               address would otherwise be treated as a real one, and
               "https://go.doctorfarmer.or" has a dot in it like any other. */
            onBlur={(e) => {
              const next = e.target.value.trim();
              if (!next || privateBase(next)) return;
              update((prev) => {
                const { ads, fixed } = repairSplitLinks(prev, next);
                if (!fixed.length) return prev;
                setRepaired(fixed);
                return { ...prev, ads };
              });
            }}
            placeholder={typeof window === "undefined" ? "" : window.location.origin}
          />
          {/* Said here as well as in the Builder, because this is the field
              the Builder sends people to. Blank is not treated as innocent:
              blank resolves to this browser's address, and on a machine
              where the app is being built that address is localhost. */}
          {baseHost ? (
            <p className="field__warn">
              <b>{baseHost} is not an address an ad can use.</b>{" "}
              {data.settings?.splitBase
                ? "Only this computer can reach it."
                : "Blank means wherever this app is open, and right now that is this computer."}{" "}
              The Builder will not build a page-test ad until this is the address Animus is reachable at.
            </p>
          ) : null}
          {/* The sweep is silent otherwise, and a link that changed under an
              ad is exactly the thing somebody needs telling about: those ads
              have to be copied into Meta again. */}
          {!baseHost && repaired?.length ? (
            <p className="field__hint">
              <b>
                {repaired.length} {repaired.length === 1 ? "ad was" : "ads were"} pointing at an address only this
                computer could reach
              </b>{" "}
              — {repaired.join(", ")}. {repaired.length === 1 ? "Its link has" : "Their links have"} been rebuilt with
              this address. Copy {repaired.length === 1 ? "it" : "them"} into Meta from the register.
            </p>
          ) : null}
        </Field>
        <p className="pagetest__note">
          Changing this does not change the ads already built. They carry the address they were built with, which is what keeps a
          live test running when this field is edited.
        </p>
      </section>

      {editing ? (
        <SplitForm
          split={editing}
          /* Every code already spoken for, this funnel's and any other's.
             The check used to see only this register, which is how two
             funnels came to own one link. */
          taken={[...splits.filter((s) => s.id !== editing.id).map((s) => s.code), ...(foreignCodes || [])]}
          ranKeys={(results.find((r) => r.split.id === editing.id)?.pages || [])
            .filter((p) => p.clicks > 0)
            .map((p) => p.key)}
          onClose={() => setEditing(null)}
          onSave={(next) => {
            save(next);
            setEditing(null);
          }}
        />
      ) : null}
    </div>
  );
}
