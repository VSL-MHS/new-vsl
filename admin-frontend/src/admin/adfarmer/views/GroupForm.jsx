import Select from '../../Select.jsx'
import React, { useState } from "react";
import { ADSET_TYPES } from "../lib/model.js";
import { Field, Modal } from "../ui/bits.jsx";

/* ==========================================================================
   Edit a campaign or an ad set.

   Renaming either one changes utm_campaign / utm_term on every ad beneath it,
   and renumbering changes their names too — the caller re-derives both on
   save, so the count of affected ads is shown here before it happens.
   ========================================================================== */

export default function GroupForm({ kind, initial, data, onClose, onSave, onDelete }) {
  const isCampaign = kind === "campaign";
  const [number, setNumber] = useState(initial.number);
  const [name, setName] = useState(initial.name);
  const [type, setType] = useState(initial.type || "Prospect");
  const [campaignId, setCampaignId] = useState(initial.campaignId || "");
  const [rangeStart, setRangeStart] = useState(initial.historicalAdRange?.start || "");
  const [rangeEnd, setRangeEnd] = useState(initial.historicalAdRange?.end || "");

  const affected = isCampaign
    ? data.ads.filter((a) => a.campaignId === initial.id)
    : data.ads.filter((a) => a.adsetId === initial.id);
  const children = isCampaign ? data.adsets.filter((a) => a.campaignId === initial.id) : [];
  const renamed = name !== initial.name || number !== initial.number;

  function handleSubmit(e) {
    e.preventDefault();
    if (!number.trim() || !name.trim()) return;
    const patch = { ...initial, number: number.trim(), name: name.trim(), type };
    if (!isCampaign) {
      patch.campaignId = campaignId || initial.campaignId;
      patch.historicalAdRange =
        rangeStart.trim() && rangeEnd.trim() ? { start: rangeStart.trim(), end: rangeEnd.trim() } : null;
    }
    onSave(patch);
  }

  const blockedReason = isCampaign
    ? children.length
      ? `This campaign still holds ${children.length} ad set${children.length === 1 ? "" : "s"}.`
      : null
    : affected.length
    ? `This ad set still holds ${affected.length} ad${affected.length === 1 ? "" : "s"}.`
    : null;

  return (
    <Modal
      title={`Edit ${initial.number}`}
      onClose={onClose}
      foot={
        <>
          <button
            type="button"
            className="btn btn--danger"
            disabled={!!blockedReason}
            title={blockedReason || "Delete"}
            onClick={onDelete}
          >
            Delete
          </button>
          <div className="row">
            <button type="button" className="btn btn--ghost" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" form="group-form" className="btn btn--primary">
              Save changes
            </button>
          </div>
        </>
      }
    >
      <form id="group-form" onSubmit={handleSubmit} className="stack">
        <div className="grid-2">
          <Field label="Number" hint="Changing this renames every ad underneath.">
            <input className="input input--code" value={number} onChange={(e) => setNumber(e.target.value)} />
          </Field>
          <Field label="Type">
            <Select className="select" value={type} onChange={(e) => setType(e.target.value)}>
              {ADSET_TYPES.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </Select>
          </Field>
        </div>

        <Field label="Name" hint={isCampaign ? "Used as utm_campaign." : "Used as utm_term."}>
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} />
        </Field>

        {!isCampaign && (
          <>
            <Field label="Campaign">
              <Select className="select" value={campaignId} onChange={(e) => setCampaignId(e.target.value)}>
                {data.campaigns.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.number} — {c.name}
                  </option>
                ))}
              </Select>
            </Field>
            <div>
              <div className="field__label">
                <span>Historical ad range</span>
                <span className="field__auto">legacy only</span>
              </div>
              <div className="row" style={{ flexWrap: "nowrap" }}>
                <input
                  className="input input--code"
                  value={rangeStart}
                  onChange={(e) => setRangeStart(e.target.value)}
                  placeholder="AD001"
                />
                <span style={{ color: "var(--graphite)" }}>→</span>
                <input
                  className="input input--code"
                  value={rangeEnd}
                  onChange={(e) => setRangeEnd(e.target.value)}
                  placeholder="AD005"
                />
              </div>
              <span className="field__hint">
                For ad sets that predate this app, where the individual ads were never logged. The end of the range
                feeds the numbering counter. Leave both blank if every ad here is logged properly.
              </span>
            </div>
          </>
        )}

        {renamed && affected.length > 0 && (
          <div className="notice notice--warn" style={{ marginBottom: 0 }}>
            <span>
              <strong>
                {affected.length} ad{affected.length === 1 ? "" : "s"} will have their links re-derived.
              </strong>{" "}
              Names that were entered by hand rather than generated are left alone. Links already pasted into Ads
              Manager won't change themselves — re-copy them from the library.
            </span>
          </div>
        )}
      </form>
    </Modal>
  );
}
