import Select from '../../Select.jsx'
import PageInfo from "../ui/pageinfo.jsx";
import React, { useEffect, useMemo, useRef, useState } from "react";
import { Plus, X, Save, Layers } from "lucide-react";
import {
  ACTION_TYPES,
  AD_KINDS,
  ADSET_TYPES,
  DESTINATION_TYPE,
  KIND_CHOICES,
  NEW_CAMPAIGN,
  adKind,
  isDuplicateAction,
  kindFields,
  kindLabel,
  onlyKind,
  computePlan,
  getCounters,
  heldByRanges,
  heldByTheFloor,
  makeBlankRow,
  nextAdNumber,
  numberRuns,
  padCode,
  uid,
  NEW_AD_STATUS,
  suggestedTargetAdset,
  GREETING_DEFAULT,
} from "../lib/model.js";
import { emptyPage, emptySplit, nextSplitCode, privateBase, redirectBase, splitLink, splitTitle } from "../lib/splits.js";
import { todayIso } from "../lib/daterange.js";
import { alreadyCopiedInto } from "../lib/moves.js";
import CreativeFold from "../ui/creativefold.jsx";
import ScriptFold from "../ui/scriptfold.jsx";
import { adminApi } from "../../adminApi.js";
import { SplitForm } from "./Splits.jsx";
import { CodeRail, CopyButton, Field, cx } from "../ui/bits.jsx";

/* ==========================================================================
   UTM & NAMING BUILDER

   Left: the action type (A-F) and whatever that type needs. Right: a sticky
   preview that assembles the real ad names and full UTM URLs before anything
   is written. Numbers are never typed by hand — they come from the counter.
   ========================================================================== */

