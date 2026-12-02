import React, { useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, ChevronRight, CornerDownLeft, History, Play, Sparkles } from "lucide-react";
import { EXAMPLES, answer, capabilities, followUps, suggest } from "../lib/ask.js";
import { advise, topicOf } from "../lib/advisor.js";
import { buildSnapshot } from "../lib/snapshot.js";
import { dayLabel, slimReply, toMessages } from "../lib/chatlog.js";
import { todayIso } from "../lib/daterange.js";
import { LEVELS } from "../lib/entities.js";
import { metricOf } from "../lib/metrics.js";
import { fileChat, loadChatDay, loadChatDays } from "../lib/store.js";
import AdPreview from "./adpreview.jsx";
import { cx } from "./bits.jsx";

/* ==========================================================================
   THE BOT

   A chat that answers from the register's own arithmetic. Every figure in
   every reply is carried out of the same buckets the tables beside it are
   built from, so the panel and the page can never disagree — and there is
   nowhere for a number to come from that was not computed.

   IT SHOWS ITS READING, ALWAYS

   Under each reply is how the question was understood: the intent, the
   metric, the level, the period. That strip is doing two jobs. It makes a
   wrong answer diagnosable — you can see it read "cost" where you meant
   "cost per click" — and it teaches the thing without a manual, because
   after three questions you know exactly which four dials you are turning.

   AND IT PLAYS THE AD

   Every answer about a single ad, and every row of a ranking that IS an ad,
   carries a play button. "AD046 is your dearest ad" is a fact you can act on
   only after you have seen the film — otherwise the next question is always
   "which one is that", asked in another tab.

   AND IT KEEPS WHAT WAS SAID

   Every question and its answer is filed under the day it was asked (see
   lib/chatlog.js). Opening the panel brings back today's; History opens any
   earlier day as it read at the time.
   ========================================================================== */

/* Long enough to read as the answer being worked out, short enough that a
   run of quick questions never feels like waiting. */
const THINK_MS = 650;

// The questions that want a decision rather than a figure — see advisor.js.
const ADVICE_EXAMPLES = [
  "which ads should I kill or scale",
  "can I reach my target this month",
  "what changed this week",
  "what should I shoot next",
  "what should I do today",
];

/* THE GREETING IS BUILT FROM THE ACCOUNT, NOT WRITTEN DOWN.

   What the engine can answer is a function of what has been pulled: a
   level with one bucket cannot be ranked and a metric whose denominator
   has never arrived cannot be asked about. Saying so out loud is the point
   — an account that has just had landing page views land for the first
   time should be told two new questions are now answerable rather than
   left to find out by being refused. */
/* `given` (rebuild phase 3): what the greeting is made of, worked out on the server
   (figures.js askHelloFigures) — given, ctx's rows are not read. */
function greeting(ctx, given = null) {
  let cap = null;
  let asks = [];
  try {
    cap = given ? given.cap : capabilities(ctx);
    asks = given ? given.asks || [] : suggest(ctx, { limit: 4 });
  } catch {
    cap = null;
  }

  const soon = cap?.missing?.map((c) => c.label) || [];

  return {
    role: "bot",
    reply: {
      kind: "hello",
      headline: "Ask me about the account.",
      detail: [
        cap?.levels?.length
          ? `${cap.ads} ads, rankable by ${cap.levels.map((l) => LEVELS[l].many).join(", ")} — on any of the nineteen metrics.`
          : "Any ad, ad set, campaign, headline, piece of copy, persona, angle or format — and any of the nineteen metrics.",
        /* Only what is MISSING gets a sentence. What already works needs no
           announcement, and listing it every time is the greeting growing
           longer as the account gets healthier. */
        soon.length
          ? `Still to come: ${soon.join(" and ")} — those open up when the sync brings the figures.`
          : null,
      ].filter(Boolean),
      examples: [...(asks.length ? asks : EXAMPLES).slice(0, 3), ADVICE_EXAMPLES[0]],
      more: [...ADVICE_EXAMPLES.slice(1), ...EXAMPLES.filter((e) => !asks.includes(e)).slice(0, 3)],
    },
  };
}

/* THE NUMBERS, WHEN THEY ARE WANTED.

   The table was under every answer, and once the prose started naming the
   leader, the spread and the threshold it was mostly the same information a
   second time — five rows to support a sentence that had already made the
   point. Folded away it is one click for the working and nothing at all for
   the reader who believed the sentence.

   The toggle says what is inside it rather than "show table", because the
   decision to open it is about whether five ads or nineteen metrics are what
   you wanted next. */
