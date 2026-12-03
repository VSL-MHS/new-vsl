import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import AfPhoneFilter, { yes } from './AfPhoneFilter.jsx'
import { ArrowDown, ArrowUp, ChevronRight, Pencil, Play, Plus, Scissors, Search, Users } from 'lucide-react'
import Select from '../Select.jsx'
import { afApi } from '../adminApi.js'
import { useRegister } from './register.js'
import Loader from '../Loader.jsx'
import TimeRangePicker from '../TimeRangePicker.jsx'
// Ad Farmer's own logic and pieces, imported (not copied) — the old tab was
// adfarmer/views/Creative.jsx (+ CreativeCodes.jsx for Angles & stories).
import { GROUPS, creativeMatches, creativeOf, families, groupCreatives, hasCreative, valueOn } from '../adfarmer/lib/creative.js'
import { KIND_SEGMENTS, PLAIN_KIND, PEOPLE_LISTS, kindLabel, namesIn, normalizeData, numPart, setLabel } from '../adfarmer/lib/model.js'
import { ROAS_OK } from '../adfarmer/lib/roas.js'
import { CodeRail, Confirm, Empty, StatusChip, cx, useLocalPick, useLocalToggle } from '../adfarmer/ui/bits.jsx'
import Score from '../adfarmer/ui/score.jsx'
import ScoreGuide from '../adfarmer/ui/scoreguide.jsx'
import AdPreview from '../adfarmer/ui/adpreview.jsx'
import CreativeGrid from '../adfarmer/ui/creativegrid.jsx'
import CodeRollup from '../adfarmer/ui/coderollup.jsx'
import { FillIn, HOLD, HOOK, MEASURES, Rate, Review, Scoreboard, byMeasure, copyNumbers, lifeOf, measureOf, nil } from '../adfarmer/views/Creative.jsx'
import { CodeColumn, CODE_KINDS, IdeaForm, PeopleColumn, Testimonials, Tucked } from '../adfarmer/views/CreativeCodes.jsx'
import './afnative.css'
import './af-shared.css'

/* Ad Farmer → Creative, rebuilt as a native admin page (rebuild phase 3, 2026-11-26).
   Three views, as before: Who made it (the scoreboard by editor / agency / category /
   persona / angle / format, and every piece of work under it — read or filled in), the
   Ads library wall, and Angles & stories (the code + people lists, the five rollups, the
   testimonials and the idea board). Figures from the server (GET /af/api/figures/creative
   → adfarmer/lib/figures.js creativeFigures, the old tab's own functions); the register is
   read here and every change goes through afApi.editRegister with Ad Farmer's own
   functions (fillCreative, fillMany, addName, renameName …), one at a time. */

const fmt = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 })
const VIEWS = [['work', 'Who made it'], ['wall', 'Ads library'], ['codes', 'Angles & stories']]