export default function Builder({ data, update, onDone, seed, onSeedHandled, foreignCodes = null }) {
  const [actionType, setActionType] = useState("A");
  const [campaignId, setCampaignId] = useState("");
  /* Kept apart from campaignId on purpose. That one belongs to B and C, and
     reusing it here would mean a campaign picked on B silently followed you
     into D and rehomed a duplicate you never touched. "" means "wherever the
     ads come from", which is the old behaviour and still the right default. */
  const [destCampaignId, setDestCampaignId] = useState("");
  const [adsetId, setAdsetId] = useState("");
  const [newCampaignDesc, setNewCampaignDesc] = useState("");
  const [newCampaignType, setNewCampaignType] = useState("Prospect");
  const [newAdSetDesc, setNewAdSetDesc] = useState("");
  const [newAdSetType, setNewAdSetType] = useState("Prospect");
  const [adSetMode, setAdSetMode] = useState("new");
  const [rows, setRows] = useState([makeBlankRow(data)]);
  const [sourceAdIds, setSourceAdIds] = useState([]);
  const [sourceFilterAdset, setSourceFilterAdset] = useState("");
  const [websiteUrl, setWebsiteUrl] = useState(data.settings.websiteUrl || "");
  /* Where the ad sends people. A click-to-WhatsApp ad has no landing page,
     so there is no URL to carry utm_content — the ad number rides in the
     pre-filled message instead, which is the only thing that survives the
     jump into WhatsApp. See buildGreeting in lib/model.js. */
  const [messaging, setMessaging] = useState(false);
  /* Or a page test instead of the website: the ad points at /go/SP1 and the
     link splits the clicks between two landing pages. One choice for the
     whole batch — a split is a comparison of pages, and a batch half in it
     would not be one. See lib/splits.js. */
  const [splitCode, setSplitCode] = useState("");
  const [greetingText, setGreetingText] = useState(data.settings.greeting || GREETING_DEFAULT);
  const [adNumberFloor, setAdNumberFloor] = useState(data.settings.adNumberFloor || "");
  const [frontPrice, setFrontPrice] = useState(String(data.settings.frontPrice ?? ""));
  const metaIds = data.settings.metaIds !== false;
  /* Where a page test's link is answered from — the setting, or this app's
     own address, which is where the redirect lives until it is moved. */
  const splitBase = redirectBase(data.settings);
  const splits = (data.splits || []).filter((s) => s.active !== false);
  /* The test this batch points at, and its pages, read straight out of the
     register rather than copied into state — so the Builder and the Page
     Tests screen are editing one thing and cannot drift apart.

     A LIST, not an A and a B. This panel was written when a test was two
     pages and it went on printing two fields, two halves and one slider
     after the test grew to four: a four-page split read "A 25% / B 25%",
     which adds up to nothing anybody wants, and the slider set A and B and
     left C and D where they were — so one drag produced a split adding to a
     hundred and fifty. Whatever the test has, this shows. */
  const chosenSplit = splits.find((s) => s.code === splitCode) || null;
  const splitPages = chosenSplit?.pages?.length ? chosenSplit.pages : [emptyPage("A"), emptyPage("B")];
  const livePages = splitPages.filter((p) => Number(p.weight) > 0);
  const blankPages = livePages.filter((p) => !String(p.url || "").trim());
  const splitOut = chosenSplit ? splitLink(splitBase, chosenSplit.code) : "";
  /* Asked of the RESOLVED address, not of the setting, because the setting
     being empty is the whole problem: empty resolves to this browser tab,
     and this browser tab is localhost while the ad is for Meta. */
  const splitHost = chosenSplit ? privateBase(splitBase) : "";
  /* The page-test editor, opened over the Builder rather than navigated to.
     A batch half built is held in this component's state and navigating away
     would lose it, so setting up a test cannot cost somebody their ads. */
  const [splitEdit, setSplitEdit] = useState(null);

  const pickSplit = (value) => setSplitCode(value);

  /* A new test opens as A against B — the test almost everybody means — with
     page A already pointing at the website, because the page already running
     is nearly always the one being tested AGAINST. The next code is issued
     here so the dialog opens with it filled in, but NOTHING is written to the
     register until Create is pressed: an abandoned dialog used to leave a
     nameless empty test behind in the list. */
  const newSplitDraft = () => ({
    ...emptySplit(nextSplitCode(data.splits || [], foreignCodes)),
    pages: [{ ...emptyPage("A"), url: websiteUrl || data.settings?.websiteUrl || "" }, emptyPage("B")],
  });

  /* Saved from the dialog, and the batch points at it straight away — the
     only reason it was being set up mid-build. */
  const saveSplit = (next) => {
    const row = { ...next, id: next.id || uid("split"), created: next.created || todayIso() };
    update((prev) => {
      const list = prev.splits || [];
      return {
        ...prev,
        splits: list.some((s) => s.id === row.id) ? list.map((s) => (s.id === row.id ? row : s)) : [...list, row],
      };
    });
    setSplitCode(row.code);
    setSplitEdit(null);
  };

  /* The share each page gets is NOT set here. It was, and that is what
     broke: a control that knows about two pages cannot be trusted with four.
     Shares, adding a page and switching one off all live on Page Tests, where the
     arithmetic is done once for however many pages there are. This panel
     does the half somebody actually has in front of them while building an
     ad — where each page points — and says where the other half lives. */
  // The saved batch, held so the panel can hand the exact strings over.
  const [handoff, setHandoff] = useState(null);

  // Follow external changes (a restored backup, an import) without fighting
  // the field while it is being typed in.
  useEffect(() => setWebsiteUrl(data.settings.websiteUrl || ""), [data.settings.websiteUrl]);
  useEffect(() => setAdNumberFloor(data.settings.adNumberFloor || ""), [data.settings.adNumberFloor]);
  useEffect(() => setFrontPrice(String(data.settings.frontPrice ?? "")), [data.settings.frontPrice]);
  /* THE RUNG THE LADDER NAMED, HELD ACROSS THE RE-RENDER THAT FOLLOWS.

     Two effects set the destination set and they ran in that order: the
     seed chose AS013, the step the ladder was actually sending the ad to,
     and then this one — woken by the same seed setting the action — chose
     AS012 over the top of it, because asked without a rung it answers with
     the first Retest set in the register.

     A ref rather than state: it is read by an effect that runs in the same
     commit as the one that writes it, and state would arrive a render too
     late. Cleared to null the moment the action is picked by hand, which
     is a choice about a KIND of set and carries no rung with it. */
  const seeded = useRef(null);

  /* Choosing a destination action by hand gets the same default as arriving
     from Moves — the existing set of that type, if there is one. */
  useEffect(() => {
    setHandoff(null);
    setDestCampaignId("");
    if (!isDuplicateAction(actionType)) return;
    const rung = seeded.current?.action === actionType ? seeded.current.rung : null;
    const target = suggestedTargetAdset(data, actionType, data.ads.filter((a) => sourceAdIds.includes(a.id)), rung);
    if (target) {
      setAdSetMode("existing");
      setAdsetId(target.id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [actionType]);

  /* A move started on the Moves screen arrives here rather than being carried
     out there: promoting an ad has to mint a number and a D-marker, and that
     only happens in one place. */
  useEffect(() => {
    if (!seed) return;
    const ids = seed.sourceAdIds || [];
    // Before setActionType, because the effect that reads it runs on the
    // render that call causes.
    seeded.current = seed.toRung ? { action: seed.actionType, rung: seed.toRung } : null;
    setActionType(seed.actionType);
    setSourceAdIds(ids);
    /* Land on the Winner or Graveyard set that already exists rather than
       minting a second one. This used to force "new" and produced
       AS012_Graveyard beside AS008 on the first use. */
    const target = suggestedTargetAdset(data, seed.actionType, data.ads.filter((a) => ids.includes(a.id)), seed.toRung);
    setAdSetMode(target ? "existing" : "new");
    setAdsetId(target ? target.id : "");
    setHandoff(null);
    onSeedHandled?.();
  }, [seed, onSeedHandled, data]);

  // Folds the in-progress "Known latest ad #" edit into a live view of the
  // data, so the next-number hints and the preview update as it is typed
  // rather than only after the next save.
  const effectiveData = useMemo(
    () => ({ ...data, settings: { ...data.settings, adNumberFloor } }),
    [data, adNumberFloor]
  );
  const counters = useMemo(() => getCounters(effectiveData), [effectiveData]);
  /* THE NUMBERS NOBODY IS USING, AND WHY SOME OF THEM CANNOT BE USED.

     Read off the live view rather than the saved register, so typing in
     the floor above shows what that floor would free before it is saved.
     See THE HOLES THE FLOOR IS HOLDING SHUT in lib/model.js. */
  const held = useMemo(() => heldByTheFloor(effectiveData), [effectiveData]);
  // See THE NUMBERS A HISTORICAL RANGE IS HOLDING in lib/model.js.
  const ranges = useMemo(() => heldByRanges(effectiveData), [effectiveData]);
  /* Deduped: two ranges can overlap, and AD050 sits inside both AS005's
     and AS006's, which counted it twice and printed it twice. */
  const rangeNums = useMemo(
    () => [...new Set(ranges.flatMap((r) => r.numbers))].sort((a, b) => a - b),
    [ranges]
  );
  const rangeRecords = useMemo(() => ranges.filter((r) => r.onlyRecord).map((r) => r.set.number), [ranges]);
  const nextNumber = useMemo(() => nextAdNumber(effectiveData), [effectiveData]);

  /* Lowering the line to just under the lowest of them, which is the only
     thing that frees a number the account has said Meta may hold. One
     press rather than working out what to type, because the figure to
     type is a subtraction nobody should have to do. */
  /* Taking the ranges off the sets that are holding numbers. The ones
     whose ads are all logged lose nothing — the ads are the record. The
     ones with no ads logged lose the record, which is why the note says
     so before this is pressed rather than after. */
  const releaseRanges = () => {
    if (!ranges.length) return;
    const ids = new Set(ranges.map((r) => r.set.id));
    update((prev) => ({
      ...prev,
      adsets: (prev.adsets || []).map((s) => (ids.has(s.id) ? { ...s, historicalAdRange: null } : s)),
    }));
  };

  const releaseHeld = () => {
    if (!held.length) return;
    const next = held[0] > 1 ? padCode("AD", held[0] - 1) : "";
    setAdNumberFloor(next);
    update((prev) => ({ ...prev, settings: { ...prev.settings, adNumberFloor: next } }));
  };

  const plan = useMemo(
    () =>
      computePlan({
        data: effectiveData,
        actionType,
        campaignId,
        adsetId,
        newCampaignDesc,
        newCampaignType,
        newAdSetDesc,
        newAdSetType,
        adSetMode,
        rows,
        sourceAdIds,
        websiteUrl,
        destCampaignId,
        messaging,
        greetingText,
        splitCode,
        splitBase,
      }),
    [
      effectiveData, actionType, campaignId, adsetId, newCampaignDesc, newCampaignType,
      newAdSetDesc, newAdSetType, adSetMode, rows, sourceAdIds, websiteUrl, destCampaignId,
      messaging, greetingText, splitCode, splitBase,
    ]
  );


  /* The warning, from a function the tests can reach — see
     alreadyCopiedInto in lib/moves.js. The target is the resolved plan
     rather than the raw picker, so "new ad set" correctly warns about
     nothing. */
  const alreadyThere = useMemo(
    () => (isDuplicateAction(actionType) ? alreadyCopiedInto(data.ads.filter((a) => sourceAdIds.includes(a.id)), plan?.adset?.id, data) : []),
    [actionType, plan, sourceAdIds, data]
  );

  function updateRow(rid, patch) {
    setRows((rs) => rs.map((r) => (r.rid === rid ? { ...r, ...patch } : r)));
  }
  /* The Avatar list is the one the VSL admin's Ad Script page keeps
     (Customise options), read from the same place. */
  const [avatars, setAvatars] = useState([]);
  useEffect(() => {
    let live = true;
    adminApi
      .adTaxonomy()
      .then((d) => live && setAvatars(Array.isArray(d?.taxonomy?.avatar) ? d.taxonomy.avatar : []))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);
  const avatarSelect = (r) => (
    <Select className="select" value={r.avatar || ""} onChange={(e) => updateRow(r.rid, { avatar: e.target.value })}>
      <option value="">No avatar</option>
      {[...avatars, ...(r.avatar && !avatars.includes(r.avatar) ? [r.avatar] : [])].map((v) => (
        <option key={v} value={v}>
          {v}
        </option>
      ))}
    </Select>
  );
  function addRow() {
    setRows((rs) => [...rs, makeBlankRow(data)]);
  }
  function removeRow(rid) {
    setRows((rs) => (rs.length > 1 ? rs.filter((r) => r.rid !== rid) : rs));
  }

  function commitSettings() {
    const price = Number(String(frontPrice).replace(/[^0-9.]/g, "")) || 0;
    if (
      websiteUrl === data.settings.websiteUrl &&
      adNumberFloor === data.settings.adNumberFloor &&
      price === data.settings.frontPrice
    ) {
      return;
    }
    update((prev) => ({
      ...prev,
      settings: { ...prev.settings, websiteUrl, adNumberFloor, frontPrice: price },
    }));
  }

  function handleSave() {
    if (!plan.valid) return;
    update((prev) => {
      let campaigns = prev.campaigns;
      let adsets = prev.adsets;
      let cId = plan.campaign.id;
      if (plan.isNewCampaign) {
        const nc = {
          id: uid("camp"),
          number: plan.campaign.number,
          name: plan.campaign.name,
          type: plan.campaign.type,
          createdAt: new Date().toISOString(),
        };
        campaigns = [...campaigns, nc];
        cId = nc.id;
      }
      let asId = plan.adset.id;
      if (plan.isNewAdSet) {
        const na = {
          id: uid("as"),
          number: plan.adset.number,
          name: plan.adset.name,
          campaignId: cId,
          type: plan.adset.type,
          createdAt: new Date().toISOString(),
          historicalAdRange: null,
        };
        adsets = [...adsets, na];
        asId = na.id;
      }
      const newAds = plan.ads.map((a) => ({
        id: uid("ad"),
        number: a.number,
        campaignId: cId,
        adsetId: asId,
        ...kindFields(a),
        persona: a.persona || "",
        concept: a.concept || "",
        format: a.format || "",
        mediaType: a.mediaType || "V",
        description: a.description || "",
        adName: a.adName,
        primaryText: a.primaryText || "",
        headline: a.headline || "",
        avatar: a.avatar || "",
        scriptHook: a.scriptHook || "",
        scriptBody: a.scriptBody || "",
        scriptFooter: a.scriptFooter || "",
        /* Nothing has been built in Ads Manager yet — that is the next step,
           not something already done. Retired ads (E) go into a Graveyard ad
           set and are simply off, which is what Meta reports for them too.

           F is the one that looks like E and must not behave like it. A
           Graveyard copy is off because the decision is made; a Retest copy is
           waiting for a budget and a switch, which is a thing still to do.
           Landing it Inactive would file it as finished and drop it out of
           every count of what is left to set up. */
        status: actionType === "E" ? "Inactive" : NEW_AD_STATUS,
        utmContent: a.utmContent,
        utmUrl: a.utmUrl,
        /* Which page test this ad's link goes through, if any — see lib/splits.js.
           Left off the row entirely when there is none. */
        ...(a.splitCode ? { splitCode: a.splitCode } : {}),
        // A messaging ad: no URL, a greeting with its number in it.
        channel: a.channel || undefined,
        greeting: a.greeting || undefined,
        notes: "",
        // D/E/F duplicate or move an existing ad, so they inherit its creativeId
        // (grouping them as "the same creative") instead of getting a fresh
        // one. A/B/C rows have no source, so each starts its own family.
        creativeId: a.creativeId || uid("creative"),
        sourceAdId: a.sourceAdId || null,
        duplicateOf: a.duplicateOf || [],
        createdAt: new Date().toISOString(),
      }));
      return {
        ...prev,
        campaigns,
        adsets,
        ads: [...prev.ads, ...newAds],
        settings: { ...prev.settings, websiteUrl, adNumberFloor, greeting: greetingText },
      };
    });
    setHandoff({
      campaign: plan.campaign.name,
      adset: plan.adset.name,
      ads: plan.ads.map((a) => ({
        number: a.number,
        adName: a.adName,
        utmUrl: a.utmUrl,
        greeting: a.greeting || "",
        headline: a.headline || "",
        primaryText: a.primaryText || "",
      })),
    });
    setRows([makeBlankRow(data)]);
    setSourceAdIds([]);
    setNewAdSetDesc("");
    /* Also after a duplicate that minted one — otherwise the next batch
       reopens on a description belonging to the campaign just saved, and the
       C-number beside it has already moved on. */
    if (actionType === "A" || destCampaignId === NEW_CAMPAIGN) {
      setNewCampaignDesc("");
      setDestCampaignId("");
    }
  }

  const isBatch = actionType === "A" || actionType === "B" || actionType === "C";
  const isDup = isDuplicateAction(actionType);
  const dupWord = DESTINATION_TYPE[actionType];
  const filteredSourceAds = data.ads.filter((a) => !sourceFilterAdset || a.adsetId === sourceFilterAdset);
  /* Which campaigns the picked ads come from. One is the ordinary case and
     names the default; two or more means the old "take the first" rule was
     about to file half the batch under a campaign it never belonged to. */
  const sourceCampaigns = [...new Set(data.ads.filter((a) => sourceAdIds.includes(a.id)).map((a) => a.campaignId))]
    .map((id) => data.campaigns.find((c) => c.id === id))
    .filter(Boolean);
  const savedUrls = (handoff?.ads || []).map((a) => a.utmUrl).filter(Boolean).join("\n");

  return (
    <div>
      <div className="page-head">
        <PageInfo page="builder" />
        <div>
          <div className="eyebrow">Issue new numbers</div>
          <h1 className="page-head__title">UTM &amp; Naming Builder</h1>
          <p className="page-head__sub">
            Pick what you are doing; the campaign, ad set and ad numbers are issued from the counter so they can never
            collide. Links match the ones already running in the account — no{" "}
            <code style={{ fontFamily: "var(--mono)", fontSize: 12 }}>fbclid</code>, because Facebook appends the real
            one itself.
          </p>
        </div>
      </div>

      <div className="actions-grid">
        {ACTION_TYPES.map((a) => (
          <button
            key={a.id}
            type="button"
            className="action-card"
            aria-pressed={actionType === a.id}
            onClick={() => setActionType(a.id)}
          >
            <span className="action-card__key">{a.id}</span>
            <span>
              <span className="action-card__label">{a.label}</span>
              <span className="action-card__meta">
                camp {a.campaign} · set {a.adset}
              </span>
            </span>
          </button>
        ))}
      </div>

      <div className="builder">
        <div className="stack">
          <div className="panel panel--pad stack">
            {actionType === "A" && (
              <div className="grid-2">
                <Field label="New campaign" auto={padCode("C", counters.lastCampaign + 1)} hint="Number assigned automatically">
                  <input
                    className="input"
                    value={newCampaignDesc}
                    onChange={(e) => setNewCampaignDesc(e.target.value)}
                    placeholder="e.g. Aug_Prospect_Broad"
                  />
                </Field>
                <Field label="Campaign type">
                  <Select className="select" value={newCampaignType} onChange={(e) => setNewCampaignType(e.target.value)}>
                    {ADSET_TYPES.map((t) => (
                      <option key={t} value={t}>
                        {t}
                      </option>
                    ))}
                  </Select>
                </Field>
              </div>
            )}

            {(actionType === "B" || actionType === "C") && (
              <Field label="Campaign">
                <Select
                  className="select"
                  value={campaignId}
                  onChange={(e) => {
                    setCampaignId(e.target.value);
                    setAdsetId("");
                  }}
                >
                  <option value="">Select existing campaign…</option>
                  {data.campaigns.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.number} — {c.name}
                    </option>
                  ))}
                </Select>
              </Field>
            )}

            {actionType === "C" && (
              <Field label="Ad set">
                <Select className="select" value={adsetId} onChange={(e) => setAdsetId(e.target.value)}>
                  <option value="">Select existing ad set…</option>
                  {data.adsets
                    .filter((a) => a.campaignId === campaignId)
                    .map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.number} — {a.name}
                      </option>
                    ))}
                </Select>
              </Field>
            )}

            {(actionType === "A" || actionType === "B") && (
              <div className="grid-2">
                <Field label="New ad set" auto={padCode("AS", counters.lastAdSet + 1)} hint="Number assigned automatically">
                  <input
                    className="input"
                    value={newAdSetDesc}
                    onChange={(e) => setNewAdSetDesc(e.target.value)}
                    placeholder="e.g. Male_Broad_Audience"
                  />
                </Field>
                <Field label="Ad set type">
                  <Select className="select" value={newAdSetType} onChange={(e) => setNewAdSetType(e.target.value)}>
                    {ADSET_TYPES.map((t) => (
                      <option key={t} value={t}>
                        {t}
                      </option>
                    ))}
                  </Select>
                </Field>
              </div>
            )}

            {isDup && (
              <>
                <div>
                  <div className="field__label">
                    <span>Target ad set</span>
                  </div>
                  <div className="row" style={{ marginBottom: 10 }}>
                    <label className="check">
                      <input type="radio" checked={adSetMode === "new"} onChange={() => setAdSetMode("new")} />
                      New {dupWord} ad set
                    </label>
                    <label className="check">
                      <input type="radio" checked={adSetMode === "existing"} onChange={() => setAdSetMode("existing")} />
                      An existing ad set
                    </label>
                  </div>
                  {adSetMode === "new" ? (
                    <>
                      <Field label={`New ${dupWord.toLowerCase()} set`} auto={padCode("AS", counters.lastAdSet + 1)}>
                        <input
                          className="input"
                          value={newAdSetDesc}
                          onChange={(e) => setNewAdSetDesc(e.target.value)}
                          placeholder="optional label, e.g. Aug_Batch"
                        />
                      </Field>
                      {/* An ad set lives in whatever campaign you build it in,
                          and a set collecting starved creatives is exactly
                          where that is deliberately not the campaign that
                          starved them. */}
                      <div className="field__label" style={{ marginTop: 10 }}>
                        <span>Campaign for the new set</span>
                        {sourceCampaigns.length > 1 && <span className="field__warn">pick one — the ads span {sourceCampaigns.length}</span>}
                      </div>
                      <Select className="select" value={destCampaignId} onChange={(e) => setDestCampaignId(e.target.value)}>
                        <option value="">
                          {sourceCampaigns.length === 1
                            ? `Same as the ads — ${sourceCampaigns[0].number} ${sourceCampaigns[0].name}`
                            : "Same as the ads you pick"}
                        </option>
                        {data.campaigns.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.number} — {c.name}
                          </option>
                        ))}
                        {/* Last, so the ordinary answers come first — but
                            present, because a set of starved creatives is
                            often the reason to start a campaign at all. */}
                        <option value={NEW_CAMPAIGN}>
                          A brand-new campaign — {padCode("C", counters.lastCampaign + 1)}
                        </option>
                      </Select>
                      {destCampaignId === NEW_CAMPAIGN && (
                        <div className="grid-2" style={{ marginTop: 10 }}>
                          <Field label="New campaign" auto={padCode("C", counters.lastCampaign + 1)} hint="Number assigned automatically">
                            <input
                              className="input"
                              value={newCampaignDesc}
                              onChange={(e) => setNewCampaignDesc(e.target.value)}
                              placeholder="e.g. Aug_Retest_Broad"
                            />
                          </Field>
                          <Field label="Campaign type">
                            <Select className="select" value={newCampaignType} onChange={(e) => setNewCampaignType(e.target.value)}>
                              {ADSET_TYPES.map((t) => (
                                <option key={t} value={t}>
                                  {t}
                                </option>
                              ))}
                            </Select>
                          </Field>
                        </div>
                      )}
                    </>
                  ) : (
                    <Select className="select" value={adsetId} onChange={(e) => setAdsetId(e.target.value)}>
                      <option value="">Select existing ad set…</option>
                      {data.adsets.map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.number} — {a.name}
                        </option>
                      ))}
                    </Select>
                  )}
                </div>

                <div>
                  <div className="field__label">
                    <span>Ads to {actionType === "E" ? "move" : "duplicate"}</span>
                    <span className="field__auto">{sourceAdIds.length} selected</span>
                  </div>
                  {/* ALREADY COPIED THERE ONCE.
                      A second copy of the same creative into the same ad set is
                      two ads competing for one budget with the same picture, and
                      the register cannot tell you afterwards which of them you
                      meant. Said before the Save rather than after, and only
                      said — a repeat is occasionally deliberate, so it does not
                      block. */}
                  {alreadyThere.length > 0 && (
                    <p className="field__warn field__warn--block">
                      {alreadyThere.map((c) => `${c.source} is already in ${c.setNumber} as ${c.copy}`).join(" · ")}
                      {" — copying again makes a second one."}
                    </p>
                  )}
                  <Select
                    className="select"
                    style={{ marginBottom: 8 }}
                    value={sourceFilterAdset}
                    onChange={(e) => setSourceFilterAdset(e.target.value)}
                  >
                    <option value="">All ad sets</option>
                    {data.adsets.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.number} — {a.name}
                      </option>
                    ))}
                  </Select>
                  <div className="picker">
                    {filteredSourceAds.length === 0 && (
                      <div style={{ padding: 14, fontSize: 12.5, color: "var(--graphite)" }}>
                        No ads to pick from yet — log some in the Library first.
                      </div>
                    )}
                    {filteredSourceAds.map((a) => (
                      <label key={a.id} className="picker__item">
                        <input
                          type="checkbox"
                          checked={sourceAdIds.includes(a.id)}
                          onChange={(e) =>
                            setSourceAdIds((ids) => (e.target.checked ? [...ids, a.id] : ids.filter((id) => id !== a.id)))
                          }
                        />
                        <CodeRail name={a.adName} />
                      </label>
                    ))}
                  </div>
                </div>
              </>
            )}

            {isBatch && (
              <div>
                <div className="field__label">
                  <span>Ads in this batch</span>
                  <button type="button" className="btn btn--quiet btn--sm" onClick={addRow}>
                    <Plus size={12} /> Add another
                  </button>
                </div>
                <div className="stack" style={{ gap: 10 }}>
                  {rows.map((r, idx) => (
                    <div key={r.rid} className={cx("batch-row", plan.ads[idx] && "batch-row--live")}>
                      <div className="batch-row__head">
                        <span className="batch-row__n">{plan.ads[idx]?.number || `Ad ${idx + 1}`}</span>
                        <div className="row" style={{ gap: 10 }}>
                          {/* THE CATEGORY, WHICH IS THE KIND.

                              There is one KIND slot in the name, so these
                              were checkboxes that unticked each other — a
                              control shaped like several answers behaving
                              like one. Radios say what is true: an ad is one
                              of these, and an ad that is none of them is an
                              OG ad, which is now on the list rather than
                              being the state of four empty boxes.

                              A kind with a natural media type — a post is a
                              still — picks it as it is chosen. */}
                          <div className="kindpick" role="radiogroup" aria-label="Category">
                            {KIND_CHOICES.map((k) => {
                              const on = k.key ? !!r[k.key] : !adKind(r);
                              return (
                                <label className={cx("check", on && "is-on")} key={k.key || "plain"}>
                                  <input
                                    type="radio"
                                    name={`kind-${r.rid}`}
                                    checked={on}
                                    onChange={() =>
                                      updateRow(r.rid, {
                                        ...onlyKind(k.key, Boolean(k.key)),
                                        ...(k.media ? { mediaType: k.media } : {}),
                                      })
                                    }
                                  />
                                  {k.label}
                                </label>
                              );
                            })}
                          </div>
                          {rows.length > 1 && (
                            <button type="button" className="icon-btn icon-btn--light" onClick={() => removeRow(r.rid)}>
                              <X size={13} />
                            </button>
                          )}
                        </div>
                      </div>

                      {adKind(r) ? (
                        <div className="grid-2" style={{ marginBottom: 8, gap: 8 }}>
                          {avatarSelect(r)}
                          <Select
                            className="select"
                            value={r.mediaType}
                            onChange={(e) => updateRow(r.rid, { mediaType: e.target.value })}
                          >
                            <option value="V">Video</option>
                            <option value="I">Image</option>
                          </Select>
                        </div>
                      ) : (
                        <>
                          {/* WHO, WHAT, HOW — see DEFAULT_PERSONAS. Four
                              boxes on a row that held three; persona
                              first, which is the order the name is
                              written in and the order the sheet asks
                              them in. Every one of them is still
                              optional: an ad with none of them named is
                              AD123|V, exactly as before. */}
                          <div className="grid-4 grid-4--five" style={{ marginBottom: 8, gap: 8 }}>
                            <Select
                              className="select"
                              value={r.persona || ""}
                              onChange={(e) => updateRow(r.rid, { persona: e.target.value })}
                            >
                              <option value="">No persona</option>
                              {(data.personas || []).map((p) => (
                                <option key={p.code} value={p.code}>
                                  {p.code} — {p.label}
                                </option>
                              ))}
                            </Select>
                            <Select
                              className="select"
                              value={r.concept}
                              onChange={(e) => updateRow(r.rid, { concept: e.target.value })}
                            >
                              <option value="">No angle</option>
                              {data.concepts.map((c) => (
                                <option key={c.code} value={c.code}>
                                  {c.code} — {c.label}
                                </option>
                              ))}
                            </Select>
                            <Select
                              className="select"
                              value={r.format}
                              onChange={(e) => updateRow(r.rid, { format: e.target.value })}
                            >
                              <option value="">No format</option>
                              {data.formats.map((f) => (
                                <option key={f.code} value={f.code}>
                                  {f.code} — {f.label}
                                </option>
                              ))}
                            </Select>
                            {avatarSelect(r)}
                            <Select
                              className="select"
                              value={r.mediaType}
                              onChange={(e) => updateRow(r.rid, { mediaType: e.target.value })}
                            >
                              <option value="V">Video</option>
                              <option value="I">Image</option>
                            </Select>
                          </div>
                          <input
                            className="input"
                            style={{ marginBottom: 8 }}
                            placeholder="Description (optional) — spaces are stripped"
                            value={r.description}
                            onChange={(e) => updateRow(r.rid, { description: e.target.value })}
                          />
                        </>
                      )}
                      {/* Copy sits side by side so a batch of four rows still
                          fits on one screen. */}
                      <div className="grid-2" style={{ gap: 8 }}>
                        <input
                          className="input"
                          placeholder="Headline"
                          value={r.headline}
                          onChange={(e) => updateRow(r.rid, { headline: e.target.value })}
                        />
                        <textarea
                          className="textarea"
                          rows={1}
                          placeholder="Primary text"
                          value={r.primaryText}
                          onChange={(e) => updateRow(r.rid, { primaryText: e.target.value })}
                        />
                      </div>

                      {/* WHO MADE IT, ASKED WHERE IT IS REGISTERED.

                          This was a spreadsheet column kept by hand beside a
                          second set of columns for what the ad did, which this
                          app already knew. Asked here, once, it attaches to the
                          ad for good and every figure finds it by itself.

                          Folded away by default: a batch of six ads is built by
                          somebody who wants six names, and the details can
                          follow. Nothing here reaches the ad's name. */}
                      <CreativeFold value={r} data={data} onChange={(patch) => updateRow(r.rid, patch)} />
                      <ScriptFold value={r} onChange={(patch) => updateRow(r.rid, patch)} />
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          <div className="panel panel--pad">
            <div className="section-title">Destination &amp; counter</div>
            <div className="stabs stabs--inline" role="tablist" aria-label="Where the ad sends people">
              <button
                type="button"
                role="tab"
                aria-selected={!messaging && !splitCode}
                className={cx(!messaging && !splitCode && "is-on")}
                onClick={() => {
                  setMessaging(false);
                  setSplitCode("");
                }}
              >
                Website
              </button>
              {/* Always offered, even with no test set up yet: picking it
                  with none makes one, which is the whole of the setup. */}
              <button
                type="button"
                role="tab"
                aria-selected={Boolean(splitCode)}
                className={cx(splitCode && "is-on")}
                onClick={() => {
                  setMessaging(false);
                  if (splits.length) setSplitCode(splits[0].code);
                  else setSplitEdit(newSplitDraft());
                }}
              >
                Page test
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={messaging}
                className={cx(messaging && "is-on")}
                onClick={() => {
                  setMessaging(true);
                  setSplitCode("");
                }}
              >
                WhatsApp
              </button>
            </div>
            <div className="grid-2">
              {!messaging && splitCode ? (
                <div className="builder__split">
                  <Field
                    label="Page test"
                    hint={`One link in the ad, ${
                      ["no", "one", "two", "three", "four"][livePages.length] || livePages.length
                    } landing page${livePages.length === 1 ? "" : "s"} behind it.`}
                  >
                    <select className="input" value={splitCode} onChange={(e) => pickSplit(e.target.value)}>
                      {/* The name somebody gave it, not the code. The code
                          is in the link below, which is where a code is
                          any use. */}
                      {splits.map((s) => (
                        <option key={s.id || s.code} value={s.code}>
                          {splitTitle(s)}
                        </option>
                      ))}
                    </select>
                  </Field>

                  {/* NOT AN EDITOR. The links were typed here once, which
                      meant two places to set up one test and a build-time
                      editor that only ever understood two pages. Setting up
                      a test is its own job and has its own dialog; picking
                      one for an ad is this. What is printed is what was
                      picked, so it can be checked and not retyped. */}
                  <div className="builder__splitpages">
                    {splitPages.map((p) => {
                      const off = !(Number(p.weight) > 0);
                      return (
                        <div key={p.key} className={cx("builder__splitpage", off && "is-off")}>
                          <b className="builder__splitkey">{p.key}</b>
                          <span className="builder__splitshare">{off ? "off" : `${p.weight}%`}</span>
                          <span className="builder__splitwhere">
                            {p.label ? <b>{p.label}</b> : null}
                            <span className="builder__spliturl">{p.url || "no link yet"}</span>
                          </span>
                        </div>
                      );
                    })}
                  </div>

                  <div className="row builder__splittools">
                    <button
                      type="button"
                      className="btn btn--sm btn--ghost"
                      disabled={!chosenSplit}
                      onClick={() => setSplitEdit(chosenSplit)}
                    >
                      Edit this test
                    </button>
                    <button type="button" className="btn btn--sm btn--quiet" onClick={() => setSplitEdit(newSplitDraft())}>
                      <Plus size={12} /> New page test
                    </button>
                    <span className="field__hint">Links, shares and switching a page off all live in there.</span>
                  </div>

                  {/* THE ONE LINK, WHICH IS THE WHOLE POINT OF THE SCREEN.

                      Shown before the batch is saved, unlike the ad's full
                      URL below: this part of it does not depend on the ad,
                      so there is no reason to make anybody save first to
                      find out what they are about to paste into Meta. */}
                  <div className="builder__splitout">
                    <span className="field__label">
                      <span>Your one link</span>
                    </span>
                    <div className="pagetest__link">
                      <code className="handoff__val handoff__val--url">{splitOut || "—"}</code>
                      {splitOut ? <CopyButton value={splitOut} className="icon-btn" title="Copy the link" /> : null}
                    </div>
                    {splitHost ? (
                      <p className="field__warn">
                        <b>{splitHost} is not an address an ad can use.</b> Only this computer can reach it, so every click
                        on this ad would land on nothing — and a click that lands on nothing is still a click you paid for.
                        Put the address Animus is actually reachable at into <b>Redirect address</b>, on Page Tests, and
                        this link will be built with it. Ads already built keep the address they were built with.
                      </p>
                    ) : null}
                    {blankPages.length ? (
                      <p className="field__warn">
                        {blankPages.length === livePages.length
                          ? "No page in this test has a link yet — the ad has nowhere to send anybody. Open Edit this test."
                          : `Page ${blankPages.map((p) => p.key).join(" and ")} ${
                              blankPages.length === 1 ? "has" : "have"
                            } no link, so those clicks go to ${
                              livePages.find((p) => String(p.url || "").trim())?.key || "the first page that has one"
                            } instead.`}
                      </p>
                    ) : (
                      <p className="field__hint">
                        The ad's full URL — this link with the UTMs on it — arrives with the rest of the strings when the
                        batch is saved.
                      </p>
                    )}
                  </div>
                </div>
              ) : messaging ? (
                <Field
                  label="Pre-filled WhatsApp message"
                  hint="Paste this into the ad's message template in Ads Manager. The ad number in brackets is added for you — it is how a chat is traced back to the ad."
                >
                  <input
                    className="input"
                    value={greetingText}
                    onChange={(e) => setGreetingText(e.target.value)}
                    onBlur={commitSettings}
                    placeholder={GREETING_DEFAULT}
                  />
                </Field>
              ) : (
              <Field label="Website URL" hint="Remembered for next time.">
                <input
                  className="input"
                  value={websiteUrl}
                  onChange={(e) => setWebsiteUrl(e.target.value)}
                  onBlur={commitSettings}
                  placeholder="https://consult.doctorfarmer.org/"
                />
              </Field>
              )}
              {/* The line and the note about it are one cell of the grid,
                  or the note flows into the next column and explains the
                  field beside it instead of the field above it. */}
              <div className="builder__floor">
              <Field
                label="Known latest ad #"
                auto={`now ${padCode("AD", counters.lastAd)}`}
                hint="Bump this if ads were created straight in Meta or the old URL builder, so numbers issued here never collide with them."
              >
                <input
                  className="input input--code"
                  value={adNumberFloor}
                  onChange={(e) => setAdNumberFloor(e.target.value)}
                  onBlur={commitSettings}
                  placeholder="AD084"
                />
              </Field>
              {/* WHERE THE UNUSED NUMBERS WENT.

                  The number line on the Sheet shows ten numbers nothing
                  holds, and the Builder went on offering AD185 — which
                  reads as the Builder having no way to use them. It has:
                  they are under the line above, which is the account
                  saying Meta may already hold them. Only the account can
                  say otherwise, so it is said here, in one press. */}
              <p className="builder__held">
                {held.length > 0 ? (
                  <>
                    <b>{numberRuns(held).join(", ")}</b> — {held.length} number{held.length === 1 ? "" : "s"} under this
                    line that nothing here holds. The line is what says Meta may already have them. If it does not,
                    let them go and ads built here take them in order, lowest first.
                    <button type="button" className="btn btn--quiet btn--sm" onClick={releaseHeld}>
                      Use them
                    </button>
                  </>
                ) : (
                  <>Nothing is held back. The next ad built here is <b>{nextNumber}</b>.</>
                )}
              </p>
              {/* AND THE ONES A HISTORICAL RANGE IS HOLDING — a different
                  thing from the line above, with a different cost, so it is
                  a different sentence and a different press. */}
              {rangeNums.length > 0 && (
                <p className="builder__held">
                  <b>{numberRuns(rangeNums).join(", ")}</b> — {rangeNums.length} more inside an ad set's historical
                  range, which is how ads that ran before this app are recorded.
                  {rangeRecords.length > 0 && (
                    <>
                      {" "}
                      {rangeRecords.join(", ")} {rangeRecords.length === 1 ? "has" : "have"} no ads logged, so the range is
                      the only record {rangeRecords.length === 1 ? "it" : "they"} ran at all — let it go and the Master
                      Sheet shows no ads for {rangeRecords.length === 1 ? "it" : "them"}.
                    </>
                  )}
                  <button type="button" className="btn btn--quiet btn--sm" onClick={releaseRanges}>
                    Use them
                  </button>
                </p>
              )}
              </div>
              <Field label="Front-end price (₹)" hint="The checkout price this funnel sells at — what the tripwire card and the funnel name.">
                <input
                  className="input input--code"
                  value={frontPrice}
                  onChange={(e) => setFrontPrice(e.target.value)}
                  onBlur={commitSettings}
                  placeholder="199"
                  inputMode="numeric"
                />
              </Field>
            </div>
            <label className="check check--boxed" style={{ marginTop: 10 }}>
              <input
                type="checkbox"
                checked={metaIds}
                onChange={(e) =>
                  update((prev) => ({ ...prev, settings: { ...prev.settings, metaIds: e.target.checked } }))
                }
              />
              Add Meta's own ad_id and campaign_id to every link
            </label>
            <p className="hint" style={{ margin: "4px 0 0" }}>
              Meta fills these in when the ad serves. Duplicating an ad copies its URL, utm_content and all — these are
              what would show the copy was never re-pointed.
            </p>
          </div>
        </div>

        {/* Once saved, the panel turns into the hand-off: the exact strings to
            paste into Ads Manager, one copy button per field. */}
        {handoff ? (
          <div className="preview on-ink">
            <div className="preview__head">
              <span className="preview__title">Saved · take this to Meta</span>
              <CopyButton
                value={handoff.ads.map((a) => a.adName).join("\n")}
                className="icon-btn"
                label="Copy names"
                title="Copy every ad name"
              />
              {/* Was on the preview, where it let the whole job be done without
                  ever saving. Here it is the same convenience and none of the risk. */}
              {savedUrls && (
                <CopyButton value={savedUrls} className="icon-btn" label="Copy links" title="Copy every website URL" />
              )}
            </div>
            <div className="preview__body">
              <div className="preview__meta">
                <div className="preview__metarow">
                  <span className="preview__metakey">Campaign</span>
                  <span className="preview__metaval">{handoff.campaign}</span>
                </div>
                <div className="preview__metarow">
                  <span className="preview__metakey">Ad set</span>
                  <span className="preview__metaval">{handoff.adset}</span>
                </div>
              </div>
              {handoff.ads.map((a) => (
                <div key={a.number} className="preview__card">
                  <CodeRail name={a.adName} />
                  <div className="handoff">
                    <span className="handoff__key">Ad name</span>
                    <code className="handoff__val">{a.adName}</code>
                    <CopyButton value={a.adName} className="icon-btn" title="Copy ad name" />

                    {a.greeting ? (
                      <>
                        <span className="handoff__key">WhatsApp message</span>
                        <code className="handoff__val">{a.greeting}</code>
                        <CopyButton value={a.greeting} className="icon-btn" title="Copy the pre-filled message" />
                      </>
                    ) : (
                      <>
                        <span className="handoff__key">Website URL</span>
                        <code className="handoff__val handoff__val--url">{a.utmUrl}</code>
                        <CopyButton value={a.utmUrl} className="icon-btn" title="Copy website URL" />
                      </>
                    )}

                    {a.headline && (
                      <>
                        <span className="handoff__key">Headline</span>
                        <code className="handoff__val">{a.headline}</code>
                        <CopyButton value={a.headline} className="icon-btn" title="Copy headline" />
                      </>
                    )}
                    {a.primaryText && (
                      <>
                        <span className="handoff__key">Primary text</span>
                        <code className="handoff__val">{a.primaryText}</code>
                        <CopyButton value={a.primaryText} className="icon-btn" title="Copy primary text" />
                      </>
                    )}
                  </div>
                </div>
              ))}
            </div>
            <div className="preview__foot">
              <button type="button" className="btn btn--primary" onClick={() => setHandoff(null)}>
                <Plus size={14} /> Build another
              </button>
              <button type="button" className="btn btn--quiet btn--sm" style={{ color: "#93a4f5" }} onClick={onDone}>
                open in library →
              </button>
            </div>
          </div>
        ) : (
        /* A PREVIEW MUST NOT BE USABLE AS THE HAND-OFF.

           This panel used to carry the finished names, the finished links and
           a Copy all button — everything needed to go and build the ads —
           while the register had not been told a thing. So the whole job
           could be done from here, and twice it was: AD011 and AD022 went to
           Meta with their names exactly right and no row behind either of
           them, and their numbers sat in the free list waiting to be handed
           out a second time.

           What is shown now is enough to CHECK the batch and not enough to
           USE it. The links arrive with the save, which is also when the
           numbers stop being free. */
        <div className="preview on-ink">
          <div className="preview__head">
            <span className="preview__title">Check this — nothing is saved yet</span>
          </div>
          <div className="preview__body">
            <div className="preview__meta">
              <div className="preview__metarow">
                <span className="preview__metakey">Campaign</span>
                <span className="preview__metaval">
                  {plan.campaign ? (
                    <>
                      {plan.campaign.name} {plan.isNewCampaign && <span className="tag tag--new">new</span>}
                    </>
                  ) : (
                    "—"
                  )}
                </span>
              </div>
              <div className="preview__metarow">
                <span className="preview__metakey">Ad set</span>
                <span className="preview__metaval">
                  {plan.adset ? (
                    <>
                      {plan.adset.name} {plan.isNewAdSet && <span className="tag tag--new">new</span>}
                    </>
                  ) : (
                    "—"
                  )}
                </span>
              </div>
            </div>

            {plan.ads.length > 0 ? (
              plan.ads.map((a, i) => (
                <div key={i} className="preview__card">
                  <CodeRail name={a.adName} labels plainKind={adKind(a) ? null : kindLabel(a)} />
                  <span className="preview__held">Link and copy arrive when this is saved</span>
                  {a.sourceAdId && (
                    <span className="preview__note">
                      <Layers size={11} /> same creative as {data.ads.find((s) => s.id === a.sourceAdId)?.number}
                    </span>
                  )}
                </div>
              ))
            ) : (
              <p className="preview__idle">
                {isDup
                  ? "Select at least one source ad to see the duplicates that will be created."
                  : "Choose a campaign and ad set above — the names and links assemble here as you type."}
              </p>
            )}
          </div>
          <div className="preview__foot">
            <button type="button" className="btn btn--primary" disabled={!plan.valid || Boolean(splitHost)} onClick={handleSave}>
              <Save size={14} /> Save {plan.ads.length === 1 ? "this ad" : `these ${plan.ads.length} ads`} &amp; get the strings
            </button>
            {splitHost ? (
              <span className="preview__why preview__why--stop">
                Not while the page test's link points at <b>{splitHost}</b>. Set Redirect address on Page Tests to the
                address Animus is reachable at, or take the page test off this batch.
              </span>
            ) : null}
            {plan.valid && !splitHost && (
              <span className="preview__why">
                {plan.ads.length === 1
                  ? "Until this is pressed the register does not know this ad exists, and its number stays free to be handed out again."
                  : `Until this is pressed the register does not know these ${plan.ads.length} ads exist, and their numbers stay free to be handed out again.`}
              </span>
            )}
          </div>
        </div>
        )}
      </div>

      {splitEdit ? (
        <SplitForm
          split={splitEdit}
          taken={[...splits.filter((s) => s.id && s.id !== splitEdit.id).map((s) => s.code), ...(foreignCodes || [])]}
          onClose={() => setSplitEdit(null)}
          onSave={saveSplit}
        />
      ) : null}
    </div>
  );
}