function Table({ table, onPlay }) {
  const [open, setOpen] = useState(false);
  if (!table?.rows?.length) return null;

  if (!open) {
    return (
      <button type="button" className="askbot__numbers" onClick={() => setOpen(true)}>
        <ChevronRight size={11} />
        {table.rows.length === 1 ? "The figures" : `${table.rows.length} ${table.noun || "rows"}, with the numbers`}
      </button>
    );
  }

  return (
    <div className="askbot__table">
      <table>
        <thead>
          <tr>
            {table.columns.map((c, i) => (
              <th key={c} className={i ? "num" : undefined}>
                {c}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {table.rows.map((r, i) => {
            const ad = table.plays?.[i];
            return (
              <tr key={r[0] + i} className={table.bands ? `is-${table.bands[i]}` : undefined}>
                {r.map((cell, j) => (
                  <td key={j} className={j ? "num" : undefined} title={j === 0 ? String(cell) : undefined}>
                    {j === 0 && ad && (
                      <button type="button" className="askbot__play" onClick={() => onPlay(ad)} aria-label={`Play ${cell}`}>
                        <Play size={9} />
                      </button>
                    )}
                    {cell}
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/* How the question was read. Deliberately terse: it is a receipt, not a
   sentence, and it has to be ignorable at a glance once you trust it. */
function Reading({ p }) {
  if (!p) return null;
  const chips = [
    p.intent && p.intent !== "help" ? p.intent : null,
    // Whether the question was narrowed to the running ads is part of how
    // it was read, and the most easily forgotten part.
    p.status ? p.status.toLowerCase() : null,
    p.stage ? p.stage.toUpperCase() : null,
    // The metric's NAME, not the key it is stored under: a receipt reading
    // "costPerResult" is the app talking to itself in front of the user.
    p.measure ? (metricOf(p.measure)?.label || p.measure).toLowerCase() : null,
    p.level ? LEVELS[p.level]?.many || p.level : null,
    p.entities?.length ? p.entities.map((e) => e.code).join(" · ") : null,
    p.window?.label,
  ].filter(Boolean);
  const carried = p.carried || [];
  if (!chips.length) return null;
  return (
    <p className="askbot__read">
      {chips.map((c) => (
        <b key={c}>{c}</b>
      ))}
      {p.window?.assumed && <i>period assumed</i>}
      {/* Carried, not read. A follow-up answers partly on what was said
          before it, and the reader has to be able to see which parts. */}
      {!!carried.length && <i>{carried.join(", ")} carried on</i>}
    </p>
  );
}

function Reply({ reply, onAsk, onPlay }) {
  const [open, setOpen] = useState(false);
  if (!reply) return null;
  const extra = reply.more || [];
  /* The questions this answer itself raises. A chat whose every reply is a
     dead end gets used twice. A reply read back from an earlier day is plain
     data, and one the engine can no longer follow up simply gets none. */
  let next = [];
  try {
    next = followUps(reply);
  } catch {
    next = [];
  }
  return (
    <div className={cx("askbot__msg", "askbot__msg--bot", reply.kind === "miss" && "is-miss")}>
      <p className="askbot__head">{reply.headline}</p>

      {reply.play && (
        <button type="button" className="askbot__watch" onClick={() => onPlay(reply.play)}>
          <Play size={11} />
          Watch {reply.play.number}
        </button>
      )}

      {(reply.detail || []).filter(Boolean).map((d) => (
        <p className="askbot__detail" key={d}>
          {d}
        </p>
      ))}

      <Table table={reply.table} onPlay={onPlay} />

      {!!reply.findings?.length && (
        <ul className="askbot__finds">
          {reply.findings.slice(1, 4).map((f) => (
            <li key={f.key}>{f.headline}</li>
          ))}
        </ul>
      )}

      {!!next.length && (
        <div className="askbot__chips askbot__chips--next">
          {next.map((e) => (
            <button type="button" key={e} onClick={() => onAsk(e)}>
              {e}
            </button>
          ))}
        </div>
      )}

      {!!reply.examples?.length && (
        <div className="askbot__chips">
          {[...reply.examples, ...(open ? extra : [])].map((e) => (
            <button type="button" key={e} onClick={() => onAsk(e)}>
              {e}
            </button>
          ))}
          {!open && !!extra.length && (
            <button type="button" className="is-more" onClick={() => setOpen(true)}>
              {extra.length} more
            </button>
          )}
        </div>
      )}

      <Reading p={reply.understood} />
    </div>
  );
}

// The answer being worked out: three dots and two lines settling into place.
function Thinking() {
  return (
    <div className="askbot__msg askbot__msg--bot askbot__thinking" role="status" aria-live="polite">
      <span className="askbot__dots" aria-hidden="true">
        <i />
        <i />
        <i />
      </span>
      <span className="askbot__thinktext">Working it out from your figures…</span>
      <span className="askbot__shimmer" aria-hidden="true" />
      <span className="askbot__shimmer is-short" aria-hidden="true" />
    </div>
  );
}

const clock = (at) => {
  if (!at) return "";
  const d = new Date(at);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" });
};

function Messages({ messages, onAsk, onPlay }) {
  return messages.map((m, i) =>
    m.role === "you" ? (
      <div className="askbot__msg askbot__msg--you" key={i}>
        {m.text}
        {m.at && <time className="askbot__when">{clock(m.at)}</time>}
      </div>
    ) : (
      <Reply key={i} reply={m.reply} onAsk={onAsk} onPlay={onPlay} />
    ),
  );
}

/* `remote` (rebuild phase 3): { hello, ask(q, before) → Promise<reply> } — the engine runs on
   the server (figures.js askFigures / askHelloFigures) instead of over ctx's rows here. */
export default function AskBot({ ctx, remote = null }) {
  /* The log holds only the EXCHANGES. The greeting is derived, because it
     describes what the engine can currently answer — and it was being built
     on the first render, which lands before the spend document has finished
     loading. It announced an account with no clicks, no page views and no
     video, and never corrected itself. */
  const [log, setLog] = useState([]);
  const hello = useMemo(
    () => greeting(ctx, remote ? remote.hello || { cap: null, asks: [] } : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [ctx.data, ctx.leadRows, ctx.spendRows, ctx.today, remote?.hello],
  );
  const [draft, setDraft] = useState("");
  const [playing, setPlaying] = useState(null);
  const [thinking, setThinking] = useState(false);
  const [saving, setSaving] = useState("idle"); // idle | saved | waiting
  const [historyOpen, setHistoryOpen] = useState(false);
  const [days, setDays] = useState(null);
  const [viewing, setViewing] = useState(null); // { iso, state, messages } for an earlier day
  const endRef = useRef(null);
  const inputRef = useRef(null);
  const timers = useRef([]);

  const today = todayIso();

  // Today's conversation so far, from wherever it was last had.
  useEffect(() => {
    let alive = true;
    loadChatDay(today)
      .then((exchanges) => {
        if (alive && exchanges.length) setLog((l) => [...toMessages(exchanges), ...l]);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [today]);

  useEffect(() => () => timers.current.forEach(clearTimeout), []);

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "end" });
  }, [log, thinking, viewing]);

  const openHistory = () => {
    const next = !historyOpen;
    setHistoryOpen(next);
    if (next) {
      setDays(null);
      loadChatDays()
        .then(setDays)
        .catch(() => setDays([]));
    }
  };

  const openDay = (iso) => {
    setHistoryOpen(false);
    if (iso === today) {
      setViewing(null);
      return;
    }
    setViewing({ iso, state: "loading", messages: [] });
    loadChatDay(iso)
      .then((exchanges) => setViewing((v) => (v?.iso === iso ? { iso, state: "ready", messages: toMessages(exchanges) } : v)))
      .catch(() => setViewing((v) => (v?.iso === iso ? { iso, state: "failed", messages: [] } : v)));
  };

  const send = (text) => {
    const q = String(text ?? draft).trim();
    if (!q || thinking) return;
    setDraft("");
    setViewing(null);
    setHistoryOpen(false);

    // Answered against the question before it, read now — before this one lands in the log.
    const before = [...log].reverse().find((m) => m.role === "bot")?.reply?.understood;
    const at = new Date().toISOString();
    setLog((l) => [...l, { role: "you", text: q, at }]);
    setThinking(true);
    const started = Date.now();

    /* The dots are drawn first and the answer worked out after, so they are
       on screen even when the engine takes a moment. */
    const work = setTimeout(async () => {
      let reply;
      try {
        if (remote) {
          reply = await remote.ask(q, before || null);
        } else {
        // Answered against ctx as it is NOW rather than as it was when the
        // panel opened, so a sync landing mid-conversation is picked up.
        /* And against the question before it, so "and last week?" is a
           question rather than a shrug. Only the last one: a chat that
           inherits from six turns ago is one where the reader can no longer
           work out what they are being told about. */
        /* A question that wants a decision — kill or scale, will I reach the
           target, what changed, what to shoot — is answered by the advisor
           from the whole account. Everything else goes to the rules. */
        const topic = topicOf(q);
        reply = topic ? advise(q, buildSnapshot(ctx), { topic, ads: ctx.data?.ads || [] }) : null;
        if (!reply) reply = answer(q, { ...ctx, last: before || null });
        }
      } catch (err) {
        /* A thrown answer is a bug in the engine, and saying so beats a blank
           panel: the question that caused it is right there to be repeated. */
        reply = {
          kind: "miss",
          headline: "That question broke something in the engine.",
          detail: [err.message],
          understood: null,
        };
      }

      // Filed straight away, so closing the panel mid-animation loses nothing.
      fileChat(today, { q, at, reply: slimReply(reply) })
        .then((ok) => setSaving(ok ? "saved" : "waiting"))
        .catch(() => setSaving("waiting"));

      const show = setTimeout(() => {
        setThinking(false);
        setLog((l) => [...l, { role: "bot", reply, at }]);
        inputRef.current?.focus();
      }, Math.max(0, THINK_MS - (Date.now() - started)));
      timers.current.push(show);
    }, 30);
    timers.current.push(work);
  };

  const status =
    saving === "waiting" ? "not saved yet — will retry" : saving === "saved" ? "saved to today's log" : "answers from your own figures";

  return (
    <div className="askbot">
      <header className="askbot__top">
        <Sparkles size={13} />
        <b>Animus AI</b>
        <i className={cx(saving === "waiting" && "is-waiting")}>{status}</i>
        <button type="button" className={cx("askbot__hist", historyOpen && "is-open")} onClick={openHistory} aria-expanded={historyOpen}>
          <History size={12} />
          {viewing ? dayLabel(viewing.iso, today) : "History"}
        </button>
      </header>

      {historyOpen && (
        <div className="askbot__days" role="menu">
          {days == null ? (
            <p className="askbot__daysnote">Loading the log…</p>
          ) : (
            <>
              <button type="button" role="menuitem" className={cx("askbot__day", !viewing && "is-on")} onClick={() => openDay(today)}>
                <b>Today</b>
                <span>{log.filter((m) => m.role === "you").length} questions</span>
              </button>
              {days
                .filter((d) => d.iso !== today)
                .map((d) => (
                  <button
                    type="button"
                    role="menuitem"
                    key={d.iso}
                    className={cx("askbot__day", viewing?.iso === d.iso && "is-on")}
                    onClick={() => openDay(d.iso)}
                  >
                    <b>{dayLabel(d.iso, today)}</b>
                    <span>
                      {d.count} question{d.count === 1 ? "" : "s"}
                    </span>
                    <em>{d.first}</em>
                  </button>
                ))}
              {!days.some((d) => d.iso !== today) && <p className="askbot__daysnote">No earlier days yet — questions are kept from today on.</p>}
            </>
          )}
        </div>
      )}

      <div className="askbot__log">
        {viewing ? (
          <>
            <div className="askbot__pastbar">
              <span>
                {dayLabel(viewing.iso, today)}'s chat
                {viewing.state === "ready" && ` · ${viewing.messages.length / 2} question${viewing.messages.length === 2 ? "" : "s"}`}
              </span>
              <button type="button" onClick={() => setViewing(null)}>
                <ArrowLeft size={11} /> Back to today
              </button>
            </div>
            {viewing.state === "loading" && <Thinking />}
            {viewing.state === "failed" && <p className="askbot__daysnote">That day could not be loaded. Try again in a moment.</p>}
            {viewing.state === "ready" && <Messages messages={viewing.messages} onAsk={send} onPlay={setPlaying} />}
          </>
        ) : (
          <>
            <Reply reply={hello.reply} onAsk={send} onPlay={setPlaying} />
            <Messages messages={log} onAsk={send} onPlay={setPlaying} />
            {thinking && <Thinking />}
          </>
        )}
        <div ref={endRef} />
      </div>

      <form
        className="askbot__ask"
        onSubmit={(e) => {
          e.preventDefault();
          send();
        }}
      >
        <input
          ref={inputRef}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder={viewing ? "Ask a new question — it goes in today's log…" : "Ask anything about the account…"}
          aria-label="Ask about the account"
        />
        <button type="submit" disabled={!draft.trim() || thinking} aria-label="Ask">
          <CornerDownLeft size={13} />
        </button>
      </form>

      {playing && <AdPreview ad={playing} onClose={() => setPlaying(null)} />}
    </div>
  );
}
