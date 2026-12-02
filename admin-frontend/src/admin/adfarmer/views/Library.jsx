import Select from '../../Select.jsx'
import PageInfo from "../ui/pageinfo.jsx";
import React, { useEffect, useMemo, useRef, useState } from "react";
import { Plus, Search, Pencil, Trash2, Layers, FlaskConical, ChevronRight, MessageCircle } from "lucide-react";
import {
  STATUSES,
  adRangeLabel,
  buildGreeting,
  creativeGroupSizes,
  numPart,
  parseDupChain,
  refreshAds,
  repointAd,
  statusBreakdown,
  statusSlug,
} from "../lib/model.js";
import { privateBase, redirectBase } from "../lib/splits.js";
import { MESSAGE_CHANNEL } from "../lib/messaging.js";
import { sampleCount, sampleFates, withSampleAds, withoutSampleAds } from "../lib/sample.js";
import { CodeRail, CopyButton, Empty, StatusChip, UtmUrl, cx } from "../ui/bits.jsx";
import AdForm from "./AdForm.jsx";
import GroupForm from "./GroupForm.jsx";



/* Live first. STATUSES is ordered by the life of an ad — born "Not started",
   then switched on — which is right for the status chip that cycles through
   them, and wrong for a summary, where the number you came to read is how
   many are running right now. */
const TALLY_ORDER = ["Active", "Inactive", "Not started"];

/* ==========================================================================
   PUTTING AN AD THAT ALREADY EXISTS INTO A PAGE TEST

   Every other way into a page test runs through the Builder, which only ever
   makes new ads. Ads already uploaded to Meta had no way in at all: you could
   edit the link over there, and the register would go on saying the ad went
   straight to the website — see repointAd in model.js for the three things
   that then quietly go wrong.

   So the pick is here, on the ad itself, next to the link it changes. Choose
   a test and the UTM URL above becomes the link to paste into Meta. That is
   the last time that link changes: which pages sit behind it, and at what
   share, is decided on Page Tests from then on, and the ad is never touched
   again.

   IT ALLOWS A LINK THIS COMPUTER ANSWERS, AND SAYS SO. Picking a test
   before the redirect has a real address is useful — the register's record
   of which ads are in which test does not depend on one — and the link only
   becomes dangerous when it is pasted into Meta, which is one deliberate act
   per ad with this warning beside it. Saving a reachable Redirect address
   then rebuilds every such link; see repairSplitLinks in model.js.

   The Builder still refuses outright, and the difference is real: it hands
   over a whole batch of strings at once, meant to be pasted immediately.
   ========================================================================== */
function Repoint({ ad, campaign, adset, settings, splits, onPick }) {
  const base = redirectBase(settings);
  const blocked = privateBase(base);
  /* Every test that can be joined, plus whichever one this ad is already in
     even if that one has since been paused — otherwise the only way out of a
     paused test would be to un-pause it first. */
  const options = (splits || []).filter((s) => s.active !== false || s.code === ad.splitCode);
  /* AND THE CODE OF A TEST THAT IS NO LONGER HERE AT ALL.

     An ad outlives the test it was put in: the split gets deleted, or the ad
     is imported from a register that had one. Its link still carries the
     code and the redirect still answers it, so the ad really is pointed
     there — and a <select> whose value matches no option silently displays
     the first one instead, which would have read "Straight to the website"
     and taken the ad out of the test on the first touch of the control. */
  const orphan = Boolean(ad.splitCode) && !options.some((s) => s.code === ad.splitCode);
  if (!options.length && !orphan) return null;

  return (
    <div className="repoint">
      <label className="repoint__pick">
        <span className="repoint__label">Page test</span>
        <select
          className="repoint__select"
          value={ad.splitCode || ""}
          onChange={(e) => onPick(ad, campaign, adset, e.target.value)}
        >
          <option value="">Straight to the website</option>
          {orphan ? <option value={ad.splitCode}>{ad.splitCode} — no page test here by that name</option> : null}
          {options.map((s) => (
            <option key={s.code} value={s.code}>
              {s.name ? `${s.code} — ${s.name}` : s.code}
            </option>
          ))}
        </select>
      </label>
      {orphan ? (
        <p className="field__warn field__warn--block">
          <b>This ad points at {ad.splitCode}, and there is no page test here by that name.</b> Its link still works if
          another funnel answers that code; otherwise the redirect falls back and the ad is no longer in any test you
          can read. Pick one below, or send it straight to the website.
        </p>
      ) : null}
      {blocked && ad.splitCode ? (
        <p className="field__warn field__warn--block">
          <b>Do not paste this link into Meta yet.</b> It answers at {blocked}, which only this computer can reach. Set
          Redirect address on Page Tests and every link like this one is rebuilt with it — then copy it over.
        </p>
      ) : ad.splitCode ? (
        <p className="repoint__note">
          Now copy the link above into this ad in Meta. That is the last time it changes — which pages sit behind it is
          decided on Page Tests from then on.
        </p>
      ) : null}
    </div>
  );
}

