import Select from '../../Select.jsx'
import React, { useEffect, useMemo, useState } from "react";
import { ChevronLeft, ChevronRight, Search } from "lucide-react";
import { CodeRail, Empty, cx } from "../ui/bits.jsx";

/* ==========================================================================
   THE LEADS THEMSELVES

   The rest of Results answers "which ads earn". This answers "who actually
   came in, and from what" — the sheet's own rows, but with each one resolved
   to the ad that produced it instead of a bare utm_content string.

   Newest first, to the second: the opt-in's own date and time decide the order,
   so a range such as 11 Oct - 22 Oct reads from 22 Oct back to 11 Oct. The
   rows are shown a page at a time (PAGE_SIZE each) so every one of them can
   be reached, not only the first 250.
   ========================================================================== */

const PAGE_SIZE = 250;

// "2026-10-24 10:17:05" (the opt-in's own timestamp) - the time part, or the sheet's separate time column.
function timeOf(row) {
  const m = /(\d{1,2}):(\d{2})(?::(\d{2}))?/.exec(`${row.time || ""} ${row.date || ""}`);
  return m ? { h: Number(m[1]), m: m[2], s: m[3] || "00" } : null;
}
function timeLabel(row) {
  const t = timeOf(row);
  if (!t) return "";
  return `${t.h % 12 || 12}:${t.m}:${t.s} ${t.h < 12 ? "am" : "pm"}`;
}
const sortKey = (row) => {
  const t = timeOf(row);
  return `${row.iso || ""} ${t ? `${String(t.h).padStart(2, "0")}:${t.m}:${t.s}` : "00:00:00"}`;
};

/* The day, in words, from whichever of the sheet's date columns is populated.

   It used to print MONTH and Date side by side, which read as "August 28"
   while the sheet kept those two by hand. Now that the date is a full
   timestamp — and now that the published feed carries no name column to
   soften it — the same code printed "August 2026-08-30 19:32:15". The
   resolved date is the one thing every row has, so it is what gets shown. */
function whenLabel(row) {
  if (row.iso) {
    const [y, m, d] = row.iso.split("-").map(Number);
    return new Date(y, m - 1, d, 12).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
  }
  return [row.month, row.date].filter(Boolean).join(" ") || "—";
}

// 1 … 4 5 6 … 12: the first, the last and the neighbours of the current page.
function pageList(current, pages) {
  const keep = new Set([1, pages, current - 1, current, current + 1].filter((p) => p >= 1 && p <= pages));
  const out = [];
  [...keep].sort((a, b) => a - b).forEach((p, k, all) => {
    if (k && p - all[k - 1] > 1) out.push("…");
    out.push(p);
  });
  return out;
}

