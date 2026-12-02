import React, { useState } from "react";
import { ROAS_OK } from "../lib/roas.js";
import { Loader2, Play, X } from "lucide-react";
import { kindLabel } from "../lib/model.js";
import { loadAdPreview } from "../lib/store.js";
import { CodeRail, cx } from "./bits.jsx";
import Score from "./score.jsx";

/* ==========================================================================
   THE WALL — every creative as the thing it is

   A table is the right shape for comparing figures and the wrong one for
   remembering which film is which. AD067 against AD080 against AD098 is
   three rows that look identical; the same three as pictures are the walking
   doctor, the clinic-table one, and the one with the glucometer, and a
   person knows instantly which they are being asked about.

   So: the frame Meta publishes, and under it everything the register knows
   about that piece of work — who cut it, who briefed it, who it argues to
   and how, what it brought in and what it was worth. The ad library, in
   other words, with the figures Meta's own one cannot show you.

   A STILL UNTIL IT IS ASKED FOR. A hundred and ten embedded players is a
   hundred and ten authenticated requests and a page that never settles, so
   each card shows the thumbnail Meta hands back with the rest of the ad's
   facts and fetches nothing until somebody presses it. Then the film plays
   in the card, where the figures about it are — going to a window over the
   page to watch something, and coming back to read what it did, is two
   movements for one question.

   ONE AT A TIME. Pressing another card stops the first: a wall of eleven
   videos playing at once is not a thing anybody meant to ask for.

   The window is still the fallback, and it earns its place — an image ad
   has no file to play, and Meta's own frame is the only way to see one.
   ========================================================================== */

const money = (fmt, v) => (v ? fmt.format(v) : "—");

function Figure({ label, value, tone }) {
  return (
    <span className={cx("cgrid__fig", tone && `cgrid__fig--${tone}`)}>
      <em>{label}</em>
      <b>{value}</b>
    </span>
  );
}

/* A code with its meaning, where the register has one. P1 on its own is a
   code somebody has to look up; "P1 · Newly diagnosed" is an answer. */
function Code({ code, labels, tone }) {
  if (!code) return null;
  return (
    <span className={cx("cgrid__code", tone && `cgrid__code--${tone}`)} title={labels?.[code] || undefined}>
      {code}
      {labels?.[code] && <em>{labels[code]}</em>}
    </span>
  );
}