const LEVELS = [
  { id: "campaign", label: "CAMPAIGN" },
  { id: "adset", label: "AD SET" },
  { id: "ad", label: "AD" },
];

/* A stacked bar of how the ads underneath are split by status — the "is this
   still running?" answer at a glance, without opening anything. */
function StatusBar({ ads }) {
  const total = ads.length;
  if (!total) return <span className="statusbar__none">no ads</span>;
  const counts = statusBreakdown(ads);
  return (
    <span className="statusbar" title={STATUSES.map((s) => `${counts[s] || 0} ${s}`).join(" · ")}>
      <span className="statusbar__track">
        {STATUSES.map((s) =>
          counts[s] ? (
            <span key={s} className={`statusbar__seg statusbar__seg--${statusSlug(s)}`} style={{ flexGrow: counts[s] }} />
          ) : null
        )}
      </span>
      <span className="statusbar__label">
        {counts.Active ? `${counts.Active} live` : "0 live"} / {total}
      </span>
    </span>
  );
}

function sumStats(ads, statsByAd) {
  if (!statsByAd) return null;
  return ads.reduce(
    (acc, ad) => {
      const s = statsByAd.get(ad.id);
      if (!s) return acc;
      return { leads: acc.leads + s.leads, paid: acc.paid + s.paid };
    },
    { leads: 0, paid: 0 }
  );
}

function LeadCell({ stats }) {
  if (!stats) return <span />;
  if (!stats.leads) return <span className="perfchip perfchip--nil">no opt-ins</span>;
  return (
    <span className="row" style={{ gap: 5 }}>
      <span className="perfchip perfchip--lead">{stats.leads}</span>
      {stats.paid > 0 && <span className="perfchip perfchip--paid">{stats.paid} {stats.paid === 1 ? "lead" : "leads"}</span>}
    </span>
  );
}