function CodesView({ data, f, update, askConfirm, onExplore, say }) {
  const [ideaModal, setIdeaModal] = useState(null)
  const listOf = (kind) => CODE_KINDS[kind].list
  const addCode = (kind, code, label) => update((prev) => ({ ...prev, [listOf(kind)]: [...(prev[listOf(kind)] || []), { code, label, isCustom: true }] }))
  const removeCode = (kind, code) => update((prev) => ({ ...prev, [listOf(kind)]: (prev[listOf(kind)] || []).filter((c) => c.code !== code) }))
  const connectCode = (kind, code, ids) => {
    const want = new Set(ids)
    update((prev) => ({ ...prev, ads: prev.ads.map((ad) => (want.has(ad.id) ? { ...ad, [kind]: code } : ad)) }))
    say(`${code} is on ${ids.length} ad${ids.length === 1 ? '' : 's'}`)
  }
  const saveIdea = (idea) => {
    update((prev) => {
      const exists = prev.ideas.some((i) => i.id === idea.id)
      return { ...prev, ideas: exists ? prev.ideas.map((i) => (i.id === idea.id ? idea : i)) : [...prev.ideas, idea] }
    })
    setIdeaModal(null)
  }
  const promote = (label) => {
    if (!label) return
    const code = 'C' + (Math.max(0, ...data.concepts.map((c) => numPart(c.code))) + 1)
    addCode('concept', code, label)
    setIdeaModal(null)
    say(`${label} is now ${code}`)
  }
  const count = (data.personas || []).length + data.concepts.length + data.formats.length + namesIn(data, 'editor').length + namesIn(data, 'agency').length
  return (
    <div className="afn-stack">
      <Tucked label="Codes and people — the lists the rest of the app reads" count={count}>
        <div className="grid-3" style={{ gap: 26 }}>
          <CodeColumn kind="persona" items={data.personas || []} ads={data.ads} onAdd={(c, l) => addCode('persona', c, l)} onRemove={(c) => removeCode('persona', c)} onConnect={connectCode} />
          <CodeColumn kind="concept" items={data.concepts} ads={data.ads} onAdd={(c, l) => addCode('concept', c, l)} onRemove={(c) => removeCode('concept', c)} onConnect={connectCode} />
          <CodeColumn kind="format" items={data.formats} ads={data.ads} onAdd={(c, l) => addCode('format', c, l)} onRemove={(c) => removeCode('format', c)} onConnect={connectCode} />
        </div>
        <div className="grid-2" style={{ gap: 26, marginTop: 30 }}>
          {PEOPLE_LISTS.map((spec) => <PeopleColumn key={spec.key} spec={spec} data={data} update={update} onConnect={connectCode} />)}
        </div>
      </Tucked>

      <div className="rollups">
        {['persona', 'concept', 'format', 'category', 'avatar'].map((k) => <CodeRollup key={k} kind={k} rows={f.rollups[k] || []} fmt={fmt} />)}
      </div>

      <Testimonials rows={f.testimonials} onExplore={onExplore} />

      <div className="afn-tools" style={{ marginTop: 18 }}>
        <h3 className="afn-h3" style={{ margin: 0 }}>Idea board</h3>
        <button type="button" className="afn-btn afn-btn--sm" onClick={() => setIdeaModal('new')}><Plus size={13} /> New idea</button>
      </div>
      {data.ideas.length === 0 ? (
        <Empty>Nothing parked. Put an angle here before it is scripted, and promote it to a concept when it is ready.</Empty>
      ) : (
        <div className="idea-grid">
          {data.ideas.map((idea) => (
            <button key={idea.id} type="button" className="idea" onClick={() => setIdeaModal(idea)}>
              <span className="idea__top"><span className="idea__title">{idea.title}</span><span className="tag tag--plain">{idea.status}</span></span>
              {idea.notes && <span className="idea__notes">{idea.notes}</span>}
            </button>
          ))}
        </div>
      )}
      {ideaModal && (
        <IdeaForm
          initial={ideaModal === 'new' ? null : ideaModal}
          onClose={() => setIdeaModal(null)}
          onSave={saveIdea}
          onPromote={promote}
          onDelete={ideaModal !== 'new' ? () => askConfirm('Delete this idea?', () => { update((prev) => ({ ...prev, ideas: prev.ideas.filter((i) => i.id !== ideaModal.id) })); setIdeaModal(null) }) : null}
        />
      )}
    </div>
  )
}

