import Select from '../../Select.jsx'
import React, { useMemo, useState } from "react";
import { Plus, Trash2, Sparkles, ArrowUpRight, Link2, Pencil, ChevronRight } from "lucide-react";
import { IDEA_STATUSES, PEOPLE_LISTS, addName, namesIn, numPart, removeName, renameName, uid } from "../lib/model.js";
import { knownValues } from "../lib/creative.js";
import { TESTIMONIAL_MIN_LEADS, baselinePayRate, codeRollup, storyVerdict, testimonialRollup } from "../lib/rollup.js";
import CodeRollup from "../ui/coderollup.jsx";
import { standingOf } from "../lib/lifetime.js";
import Score from "../ui/score.jsx";
import { Empty, Field, Modal, cx, useLocalRange, useLocalToggle } from "../ui/bits.jsx";
import { aggregate, filterByDate } from "../lib/leads.js";
import { aggregateSpend, filterSpendByDate } from "../lib/spend.js";
import { buildPresets, todayIso } from "../lib/daterange.js";
import PageInfo from "../ui/pageinfo.jsx";
import SpanPicker from "../ui/spanpicker.jsx";

/* ==========================================================================
   STRATEGY

   Two tabs. The budget plan — where the money goes to reach a number of paid
   leads — is what this page is opened for, so it comes first. Creative holds
   the rest: the angle × format pairs not shot yet, what each angle and
   format earns, how the testimonials pay, the codes and the idea
   board.
   ========================================================================== */

const MONEY = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 });

/* -------------------------------------------------------------------------
   Codes

   THREE THINGS ABOUT A CREATIVE, NOT TWO.

   Who it is talking to, what it argues, and how it looks. The angle and the
   format were the whole description, and two ads making the same argument in
   the same shape — one to a newly diagnosed patient, one to the son deciding
   for his father — came out as the same ad. The one that pays tells you who
   to make the next one for.

   "Concept" is called Angle here now, because that is the word on the sheet
   these are planned in and a code list that disagrees with the sheet it is
   copied from is a code list nobody trusts. The codes themselves are
   untouched — C1 is still C1 in every ad name ever written, and renaming the
   letter would have renamed four hundred ads to say the same thing.
   ------------------------------------------------------------------------- */

export const CODE_KINDS = {
  persona: { prefix: "P", title: "Persona codes", blank: "New persona…", list: "personas", one: "persona" },
  concept: { prefix: "C", title: "Angle codes", blank: "New angle…", list: "concepts", one: "angle" },
  format: { prefix: "F", title: "Format codes", blank: "New format…", list: "formats", one: "format" },
};

/* CONNECTING A CODE TO ADS THAT ARE ALREADY RUNNING.

   A code written today describes ads made before it existed. The Builder puts
   the code in the name of an ad it makes, which is no help at all to the
   forty already on air — and those are the ones with the figures. Without
   this, a new angle has to earn its evidence from scratch while the evidence
   is already sitting in the register under no code at all.

   It sets the code on the ad's own record and leaves its Meta name alone.
   The rollups read the record — see entities.js — so the ad starts counting
   towards the code at once, and nothing has to be renamed in Ads Manager,
   which is the one thing this app cannot do for you. */