export default function LeadList({ rows, data, fmt }) {
  const [adFilter, setAdFilter] = useState("");
  const [paidOnly, setPaidOnly] = useState(false);
  const [search, setSearch] = useState("");

  const adByNumber = useMemo(
    () => new Map(data.ads.map((a) => [String(a.number).toUpperCase(), a])),
    [data.ads]
  );
  const adsetById = useMemo(() => Object.fromEntries(data.adsets.map((a) => [a.id, a])), [data.adsets]);

  // Every ad number the sheet actually mentions, so the filter offers only
  // what is really there — including numbers with no ad logged for them.
  const presentAds = useMemo(() => {
    const counts = new Map();
    rows.forEach((r) => {
      if (!r.adNumber) return;
      counts.set(r.adNumber, (counts.get(r.adNumber) || 0) + 1);
    });
    return [...counts.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }, [rows]);

  const q = search.trim().toLowerCase();
  const filtered = useMemo(
    () =>
      rows.filter((r) => {
        if (adFilter && r.adNumber !== adFilter) return false;
        if (paidOnly && !r.paid) return false;
        if (q) {
          /* "sale" is typed, never stored, so it is added here — finding the
             one row that bought is the reason to search this table at all.
             The page needs nothing added: utm_content carries its marker. */
          const hay = [r.name, r.utmContent, r.utmTerm, r.orderStatus, r.paid && "lead", r.converted && "sale"]
            .filter(Boolean)
            .join(" ")
            .toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      }),
    [rows, adFilter, paidOnly, q]
  );

  const newestFirst = useMemo(() => [...filtered].sort((a, b) => (sortKey(a) < sortKey(b) ? 1 : sortKey(a) > sortKey(b) ? -1 : 0)), [filtered]);
  const [page, setPage] = useState(1);
  const pages = Math.max(1, Math.ceil(newestFirst.length / PAGE_SIZE));
  // A new range or filter starts again at the first page; a shorter list never leaves the reader past its end.
  useEffect(() => { setPage(1); }, [rows, adFilter, paidOnly, q]);
  const current = Math.min(page, pages);
  const shown = newestFirst.slice((current - 1) * PAGE_SIZE, current * PAGE_SIZE);
  const revenue = filtered.reduce((n, r) => n + (r.paid ? r.amount : 0), 0);
  /* The feed published for privacy carries no names, so the column would be
     nothing but dashes. A column of dashes is not information. */
  const anyNamed = useMemo(() => rows.some((r) => r.name), [rows]);
  /* Same rule for the page. Only a register running a page test has rows
     that saw one, and for everyone else the column would be dashes. */
  const anyPaged = useMemo(() => rows.some((r) => r.page), [rows]);

  return (
    <div style={{ marginTop: 30 }}>
      <div className="section-title">Opt-ins</div>

      <div className="filters">
        <div className="search">
          <Search size={14} />
          <input
            className="input"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={anyNamed ? "Search name, ad, status…" : "Search ad, ad set, status…"}
          />
        </div>
        <Select className="select" value={adFilter} onChange={(e) => setAdFilter(e.target.value)}>
          <option value="">All ads</option>
          {presentAds.map(([number, count]) => (
            <option key={number} value={number}>
              {number} · {count}
            </option>
          ))}
        </Select>
        <label className="check check--boxed">
          <input type="checkbox" checked={paidOnly} onChange={(e) => setPaidOnly(e.target.checked)} />
          Leads only
        </label>
        {(adFilter || paidOnly || search) && (
          <button
            type="button"
            className="btn btn--quiet"
            onClick={() => {
              setAdFilter("");
              setPaidOnly(false);
              setSearch("");
            }}
          >
            Clear
          </button>
        )}
        <span className="filters__count">
          {filtered.length}/{rows.length}
          {revenue > 0 && ` · ${fmt.format(revenue)}`}
        </span>
      </div>

      {filtered.length === 0 ? (
        <Empty>{rows.length === 0 ? "No opt-ins imported yet." : "No opt-ins match these filters."}</Empty>
      ) : (
        <div className="ledger scroll-x">
          <table className="sheet sheet--perf sheet--cards sheet--leadlist">
            <thead>
              <tr>
                <th>When</th>
                {anyNamed && <th>Name</th>}
                <th>Ad</th>
                <th>Ad set</th>
                {anyPaged && <th>Page</th>}
                <th>Status</th>
                <th className="num">Amount</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((r, i) => {
                const ad = r.adNumber ? adByNumber.get(r.adNumber) : null;
                const adset = ad ? adsetById[ad.adsetId] : null;
                return (
                  <tr key={i} className={cx(r.paid && "lead--paid")}>
                    <td data-label="When" className="lead__when">
                      {whenLabel(r)}
                      {timeLabel(r) && <span className="lead__time">{timeLabel(r)}</span>}
                    </td>
                    {anyNamed && <td className="cell--name">{r.name || <span style={{ color: "var(--graphite-light)" }}>—</span>}</td>}
                    <td data-label="Ad">
                      {ad ? (
                        <CodeRail name={ad.adName} size="sm" />
                      ) : (
                        // In the sheet but not in the register — the same gap
                        // the unmatched box reports, seen row by row.
                        <span className="lead__unknown" title="Not logged in the library">
                          {r.utmContent || "—"}
                        </span>
                      )}
                    </td>
                    <td data-label="Ad set" className="lead__set">{adset?.number || r.utmTerm || "—"}</td>
                    {anyPaged && (
                      <td data-label="Page" className="lead__page">
                        {r.page ? <b>{r.page}</b> : <span className="num--nil">—</span>}
                      </td>
                    )}
                    <td data-label="Result" className="cell--result">
                      {/* A sale is still a lead, but it is the one row in a
                          thousand worth finding, so it says so instead of
                          hiding inside the same word. */}
                      <span
                        className={cx(
                          "perfchip",
                          r.converted
                            ? "perfchip--sale"
                            : r.paid
                              ? "perfchip--paid"
                              : "perfchip--nil"
                        )}
                      >
                        {r.converted ? "Sale" : r.paid ? "Paid lead" : "Free lead"}
                      </span>
                    </td>
                    <td data-label="Amount" className={cx("num", !r.amount && "num--nil")}>{r.amount ? fmt.format(r.amount) : "—"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {filtered.length > PAGE_SIZE && (
        <div className="row" style={{ gap: 8, justifyContent: "center", alignItems: "center", flexWrap: "wrap", margin: "12px 0 0" }}>
          <button type="button" className="btn btn--ghost btn--sm" disabled={current <= 1} onClick={() => setPage(current - 1)}>
            <ChevronLeft size={13} /> Previous
          </button>
          {pageList(current, pages).map((p, k) =>
            p === "…" ? (
              <span key={`gap${k}`} style={{ color: "var(--graphite)" }}>…</span>
            ) : (
              <button key={p} type="button" className={cx("btn btn--ghost btn--sm", p === current && "btn--on")} onClick={() => setPage(p)}>
                {p}
              </button>
            )
          )}
          <button type="button" className="btn btn--ghost btn--sm" disabled={current >= pages} onClick={() => setPage(current + 1)}>
            Next <ChevronRight size={13} />
          </button>
          <span style={{ fontSize: 11.5, color: "var(--graphite)" }}>
            {(current - 1) * PAGE_SIZE + 1}–{Math.min(current * PAGE_SIZE, filtered.length)} of {filtered.length}
          </span>
        </div>
      )}
    </div>
  );
}
