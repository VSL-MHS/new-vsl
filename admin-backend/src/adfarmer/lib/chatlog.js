/* ==========================================================================
   THE CHAT LOG

   The bot's conversations, filed by day. The panel used to hold them only
   while it was open — close it and every answer was gone, including the one
   worth coming back to. Now each question and its answer is kept under the
   day it was asked, so yesterday's chat is one click away.

   A DAY IS THE ONE THE BROWSER IS IN

   The day comes from the browser, not the server. The server runs in UTC,
   and a question asked at 2 am in Chennai belongs to the Chennai day it was
   asked on, not to the evening before in Greenwich.

   WHAT IS KEPT

   The question and the whole reply — the sentence, the table, how it was
   read — so a past day reads exactly as it did. Ninety days of it, and a
   few hundred exchanges a day at most: enough to look back on, never enough
   to swell the document.
   ========================================================================== */

export const KEEP_DAYS = 90;
export const MAX_PER_DAY = 300;
export const EMPTY_CHATS = { days: {} };

const ISO = /^\d{4}-\d{2}-\d{2}$/;
export const isDay = (iso) => ISO.test(String(iso || ""));

// Day arithmetic in UTC, where no clock change can move a date.
export function shiftDay(iso, n) {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

/* What is stored of a reply. Plain data only; the findings a reply carries
   are cut to the lines the panel shows, because each one otherwise brings
   its whole working with it. */
export function slimReply(reply) {
  if (!reply || typeof reply !== "object") return null;
  const out = JSON.parse(JSON.stringify(reply));
  if (Array.isArray(out.findings)) {
    out.findings = out.findings.slice(0, 4).map((f) => ({ key: f?.key, headline: f?.headline }));
  }
  return out;
}

export function appendExchange(doc, iso, exchange, { today = iso, keepDays = KEEP_DAYS, maxPerDay = MAX_PER_DAY } = {}) {
  if (!isDay(iso)) throw new Error("A chat is filed under a day written YYYY-MM-DD.");
  const q = String(exchange?.q || "").trim();
  if (!q) throw new Error("An exchange needs its question.");

  const days = { ...(doc?.days || {}) };
  const entry = { at: exchange.at || new Date().toISOString(), q: q.slice(0, 500), reply: slimReply(exchange.reply) };
  days[iso] = [...(days[iso] || []), entry].slice(-maxPerDay);

  if (isDay(today)) {
    const from = shiftDay(today, -(keepDays - 1));
    Object.keys(days).forEach((d) => {
      if (d < from) delete days[d];
    });
  }
  return { ...(doc || {}), days };
}

// The days with anything in them, newest first.
export function chatDays(doc) {
  return Object.entries(doc?.days || {})
    .filter(([iso, list]) => isDay(iso) && Array.isArray(list) && list.length)
    .map(([iso, list]) => ({ iso, count: list.length, first: list[0]?.q || "", last: list.at(-1)?.at || null }))
    .sort((a, b) => (a.iso < b.iso ? 1 : -1));
}

const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function dayLabel(iso, today) {
  if (!isDay(iso)) return "";
  if (iso === today) return "Today";
  if (isDay(today) && iso === shiftDay(today, -1)) return "Yesterday";
  const [y, m, d] = iso.split("-").map(Number);
  const weekday = DOW[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
  const label = `${weekday} ${d} ${MONTHS[m - 1]}`;
  return isDay(today) && String(y) !== today.slice(0, 4) ? `${label} ${y}` : label;
}

// An exchange as the two messages the panel draws.
export const toMessages = (exchanges) =>
  (exchanges || []).flatMap((e) => [
    { role: "you", text: e.q, at: e.at },
    { role: "bot", reply: e.reply, at: e.at },
  ]);