function ConnectAds({ kind, code, label, one, ads, onConnect, onClose }) {
  const [term, setTerm] = useState("");
  const [picked, setPicked] = useState(() => new Set());
  /* ONLY THE ONES NOBODY HAS ANSWERED FOR.

     A hundred and seventy ads, sixty shown, one editor at a time: without
     this the job is to remember which of them you have already done, which
     is the job the register is supposed to be doing. On by default,
     because the first pass is always the empty ones; off shows everything,
     including what would be overwritten. */
  const [emptyOnly, setEmptyOnly] = useState(true);
  const field = kind;
  const want = term.trim().toUpperCase();
  const blank = ads.filter((a) => !String(a[field] || "").trim()).length;
  const matching = ads.filter(
    (a) =>
      (!want ||
        String(a.number).toUpperCase().includes(want) ||
        String(a.adName || "").toUpperCase().includes(want)) &&
      (!emptyOnly || !String(a[field] || "").trim() || picked.has(a.id))
  );
  const list = matching.slice(0, 60);
  const more = matching.length - list.length;
  const toggle = (id) =>
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <div className="codeconnect">
      <div className="codeconnect__head">
        {/* A code has a label; a name is its own label, and "Muthu · Muthu"
            is the screen talking to itself. */}
        <b>Put {label && label !== code ? `${code} · ${label}` : code} on which ads?</b>
        <input
          className="input input--code"
          value={term}
          onChange={(e) => setTerm(e.target.value)}
          placeholder="AD045, or part of a name"
        />
        {blank > 0 && (
          <button
            type="button"
            className={cx("btn btn--ghost btn--sm", emptyOnly && "btn--on")}
            onClick={() => setEmptyOnly((v) => !v)}
            title={
              emptyOnly
                ? `Showing the ${blank} with no ${one} yet. Turn off to see every ad, including ones this would overwrite.`
                : `Show only the ${blank} with no ${one} yet`
            }
          >
            {emptyOnly ? `Without ${one} · ${blank}` : `Without ${one}`}
          </button>
        )}
      </div>
      {list.length === 0 ? (
        <p className="hint" style={{ margin: 0 }}>
          No ad in the register matches “{term.trim()}”.
        </p>
      ) : (
        <>
        <div className="codeconnect__list">
          {list.map((a) => {
            const has = a[field];
            return (
              <button
                key={a.id}
                type="button"
                className={cx("codeconnect__ad", picked.has(a.id) && "is-on")}
                onClick={() => toggle(a.id)}
              >
                <b>{a.number}</b>
                <span>{a.adName || "—"}</span>
                {/* What it already carries, so replacing one is a thing you
                    chose rather than a thing that happened to you. Named by
                    the thing itself — "no code" meant nothing on a list of
                    editors, and not much on a list of personas either. */}
                <em>{has ? (has === code ? `already ${code}` : `now ${has}`) : `no ${one}`}</em>
              </button>
            );
          })}
        </div>
        {/* How many it is not showing, because a list that quietly stops at
            sixty reads as a list that has ended. */}
        {more > 0 && (
          <p className="hint" style={{ margin: "6px 0 0" }}>
            {more} more match — narrow it with the box above.
          </p>
        )}
        </>
      )}
      <div className="codeconnect__do">
        <button
          type="button"
          className="btn btn--sm"
          disabled={picked.size === 0}
          onClick={() => {
            onConnect([...picked]);
            onClose();
          }}
        >
          Connect {picked.size || ""} {picked.size === 1 ? "ad" : "ads"}
        </button>
        <button type="button" className="btn btn--quiet btn--sm" onClick={onClose}>
          Cancel
        </button>
      </div>
    </div>
  );
}

export function CodeColumn({ kind, items, ads, onAdd, onRemove, onConnect }) {
  const [label, setLabel] = useState("");
  const [connecting, setConnecting] = useState(null);
  const spec = CODE_KINDS[kind];
  const prefix = spec.prefix;

  function submit(e) {
    e.preventDefault();
    const v = label.trim();
    if (!v) return;
    onAdd(prefix + (Math.max(0, ...items.map((i) => numPart(i.code))) + 1), v);
    setLabel("");
  }

  const countFor = (code) => (ads || []).filter((a) => a[kind] === code).length;

  return (
    <div>
      <div className="section-title">{spec.title}</div>
      <div className="code-list">
        {items.map((item) => {
          const on = countFor(item.code);
          return (
            <div key={item.code}>
              <div className={kind === "format" ? "code-item code-item--format" : "code-item"}>
                <span className="code-item__code">{item.code}</span>
                <span className="code-item__label">{item.label}</span>
                {/* How many ads are carrying it, which is the only thing that
                    tells a code being used from a code somebody typed once. */}
                {on > 0 && <span className="code-item__on">{on} ad{on === 1 ? "" : "s"}</span>}
                <button
                  type="button"
                  className="icon-btn icon-btn--light"
                  title={`Put ${item.code} on ads that are already running`}
                  onClick={() => setConnecting(connecting === item.code ? null : item.code)}
                >
                  <Link2 size={13} />
                </button>
                {item.isCustom ? (
                  <button
                    type="button"
                    className="icon-btn icon-btn--light icon-btn--danger"
                    title="Delete"
                    onClick={() => onRemove(item.code)}
                  >
                    <Trash2 size={13} />
                  </button>
                ) : (
                  <span className="code-item__core">core</span>
                )}
              </div>
              {connecting === item.code && (
                <ConnectAds
                  kind={kind}
                  code={item.code}
                  label={item.label}
                  one={spec.one}
                  ads={ads || []}
                  onConnect={(ids) => onConnect(kind, item.code, ids)}
                  onClose={() => setConnecting(null)}
                />
              )}
            </div>
          );
        })}
      </div>
      <form className="row" style={{ flexWrap: "nowrap" }} onSubmit={submit}>
        <input className="input" value={label} onChange={(e) => setLabel(e.target.value)} placeholder={spec.blank} />
        <button type="submit" className="btn btn--ghost">
          <Plus size={14} />
        </button>
      </form>
    </div>
  );
}