export default function CreativeGrid({ rows, data, fmt, facts, metaOn, onPlay, onOpenAd }) {
  /* Which card is playing, and what has been fetched. The store keeps the
     answer for ten minutes, so pressing the same card twice is instant and
     this map only saves the re-render. */
  const [open, setOpen] = useState(null);
  const [films, setFilms] = useState({});

  async function play(ad) {
    const n = String(ad.number || "").toUpperCase();
    if (open === n) {
      setOpen(null);
      return;
    }
    setOpen(n);
    if (films[n]?.status === "ok") return;
    setFilms((f) => ({ ...f, [n]: { status: "loading" } }));
    try {
      const p = await loadAdPreview(ad.number);
      const source = p?.video?.source || null;
      if (!source) {
        /* Nothing to play here — an image ad, or a video Meta will not hand
           over. The window renders Meta's own frame, which can show it. */
        setFilms((f) => ({ ...f, [n]: { status: "none" } }));
        setOpen(null);
        onPlay?.(ad);
        return;
      }
      setFilms((f) => ({ ...f, [n]: { status: "ok", source } }));
    } catch {
      setFilms((f) => ({ ...f, [n]: { status: "none" } }));
      setOpen(null);
      onPlay?.(ad);
    }
  }

  const labelsFor = (list) => Object.fromEntries((data[list] || []).map((o) => [o.code, o.label]));
  const personas = labelsFor("personas");
  const concepts = labelsFor("concepts");
  const formats = labelsFor("formats");

  return (
    <div className="cgrid">
      {rows.map((r) => {
        const number = String(r.ad.number || "").toUpperCase();
        const fact = facts?.[number] || null;
        const meta = r.meta || {};
        const film = films[number];
        const showing = open === number && film?.status === "ok";
        return (
          <article key={r.key} className="cgrid__card">
            {/* THE PICTURE, OR THE FILM ONCE IT IS ASKED FOR. Pressable only
                where Meta can answer: a button that can only fail is worse
                than none. */}
            {showing ? (
              <div className="cgrid__shot cgrid__shot--playing">
                {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
                <video src={film.source} poster={fact?.thumb || undefined} controls autoPlay playsInline />
                <button
                  type="button"
                  className="cgrid__stop"
                  onClick={() => setOpen(null)}
                  title="Back to the still"
                >
                  <X size={13} />
                </button>
              </div>
            ) : (
              <button
                type="button"
                className={cx("cgrid__shot", !metaOn && "is-flat")}
                onClick={() => metaOn && play(r.ad)}
                disabled={!metaOn}
                title={metaOn ? `Watch ${r.ad.number} here` : undefined}
              >
                {fact?.thumb ? (
                  <img src={fact.thumb} alt="" loading="lazy" />
                ) : (
                  <span className="cgrid__noshot">{fact ? "no still yet" : "not synced"}</span>
                )}
                {metaOn && (
                  <span className={cx("cgrid__play", film?.status === "loading" && "is-waiting")}>
                    {film?.status === "loading" ? <Loader2 size={14} /> : <Play size={14} />}
                  </span>
                )}
              </button>
            )}

            <div className="cgrid__body">
              <button type="button" className="cgrid__name" onClick={() => onOpenAd?.(r.ad)} title="Open in the register">
                <CodeRail name={r.ad.adName} size="sm" />
              </button>

              {(meta.title || fact?.title) && <p className="cgrid__title">{meta.title || fact.title}</p>}

              {/* WHAT IT BROUGHT. Leads first, then what they bought and what
                  that was worth — the three the whole app is keeping score
                  of, in the order they happen. */}
              <div className="cgrid__figs">
                <Figure label="Leads" value={r.leads?.paid || 0} tone={r.leads?.paid ? "good" : null} />
                <Figure label="Conv" value={r.leads?.converted || 0} tone={r.leads?.converted ? "sale" : null} />
                <Figure label="Value" value={money(fmt, r.leads?.value)} />
                <Figure label="Spend" value={money(fmt, r.cost?.spend)} />
                <Figure
                  label="ROAS"
                  value={r.life?.roas == null ? "—" : r.life.roas.toFixed(2)}
                  tone={r.life?.roas == null ? null : r.life.roas >= ROAS_OK ? "good" : "bad"}
                />
                <Figure label="Hook" value={r.hook == null ? "—" : `${r.hook.toFixed(0)}%`} />
              </div>

              {/* WHO MADE IT, AND WHAT IT ARGUES. The half a system cannot
                  know, beside the half it worked out. */}
              <div className="cgrid__said">
                <Code code={r.ad.persona} labels={personas} />
                <Code code={r.ad.concept} labels={concepts} tone="angle" />
                <Code code={r.ad.format} labels={formats} tone="format" />
                <span className="cgrid__kind">{kindLabel(r.ad)}</span>
              </div>

              <div className="cgrid__who">
                <span className={meta.editor ? undefined : "is-nil"}>{meta.editor || "no editor"}</span>
                {meta.agency && <span>{meta.agency}</span>}
                {r.copies > 0 && <span>{r.kin.length} ads · {r.live} live</span>}
              </div>

              <div className="cgrid__foot">
                <span className={cx("cgrid__live", r.ad.status !== "Active" && "is-off")}>
                  {r.ad.status === "Active" ? "Active" : r.ad.status}
                </span>
                <Score v={r.standing} />
              </div>
            </div>
          </article>
        );
      })}
    </div>
  );
}