// Who made it + Ads library: mounted once the register is here, so the remembered ad-set
// filter is checked against the real list of sets (as the old tab did).
function WorkViews({ tab, data, f, update, metaOn, onPlay, onOpenAd }) {
  const [group, setGroup] = useState('editor')
  const [picked, setPicked] = useState(null)
  const [term, setTerm] = useState('')
  const [measure, setMeasure] = useState('score')
  const [direction, setDirection] = useState('desc')
  const [unnamed, setUnnamed] = useLocalToggle('adfarmer.creativeUnnamed', true)
  const [live, setLive] = useLocalToggle('adfarmer.creativeLive', false)
  const [set, setSet] = useLocalPick('adfarmer.creativeSet', ['', ...(data.adsets || []).map((a) => a.id)], '')
  const [kind, setKind] = useLocalPick('adfarmer.creativeKind', ['', PLAIN_KIND, ...KIND_SEGMENTS], '')
  const [openFilters, setOpenFilters] = useLocalToggle('adfarmer.creativeFilters', false)
  const [showAds, setShowAds] = useLocalToggle('adfarmer.creativeShowAds', false)
  const [filling, setFilling] = useState(false)

  // The server's rows with each ad put back from the register held here, so a name filled
  // in shows at once (its figures follow when the server is asked again).
  const adById = useMemo(() => new Map((data?.ads || []).map((a) => [a.id, a])), [data])
  const allRows = useMemo(() => (f?.rows || []).map((r) => { const ad = adById.get(r.ad.id); return ad ? { ...r, ad, meta: creativeOf(ad) } : null }).filter(Boolean), [f, adById])
  const rows = useMemo(() => (!live && !set && !kind ? allRows
    : allRows.filter((r) => (!live || r.ad.status === 'Active') && (!set || r.ad.adsetId === set) && (!kind || kindLabel(r.ad) === kind))), [allRows, live, set, kind])

  const filterNote = useMemo(() => {
    const on = []
    if (live) on.push('Live only')
    if (set) on.push(setLabel((data?.adsets || []).find((a) => a.id === set)) || 'one ad set')
    if (kind) on.push(kind)
    return on.length ? `Filters · ${on.join(', ')}` : 'Filters'
  }, [live, set, kind, data])
  const kindChoices = useMemo(() => {
    const n = new Map()
    ;(data?.ads || []).forEach((ad) => {
      if (live && ad.status !== 'Active') return
      if (set && ad.adsetId !== set) return
      const label = kindLabel(ad)
      n.set(label, (n.get(label) || 0) + 1)
    })
    return [PLAIN_KIND, ...KIND_SEGMENTS].filter((k) => n.get(k)).map((k) => ({ key: k, ads: n.get(k) }))
  }, [data, live, set])
  const setChoices = useMemo(() => {
    const n = new Map()
    ;(data?.ads || []).forEach((ad) => n.set(ad.adsetId, (n.get(ad.adsetId) || 0) + 1))
    return (data?.adsets || []).filter((a) => n.get(a.id)).map((a) => ({ id: a.id, label: setLabel(a), ads: n.get(a.id) }))
  }, [data])

  // One row per piece of work: the family's facts from its original, figures from every copy.
  const works = useMemo(() => families(rows).map((fam) => {
    const add = (read) => fam.kin.reduce((t, r) => t + (Number(read(r)) || 0), 0)
    const spend = add((r) => r.cost?.spend)
    const paid = add((r) => r.leads?.paid)
    return {
      ...fam.root, key: fam.key, kin: fam.kin, copies: fam.kin.length - 1, live: fam.kin.filter((r) => r.ad.status === 'Active').length,
      cost: { ...fam.root.cost, spend, cpl: paid ? spend / paid : null },
      leads: { ...fam.root.leads, leads: add((r) => r.leads?.leads), paid, converted: add((r) => r.leads?.converted), value: add((r) => r.leads?.value) },
      life: lifeOf(fam, add),
    }
  }), [rows])
  const groups = useMemo(() => {
    const g = GROUPS.find((x) => x.key === group)
    const labels = g?.list ? Object.fromEntries(((data || {})[g.list] || []).map((o) => [o.code, `${o.code} — ${o.label}`])) : null
    return groupCreatives(rows, group, { labels })
  }, [rows, group, data])
  const sortedGroups = useMemo(() => byMeasure(groups, measureOf(measure).group, direction), [groups, measure, direction])
  const shown = useMemo(() => {
    const q = term.trim().toLowerCase()
    let list = works
    if (picked != null) list = list.filter((r) => valueOn(r, group) === picked)
    if (!unnamed) list = list.filter((r) => hasCreative(r.ad))
    if (q) list = list.filter((r) => creativeMatches(r.ad, q, r.meta))
    return byMeasure(list, measureOf(measure).work, direction)
  }, [works, picked, group, term, unnamed, measure, direction])
  // What the filters are keeping from a search — named, with the one press that shows it.
  const held = useMemo(() => {
    const q = term.trim().toLowerCase()
    if (!q) return []
    const seen = new Set(shown.flatMap((r) => (r.kin || [r]).map((k) => k.ad.id)))
    return (data?.ads || []).filter((ad) => !seen.has(ad.id) && creativeMatches(ad, q))
  }, [data, term, shown])
  const missing = useMemo(() => works.filter((r) => !hasCreative(r.ad)).length, [works])
  const groupLabel = GROUPS.find((g) => g.key === group)?.label || 'Editor'
  const pickedLabel = picked == null ? null : sortedGroups.find((g) => g.value === picked)?.label || picked
  const heldBy = useMemo(() => {
    if (!held.length) return null
    if (live && held.some((ad) => ad.status !== 'Active')) return { key: 'live', says: 'switched off', undo: 'Show all ads' }
    if (set && held.some((ad) => ad.adsetId !== set)) return { key: 'set', says: 'in another ad set', undo: 'Show every ad set' }
    if (kind && held.some((ad) => kindLabel(ad) !== kind)) return { key: 'kind', says: `not ${kind}`, undo: 'Show every category' }
    if (picked != null) return { key: 'picked', says: `not ${pickedLabel || 'in this group'}`, undo: 'Show all' }
    if (!unnamed) return { key: 'unnamed', says: 'not named yet', undo: 'Show unnamed' }
    return null
  }, [held, live, set, kind, picked, pickedLabel, unnamed])
  const sort = (key) => { if (key === measure) setDirection((d) => (d === 'desc' ? 'asc' : 'desc')); else { setMeasure(key); setDirection('desc') } }

  const tools = (
    <div className="afn-tools">
      <ScoreGuide />
      {missing > 0 && (
        <button type="button" className={cx('afn-btn afn-btn--sm afn-deskonly', !unnamed && 'is-on')} onClick={() => setUnnamed((v) => !v)}
          title={unnamed ? `${missing} ${missing === 1 ? 'creative has' : 'creatives have'} nobody named against them. Turn this on to leave them out.` : `Showing only the ${works.length - missing} that say who made them.`}>
          <Scissors size={13} /> {unnamed ? `${missing} unnamed` : 'Named only'}
        </button>
      )}
    </div>
  )
  if (!data.ads.length) return <Empty>No ads in the register yet — build some in the Builder first.</Empty>

  const panel = (
    <>
    {/* Phone (2026-12-03): every control below is in the Filter sheet instead — applied only on
        Apply (AfPhoneFilter); this card is hidden on a phone. */}
    <AfPhoneFilter
      topics={[
        { id: 'group', label: 'Add up by', kind: 'radio', options: GROUPS.map((g) => ({ value: g.key, label: g.label })), value: group, defaultValue: 'editor' },
        { id: 'measure', label: 'Rank by', kind: 'radio', options: MEASURES.map((m) => ({ value: m.key, label: m.label })), value: measure, defaultValue: 'score' },
        { id: 'live', label: 'Show', kind: 'radio', options: [{ value: 'off', label: 'All ads' }, { value: 'on', label: 'Live only' }], value: yes(live), defaultValue: 'off' },
        { id: 'set', label: 'Ad set', kind: 'radio', options: [{ value: '', label: 'Every ad set' }, ...setChoices.map((c) => ({ value: c.id, label: `${c.label} · ${c.ads}` }))], value: set, defaultValue: '', allLabel: 'Every ad set' },
        ...(missing > 0 ? [{ id: 'named', label: 'Unnamed creatives', kind: 'radio', options: [{ value: 'on', label: `Show (${missing})` }, { value: 'off', label: 'Named only' }], value: yes(unnamed), defaultValue: 'on' }] : []),
        ...(kindChoices.length > 1 ? [{ id: 'kind', label: 'Category', kind: 'radio', options: [{ value: '', label: 'All' }, ...kindChoices.map((c) => ({ value: c.key, label: `${c.key} · ${c.ads}` }))], value: kind, defaultValue: '', allLabel: 'All' }] : []),
      ]}
      onApply={(d) => {
        if (d.group !== group) { setGroup(d.group); setPicked(null) }
        if (d.measure !== measure) { setMeasure(d.measure); setDirection('desc') }
        setLive(d.live === 'on'); setSet(d.set || ''); if ('kind' in d) setKind(d.kind || ''); if ('named' in d) setUnnamed(d.named === 'on')
      }}
      active={group !== 'editor' || measure !== 'score' || live || Boolean(set) || Boolean(kind) || !unnamed}
      onClear={() => { setGroup('editor'); setPicked(null); setMeasure('score'); setDirection('desc'); setLive(false); setSet(''); setKind(''); setUnnamed(true) }} />
    <section className="afn-card afn-stack afn-phonefilters">
      <div className="afn-tools">
        <span className="afn-label"><Users size={12} /> Add up by</span>
        <div className="afn-seg" role="group" aria-label="Add up by">
          {GROUPS.map((g) => <button key={g.key} type="button" className={cx(group === g.key && 'is-on')} onClick={() => { setGroup(g.key); setPicked(null) }}>{g.label}</button>)}
        </div>
        <span className="afn-label">Rank by</span>
        <div className="afn-seg" role="group" aria-label="Rank by">
          {MEASURES.map((m) => (
            <button key={m.key} type="button" className={cx(measure === m.key && 'is-on')} onClick={() => sort(m.key)} title={`Rank both tables by ${m.label.toLowerCase()}`}>
              {m.label}{measure === m.key && (direction === 'desc' ? <ArrowDown size={12} /> : <ArrowUp size={12} />)}
            </button>
          ))}
        </div>
        <button type="button" className="afn-setname" aria-expanded={openFilters} onClick={() => setOpenFilters((v) => !v)} title={openFilters ? 'Close the filters' : 'Open the filters — which ads this page is about'}>
          <span className={cx('afn-caret', openFilters && 'is-open')}><ChevronRight size={13} /></span> {openFilters ? 'Filters' : filterNote}
        </button>
      </div>
      {openFilters && (
        <div className="afn-tools">
          <span className="afn-label">Show</span>
          <div className="afn-seg" role="group" aria-label="Show">
            <button type="button" className={cx(!live && 'is-on')} onClick={() => setLive(false)}>All ads</button>
            <button type="button" className={cx(live && 'is-on')} onClick={() => setLive(true)} title="Only the ads Meta has running right now">Live only</button>
          </div>
          <Select className="select select--sm" value={set} onChange={(e) => setSet(e.target.value)} title="One ad set, or all of them">
            <option value="">Every ad set</option>
            {setChoices.map((c) => <option key={c.id} value={c.id}>{c.label} · {c.ads}</option>)}
          </Select>
          {kindChoices.length > 1 && (
            <>
              <span className="afn-label">Category</span>
              <div className="afn-seg" role="group" aria-label="Category">
                <button type="button" className={cx(!kind && 'is-on')} onClick={() => setKind('')} title="Every kind of ad">All</button>
                {kindChoices.map((c) => (
                  <button key={c.key} type="button" className={cx(kind === c.key && 'is-on')} onClick={() => setKind(kind === c.key ? '' : c.key)}
                    title={`Only the ${c.ads} ${c.ads === 1 ? 'ad' : 'ads'} named ${c.key}${live ? ' that are running' : ''}`}>
                    {c.key} <span className="afn-muted">{c.ads}</span>
                  </button>
                ))}
              </div>
            </>
          )}
        </div>
      )}
    </section>
    </>
  )
  const heldNote = heldBy && (
    <p className="afn-note afn-held">
      <span><b>{held.slice(0, 3).map((ad) => ad.number).join(', ')}</b>{held.length > 3 ? ` and ${held.length - 3} more` : ''} also {held.length === 1 ? 'matches' : 'match'} — {heldBy.says}, and this list is filtered.</span>
      <button type="button" className="afn-btn afn-btn--sm" onClick={() => {
        if (heldBy.key === 'live') setLive(false)
        else if (heldBy.key === 'set') setSet('')
        else if (heldBy.key === 'kind') setKind('')
        else if (heldBy.key === 'picked') setPicked(null)
        else setUnnamed(true)
      }}>{heldBy.undo}</button>
    </p>
  )
  const listHead = (extra) => (
    <div className="afn-stack">
      <div className="afn-tools">
        <div>
          <div className="afn-label">{pickedLabel ? `${groupLabel} · ${pickedLabel}` : 'Every piece of work'}</div>
          <h3 className="afn-h3" style={{ margin: '2px 0 0' }}>{shown.length} creative{shown.length === 1 ? '' : 's'}</h3>
        </div>
        {extra}
        {picked != null && <button type="button" className="afn-btn afn-btn--sm" onClick={() => setPicked(null)}>Show all</button>}
        <input className="afn-search" placeholder="Number, creative no., editor, title…" value={term} onChange={(e) => setTerm(e.target.value)} aria-label="Search creatives" />
      </div>
      {heldNote}
    </div>
  )

  if (tab === 'wall') {
    return (
      <>
        {tools}
      {panel}
        {listHead(null)}
        {shown.length === 0 ? <Empty>Nothing matches that.</Empty> : <CreativeGrid rows={shown} data={data} fmt={fmt} facts={f.facts} metaOn={metaOn} onPlay={onPlay} onOpenAd={onOpenAd} />}
      </>
    )
  }

  return (
    <>
      {tools}
      {panel}
      <Scoreboard groups={sortedGroups} label={groupLabel} fmt={fmt} picked={picked} onPick={(v) => { setPicked(v); if (v != null) setShowAds(true) }} />
      <section className="afn-card">
        <button type="button" className="afn-setname" aria-expanded={showAds} onClick={() => setShowAds((v) => !v)}>
          <span className={cx('afn-caret', showAds && 'is-open')}><ChevronRight size={13} /></span>
          <b>{pickedLabel ? `${pickedLabel} — every ad` : `All ads with ${groupLabel.toLowerCase()} name`}</b> <span className="afn-muted">{shown.length}</span>
        </button>
        {showAds && (
          <div className="afn-stack" style={{ marginTop: 14 }}>
            {listHead(
              <div className="afn-seg" role="tablist" aria-label="Read the list or fill it in">
                <button type="button" role="tab" aria-selected={!filling} className={cx(!filling && 'is-on')} onClick={() => setFilling(false)}>Figures</button>
                <button type="button" role="tab" aria-selected={filling} className={cx(filling && 'is-on')} onClick={() => setFilling(true)}><Pencil size={12} /> Fill in</button>
              </div>,
            )}
            {filling ? <FillIn rows={shown} data={data} update={update} /> : (
              <div className="ledger scroll-x">
                <table className="sheet sheet--perf sheet--cards sheet--metrics sheet--creative">
                  <thead>
                    <tr>
                      <th>Creative</th><th>Editor</th><th>Agency</th><th>Category</th>
                      <th title="The first day Meta recorded spend on it, which is when it went live — not the day the number was issued here.">Live from</th>
                      <th>Status</th><th className="num">Spend</th><th className="num">Hook</th><th className="num">Hold</th><th className="num">Opt-in</th>
                      <th className="num">Leads</th><th className="num">Sales</th><th className="num">ROAS</th><th>Score</th>
                    </tr>
                  </thead>
                  <tbody>
                    {shown.length === 0 && <tr><td colSpan={14}><Empty>Nothing matches that.</Empty></td></tr>}
                    {shown.map((r) => (
                      <tr key={r.key}>
                        <td className="cell--name">
                          {metaOn && <button type="button" className="playbtn" title={`Watch ${r.ad.number} as it runs`} onClick={() => onPlay(r.ad)}><Play size={11} /></button>}
                          <button type="button" className="cwork" onClick={() => onOpenAd(r.ad)} title={`Open ${r.ad.number} in the register`}><CodeRail name={r.ad.adName} size="sm" /></button>
                          {r.meta?.title && <span className="cwork__title">{r.meta.title}</span>}
                          <span className="cwork__under">
                            {r.copies > 0 && <span title={`${r.kin.length} ads from this one piece of film, added up on this row`}>{r.kin.length} ads · {r.live} live{copyNumbers(r) ? ` · with ${copyNumbers(r)}` : ''}</span>}
                            {r.meta?.rawFile && <span className="mono-dim">{r.meta.rawFile}</span>}
                            {r.meta?.creativeLink && <a href={r.meta.creativeLink} target="_blank" rel="noreferrer noopener">watch</a>}
                          </span>
                        </td>
                        <td data-label="Editor" className={r.meta?.editor ? undefined : 'cell--quiet cell--unsaid'}>{r.meta?.editor || '—'}</td>
                        <td data-label="Agency" className={r.meta?.agency ? undefined : 'cell--quiet cell--unsaid'}>{r.meta?.agency || '—'}</td>
                        <td data-label="Category">{kindLabel(r.ad)}</td>
                        <Review review={r.review} published={r.published} />
                        <td data-label="Status"><StatusChip status={r.ad.status} /></td>
                        <td data-label="Spend" className={nil(r.cost.spend)}>{r.cost.spend ? fmt.format(r.cost.spend) : '—'}</td>
                        <Rate value={r.hook} metric={HOOK} label="Hook" />
                        <Rate value={r.hold} metric={HOLD} label="Hold" />
                        <td data-label="Opt-in" className={cx('num', r.leads.leads ? 'num--lead' : 'num--nil')}>{r.leads.leads || 0}</td>
                        <td data-label="Leads" className={cx('num', r.leads.paid ? 'num--good' : 'num--nil')}>{r.leads.paid || 0}</td>
                        <td data-label="Sales" className={cx('num', !r.leads.converted && 'num--nil')}>{r.leads.converted ? <span className="salepill">{r.leads.converted}</span> : 0}</td>
                        <td data-label="ROAS" className={cx('num', r.life?.roas == null ? 'num--nil' : r.life.roas >= ROAS_OK ? 'num--good' : 'num--bad')}>{r.life?.roas == null ? '—' : r.life.roas.toFixed(2)}</td>
                        <td data-label="Score"><Score v={r.standing} /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </section>
    </>
  )
}

export default function CreativePage() {
  const [tab, setTab] = useLocalPick('adfarmer.creativeTab', ['work', 'wall', 'codes'], 'work')
  const [range, setRange] = useState({ from: '', to: '' })
  const [f, setF] = useState(null)
  const [fErr, setFErr] = useState('')
  const [tick, setTick] = useState(0)
  const refetch = useRef(null)
  const onSaved = useCallback(() => { clearTimeout(refetch.current); refetch.current = setTimeout(() => setTick((n) => n + 1), 600) }, [])
  const { reg: data, err: regErr, update } = useRegister(onSaved)
  const [metaOn, setMetaOn] = useState(false)
  const [playing, setPlaying] = useState(null)
  const [confirmDlg, setConfirmDlg] = useState(null)
  const [toast, setToast] = useState('')
  const say = (t) => { setToast(t); setTimeout(() => setToast(''), 2600) }
  const askConfirm = (message, onYes) => setConfirmDlg({ message, onYes })

  useEffect(() => {
    let alive = true
    setFErr('')
    afApi.figures('creative', { from: range.from, to: range.to }).then((r) => alive && setF(r)).catch((e) => alive && setFErr(e.message || 'Could not load Creative'))
    return () => { alive = false }
  }, [range.from, range.to, tick])
  useEffect(() => { afApi.metaStatus().then((m) => setMetaOn(Boolean(m?.configured))).catch(() => setMetaOn(false)) }, [])
  useEffect(() => () => clearTimeout(refetch.current), [])

  const openAd = (ad) => window.dispatchEvent(new CustomEvent('af:open-in-library', { detail: ad?.id }))
  const explore = (q) => window.dispatchEvent(new CustomEvent('af:explore-in-library', { detail: q }))

  const viewSeg = (
    <div className="afn-seg" role="tablist" aria-label="Creative">
      {VIEWS.map(([key, label]) => <button key={key} type="button" role="tab" aria-selected={tab === key} className={cx(tab === key && 'is-on')} onClick={() => setTab(key)}>{label}</button>)}
    </div>
  )
  const head = (
    <header className="afn-head">
      <div>
        <h2>{tab === 'codes' ? 'Angles & stories' : 'Creative'}</h2>
        <p>{tab === 'codes' ? 'What it argues, and who it argues it to.' : 'Who made it, and how it did — every piece of work with the editor and the agency behind it, beside what the register already knows it did.'}</p>
      </div>
      <div className="afn-tools">
        <TimeRangePicker from={range.from} to={range.to} defaultPreset="max" storageKey="af-creative-range" onChange={(a, b) => setRange({ from: a || '', to: b || '' })} />
      </div>
    </header>
  )
  const err = fErr || regErr
  return (
    <div className="afn">
      {head}
      <div className="afn-tools">{viewSeg}{err && <span className="afn-err">{err}</span>}</div>
      {!f || !data ? (!err && <Loader />) : (
        <>
          {tab === 'codes' && <CodesView data={data} f={f} update={update} askConfirm={askConfirm} onExplore={explore} say={say} />}
          {/* Kept mounted under Angles & stories, so the grouping, search and sort survive a look at it (as before). */}
          <div className="afn-stack" hidden={tab === 'codes'}>
            <WorkViews tab={tab === 'codes' ? 'work' : tab} data={data} f={f} update={update} metaOn={metaOn} onPlay={setPlaying} onOpenAd={openAd} />
          </div>
        </>
      )}
      {playing && <AdPreview ad={playing} onClose={() => setPlaying(null)} />}
      {confirmDlg && <Confirm message={confirmDlg.message} onCancel={() => setConfirmDlg(null)} onConfirm={() => { confirmDlg.onYes(); setConfirmDlg(null) }} />}
      {toast && <div className="toast">{toast}</div>}
    </div>
  )
}
