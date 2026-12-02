import Select from '../../Select.jsx'
import React, { useEffect, useMemo, useState } from "react";
import { Layers, Unlink, X } from "lucide-react";
import {
  AD_KINDS,
  adDestination,
  adKind,
  buildAdName,
  buildUtmContent,
  kindFields,
  chainFrom,
  KIND_CHOICES,
  dupSegments,
  parseDupChain,
  buildUtmUrl,
  getCounters,
  nextAdNumber,
  padCode,
  uid,
  STATUSES,
  NEW_AD_STATUS,
  creativeFrom,
  lastUsedName,
} from "../lib/model.js";
import { MESSAGE_CHANNEL } from "../lib/messaging.js";
import { CodeRail, CopyButton, Field, Modal, UtmUrl, cx } from "../ui/bits.jsx";
import CreativeFold from "../ui/creativefold.jsx";

/* ==========================================================================
   Manual add / edit of a single ad, with a live name + UTM preview and the
   creative link control (duplication that happened outside the D/E flow has
   to be linkable by hand).
   ========================================================================== */

export default function AdForm({ data, initial, onClose, onSave }) {
  const isEdit = !!initial;
  const counters = useMemo(() => getCounters(data), [data]);

  const [campaignId, setCampaignId] = useState(initial?.campaignId || data.campaigns[0]?.id || "");
  const [adsetId, setAdsetId] = useState(initial?.adsetId || "");
  // The first free number, which is not always the counter plus one.
  const [number, setNumber] = useState(initial?.number || nextAdNumber(data));
  /* Which kind the ad is, if any, and its version — one of each, because the
     name has one KIND slot. Read through adKind, so another kind needs no
     change here. */
  const initialKind = adKind(initial);
  const [kindKey, setKindKey] = useState(initialKind?.key || "");
  const [version, setVersion] = useState((initialKind && initial[initialKind.versionField]) || "");
  /* PERSONA. This form was written before personas existed and never grew
     the field, which meant editing any ad that had one rebuilt its name
     without the persona segment and dropped the value — AD123|P2|C1|F1|V
     came back out as AD123|C1|F1|V. Held here so an edit leaves it alone. */
  const [persona, setPersona] = useState(initial?.persona || "");
  const [concept, setConcept] = useState(initial?.concept || "");
  const [format, setFormat] = useState(initial?.format || "");
  const [mediaType, setMediaType] = useState(initial?.mediaType || "V");
  const [description, setDescription] = useState(initial?.description || "");
  const [primaryText, setPrimaryText] = useState(initial?.primaryText || "");
  const [headline, setHeadline] = useState(initial?.headline || "");
  const [status, setStatus] = useState(initial?.status || NEW_AD_STATUS);
  const [notes, setNotes] = useState(initial?.notes || "");
  /* Who made it and what it is: one object, because it is one block of
     form. A new ad starts on the last agency used — see THE ONE THAT
     HARDLY EVER CHANGES in model.js — and an ad being edited starts on
     whatever it already says, including on saying nothing. */
  const [creative, setCreative] = useState(() => {
    const held = creativeFrom(initial);
    if (!initial && !held.agency) held.agency = lastUsedName(data, "agency") || "";
    return held;
  });
  const [creativeId, setCreativeId] = useState(initial?.creativeId || null);
  const [sourceAdId, setSourceAdId] = useState(initial?.sourceAdId || null);
  // Ancestry as full codes (["AD045", "AD085"]). Recovered from the name for
  // ads that were logged before this field existed.
  const [duplicateOf, setDuplicateOf] = useState(
    initial?.duplicateOf?.length ? initial.duplicateOf : parseDupChain(initial?.adName)
  );

  const adsetsForCampaign = useMemo(
    () => data.adsets.filter((a) => a.campaignId === campaignId),
    [data.adsets, campaignId]
  );

  useEffect(() => {
    if (!isEdit && adsetsForCampaign.length && !adsetsForCampaign.find((a) => a.id === adsetId)) {
      setAdsetId(adsetsForCampaign[0].id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [campaignId]);

  if (!data.campaigns.length) {
    return (
      <Modal title="Add ad" onClose={onClose}>
        <p style={{ margin: 0, fontSize: 13.5 }}>No campaigns yet — create one from the Builder first.</p>
      </Modal>
    );
  }

  const kind = AD_KINDS.find((k) => k.key === kindKey) || null;
  // What the name uses until a version is typed: the first of this media type.
  const fallbackVersion = `${mediaType === "I" ? "I" : "V"}1`;
  const kindArgs = kind ? { [kind.key]: true, [kind.versionField]: version || fallbackVersion } : {};

  const campaign = data.campaigns.find((c) => c.id === campaignId);
  const adset = data.adsets.find((a) => a.id === adsetId);
  const adName =
    campaign && adset
      ? buildAdName({
          adNumber: number,
          campaignNumber: campaign.number,
          adsetNumber: adset.number,
          ...kindArgs,
          persona,
          concept,
          format,
          mediaType,
          description,
          duplicateOf,
        })
      : "";
  const utmContent = adName ? buildUtmContent(adName) : "";
  /* A click-to-WhatsApp ad has no landing page, so it has no URL — the
     Builder writes none and neither does this. */
  const isMessage = initial?.channel === MESSAGE_CHANNEL;
  const utmUrl =
    !isMessage && adName && campaign && adset
      ? buildUtmUrl({
          /* Where this ad actually points, which for an ad in a page test is
             the rotator and not the website. Rebuilding from the setting
             would have taken it out of the test on the next save. */
          websiteUrl: adDestination(initial, data.settings),
          metaIds: data.settings.metaIds !== false,
          campaignName: campaign.name,
          campaignNumber: campaign.number,
          adsetName: adset.name,
          utmContent,
        })
      : "";

  // Only ever group on a real, non-empty creativeId — never on a shared
  // absence of one.
  const siblings = creativeId ? data.ads.filter((a) => a.creativeId === creativeId && a.id !== initial?.id) : [];

  function handleSubmit(e) {
    e.preventDefault();
    if (!campaign || !adset || !number.trim()) return;
    onSave({
      /* Kept first, overwritten below by what the form actually asks about.
         Anything it does not ask about — splitCode, channel, greeting, and
         whatever a later version of the register adds — survives the edit. */
      ...(initial || {}),
      id: initial?.id || uid("ad"),
      number: number.trim(),
      campaignId,
      adsetId,
      ...kindFields(kindArgs),
      persona,
      concept,
      format,
      mediaType,
      description,
      adName,
      primaryText,
      headline,
      ...creative,
      status,
      notes,
      creativeId: creativeId || uid("creative"),
      sourceAdId,
      duplicateOf,
      utmContent,
      utmUrl,
      createdAt: initial?.createdAt || new Date().toISOString(),
    });
  }

  return (
    <Modal
      title={isEdit ? `Edit ${initial.number}` : "Add ad"}
      onClose={onClose}
      wide
      form
      /* The generated name and link sit outside the scrolling body, so they
         stay visible however far down the form you are. */
      sticky={
        <div className="formpreview on-ink">
          <CodeRail name={adName} labels empty="Pick a campaign and ad set" />
          {utmUrl && (
            <div className="formpreview__url">
              <UtmUrl url={utmUrl} className="preview__url" />
              <CopyButton value={utmUrl} className="icon-btn" title="Copy UTM URL" />
            </div>
          )}
        </div>
      }
      foot={
        <>
          <span style={{ fontSize: 11, color: "var(--graphite)" }}>
            {isEdit ? "Name and link regenerate from these fields." : `Next free number is ${nextAdNumber(data)}.`}
          </span>
          <div className="row">
            <button type="button" className="btn btn--ghost" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" form="ad-form" className="btn btn--primary">
              {isEdit ? "Save changes" : "Add ad"}
            </button>
          </div>
        </>
      }
    >
      <form id="ad-form" onSubmit={handleSubmit} className="formcols">
        <div className="formcol">
          <div className="section-title">Placement</div>
          <div className="stack" style={{ gap: 10 }}>
            <Field label="Campaign">
              <Select className="select" value={campaignId} onChange={(e) => setCampaignId(e.target.value)}>
                {data.campaigns.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.number} — {c.name}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Ad set">
              <Select className="select" value={adsetId} onChange={(e) => setAdsetId(e.target.value)}>
                <option value="">Select ad set…</option>
                {adsetsForCampaign.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.number} — {a.name}
                  </option>
                ))}
              </Select>
            </Field>
            <div className="grid-3" style={{ gap: 8 }}>
              <Field label="Number">
                <input className="input input--code" value={number} onChange={(e) => setNumber(e.target.value)} />
              </Field>
              <Field label="Media">
                <Select className="select" value={mediaType} onChange={(e) => setMediaType(e.target.value)}>
                  <option value="V">Video</option>
                  <option value="I">Image</option>
                </Select>
              </Field>
              <Field label="Status">
                <Select className="select" value={status} onChange={(e) => setStatus(e.target.value)}>
                  {STATUSES.map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </Select>
              </Field>
            </div>

            {/* One KIND slot in the name, so ticking one clears the others. */}
            <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
              {/* THE CATEGORY, WHICH IS THE KIND — see the Builder. One slot
                  in the name, so one answer, and an ad that is none of the
                  four is an OG ad rather than four empty boxes. */}
              {KIND_CHOICES.map((k) => (
                <label className={cx("check check--boxed", (k.key ? kindKey === k.key : !kindKey) && "is-on")} key={k.key || "plain"}>
                  <input
                    type="radio"
                    name="adform-kind"
                    checked={k.key ? kindKey === k.key : !kindKey}
                    onChange={() => {
                      setKindKey(k.key || "");
                      // A version belongs to its kind: switching starts from that kind's own, not the last one's.
                      setVersion(k.key && initialKind?.key === k.key ? initial[AD_KINDS.find((x) => x.key === k.key).versionField] || "" : "");
                      if (k.media) setMediaType(k.media);
                    }}
                  />
                  {k.key === "isTestimonial" ? "Testimonial ad" : k.label}
                </label>
              ))}
            </div>

            {kind ? (
              <Field
                label="Version"
                hint={`Video and image ${kind.label.toLowerCase()} versions count separately — V1, V2… and I1, I2…`}
              >
                <input
                  className="input input--code"
                  value={version}
                  onChange={(e) => setVersion(e.target.value)}
                  placeholder={fallbackVersion}
                />
              </Field>
            ) : (
              <>
                {/* Who it is for, what it argues, how it looks — the order the
                    name is written in. */}
                <div className="grid-3" style={{ gap: 8 }}>
                  <Field label="Persona">
                    <Select className="select" value={persona} onChange={(e) => setPersona(e.target.value)}>
                      <option value="">None</option>
                      {(data.personas || []).map((p) => (
                        <option key={p.code} value={p.code}>
                          {p.code} — {p.label}
                        </option>
                      ))}
                    </Select>
                  </Field>
                  <Field label="Angle">
                    <Select className="select" value={concept} onChange={(e) => setConcept(e.target.value)}>
                      <option value="">None</option>
                      {data.concepts.map((c) => (
                        <option key={c.code} value={c.code}>
                          {c.code} — {c.label}
                        </option>
                      ))}
                    </Select>
                  </Field>
                  <Field label="Format">
                    <Select className="select" value={format} onChange={(e) => setFormat(e.target.value)}>
                      <option value="">None</option>
                      {data.formats.map((f) => (
                        <option key={f.code} value={f.code}>
                          {f.code} — {f.label}
                        </option>
                      ))}
                    </Select>
                  </Field>
                </div>
                <Field label="Description" hint="Spaces, pipes and underscores are stripped.">
                  <input
                    className="input"
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    placeholder="SugarIsOnlyOnePart"
                  />
                </Field>
              </>
            )}
          </div>
        </div>

        <div className="formcol">
          <div className="section-title">Copy</div>
          <div className="stack" style={{ gap: 10 }}>
            <Field label="Headline">
              <input className="input" value={headline} onChange={(e) => setHeadline(e.target.value)} />
            </Field>
            <Field label="Primary text">
              <textarea
                className="textarea"
                rows={7}
                value={primaryText}
                onChange={(e) => setPrimaryText(e.target.value)}
              />
            </Field>
            <Field label="Notes">
              <input className="input" value={notes} onChange={(e) => setNotes(e.target.value)} />
            </Field>

            {/* The same six the Builder asks for, so an ad registered before
                they existed can be told who made it without being rebuilt. */}
            <CreativeFold value={creative} data={data} onChange={(patch) => setCreative((c) => ({ ...c, ...patch }))} />

            <div className="linkbox">
              <div className="linkbox__head">
                <span className="section-title" style={{ margin: 0, fontSize: 10 }}>
                  <Layers size={13} /> Same creative
                </span>
                {(siblings.length > 0 || duplicateOf.length > 0) && (
                  <button
                    type="button"
                    className="btn btn--danger btn--sm"
                    onClick={() => {
                      setCreativeId(uid("creative"));
                      setDuplicateOf([]);
                      setSourceAdId(null);
                    }}
                  >
                    <Unlink size={12} /> Unlink
                  </button>
                )}
              </div>

              {duplicateOf.length > 0 && (
                <div className="chain">
                  {duplicateOf.map((code, i) => (
                    <React.Fragment key={code}>
                      {i > 0 && <span className="chain__arrow">→</span>}
                      <span className="chain__node">{code}</span>
                    </React.Fragment>
                  ))}
                  <span className="chain__arrow">→</span>
                  <span className="chain__node chain__node--self">{number}</span>
                  <button
                    type="button"
                    className="icon-btn icon-btn--light"
                    title="Drop the copy marker from the name (keeps the creative linked)"
                    onClick={() => setDuplicateOf([])}
                  >
                    <X size={12} />
                  </button>
                </div>
              )}

              <p style={{ margin: 0, fontSize: 12, color: "var(--graphite)" }}>
                {duplicateOf.length > 0
                  ? `Marked in the name as ${dupSegments(duplicateOf).join("|")}.`
                  : siblings.length > 0
                  ? `Linked to ${siblings.map((s) => s.number).join(", ")} — no copy marker in the name.`
                  : "Not linked. Pick the ad this one was copied from, or link the creative without touching the name."}
              </p>

              {/* Copied from — sets the marker AND the creative link. */}
              <Select
                className="select"
                value=""
                onChange={(e) => {
                  const src = data.ads.find((a) => a.id === e.target.value);
                  if (!src) return;
                  setDuplicateOf(chainFrom(src));
                  setCreativeId(src.creativeId || uid("creative"));
                  setSourceAdId(src.id);
                }}
              >
                <option value="">Copied from… (adds the D-marker)</option>
                {data.ads
                  .filter((a) => a.id !== initial?.id)
                  .map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.number} — {a.adName}
                    </option>
                  ))}
              </Select>

              {/* Same creative, but the name already exists in Meta and must
                  not change — link only. */}
              <Select
                className="select"
                value=""
                onChange={(e) => {
                  const peer = data.ads.find((a) => a.id === e.target.value);
                  if (peer?.creativeId) setCreativeId(peer.creativeId);
                }}
              >
                <option value="">Link creative only… (name unchanged)</option>
                {data.ads
                  .filter((a) => a.id !== initial?.id)
                  .map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.number} — {a.adName}
                    </option>
                  ))}
              </Select>
            </div>
          </div>
        </div>
      </form>
    </Modal>
  );
}
