import React, { useEffect, useMemo, useState } from 'react'
import { afApi } from '../adminApi.js'
import Loader from '../Loader.jsx'
import TimeRangePicker from '../TimeRangePicker.jsx'
// The same list logic and pieces the old tab used (adfarmer/views/AdsData.jsx) — imported, not copied.
import { MEASURES, SCOPES, hidesQuiet, inScope, matches, measureOf, phraseFor, rankBy, scopeOf, scopesIn } from '../adfarmer/lib/adsdata.js'
import AfPhoneFilter, { onOff, yes } from './AfPhoneFilter.jsx'
import { ROAS_OK } from '../adfarmer/lib/roas.js'
import { setLabel } from '../adfarmer/lib/model.js'
import { madeOn } from '../adfarmer/lib/daterange.js'
import { splitByCode } from '../adfarmer/lib/splits.js'
import Score from '../adfarmer/ui/score.jsx'
import ScoreGuide from '../adfarmer/ui/scoreguide.jsx'
import AdPreview from '../adfarmer/ui/adpreview.jsx'
import PageSplit from '../adfarmer/ui/pagesplit.jsx'
import { AdStreak } from '../adfarmer/ui/streak.jsx'
import { CodeRail, StatusChip } from '../adfarmer/ui/bits.jsx'
import './afnative.css'
import './af-shared.css'

/* Ad Farmer → Ads Data, rebuilt as a native admin page (rebuild phase 3, 2026-11-26).
   Every ad (or every ad set with its ads) ranked on one measure. The figures come
   from the server (GET /af/api/figures/adsdata → adfarmer/figures.js), worked out by
   the old tab's own code; ranking, filters, search and folding run here with the same
   lib/adsdata.js functions. Same columns, same notes, same switches. */

const cx = (...a) => a.filter(Boolean).join(' ')
const nil = (v) => cx('afn-num', !v && 'afn-nil')
const convRate = (life) => (life?.rate == null ? '—' : `${(life.rate * 100).toFixed(1)}%`)
const SALES_TO_TRUST_ROAS = 3
const TOP_IN_SET = 3
const fmt = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 })
const isFocusRow = (r, focus) =>
  String(r.ad?.number || '').toUpperCase() === focus || (r.numbers || []).some((n) => String(n).toUpperCase() === focus)
const LS = { get: (k, d) => { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v) } catch { return d } }, set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)) } catch { /* private */ } } }
function useStored(key, init) {
  const [v, setV] = useState(() => LS.get(key, init))
  return [v, (next) => setV((prev) => { const n = typeof next === 'function' ? next(prev) : next; LS.set(key, n); return n })]
}

function Money({ cost, leads, life }) {
  const l = life || { ...cost, sales: leads.converted || 0, paid: leads.paid || 0, rate: null, whole: false }
  const thin = l.whole && l.sales > 0 && l.sales < SALES_TO_TRUST_ROAS
  const over = l.whole ? ' over its whole life' : ''
  return (
    <>
      <td data-label="Spend" className={nil(cost.spend)}>{cost.spend ? fmt.format(cost.spend) : '—'}</td>
      <td data-label="Opt-in" className={cx('afn-num', leads.leads ? 'afn-lead' : 'afn-nil')}>{leads.leads || 0}</td>
      <td data-label="Leads" className={cx('afn-num', leads.paid ? 'afn-good' : 'afn-nil')}>{leads.paid || 0}</td>
      <td data-label="CPL" className={nil(cost.cpl)}>{cost.cpl == null ? '—' : fmt.format(cost.cpl)}</td>
      <td data-label="Conv" className={cx('afn-num', !leads.converted && 'afn-nil')}>{leads.converted ? <span className="salepill">{leads.converted}</span> : 0}</td>
      <td data-label="Value" className={nil(leads.value)}
        title={leads.value ? `${fmt.format(leads.revenue)} in 199s + ${fmt.format(leads.backend)} from ${leads.converted} conversions` : undefined}>
        {leads.value ? fmt.format(leads.value) : '—'}
      </td>
      <td data-label="Conv %" className={nil(l.rate)}
        title={l.rate == null ? undefined : `${l.sales} conversion${l.sales === 1 ? '' : 's'} from ${l.paid} lead${l.paid === 1 ? '' : 's'}${over}`}>
        {convRate(l)}
      </td>
      <td data-label="ROAS" className={cx('afn-num', l.roas == null ? 'afn-nil' : l.roas >= ROAS_OK ? 'afn-good' : 'afn-bad')}
        title={l.roas == null ? undefined : thin ? `${l.sales} sale${l.sales === 1 ? '' : 's'} so far — too few to scale on${over}`
          : `${fmt.format(l.backend || 0)} programme ÷ (${fmt.format(l.spend || 0)} spend − ${fmt.format(l.revenue || 0)} tripwire)${over}`}>
        {l.roas == null ? '—' : l.roas.toFixed(2)}
      </td>
    </>
  )
}