/* -------------------------------------------------------------------------
   THE PEOPLE — editors and agencies, kept the way the codes are

   An angle has a list because a value several screens have to agree about
   cannot live only in whatever somebody last typed into a box. An editor is
   the same value with a spelling for a key instead of a letter and a number,
   and ten of them hand in work every week.

   RENAMING IS WHY THIS IS A LIST AND NOT A HISTORY. Correcting Micheal to
   Michael here corrects it on every ad carrying it, so the scoreboard stops
   reading as two editors — one with the work and one with the name. Nothing
   on the ad's own name changes; these have never been part of one.

   Removing takes the name off the list and leaves the ads exactly as they
   are. It stops being offered; it does not stop being true.
   ------------------------------------------------------------------------- */
export function PeopleColumn({ spec, data, update, onConnect }) {
  const [adding, setAdding] = useState("");
  const [editing, setEditing] = useState(null);
  const [draft, setDraft] = useState("");
  const [connecting, setConnecting] = useState(null);

  const names = namesIn(data, spec.key);
  const countFor = (name) =>
    (data.ads || []).filter((a) => String(a[spec.key] || "").trim().toLowerCase() === name.toLowerCase()).length;

  /* Names on an ad that nobody has put on the list — recorded before it
      existed, or added in passing through a picker. Offered as one click
      rather than as a thing to retype, because retyping is how the second
      spelling gets in. */
  const strays = knownValues(data, spec.key).filter((v) => !names.some((n) => n.toLowerCase() === v.toLowerCase()));

  function submit(e) {
    e.preventDefault();
    const v = adding.trim();
    if (!v) return;
    update((prev) => addName(prev, spec.key, v));
    setAdding("");
  }

  function commitRename(was) {
    const v = draft.trim();
    setEditing(null);
    setDraft("");
    if (v && v !== was) update((prev) => renameName(prev, spec.key, was, v));
  }

  return (
    <div>
      <div className="section-title">{spec.title}</div>
      <div className="code-list">
        {names.length === 0 && (
          <p className="hint" style={{ margin: "0 0 8px" }}>
            {spec.hint}
          </p>
        )}
        {names.map((name) => {
          const on = countFor(name);
          return (
            <div key={name}>
            <div className="code-item code-item--person">
              {editing === name ? (
                <input
                  /* eslint-disable-next-line jsx-a11y/no-autofocus */
                  autoFocus
                  className="input input--sm"
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  onBlur={() => commitRename(name)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") e.currentTarget.blur();
                    if (e.key === "Escape") {
                      setEditing(null);
                      setDraft("");
                    }
                  }}
                />
              ) : (
                <span className="code-item__label">{name}</span>
              )}
              {on > 0 && (
                <span className="code-item__on">
                  {on} ad{on === 1 ? "" : "s"}
                </span>
              )}
              {/* PUT A NAME ON ADS THAT ARE ALREADY RUNNING. The same
                  control the codes have, for the same reason: the ads with
                  the figures on them were made before anybody wrote down
                  who made them, and those are the ones worth knowing. */}
              <button
                type="button"
                className="icon-btn icon-btn--light"
                title={`Put ${name} on ads that are already running`}
                onClick={() => setConnecting(connecting === name ? null : name)}
              >
                <Link2 size={13} />
              </button>
              <button
                type="button"
                className="icon-btn icon-btn--light"
                title={`Rename — every ad carrying ${name} comes with it`}
                onClick={() => {
                  setEditing(name);
                  setDraft(name);
                }}
              >
                <Pencil size={13} />
              </button>
              <button
                type="button"
                className="icon-btn icon-btn--light icon-btn--danger"
                title={on > 0 ? `Stop offering ${name}. The ${on} ad${on === 1 ? "" : "s"} carrying it keep it.` : "Delete"}
                onClick={() => update((prev) => removeName(prev, spec.key, name))}
              >
                <Trash2 size={13} />
              </button>
            </div>
            {connecting === name && (
              <ConnectAds
                kind={spec.key}
                code={name}
                label={name}
                one={spec.one}
                ads={data.ads || []}
                onConnect={(ids) => onConnect(spec.key, name, ids)}
                onClose={() => setConnecting(null)}
              />
            )}
            </div>
          );
        })}
      </div>

      {strays.length > 0 && (
        <p className="hint" style={{ margin: "0 0 8px" }}>
          On ads but not on the list:{" "}
          {strays.map((v) => (
            <button
              key={v}
              type="button"
              className="btn btn--quiet btn--sm"
              title={`Put ${v} on the list`}
              onClick={() => update((prev) => addName(prev, spec.key, v))}
            >
              <Plus size={11} /> {v}
            </button>
          ))}
        </p>
      )}

      <form className="row" style={{ flexWrap: "nowrap" }} onSubmit={submit}>
        <input className="input" value={adding} onChange={(e) => setAdding(e.target.value)} placeholder={spec.blank} />
        <button type="submit" className="btn btn--ghost">
          <Plus size={14} />
        </button>
      </form>
    </div>
  );
}

