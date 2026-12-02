import React from "react";
import { ROAS_OK } from "../lib/roas.js";
import { Empty, cx } from "./bits.jsx";

/* The By angle and By format tables — what each angle and each way of
   shooting it earns. They lived on Results and now sit on Strategy's
   Creative tab, beside the pairs not shot yet, where the question they
   answer is asked. */

/* -------------------------------------------------------------------------
   Concept / format rollup — which angle and which way of shooting it earn
   ------------------------------------------------------------------------- */

export default function CodeRollup({ kind, rows, fmt }) {
  const maxSpend = Math.max(0, ...rows.map((r) => r.spend));
  const maxLeads = Math.max(0, ...rows.map((r) => r.leads));
  const scaleBy = maxSpend > 0 ? "spend" : "leads";
  const scaleMax = scaleBy === "spend" ? maxSpend : maxLeads;

  return (
    <div className={cx("rollup", (kind === "format" || kind === "category" || kind === "avatar") && "rollup--format")}>
      <div className="section-title">{kind === "concept" ? "By angle" : kind === "persona" ? "By persona" : kind === "category" ? "By category" : kind === "avatar" ? "By avatar" : "By format"}</div>
      {rows.length === 0 ? (
        <Empty>No ads logged yet.</Empty>
      ) : (
        <div className="ledger scroll-x">
          <table className="sheet sheet--perf sheet--stack">
            <thead>
              <tr>
                {/* SEVEN COLUMNS, BECAUSE THERE ARE THREE OF THESE TABLES.

                    Nine fitted when there were two side by side and scrolled
                    sideways the moment there were three, which is a table you
                    read one column at a time with the code scrolled out of
                    view. The two that went are the two the row already
                    answers: Opt-in is the raw sheet count beside the paid one
                    that decides anything, and Value is spend times ROAS, both
                    of which are on the row. */}
                <th>Code</th>
                <th className="num">Ads</th>
                <th className="num">Spend</th>
                <th className="num" title="Spend divided by leads — what one lead cost">
                  CPL
                </th>
                <th className="num" title="Leads — opt-ins whose ₹199 payment arrived">
                  Leads
                </th>
                <th className="num" title="Leads from these ads that went on to buy the programme">
                  Conv.
                </th>
                <th className="num" title="Programme revenue ÷ (spend − tripwire) — higher is better">
                  ROAS
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const value = scaleBy === "spend" ? r.spend : r.leads;
                return (
                  <tr key={r.key}>
                    <td>
                      {kind !== "avatar" && (
                        <>
                          <span
                            className={cx("rollup__code", !r.code && "rollup__code--none")}
                            title={!r.code ? r.label : undefined}
                          >
                            {/* A kind prints its own short code — TEST, REEL, CARO, POST. */}
                            {r.code || r.short || "—"}
                          </span>{" "}
                        </>
                      )}
                      <span className="rollup__label">{r.label}</span>
                      {scaleMax > 0 && (
                        <span
                          className="rollup__bar"
                          style={{ width: `${Math.max(2, (value / scaleMax) * 100)}%` }}
                        />
                      )}
                    </td>
                    <td className="num" data-label="Ads">
                      {r.ads}
                      {r.live > 0 && <span style={{ color: "var(--live)" }}> ·{r.live}</span>}
                    </td>
                    <td data-label="Spend" className={cx("num", !r.spend && "num--nil")}>{r.spend ? fmt.format(r.spend) : "—"}</td>
                    <td data-label="CPL" className={cx("num", r.cpl == null && "num--nil")}>
                      {r.cpl == null ? "—" : fmt.format(r.cpl)}
                    </td>
                    <td data-label="Leads" className={cx("num", r.paid ? "num--good" : "num--nil")}>{r.paid}</td>
                    <td data-label="Conv." className={cx("num", !r.converted && "num--nil")}>
                      {r.converted ? <span className="salepill">{r.converted}</span> : 0}
                    </td>
                    {/* What came back, with what it is made of on the hover —
                       the column that printed it went so three of these tables
                       could be read without scrolling. */}
                    <td
                      data-label="ROAS"
                      className={cx("num", r.roas == null ? "num--nil" : r.roas >= ROAS_OK ? "num--good" : "num--bad")}
                      title={
                        r.value
                          ? `${fmt.format(r.backend)} programme (${r.converted} conversion${r.converted === 1 ? "" : "s"}) ÷ (${fmt.format(r.spend)} spend − ${fmt.format(r.revenue)} tripwire)`
                          : undefined
                      }
                    >
                      {r.roas == null ? "—" : r.roas.toFixed(2)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