function LastSale({ sale }) {
  if (!sale) return <td data-label="Last sale" className="afn-num afn-nil" title="No programme sale from this ad yet">—</td>
  return (
    <td data-label="Last sale" className={cx('afn-num', sale.days >= 14 && 'afn-bad', sale.days <= 2 && 'afn-good')} title={`Last programme sale on ${sale.iso}`}>
      {sale.days === 0 ? 'today' : `${sale.days}d`}
    </td>
  )
}

const SCORE_HINT = 'Out of a hundred, against the rest of the account: 30% lead efficiency and 35% sales per lead, 10% for selling on separate days and 25% for volume and reliability. Leads and money over the last 7 days, sales over 14. It does not move with the dates picked above. Sixty-six is average.'
function MoneyHead() {
  return (
    <>
      <th className="afn-num">Spend</th><th className="afn-num">Opt-in</th><th className="afn-num">Leads</th><th className="afn-num">CPL</th>
      <th className="afn-num">Conv</th><th className="afn-num">Value</th>
      <th className="afn-num" title="Lead to conversion: conversions ÷ leads">Conv %</th><th className="afn-num">ROAS</th>
    </>
  )
}

export default function AdsDataPage({ onOpenAd, seedAd, onSeedHandled }) {
  const [range, setRange] = useState({ from: '', to: '' })
  const [f, setF] = useState(null)
  const [err, setErr] = useState('')
  const [metaOn, setMetaOn] = useState(false)
  const [measure, setMeasure] = useState('roas')
  const [direction, setDirection] = useState('desc')
  const [term, setTerm] = useState('')
  const [busyOnly, setBusyOnly] = useStored('adfarmer.adsDataBusy', true)
  const [scope, setScope] = useState('all')
  const [merged, setMerged] = useStored('adfarmer.adsDataMerged', false)
  const [bySet, setBySet] = useStored('adfarmer.adsDataBySet', false)
  const [collapsed, setCollapsed] = useState(() => new Set())
  const [expanded, setExpanded] = useState(() => new Set())
  const [openRows, setOpenRows] = useState(() => new Set())
  const [playing, setPlaying] = useState(null)
  const [focus, setFocus] = useState(null)
  const flip = (setter) => (id) => setter((prev) => { const n = new Set(prev); if (n.has(id)) n.delete(id); else n.add(id); return n })

  useEffect(() => { if (seedAd) { setFocus(String(seedAd).toUpperCase()); onSeedHandled?.() } }, [seedAd, onSeedHandled])
  // An ad opened from another Ad Farmer tab (a strip chip, a board row, a Results row).
  useEffect(() => {
    const take = (n) => { if (n) { setFocus(String(n).toUpperCase()); try { window.__afAdsDataSeed = null } catch { /* */ } } }
    take(window.__afAdsDataSeed)
    const on = (e) => take(e?.detail)
    window.addEventListener('af:seed-adsdata', on)
    return () => window.removeEventListener('af:seed-adsdata', on)
  }, [])
  useEffect(() => {
    let live = true
    setF(null); setErr('')
    afApi.figures('adsdata', { from: range.from, to: range.to }).then((r) => live && setF(r)).catch((e) => live && setErr(e.message || 'Could not load Ads Data'))
    return () => { live = false }
  }, [range.from, range.to])
  // Play buttons only when Meta is connected (as before: a button that can only fail is worse than none).
  useEffect(() => { afApi.metaStatus().then((m) => setMetaOn(Boolean(m?.configured))).catch(() => setMetaOn(false)) }, [])

  const single = f?.single || []
  const families = f?.families || []
  const allSets = f?.sets || []
  const streakMap = useMemo(() => new Map(single.map((r) => [r.ad.id, r.streak])), [single])
  const streaks = useMemo(() => ({ hot: (id) => streakMap.get(id)?.hot || 0, quiet: (id) => streakMap.get(id)?.quiet ?? null }), [streakMap])
  const allAds = useMemo(() => (merged ? families.filter((r) => r.copies > 0) : single), [merged, families, single])
  const copyCount = families.reduce((n, x) => n + (x.copies || 0), 0)
  const familyCount = families.filter((r) => r.copies > 0).length
  const ads = useMemo(() => {
    if (focus) return (merged ? families : single).filter((r) => isFocusRow(r, focus))
    const kept = allAds.filter((r) => (!hidesQuiet(busyOnly, scope) || !r.quiet) && inScope(r, scope) && matches(r, term))
    return rankBy(kept, measure, direction)
  }, [allAds, families, single, merged, focus, busyOnly, scope, term, measure, direction])
  const held = useMemo(() => {
    if (!term.trim() || focus) return []
    const shown = new Set(ads.map((r) => r.ad?.id).filter(Boolean))
    return allAds.filter((r) => !shown.has(r.ad?.id) && matches(r, term))
  }, [allAds, ads, term, focus])
  const heldBy = (() => {
    if (!held.length) return null
    if (hidesQuiet(busyOnly, scope) && held.some((r) => r.quiet)) return { says: 'nothing in these dates', undo: 'Show every ad', act: () => setBusyOnly(false) }
    if (scope !== 'all') return { says: `not ${scopeOf(scope).label.toLowerCase()}`, undo: 'Show all ads', act: () => setScope('all') }
    return null
  })()
  const sets = useMemo(() => rankBy(allSets.filter((r) => (!busyOnly || !r.quiet) && matches(r, term)), measure, direction), [allSets, busyOnly, term, measure, direction])
  const groups = useMemo(() => {
    if (!bySet) return []
    const q = term.trim(); const hide = hidesQuiet(busyOnly, scope); const adsIn = new Map()
    single.forEach((r) => { const id = r.adset?.id; if (!id) return; if (!adsIn.has(id)) adsIn.set(id, []); adsIn.get(id).push(r) })
    return rankBy(allSets, measure, direction).map((s) => {
      const setHit = Boolean(q) && matches({ adset: s.adset, campaign: s.campaign }, q)
      const inside = (adsIn.get(s.adset.id) || []).filter((r) => (!hide || !r.quiet) && inScope(r, scope) && (setHit || matches(r, q)))
      return { ...s, inside: rankBy(inside, measure, direction) }
    }).filter((g) => g.inside.length > 0)
  }, [bySet, single, allSets, busyOnly, scope, term, measure, direction])

  const quietCount = allAds.filter((r) => r.quiet).length
  const chosen = measureOf(measure)
  const thisYear = new Date().getFullYear()
  const noDates = metaOn && allAds.length > 0 && allAds.every((r) => !r.createdFromMeta)
  const showSets = bySet && !focus
  const pick = (key) => { if (key === measure) setDirection((d) => (d === 'desc' ? 'asc' : 'desc')); else { setMeasure(key); setDirection('desc') } }
  const earnsBest = (r) => direction === 'desc' && measure !== 'created' && (chosen.of(r) || 0) > 0
  const blurb = showSets
    ? 'Every ad set with its own ads under it, both ranked the same way — which sets are working, and which ad inside each one is carrying it.'
    : 'The same figures as Results, flat rather than in a tree, so two creatives in different ad sets can be compared without hunting for them.'

  const head = (
    <header className="afn-head">
      <div><h2 title={blurb}>Ads Data</h2><p>{blurb}</p></div>
      <TimeRangePicker from={range.from} to={range.to} defaultPreset="max" storageKey="af-adsdata-range" onChange={(a, b) => setRange({ from: a || '', to: b || '' })} />
    </header>
  )
  if (err) return <div className="afn">{head}<p className="afn-err">{err}</p></div>
  if (!f) return <div className="afn">{head}<Loader /></div>
  if (!f.adsCount) return <div className="afn">{head}<p className="afn-muted">No ads in the register yet — build some in the Builder first.</p></div>

  return (
    <div className="afn">
      {head}
      {/* Phone (2026-12-03): the controls below are in the Filter sheet — applied only on Apply
          (AfPhoneFilter); on a phone only this card's search box stays. */}
      <AfPhoneFilter
        topics={[
          { id: 'view', label: 'View', kind: 'radio', options: [{ value: 'ad', label: 'Every ad' }, { value: 'set', label: 'By ad set' }], value: bySet ? 'set' : 'ad', defaultValue: 'ad' },
          { id: 'measure', label: 'Rank by', kind: 'radio', options: MEASURES.map((m) => ({ value: m.key, label: m.label })), value: measure, defaultValue: 'roas' },
          { id: 'scope', label: 'Show', kind: 'radio', options: SCOPES.map((sc) => ({ value: sc.key, label: sc.group === 'score' ? `Score ${sc.label}` : sc.group === 'run' ? `Run · ${sc.label}` : sc.label })), value: scope, defaultValue: 'all', allLabel: 'All ads' },
          { id: 'data', label: 'With data', kind: 'radio', options: onOff, value: yes(busyOnly), defaultValue: 'on' },
          { id: 'merged', label: 'Merge copies', kind: 'radio', options: onOff, value: yes(merged), defaultValue: 'off' },
        ]}
        onApply={(d) => {
          setBySet(d.view === 'set')
          if (d.measure !== measure) { setMeasure(d.measure); setDirection('desc') }
          setScope(d.scope || 'all'); setBusyOnly(d.data === 'on'); setMerged(d.merged === 'on')
        }}
        active={bySet || measure !== 'roas' || scope !== 'all' || !busyOnly || merged}
        onClear={() => { setBySet(false); setMeasure('roas'); setDirection('desc'); setScope('all'); setBusyOnly(true); setMerged(false) }} />
      <section className="afn-card afn-toolbar">
        <div className="afn-tools">
          <div className="afn-seg" role="tablist" aria-label="How to read the ads">
            <button type="button" role="tab" aria-selected={!bySet} className={!bySet ? 'is-on' : ''} onClick={() => setBySet(false)}>Every ad</button>
            <button type="button" role="tab" aria-selected={bySet} className={bySet ? 'is-on' : ''} onClick={() => setBySet(true)}>By ad set</button>
          </div>
          <ScoreGuide />
          {quietCount > 0 && scope !== 'unspent' && (
            <button type="button" className={cx('afn-btn afn-btn--sm', busyOnly && 'is-on')} onClick={() => setBusyOnly((v) => !v)}
              title={busyOnly ? `${quietCount} ads had no spend and no opt-ins in this range. Turn this off to see them.` : 'Hide ads with no spend and no opt-ins in this range'}>
              {busyOnly ? `With data · ${quietCount} hidden` : 'With data'}
            </button>
          )}
          {copyCount > 0 && !showSets && (
            <button type="button" className={cx('afn-btn afn-btn--sm', merged && 'is-on')} onClick={() => setMerged((v) => !v)}
              title={merged ? `Showing only the ${familyCount} creatives that have been copied, each added up across its duplicates. Turn off for all ${single.length} ads.`
                : `Add each creative up across its copies — ${copyCount} ${copyCount === 1 ? 'ad is a copy' : 'ads are copies'} of another.`}>
              {merged ? `Merged · ${familyCount}` : 'Merge copies'}
            </button>
          )}
          <input className="afn-search" type="search" value={term} placeholder="AD046, C3, AS006…" onChange={(e) => { setTerm(e.target.value); setFocus(null) }} />
        </div>
        <div className="afn-tools">
          <span className="afn-label">Rank by</span>
          <div className="afn-seg" role="group" aria-label="Rank by">
            {MEASURES.map((m) => (
              <button key={m.key} type="button" className={measure === m.key ? 'is-on' : ''} onClick={() => pick(m.key)} title={m.hint}>
                {m.label}{measure === m.key ? (direction === 'desc' ? ' ↓' : ' ↑') : ''}
              </button>
            ))}
          </div>
        </div>
        <div className="afn-tools">
          {[{ of: 'place', label: 'Show' }, { of: 'score', label: 'Score' }, { of: 'run', label: 'Run' }].map((g) => (
            <React.Fragment key={g.of}>
              <span className="afn-label">{g.label}</span>
              <div className="afn-seg" role="group" aria-label={g.label}>
                {scopesIn(g.of).map((sc) => (
                  <button key={sc.key} type="button" className={scope === sc.key ? 'is-on' : ''} onClick={() => setScope(sc.key)} title={sc.hint}>{sc.label}</button>
                ))}
              </div>
            </React.Fragment>
          ))}
        </div>
        <p className="afn-note">
          {phraseFor(measure, direction)} — click {chosen.label} again to turn it round.{' '}
          {showSets ? <>{groups.length} ad set{groups.length === 1 ? '' : 's'}, each with its own ads ranked the same way inside it — the top {TOP_IN_SET} show until you open the rest.</>
            : merged ? <>{ads.length} creative{ads.length === 1 ? '' : 's'} that {ads.length === 1 ? 'has' : 'have'} been copied, each one adding up {ads.length === 1 ? 'its' : 'their'} duplicates. Turn <strong>Merged</strong> off for all {single.length} ads on their own.</>
              : <>{ads.length} {scope === 'all' ? 'ad' : `${scopeOf(scope).label.toLowerCase()} ad`}{ads.length === 1 ? '' : 's'} shown.</>}
          {noDates && ' Meta has not sent creation dates yet — they arrive with the next spend sync.'}
        </p>
        {heldBy && (
          <p className="afn-note afn-held">
            <b>{held.slice(0, 3).map((r) => r.ad.number).join(', ')}</b>{held.length > 3 ? ` and ${held.length - 3} more` : ''} also {held.length === 1 ? 'matches' : 'match'} — {heldBy.says}, and this list is filtered.{' '}
            <button type="button" className="afn-btn afn-btn--sm" onClick={heldBy.act}>{heldBy.undo}</button>
          </p>
        )}
      </section>

      {focus && (
        <div className="afn-focus">
          <span>Showing <b>{focus}</b>{ads.length ? ' — its figures are for the dates picked above; its score covers every day.' : " — it is not in this funnel's register."}</span>
          <button type="button" className="afn-btn afn-btn--sm" onClick={() => setFocus(null)}>Show every ad</button>
        </div>
      )}

      {showSets ? (
        <section className="afn-card afn-flush">
          <div className="afn-scroll">
            <table className="adm-table afn-table">
              <thead>
                <tr className="afn-span"><th colSpan={3} /><th colSpan={6}>In the dates picked above</th><th colSpan={4}>All time — does not move with the dates</th></tr>
                <tr>
                  <th>
                    Ad set · its ads{' '}
                    <button type="button" className="afn-link" onClick={() => setCollapsed(new Set(groups.map((g) => g.adset.id)))}>Fold all ad sets</button>{' · '}
                    <button type="button" className="afn-link" onClick={() => setCollapsed(new Set())}>Unfold all</button>
                  </th>
                  <th>Made</th><th>Status</th><MoneyHead />
                  <th className="afn-num" title="Days since this ad last sold the programme. Not part of the score — see the Score guide.">Last sale</th>
                  <th title={SCORE_HINT}>Score</th>
                </tr>
              </thead>
              <tbody>
                {groups.length === 0 && <tr><td colSpan={13} className="afn-muted">Nothing matches that.</td></tr>}
                {groups.map((g) => {
                  const id = g.adset.id; const open = !collapsed.has(id); const all = Boolean(term.trim()) || expanded.has(id)
                  const visible = open ? (all ? g.inside : g.inside.slice(0, TOP_IN_SET)) : []
                  const more = g.inside.length - visible.length
                  return (
                    <React.Fragment key={id}>
                      <tr className="afn-setrow">
                        <td>
                          <button type="button" className="afn-setname" onClick={() => flip(setCollapsed)(id)} aria-expanded={open}>
                            <span className={cx('afn-caret', open && 'is-open')}>›</span>
                            <span className="afn-mono afn-muted">{g.campaign?.number || '—'}</span> <b>{setLabel(g.adset)}</b>
                          </button>
                          <span className="afn-muted afn-small"> {g.ads} ad{g.ads === 1 ? '' : 's'} · {g.live} live{g.inside.length !== g.ads && ` · ${g.inside.length} match the filters`}</span>
                        </td>
                        <td /><td className={nil(g.live)}>{g.live}/{g.ads}</td>
                        <Money cost={g.cost} leads={g.leads} life={g.life} />
                        <td /><td><Score v={g.verdict} was={g.was} /></td>
                      </tr>
                      {visible.map((r, i) => {
                        const best = i === 0 && g.inside.length > 1 && earnsBest(r)
                        return (
                          <tr key={r.ad.id} className={cx(r.ad.status === 'Active' && 'is-live', !r.cost.spend && !r.leads.leads && 'is-empty')}>
                            <td className="afn-name">
                              <span className={cx('afn-rank', best && 'is-top')} title={best ? `Best in ${g.adset.number} on ${chosen.label}` : `Number ${i + 1} of ${g.inside.length} in ${g.adset.number} on ${chosen.label}`}>{best ? 'Best' : i + 1}</span>
                              {metaOn && <button type="button" className="afn-play" title={`Watch ${r.ad.number} as it runs`} onClick={() => setPlaying(r.ad)}>▶</button>}
                              <button type="button" className="afn-link" onClick={() => onOpenAd?.(r.ad)} title="Open in UTM Library"><CodeRail name={r.ad.adName} size="sm" /></button>
                              <AdStreak ad={r.ad} streaks={streaks} />
                            </td>
                            <td className={cx('afn-num', !r.created && 'afn-nil')} title={r.created && !r.createdFromMeta ? `Meta has not said when this one was made; ${r.created} is the day its number was issued here` : undefined}>{madeOn(r.created, thisYear)}</td>
                            <td><StatusChip status={r.ad.status} /></td>
                            <Money cost={r.cost} leads={r.leads} life={r.life} />
                            <LastSale sale={r.sale} />
                            <td><Score v={r.verdict} was={r.was} /></td>
                          </tr>
                        )
                      })}
                      {open && g.inside.length === 0 && <tr><td colSpan={13} className="afn-muted">No ad in this set matches the filters above.</td></tr>}
                      {open && !term.trim() && g.inside.length > TOP_IN_SET && (
                        <tr><td colSpan={13}><button type="button" className="afn-link" onClick={() => flip(setExpanded)(id)}>{more > 0 ? `Show all ${g.inside.length} ads in ${g.adset.number}` : `Show only the top ${TOP_IN_SET}`}</button></td></tr>
                      )}
                    </React.Fragment>
                  )
                })}
              </tbody>
            </table>
          </div>
        </section>
      ) : (
        <>
          <section className="afn-card afn-flush">
            <div className="afn-scroll">
              <table className="adm-table afn-table">
                <thead>
                  <tr className="afn-span"><th colSpan={4} /><th colSpan={6}>In the dates picked above</th><th colSpan={4}>All time — does not move with the dates</th></tr>
                  <tr>
                    <th>{merged ? 'Creative' : 'Ad'}</th><th>Ad set</th><th>Made</th><th>Status</th><MoneyHead />
                    <th className="afn-num" title="Days since this ad last sold the programme. Not part of the score — see the Score guide.">Last sale</th>
                    <th title={`${SCORE_HINT} A badge is filled only with 12+ opt-ins and a 30%+ lead rate over its whole life; miss either and it is outlined.`}>Score</th>
                  </tr>
                </thead>
                <tbody>
                  {ads.length === 0 && <tr><td colSpan={14} className="afn-muted">Nothing matches that.</td></tr>}
                  {ads.map((r) => (
                    <React.Fragment key={r.ad.id}>
                      <tr className={cx((r.copies ? r.live > 0 : r.ad.status === 'Active') && 'is-live', !r.cost.spend && !r.leads.leads && 'is-empty')}>
                        <td className="afn-name">
                          {metaOn && <button type="button" className="afn-play" title={`Watch ${r.ad.number} as it runs`} onClick={() => setPlaying(r.ad)}>▶</button>}
                          <button type="button" className="afn-link" onClick={() => onOpenAd?.(r.ad)} title="Open in UTM Library"><CodeRail name={r.ad.adName} size="sm" /></button>
                          {!r.copies && <AdStreak ad={r.ad} streaks={streaks} />}
                          <PageSplit ad={r.ad} split={splitByCode(f.splits, r.ad.splitCode)} counts={f.pageLeads} />
                          {r.copies > 0 && (
                            <button type="button" className="afn-fam" onClick={() => flip(setOpenRows)(r.family.key)} title={openRows.has(r.family.key) ? 'Hide the breakdown' : 'Show what each ad contributed'}>
                              <span className="afn-fambadge">{r.numbers.length} ads</span> {r.numbers.join(' + ')} <span className={cx('afn-caret', openRows.has(r.family.key) && 'is-open')}>›</span>
                            </button>
                          )}
                        </td>
                        <td>
                          {r.sets ? <span title={r.sets.map((x) => setLabel(x)).join(' · ')}><b>{r.sets.map((x) => x.number).join(' · ') || '—'}</b></span>
                            : <><span className="afn-mono afn-muted">{r.campaign?.number || '—'}</span> <b>{r.adset?.number || '—'}</b></>}
                        </td>
                        <td className={cx('afn-num', !r.created && 'afn-nil')}
                          title={r.created ? (r.createdFromMeta ? `Created in Meta on ${r.created}` : `Meta has not said when this one was made; ${r.created} is the day its number was issued here`) : undefined}>
                          {madeOn(r.created, thisYear)}{r.created && !r.createdFromMeta && <span className="afn-nil">*</span>}
                        </td>
                        <td>{r.copies > 0 ? <span className={cx('afn-num', !r.live && 'afn-nil')} title={`${r.live} of ${r.numbers.length} still switched on`}>{r.live}/{r.numbers.length} live</span> : <StatusChip status={r.ad.status} />}</td>
                        <Money cost={r.cost} leads={r.leads} life={r.life} />
                        <LastSale sale={r.sale} />
                        <td><Score v={r.verdict} was={r.was} /></td>
                      </tr>
                      {r.copies > 0 && openRows.has(r.family.key) && (r.members || []).map((m) => (
                        <tr key={m.id} className="afn-famrow">
                          <td className="afn-name"><span className="afn-tick" aria-hidden="true" /><CodeRail name={m.adName} size="sm" dim /></td>
                          <td>{m.adsetNumber || '—'}</td><td />
                          <td><StatusChip status={m.status} /></td>
                          <Money cost={m.cost} leads={m.leads} life={m.life} />
                          <LastSale sale={m.sale} />
                          <td />
                        </tr>
                      ))}
                    </React.Fragment>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <section className="afn-card afn-flush">
            <h3 className="afn-h3 afn-pad">Ad sets, same ranking</h3>
            <p className="afn-muted afn-pad">A different question from the one above, and the ads cannot answer it: a set of twelve mediocre creatives can push one of them near the top while the set as a whole is losing money.</p>
            <div className="afn-scroll">
              <table className="adm-table afn-table">
                <thead>
                  <tr className="afn-span"><th colSpan={2} /><th colSpan={6}>In the dates picked above</th><th colSpan={3}>All time — does not move with the dates</th></tr>
                  <tr><th>Ad set</th><th className="afn-num">Live</th><MoneyHead /><th title={SCORE_HINT}>Score</th></tr>
                </thead>
                <tbody>
                  {sets.map((r) => (
                    <tr key={r.adset.id}>
                      <td><span className="afn-mono afn-muted">{r.campaign?.number || '—'}</span> <b>{setLabel(r.adset)}</b></td>
                      <td className={nil(r.live)}>{r.live}/{r.ads}</td>
                      <Money cost={r.cost} leads={r.leads} life={r.life} />
                      <td><Score v={r.verdict} was={r.was} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}

      {playing && <AdPreview ad={playing} onClose={() => setPlaying(null)} />}
    </div>
  )
}