/* -------------------------------------------------------------------------
   Ideas
   ------------------------------------------------------------------------- */

export function IdeaForm({ initial, onClose, onSave, onDelete, onPromote }) {
  const [title, setTitle] = useState(initial?.title || "");
  const [notes, setNotes] = useState(initial?.notes || "");
  const [status, setStatus] = useState(initial?.status || "Idea");

  function handleSubmit(e) {
    e.preventDefault();
    if (!title.trim()) return;
    onSave({
      id: initial?.id || uid("idea"),
      title: title.trim(),
      notes,
      status,
      createdAt: initial?.createdAt || new Date().toISOString(),
    });
  }

  return (
    <Modal
      title={initial ? "Edit idea" : "New idea"}
      onClose={onClose}
      foot={
        <>
          {onDelete ? (
            <button type="button" className="btn btn--danger" onClick={onDelete}>
              <Trash2 size={13} /> Delete
            </button>
          ) : (
            <span />
          )}
          <div className="row">
            <button type="button" className="btn btn--ghost" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" form="idea-form" className="btn btn--primary">
              Save
            </button>
          </div>
        </>
      }
    >
      <form id="idea-form" onSubmit={handleSubmit} className="stack">
        <Field label="Title">
          {/* eslint-disable-next-line jsx-a11y/no-autofocus */}
          <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} autoFocus />
        </Field>
        <Field label="Angle / notes">
          <textarea className="textarea" rows={5} value={notes} onChange={(e) => setNotes(e.target.value)} />
        </Field>
        <Field label="Status">
          <Select className="select" value={status} onChange={(e) => setStatus(e.target.value)}>
            {IDEA_STATUSES.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </Select>
        </Field>

        {onPromote && (
          <div className="linkbox">
            <div className="linkbox__head">
              <span className="section-title" style={{ margin: 0, fontSize: 10 }}>
                <Sparkles size={13} /> Ready to test?
              </span>
              <button type="button" className="btn btn--ghost btn--sm" onClick={() => onPromote(title.trim())}>
                <ArrowUpRight size={12} /> Make it a concept
              </button>
            </div>
            <p style={{ margin: 0, fontSize: 12, color: "var(--graphite)" }}>
              Gives it the next free C-code so ads can be named against it. The idea stays on the board.
            </p>
          </div>
        )}
      </form>
    </Modal>
  );
}

/* -------------------------------------------------------------------------
   Testimonials

   Rolled up by version rather than by ad, because one story becomes several
   ads as it is copied between sets. Ranked by how many of its leads actually
   paid: a testimonial's job is not to be watched, it is to convince, and
   payment is the only place that shows.
   ------------------------------------------------------------------------- */