export default function Library({ data, update, askConfirm, statsByAd, focusId, onFocusHandled, seedSearch, onSeedHandled }) {
  const [level, setLevel] = useState("ad");
  const [search, setSearch] = useState("");
  const [fCampaign, setFCampaign] = useState("");
  const [fAdset, setFAdset] = useState("");
  const [fStatus, setFStatus] = useState("");
  /* "" any · "none" the ads still going straight to the website · a code. */
  const [fSplit, setFSplit] = useState("");
  const [onlyDuplicates, setOnlyDuplicates] = useState(false);
  const [modal, setModal] = useState(null);
  const [groupModal, setGroupModal] = useState(null);
  const [openId, setOpenId] = useState(null);
  const rowRefs = useRef({});
  const samples = sampleCount(data);
  /* An ad with leads against it has been confirmed by reality, whatever it was
     seeded as. statsByAd is keyed by ad id, so this is the register's own
     answer to "which of these turned out to be real". */
  const confirmed = useMemo(
    () => new Set(data.ads.filter((a) => statsByAd?.get(a.id)?.leads > 0).map((a) => a.number)),
    [data.ads, statsByAd]
  );
  const fates = sampleFates(data, confirmed);

  // Arriving from a Results row: drop to ad level, open that ad, scroll to it.
  useEffect(() => {
    if (!focusId) return;
    setLevel("ad");
    setOpenId(focusId);
    const el = rowRefs.current[focusId];
    if (el) el.scrollIntoView({ block: "center", behavior: "smooth" });
    onFocusHandled?.();
  }, [focusId, onFocusHandled]);

  // Arriving from a strategy-map node: search for that code at ad level.
  useEffect(() => {
    if (!seedSearch) return;
    setLevel("ad");
    setSearch(seedSearch);
    setFCampaign("");
    setFAdset("");
    setFStatus("");
    onSeedHandled?.();
  }, [seedSearch, onSeedHandled]);

  const campaignById = useMemo(() => Object.fromEntries(data.campaigns.map((c) => [c.id, c])), [data.campaigns]);
  const adsetById = useMemo(() => Object.fromEntries(data.adsets.map((a) => [a.id, a])), [data.adsets]);
  const adsetOptions = fCampaign ? data.adsets.filter((a) => a.campaignId === fCampaign) : data.adsets;
  const groupSize = useMemo(() => creativeGroupSizes(data.ads), [data.ads]);
  const adsByCampaign = useMemo(() => {
    const m = {};
    data.ads.forEach((a) => (m[a.campaignId] = m[a.campaignId] ? [...m[a.campaignId], a] : [a]));
    return m;
  }, [data.ads]);
  const adsByAdset = useMemo(() => {
    const m = {};
    data.ads.forEach((a) => (m[a.adsetId] = m[a.adsetId] ? [...m[a.adsetId], a] : [a]));
    return m;
  }, [data.ads]);

  const q = search.trim().toLowerCase();

  const campaignRows = useMemo(
    () =>
      data.campaigns
        .filter((c) => !q || `${c.number} ${c.name} ${c.type}`.toLowerCase().includes(q))
        .sort((a, b) => numPart(a.number) - numPart(b.number)),
    [data.campaigns, q]
  );

  const adsetRows = useMemo(
    () =>
      data.adsets
        .filter((a) => !fCampaign || a.campaignId === fCampaign)
        .filter((a) => !q || `${a.number} ${a.name} ${a.type}`.toLowerCase().includes(q))
        .sort((a, b) => numPart(a.number) - numPart(b.number)),
    [data.adsets, fCampaign, q]
  );

  /* Code -> name, for the chip. A Map and not a list because the question
     asked of it per row is "is this code one of ours, and what is it called". */
  const splitNames = useMemo(
    () => new Map((data.splits || []).map((s) => [s.code, s.name || ""])),
    [data.splits]
  );

  /* The tests to offer in the filter: the register's own, plus any code that
     is on an ad but no longer on a test. The second kind is the whole reason
     to filter — those are the ads that need putting somewhere. */
  const splitOptions = useMemo(() => {
    const rows = (data.splits || []).map((s) => ({ code: s.code, name: s.name || "", known: true }));
    const seen = new Set(rows.map((r) => r.code));
    for (const ad of data.ads) {
      if (ad.splitCode && !seen.has(ad.splitCode)) {
        seen.add(ad.splitCode);
        rows.push({ code: ad.splitCode, name: "", known: false });
      }
    }
    return rows;
  }, [data.splits, data.ads]);

  const adRows = useMemo(() => {
    return data.ads
      .filter((ad) => {
        if (fCampaign && ad.campaignId !== fCampaign) return false;
        if (fAdset && ad.adsetId !== fAdset) return false;
        if (fStatus && ad.status !== fStatus) return false;
        if (fSplit === "none" && ad.splitCode) return false;
        if (fSplit && fSplit !== "none" && ad.splitCode !== fSplit) return false;
        if (onlyDuplicates && !(ad.creativeId && groupSize[ad.creativeId] > 1)) return false;
        if (q) {
          const hay = [ad.adName, ad.description, ad.primaryText, ad.headline, ad.number, ad.notes]
            .filter(Boolean)
            .join(" ")
            .toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => numPart(b.number) - numPart(a.number));
  }, [data.ads, fCampaign, fAdset, fStatus, fSplit, onlyDuplicates, groupSize, q]);

  /* The status split of whatever is currently in view — narrowed by campaign,
     ad set and search, but NOT by status, so the three numbers always add up
     to the same whole and picking one is a filter rather than a puzzle. */
  const statusCounts = useMemo(() => {
    const counts = Object.fromEntries(STATUSES.map((s) => [s, 0]));
    data.ads.forEach((ad) => {
      if (fCampaign && ad.campaignId !== fCampaign) return;
      if (fAdset && ad.adsetId !== fAdset) return;
      if (fSplit === "none" && ad.splitCode) return;
      if (fSplit && fSplit !== "none" && ad.splitCode !== fSplit) return;
      if (onlyDuplicates && !(ad.creativeId && groupSize[ad.creativeId] > 1)) return;
      if (q) {
        const hay = [ad.adName, ad.description, ad.primaryText, ad.headline, ad.number, ad.notes]
          .filter(Boolean)
          .join(" ")
          .toLowerCase();
        if (!hay.includes(q)) return;
      }
      counts[ad.status] = (counts[ad.status] || 0) + 1;
    });
    return counts;
  }, [data.ads, fCampaign, fAdset, fSplit, onlyDuplicates, groupSize, q]);

  const dirty = fCampaign || fAdset || fStatus || fSplit || onlyDuplicates || search;
  const shown = level === "campaign" ? campaignRows.length : level === "adset" ? adsetRows.length : adRows.length;
  const total = level === "campaign" ? data.campaigns.length : level === "adset" ? data.adsets.length : data.ads.length;

  function switchLevel(next) {
    setLevel(next);
    setOpenId(null);
    if (next !== "ad") {
      setFStatus("");
      setOnlyDuplicates(false);
    }
    if (next === "campaign") setFAdset("");
  }

  function drillToAdsets(campaign) {
    setFCampaign(campaign.id);
    setFAdset("");
    switchLevel("adset");
  }

  function drillToAds(adset) {
    setFCampaign(adset.campaignId);
    setFAdset(adset.id);
    switchLevel("ad");
  }

  /* ---------------------------------------------------------------- ads */

  function saveAd(ad) {
    update((prev) => {
      const exists = prev.ads.some((a) => a.id === ad.id);
      return { ...prev, ads: exists ? prev.ads.map((a) => (a.id === ad.id ? ad : a)) : [...prev.ads, ad] };
    });
    setModal(null);
  }

  /* WHERE AN AD THAT ALREADY EXISTS SENDS PEOPLE.

     The ad is in Meta and its link has to change in two places: there, by
     hand, and here, so that the register goes on describing the same ad.
     This is the half that happens here. See repointAd in model.js for what
     goes wrong when only the Meta half is done. */
  function repoint(ad, campaign, adset, splitCode) {
    const next = repointAd(ad, {
      campaign,
      adset,
      settings: data.settings,
      splitCode,
      splitBase: redirectBase(data.settings),
    });
    update((prev) => ({ ...prev, ads: prev.ads.map((a) => (a.id === ad.id ? next : a)) }));
  }

  function cycleStatus(ad) {
    const next = STATUSES[(STATUSES.indexOf(ad.status) + 1) % STATUSES.length];
    update((prev) => ({ ...prev, ads: prev.ads.map((a) => (a.id === ad.id ? { ...a, status: next } : a)) }));
  }

  /* Where an ad sends people, by hand. Meta marks these from the ad set's
     own goal on every sync; this is for an ad built here before Meta has
     anything to say about it, and a hand mark wins. */
  function toggleChannel(ad) {
    const next = ad.channel === MESSAGE_CHANNEL ? undefined : MESSAGE_CHANNEL;
    update((prev) => ({
      ...prev,
      ads: prev.ads.map((a) => (a.id === ad.id ? { ...a, channel: next, greeting: next ? a.greeting || buildGreeting({ adNumber: a.number }) : a.greeting } : a)),
    }));
  }

  function removeAd(ad) {
    askConfirm(`Delete ${ad.number}? Its number stays reserved by the counter, but the row is gone for good.`, () =>
      update((prev) => ({ ...prev, ads: prev.ads.filter((a) => a.id !== ad.id) }))
    );
  }

  /* ------------------------------------------------- campaigns / ad sets */

  function saveGroup(kind, patch) {
    update((prev) => {
      const next =
        kind === "campaign"
          ? { ...prev, campaigns: prev.campaigns.map((c) => (c.id === patch.id ? patch : c)) }
          : { ...prev, adsets: prev.adsets.map((a) => (a.id === patch.id ? patch : a)) };
      // A rename or renumber cascades into every ad's name and link.
      return { ...next, ads: refreshAds(next, prev) };
    });
    setGroupModal(null);
  }

  function removeGroup(kind, item) {
    askConfirm(`Delete ${item.number} — ${item.name}? Its number stays reserved by the counter.`, () => {
      update((prev) =>
        kind === "campaign"
          ? { ...prev, campaigns: prev.campaigns.filter((c) => c.id !== item.id) }
          : { ...prev, adsets: prev.adsets.filter((a) => a.id !== item.id) }
      );
      setGroupModal(null);
    });
  }

  /* ------------------------------------------------------------- render */

  return (
    <div>
      <div className="page-head">
        <PageInfo page="library" />
        <div>
          <div className="eyebrow">Register</div>
          <h1 className="page-head__title">Library</h1>
          <p className="page-head__sub">
            {/* This used to say status was yours to set because there was no
                live Meta connection. There is one now, and it has been
                following Ads Manager for a while — leaving the old sentence
                up was telling people to do by hand a job already done, and
                to distrust a column that was right. */}
            The same register at three depths. Status follows Ads Manager on every sync; set it by hand only for an ad
            Meta has not been told about yet.
          </p>
        </div>
        <div className="row" style={{ gap: 14 }}>
          {/* Each figure is also the filter for it — the count answers the
              question and the click acts on the answer. */}
          <div className="tally">
            {TALLY_ORDER.map((s) => (
              <button
                key={s}
                type="button"
                className={cx("tally__item", `tally__item--${statusSlug(s)}`, fStatus === s && "tally__item--on")}
                title={fStatus === s ? "Show every status again" : `Show only ${s.toLowerCase()} ads`}
                onClick={() => {
                  setLevel("ad");
                  setFStatus(fStatus === s ? "" : s);
                }}
              >
                <b>{statusCounts[s] || 0}</b>
                <span>{s}</span>
              </button>
            ))}
          </div>
          <button type="button" className="btn btn--primary" onClick={() => setModal("new")}>
            <Plus size={15} /> Add ad
          </button>
        </div>
      </div>

      <div className="filters">
        <div className="levels" role="tablist" aria-label="Level">
          {LEVELS.map((l) => (
            <button
              key={l.id}
              type="button"
              role="tab"
              className="levels__btn"
              aria-selected={level === l.id}
              onClick={() => switchLevel(l.id)}
            >
              {l.label}
            </button>
          ))}
        </div>

        <div className="search">
          <Search size={14} />
          <input
            className="input"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={level === "ad" ? "Search names, numbers, copy…" : "Search names and numbers…"}
          />
        </div>

        {level !== "campaign" && (
          <Select
            className="select"
            value={fCampaign}
            onChange={(e) => {
              setFCampaign(e.target.value);
              setFAdset("");
            }}
          >
            <option value="">All campaigns</option>
            {data.campaigns.map((c) => (
              <option key={c.id} value={c.id}>
                {c.number} — {c.name}
              </option>
            ))}
          </Select>
        )}

        {level === "ad" && (
          <>
            <Select className="select" value={fAdset} onChange={(e) => setFAdset(e.target.value)}>
              <option value="">All ad sets</option>
              {adsetOptions.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.number} — {a.name}
                </option>
              ))}
            </Select>
            <Select className="select" value={fStatus} onChange={(e) => setFStatus(e.target.value)}>
              <option value="">Any status</option>
              {STATUSES.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </Select>
            {splitOptions.length > 0 && (
              /* Narrow to "Not in a page test" and work down the list, or to one
                 code and check what is in it. */
              <Select className="select" value={fSplit} onChange={(e) => setFSplit(e.target.value)}>
                <option value="">Any page test</option>
                <option value="none">Not in a page test</option>
                {splitOptions.map((s) => (
                  <option key={s.code} value={s.code}>
                    {s.known ? (s.name ? `${s.code} — ${s.name}` : s.code) : `${s.code} — no test by that name`}
                  </option>
                ))}
              </Select>
            )}
            <label className="check check--boxed">
              <input type="checkbox" checked={onlyDuplicates} onChange={(e) => setOnlyDuplicates(e.target.checked)} />
              Shared creative only
            </label>
          </>
        )}

        {dirty && (
          <button
            type="button"
            className="btn btn--quiet"
            onClick={() => {
              setFCampaign("");
              setFAdset("");
              setFStatus("");
              setFSplit("");
              setOnlyDuplicates(false);
              setSearch("");
            }}
          >
            Clear
          </button>
        )}
        <span className="filters__count">
          {shown}/{total}
        </span>
      </div>

      {samples > 0 && level === "ad" && (
        <div className="notice notice--sample">
          <FlaskConical size={14} />
          <span>
            <strong>{samples} sample ads</strong> — real numbers and ad sets reconstructed from your leads sheet, with
            placeholder copy.{" "}
            {fates.adopted > 0
              ? `Clearing keeps the ${fates.adopted} that have since collected real opt-ins and drops the invented copy from them` +
                (fates.removed > 0 ? `, and removes the ${fates.removed} nothing has pointed at yet.` : ".")
              : "Replace the copy as you go, or clear them before you start logging for real."}
          </span>
          <button
            type="button"
            className="btn btn--danger btn--sm"
            onClick={() =>
              askConfirm(
                fates.adopted > 0
                  ? `Keep the ${fates.adopted} sample ads that have real opt-ins, clearing their placeholder copy` +
                    (fates.removed > 0 ? `, and delete the ${fates.removed} with none?` : "?") +
                    " Anything you added yourself stays."
                  : `Remove all ${samples} sample ads? Anything you added yourself stays.`,
                () => update((d) => withoutSampleAds(d, confirmed))
              )
            }
          >
            Clear samples
          </button>
        </div>
      )}

      {/* ================================================== CAMPAIGN LEVEL */}
      {level === "campaign" &&
        (campaignRows.length === 0 ? (
          <Empty>No campaigns match.</Empty>
        ) : (
          <div className="ledger ledger--group">
            <div className="ledger__head">
              <span>Campaign</span>
              <span>Type</span>
              <span>Ad sets</span>
              <span>Ads</span>
              <span>Opt-ins / leads</span>
              <span />
            </div>
            {campaignRows.map((c) => {
              const sets = data.adsets.filter((a) => a.campaignId === c.id);
              const ads = adsByCampaign[c.id] || [];
              const open = openId === c.id;
              return (
                <React.Fragment key={c.id}>
                  <div
                    className={cx("ledger__row", open && "ledger__row--open")}
                    onClick={() => setOpenId(open ? null : c.id)}
                  >
                    <div className="group__id">
                      <ChevronRight size={13} className={cx("group__chev", open && "group__chev--open")} />
                      <span className="group__code">{c.number}</span>
                      <span className="group__name">{c.name}</span>
                    </div>
                    <div className="ledger__meta">{c.type}</div>
                    <div className="ledger__meta">{sets.length}</div>
                    <div>
                      <StatusBar ads={ads} />
                    </div>
                    <div>
                      <LeadCell stats={sumStats(ads, statsByAd)} />
                    </div>
                    <div className="ledger__actions" onClick={(e) => e.stopPropagation()}>
                      <button
                        type="button"
                        className="icon-btn icon-btn--light"
                        title="Edit campaign"
                        onClick={() => setGroupModal({ kind: "campaign", item: c })}
                      >
                        <Pencil size={14} />
                      </button>
                    </div>
                  </div>

                  {open && (
                    <div className="ledger__detail ledger__detail--children">
                      <div className="detail-block detail-block--wide">
                        <div className="detail-block__key">
                          {sets.length} ad set{sets.length === 1 ? "" : "s"}
                          <button type="button" className="btn btn--quiet btn--sm" onClick={() => drillToAdsets(c)}>
                            open in ad-set view →
                          </button>
                        </div>
                        {sets.length === 0 ? (
                          <p style={{ fontSize: 12.5, color: "var(--graphite)" }}>Nothing under this campaign yet.</p>
                        ) : (
                          <div className="childlist">
                            {sets.map((s) => {
                              const kids = adsByAdset[s.id] || [];
                              return (
                                <button key={s.id} type="button" className="child" onClick={() => drillToAds(s)}>
                                  <span className="child__code">{s.number}</span>
                                  <span className="child__name">{s.name}</span>
                                  <span className="child__meta">{s.type}</span>
                                  <span className="child__meta">{adRangeLabel(kids, s)}</span>
                                  <StatusBar ads={kids} />
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    </div>
                  )}
                </React.Fragment>
              );
            })}
          </div>
        ))}

      {/* ==================================================== AD SET LEVEL */}
      {level === "adset" &&
        (adsetRows.length === 0 ? (
          <Empty>No ad sets match.</Empty>
        ) : (
          <div className="ledger ledger--group">
            <div className="ledger__head">
              <span>Ad set</span>
              <span>Type</span>
              <span>Ad range</span>
              <span>Ads</span>
              <span>Opt-ins / leads</span>
              <span />
            </div>
            {adsetRows.map((s) => {
              const campaign = campaignById[s.campaignId];
              const ads = adsByAdset[s.id] || [];
              const open = openId === s.id;
              return (
                <React.Fragment key={s.id}>
                  <div
                    className={cx("ledger__row", open && "ledger__row--open")}
                    onClick={() => setOpenId(open ? null : s.id)}
                  >
                    <div className="group__id">
                      <ChevronRight size={13} className={cx("group__chev", open && "group__chev--open")} />
                      <span className="group__code">{s.number}</span>
                      <span className="group__name">
                        {s.name}
                        <em className="group__parent">{campaign?.number || "—"}</em>
                      </span>
                    </div>
                    <div className="ledger__meta">{s.type}</div>
                    <div className={cx("ledger__range", !ads.length && s.historicalAdRange && "ledger__range--hist")}>
                      {adRangeLabel(ads, s)}
                    </div>
                    <div>
                      <StatusBar ads={ads} />
                    </div>
                    <div>
                      <LeadCell stats={sumStats(ads, statsByAd)} />
                    </div>
                    <div className="ledger__actions" onClick={(e) => e.stopPropagation()}>
                      <button
                        type="button"
                        className="icon-btn icon-btn--light"
                        title="Edit ad set"
                        onClick={() => setGroupModal({ kind: "adset", item: s })}
                      >
                        <Pencil size={14} />
                      </button>
                    </div>
                  </div>

                  {open && (
                    <div className="ledger__detail ledger__detail--children">
                      <div className="detail-block detail-block--wide">
                        <div className="detail-block__key">
                          {ads.length} ad{ads.length === 1 ? "" : "s"}
                          {ads.length > 0 && (
                            <button type="button" className="btn btn--quiet btn--sm" onClick={() => drillToAds(s)}>
                              open in ad view →
                            </button>
                          )}
                        </div>
                        {ads.length === 0 ? (
                          <p style={{ fontSize: 12.5, color: "var(--graphite)" }}>
                            {s.historicalAdRange
                              ? `No individual ads logged — this set is covered by the legacy range ${s.historicalAdRange.start}–${s.historicalAdRange.end}.`
                              : "No ads logged in this set yet."}
                          </p>
                        ) : (
                          <div className="childlist">
                            {ads
                              .slice()
                              .sort((a, b) => numPart(a.number) - numPart(b.number))
                              .map((ad) => (
                                <button
                                  key={ad.id}
                                  type="button"
                                  className="child"
                                  onClick={() => {
                                    drillToAds(s);
                                    setOpenId(ad.id);
                                  }}
                                >
                                  <CodeRail name={ad.adName} size="sm" />
                                  <span className="child__meta child__meta--grow">{ad.headline || ""}</span>
                                  <StatusChip status={ad.status} />
                                </button>
                              ))}
                          </div>
                        )}
                      </div>
                    </div>
                  )}
                </React.Fragment>
              );
            })}
          </div>
        ))}

      {/* ======================================================== AD LEVEL */}
      {level === "ad" &&
        (adRows.length === 0 ? (
          <Empty>
            {data.ads.length === 0 ? (
              <>
                <p style={{ margin: "0 0 14px" }}>
                  No ads logged yet. Add one here, or batch-create them in the Builder so the numbering is assigned for
                  you.
                </p>
                <button type="button" className="btn btn--ghost" onClick={() => update(withSampleAds)}>
                  <FlaskConical size={13} /> Load sample ads
                </button>
              </>
            ) : (
              "Nothing matches these filters."
            )}
          </Empty>
        ) : (
          <div className="ledger">
            <div className="ledger__head">
              <span>Ad name</span>
              <span>Campaign / set</span>
              <span>Status</span>
              <span>{statsByAd ? "Opt-ins / leads" : "Headline"}</span>
              <span />
            </div>
            {adRows.map((ad) => {
              const campaign = campaignById[ad.campaignId];
              const adset = adsetById[ad.adsetId];
              const open = openId === ad.id;
              const dupes = ad.creativeId ? groupSize[ad.creativeId] || 0 : 0;
              const siblings = ad.creativeId
                ? data.ads.filter((a) => a.creativeId && a.creativeId === ad.creativeId && a.id !== ad.id)
                : [];
              const source = ad.sourceAdId ? data.ads.find((a) => a.id === ad.sourceAdId) : null;
              const chain = ad.duplicateOf?.length ? ad.duplicateOf : parseDupChain(ad.adName);

              return (
                <React.Fragment key={ad.id}>
                  <div
                    ref={(el) => {
                      rowRefs.current[ad.id] = el;
                    }}
                    className={cx("ledger__row", open && "ledger__row--open")}
                    onClick={() => setOpenId(open ? null : ad.id)}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        setOpenId(open ? null : ad.id);
                      }
                    }}
                  >
                    <div className="ledger__id">
                      <CodeRail name={ad.adName} />
                      {dupes > 1 && (
                        <span className="tag tag--creative">
                          <Layers size={10} /> {dupes} versions
                        </span>
                      )}
                      {/* WHICH TEST THIS AD IS IN, WITHOUT OPENING IT.

                          A page test is a property of the ad's link, and the
                          link is three clicks down inside the row. With a
                          register this size that meant the only way to answer
                          "which ads are still going straight to the website"
                          was to open all of them one at a time. */}
                      {ad.splitCode && (
                        <span
                          className={cx("tag", "tag--split", !splitNames.has(ad.splitCode) && "tag--split-lost")}
                          title={
                            splitNames.has(ad.splitCode)
                              ? `In page test ${ad.splitCode}${splitNames.get(ad.splitCode) ? ` — ${splitNames.get(ad.splitCode)}` : ""}. Its link sends people to one of that test's pages.`
                              : `Points at page test ${ad.splitCode}, and there is no test here by that name.`
                          }
                        >
                          <FlaskConical size={10} /> {ad.splitCode}
                        </span>
                      )}
                    </div>
                    <div className="ledger__loc">
                      {campaign?.number || "—"} · {adset?.number || "—"}
                    </div>
                    <div>
                      <StatusChip status={ad.status} onClick={() => cycleStatus(ad)} />
                    </div>
                    <div className="ledger__headline">
                      {statsByAd ? <LeadCell stats={statsByAd.get(ad.id) || { leads: 0, paid: 0 }} /> : ad.headline || ""}
                    </div>
                    <div className="ledger__actions" onClick={(e) => e.stopPropagation()}>
                      {ad.channel === MESSAGE_CHANNEL && (
                        <span className="chanchip" title="A click-to-WhatsApp ad: no opt-ins, no ₹199 — judged on conversations">
                          <MessageCircle size={10} />
                          WhatsApp
                        </span>
                      )}
                      <CopyButton
                        value={ad.channel === MESSAGE_CHANNEL ? ad.greeting || "" : ad.utmUrl}
                        title={ad.channel === MESSAGE_CHANNEL ? "Copy the pre-filled message" : "Copy UTM URL"}
                      />
                      <button type="button" className="icon-btn icon-btn--light" title="Edit" onClick={() => setModal(ad)}>
                        <Pencil size={14} />
                      </button>
                      <button
                        type="button"
                        className="icon-btn icon-btn--light icon-btn--danger"
                        title="Delete"
                        onClick={() => removeAd(ad)}
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  </div>

                  {open && (
                    <div className="ledger__detail">
                      <div className="detail-block detail-block--wide">
                        <div className="detail-block__key">Anatomy</div>
                        <CodeRail name={ad.adName} labels size="lg" />
                      </div>

                      <div className="detail-block">
                        <div className="detail-block__key">Primary text</div>
                        <p>{ad.primaryText || "—"}</p>
                        {ad.headline && (
                          <>
                            <div className="detail-block__key" style={{ marginTop: 12 }}>
                              Headline
                            </div>
                            <p>{ad.headline}</p>
                          </>
                        )}
                      </div>

                      <div className="detail-block">
                        <div className="detail-block__key">Campaign content</div>
                        <div className="urlbox" style={{ marginBottom: 8 }}>
                          <code>{ad.utmContent || "—"}</code>
                          <CopyButton value={ad.utmContent} title="Copy campaign content" />
                        </div>
                        {ad.channel === MESSAGE_CHANNEL ? (
                          <>
                            {/* A click-to-WhatsApp ad has no landing page, so
                                there is no URL to show. The pre-filled message
                                is what carries the ad number into the chat. */}
                            <div className="detail-block__key">WhatsApp message</div>
                            <div className="urlbox">
                              <code>{ad.greeting || buildGreeting({ adNumber: ad.number, adsetNumber: adset?.number })}</code>
                              <CopyButton
                                value={ad.greeting || buildGreeting({ adNumber: ad.number, adsetNumber: adset?.number })}
                                title="Copy the pre-filled message"
                              />
                            </div>
                          </>
                        ) : (
                          <>
                            <div className="detail-block__key">UTM URL</div>
                            <div className="urlbox">
                              <UtmUrl url={ad.utmUrl} />
                              <CopyButton value={ad.utmUrl} title="Copy UTM URL" />
                            </div>
                          </>
                        )}
                        <div className="detail-block__key" style={{ marginTop: 10 }}>
                          Where it sends people
                        </div>
                        <button
                          type="button"
                          className="btn btn--quiet btn--sm"
                          onClick={() => toggleChannel(ad)}
                          title="Meta marks these from the ad set's own goal; this is for an ad built before Meta has said."
                        >
                          <MessageCircle size={12} />
                          {ad.channel === MESSAGE_CHANNEL ? "WhatsApp — make it a website ad" : "Website — make it a WhatsApp ad"}
                        </button>
                        {ad.channel !== MESSAGE_CHANNEL && (
                          <Repoint
                            ad={ad}
                            campaign={campaign}
                            adset={adset}
                            settings={data.settings}
                            splits={data.splits}
                            onPick={repoint}
                          />
                        )}
                      </div>

                      {(siblings.length > 0 || source || chain.length > 0) && (
                        <div className="detail-block detail-block--wide">
                          <div className="detail-block__key">
                            Same creative {source ? `· copied from ${source.number}` : ""}
                          </div>
                          {chain.length > 0 && (
                            <div className="chain" style={{ marginBottom: 8 }}>
                              {chain.map((code, i) => (
                                <React.Fragment key={code}>
                                  {i > 0 && <span className="chain__arrow">→</span>}
                                  <span className="chain__node">{code}</span>
                                </React.Fragment>
                              ))}
                              <span className="chain__arrow">→</span>
                              <span className="chain__node chain__node--self">{ad.number}</span>
                            </div>
                          )}
                          <div className="siblings">
                            {siblings.map((sib) => (
                              <span key={sib.id} className="sibling">
                                {sib.number}
                                <span className="sibling__set">{adsetById[sib.adsetId]?.number || "—"}</span>
                                <StatusChip status={sib.status} onClick={() => cycleStatus(sib)} />
                              </span>
                            ))}
                            {siblings.length === 0 && (
                              <span style={{ fontSize: 12, color: "var(--graphite)" }}>
                                Nothing else runs this creative yet.
                              </span>
                            )}
                          </div>
                        </div>
                      )}

                      {ad.notes && (
                        <div className="detail-block detail-block--wide">
                          <div className="detail-block__key">Notes</div>
                          <p>{ad.notes}</p>
                        </div>
                      )}
                    </div>
                  )}
                </React.Fragment>
              );
            })}
          </div>
        ))}

      {modal && (
        <AdForm data={data} initial={modal === "new" ? null : modal} onClose={() => setModal(null)} onSave={saveAd} />
      )}

      {groupModal && (
        <GroupForm
          kind={groupModal.kind}
          initial={groupModal.item}
          data={data}
          onClose={() => setGroupModal(null)}
          onSave={(patch) => saveGroup(groupModal.kind, patch)}
          onDelete={() => removeGroup(groupModal.kind, groupModal.item)}
        />
      )}
    </div>
  );
}
