import { useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { adminApi } from './adminApi.js'
import TimeRangePicker from './TimeRangePicker.jsx'

// Reusable "Mega Filter" — a button + right-side drawer covering every
// cross-cutting lead filter (funnel/setter/consultation date/tag/subtag/
// sugar/age/gender/profession/location/health coach/HC status). Fully
// controlled: the parent owns `filters` state and passes `onChange`, so the
// same component can drive different pages (All Leads, Sales Dashboard, …)
// against whichever backend query params that page's endpoint(s) support.
// Changes are STAGED — the drawer edits its own draft copy, and only
// Apply Filters commits it back to the parent via onChange (Cancel discards).

const NUM = (n) => (n == null ? '' : Number(n).toLocaleString('en-IN'))

// ---- small stroke-icon set, shared by the topic rail + the Funnel/HC-status
// cards — one glyph per concept, 20x20, currentColor stroke. ----
const ICONS = {
  funnel: <><polygon points="4 4 20 4 13 12 13 18 11 19 11 12 4 4" /></>,
  user: <><circle cx="10" cy="7" r="3.2" /><path d="M4 18c0-3.3 2.7-6 6-6s6 2.7 6 6" /></>,
  calendar: <><rect x="3" y="5" width="18" height="15" rx="2" /><path d="M8 3v4M16 3v4M3 10h18" /></>,
  tag: <><path d="M12 3h6a2 2 0 0 1 2 2v6l-9 9-8-8 9-9z" /><circle cx="15" cy="8" r="1.4" fill="currentColor" stroke="none" /></>,
  layers: <><polygon points="12 3 21 8 12 13 3 8 12 3" /><polyline points="3 13 12 18 21 13" /></>,
  droplet: <><path d="M12 3s6 6.5 6 10.5A6 6 0 0 1 6 13.5C6 9.5 12 3 12 3z" /></>,
  users: <><circle cx="8" cy="8" r="3" /><circle cx="16" cy="9" r="2.6" /><path d="M2.5 19c0-3 2.5-5.5 5.5-5.5s5.5 2.5 5.5 5.5M14.5 19c0-2.2 1.6-4.5 4-5" /></>,
  gender: <><circle cx="9" cy="14" r="4.5" /><path d="M15 3h4v4M19 3l-6.5 6.5" /></>,
  briefcase: <><rect x="3" y="7" width="18" height="12" rx="2" /><path d="M8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" /></>,
  pin: <><path d="M12 21s-7-6.2-7-11.5A7 7 0 0 1 19 9.5C19 14.8 12 21 12 21z" /><circle cx="12" cy="9.5" r="2.3" /></>,
  heart: <><path d="M12 20s-7.5-4.6-9.5-9C1 7.3 2.7 4 6 4c2 0 3.5 1.2 4 2.5C10.5 5.2 12 4 14 4c3.3 0 5 3.3 3.5 7-2 4.4-9.5 9-9.5 9z" /></>,
  shield: <><path d="M12 3l7 3v5c0 4.6-3 8.3-7 10-4-1.7-7-5.4-7-10V6l7-3z" /><polyline points="9 12 11 14 15 10" /></>,
  cap: <><path d="M12 4 2 9l10 5 10-5-10-5z" /><path d="M6 11.5V16c0 1.7 2.7 3 6 3s6-1.3 6-3v-4.5" /></>,
  leaf: <><path d="M20 4C10 4 4 10 4 18c8 0 14-6 14-14 0 0-6 0-10 4" /></>,
  gift: <><rect x="3" y="9" width="18" height="11" rx="1.5" /><path d="M3 13h18M12 9v11" /><path d="M12 9c-1.5 0-4-1-4-3s1.8-2.5 3-1.3C12 5.7 12 9 12 9zM12 9c1.5 0 4-1 4-3s-1.8-2.5-3-1.3C12 5.7 12 9 12 9z" /></>,
  rocket: <><path d="M12 2c3 1.5 5 5 5 9-1 1-2.5 2-3.5 2H10.5C9.5 12 8 11 7 10c0-4 2-7.5 5-8z" /><circle cx="12" cy="9" r="1.4" /><path d="M8.5 15 6 20l4-2M15.5 15l2.5 5-4-2" /></>,
  check: <><circle cx="12" cy="12" r="9" /><polyline points="8 12 11 15 16 9" /></>,
  clock: <><circle cx="12" cy="12" r="9" /><polyline points="12 7 12 12 15.5 14" /></>,
  x: <><circle cx="12" cy="12" r="9" /><line x1="9" y1="9" x2="15" y2="15" /><line x1="15" y1="9" x2="9" y2="15" /></>,
}
const Ico = ({ name, size = 18 }) => (
  <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="2"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{ICONS[name]}</svg>
)

// JS reorders object keys that look like plain integers ("199", "50") to
// numeric-ascending, ahead of any other keys — so display order is driven by
// these explicit arrays, never by Object.keys()/Object.entries() on the meta.
export const FUNNEL_ORDER = ['199', '199-mnj', 'spl-webinar', '50', '50-organic', 'free', 'pennovate', 'incoming', 'mdc-camp', 'retargeting']
export const FUNNEL_META = {
  199: { label: '199 - MHS', icon: 'cap', desc: 'Doctor Farmer consult funnel', c: 'purple' },
  '199-mnj': { label: '199 - TFS', icon: 'users', desc: 'My Health School consult funnel', c: 'orange' },
  'spl-webinar': { label: 'SPL Webinar', icon: 'cap', desc: '1to1consult.myhealthschool.in form', c: 'blue' },
  50: { label: '50 - MHS', icon: 'heart', desc: 'MHS funnel (legacy ₹50 tier)', c: 'pink' },
  '50-organic': { label: '50 - Organic', icon: 'leaf', desc: 'Organic / direct traffic', c: 'green' },
  free: { label: 'Free', icon: 'gift', desc: 'Free webinar funnel', c: 'blue' },
  pennovate: { label: 'Pennovate', icon: 'rocket', desc: 'Pennovate imported leads', c: 'purple' },
  incoming: { label: 'Incoming', icon: 'user', desc: 'Leads added from incoming calls', c: 'blue' },
  'mdc-camp': { label: 'MDC Camp', icon: 'users', desc: 'MDC camp leads (upload / Add lead, free)', c: 'green' },
  retargeting: { label: 'Retargeting', icon: 'rocket', desc: 'Retargeting leads (upload / Add lead)', c: 'orange' },
}
export const FUNNEL_OPTS = FUNNEL_ORDER.map((value) => ({ value, label: FUNNEL_META[value].label }))
export const FUNNEL_LABELS = Object.fromEntries(FUNNEL_OPTS.map((o) => [o.value, o.label]))

export const HC_STATUS_ORDER = ['done', 'pending', 'unassigned']
export const HC_STATUS_META = {
  done: { label: 'Done', icon: 'check', desc: 'Consultation completed', c: 'green' },
  pending: { label: 'Pending', icon: 'clock', desc: 'Assigned but not yet completed', c: 'amber' },
  unassigned: { label: 'Unassigned', icon: 'x', desc: 'No health coach assigned', c: 'grey' },
}
export const HC_STATUS_OPTS = HC_STATUS_ORDER.map((value) => ({ value, label: HC_STATUS_META[value].label }))

// 1:1 consult level the coach picks after "Showed up" (hc_data.level).
// L1 · L2 · L1 & L2 — each its own group (the user's call, 2026-11-19).
export const LEVEL_ORDER = ['level1', 'level2', 'level12']
export const LEVEL_META = {
  level1: { label: 'Level 1', icon: 'layers', desc: 'Consults the coach marked Level 1', c: 'purple' },
  level2: { label: 'Level 2', icon: 'layers', desc: 'Consults the coach marked Level 2', c: 'blue' },
  level12: { label: 'L1 & L2', icon: 'layers', desc: 'Consults the coach marked L1 & L2', c: 'green' },
}
export const LEVEL_OPTS = LEVEL_ORDER.map((value) => ({ value, label: LEVEL_META[value].label }))

export const EMPTY_MEGA_FILTERS = {
  funnel: [], setter: [], tag: [], subtag: [], sugar: [], age: [], gender: [],
  professional: [], location: [], hc: [], hcStatus: '', level: [], apptFrom: '', apptTo: '',
}

export const MEGA_TOPICS = [
  { id: 'funnel', label: 'Funnel', icon: 'funnel', subtitle: 'Select one or more funnels' },
  { id: 'setter', label: 'Setter', icon: 'user', subtitle: 'Select one or more setters' },
  { id: 'consult', label: 'Consultation date & time', icon: 'calendar', subtitle: 'Pick a consultation date range' },
  { id: 'tag', label: 'Tag', icon: 'tag', subtitle: 'Select one or more tags' },
  { id: 'subtag', label: 'Sub tag', icon: 'layers', subtitle: 'Narrows to the sub tags of the picked tags' },
  { id: 'sugar', label: 'Sugar level', icon: 'droplet', subtitle: 'Select one or more sugar levels' },
  { id: 'age', label: 'Age', icon: 'users', subtitle: 'Select one or more age groups' },
  { id: 'gender', label: 'Gender', icon: 'gender', subtitle: 'Select one or more genders' },
  { id: 'professional', label: 'Profession', icon: 'briefcase', subtitle: 'Select one or more professions' },
  { id: 'location', label: 'Location', icon: 'pin', subtitle: 'Select one or more locations' },
  { id: 'hc', label: 'Health coach', icon: 'heart', subtitle: 'Select one or more health coaches' },
  { id: 'hcStatus', label: 'HC status', icon: 'shield', subtitle: 'Pick a consultation status' },
  { id: 'level', label: 'Level', icon: 'layers', subtitle: 'Level of the 1:1 consult (Level 1 / Level 2)' },
]

export function megaFilterCount(filters) {
  return filters.funnel.length + filters.setter.length + filters.tag.length + filters.subtag.length
    + filters.sugar.length + filters.age.length + filters.gender.length + filters.professional.length
    + filters.location.length + filters.hc.length + (filters.hcStatus ? 1 : 0) + (filters.level || []).length
    + (filters.apptFrom || filters.apptTo ? 1 : 0)
}

// One card grid — search box + Select-all/Deselect-all + Clear, on top, then a
// grid of cards (icon + label [+ description, for hand-described topics like
// Funnel/HC status] + live count + checkbox). The SAME layout for every topic:
// dynamic/large sets (Tag, Sub tag, Sugar, Age, Gender, Profession, Location,
// Setter, Health coach) just use one shared icon and no per-value description.
function OptionCards({ options, value, onSetValue, noun = 'options', counts = {}, icon, meta, multi = true }) {
  const [q, setQ] = useState('')
  const qq = q.trim().toLowerCase()
  const filtered = qq ? options.filter((o) => String(o.label).toLowerCase().includes(qq)) : options
  const allSelected = multi && options.length > 0 && value.length === options.length
  const toggle = (v) => {
    if (!multi) { onSetValue(value.includes(v) ? [] : [v]); return }
    onSetValue(value.includes(v) ? value.filter((x) => x !== v) : [...value, v])
  }
  return (
    <>
      {multi && (
        <div className="afdrawer-search mf-toolrow">
          <div className="mf-searchwrap">
            <input className="afdrawer-searchbox" placeholder={`Search ${noun}…`} value={q}
              onChange={(e) => setQ(e.target.value)} />
            {q ? (
              <button type="button" className="mf-search-x" onClick={() => setQ('')} aria-label="Clear search">✕</button>
            ) : (
              <span className="mf-search-ico" aria-hidden="true"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><circle cx="11" cy="11" r="7" /><line x1="21" y1="21" x2="16.65" y2="16.65" /></svg></span>
            )}
          </div>
          <button type="button" className="afdrawer-clear-sel" disabled={value.length === 0}
            onClick={() => onSetValue([])}>Clear</button>
          {options.length > 1 && (
            <button type="button" className="mf-selectall" onClick={() => onSetValue(allSelected ? [] : options.map((o) => o.value))}>
              <span className={`mf-selectall-box ${allSelected ? 'is-on' : ''}`}>{allSelected ? '✓' : ''}</span>
              {allSelected ? 'Deselect all' : 'Select all'}
            </button>
          )}
          <span className="mf-cardgrid-count">{options.length} {noun}</span>
        </div>
      )}
      {!options.length ? <div className="afdrawer-noopt">No values yet.</div> : (
        <div className="mf-cardgrid">
          {filtered.map((o) => {
            const on = value.includes(o.value)
            const n = counts[o.value]
            const m = meta?.[o.value]
            const c = m?.c || 'purple'
            return (
              <button key={o.value} type="button" className={`mf-card ${on ? 'is-on' : ''} ${m?.desc ? '' : 'mf-card--sm'}`}
                onClick={() => toggle(o.value)}>
                <span className={`mf-card-ico mf-card-ico--${c}`}><Ico name={m?.icon || icon} /></span>
                <span className="mf-card-text">
                  <span className="mf-card-title">{o.label}</span>
                  {m?.desc && <span className="mf-card-desc">{m.desc}</span>}
                </span>
                {n != null && <span className={`mf-card-count mf-card-count--${c}`}>{NUM(n)}</span>}
                <span className={`mf-card-check ${on ? 'is-on' : ''}`}>{on ? '✓' : ''}</span>
              </button>
            )
          })}
        </div>
      )}
      {multi && qq && filtered.length === 0 && <div className="afdrawer-noopt">No matches for “{q}”.</div>}
    </>
  )
}

export default function MegaFilter({ filters, onChange, topics = MEGA_TOPICS, storageKey = 'mega-range' }) {
  const [open, setOpen] = useState(false)
  const [topic, setTopic] = useState(topics[0]?.id || 'funnel')
  const [opts, setOpts] = useState(null)
  const [draft, setDraft] = useState(filters)
  const [counts, setCounts] = useState({})

  // Open → snapshot the committed filters into a draft; every edit below
  // mutates the draft only, so Cancel can discard it cleanly.
  useEffect(() => { if (open) setDraft(filters) }, [open]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!open || opts) return
    Promise.all([adminApi.mirrorFilterOptions('all'), adminApi.users()])
      .then(([mo, users]) => {
        setOpts({
          tag: mo.lead_tag || [],
          subtagMap: mo.tag_subtags || {},
          allSubtags: mo.outcome_subtag || [],
          sugar: mo.sugar_level || [],
          age: mo.age || [],
          gender: mo.gender || [],
          professional: mo.professional || [],
          location: mo.location || [],
          setters: (users || []).filter((u) => u.role === 'telecaller'),
          coaches: (users || []).filter((u) => u.role === 'health_coach'),
        })
      })
      .catch(() => setOpts({
        tag: [], subtagMap: {}, allSubtags: [], sugar: [], age: [], gender: [],
        professional: [], location: [], setters: [], coaches: [],
      }))
  }, [open, opts])

  // Live per-option counts for the CURRENT topic, scoped by every other draft
  // selection — refetched whenever the topic or the rest of the draft changes.
  const draftKey = JSON.stringify(draft)
  useEffect(() => {
    if (!open || !topic || topic === 'consult') return undefined
    let alive = true
    adminApi.megaFilterCounts(topic, draft)
      .then((d) => { if (alive) setCounts((c) => ({ ...c, [topic]: d.counts || {} })) })
      .catch(() => { if (alive) setCounts((c) => ({ ...c, [topic]: {} })) })
    return () => { alive = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, topic, draftKey])

  const setAll = (key, vals) => setDraft((f) => ({ ...f, [key]: vals }))

  const subtagOptions = useMemo(() => {
    if (!opts) return []
    if (!draft.tag.length) return opts.allSubtags.map((v) => ({ value: v, label: v }))
    const set = new Set()
    draft.tag.forEach((t) => (opts.subtagMap[t] || []).forEach((v) => set.add(v)))
    return [...set].map((v) => ({ value: v, label: v }))
  }, [opts, draft.tag])

  const summaryFor = (id) => {
    if (id === 'consult') return (draft.apptFrom || draft.apptTo) ? 'Set' : ''
    if (id === 'hcStatus') return draft.hcStatus ? (HC_STATUS_OPTS.find((o) => o.value === draft.hcStatus)?.label || '') : ''
    const v = draft[id]
    return v && v.length ? `${v.length}` : ''
  }
  const optCountFor = (id) => {
    if (id === 'funnel') return FUNNEL_OPTS.length
    if (id === 'hcStatus') return HC_STATUS_OPTS.length
    if (id === 'level') return LEVEL_OPTS.length
    if (id === 'setter') return opts?.setters.length ?? null
    if (id === 'hc') return opts?.coaches.length ?? null
    if (id === 'tag') return opts?.tag.length ?? null
    if (id === 'subtag') return subtagOptions.length
    if (id === 'sugar') return opts?.sugar.length ?? null
    if (id === 'age') return opts?.age.length ?? null
    if (id === 'gender') return opts?.gender.length ?? null
    if (id === 'professional') return opts?.professional.length ?? null
    if (id === 'location') return opts?.location.length ?? null
    return null
  }

  const activeCount = megaFilterCount(filters) // badge on the launcher button reflects the COMMITTED filters
  const draftCount = megaFilterCount(draft)

  const apply = () => { onChange(draft); setOpen(false) }
  const cancel = () => setOpen(false)
  const clearAll = () => setDraft(EMPTY_MEGA_FILTERS)

  const topicCounts = counts[topic] || {}

  return (
    <>
      <button type="button" className={`al-filterbtn ${open ? 'is-on' : ''}`} onClick={() => setOpen(true)}>
        <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3" /></svg>
        Mega Filter{activeCount ? <span className="al-filterbtn-badge">{activeCount}</span> : null}
      </button>
      {activeCount > 0 && (
        <button type="button" className="al-clearbtn" onClick={() => onChange(EMPTY_MEGA_FILTERS)}>Clear</button>
      )}

      {open && createPortal((
        <div className="afdrawer-back" onMouseDown={cancel}>
          <aside className="afdrawer megadrawer" onMouseDown={(e) => e.stopPropagation()}>
            <div className="mf-head">
              <span className="mf-head-ico"><Ico name="funnel" size={20} /></span>
              <div className="mf-head-text">
                <h3>Mega Filter</h3>
                <p>Refine, filter and find exactly what you need</p>
              </div>
              {draftCount > 0 && (
                <button type="button" className="mf-clearall" onClick={clearAll}>
                  <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><polyline points="1 4 1 10 7 10" /><path d="M3.5 15a9 9 0 1 0 2-9.5L1 10" /></svg>
                  Clear all filters
                </button>
              )}
              <button type="button" className="afdrawer-x" onClick={cancel} aria-label="Close">✕</button>
            </div>
            <div className="afdrawer-body">
              <div className="mf-accordion">
                {topics.map((t) => {
                  const isOpen = topic === t.id
                  return (
                    <div key={t.id} className={`mf-acc-item ${isOpen ? 'is-open' : ''}`}>
                      <button type="button" className={`mf-topic-btn ${isOpen ? 'is-active' : ''}`}
                        onClick={() => setTopic(isOpen ? '' : t.id)}>
                        <span className="mf-topic-ico"><Ico name={t.icon} size={16} /></span>
                        <span className="mf-topic-lab">{t.label}</span>
                        {summaryFor(t.id) && <span className="mf-topic-badge">{summaryFor(t.id)}</span>}
                        <svg className={`mf-topic-chev ${isOpen ? 'is-open' : ''}`} viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><polyline points="9 5 16 12 9 19" /></svg>
                      </button>
                      {isOpen && (
                        <div className="mf-acc-panel">
                          {t.subtitle && <div className="mf-detail-head"><p>{t.subtitle}</p></div>}
                          {!opts ? <div className="afdrawer-noopt">Loading…</div> : (
                            <>
                              {topic === 'funnel' && (
                                <OptionCards options={FUNNEL_OPTS} meta={FUNNEL_META} value={draft.funnel} counts={topicCounts} noun="funnels"
                                  onSetValue={(vals) => setAll('funnel', vals)} />
                              )}
                              {topic === 'setter' && (
                                <OptionCards options={opts.setters.map((u) => ({ value: String(u.id), label: u.name || `#${u.id}` }))}
                                  value={draft.setter} noun="setters" counts={topicCounts} icon="user"
                                  onSetValue={(vals) => setAll('setter', vals)} />
                              )}
                              {topic === 'consult' && (
                                <TimeRangePicker inline from={draft.apptFrom} to={draft.apptTo} defaultPreset="max"
                                  storageKey={storageKey}
                                  onChange={(f, t2) => setDraft((s) => ({ ...s, apptFrom: f || '', apptTo: t2 || '' }))} />
                              )}
                              {topic === 'tag' && (
                                <OptionCards options={opts.tag.map((v) => ({ value: v, label: v }))}
                                  value={draft.tag} noun="tags" counts={topicCounts} icon="tag" onSetValue={(vals) => setAll('tag', vals)} />
                              )}
                              {topic === 'subtag' && (
                                <OptionCards options={subtagOptions} value={draft.subtag} noun="sub tags" counts={topicCounts} icon="layers"
                                  onSetValue={(vals) => setAll('subtag', vals)} />
                              )}
                              {topic === 'sugar' && (
                                <OptionCards options={opts.sugar.map((v) => ({ value: v, label: v }))}
                                  value={draft.sugar} noun="sugar levels" counts={topicCounts} icon="droplet" onSetValue={(vals) => setAll('sugar', vals)} />
                              )}
                              {topic === 'age' && (
                                <OptionCards options={opts.age.map((v) => ({ value: v, label: v }))}
                                  value={draft.age} noun="ages" counts={topicCounts} icon="users" onSetValue={(vals) => setAll('age', vals)} />
                              )}
                              {topic === 'gender' && (
                                <OptionCards options={opts.gender.map((v) => ({ value: v, label: v }))}
                                  value={draft.gender} noun="genders" counts={topicCounts} icon="gender" onSetValue={(vals) => setAll('gender', vals)} />
                              )}
                              {topic === 'professional' && (
                                <OptionCards options={opts.professional.map((v) => ({ value: v, label: v }))}
                                  value={draft.professional} noun="professions" counts={topicCounts} icon="briefcase" onSetValue={(vals) => setAll('professional', vals)} />
                              )}
                              {topic === 'location' && (
                                <OptionCards options={opts.location.map((v) => ({ value: v, label: v }))}
                                  value={draft.location} noun="locations" counts={topicCounts} icon="pin" onSetValue={(vals) => setAll('location', vals)} />
                              )}
                              {topic === 'hc' && (
                                <OptionCards options={opts.coaches.map((u) => ({ value: String(u.id), label: u.name || `#${u.id}` }))}
                                  value={draft.hc} noun="health coaches" counts={topicCounts} icon="heart" onSetValue={(vals) => setAll('hc', vals)} />
                              )}
                              {topic === 'level' && (
                                <OptionCards options={LEVEL_OPTS} meta={LEVEL_META} value={draft.level || []} counts={topicCounts}
                                  onSetValue={(vals) => setAll('level', vals)} />
                              )}
                              {topic === 'hcStatus' && (
                                <OptionCards options={HC_STATUS_OPTS} meta={HC_STATUS_META} value={draft.hcStatus ? [draft.hcStatus] : []} counts={topicCounts}
                                  multi={false} onSetValue={(vals) => setDraft((s) => ({ ...s, hcStatus: vals[0] || '' }))} />
                              )}
                            </>
                          )}
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>
            </div>
            <div className="mf-foot">
              <div className="mf-foot-info">
                <b>{draftCount} filter{draftCount === 1 ? '' : 's'} selected</b>
                <span>Showing all results</span>
              </div>
              <div className="mf-foot-actions">
                <button type="button" className="adm-btn adm-btn-ghost" onClick={cancel}>Cancel</button>
                <button type="button" className="mf-apply" onClick={apply}>
                  <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3" /></svg>
                  Apply Filters
                </button>
              </div>
            </div>
          </aside>
        </div>
      ), document.body)}
    </>
  )
}