export function Testimonials({ rows, onExplore }) {
  const baseline = useMemo(() => baselinePayRate(rows), [rows]);
  /* TWENTY-TWO ROWS, NINE OF WHICH SAY SO LITTLE THEY PRINT TOO EARLY.

     The table is ranked by pay rate and a story under the bar has no pay
     rate worth ranking — it is at the bottom saying nothing, nine rows of
     scrolling between the figures above and the lists below. Still here,
     one line away, because a story nobody has spent on is a thing worth
     noticing; just not nine times every visit. */
  const [tail, setTail] = useState(false);
  if (!rows.length) return null;

  const judged = rows.filter((r) => r.leads >= TESTIMONIAL_MIN_LEADS);
  const waiting = rows.filter((r) => r.leads < TESTIMONIAL_MIN_LEADS);
  const shown = tail ? rows : judged;
  const best = rows.find((r) => standingOf(storyVerdict(r, rows)).tier === "best");

  return (
    <>
      <div className="section-title" style={{ marginTop: 30 }}>
        Testimonials · {rows.length} stories across {rows.reduce((n, r) => n + r.count, 0)} ads
      </div>
      <p className="hint" style={{ margin: "0 0 10px" }}>
        One story is often several ads — V5 runs in the testimonial set and again in the winner set — so these are
        grouped by version. Ranked by the share of opt-ins that paid, which is the only thing a testimonial is for.
        {best && ` ${best.version} is the one to cut more of.`}
      </p>
      <div className="ledger scroll-x">
        <table className="sheet sheet--perf sheet--stack">
          <thead>
            <tr>
              <th>Version</th>
              <th className="num">Ads</th>
              <th className="num">Opt-ins</th>
              <th className="num">Leads</th>
              <th className="num" title="Share of this story's opt-ins that went on to pay">
                Pay rate
              </th>
              <th className="num">Revenue</th>
              <th title="The same 1-100 score as every ad — each story against all the testimonial stories together.">Score</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((r) => {
              const v = storyVerdict(r, rows);
              const width = baseline ? Math.min(100, (r.payRate / (baseline * 2)) * 100) : 0;
              return (
                <tr key={r.version} onClick={() => onExplore?.(r.version)} style={{ cursor: "pointer" }}>
                  <td>
                    <span className="tst__v">{r.version}</span>
                    {r.live > 0 && <span className="tst__live"> {r.live} live</span>}
                    {r.payRate != null && r.leads >= TESTIMONIAL_MIN_LEADS && (
                      <span className="rollup__bar" style={{ width: `${Math.max(2, width)}%` }} />
                    )}
                  </td>
                  <td className="num" data-label="Ads">{r.count}</td>
                  <td data-label="Opt-ins" className={cx("num", r.leads ? "num--lead" : "num--nil")}>{r.leads}</td>
                  <td data-label="Leads" className={cx("num", r.paid ? "num--good" : "num--nil")}>{r.paid}</td>
                  <td data-label="Pay rate" className={cx("num", !r.payRate && "num--nil")}>
                    {r.payRate == null ? "—" : `${(r.payRate * 100).toFixed(0)}%`}
                  </td>
                  <td data-label="Revenue" className={cx("num", !r.revenue && "num--nil")}>{r.revenue ? MONEY.format(r.revenue) : "—"}</td>
                  <td data-label="Score">
                    <Score v={v} />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {waiting.length > 0 && (
        <button type="button" className="btn btn--quiet btn--sm" onClick={() => setTail((v) => !v)}>
          {tail
            ? `Hide the ${waiting.length} under ${TESTIMONIAL_MIN_LEADS} opt-ins`
            : `${waiting.length} more, all under ${TESTIMONIAL_MIN_LEADS} opt-ins — too early to rank`}
        </button>
      )}
    </>
  );
}

/* -------------------------------------------------------------------------
   PUT AWAY WHAT IS NOT READ EVERY TIME

   This tab had everything at once: what has not been shot, three rollups,
   every testimonial ever cut, the three code lists, the editors, the
   agencies and the idea board — a page you scroll past four times to reach
   the thing you came for.

   The figures stay out. The lists are a setting: you open them when you
   add an angle or an editor, which is not most visits, and the bar says
   how many are in there so putting them away hides nothing.
   ------------------------------------------------------------------------- */
export function Tucked({ label, count, children, open: initial = false }) {
  const [open, setOpen] = useState(initial);
  return (
    <div className={cx("fold fold--page", open && "is-open")} style={{ marginTop: 30 }}>
      <button type="button" className="fold__tab" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <ChevronRight size={13} />
        {label}
        {count != null && <b>{count}</b>}
      </button>
      {open && <div className="fold__body">{children}</div>}
    </div>
  );
}

/* -------------------------------------------------------------------------
   Screen
   ------------------------------------------------------------------------- */

export default function CreativeCodes({ data, update, askConfirm, leadAgg, spendAgg, leadRows, spendRows, onExplore }) {
  const [ideaModal, setIdeaModal] = useState(null);
  const [toast, setToast] = useState("");

  /* THIS TAB'S DATES.

     Every figure here — the three rollups, the testimonials — reads the
     same window. All time until a span is picked, and remembered like the
     other pages' pickers. The window is applied to the rows here rather
     than handed in, because the tab beside it reads its own.

     The key is the one this had when it lived on Strategy, so a span
     somebody picked last week is still picked. */
  const [{ from, to }, setRange] = useLocalRange("adfarmer.creativeRange", () => buildPresets(todayIso()));
  const leadBounds = useMemo(() => {
    const dated = (leadRows || []).map((r) => r.iso).filter(Boolean).sort();
    return dated.length ? { min: dated[0], max: dated[dated.length - 1] } : {};
  }, [leadRows]);
  const windowed = useMemo(() => {
    if (!from && !to) return { leads: leadAgg, spend: spendAgg };
    const leads = filterByDate(leadRows || [], from, to).rows;
    const spend = filterSpendByDate(spendRows || [], from, to);
    return {
      leads: leads.length ? aggregate(leads, data) : null,
      spend: spend.length ? aggregateSpend(spend, data) : null,
    };
  }, [from, to, leadRows, spendRows, data, leadAgg, spendAgg]);
  const { leads: leadsIn, spend: spendIn } = windowed;

  const testimonials = useMemo(() => testimonialRollup(data, leadsIn, spendIn), [data, leadsIn, spendIn]);
  // Moved here from Results, and read over the tab's dates like everything else on it.
  const personaRows = useMemo(() => codeRollup(data, "persona", leadsIn, spendIn), [data, leadsIn, spendIn]);
  const conceptRows = useMemo(() => codeRollup(data, "concept", leadsIn, spendIn), [data, leadsIn, spendIn]);
  const formatRows = useMemo(() => codeRollup(data, "format", leadsIn, spendIn), [data, leadsIn, spendIn]);
  const categoryRows = useMemo(() => codeRollup(data, "category", leadsIn, spendIn), [data, leadsIn, spendIn]);
  const avatarRows = useMemo(() => codeRollup(data, "avatar", leadsIn, spendIn), [data, leadsIn, spendIn]);

  /* One shape for three lists — see CODE_KINDS. Three copies of add and
     three of remove is three places for them to stop agreeing. */
  const listOf = (kind) => CODE_KINDS[kind].list;
  function addCode(kind, code, label) {
    const list = listOf(kind);
    update((prev) => ({ ...prev, [list]: [...(prev[list] || []), { code, label, isCustom: true }] }));
  }
  function removeCode(kind, code) {
    const list = listOf(kind);
    update((prev) => ({ ...prev, [list]: (prev[list] || []).filter((c) => c.code !== code) }));
  }
  /* See CONNECTING A CODE TO ADS THAT ARE ALREADY RUNNING. The code goes
     on the ad's own record; its Meta name is left exactly as it is. */
  function connectCode(kind, code, ids) {
    const want = new Set(ids);
    update((prev) => ({ ...prev, ads: prev.ads.map((ad) => (want.has(ad.id) ? { ...ad, [kind]: code } : ad)) }));
    setToast(`${code} is on ${ids.length} ad${ids.length === 1 ? "" : "s"}`);
    setTimeout(() => setToast(""), 2600);
  }
  const addConcept = (code, label) => addCode("concept", code, label);
  function saveIdea(idea) {
    update((prev) => {
      const exists = prev.ideas.some((i) => i.id === idea.id);
      return { ...prev, ideas: exists ? prev.ideas.map((i) => (i.id === idea.id ? idea : i)) : [...prev.ideas, idea] };
    });
    setIdeaModal(null);
  }
  function promote(label) {
    if (!label) return;
    const code = "C" + (Math.max(0, ...data.concepts.map((c) => numPart(c.code))) + 1);
    addConcept(code, label);
    setIdeaModal(null);
    setToast(`${label} is now ${code}`);
    setTimeout(() => setToast(""), 2600);
  }

  return (
    <div>
      <div className="page-head page-head--tight">
        <PageInfo page="codes" />
        <div>
          <div className="eyebrow">What it argues, and who it argues it to</div>
          <h1 className="page-head__title">Angles &amp; stories</h1>
        </div>
        <div className="row page-head__tools">
          <div className="row page-head__group">
          </div>
          <div className="row page-head__group page-head__dates">
            <SpanPicker from={from} to={to} onChange={(a, b) => setRange(a, b)} bounds={leadBounds} />
          </div>
        </div>
      </div>

      {/* THE LISTS COME FIRST, SHUT.

          They are a setting, and a setting belongs where you would go
          looking for one rather than at the bottom of everything the
          page is actually for. Closed it is a single bar under the
          title, which costs the figures one line; open, it is the first
          thing on the screen, which is what you wanted when you opened
          it. */}
      <Tucked
        label={`Codes and people — the lists the rest of the app reads`}
        count={(data.personas || []).length + data.concepts.length + data.formats.length + namesIn(data, "editor").length + namesIn(data, "agency").length}
      >
      <div className="grid-3" style={{ gap: 26 }}>
        <CodeColumn
          kind="persona"
          items={data.personas || []}
          ads={data.ads}
          onAdd={(c, l) => addCode("persona", c, l)}
          onRemove={(c) => removeCode("persona", c)}
          onConnect={connectCode}
        />
        <CodeColumn
          kind="concept"
          items={data.concepts}
          ads={data.ads}
          onAdd={addConcept}
          onRemove={(c) => removeCode("concept", c)}
          onConnect={connectCode}
        />
        <CodeColumn
          kind="format"
          items={data.formats}
          ads={data.ads}
          onAdd={(c, l) => addCode("format", c, l)}
          onRemove={(c) => removeCode("format", c)}
          onConnect={connectCode}
        />
      </div>

      {/* THE PEOPLE, BESIDE THE CODES. Who cuts the films and who briefs
          them are facts the whole app has to agree about, exactly like
          an angle — so they are kept the same way and in the same
          place, rather than living in whatever somebody last typed. */}
      <div className="grid-2" style={{ gap: 26, marginTop: 30 }}>
        {PEOPLE_LISTS.map((spec) => (
          <PeopleColumn key={spec.key} spec={spec} data={data} update={update} onConnect={connectCode} />
        ))}
      </div>
      </Tucked>


      {/* Who it is for, what it argues, how it looks — in the order
          the plan is written in, and the order the name is built in. */}
      <div className="rollups">
        <CodeRollup kind="persona" rows={personaRows} fmt={MONEY} />
        <CodeRollup kind="concept" rows={conceptRows} fmt={MONEY} />
        <CodeRollup kind="format" rows={formatRows} fmt={MONEY} />
        <CodeRollup kind="category" rows={categoryRows} fmt={MONEY} />
        <CodeRollup kind="avatar" rows={avatarRows} fmt={MONEY} />
      </div>

      <Testimonials rows={testimonials} onExplore={onExplore} />


      <div className="section-title" style={{ marginTop: 30 }}>
        Idea board
        <button type="button" className="btn btn--ghost btn--sm" onClick={() => setIdeaModal("new")}>
          <Plus size={13} /> New idea
        </button>
      </div>

      {data.ideas.length === 0 ? (
        <Empty>Nothing parked. Put an angle here before it is scripted, and promote it to a concept when it is ready.</Empty>
      ) : (
        <div className="idea-grid">
          {data.ideas.map((idea) => (
            <button key={idea.id} type="button" className="idea" onClick={() => setIdeaModal(idea)}>
              <span className="idea__top">
                <span className="idea__title">{idea.title}</span>
                <span className="tag tag--plain">{idea.status}</span>
              </span>
              {idea.notes && <span className="idea__notes">{idea.notes}</span>}
            </button>
          ))}
        </div>
      )}

      {ideaModal && (
        <IdeaForm
          initial={ideaModal === "new" ? null : ideaModal}
          onClose={() => setIdeaModal(null)}
          onSave={saveIdea}
          onPromote={promote}
          onDelete={
            ideaModal !== "new"
              ? () =>
                  askConfirm("Delete this idea?", () => {
                    update((prev) => ({ ...prev, ideas: prev.ideas.filter((i) => i.id !== ideaModal.id) }));
                    setIdeaModal(null);
                  })
              : null
          }
        />
      )}

      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}
